let diskReport = null;
let diskTrendRequest;
function loadDiskTrend() {
  if (diskTrendRequest) return diskTrendRequest;
  diskTrendRequest = api("diskTrend").then(report => {
    if (!report?.rows || (diskReport && report.at <= diskReport.at)) return;
    diskReport = report;
    if (here().analysis === "drives" && !document.querySelector("dialog[open]")) renderDisks();
  }).catch(() => {}).finally(() => { diskTrendRequest = null; });
  return diskTrendRequest;
}
let wholeDiskReport = null, wholeDiskLoaded = false, wholeDiskBusy = false, wholeDiskLoading = false;
let wholeDiskProgress = "";
let wholeDiskRange = "last", wholeDiskScope = "", wholeDiskFiles = [], wholeDiskDetailToken = 0;

async function compareWholeDisk(scope = wholeDiskScope) {
  const request = ++wholeDiskDetailToken;
  wholeDiskScope = scope; wholeDiskFiles = [];
  wholeDiskLoading = true;
  if (here().analysis === "wholeDisk") renderWholeDisk();
  try {
    const report = await api("wholeDiskCompare", wholeDiskRange, scope);
    if (request !== wholeDiskDetailToken) return;
    wholeDiskReport = report;
    if (scope) {
      try { const rows = await api("wholeDiskFiles", "", scope); if (request === wholeDiskDetailToken) wholeDiskFiles = rows; } catch {}
    }
  } catch (e) { if (request === wholeDiskDetailToken) wholeDiskProgress = String(e); }
  finally { if (request === wholeDiskDetailToken) { wholeDiskLoading = false; if (here().analysis === "wholeDisk") renderWholeDisk(); } }
}

