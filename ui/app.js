const $ = (s) => document.querySelector(s);
const api = (action, tool = "", path = "") =>
  window.__TAURI__.core.invoke("explorer", { action, tool, path });
const experimental = ["Claude Code", "Cursor", "VS Code"];
const tools = ["Codex", "Antigravity", "WorkBuddy", ...experimental];
const glyph = (n) => '<i aria-hidden="true">&#x' + n + ";</i>";
const folder =
  '<svg viewBox="0 0 32 27" aria-hidden="true"><path fill="#dc9318" d="M1 5Q1 2 4 2H12L16 6H28Q31 6 31 9V22Q31 25 28 25H4Q1 25 1 22Z"/><path fill="#ffbf37" d="M1 4Q1 1 4 1H12L16 5H28Q31 5 31 8H1Z"/><rect x="3" y="8" width="26" height="10" rx="1" fill="#fff3ce"/><rect x="1" y="10" width="30" height="14" rx="2" fill="#ffd45b"/></svg>';
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const icon = ["E943", "E7C1", "E8B7"];
const $rows = $("#rows"),
  search = $("#search"),
  dlg = $("dialog"),
  select = $("select");
const home = { tool: "", drive: "", dirs: [] };
let stack = [home],
  cursor = 0,
  links = [],
  files = [],
  shown = [],
  selected,
  order = "time",
  sign = -1,
  seq = 0;
let globalStats = null;
const scopedStats = new Map();
const folderStatsJobs = new Map();
const folderListings = new Map();
const folderListingJobs = new Map();
let refreshing = false;
let pendingImportRefresh = false;
const here = () => stack[cursor];
const collapsed = new Set();
const isDir = () => here().dirs.length > 0;
const name = (p) => p.split("\\").filter(Boolean).pop() || p;
const displayName = (path) =>
  links.find(
    (entry) =>
      entry.path.toLowerCase() === path.toLowerCase() &&
      (!here().tool || entry.tool === here().tool) &&
      entry.name,
  )?.name || name(path);
