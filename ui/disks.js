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
let wholeDiskRange = "last", wholeDiskScope = "", wholeDiskFiles = [];
let wholeDiskReturn = null;
// Ranking choices only redraw the loaded report and never start another scan.
let wholeDiskSort = "growth", wholeDiskMinimum = 0;
// Kept across redraws, like the space timeline.
let wholeDiskTopOpen = true;
const wholeDiskMinimums = [[0, ""], [2 ** 20, "1 MB"], [10 * 2 ** 20, "10 MB"],
  [100 * 2 ** 20, "100 MB"], [2 ** 30, "1 GB"], [10 * 2 ** 30, "10 GB"]];
// New copy for this page carries both languages instead of relying on shared label lookups.
const wholeDiskText = (zh, en) => (document.documentElement.lang.startsWith("en") ? en : zh);

// Reports saved by older versions may omit newer fields. Missing growth means no comparable baseline.
// The scope records which folder a comparison listed, so a stale folder report is never ranked as whole drives.
function wholeDiskNormalize(report, scope = "") {
  if (!report || typeof report !== "object") return null;
  const count = (n) => (Number.isFinite(n) && n > 0 ? n : 0);
  const time = (ms) => (Number.isFinite(ms) && ms > 0 ? ms : null);
  const drives = (Array.isArray(report.drives) ? report.drives : [])
    .filter((drive) => typeof drive?.letter === "string")
    .map((drive) => ({
      ...drive,
      at: time(drive.at),
      previousAt: time(drive.previousAt),
      unreadable: count(drive.unreadable),
      links: count(drive.links),
      rows: (Array.isArray(drive.rows) ? drive.rows : [])
        .filter((row) => typeof row?.path === "string")
        .map((row) => ({
          ...row,
          bytes: count(row.bytes),
          growth: Number.isFinite(row.growth) ? row.growth : null,
          unreadable: count(row.unreadable),
        })),
    }));
  return { ...report, scope, drives, failed: Array.isArray(report.failed) ? report.failed : [] };
}

function wholeDiskDuration(ms) {
  if (!(ms > 0)) return "—";
  const minutes = Math.floor(ms / 60000);
  if (!minutes) return wholeDiskText("不足 1 分钟", "<1 min");
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60;
  const [d, h, m] = wholeDiskText([" 天", " 小时", " 分钟"], [" d", " h", " min"]);
  return days ? days + d + (hours ? " " + hours + h : "")
    : hours ? hours + h + (rest ? " " + rest + m : "") : rest + m;
}

const wholeDiskRate = (rate) => rate == null ? "—" :
  (rate > 0 ? "+" : rate < 0 ? "−" : "") + size(Math.abs(rate)) + wholeDiskText("/小时", "/h");

async function compareWholeDisk(scope = wholeDiskScope, range = wholeDiskRange) {
  if (wholeDiskBusy || wholeDiskLoading) return;
  const entering = !wholeDiskScope && scope;
  const returning = wholeDiskScope && !scope;
  const saved = entering ? {
    report: wholeDiskReport, range: wholeDiskRange, query: search.value,
    minimum: wholeDiskMinimum, sort: wholeDiskSort, scroll: $("#analysis").scrollTop,
  } : wholeDiskReturn;
  wholeDiskLoading = true;
  wholeDiskProgress = wholeDiskText("正在读取目录记录…", "Loading folder records…");
  renderWholeDisk();
  try {
    const report = returning && saved?.range === range ? saved.report :
      wholeDiskNormalize(await api("wholeDiskCompare", range, scope), scope);
    if (!report || (scope && !report.drives.length))
      throw new Error(wholeDiskText("找不到该目录的扫描记录。", "No scan record for this folder."));
    const files = scope ? await api("wholeDiskFiles", "", scope).catch(() => null) : [];
    if (scope !== wholeDiskScope) {
      wholeDiskReturn = returning ? null : saved;
      wholeDiskMinimum = returning && saved ? saved.minimum : 0;
      if (returning && saved) wholeDiskSort = saved.sort;
      if (here().analysis === "wholeDisk") {
        search.value = returning && saved ? saved.query : "";
        $("#analysis").scrollTop = 0;
      }
    }
    wholeDiskScope = scope;
    wholeDiskRange = range;
    wholeDiskReport = report;
    wholeDiskFiles = files;
    wholeDiskProgress = "";
  } catch (error) {
    wholeDiskProgress = String(error);
  } finally {
    wholeDiskLoading = false;
    if (here().analysis === "wholeDisk") {
      renderWholeDisk();
      if (returning && saved && !wholeDiskScope) $("#analysis").scrollTop = saved.scroll;
    }
  }
}