function renderWholeDisk() {
  const area = $("#analysis"), scroll = area.scrollTop;
  $("#detail").textContent = tr("所有本地固定盘 · 文件逻辑大小");
  $("#count").textContent = wholeDiskReport ? wholeDiskReport.drives.length + tr(" 个磁盘") : "";
  area.innerHTML = tr('<div class="analysisTitle"><h2>全盘增长检测</h2><small>只读扫描 · 按文件大小比较</small></div>');
  const controls = document.createElement("div");
  controls.className = "wholeDiskControls";
  const scan = button(controls, tr(wholeDiskReport ? "再次扫描" : "建立扫描起点"), scanWholeDisk, "primary");
  scan.disabled = wholeDiskBusy || wholeDiskLoading;
  const range = document.createElement("select");
  range.setAttribute("aria-label", tr("比较范围"));
  for (const [value,label] of [["last","上次扫描"],["7","近 7 天"],["30","近 30 天"]]) range.add(new Option(tr(label), value));
  range.value = wholeDiskRange; range.disabled = wholeDiskBusy || wholeDiskLoading || !wholeDiskReport;
  range.onchange = () => { wholeDiskRange = range.value; compareWholeDisk(); };
  controls.append(range);
  if (wholeDiskScope) {
    button(controls, tr("返回全盘"), () => compareWholeDisk(""));
    const parent = wholeDiskScope.replace(/\\[^\\]+\\?$/, "");
    if (parent && parent.length > 2) button(controls, tr("返回上级目录"), () => compareWholeDisk(parent));
    button(controls, tr("定位目录"), () => api("wholeDiskOpen", "", wholeDiskScope));
    const label = document.createElement("span"); label.textContent = wholeDiskScope; controls.append(label);
  }
  if (wholeDiskBusy) button(controls, tr("取消扫描"), async () => {
    await api("wholeDiskCancel");
  });
  const status = document.createElement("small");
  status.id = "wholeDiskScanStatus";
  status.setAttribute("aria-live", "polite");
  status.textContent = wholeDiskProgress;
  controls.append(status);
  area.append(controls);
  const note = document.createElement("p");
  note.className = "driveNote";
  note.textContent = tr("首次扫描建立本地记录，再次扫描显示增长排行。扫描所有可访问文件夹，显示最深四级目录。无法完整读取的目录不计算增长，跳过联接，硬链接可能重复计数。父子目录可能重叠，请勿相加。扫描可能需要数分钟。");
  area.append(note);
  if (!wholeDiskLoaded && !wholeDiskLoading) {
    wholeDiskLoading = true;
    scan.disabled = true;
    api("wholeDiskLatest").then(report => { wholeDiskReport = report; wholeDiskLoaded = true; })
      .catch(error => { wholeDiskLoaded = true; showReadError(error); })
      .finally(() => { wholeDiskLoading = false; if (here().analysis === "wholeDisk") renderWholeDisk(); });
  }
  if (!wholeDiskReport) return;
  if (wholeDiskReport.failed.length) area.append(tr("无法读取 ") + wholeDiskReport.failed.join("、"));
  const query = search.value.trim().toLowerCase();
  const drives = [...wholeDiskReport.drives].sort((a, b) =>
    (b.rows[0]?.growth || 0) - (a.rows[0]?.growth || 0));
  for (const drive of drives) {
    const matches = drive.rows.filter(row => row.path.toLowerCase().includes(query));
    if (query && !drive.letter.toLowerCase().includes(query) && !matches.length) continue;
    const section = document.createElement("section");
    section.className = "wholeDiskDrive";
    const heading = document.createElement("h3");
    heading.textContent = drive.letter + (drive.previousAt ? tr(" 盘 · 增长排行") : tr(" 盘 · 初始目录大小"));
    const period = document.createElement("small");
    period.textContent = (drive.previousAt ? date(drive.previousAt) + " → " : "") + date(drive.at) +
      " · " + drive.unreadable.toLocaleString() + tr(" 项无法读取") + " · " + drive.links.toLocaleString() + tr(" 项联接已跳过");
    section.append(heading, period);
    if (!matches.length) section.append(document.createTextNode(" · " + tr("没有可比较的增长目录")));
    const largest = Math.max(1, ...matches.map(row => Math.abs(row.growth ?? row.bytes)));
    for (const row of matches) {
      const line = document.createElement("div");
      line.className = "wholeDiskRow";
      const path = document.createElement("span"), figures = document.createElement("div");
      const amount = document.createElement("strong");
      path.textContent = path.title = row.path;
      amount.textContent = row.growth == null ? size(row.bytes) + (row.unreadable ? " *" : "") : deltaText(row.growth);
      amount.title = tr("当前大小 ") + size(row.bytes) + (row.unreadable ? " · " + tr("部分项目未计入") : "");
      figures.append(amount);
      const bar = document.createElement("span"); bar.className = "wholeDiskBar";
      const fill = document.createElement("span"); fill.className = (row.growth ?? 0) < 0 ? "decrease" : "";
      fill.style.width = `${Math.min(100, Math.abs(row.growth ?? row.bytes) / largest * 100)}%`;
      bar.append(fill); figures.append(bar);
      if (row.growth != null) {
        const current = document.createElement("small");
        current.textContent = tr("当前大小 ") + size(row.bytes);
        figures.append(current);
      }
      line.append(path, figures);
      button(line, tr("查看子目录"), () => compareWholeDisk(row.path));
      button(line, tr("复制路径"), () => copy(row.path));
      section.append(line);
    }
    area.append(section);
  }
  if (wholeDiskScope) {
    const section = document.createElement("section"); section.className = "wholeDiskDrive";
    const title = document.createElement("h3"); title.textContent = tr("当前目录大文件"); section.append(title);
    const note = document.createElement("small"); note.textContent = tr("当前直接文件大小和修改时间，无法据此确定文件增长量或写入者。"); section.append(note);
    for (const file of wholeDiskFiles) {
      const row = document.createElement("div"); row.className = "wholeDiskRow";
      const label = document.createElement("span"); label.textContent = file.path; label.title = file.path;
      const info = document.createElement("span"); info.textContent = size(file.bytes) + " · " + date(file.time);
      row.append(label, info); button(row, tr("复制路径"), () => copy(file.path)); section.append(row);
    }
    area.append(section);
  }
  area.scrollTop = scroll;
}