const drive = (p) => p.slice(0, 2).toUpperCase();
let noticeTimer;
function notice(text = "", duration = 0) {
  clearTimeout(noticeTimer);
  noticeTimer = duration ? setTimeout(() => notice(), duration) : null;
  $("#notice").textContent = text;
  $("#notice").hidden = !text;
}
window.onunhandledrejection = (e) => notice(tr("操作失败，请重试。") + e.reason);
const button = (parent, html, fn, cls = "") => {
  const b = document.createElement("button");
  b.innerHTML = html;
  b.className = cls;
  b.onclick = fn;
  parent.append(b);
  return b;
};
function tree() {
  const nav = $("nav"),
    v = here();
  nav.replaceChildren();
  button(nav, glyph("E80F") + tr("首页"), () => go({...home, analysis:"dashboard"}),
    v.analysis === "dashboard" ? "on" : "");
  button(
    nav,
    glyph("E8B7") +
      tr("全部工作目录<small>") +
      new Set(
        links.filter((l) => !l.temporary).map((l) => l.path.toLowerCase()),
      ).size +
      "</small>",
    () => go(home),
    !v.tool && !v.temporary && !v.analysis && !v.drive && !v.favorites ? "on" : "",
  );
  button(
    nav,
    glyph("EDA2") + tr("磁盘总览"),
    () => go({ ...home, analysis: "drives" }),
    v.analysis === "drives" ? "on" : "",
  ).id = "drives";
  button(nav, glyph("E9D2") + tr("全盘增长检测"),
    () => go({ ...home, analysis: "wholeDisk" }),
    v.analysis === "wholeDisk" ? "on" : "");
  button(
    nav,
    glyph("E9D2") + tr("空间分析"),
    () => go({ ...home, analysis: true }),
    v.analysis === true ? "on" : "",
  ).id = "analyze";
  button(nav, glyph("E9D9") + tr("项目空间体检"), () => go({...home, analysis:"health"}),
    v.analysis === "health" ? "on" : "");
  button(nav, glyph("E823") + tr("最近工作"), () => go({ ...home, analysis: "recent" }),
    v.analysis === "recent" ? "on" : "");
  button(nav, glyph("E735") + tr("收藏夹<small>") +
    new Set(links.filter(isPinned).map(e => e.path.toLowerCase())).size + "</small>",
    () => go({ ...home, favorites: true }), v.favorites ? "on" : "");
  nav.append(document.createElement("hr"));
  tools.forEach((t, i) => {
    if (experimental.includes(t) && !links.some(entry => entry.tool === t)) return;
    const group = document.createElement("div");
    group.className = "group";
    nav.append(group);
    const list = links.filter((l) => l.tool === t && !l.temporary);
    const temporary = links.filter((l) => l.tool === t && l.temporary).length;
    const folded = collapsed.has(t);
    const toggle = button(
      group,
      glyph(folded ? "E76C" : "E70D"),
      () => {
        folded ? collapsed.delete(t) : collapsed.add(t);
        tree();
      },
      "toggle",
    );
    toggle.title = (folded ? tr("展开 ") : tr("折叠 ")) + t;
    toggle.disabled = !list.length && !temporary;
    button(
      group,
      glyph(icon[i] || "E943") + t + (experimental.includes(t) ? tr(" · 实验") : "") + "<small>" + list.length + "</small>",
      () => {
        collapsed.delete(t);
        go({ ...home, tool: t });
      },
      v.tool === t && !v.drive && !v.temporary ? "on" : "",
    );
    if (!folded && (!experimental.includes(t) || temporary))
      button(
        nav,
        glyph("E81C") + tr("临时工作<small>") + temporary + "</small>",
        () => go({ ...home, tool: t, temporary: true }),
        "drive " + (v.tool === t && v.temporary ? "on" : ""),
      );
    if (!folded)
      for (const d of [...new Set(list.map((l) => drive(l.path)))].sort()) {
        button(
          nav,
          glyph("EDA2") +
            esc(d) +
            tr(" 盘<small>") +
            list.filter((l) => drive(l.path) === d).length +
            "</small>",
          () => go({ tool: t, drive: d, dirs: [] }),
          "drive " + (v.tool === t && v.drive === d ? "on" : ""),
        );
      }
  });
}
function crumbs() {
  const bar = $("#crumb"),
    v = here();
  bar.innerHTML = glyph("E8B7");
  const add = (text, dest) => {
    if (bar.children.length > 1)
      bar.insertAdjacentHTML("beforeend", glyph("E76C"));
    button(bar, esc(text), () => go(dest));
  };
  if (v.analysis === "dashboard") add(tr("首页"), v);
  else add(tr("全部工作目录"), home);
  if (v.favorites) add(tr("收藏夹"), { ...home, favorites: true });
  if (v.analysis === "health") add(tr("项目空间体检"),v);
  else if (v.analysis === "recent") add(tr("最近工作"), v);
  else if (v.analysis === "wholeDisk") add(tr("全盘增长检测"), v);
  else if (v.analysis && v.analysis !== "dashboard") add(v.analysis === "drives" ? tr("磁盘总览") : tr("空间分析"), v);
  if (v.tool) add(v.tool, { ...home, tool: v.tool });
  if (v.temporary) add(tr("临时工作"), { ...home, tool: v.tool, temporary: true });
  if (v.drive) add(v.drive + tr(" 盘"), { ...v, dirs: [] });
  v.dirs.forEach((p, i) =>
    add(displayName(p), { ...v, dirs: v.dirs.slice(0, i + 1) }),
  );
  bar.scrollLeft = bar.scrollWidth;
  $("#back").disabled = !cursor;
  $("#forward").disabled = cursor === stack.length - 1;
  $("#up").disabled = !v.tool && !v.temporary && !isDir() && !v.analysis && !v.drive && !v.favorites;
}

