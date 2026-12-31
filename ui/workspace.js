// A shared identity contributes once, even when only a subset of its roots is visible.
function scopeReport(report, entries) {
  if (!report) return null;
  const keys = new Set(entries.map(e => e.path.toLowerCase()));
  const byPath = new Map();
  const total = { disk: 0, logical: 0 };
  const shared = { disk: 0, logical: 0 };
  let count = 0, skipped = 0, unwatched = 0;
  for (const item of report.items) {
    const key = item.path.toLowerCase();
    if (!keys.has(key)) continue;
    byPath.set(key, { ...item, exclusive: { ...item.exclusive } });
    count += item.count;
    skipped += item.skipped;
    unwatched += Number(item.unwatched);
    total.disk += item.size.disk;
    total.logical += item.size.logical;
  }
  if (byPath.size !== keys.size) return null;
  for (const group of report.overlaps) {
    const owners = group.paths.map(p => byPath.get(p.toLowerCase())).filter(Boolean);
    if (!owners.length) continue;
    const extra = owners.length - 1;
    const target = extra ? shared : owners[0].exclusive;
    count -= extra * group.count;
    for (const unit of ["disk", "logical"]) {
      total[unit] -= extra * group.size[unit];
      target[unit] += group.size[unit];
    }
  }
  return { total, shared, count, skipped, unwatched, items: [...byPath.values()],
    sampledAt: report.sampledAt };
}

const pins = new Set(JSON.parse(localStorage.getItem("favorites") || "[]"));
const isPinned = entry => pins.has(entry.path.toLowerCase());
document.querySelector("#pin").onclick = () => {
  if (!selected || isDir()) return;
  const key = selected.path.toLowerCase();
  if (pins.has(key)) pins.delete(key);
  else pins.add(key);
  localStorage.setItem("favorites", JSON.stringify([...pins]));
  persistUiState();
  $rows.scrollTop = 0;
  showView();
};

function scanProgress() {
  const box = $("#progress"), bar = box.querySelector("progress"), label = box.querySelector("span");
  box.hidden = false;
  bar.removeAttribute("value");
  label.textContent = tr("正在统计工作目录…");
  label.title = "";
  let finished = false, busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const { paths, done, total, files } = await api("progress");
      if (finished || !total) return;
      bar.max = total;
      bar.value = done;
      label.title = paths.join("\n");
      label.textContent = (done === total ? tr("正在汇总") : tr("扫描中")) +
        " · " + done + "/" + total + tr(" 个目录 · 已处理约 ") +
        files.toLocaleString() + tr(" 个文件  ") + paths.map(displayName).join("、");
    } catch {
      // A missed progress tick should never interrupt the scan.
    } finally {
      busy = false;
    }
  }, 350);
  return () => {
    finished = true;
    clearInterval(timer);
    box.hidden = true;
  };
}

// Range and tool choices are kept in memory only, like the other analysis filters.
let recentDays = 7, recentTool = "";
const recentRanges = [
  { days: 1, zh: "今天", en: "Today", none: "No dated activity today" },
  { days: 3, zh: "近三天", en: "3 days", none: "No dated activity in the last three days" },
  { days: 7, zh: "近七天", en: "7 days", none: "No dated activity in the last seven days" },
];
// New recent-work copy carries both languages until locale.js gains matching entries.
const recentText = (zh, en) => (typeof language !== "undefined" && language === "en" ? en : zh);

// One record per tool, folder and local day at that day's latest time. Reads the link list only.
function recentRecords(entries, dayCount, tool, query, now = Date.now()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const days = new Map();
  for (let i = 0; i < dayCount; i++) {
    const day = new Date(today);
    day.setDate(day.getDate() - i);
    days.set(date(day.getTime()).slice(0, 10), []);
  }
  for (const entry of entries) {
    if (tool && entry.tool !== tool) continue;
    if (![entry.tool, entry.name, entry.path].join(" ").toLowerCase().includes(query)) continue;
    const latest = new Map();
    for (const time of [...(entry.recent || []), entry.time]) {
      if (!time) continue;
      const day = date(time).slice(0, 10);
      if (days.has(day) && time > (latest.get(day) || 0)) latest.set(day, time);
    }
    for (const [day, time] of latest) days.get(day).push({ ...entry, time });
  }
  for (const list of days.values()) list.sort((a, b) => b.time - a.time);
  const records = [...days.values()].flat();
  return { days, recordCount: records.length,
    folderCount: new Set(records.map(e => e.path.toLowerCase())).size };
}

