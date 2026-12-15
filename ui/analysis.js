// Shares the explorer's current report, selection scope and units.
let period = 1;
let growthRoot = "";
const periodLabels = ["今日", "近 7 天", "近 30 天"];
const deltaText = (n) =>
  n === 0 ? "无变化" : (n > 0 ? "+" : "−") + size(Math.abs(n));
const stamp = (ms) =>
  date(ms).slice(5) + ":" + String(new Date(ms).getSeconds()).padStart(2, "0");
function renderAnalysis() {
  const area = $("#analysis");
  if (!stats || !stats.items.length) {
    area.innerHTML = stats
      ? "<h2>暂无工作目录</h2><p>添加目录后可在这里查看空间分布和变化。</p>"
      : refreshing
        ? "<p>正在统计工作目录…</p>"
        : "<p>按 F5 读取空间统计。</p>";
    return;
  }
  const { history: h } = stats,
    base = h.periods[period];
  const q = search.value.trim().toLowerCase();
  const match = (e) => e.path.toLowerCase().includes(q);
  const points = h.points.filter((p) => p.ms >= base.start);
  const valid = points.length >= 2 && !stats.incomplete;
  const change = valid ? points.at(-1)[metric] - points[0][metric] : null;
  const info = stats.incomplete
    ? "有目录不可用或读取失败，本次不记录历史"
    : h.reset >= base.start
      ? "目录范围变化，趋势从最近一次变更后开始"
      : "仅比较已记录的快照";
  const scroll = area.scrollTop;
  area.innerHTML = `
 <div class="analysisTitle"><h2>空间分析</h2><div class="metrics" id="units"></div></div>
 <div class="summaryLine"><strong>${size(stats.total[metric])}</strong><span>${stats.count.toLocaleString()} 个文件 · 已去重</span>
 <span id="net">${valid ? "净变化 " + deltaText(change) : stats.incomplete ? "统计不完整" : "暂无历史"}</span>
 <div class="metrics" id="period"></div></div>
 <div class="two">
   <section><h3>空间分布 <small>按独占大小</small></h3><div id="treemap"></div></section>
   <section><h3>占用趋势 <small>${periodLabels[period]}</small></h3><div id="trend"></div></section>
 </div>
 <div class="context">${info}${stats.skipped ? " · " + stats.skipped + " 项未计入" : ""} · 不代表整盘剩余空间</div>
 <section id="fileGrowth" class="lower"></section>
 <div class="two lower">
   <section><h3>目录增长排行 <small>含共享文件</small></h3><div id="growth"></div></section>
   <section><h3>大文件 <small>前 10 项 · 点击定位</small></h3><div id="largest"></div></section>
 </div>`;
  function toggle(group, label, active, fn) {
    const b = button($(group), label, fn);
    b.setAttribute("aria-pressed", String(active));
  }
  for (const k of ["disk", "logical"])
    toggle(
      "#units",
      k === "disk" ? "磁盘占用" : "文件大小",
      metric === k,
      () => {
        metric = k;
        renderAnalysis();
      },
    );
  periodLabels.forEach((label, i) =>
    toggle("#period", label, period === i, () => {
      period = i;
      renderAnalysis();
    }),
  );
  drawTrend(points, valid);
  drawMap();
  drawFileGrowth(match);
  const ranking = stats.items
    .filter(match)
    .map((item) => {
      const first = base.sizes[item.path.toLowerCase()];
      const initial = first?.size[metric];
      return {
        item,
        first,
        initial,
        isNew: first && first.ms > base.at,
        delta:
          !stats.incomplete && first && first.ms < h.now
            ? item.size[metric] - initial
            : null,
      };
    })
    .sort(
      (a, b) =>
        (b.delta ?? -Infinity) - (a.delta ?? -Infinity) ||
        b.item.size[metric] - a.item.size[metric],
    );
  const growth = $("#growth");
  for (const { item, first, initial, isNew, delta } of ranking) {
    const note = stats.incomplete
      ? "统计不完整"
      : !first
        ? "暂无历史"
        : (isNew ? "新增 · 初始 " : "基线 ") +
          size(initial) +
          " · " +
          stamp(first.ms);
    const amount =
      delta === null ? (isNew ? "新增目录" : "暂无历史") : deltaText(delta);
    const row = document.createElement("div");
    growth.append(row);
    const b = button(
      row,
      `<span>${esc(displayName(item.path))}<small>${note}</small></span><strong class="${delta > 0 ? "increase" : delta < 0 ? "decrease" : ""}">${amount}</strong>`,
      () => drill(item.path),
    );
    b.title = item.path;
    if (stats.growth) {
      const focus = button(
        row,
        "文件增长",
        () => {
          growthRoot = item.path;
          drawFileGrowth(match);
          $("#fileGrowth").scrollIntoView({ block: "nearest" });
        },
        "focusGrowth",
      );
      focus.title = "查看本次运行以来该目录的文件增长";
    }
  }
  const largest = $("#largest");
  for (const file of stats.largest[metric].filter(match)) {
    const parts = file.path.split("\\");
    const b = button(
      largest,
      `${glyph("E8A5")}<span>${esc(parts.at(-1))}<small>${esc(parts.at(-2))}</small></span><strong>${size(file.bytes)}</strong>${glyph("E8DA")}`,
      () => api("locate", "", file.path),
    );
    b.title = file.path;
  }
  for (const div of [growth, largest])
    if (!div.children.length)
      div.textContent = q ? "没有匹配的项目" : "暂无文件";
  area.scrollTop = scroll;
}
function drawFileGrowth(match) {
  const box = $("#fileGrowth"),
    data = stats.growth;
  if (!data) {
    box.innerHTML =
      "<h3>文件增长</h3><small>目录统计不完整，等待下一次完整扫描。</small>";
    return;
  }
  if (!Object.hasOwn(data.roots, growthRoot)) growthRoot = "";
  const plus = data.added[metric],
    minus = data.removed[metric];
  box.innerHTML = `<h3>文件增长 <small>本次运行 · 自 ${stamp(data.at)} 起 · 前 10 项</small>
    <select id="growthRoot" aria-label="筛选文件增长目录"><option value="">全部工作目录</option></select></h3>
    <div class="growthTotals">全部目录
      <span class="increase">增加 ${size(plus)}</span>
      <span class="decrease">减少 ${size(minus)}</span>
      <span>净变化 ${deltaText(plus - minus)}</span></div>
    <div id="changedFiles"></div>`;
  const roots = $("#growthRoot");
  for (const path of Object.keys(data.roots).sort()) {
    roots.add(new Option(path, path));
  }
  roots.value = growthRoot;
  roots.onchange = () => {
    growthRoot = roots.value;
    drawFileGrowth(match);
  };
  const files = (data.roots[growthRoot] || data.top)[metric];
  const list = $("#changedFiles");
  for (const f of files.filter(match)) {
    const path = f.path;
    const note =
      (f.before === null ? "新出现" : size(f.before)) +
      " → " +
      size((f.before || 0) + f.bytes);
    const b = button(
      list,
      `<span>${esc(name(path))}<small>${esc(path.slice(0, path.lastIndexOf("\\")))}</small></span>
      <small>${note}</small>
      <span class="growthBar"><span style="width:${(100 * f.bytes) / files[0].bytes}%"></span></span>
      <strong class="increase">${deltaText(f.bytes)}</strong>${glyph("E8DA")}`,
      async () => {
        try {
          await api("locate", "", path);
        } catch {
          notice("文件已移动或无法访问，请刷新后重试。");
        }
      },
    );
    b.title = "在资源管理器中定位 " + path;
  }
  if (!list.children.length)
    list.textContent = files.length
      ? "前 10 项中没有匹配的文件"
      : "从起算时间至今，所选范围内没有占用增加的文件。";
}
function drill(path) {
  go({ ...home, dirs: [path] });
}