function go(dest, offset = 0) {
  if (noticeTimer) notice();
  if (offset) cursor += offset;
  else if (JSON.stringify(here()) !== JSON.stringify(dest)) {
    stack.splice(++cursor, Infinity, dest);
  }
  const v = here();
  countFeature(v.analysis === true ? "analysis" : v.analysis ||
    (v.favorites ? "favorites" : isDir() ? "folder" : v.tool || v.drive ? "scope" : "home"));
  selected = null;
  $("#analysis").scrollTop = 0;
  search.value = "";
  order = isDir() ? "name" : "time";
  sign = isDir() ? 1 : -1;
  $rows.scrollTop = 0;
  showView();
}
function parent() {
  const v = here();
  if (isDir()) go({ ...v, dirs: v.dirs.slice(0, -1) });
  else if (v.drive)
    go(v.tool ? { ...v, drive: "" } : { ...home, analysis: "drives" });
  else go(home);
}
function scopeKey(view = here()) {
  return view.dirs.at(-1)?.toLowerCase() || "";
}
function showReadError(error) {
  notice(tr("无法读取，请检查路径、磁盘连接和访问权限。") + error);
}
async function showView() {
  const id = ++seq;
  const current = here();
  const path = current.dirs.at(-1);
  stats = path ? scopedStats.get(scopeKey()) || null
    : current.analysis ? globalStats : scopeReport(globalStats, roots());
  measured = new Map(
    (stats?.items || (!path ? globalStats?.items : null) || []).map((item) => [
      item.path.toLowerCase(),
      item,
    ]),
  );
  files = path ? folderListings.get(path)?.items || [] : [];
  tree();
  crumbs();
  render();
  if (current.analysis === "drives") loadDiskTrend();
  if (!path) return;
  const key = scopeKey(current);
  if (!scopedStats.has(key)) {
    if (!folderStatsJobs.has(key)) {
      const job = api("folderStats", "", path).then(report => {
        if (folderStatsJobs.get(key) === job && Array.isArray(report?.items)) scopedStats.set(key, report);
      });
      folderStatsJobs.set(key, job);
      job.finally(() => {
        if (folderStatsJobs.get(key) === job) folderStatsJobs.delete(key);
      }).catch(() => {});
    }
    const job = folderStatsJobs.get(key);
    render();
    job.then(() => {
      if (id === seq && scopedStats.has(key)) showView();
    }).catch(error => {
      if (id === seq) { render(); showReadError(error); }
    });
  }
  if (folderListings.has(path)) return;
  $("#empty").hidden = false;
  $("#empty").textContent = tr("正在读取文件列表…");
  try {
    if (!folderListingJobs.has(path)) {
      const job = api("browse", "", path).then(result => {
        if (folderListingJobs.get(path) === job) folderListings.set(path, result);
        return result;
      });
      folderListingJobs.set(path, job);
      job.finally(() => {
        if (folderListingJobs.get(path) === job) folderListingJobs.delete(path);
      }).catch(() => {});
    }
    const result = await folderListingJobs.get(path);
    if (id !== seq) return;
    files = result.items;
    if (result.skipped) notice(result.skipped + tr(" 个项目无法读取"));
    render();
  } catch (error) {
    if (id === seq) {
      render();
      showReadError(error);
    }
  }
}
async function readLinks() {
  links = await api("list");
  await showView();
}
async function refresh(force = false, afterImport = false) {
  if (refreshing) {
    if (afterImport) pendingImportRefresh = true;
    return;
  }
  refreshing = true;
  $("#refresh").disabled = true;
  updateSnapshotTime();
  let finishProgress;
  try {
    links = await api("list");
    if (!force || afterImport) await showView();
    if (!force && !localStorage.getItem("previewOffered")) {
      if (!links.length && !$("dialog[open]")) await openHistory();
      localStorage.setItem("previewOffered", "1");
    }
    finishProgress = scanProgress();
    const report = await api(force ? "rescan" : "overview");
    globalStats = report;
    if (report.saveFailed) notice(tr("统计已完成，但文件增长起点保存失败，请检查可用空间。"));
    if (report.diskReport && (!diskReport || report.diskReport.at >= diskReport.at)) diskReport = report.diskReport;
    if (force) {
      scopedStats.clear();
      folderStatsJobs.clear();
      folderListings.clear();
      folderListingJobs.clear();
    }
    await showView();
    if (typeof checkStatus === "function") checkStatus().catch(showReadError);
  } catch (error) {
    showReadError(error);
  } finally {
    finishProgress?.();
    refreshing = false;
    if (pendingImportRefresh) {
      pendingImportRefresh = false;
      await refresh(true, true);
    } else {
      $("#refresh").disabled = false;
      updateSnapshotTime();
    }
  }
}
function updateSnapshotTime() {
  if (here().analysis === "wholeDisk") {
    $("#snapshotTime").textContent = "";
    return;
  }
  const time = stats?.sampledAt;
  const label = $("#snapshotTime");
  label.textContent = refreshing
    ? tr(" · 正在更新统计…")
    : time
      ? tr(" · 统计于 ") + date(time) + tr(" · F5 更新")
      : "";
}
function roots() {
  const m = new Map(),
    v = here();
  const projects = v.temporary && !v.tool ? new Set(links.filter(l => !l.temporary).map(l => l.path.toLowerCase())) : null;
  for (const l of links) {
    if (projects?.has(l.path.toLowerCase())) continue;
    if (v.favorites && !isPinned(l)) continue;
    if (
      !v.favorites && !v.analysis &&
      (v.temporary ? !l.temporary : l.temporary && (v.tool || !v.drive))
    )
      continue;
    if ((v.tool && l.tool !== v.tool) || (v.drive && drive(l.path) !== v.drive))
      continue;
    const k = l.path.toLowerCase();
    if (!m.has(k))
      m.set(k, {
        ...l,
        name: l.name || name(l.path),
        drive: drive(l.path),
        tools: [],
        dir: true,
      });
    m.get(k).tools.push(l.tool);
  }
  return [...m.values()];
}
function date(ms) {
  if (!ms) return "—";
  const d = new Date(ms),
    pad = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    "/" +
    pad(d.getMonth() + 1) +
    "/" +
    pad(d.getDate()) +
    " " +
    pad(d.getHours()) +
    ":" +
    pad(d.getMinutes())
  );
}
function size(bytes) {
  if (bytes == null) return "—";
  const i = Math.min(4, Math.floor(Math.log2(Math.max(bytes, 1)) / 10));
  return (
    (bytes / 1024 ** i).toFixed(i ? 1 : 0) +
    " " +
    ["B", "KB", "MB", "GB", "TB"][i]
  );
}
let stats = null,
  measured = new Map(),
  metric = "disk";
