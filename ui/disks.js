let diskReport = null;
function diskCurve(row, at) {
  const points = [...row.history, { ms: at, free: row.free }];
  if (points.length < 2) return "<small>等待下一次采样</small>";
  const start = points[0].ms;
  const low = Math.min(...points.map((p) => p.free)),
    high = Math.max(...points.map((p) => p.free));
  const xy = points
    .map((p) =>
      [
        ((p.ms - start) * 160) / (at - start),
        high === low ? 20 : 36 - (32 * (p.free - low)) / (high - low),
      ].join(","),
    )
    .join(" ");
  return (
    '<svg viewBox="0 0 160 40" role="img" aria-label="可用空间变化"><polyline fill="none" stroke="currentColor" stroke-width="2" points="' +
    xy +
    '"/></svg>'
  );
}
function renderDisks() {
  const area = $("#analysis"),
    scroll = area.scrollTop;
  $("#detail").textContent = "Windows 本地固定盘 · 可用空间按当前用户计算";
  $("#count").textContent = diskReport
    ? diskReport.rows.length + " 个磁盘"
    : "";
  if (!diskReport) {
    area.textContent = refreshing ? "正在读取磁盘容量…" : "按 F5 读取磁盘容量";
    return;
  }
  const { at, rows, failed, pending } = diskReport;
  const q = search.value.trim().toUpperCase();
  area.innerHTML =
    '<div class="analysisTitle"><h2>磁盘总览</h2><small>按剩余比例从低到高 · ' +
    stamp(at) +
    " 更新</small></div>" +
    '<div class="driveKey"><span>已登记目录</span><span>其他占用</span><span>可用空间</span></div><div id="driveList"></div>';
  const list = $("#driveList");
  for (const row of [...rows].sort(
    (a, b) => a.free / a.total - b.free / b.total,
  )) {
    const {
      letter,
      total,
      free,
      workspace,
      count,
      incomplete,
      history,
      change,
    } = row;
    if (!(letter + " 盘").includes(q)) continue;
    const used = total - free,
      part = Math.min(workspace ?? 0, used);
    const pct = (n) => ((100 * n) / total).toFixed(1) + "%";
    const first = history[0],
      delta = first ? free - first.free : null;
    const note = first ? "自 " + stamp(first.ms) + " 起" : "暂无历史";
    const warning = pending
      ? "正在统计工作目录…"
      : incomplete
        ? "部分项目未计入"
        : workspace > used
          ? "文件统计与系统占用不一致"
          : "";
    const el = document.createElement("section");
    el.className = "driveRow" + (free / total < 0.1 ? " low" : "");
    el.innerHTML =
      '<div class="driveData"><h3>' +
      glyph("EDA2") +
      esc(letter) +
      " 盘 <small>" +
      size(free) +
      " 可用，共 " +
      size(total) +
      "</small><strong>剩余 " +
      pct(free) +
      "</strong></h3>" +
      '<div class="capacityBar" role="img" aria-label="已登记目录占总容量 ' +
      (pending ? "待统计" : pct(workspace)) +
      '"><span style="width:' +
      (100 * part) / total +
      '%"></span><span style="width:' +
      (100 * (used - part)) / total +
      '%"></span></div>' +
      '<div class="driveFoot"><span>' +
      (pending
        ? "正在统计工作目录…"
        : "已登记 " + size(workspace) + " · " + pct(workspace)) +
      "</span><span>已用 " +
      size(used) +
      "</span></div>" +
      '<div class="driveActions"><small>' +
      warning +
      "</small></div></div>" +
      '<div class="driveTrend"><div>可用空间 <strong class="' +
      (delta < 0 ? "increase" : "decrease") +
      '">' +
      (delta === null ? "—" : deltaText(delta)) +
      "</strong></div>" +
      diskCurve(row, at) +
      "<div>目录占用 " +
      (change === null ? "—" : deltaText(change)) +
      "</div><small>" +
      note +
      "</small></div>";
    if (count)
      button(
        el.querySelector(".driveActions"),
        "查看 " + count + " 个工作目录 " + glyph("E76C"),
        () => go({ ...home, drive: letter }),
      );
    else
      el.querySelector(".driveActions").textContent = pending
        ? ""
        : "此盘暂无已登记目录";
    button(
      el.querySelector(".driveActions"),
      "占用排查",
      () => openPressure(letter),
      "inspectDrive",
    );
    driveChanges(el, row, at);
    list.append(el);
  }
  if (!list.children.length)
    list.textContent = q ? "没有匹配的盘符" : "暂未读取到本地固定盘。";
  const note = document.createElement("p");
  note.className = "driveNote";
  note.textContent =
    (failed.length ? "无法读取 " + failed.join("、") + "。 " : "") +
    "折线显示近 24 小时内已记录的可用空间。减少可能来自任何应用。目录范围改变或记录不足时，变化显示为「—」。";
  area.append(note);
  area.scrollTop = scroll;
}

function largestDrop(row, at) {
  const points = [...row.history, {ms: at, free: row.free, workspace: row.workspace,
    comparable: !row.incomplete}];
  let worst = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const drop = a.free - b.free;
    if (drop <= (worst?.drop || 0)) continue;
    const net = a.comparable && b.comparable && a.workspace != null && b.workspace != null
      ? b.workspace - a.workspace : null;
    worst = {start: a.ms, end: b.ms, drop, net};
  }
  return worst;
}

function driveChanges(el, row, at) {
  const worst = largestDrop(row, at);
  const growth = globalStats?.growth;
  const files = growth?.drives[row.letter]?.disk || [];
  if (!worst && !files.length) return;
  const box = document.createElement("div");
  box.className = "driveChanges";
  if (worst) {
    const { start, end, drop, net } = worst;
    box.textContent = "最大单次下降 " + size(drop) + " · " + stamp(start) + " 至 " + stamp(end) +
      (net == null ? " · 目录范围或数据不可比，无法拆分" :
        " · 已登记目录净变化 " + deltaText(net) + " · 未解释差额 " + deltaText(drop - net));
  }
  if (files.length) {
    const details = document.createElement("details");
    details.open = !!worst;
    const summary = document.createElement("summary");
    summary.textContent = "本盘增长文件 · 自 " + date(growth.at) + " 起（独立比较时段）";
    details.append(summary);
    for (const file of files) {
      const row = button(details, "<em>" + esc(file.path) + "</em><strong>+" + size(file.bytes) +
        "</strong>" + glyph("E8DA"), () => api("locate", "", file.path));
      row.title = "定位 " + file.path;
    }
    box.append(details);
  } else if (worst) {
    box.append(" · 暂无可对比的增长文件");
  }
  el.append(box);
}