function renderWholeDisk() {
  const area = $("#analysis"), scroll = area.scrollTop;
  // The toggle event fires after a delay, so take the list's state before this redraw replaces it.
  const shownTop = area.querySelector(".wholeDiskTop");
  if (shownTop) wholeDiskTopOpen = shownTop.open;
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
  range.onchange = () => compareWholeDisk(wholeDiskScope, range.value);
  controls.append(range);
  if (wholeDiskReport) wholeDiskRankControls(controls);
  if (wholeDiskScope) {
    button(controls, tr("返回全盘"), () => compareWholeDisk(""));
    const parent = wholeDiskScope.replace(/\\[^\\]+\\?$/, "");
    if (parent && parent.length > 2) button(controls, tr("返回上级目录"), () => compareWholeDisk(parent));
    button(controls, tr("定位目录"), () => api("wholeDiskOpen", "", wholeDiskScope));
    const label = document.createElement("span");
    label.className = "wholeDiskScope";
    label.textContent = wholeDiskScope;
    controls.append(label);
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
  note.textContent = tr("首次扫描建立本地记录，再次扫描显示增长排行。扫描所有可访问文件夹，显示最深四级目录。无法完整读取的目录不计算增长，跳过联接，硬链接可能重复计数。父子目录可能重叠，请勿相加。扫描可能需要数分钟。") +
    wholeDiskText("每小时增速 = 增长量 ÷ 比较时长，同一磁盘的目录共用比较时长。",
      " Hourly rate = growth ÷ compared time. Folders on one drive share that time.");
  area.append(note);
  if (!wholeDiskLoaded && !wholeDiskLoading) {
    wholeDiskLoading = true;
    scan.disabled = true;
    api("wholeDiskLatest").then(report => { wholeDiskReport = wholeDiskNormalize(report); wholeDiskLoaded = true; })
      .catch(error => { wholeDiskLoaded = true; showReadError(error); })
      .finally(() => { wholeDiskLoading = false; if (here().analysis === "wholeDisk") renderWholeDisk(); });
  }
  if (!wholeDiskReport) return;
  if (wholeDiskReport.failed.length) area.append(tr("无法读取 ") + wholeDiskReport.failed.join("、"));
  const query = search.value.trim().toLowerCase();
  // Drives with shown growth lead. Rate order matters when drives were compared over different times.
  const tier = (view) => (!view.compared ? 2 : view.rows.length ? 0 : 1);
  const lead = (view) => (view.compared && view.rows.length ? view.value(view.rows[0]) : null) ?? -Infinity;
  const views = wholeDiskReport.drives.map((drive) => wholeDiskView(drive, query))
    .filter((view) => !query || view.matched || view.drive.letter.toLowerCase().includes(query))
    .sort((a, b) => tier(a) - tier(b) || lead(b) - lead(a) || a.drive.letter.localeCompare(b.drive.letter));
  // Whole-drive comparisons only. A folder comparison lists the direct subfolders of one drive.
  if (!wholeDiskScope && !wholeDiskReport.scope && wholeDiskReport.drives.some((drive) => drive.previousAt != null))
    area.append(wholeDiskTop(views, !!query || wholeDiskMinimum > 0));
  const trend = wholeDiskReport.drives[0]?.trend;
  if (wholeDiskScope && trend?.length) area.append(folderTrend(trend));
  for (const view of views) area.append(wholeDiskSection(view));
  if (wholeDiskScope) {
    const section = document.createElement("section"); section.className = "wholeDiskDrive";
    const title = document.createElement("h3"); title.textContent = tr("当前目录大文件"); section.append(title);
    const note = document.createElement("small"); note.textContent = tr("当前直接文件大小和修改时间，无法据此确定文件增长量或写入者。"); section.append(note);
    const files = wholeDiskFiles?.filter(file => file.path.toLowerCase().includes(query));
    if (!files?.length) {
      const empty = document.createElement("p");
      empty.textContent = !files
        ? wholeDiskText("无法读取当前文件，请检查目录访问权限。", "Unable to read files. Check folder access.")
        : query ? wholeDiskText("没有匹配的大文件", "No matching large files")
        : wholeDiskText("当前目录没有可列出的直接文件", "No direct files to display");
      section.append(empty);
    }
    for (const file of files || []) {
      const row = document.createElement("div"); row.className = "wholeDiskRow";
      const label = document.createElement("span"); label.textContent = file.path; label.title = file.path;
      const info = document.createElement("span"); info.textContent = size(file.bytes) + " · " + date(file.time);
      row.append(label, info); button(row, wholeDiskText("复制路径", "Copy path"), () => copy(file.path)); section.append(row);
    }
    area.append(section);
  }
  area.scrollTop = scroll;
}

function folderChanges(points) {
  let peak = null, streak = 0;
  const rows = points.map(({ at, bytes }, i) => {
    const prior = points[i - 1];
    const delta = bytes != null && prior?.bytes != null && prior.at < at
      ? bytes - prior.bytes : null;
    streak = delta > 0 ? streak + 1 : 0;
    if (delta > (peak?.delta ?? 0)) peak = { start: prior.at, end: at, delta };
    return { at, bytes, delta };
  });
  return { rows, peak, streak };
}

function folderTrend(points) {
  const { rows, peak, streak } = folderChanges(points);
  const panel = document.createElement("section");
  panel.className = "wholeDiskDrive folderTrend";
  const title = document.createElement("h3");
  title.textContent = wholeDiskText("目录大小趋势", "Folder size history");
  const summary = document.createElement("small");
  summary.textContent = peak
    ? wholeDiskText("单次最大增长 ", "Largest increase ") + deltaText(peak.delta) +
      " · " + stamp(peak.start) + " → " + stamp(peak.end)
    : rows.some(row => row.delta != null)
      ? wholeDiskText("相邻可比记录均无增长", "No increases between comparable scans")
      : wholeDiskText("需要两次相邻的完整记录才能计算变化", "Two consecutive complete scans are needed");
  if (streak >= 2) summary.textContent += wholeDiskText(
    " · 最近连续增长 " + streak + " 次", " · Increased for " + streak + " consecutive intervals");
  panel.append(title, summary);
  const max = Math.max(1, ...rows.map(row => row.bytes ?? 0));
  for (const { at, bytes, delta } of rows) {
    const line = document.createElement("div");
    line.className = "folderSample";
    const time = document.createElement("span");
    time.textContent = stamp(at);
    const bar = document.createElement("span");
    bar.className = "wholeDiskBar";
    const fill = document.createElement("span");
    fill.style.width = (bytes ?? 0) / max * 100 + "%";
    bar.append(fill);
    const total = document.createElement("span");
    total.textContent = bytes == null ? wholeDiskText("记录缺失", "Gap") : size(bytes);
    const change = document.createElement("strong");
    change.textContent = delta == null ? "—" : deltaText(delta);
    if (delta > 0) change.className = "increase";
    if (delta < 0) change.className = "decrease";
    line.append(time, bar, total, change);
    panel.append(line);
  }
  return panel;
}

function wholeDiskRankControls(controls) {
  const comparable = wholeDiskReport.drives.some((drive) => drive.previousAt != null);
  const add = (id, label, options, current, apply) => {
    const select = document.createElement("select");
    select.id = id;
    select.setAttribute("aria-label", label);
    for (const [value, text] of options) select.add(new Option(text, value));
    select.value = String(current);
    select.disabled = !comparable;
    if (!comparable) select.title = wholeDiskText("暂无比较起点", "No baseline yet");
    select.onchange = () => {
      apply(select.value);
      renderWholeDisk();
      $("#" + id)?.focus();
    };
    controls.append(select);
  };
  add("wholeDiskSortBy", wholeDiskText("排序方式", "Sort by"), [
    ["growth", wholeDiskText("按增长量排序", "Sort by growth")],
    ["rate", wholeDiskText("按每小时增速排序", "Sort by hourly rate")],
  ], wholeDiskSort, (value) => { wholeDiskSort = value; });
  add("wholeDiskMin", wholeDiskText("最小增长量", "Minimum growth"), wholeDiskMinimums.map(([bytes, label]) =>
    [bytes, bytes ? wholeDiskText("增长 ≥ ", "Growth ≥ ") + label : wholeDiskText("增长量不限", "Any growth")]),
  wholeDiskMinimum, (value) => { wholeDiskMinimum = Number(value) || 0; });
}

// Folders on one drive share its compared time, so their rate order equals their growth order.
function wholeDiskView(drive, query) {
  const compared = drive.previousAt != null;
  const elapsed = compared && drive.at > drive.previousAt ? drive.at - drive.previousAt : null;
  const matches = drive.rows.filter((row) => row.path.toLowerCase().includes(query)).map((row) => ({
    ...row, rate: elapsed && row.growth != null ? (row.growth * 3600000) / elapsed : null,
  }));
  const rows = compared && wholeDiskMinimum > 0
    ? matches.filter((row) => row.growth != null && row.growth >= wholeDiskMinimum) : matches;
  const value = (row) => (!compared ? row.bytes : wholeDiskSort === "rate" ? row.rate : row.growth);
  rows.sort((a, b) => (value(b) ?? -Infinity) - (value(a) ?? -Infinity) ||
    (b.growth ?? -Infinity) - (a.growth ?? -Infinity) || b.bytes - a.bytes);
  return { drive, compared, elapsed, rows, matched: matches.length, value };
}

// Ranks the rows each drive already shows, so search and the minimum apply unchanged.
// A parent's growth includes its subfolders, so a folder inside or around a listed one is
// skipped and no entry contains another. Equal growth keeps the deeper, more specific folder.
function wholeDiskTopRows(views) {
  const key = (path) => path.toLowerCase().replace(/\\+$/, "");
  const depth = (item) => item.key.split("\\").length;
  const nested = (a, b) => a === b || a.startsWith(b + "\\") || b.startsWith(a + "\\");
  const candidates = views.filter((view) => view.compared).flatMap((view) => view.rows
    .filter((row) => row.growth > 0).map((row) => ({ view, row, key: key(row.path) })));
  candidates.sort((a, b) => b.row.growth - a.row.growth || depth(b) - depth(a) || a.key.localeCompare(b.key));
  const top = [];
  for (const item of candidates) {
    if (top.length === 10) break;
    if (!top.some((other) => nested(item.key, other.key))) top.push(item);
  }
  return top;
}

function wholeDiskTop(views, filtered) {
  const top = wholeDiskTopRows(views);
  const box = document.createElement("details");
  box.className = "wholeDiskTop";
  box.open = wholeDiskTopOpen;
  box.ontoggle = () => { if (box.isConnected) wholeDiskTopOpen = box.open; };
  const summary = document.createElement("summary");
  summary.textContent = wholeDiskText("跨盘增长前十 · 按增长量", "Top 10 growth across drives · by amount") +
    " (" + top.length + ")";
  // Drives without a baseline cannot rank. Naming them keeps "absent" from reading as "no growth".
  const unranked = views.filter((view) => !view.compared).map((view) => view.drive.letter);
  const note = document.createElement("small");
  note.textContent = wholeDiskText(
    "沿用当前搜索和最小增长量。父子目录只保留增长量较大的一项（相同时保留下级目录），各项互不包含。各盘按实际找到的扫描记录比较，区间可能不同。",
    "Follows the current search and minimum growth. Of nested folders, only the one with more growth is kept (the subfolder on a tie), so no entry contains another. Each drive uses the scans it actually has, so intervals can differ.") +
    (unranked.length ? wholeDiskText("暂无比较起点、未参与排行：" + unranked.join("、"),
      " Not ranked (no baseline yet): " + unranked.join(", ")) : "");
  box.append(summary, note);
  if (!top.length) {
    const empty = document.createElement("div");
    empty.className = "wholeDiskEmpty";
    empty.textContent = filtered
      ? wholeDiskText("没有符合当前搜索和最小增长量的增长目录", "No growing folders match the current search and minimum")
      : wholeDiskText("比较区间内没有目录增长", "No folders grew in the compared intervals");
    box.append(empty);
    return box;
  }
  const list = document.createElement("ol");
  const largest = top[0].row.growth;
  top.forEach(({ view: { drive, elapsed }, row }, index) => {
    const item = document.createElement("li");
    const rank = document.createElement("span");
    rank.className = "wholeDiskTopRank";
    rank.textContent = String(index + 1);
    const letter = document.createElement("strong");
    letter.textContent = drive.letter;
    letter.title = drive.letter + wholeDiskText(" 盘", " drive");
    const place = document.createElement("div");
    place.className = "wholeDiskTopPath";
    const path = button(place, esc(row.path), () => compareWholeDisk(row.path), "wholeDiskDrill");
    path.disabled = wholeDiskBusy || wholeDiskLoading;
    path.title = tr("查看子目录") + " · " + row.path;
    const period = document.createElement("small");
    period.textContent = wholeDiskText("比较区间 ", "Compared ") + date(drive.previousAt) + " → " + date(drive.at) +
      " · " + wholeDiskDuration(elapsed);
    place.append(period);
    const figures = document.createElement("div");
    figures.className = "wholeDiskTopGrowth";
    const amount = document.createElement("strong");
    const growth = deltaText(row.growth);
    amount.textContent = growth;
    amount.title = wholeDiskText("增长 ", "Growth ") + growth + " · " + wholeDiskText("增速 ", "Rate ") +
      wholeDiskRate(row.rate) + " · " + tr("当前大小 ") + size(row.bytes);
    const bar = document.createElement("span"); bar.className = "wholeDiskBar";
    const fill = document.createElement("span"); fill.style.width = `${(row.growth / largest) * 100}%`;
    bar.append(fill);
    figures.append(amount, bar);
    item.append(rank, letter, place, figures);
    const actions = document.createElement("div");
    actions.className = "wholeDiskTopActions";
    button(actions, tr("定位目录"), () => api("wholeDiskOpen", "", row.path));
    button(actions, wholeDiskText("复制路径", "Copy path"), () => copy(row.path));
    item.append(actions);
    list.append(item);
  });
  box.append(list);
  return box;
}

function wholeDiskSection({ drive, compared, elapsed, rows, matched, value }) {
  const section = document.createElement("section");
  section.className = "wholeDiskDrive";
  const note = (text) => {
    const line = document.createElement("div");
    line.className = "wholeDiskEmpty";
    line.textContent = text;
    section.append(line);
  };
  const heading = document.createElement("h3");
  heading.textContent = drive.letter + (compared ? tr(" 盘 · 增长排行") : tr(" 盘 · 初始目录大小"));
  const period = document.createElement("small");
  if (compared) {
    const span = document.createElement("strong");
    span.className = "wholeDiskSpan";
    span.textContent = wholeDiskText("比较时长 ", "Compared over ") + wholeDiskDuration(elapsed);
    period.append(span, " · " + date(drive.previousAt) + " → " + date(drive.at));
  } else period.append(date(drive.at));
  period.append(" · " + drive.unreadable.toLocaleString() + tr(" 项无法读取") +
    " · " + drive.links.toLocaleString() + tr(" 项联接已跳过"));
  section.append(heading, period);
  const hint = !compared
    ? wholeDiskRange === "last"
      ? wholeDiskText("暂无比较起点，以下为当前目录大小。再次扫描后显示增长量和每小时增速。",
        "No baseline yet. Showing current folder sizes. Scan again to see growth and hourly rates.")
      : wholeDiskText("所选范围内没有更早的扫描，以下为当前目录大小。",
        "No earlier scan in this range. Showing current folder sizes.")
    : !elapsed
      ? wholeDiskText("扫描时间顺序异常，无法计算每小时增速。", "Scan times are out of order, so hourly rates are unavailable.")
      : elapsed < 3600000
        ? wholeDiskText("比较时长不足 1 小时，每小时增速按比例换算。", "Under 1 hour compared. Hourly rates are extrapolated.")
        : "";
  if (hint) {
    const text = document.createElement("small");
    text.className = "wholeDiskHint";
    text.textContent = hint;
    section.append(text);
  }
  const hidden = matched - rows.length;
  if (!rows.length && !hidden) note(tr("没有可比较的增长目录"));
  const byRate = wholeDiskSort === "rate";
  const largest = Math.max(1, ...rows.map((row) => Math.abs(value(row) ?? 0)));
  for (const row of rows) {
    const line = document.createElement("div");
    line.className = "wholeDiskRow";
    const path = document.createElement("span"), figures = document.createElement("div");
    const amount = document.createElement("strong");
    path.textContent = path.title = row.path;
    const current = tr("当前大小 ") + size(row.bytes);
    let detail = "";
    amount.title = current + (row.unreadable ? " · " + tr("部分项目未计入") : "");
    if (!compared) amount.textContent = size(row.bytes) + (row.unreadable ? " *" : "");
    else if (row.growth == null) {
      amount.textContent = wholeDiskText("无法比较", "Not comparable");
      detail = current + (row.unreadable ? " *" : "");
    } else {
      const growth = deltaText(row.growth), rate = wholeDiskRate(row.rate);
      amount.textContent = byRate ? rate : growth;
      detail = (byRate ? growth : rate) + " · " + current;
      amount.title = wholeDiskText("增长 ", "Growth ") + growth + " · " + wholeDiskText("增速 ", "Rate ") + rate +
        " · " + wholeDiskText("比较时长 ", "Compared over ") + wholeDiskDuration(elapsed) + " · " + current;
    }
    figures.append(amount);
    const bar = document.createElement("span"); bar.className = "wholeDiskBar";
    const fill = document.createElement("span"); fill.className = (row.growth ?? 0) < 0 ? "decrease" : "";
    fill.style.width = `${Math.min(100, Math.abs(value(row) ?? 0) / largest * 100)}%`;
    bar.append(fill); figures.append(bar);
    if (detail) {
      const small = document.createElement("small");
      small.textContent = detail;
      figures.append(small);
    }
    line.append(path, figures);
    button(line, tr("查看子目录"), () => compareWholeDisk(row.path)).disabled = wholeDiskBusy || wholeDiskLoading;
    button(line, wholeDiskText("复制路径", "Copy path"), () => copy(row.path));
    section.append(line);
  }
  if (hidden) note(wholeDiskText("已隐藏 " + hidden.toLocaleString() + " 个未达最小增长量的目录",
    "Hidden below the minimum growth: " + hidden.toLocaleString()));
  return section;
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
    wholeDiskReport = wholeDiskNormalize(await api("wholeDiskScan"));
    wholeDiskReturn = null;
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