const palette = [
  "#1677d2",
  "#0d998b",
  "#8463ce",
  "#d6881e",
  "#bc5084",
  "#8997a6",
];
const measurement = (e) => measured.get(e.path.toLowerCase());
function focusItem(item) {
  search.value = "";
  render();
  const i = shown.findIndex(
    (e) => e.path.toLowerCase() === item.path.toLowerCase(),
  );
  if (i < 0) return;
  choose(i);
  scrollToRow(i);
  $rows.focus();
}
function chart() {
  const box = $("#usage");
  box.hidden = !isDir() && !roots().length;
  if (box.hidden) return;
  for (const k of ["disk", "logical"])
    $("#" + k).setAttribute("aria-pressed", metric === k);
  const segments = $("#segments"),
    legend = $("#legend"),
    warning = $("#warning");
  segments.replaceChildren();
  legend.replaceChildren();
  warning.hidden = true;
  $("#total").textContent = stats
    ? size(stats.total[metric])
    : refreshing
      ? tr("正在统计…")
      : tr("按 F5 统计当前范围");
  $("#meta").textContent = stats
    ? stats.count.toLocaleString() + tr(" 个文件 · 已去重")
    : "";
  $("#distribution").hidden =
    !stats ||
    !stats.total[metric] ||
    $("#fold").getAttribute("aria-expanded") === "false";
  if (!stats) return;
  const warnings = [];
  if (stats.skipped)
    warnings.push(
      tr("有 ") + stats.skipped + tr(" 项未计入（链接或无法读取），* 表示统计不完整"),
    );
  if (stats.unwatched)
    warnings.push(stats.unwatched + tr(" 个目录未能监听，定期重试"));
  warning.textContent = warnings.join(" · ");
  warning.hidden = !warnings.length;
  const total = stats.total[metric];
  if (!total) return;
  const ranked = stats.items
    .filter((e) => e.exclusive[metric] > 0)
    .sort((a, b) => b.exclusive[metric] - a.exclusive[metric]);
  const parts = ranked.slice(0, 4).map((item, i) => ({
    item,
    label: displayName(item.path),
    bytes: item.exclusive[metric],
    color: palette[i],
  }));
  if (stats.shared[metric])
    parts.push({
      label: tr("共享文件"),
      bytes: stats.shared[metric],
      color: palette[4],
    });
  if (ranked.length > 4)
    parts.push({
      label: tr("其他"),
      bytes: ranked.slice(4).reduce((n, e) => n + e.exclusive[metric], 0),
      color: palette[5],
    });
  for (const { label, item, bytes, color } of parts) {
    const pct = (100 * bytes) / total;
    const title =
      label +
      " · " +
      size(bytes) +
      " · " +
      pct.toFixed(1) +
      "%" +
      (item
        ? tr("（独占，点击定位）")
        : label === tr("共享文件")
          ? tr("（多个项目共同引用的文件）")
          : tr("（其余项目）"));
    const action = item ? () => focusItem(item) : null;
    const segment = button(segments, "", action);
    segment.style.width = pct + "%";
    segment.style.background = color;
    segment.setAttribute("aria-label", title);
    const key = button(
      legend,
      "<u></u><em>" + esc(label) + "</em>" + size(bytes),
      action,
    );
    key.firstChild.style.background = color;
    for (const el of [segment, key]) {
      el.title = title;
      el.disabled = !item;
    }
  }
}
for (const k of ["disk", "logical"])
  $("#" + k).onclick = () => {
    metric = k;
    render();
  };
