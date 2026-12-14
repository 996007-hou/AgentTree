let diskReport = null;
let driveRequest = 0;
async function refreshDrives() {
  const request = ++driveRequest,
    page = seq;
  try {
    const data = await api(stats ? "disks" : "drivePreview");
    if (
      page !== seq ||
      request !== driveRequest ||
      here().analysis !== "drives"
    )
      return;
    diskReport = data;
    renderDisks();
  } catch (e) {
    if (
      page === seq &&
      request === driveRequest &&
      here().analysis === "drives"
    )
      notice("无法读取磁盘容量。" + e);
  }
}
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
    area.textContent = "正在读取磁盘容量…";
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
