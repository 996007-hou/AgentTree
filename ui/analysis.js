// Shares the explorer's current report, selection scope and units.
let period = 1;
let growthRoot = "";
const periodLabels = [tr("今日"), tr("近 7 天"), tr("近 30 天")];
const deltaText = (n) =>
  n === 0 ? tr("无变化") : (n > 0 ? "+" : "−") + size(Math.abs(n));
const stamp = (ms) =>
  date(ms).slice(5) + ":" + String(new Date(ms).getSeconds()).padStart(2, "0");
function renderAnalysis() {
  const area = $("#analysis");
  if (!stats || !stats.items.length) {
    area.innerHTML = stats
      ? tr("<h2>暂无工作目录</h2><p>添加目录后可在这里查看空间分布和变化。</p>")
      : refreshing
        ? tr("<p>正在统计工作目录…</p>")
        : tr("<p>按 F5 读取空间统计。</p>");
    return;
  }
  const { history: h } = stats,
    base = h.periods[period];
  const q = search.value.trim().toLowerCase();
  const match = (e) => e.path.toLowerCase().includes(q);
  const points = h.points.filter((p) => p.ms >= base.start);
  const excluded = h.excluded || [];
  const comparable = h.comparable ?? !stats.incomplete;
  const valid = points.length >= 2 && comparable;
  const excludedPaths = new Set(excluded.map(e => e.path));
  const change = valid ? points.at(-1)[metric] - points[0][metric] : null;
  const info = stats.incomplete
    ? (comparable ? tr("趋势仅统计 ") + (stats.items.length - excluded.length) + tr(" 个可完整读取的目录") : tr("本次没有可完整统计的目录"))
    : h.reset >= base.start
      ? tr("目录范围变化，趋势从最近一次变更后开始")
      : tr("仅比较已记录的快照");
  const scroll = area.scrollTop;
  area.innerHTML = `
 <div class="analysisTitle"><h2>${tr("空间分析")}</h2><div class="metrics" id="units"></div></div>
 <div class="summaryLine"><strong>${size(stats.total[metric])}</strong><span>${stats.count.toLocaleString()} ${tr("个文件 · 已去重")}</span>
 <span id="net">${valid ? (stats.incomplete ? tr("可比目录净变化 ") : tr("净变化 ")) + deltaText(change) : !comparable ? tr("统计不完整") : points.length ? tr("已记录起点") : tr("暂无历史")}</span>
 <div class="metrics" id="period"></div></div>
 <div class="two">
   <section><h3>${tr("空间分布")} <small>${tr("按独占大小")}</small></h3><div id="treemap"></div></section>
   <section><h3>${tr("占用趋势")} <small>${periodLabels[period]}</small></h3><div id="trend"></div></section>
 </div>
 <div class="context">${info}${stats.skipped ? " · " + stats.skipped + tr(" 项未计入") : ""} · ${tr("不代表整盘剩余空间")}</div>
 <section id="fileGrowth" class="lower"></section>
 <div class="two lower">
   <section><h3>${tr("目录增长排行")} <small>${tr("含共享文件")}</small></h3><div id="growth"></div></section>
   <section><h3>${tr("大文件")} <small>${tr("前 10 项 · 点击定位")}</small></h3><div id="largest"></div></section>
 </div>`;
  function toggle(group, label, active, fn) {
    const b = button($(group), label, fn);
    b.setAttribute("aria-pressed", String(active));
  }
  for (const k of ["disk", "logical"])
    toggle(
      "#units",
      k === "disk" ? tr("磁盘占用") : tr("文件大小"),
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
  if (excluded.length) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = tr("已排除 ") + excluded.length + tr(" 个目录 · ") +
      excluded.reduce((n, e) => n + e.missing, 0) + tr(" 项未读到，检查访问权限或磁盘连接后按 F5 重试");
    details.append(summary);
    for (const e of excluded) {
      const line = document.createElement("div");
      line.textContent = e.path + " · " + e.missing + tr(" 项未读到");
      details.append(line);
    }
    area.querySelector(".context").append(details);
  }
  drawTrend(points, valid, comparable);
  drawMap();
  drawFileGrowth(match);
  const ranking = directoryRanking(stats.items.filter(match), base, h, comparable, excludedPaths, metric);
  const growth = $("#growth");
  for (const { item, first, initial, isNew, delta } of ranking) {
    const note = !comparable || excludedPaths.has(item.path)
      ? tr("统计不完整")
      : !first
        ? tr("暂无历史")
        : (isNew ? tr("新增 · 初始 ") : tr("基线 ")) +
          size(initial) +
          " · " +
          stamp(first.ms);
    const amount =
      delta === null ? (isNew ? tr("新增目录") : tr("暂无历史")) : deltaText(delta);
    const row = document.createElement("div");
    growth.append(row);
    const b = button(
      row,
      `<span>${esc(displayName(item.path))}<small>${note}</small></span><strong class="${delta > 0 ? "increase" : delta < 0 ? "decrease" : ""}">${amount}</strong>`,
      () => drill(item.path),
    );
    b.title = item.path;
    if (stats.growth && Object.hasOwn(stats.growth.roots, item.path)) {
      const focus = button(
        row,
        tr("文件增长"),
        () => {
          growthRoot = item.path;
          drawFileGrowth(match);
          $("#fileGrowth").scrollIntoView({ block: "nearest" });
        },
        "focusGrowth",
      );
      focus.title = tr("查看比较起点以来该目录的文件增长");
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
      div.textContent = q ? tr("没有匹配的项目") : tr("暂无文件");
  area.scrollTop = scroll;
}
function drawFileGrowth(match) {
  const box = $("#fileGrowth"),
    data = stats.growth;
  if (!data) {
    box.innerHTML =
      tr("<h3>文件增长</h3><small>没有可比较的完整目录，请检查访问权限后按 F5 重试。</small>");
    return;
  }
  if (!Object.hasOwn(data.roots, growthRoot)) growthRoot = "";
  const plus = data.added[metric],
    minus = data.removed?.[metric];
  const coverage = stats.incomplete ? tr("完整目录 ") + Object.keys(data.roots).length + "/" + stats.items.length : tr("全部目录");
  box.innerHTML = `<h3>${tr("文件增长")} <small>${tr("自")} ${date(data.at)} ${tr("起 · 前 10 项")}</small>
    <select id="growthRoot" aria-label="${tr("筛选文件增长目录")}"><option value="">${tr("全部工作目录")}</option></select></h3>
    <div class="growthTotals">${coverage}
      <span class="increase">${tr("增加")} ${size(plus)}</span>
      ${minus == null ? tr("部分目录不可读，暂不计算减少和净变化") :
        `<span class="decrease">${tr("减少")} ${size(minus)}</span>
        <span>${tr("净变化")} ${deltaText(plus - minus)}</span>`}</div>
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
      (f.before === null ? tr("新出现") : size(f.before)) +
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
          notice(tr("文件已移动或无法访问，请刷新后重试。"));
        }
      },
    );
    b.title = tr("在资源管理器中定位 ") + path;
  }
  if (!list.children.length)
    list.textContent = files.length
      ? tr("前 10 项中没有匹配的文件")
      : tr("从起算时间至今，所选范围内没有占用增加的文件。");
}
function drill(path) {
  go({ ...home, dirs: [path] });
}

function drawTrend(points, valid, comparable) {
  const box = $("#trend");
  if (!valid) {
    if (!comparable) {
      box.textContent = tr("没有可比较的完整目录，请查看下方未读到的项目。");
    } else if (points.length) {
      const first = points[0];
      box.innerHTML = tr('<strong>已记录起点 · ') + size(first[metric]) +
        '</strong><span>' + stamp(first.ms) + '</span>' +
        tr('<span>下次启动或按 F5 更新后显示趋势。1 分钟内相同读数会合并。</span>');
    } else {
      box.textContent = tr("此时段暂无记录，按 F5 更新统计。");
    }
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
 <svg viewBox="0 0 400 128" preserveAspectRatio="none" role="img" aria-label="${tr("容量趋势")}">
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
      label: tr("共享文件"),
      bytes: stats.shared[metric],
      color: "#545968",
    });
  if (all.length > 11)
    parts.push({
      label: tr("其他"),
      bytes: all.slice(11).reduce((s, e) => s + e.exclusive[metric], 0),
      color: "#647487",
    });
  paintMap(map,parts);
}

function paintMap(map,parts) {
  if (!parts.length) {
    map.textContent = tr("当前没有可计量的文件");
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
        item.action || (item.path ? () => drill(item.path) : null),
      );
      b.disabled = !item.path && !item.action;
      b.title = item.tip || (item.path || item.label) + " · " + size(item.bytes);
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

function directoryRanking(items, base, h, comparable, excludedPaths, metric) {
  return items
    .map((item) => {
      const first = base.sizes[item.path.toLowerCase()];
      const initial = first?.size[metric];
      return {
        item,
        first,
        initial,
        isNew: first && first.ms > base.at,
        delta:
          comparable && !excludedPaths.has(item.path) && first && first.ms < h.now
            ? item.size[metric] - initial
            : null,
      };
    })
    .sort(
      (a, b) =>
        (b.delta ?? -Infinity) - (a.delta ?? -Infinity) ||
        b.item.size[metric] - a.item.size[metric],
    );
}