function drawTrend(points, valid) {
  const box = $("#trend");
  if (!valid) {
    box.textContent = stats.incomplete
      ? "等待一次完整扫描"
      : "暂无历史 · 后续快照会显示变化";
    return;
  }
  const values = points.map((p) => p[metric]);
  const low = Math.min(...values),
    high = Math.max(...values);
  const start = points[0].ms,
    end = points.at(-1).ms;
  const xy = points.map((p) => [
    2 + (396 * (p.ms - start)) / (end - start),
    high === low ? 64 : 116 - (106 * (p[metric] - low)) / (high - low),
  ]);
  const coords = xy.map((pair) => pair.join(",")).join(" ");
  box.innerHTML = `<span>${size(high)}</span>
 <svg viewBox="0 0 400 128" preserveAspectRatio="none" role="img" aria-label="容量趋势">
 <path d="M0 10H400 M0 64H400 M0 116H400" stroke="var(--line)" stroke-dasharray="4 4"/>
 <polygon points="2,127 ${coords} 398,127" fill="currentColor" opacity=".10"/>
 <polyline points="${coords}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>
 </svg><span>${size(low)}</span><div><span>${stamp(start)}</span><span>${stamp(end)}</span></div>`;
  box.onmousemove = (e) => {
    const rect = box.getBoundingClientRect(),
      t = start + ((end - start) * (e.clientX - rect.left)) / rect.width;
    const near = points.reduce((a, b) =>
      Math.abs(t - a.ms) < Math.abs(t - b.ms) ? a : b,
    );
    box.title = stamp(near.ms) + " · " + size(near[metric]);
  };
}
function drawMap() {
  const map = $("#treemap");
  const all = stats.items
    .filter((e) => e.exclusive[metric] > 0)
    .sort((a, b) => b.exclusive[metric] - a.exclusive[metric]);
  const parts = all.slice(0, 11).map((e, i) => ({
    label: displayName(e.path),
    bytes: e.exclusive[metric],
    path: e.path,
    color: [
      "#116ab3",
      "#087b76",
      "#7052ae",
      "#a15912",
      "#9b4169",
      "#365e87",
      "#357148",
      "#5760aa",
      "#9b4e37",
      "#447589",
      "#815484",
    ][i],
  }));
  if (stats.shared[metric])
    parts.push({
      label: "共享文件",
      bytes: stats.shared[metric],
      color: "#545968",
    });
  if (all.length > 11)
    parts.push({
      label: "其他",
      bytes: all.slice(11).reduce((s, e) => s + e.exclusive[metric], 0),
      color: "#647487",
    });
  if (!parts.length) {
    map.textContent = "当前没有可计量的文件";
    return;
  }
  // Recursively divide the longer edge near half of the remaining byte count.
  function split(items, x, y, w, h) {
    if (items.length === 1) {
      const item = items[0];
      const b = button(
        map,
        "<span>" +
          esc(item.label) +
          "</span>" +
          (h > 22 ? size(item.bytes) : ""),
        item.path ? () => drill(item.path) : null,
      );
      b.disabled = !item.path;
      b.title = (item.path || item.label) + " · " + size(item.bytes);
      Object.assign(b.style, {
        left: x + "%",
        top: y + "%",
        width: w + "%",
        height: h + "%",
        background: item.color,
      });
      return;
    }
    const total = items.reduce((s, i) => s + i.bytes, 0);
    let sum = items[0].bytes,
      i = 1;
    while (
      i < items.length - 1 &&
      Math.abs(sum + items[i].bytes - total / 2) < Math.abs(sum - total / 2)
    ) {
      sum += items[i++].bytes;
    }
    const f = sum / total;
    if (w * 2 > h) {
      split(items.slice(0, i), x, y, w * f, h);
      split(items.slice(i), x + w * f, y, w * (1 - f), h);
    } else {
      split(items.slice(0, i), x, y, w, h * f);
      split(items.slice(i), x, y + h * f, w, h * (1 - f));
    }
  }
  split(
    parts.sort((a, b) => b.bytes - a.bytes),
    0,
    0,
    100,
    100,
  );
}
