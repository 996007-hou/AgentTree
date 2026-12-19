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

function renderRecent() {
  const area = $("#analysis");
  const q = search.value.trim().toLowerCase();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = new Map();
  for (let i = 0; i < 7; i++) {
    const day = new Date(today);
    day.setDate(day.getDate() - i);
    days.set(date(day.getTime()).slice(0, 10), []);
  }
  for (const entry of links) {
    if (![entry.tool, entry.name, entry.path].join(" ").toLowerCase().includes(q)) continue;
    const latest = new Map();
    for (const time of [...(entry.recent || []), entry.time]) {
      if (!time) continue;
      const day = date(time).slice(0, 10);
      if (days.has(day) && time > (latest.get(day) || 0)) latest.set(day, time);
    }
    for (const [day, time] of latest) days.get(day).push({ ...entry, time });
  }
  area.innerHTML = tr('<div class="analysisTitle"><h2>最近工作</h2><small>近 7 天 · 按工具和目录显示每天最后一次会话更新或登记</small></div>');
  let count = 0, index = 0;
  for (const [day, entries] of days) {
    const label = [tr("今天"), tr("昨天")][index++] || day.slice(5);
    if (!entries.length) continue;
    count += entries.length;
    const section = document.createElement("section");
    section.className = "timeline";
    section.innerHTML = "<h3>" + label + "<small>" + entries.length + tr(" 条</small></h3>");
    for (const e of entries.sort((a, b) => b.time - a.time)) {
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
  if (!count) area.append(q ? tr("没有匹配的记录") : tr("近七天暂无带时间的工作记录"));
  $("#count").textContent = count + tr(" 条记录");
  $("#detail").textContent = tr("点击记录定位工作目录");
}

function attachColumnResize(cols, inside) {
  const prefix = inside ? "file" : "project";
  const style = cols.parentElement.style;
  const headers = [...cols.querySelectorAll("button")];
  const rows = $("#rows");
  for (let i = 0; i < 5; i++) {
    const property = `--column-${i}`;
    const key = i === 0 ? prefix + "NameWidth" : prefix + "ColumnWidth" + i;
    const apply = (width) => {
      if (width > 0) style.setProperty(property, width + "px");
      else style.removeProperty(property);
    };
    apply(i < headers.length ? Number(localStorage.getItem(key)) : 0);
    if (i >= headers.length) continue;
    const header = headers[i];
    header.style.gridColumn = String(i + 1);
    const grip = document.createElement("span");
    grip.className = "columnGrip";
    grip.style.gridColumn = String(i + 1);
    grip.tabIndex = 0;
    grip.title = tr("拖动调整列宽，双击恢复默认");
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-label", tr("调整列宽") + " · " + header.textContent.trim());
    grip.setAttribute("aria-orientation", "vertical");
    cols.append(grip);
    const width = () => header.getBoundingClientRect().width;
    const resize = (px, save) => {
      const value = Math.max(72, Math.min(2400, Math.round(px)));
      apply(value);
      if (save) { localStorage.setItem(key, String(value)); persistUiState(); }
    };
    const reset = () => { localStorage.removeItem(key); persistUiState(); apply(0); };
    grip.ondblclick = reset;
    grip.onkeydown = (e) => {
      if (e.key === "Enter") reset();
      if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        resize(width() + (e.key === "ArrowLeft" ? -12 : 12), true);
      }
    };
    grip.onpointerdown = (e) => {
      if (e.button !== 0) return;
      const start = e.clientX, initial = width();
      grip.setPointerCapture(e.pointerId);
      grip.onpointermove = (move) => resize(initial + move.clientX - start, false);
      grip.onlostpointercapture = () => {
        grip.onpointermove = null;
        resize(width(), true);
      };
    };
  }
  rows.addEventListener("scroll", syncColumnScroll);
  cols.scrollLeft = rows.scrollLeft;
}

function syncColumnScroll() { $("#columns").scrollLeft = $("#rows").scrollLeft; }