function renderRecent() {
  const area = $("#analysis");
  const q = search.value.trim().toLowerCase();
  const rank = t => (tools.includes(t) ? tools.indexOf(t) : tools.length);
  const toolNames = [...new Set(links.map(e => e.tool))]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  if (recentTool && !toolNames.includes(recentTool)) recentTool = "";
  const range = recentRanges.find(r => r.days === recentDays) || recentRanges.at(-1);
  const { days, recordCount, folderCount } = recentRecords(links, range.days, recentTool, q);
  const tip = recentText("同一目录在多个工具或多天出现只计一次",
    "A folder used by several tools or on several days counts once");
  area.innerHTML = '<div class="analysisTitle"><h2>' + tr("最近工作") + "</h2><small>" +
    recentText("按工具和目录显示每天最后一次会话更新或登记",
      "Latest daily session update or registration by tool and folder") +
    '</small></div><div class="summaryLine"><span title="' + esc(tip) + '"><strong>' +
    folderCount + "</strong> " + tr("个目录") + " · " + recordCount + tr(" 条记录") + "</span></div>";
  const toggles = (parent, key, label, choices, current, choose) => {
    const group = document.createElement("div");
    group.className = "metrics";
    group.dataset.recent = key;
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    choices.forEach(([value, text], i) => {
      button(group, esc(text), () => {
        choose(value);
        renderRecent();
        // The redraw replaces these buttons, so keep keyboard focus on the same choice.
        area.querySelector('[data-recent="' + key + '"]')?.children[i]?.focus();
      }).setAttribute("aria-pressed", String(value === current));
    });
    parent.append(group);
  };
  toggles(area.querySelector(".analysisTitle"), "days", recentText("时间范围", "Time range"),
    recentRanges.map(r => [r.days, recentText(r.zh, r.en)]), range.days, v => { recentDays = v; });
  toggles(area.querySelector(".summaryLine"), "tool", recentText("按工具筛选", "Filter by tool"),
    [["", recentText("全部工具", "All tools")], ...toolNames.map(t => [t, t])], recentTool,
    v => { recentTool = v; });
  let index = 0;
  for (const [day, entries] of days) {
    const label = [tr("今天"), tr("昨天")][index++] || day.slice(5);
    if (!entries.length) continue;
    const section = document.createElement("section");
    section.className = "timeline";
    section.innerHTML = "<h3>" + label + "<small>" + entries.length + tr(" 条</small></h3>");
    for (const e of entries) {
      const row = button(section, "<time>" + date(e.time).slice(-5) + "</time><em>" +
        esc(e.name || name(e.path)) + "</em><small>" + esc(e.tool) +
        (e.temporary ? tr(" · 临时工作") : "") + "</small><small>" +
        (e.available ? size(measurement(e)?.size.disk) : tr("目录不可用")) + "</small>",
        () => {
          go({ ...home, tool: e.tool, temporary: e.temporary });
          focusItem(e);
        });
      row.title = e.path;
    }
    area.append(section);
  }
  if (!recordCount) {
    const empty = document.createElement("p");
    empty.textContent = q || recentTool ? tr("没有匹配的记录") :
      recentText(range.zh + "暂无带时间的工作记录", range.none);
    area.append(empty);
  }
  $("#count").textContent = recordCount + tr(" 条记录") + " · " + folderCount + tr(" 个目录");
  $("#detail").textContent = tr("点击记录定位工作目录");
}

// New labels carry their own English text until locale.js gains matching entries.
const columnText = (zh, en) => (typeof language !== "undefined" && language === "en" ? en : zh);
const columnLimit = (px) => Math.max(72, Math.min(2400, Math.round(px)));
let columnScrollReady = false, columnScrollExpected = 0;