$("#fold").onclick = () => {
  const b = $("#fold"),
    was = b.getAttribute("aria-expanded") === "true";
  b.setAttribute("aria-expanded", String(!was));
  chart();
};
function render() {
  updateSnapshotTime();
  const analysis = !!here().analysis;
  $("#pin").hidden = analysis || isDir();
  $("#analysis").hidden = !analysis;
  $("article").classList.toggle("analyzing", analysis);
  search.placeholder =
    here().analysis === "wholeDisk" ? tr("搜索盘符或目录路径") : here().analysis === "drives"
      ? tr("筛选盘符")
      : ["recent","dashboard","health"].includes(here().analysis) ? tr("搜索项目或工具")
      : analysis
        ? tr("筛选目录和文件排行")
        : tr("搜索当前列表");
  if (analysis) {
    selected = null;
    $("#gitBtn").disabled =
      $("#locate").disabled =
      $("#remove").disabled =
      $("#copyPath").hidden =
        true;
    $("#count").textContent = roots().length + tr(" 个目录");
    $("#detail").textContent = tr("仅统计已登记的工作目录");
    $("#detail").title = "";
    if (here().analysis === "drives") renderDisks();
    else if (here().analysis === "wholeDisk") renderWholeDisk();
    else if (here().analysis === "recent") renderRecent();
    else if (here().analysis === "dashboard") renderDashboard();
    else if (here().analysis === "health") renderHealth();
    else renderAnalysis();
    return;
  }
  chart();
  const dir = isDir(),
    cols = $("#columns");
  const columns = dir
    ? { name: tr("名称"), time: tr("修改日期"), type: tr("类型") }
    : { name: tr("名称"), time: tr("最近会话"), drive: tr("盘符"), tool: tr("使用工具") };
  columns.usage = metric === "disk" ? tr("磁盘占用") : tr("文件大小");
  $("article").classList.toggle("inside", dir);
  cols.replaceChildren();
  for (const [k, title] of Object.entries(columns)) {
    button(
      cols,
      title + (k === order ? glyph(sign === 1 ? "E70E" : "E70D") : ""),
      () => {
        sign = k === order ? -sign : ["time", "usage"].includes(k) ? -1 : 1;
        order = k;
        render();
      },
    );
  }
  attachColumnResize(cols, dir);
  const q = search.value.trim().toLowerCase();
  shown = (dir ? files : roots()).filter((e) =>
    [e.name, e.path, e.tools?.join(" ")].join(" ").toLowerCase().includes(q),
  );
  for (const e of shown) {
    const item = measurement(e);
    e.usage =
      item?.size[metric] ?? (!e.dir && metric === "logical" ? e.bytes : null);
    e.type = e.dir
      ? tr("文件夹")
      : e.name.includes(".")
        ? e.name.split(".").pop().toUpperCase()
        : tr("文件");
  }
  shown.sort((a, b) => {
    const av = a[order] ?? "",
      bv = b[order] ?? "";
    return (
      (!dir && Number(isPinned(b)) - Number(isPinned(a))) ||
      Number(b.dir) - Number(a.dir) ||
      sign *
        (["time", "usage"].includes(order)
          ? Number(av) - Number(bv)
          : collator.compare(String(av), String(bv)))
    );
  });
  paintRows();
  updateEmpty(dir, q);
}
const collator = new Intl.Collator("zh-CN", { numeric: true });
const rowHeight = 39;
let lastStart = -1;
function paintRows(scroll = false) {
  const dir = isDir(),
    windowed = shown.length > 160;
  const start = windowed
    ? Math.max(0, Math.floor($rows.scrollTop / rowHeight) - 12)
    : 0;
  if (scroll && start === lastStart) return;
  lastStart = start;
  const end = windowed
    ? Math.min(
        shown.length,
        start + Math.ceil($rows.clientHeight / rowHeight) + 30,
      )
    : shown.length;
  const spacer = (n) =>
    n
      ? '<div aria-hidden="true" style="height:' + n * rowHeight + 'px"></div>'
      : "";
  $rows.innerHTML =
    spacer(start) +
    shown
      .slice(start, end)
      .map(
        (e, i) =>
          '<div class="row" role="option" data-index="' +
          (start + i) +
          '"><span>' +
          (e.dir ? folder : glyph("E8A5")) +
          "<em>" +
          (!dir && isPinned(e) ? "★ " : "") + esc(e.name) +
          "</em></span><span>" +
          date(e.time) +
          "</span><span>" +
          esc(dir ? e.type : e.drive) +
          "</span>" +
          (dir
            ? ""
            : "<span><em>" +
              esc(e.available ? e.tools.join(" · ") : tr("目录不可用")) +
              "</em></span>") +
          meter(e) +
          "</div>",
      )
      .join("") +
    spacer(shown.length - end);
  if (selected)
    rowAt(shown.indexOf(selected))?.setAttribute("aria-selected", "true");
}
const rowAt = (i) => $rows.querySelector('[data-index="' + i + '"]');
function scrollToRow(i) {
  if (!rowAt(i)) {
    $rows.scrollTop = i * rowHeight;
    paintRows();
  }
  rowAt(i)?.scrollIntoView({ block: "nearest" });
}
$rows.onscroll = () => {
  if (shown.length > 160) paintRows(true);
};
new ResizeObserver(() => {
  if (shown.length > 160 && !here().analysis) paintRows();
}).observe($rows);
function updateEmpty(dir, q) {
  $("#count").textContent = shown.length + (dir ? tr(" 个项目") : tr(" 个目录"));
  const empty = $("#empty");
  empty.hidden = !!shown.length;
  if (!shown.length) {
    empty.replaceChildren();
    if (!q && !dir && here().favorites) empty.textContent = tr("选中工作目录，点击「收藏」即可在这里查看并置顶。");
    else if (q || dir) empty.textContent = q ? tr("没有匹配的项目") : tr("此文件夹为空");
    else {
      empty.innerHTML =
        tr('<img src="brand.svg" width="80" alt=""><h2>把工作目录加入 AgentTree</h2><p><span id="autoIntro">从本机工具导入已有项目，或手动选择目录。</span><br>只添加目录引用，文件保留在原位置。</p>');
      button(empty, tr("导入历史"), () => openHistory(), "primary");
      button(empty, tr("选择文件夹"), () => promptFor("add"));
      button(empty, tr("自动登记设置"), () => $("#settingsBtn").click());
    }
  }
  choose(shown.findIndex((e) => e.path === selected?.path));
}
function meter(e) {
  const item = measurement(e);
  if (isDir() && e.usage == null && folderStatsJobs.has(scopeKey()))
    return tr("<span>统计中…</span>");
  if (e.available === false || e.usage == null || (!e.usage && item?.skipped))
    return "<span>—</span>";
  const pct = stats?.total[metric] ? (100 * e.usage) / stats.total[metric] : 0;
  const tip = item
    ? tr("磁盘占用 ") +
      size(item.size.disk) +
      tr(" · 文件大小 ") +
      size(item.size.logical) +
      tr(" · 含共享文件")
    : "";
  return (
    '<span class="meter" title="' +
    tip +
    '"><span><u style="width:' +
    pct +
    '%"></u></span>' +
    size(e.usage) +
    (item?.skipped ? "*" : "") +
    "</span>"
  );
}
function choose(i) {
  $rows
    .querySelector("[aria-selected=true]")
    ?.setAttribute("aria-selected", "false");
  selected = shown[i];
  rowAt(i)?.setAttribute("aria-selected", "true");
  $("#detail").textContent =
    selected?.path || here().dirs.at(-1) || tr("选中项目查看完整路径");
  $("#detail").title = $("#detail").textContent;
  $("#copyPath").hidden = !selected && !isDir();
  $("#locate").disabled = !selected || selected.available === false;
  $("#remove").disabled = !selected || isDir();
  const pin = $("#pin");
  pin.disabled = !selected || isDir();
  const pinned = selected && !isDir() && isPinned(selected);
  pin.title = pinned ? tr("取消收藏和置顶") : tr("收藏并置顶");
  pin.innerHTML = pinned ? glyph("E735") + tr("已收藏") : glyph("E734") + tr("收藏");
  $("#gitBtn").disabled = isDir()
    ? false
    : !selected || selected.available === false;
}
async function enter() {
  if (!selected) return;
  if (selected.dir) go({ ...here(), dirs: [...here().dirs, selected.path] });
  else await promptFor("open");
}
$rows.onclick = (e) => {
  const r = e.target.closest(".row");
  choose(r ? +r.dataset.index : -1);
};
$rows.ondblclick = (e) => {
  if (e.target.closest(".row")) enter();
};
$rows.onkeydown = (e) => {
  if (e.key === "Enter") enter();
  if (!e.altKey && ["ArrowDown", "ArrowUp"].includes(e.key)) {
    e.preventDefault();
    const i = Math.max(
      0,
      Math.min(
        shown.length - 1,
        shown.indexOf(selected) + (e.key === "ArrowDown" ? 1 : -1),
      ),
    );
    choose(i);
    scrollToRow(i);
  }
};
search.oninput = () => {
  $rows.scrollTop = 0;
  render();
};
$("#back").onclick = () => go(null, -1);
$("#forward").onclick = () => go(null, 1);
$("#up").onclick = parent;
$("#profileClose").onclick = () => $("#profileDialog").close();
$("#refresh").onclick = () => here().analysis === "wholeDisk" ? scanWholeDisk() : refresh(true);
$("#locate").onclick = () => api("locate", "", selected.path);
$("#copyPath").onclick = () => copy($("#detail").textContent);
async function copy(text) {
  await navigator.clipboard.writeText(text);
  notice(tr("已复制到剪贴板"), 2000);
}
function theme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  $("#theme").innerHTML = glyph(dark ? "E706" : "E708");
}
theme(
  localStorage.theme
    ? localStorage.theme === "dark"
    : matchMedia("(prefers-color-scheme:dark)").matches,
);
$("#theme").onclick = () => {
  const dark = !document.documentElement.classList.contains("dark");
  theme(dark);
  localStorage.theme = dark ? "dark" : "light";
  persistUiState();
};
document.onkeydown = (e) => {
  if ($("dialog[open]")) return;
  const action = e.altKey
    ? { ArrowLeft: "back", ArrowRight: "forward", ArrowUp: "up" }[e.key]
    : e.key === "F5"
      ? "refresh"
      : null;
  if (action) {
    e.preventDefault();
    $("#" + action).click();
  }
  if (e.ctrlKey && e.key === "f") {
    e.preventDefault();
    search.focus();
  }
};
async function promptFor(mode) {
  if (mode === "add" || mode === "ai") countFeature(mode);
  const path = selected?.path,
    preview = $("#preview"),
    ok = $("#ok");
  const [title, intro, label] = {
    ai: [
      tr("让 AI 登记"),
      tr("选择工具和登记范围，然后复制提示词或打开批量导入。"),
      tr("复制提示词"),
    ],
    add: [tr("添加工作目录"), tr("选择使用这个目录的工具。"), tr("选择文件夹")],
    remove: [
      tr("移除目录引用"),
      tr("仅解除所选工具与目录的关联，原文件将保留。"),
      tr("移除引用"),
    ],
    open: [
      tr("打开文件"),
      tr("系统将通过默认程序打开此文件。请只打开可信文件。"),
      tr("打开"),
    ],
  }[mode];
  dlg.querySelector("h2").textContent = title;
  $("#intro").textContent = intro;
  ok.textContent = label;
  select.hidden = mode === "open";
  select.innerHTML = (mode === "remove" ? selected.tools : tools)
    .map((t) => "<option>" + esc(t) + "</option>")
    .join("");
  if (here().tool && !select.hidden) select.value = here().tool;
  preview.textContent = ["remove", "open"].includes(mode) ? path : "";
  dlg.returnValue = "cancel";
  ok.disabled = false;
  select.onchange = null;
  const modes = $("#registrationModes");
  const openBulk = $("#openBulkImport");
  const currentMode = $("#registerCurrent");
  const bulkMode = $("#registerAll");
  modes.hidden = mode !== "ai";
  openBulk.hidden = true;
  if (mode === "ai") {
    let bulk = false;
    let request = 0;
    const updatePrompt = async () => {
      const id = ++request;
      const tool = select.value;
      currentMode.setAttribute("aria-pressed", String(!bulk));
      bulkMode.setAttribute("aria-pressed", String(bulk));
      openBulk.hidden = !bulk;
      select.hidden = bulk;
      if (bulk) {
        preview.textContent =
          tr("请打开 AgentTree，进入「导入历史」。预览会列出本机支持的工具所关联的候选目录。核对后点击「全选当前结果」，再点击「导入所选」。请保留原文件，最后告诉我实际登记了多少条关联。");
        ok.disabled = false;
        return;
      }
      ok.disabled = true;
      try {
        const command = await api("registerCommand", tool);
        if (request !== id) return;
        preview.textContent =
          tr("请只登记当前 ") +
          tool +
          tr(" 项目或对话。有项目的，请在项目根目录运行。一次性任务请在已确认的独立产物目录运行。没有明确目录就先告诉我。请用 PowerShell 运行以下命令，并回复登记结果。\n\n") +
          command;
        ok.disabled = false;
      } catch (e) {
        if (request === id) preview.textContent = tr("未能生成登记命令。") + e;
      }
    };
    select.onchange = updatePrompt;
    currentMode.onclick = () => {
      bulk = false;
      updatePrompt();
    };
    bulkMode.onclick = () => {
      bulk = true;
      updatePrompt();
    };
    openBulk.onclick = () => {
      dlg.close("cancel");
      openHistory();
    };
    updatePrompt();
  }
  dlg.onclose = async () => {
    if (dlg.returnValue !== "ok") return;
    const t = select.value;
    if (mode === "ai") return copy(preview.textContent);
    if (mode === "open") return api("open", "", path);
    if (mode === "add") {
      const p = await api("pick");
      if (!p) return;
      await api("add", t, p);
    } else if (mode === "remove") await api("remove", t, path);
    go(mode === "remove" ? here() : home);
    refresh(true, true);
  };
  dlg.showModal();
}
for (const mode of ["add", "ai", "remove"])
  $("#" + mode).onclick = () => promptFor(mode);
$("#extras").addEventListener("beforetoggle", (event) => {
  if (event.newState !== "open") return;
  const rect = $("#more").getBoundingClientRect();
  $("#extras").style.left = rect.left + "px";
  $("#extras").style.top = rect.bottom + 5 + "px";
});
$("#extras").addEventListener("click", () => $("#extras").hidePopover(), true);
document.addEventListener("DOMContentLoaded", async () => { if (await initializeUiState()) {
    if (localStorage.getItem("startPage") !== "folders") stack[0] = {...home, analysis:"dashboard"};
    refresh();
  } }, {once:true});