async function scanWholeDisk() {
  if (wholeDiskBusy || wholeDiskLoading) return;
  wholeDiskBusy = true;
  wholeDiskProgress = tr("正在扫描全盘…");
  renderWholeDisk();
  const timer = setInterval(async () => {
    try {
      const p = await api("wholeDiskProgress");
      if (!wholeDiskBusy) return;
      wholeDiskProgress = tr("扫描中") + " · " + p.drive + " · " + p.files.toLocaleString() + tr(" 个文件");
      const label = $("#wholeDiskScanStatus");
      if (label && wholeDiskBusy) label.textContent = wholeDiskProgress;
    } catch {} // Progress is advisory.
  }, 750);
  try {
    wholeDiskReport = await api("wholeDiskScan");
    wholeDiskScope = ""; wholeDiskRange = "last"; wholeDiskFiles = [];
    wholeDiskLoaded = true;
    wholeDiskProgress = tr("扫描完成");
  } catch (error) {
    wholeDiskProgress = String(error);
  } finally {
    clearInterval(timer);
    wholeDiskBusy = false;
    if (here().analysis === "wholeDisk") renderWholeDisk();
  }
}
function diskCurve(row, at) {
  const points = [...row.history, { ms: at, free: row.free }];
  if (points.length < 2 || at <= points[0].ms) return tr("<small>已读到当前容量，约 1 分钟后再次采样</small>");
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
    tr('<svg viewBox="0 0 160 40" role="img" aria-label="可用空间变化"><polyline fill="none" stroke="currentColor" stroke-width="2" points="') +
    xy +
    '"/></svg>'
  );
}
function renderDisks() {
  const area = $("#analysis"),
    scroll = area.scrollTop;
  $("#detail").textContent = tr("Windows 本地固定盘 · 可用空间按当前用户计算");
  $("#count").textContent = diskReport
    ? diskReport.rows.length + tr(" 个磁盘")
    : "";
  if (!diskReport) {
    area.textContent = refreshing ? tr("正在读取磁盘容量…") : tr("按 F5 读取磁盘容量");
    return;
  }
  const { at, rows, failed, pending } = diskReport;
  const q = search.value.trim().toUpperCase();
  area.innerHTML =
    tr('<div class="analysisTitle"><h2>磁盘总览</h2><small>按剩余比例从低到高 · ') +
    stamp(at) +
    tr(" 更新</small></div>") +
    tr('<div class="driveKey"><span>已登记目录</span><span>其他占用</span><span>可用空间</span></div><div id="driveList"></div>');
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
    if (!(letter + tr(" 盘")).includes(q)) continue;
    const used = total - free,
      part = Math.min(workspace ?? 0, used);
    const pct = (n) => ((100 * n) / total).toFixed(1) + "%";
    const first = history[0],
      delta = first ? free - first.free : null;
    const note = first ? tr("自 ") + stamp(first.ms) + tr(" 起") : tr("暂无历史");
    const warning = pending
      ? tr("正在统计工作目录…")
      : incomplete
        ? tr("部分项目未计入")
        : workspace > used
          ? tr("文件统计与系统占用不一致")
          : "";
    const el = document.createElement("section");
    el.className = "driveRow" + (free / total < 0.1 ? " low" : "");
    el.innerHTML =
      '<div class="driveData"><h3>' +
      glyph("EDA2") +
      esc(letter) +
      tr(" 盘 <small>") +
      size(free) +
      tr(" 可用，共 ") +
      size(total) +
      tr("</small><strong>剩余 ") +
      pct(free) +
      "</strong></h3>" +
      tr('<div class="capacityBar" role="img" aria-label="已登记目录占总容量 ') +
      (pending ? tr("待统计") : pct(workspace)) +
      '"><span style="width:' +
      (100 * part) / total +
      '%"></span><span style="width:' +
      (100 * (used - part)) / total +
      '%"></span></div>' +
      '<div class="driveFoot"><span>' +
      (pending
        ? tr("正在统计工作目录…")
        : tr("已登记 ") + size(workspace) + " · " + pct(workspace)) +
      tr("</span><span>已用 ") +
      size(used) +
      "</span></div>" +
      '<div class="driveActions"><small>' +
      warning +
      "</small></div></div>" +
      tr('<div class="driveTrend"><div>可用空间 <strong class="') +
      (delta < 0 ? "increase" : "decrease") +
      '">' +
      (delta === null ? "—" : deltaText(delta)) +
      "</strong></div>" +
      diskCurve(row, at) +
      tr("<div>目录占用 ") +
      (change === null ? "—" : deltaText(change)) +
      "</div><small>" +
      note +
      "</small></div>";
    if (count)
      button(
        el.querySelector(".driveActions"),
        tr("查看 ") + count + tr(" 个工作目录 ") + glyph("E76C"),
        () => go({ ...home, drive: letter }),
      );
    else
      el.querySelector(".driveActions").textContent = pending
        ? ""
        : tr("此盘暂无已登记目录");
    button(
      el.querySelector(".driveActions"),
      tr("占用排查"),
      () => openPressure(letter),
      "inspectDrive",
    );
    driveChanges(el, row, at);
    list.append(el);
  }
  if (!list.children.length)
    list.textContent = q ? tr("没有匹配的盘符") : tr("暂未读取到本地固定盘。");
  const note = document.createElement("p");
  note.className = "driveNote";
  note.textContent =
    (failed.length ? tr("无法读取 ") + failed.join("、") + "。 " : "") +
    tr("折线显示近 24 小时内已记录的可用空间。减少可能来自任何应用。目录范围改变或记录不足时，变化显示为「—」。");
  area.append(note);
  renderTimeline(area, rows.filter(r => (r.letter + tr(" 盘")).includes(q)), at);
  area.scrollTop = scroll;
}