function attachColumnResize(cols, inside) {
  const prefix = inside ? "file" : "project";
  const style = cols.parentElement.style;
  const headers = [...cols.querySelectorAll("button:not(.columnReset)")];
  const rows = $("#rows");
  const keys = [], appliers = [];
  const resetAll = document.createElement("button");
  const updateResetAll = () => {
    resetAll.hidden = !keys.some(key => Number(localStorage.getItem(key)) > 0);
  };
  for (let i = 0; i < 5; i++) {
    const property = `--column-${i}`;
    const key = i === 0 ? prefix + "NameWidth" : prefix + "ColumnWidth" + i;
    const apply = (width) => {
      if (width > 0) style.setProperty(property, columnLimit(width) + "px");
      else style.removeProperty(property);
    };
    const saved = Number(localStorage.getItem(key));
    apply(i < headers.length && saved > 0 ? saved : 0);
    if (i >= headers.length) continue;
    keys.push(key);
    appliers.push(apply);
    const header = headers[i], last = i === headers.length - 1;
    header.style.gridColumn = String(i + 1);
    header.classList.toggle("lastColumn", last);
    const grip = document.createElement("span");
    grip.className = last ? "columnGrip last" : "columnGrip";
    grip.style.gridColumn = String(i + 1);
    grip.tabIndex = 0;
    grip.title = tr("拖动调整列宽，双击恢复默认");
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-label", tr("调整列宽") + " · " + header.textContent.trim());
    grip.setAttribute("aria-orientation", "vertical");
    cols.append(grip);
    const width = () => header.getBoundingClientRect().width;
    let current = 0;
    const resize = (px, save) => {
      current = columnLimit(px);
      apply(current);
      if (save) {
        localStorage.setItem(key, String(current));
        persistUiState();
        updateResetAll();
      }
    };
    // Keep the dragged edge on screen, including the last column at the right border.
    const reveal = () => {
      const edge = header.offsetLeft + header.offsetWidth;
      if (edge > rows.scrollLeft + rows.clientWidth) rows.scrollLeft = edge - rows.clientWidth;
      syncColumnScroll();
    };
    const reset = () => {
      localStorage.removeItem(key);
      persistUiState();
      apply(0);
      updateResetAll();
      syncColumnScroll();
    };
    grip.ondblclick = reset;
    grip.onkeydown = (e) => {
      if (e.key === "Enter") reset();
      if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 48 : 12;
        resize(width() + (e.key === "ArrowLeft" ? -step : step), true);
        reveal();
      }
    };
    grip.onpointerdown = (e) => {
      if (e.button !== 0) return;
      const start = e.clientX, initial = width();
      let moved = false, done = false;
      const root = document.documentElement;
      // A click or the first half of a double-click must not save a width.
      const finish = () => {
        if (done) return;
        done = true;
        grip.onpointermove = grip.onlostpointercapture = null;
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        root.classList.remove("columnResizing");
        if (moved && grip.isConnected) resize(current, true);
      };
      grip.setPointerCapture(e.pointerId);
      root.classList.add("columnResizing");
      grip.onpointermove = (move) => {
        if (!moved && Math.abs(move.clientX - start) < 2) return;
        moved = true;
        resize(initial + move.clientX - start, false);
        reveal();
      };
      grip.onlostpointercapture = finish;
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    };
  }
  resetAll.type = "button";
  resetAll.className = "columnReset";
  resetAll.innerHTML = '<i aria-hidden="true">&#xE7A7;</i>';
  resetAll.title = columnText("恢复全部默认列宽（双击分隔线只恢复单列）",
    "Reset all column widths (double-click a divider to reset one)");
  resetAll.setAttribute("aria-label", columnText("恢复全部默认列宽", "Reset all column widths"));
  resetAll.style.gridColumn = String(headers.length || 1);
  resetAll.onclick = () => {
    for (const key of keys) localStorage.removeItem(key);
    for (const apply of appliers) apply(0);
    persistUiState();
    updateResetAll();
    headers[0]?.focus({ preventScroll: true });
    syncColumnScroll();
  };
  updateResetAll();
  cols.append(resetAll);
  if (!columnScrollReady) {
    columnScrollReady = true;
    rows.addEventListener("scroll", syncColumnScroll, { passive: true });
    cols.addEventListener("scroll", followColumnScroll, { passive: true });
  }
  syncColumnScroll();
  // Rows repaint after the header, so align again once their width has settled.
  requestAnimationFrame(syncColumnScroll);
}

function syncColumnScroll() {
  const cols = $("#columns"), rows = $("#rows");
  if (cols.scrollLeft !== rows.scrollLeft) cols.scrollLeft = rows.scrollLeft;
  columnScrollExpected = cols.scrollLeft;
}

// Focus can scroll the hidden-overflow header on its own; pull the rows along with it.
function followColumnScroll() {
  const cols = $("#columns");
  if (Math.abs(cols.scrollLeft - columnScrollExpected) < 1) return;
  $("#rows").scrollLeft = cols.scrollLeft;
  syncColumnScroll();
}

function renderDashboard() {
  const area = $("#analysis"), scroll = area.scrollTop;
  const filter = search.value.trim().toLowerCase();
  const matches = (...values) => values.join(" ").toLowerCase().includes(filter);
  const byPath = new Map();
  for (const link of links) {
    const key = link.path.toLowerCase();
    const entry = byPath.get(key) || {path: link.path, tools: new Set(), temporary: true, time: 0};
    entry.tools.add(link.tool);
    if (!entry.name || !link.temporary) entry.name = link.name || name(link.path);
    entry.temporary &&= !!link.temporary;
    if (link.time > entry.time) entry.time = link.time;
    byPath.set(key, entry);
  }
  const entries = [...byPath.values()].sort((a,b) => b.time - a.time);
  const projects = entries.filter(e => !e.temporary);
  const visible = entries.filter(e => matches(e.path, e.name, ...e.tools));
  const open = analysis => go({...home, analysis});
  area.replaceChildren();
  const node = (parent, tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  };
  const dash = node(area, "div", "dashboard");
  const heading = node(dash, "div", "analysisTitle");
  node(heading, "h2", "", tr("首页"));
  node(heading, "small", "", stats?.sampledAt ? tr("统计于 ") + stamp(stats.sampledAt) :
    refreshing ? tr("正在统计工作目录…") : tr("按 F5 读取空间统计。"));
  const cards = node(dash, "div", "dashCards");
  function card(label, value, action) {
    const b = button(cards, "", action);
    node(b,"small","",tr(label));
    node(b,"strong","",value);
  }
  card("已登记项目", projects.length, () => go(home));
  card("临时工作", entries.length-projects.length, () => go({...home, temporary:true}));
  card("磁盘占用 · 已去重", stats?.total ? size(stats.total.disk)+(stats.incomplete ? " *" : "") : "—", () => open(true));
  const h = stats?.history, base = h?.periods?.[0];
  const comparable = h && new Date(h.now).toDateString() === new Date().toDateString() && (h.comparable ?? !stats.incomplete);
  const points = comparable && base ? h.points.filter(p => p.ms >= base.start) : [];
  const change = points.length > 1 ? deltaText(points.at(-1).disk - points[0].disk) : "—";
  card(stats?.incomplete ? "今日可比目录净变化" : "今日目录净变化", change, () => { period = 0; open(true); });
  if (stats?.incomplete) node(dash,"small","",tr("* 部分项目未计入，增长仅比较完整目录。"));
  const panel = (label, action, parent = dash) => {
    const part = node(parent,"section","dashPanel");
    const head = node(part,"h3","");
    node(head,"span","",tr(label));
    button(head,tr("查看全部 →"),action);
    return part;
  };
  const capacity = panel("磁盘总览", () => open("drives"));
  const drives = node(capacity,"div","dashDrives");
  for (const d of [...(diskReport?.rows || [])].filter(d => d.total > 0).sort((a,b) => a.free/a.total-b.free/b.total)) {
    const b = button(drives,"",() => openPressure(d.letter));
    const ratio = d.free/d.total;
    const title = node(b,"div","dashPair");
    node(title,"strong","",d.letter);
    node(title,"small","",tr("剩余 ") + (ratio*100).toFixed(1)+"%");
    const bar = node(b,"div","dashBar");
    node(bar,"i",ratio < 0.1 ? "critical" : "").style.width = (1-ratio)*100+"%";
    node(b,"small","",size(d.free)+tr(" 可用，共 ")+size(d.total));
    const first = d.history?.[0];
    if (first && first.ms < diskReport.at) {
      const trend = node(b,"div","dashCurve");
      trend.innerHTML = diskCurve(d,diskReport.at);
      const diff = d.free-first.free;
      node(trend,"span",diff < 0 ? "loss" : "",deltaText(diff));
      trend.title = tr("可用空间变化") + " · " + stamp(first.ms) + " → " + stamp(diskReport.at);
    }
    b.title = tr("占用排查");
  }
  if (!drives.childElementCount) node(drives,"small","",tr("暂无磁盘采样"));
  const grid = node(dash,"div","dashLists");
  const recent = panel("最近项目", () => go(home),grid);
  const growth = panel("今日目录增长", () => { period = 0; open(true); },grid);
  const temporary = panel("临时工作", () => go({...home, temporary:true}));
  function row(parent,path,detail,value) {
    const b = button(parent,"",() => drill(path),"dashPair");
    b.title = path;
    const text = node(b,"span","");
    node(text,"span","",byPath.get(path.toLowerCase()).name);
    node(text,"small","",detail);
    node(b,"strong","",value);
    return b;
  }
  for (const part of [recent,temporary]) {
    const items = visible.filter(e => e.temporary === (part === temporary)).slice(0,5);
    for (const e of items) row(part,e.path,[...e.tools].join(" · "),e.time ? date(e.time).slice(5) : "—");
    if (!items.length) node(part,"small","",tr("暂无匹配目录"));
  }
  const excluded = new Set((h?.excluded || []).map(e => e.path));
  const keys = new Set(visible.map(e => e.path.toLowerCase()));
  const gains = comparable && base ? directoryRanking(stats.items, base, h, comparable, excluded, "disk")
    .filter(r => r.delta > 0 && keys.has(r.item.path.toLowerCase())).slice(0,5) : [];
  for (const g of gains) {
    const b = row(growth,g.item.path,tr("自 ") + stamp(g.first.ms),deltaText(g.delta));
    const bar = node(b.firstChild,"div","dashBar");
    node(bar,"i","").style.width = 100*g.delta/gains[0].delta+"%";
  }
  if (!gains.length) node(growth,"small","",points.length < 2 ? tr("暂无可比较的今日记录") : tr("没有匹配的增长目录"));
  $("#count").textContent = visible.length + tr(" 个目录");
  $("#detail").textContent = tr("搜索项目、工具或路径，容量卡片始终显示全局统计。");
  area.scrollTop = scroll;
}