function largestDrop(row, at) {
  const points = [...row.history, {ms: at, free: row.free, workspace: Object.hasOwn(row, "sampledWorkspace") ? row.sampledWorkspace : row.workspace,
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

// Keep per-drive choices when lightweight capacity readings redraw the page.
const driveRankState = new Map();
const rankLabels = {
  all: "全部类别", build: "可能的构建产物", cache: "可能的缓存",
  dependencies: "项目依赖", other: "其他文件"
};

function rankedFiles(drive, kind, unit) {
  const files = (kind === "all" ? drive : drive.categories?.[kind])?.[unit] || [];
  return {files, subtotal:files.reduce((sum,f) => sum + f.bytes,0)};
}

function driveRanking(letter, growth, expanded) {
  const drive = growth.drives[letter];
  const state = driveRankState.get(letter) || {
    open: expanded, kind:"all", unit:drive.disk?.length ? "disk" : "logical"
  };
  driveRankState.set(letter,state);
  const details = document.createElement("details");
  details.open = state.open;
  details.ontoggle = () => { if (details.isConnected) state.open = details.open; };
  const summary = document.createElement("summary");
  summary.textContent = tr("本盘增长文件 · 自 ") + date(growth.at) + tr(" 起（独立比较时段）");
  details.append(summary);
  const controls = document.createElement("div");
  controls.className = "rankControls";
  const info = document.createElement("span");
  info.setAttribute("role","status");
  const list = document.createElement("div");
  list.className = "rankFiles";
  const note = document.createElement("small");
  note.textContent = (globalStats.incomplete ? tr("仅包含完整可读目录。") : "") + tr("各榜独立取前 10 项，仅汇总榜内增长。类别按路径推测，跨榜可能重复。");
  const filter = (key, label, labels) => {
    const select = document.createElement("select");
    select.setAttribute("aria-label",letter + " " + tr(label));
    for (const [value, name] of Object.entries(labels)) select.add(new Option(tr(name),value));
    select.value = state[key];
    select.onchange = () => { state[key] = select.value; draw(); };
    controls.append(select);
  };
  filter("kind","增长类别",rankLabels);
  filter("unit","统计口径",{disk:"磁盘占用",logical:"文件大小"});
  controls.append(info);
  details.append(controls,list,note);
  function draw() {
    const {files,subtotal} = rankedFiles(drive,state.kind,state.unit);
    info.textContent = files.length ? tr("榜内增长合计 ") + "+" + size(subtotal) : tr("当前类别和口径下没有增长文件");
    list.replaceChildren();
    for (const f of files) {
      const b = button(list,"",() => api("locate", "", f.path),"rankFile");
      b.title = tr("定位 ") + f.path;
      const left = document.createElement("span");
      const filename = document.createElement("b");
      filename.textContent = name(f.path);
      const path = document.createElement("small");
      path.textContent = (state.kind === "all" && Object.hasOwn(rankLabels,f.kind) ?
        tr(rankLabels[f.kind]) + " · " : "") + f.path;
      left.append(filename,path);
      const right = document.createElement("span");
      const delta = document.createElement("strong");
      delta.textContent = "+" + size(f.bytes);
      const bar = document.createElement("span");
      bar.className = "rankBar";
      const fill = document.createElement("span");
      fill.style.width = (100*f.bytes/files[0].bytes) + "%";
      bar.append(fill);
      const values = document.createElement("small");
      values.textContent = (f.before == null ? tr("新出现") : size(f.before)) + " → " + size((f.before || 0)+f.bytes);
      right.append(delta,bar,values);
      b.append(left,right);
    }
  }
  draw();
  return details;
}

function driveChanges(el, row, at) {
  const worst = largestDrop(row, at);
  const growth = globalStats?.growth;
  const drive = growth?.drives?.[row.letter];
  const hasGrowth = drive?.disk?.length || drive?.logical?.length;
  if (!worst && !hasGrowth) return;
  const box = document.createElement("div");
  box.className = "driveChanges";
  if (worst) {
    const { start, end, drop, net } = worst;
    box.textContent = tr("最大单次下降 ") + size(drop) + " · " + stamp(start) + tr(" 至 ") + stamp(end) +
      (net == null ? tr(" · 目录范围或数据不可比，无法拆分") :
        tr(" · 已登记目录净变化 ") + deltaText(net) + tr(" · 未解释差额 ") + deltaText(drop - net));
  }
  if (hasGrowth) {
    box.append(driveRanking(row.letter, growth, !!worst));
  } else if (worst) {
    box.append(tr(" · 暂无可对比的增长文件"));
  }
  if (worst) button(box,tr("排查最大下降时段"),() => openPressure(row.letter,worst.end,worst.start));
  el.append(box);
}

// Adjacent samples cover disjoint intervals. Never assign changes across a gap
// to a specific minute, process or project.
let timelineOpen = true;
let timelineLimit = 12;
function spaceEvents(rows, at) {
  const events = [];
  for (const row of rows) {
    let previous;
    for (const point of [...row.history, {ms: at, free: row.free,
      workspace: row.sampledWorkspace, comparable: !row.incomplete}]) {
      if (previous && point.ms > previous.ms && point.free !== previous.free) {
        const net = previous.comparable && point.comparable &&
          previous.workspace != null && point.workspace != null
          ? point.workspace - previous.workspace : null;
        events.push({letter: row.letter, start: previous.ms, end: point.ms,
          free: point.free - previous.free, net});
      }
      previous = point;
    }
  }
  return events.sort((a,b) => b.end - a.end || Math.abs(b.free) - Math.abs(a.free));
}

function renderTimeline(area, rows, at) {
  const events = spaceEvents(rows, at);
  const box = document.createElement("details");
  box.id = "spaceTimeline";
  box.open = timelineOpen;
  box.ontoggle = () => { if (box.isConnected) timelineOpen = box.open; };
  const heading = document.createElement("summary");
  heading.textContent = tr("空间变化时间轴 · 近 24 小时") + " (" + events.length + ")";
  box.append(heading);
  area.append(box);
  if (!events.length) {
    box.append(tr("尚无可比较的空间变化。"));
    return;
  }
  const list = document.createElement("div");
  box.append(list);
  const more = button(box, tr("显示更多变化"), () => {
    timelineLimit += 24;
    draw();
  });
  function draw() {
    list.replaceChildren();
    const shown = events.slice(0, timelineLimit);
    const peak = shown.reduce((max,e) => Math.max(max, Math.abs(e.free)), 1);
    for (const e of shown) {
      const line = document.createElement("div");
      const desc = e.net == null ? tr("缺少同时段目录统计") :
        tr("已登记目录净变化 ") + deltaText(e.net) + tr(" · 未解释差额 ") + deltaText(-e.free-e.net);
      line.className = "spaceEvent";
      const text = document.createElement("span");
      text.textContent = e.letter + "  " + stamp(e.start) + " → " + stamp(e.end);
      const note = document.createElement("small");
      note.textContent = (e.end-e.start > 120000 ? tr("采样有间隔 · ") : "") + desc;
      text.append(note);
      const change = document.createElement("strong");
      change.className = e.free < 0 ? "loss" : "recovery";
      change.textContent = tr("可用空间 ") + deltaText(e.free);
      const bar = document.createElement("i");
      bar.style.width = Math.max(1, Math.abs(e.free)/peak*100) + "%";
      change.append(bar);
      line.append(text, change);
      button(line, tr("占用排查"), () => openPressure(e.letter, e.end, e.start), "inspectDrive");
      list.append(line);
    }
    more.hidden = shown.length >= events.length;
  }
  draw();
}
