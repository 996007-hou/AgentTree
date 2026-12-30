const pressureDialog = $("#pressureView");
let pressureDrive = "";
let pressureRequest = 0;

// Shares are computed only from values Windows reported in the same sample.
const pressureShare = (part, whole) =>
  whole > 0 ? Math.max(0, Math.min(100, (100 * part) / whole)) : 0;
const pressurePct = (n) => n.toFixed(1) + "%";

function pressureLevels(sample) {
  const d = sample.drive, m = sample.memory;
  return {
    disk: d && d.total > 0 ? pressureShare(d.total - d.free, d.total) : null,
    ram: m && m.physical > 0 ? pressureShare(m.physical - m.available, m.physical) : null,
    commit: m && m.limit > 0 ? pressureShare(m.commit, m.limit) : null,
  };
}

// Capacity bars expose their value as an ARIA meter with a text equivalent.
function pressureCapacity(label, used, total, detail) {
  const share = pressureShare(used, total);
  return '<div class="pressureMeter' + (share >= 90 ? " high" : "") + '"><div><strong>' +
    esc(label) + "</strong><span>" + pressurePct(share) + "</span></div>" +
    '<div class="pressureBar" role="meter" aria-label="' + esc(label) +
    '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + share.toFixed(1) +
    '" aria-valuetext="' + esc(pressurePct(share) + " · " + detail) + '"><span style="width:' +
    share + '%"></span></div><small>' + esc(detail) + "</small></div>";
}

function pressureMissing(label) {
  return '<div class="pressureMeter"><div><strong>' + esc(label) + "</strong></div><small>" +
    tr("无法读取系统内存") + "</small></div>";
}

// Relative bars compare items within one list. Each row also states its size in text,
// so the bar itself is decorative for assistive technology.
function pressureRelative(rows) {
  const largest = Math.max(1, ...rows.map((row) => row.bytes));
  return '<ul class="pressureList">' + rows.map((row) =>
    "<li><span>" + esc(row.label) + "</span><strong>" + size(row.bytes) + "</strong>" +
    '<span class="pressureRel" aria-hidden="true"><span style="width:' +
    pressureShare(row.bytes, largest) + '%"></span></span><small>' + esc(row.detail) + "</small></li>",
  ).join("") + "</ul>";
}

function renderPressureSample(series, index) {
  const sample = series[index], d = sample.drive, m = sample.memory;
  const current = index === series.length - 1;
  let html = "<h3>" + (current ? tr("当前容量") : tr("采样时的容量") + " · " + esc(stamp(sample.ms))) + "</h3>";
  html += '<div class="pressureMeters">' +
    pressureCapacity(tr("磁盘空间") + " " + pressureDrive, d.total - d.free, d.total,
      tr("已用 ") + size(d.total - d.free) + " / " + size(d.total) + " · " + tr("剩余 ") + size(d.free));
  if (m) {
    html += pressureCapacity(tr("物理内存"), m.physical - m.available, m.physical,
      tr("已用 ") + size(m.physical - m.available) + " / " + size(m.physical) + " · " +
      tr("可用内存 ") + size(m.available));
    html += pressureCapacity(tr("已提交内存"), m.commit, m.limit,
      tr("已提交 ") + size(m.commit) + tr(" · 提交上限 ") + size(m.limit));
  } else {
    html += pressureMissing(tr("物理内存")) + pressureMissing(tr("已提交内存"));
  }
  html += "</div>";

  const previous = series[index-1];
  function fileChange(name, bytes) {
    const before = previous?.drive.files?.[name]?.bytes;
    if (before == null || previous.drive.total !== d.total) return "";
    return " · " + tr("相比上次采样 ") + stamp(previous.ms) + " " + deltaText(bytes-before);
  }
  const files = Object.entries(d.files || {}).sort((a, b) => b[1].bytes - a[1].bytes);
  html += tr("<h3>系统文件大小</h3>");
  html += files.length
    ? '<p class="pressureNote">' + tr("条形按此列表最大项缩放。") + "</p>" +
      pressureRelative(files.map(([name, file]) => ({
        label: pressureDrive + "\\" + name,
        bytes: file.bytes,
        detail: tr("修改于 ") + date(file.time) + " · " + tr("占磁盘 ") +
          pressurePct(pressureShare(file.bytes, d.total)) + fileChange(name, file.bytes),
      })))
    : tr("<p>此盘未读到受监测的系统文件。</p>");

  if (d.temp) html += '<p class="pressureNote">' + tr("临时目录（仅顶层文件）") + " · " +
    tr("磁盘占用") + " " + size(d.temp.disk) + "</p>";
  const apps = sample.apps || [];
  html += tr("<h3>进程私有提交内存</h3>") + '<small class="pressureNote">' +
    tr("仅列出可读取的前 10 组进程，内存用量不能证明文件写入来源。") + '</small>';
  html += apps.length
    ? '<p class="pressureNote">' + tr("条形按此列表最大项缩放。") + "</p>" +
      pressureRelative(apps.map((app) => ({
        label: app.name,
        bytes: app.bytes,
        detail: (app.parent ? tr("上级 ") + app.parent + " · " : "") + app.count + tr(" 个进程") +
          (m && m.commit > 0 ? " · " + tr("占已提交 ") + pressurePct(pressureShare(app.bytes, m.commit)) : ""),
      })))
    : tr("<p>暂无可读取的进程数据。</p>");
  html += '<p class="pressureNote">' +
    tr("内存用量与文件大小使用各自的采样，无法据此确定哪个程序写入了文件。") + "</p>";
  $("#pressureSample").innerHTML = html;
}

// Plots only recorded samples. Missing memory readings break the line instead of
// being drawn as zero.
function pressureChart(series, selected, choose, fromMs) {
  const box = $("#pressureChart");
  if (series.length < 2) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  const start = series[0].ms, end = series.at(-1).ms, span = Math.max(1, end - start);
  const x = (ms) => ((400 * (ms - start)) / span).toFixed(1);
  const y = (v) => (116 - 1.08 * v).toFixed(1);
  const levels = series.map(pressureLevels);
  const lines = [
    ["disk", tr("磁盘已用") + " " + pressureDrive, "a"],
    ["ram", tr("物理内存已用"), "b"],
    ["commit", tr("已提交内存占上限"), "c"],
  ];
  let paths = "";
  for (const [key, , cls] of lines) {
    let d = "", pen = "M";
    series.forEach((sample, i) => {
      const v = levels[i][key];
      if (v == null) { pen = "M"; return; }
      d += pen + x(sample.ms) + " " + y(v) + " ";
      pen = "L";
    });
    if (d) paths += '<path class="' + cls + '" d="' + d.trim() + '"/>';
  }
  const label = tr("占用历史") + " · " + series.length + tr(" 次采样") + " · " +
    stamp(start) + " → " + stamp(end);
  box.innerHTML = "<h3>" + tr("占用历史") + " <small>" + series.length + tr(" 次采样") + " · " +
    tr("纵轴为 0–100%") + "</small></h3>" +
    '<svg viewBox="0 0 400 120" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' +
    (fromMs == null ? "" : '<rect x="' + x(fromMs) + '" width="' +
      Math.max(0, Number(x(series[selected].ms))-Number(x(fromMs))) + '" height="120" fill="var(--accent)" opacity=".12"/>') +
    '<path class="grid" d="M0 8H400 M0 62H400 M0 116H400"/>' + paths +
    '<path class="mark" d="M' + x(series[selected].ms) + ' 0V120"/></svg>' +
    '<div class="pressureAxis"><span>' + esc(stamp(start)) + "</span><span>" + esc(stamp(end)) + "</span></div>" +
    '<ul class="pressureLegend">' + lines.map(([, text, cls]) =>
      '<li class="' + cls + '"><span class="swatch" aria-hidden="true"></span>' + esc(text) + "</li>").join("") +
    "</ul><p class=\"pressureNote\">" + tr("点击曲线或在下拉列表中选择采样。") + "</p>";
  const svg = box.querySelector("svg");
  svg.onclick = (event) => {
    const rect = svg.getBoundingClientRect();
    const t = start + (span * (event.clientX - rect.left)) / rect.width;
    let nearest = 0;
    series.forEach((sample, i) => {
      if (Math.abs(sample.ms - t) < Math.abs(series[nearest].ms - t)) nearest = i;
    });
    choose(nearest);
  };
}

async function refreshPressure(targetMs, startMs) {
  const request = ++pressureRequest;
  const body = $("#pressureBody");
  $("#pressureRefresh").disabled = true;
  body.setAttribute("aria-busy", "true");
  body.textContent = tr("正在读取…");
  try {
    const { enabled, series } = await api("pressure", "", pressureDrive);
    if (!pressureDialog.open || request !== pressureRequest) return;
    body.innerHTML = tr('<p id="pressureHistoryNote"></p><section id="pressureChart" hidden></section>' +
      '<label class="pressurePick">采样时间（终点） <select id="pressureTime"></select></label>' +
      '<section id="comparison"><label class="pressurePick">变化排查 <select id="pressureRange">' +
      '<option value="previous">与上次采样比较</option><option value="peak">与近 10 分钟可用空间最高点比较</option>' +
      '<option value="custom">自选起点</option></select></label>' +
      '<label class="pressurePick" id="pressureFromLabel" hidden>比较起点 <select id="pressureFrom"></select></label>' +
      '<div id="pressureDelta" aria-live="polite"></div><button id="copyPressure">复制排查报告</button>' +
      '<div id="copyPressureStatus" role="status"></div></section><div id="pressureSample"></div>');
    $("#pressureHistoryNote").textContent = !enabled
      ? tr("当前仅显示实时用量，可在设置中开启 24 小时记录。")
      : series.length < 2
        ? tr("已开启 24 小时记录，至少 2 次采样后显示历史曲线。约每分钟采样一次。")
        : tr("在下拉列表切换最近 24 小时的采样。");
    if (!enabled) {
      button($("#pressureHistoryNote"), tr("打开记录设置"), () => {
        pressureDialog.close();
        openSettings("general");
      });
    }
    $("#comparison").hidden = series.length < 2;
    const range = $("#pressureRange"), from = $("#pressureFrom"), picker = $("#pressureTime");
    const note = $("#pressureHistoryNote"), originalNote = note.textContent;
    range.value = "peak";
    for (const [index, sample] of series.entries()) {
      const label = stamp(sample.ms);
      picker.add(new Option(label + (index === series.length - 1 ? tr(" · 当前") : ""), index));
      if (index < series.length - 1) from.add(new Option(label, index));
    }
    picker.disabled = series.length < 2;
    const update = () => {
      const index = picker.selectedIndex;
      const manual = range.value === "custom";
      $("#pressureFromLabel").hidden = !manual;
      if (manual) {
        for (const opt of from.options) opt.disabled = opt.index >= index;
      }
      const report = pressureComparison(series, index, range.value === "peak", manual ? from.selectedIndex : null);
      pressureChart(series, index, choose, report?.start);
      renderComparison(report);
    };
    const choose = (index, initial = false) => {
      if (!initial && enabled) note.textContent = originalNote;
      picker.selectedIndex = index;
      if (!initial && range.value === "custom" && from.selectedIndex >= index) from.selectedIndex = -1;
      update();
      renderPressureSample(series, index);
    };
    range.onchange = () => {
      note.textContent = originalNote;
      if (range.value === "custom") from.selectedIndex = picker.selectedIndex - 1;
      update();
    };
    from.onchange = () => { note.textContent = originalNote; update(); };
    picker.onchange = () => choose(picker.selectedIndex);
    let selected = series.length - 1;
    from.selectedIndex = selected - 1;
    if (enabled && Number.isFinite(targetMs)) {
      const end = nearestReading(series,targetMs);
      const start = nearestReading(series,startMs);
      if (end >= 0) selected = end;
      range.value = "custom";
      from.selectedIndex = start >= 0 && start < end ? start : -1;
      note.textContent = end < 0 ? tr("该时间附近没有采样，现显示当前用量。") :
        from.selectedIndex < 0 ? tr("无法匹配事件起点，请选择更早的采样。") :
        tr("已匹配最接近事件两端的采样，以显示时间为准。");
    }
    choose(selected, true);
  } catch (error) {
    if (request === pressureRequest) body.textContent = tr("读取失败。") + error;
  } finally {
    if (request === pressureRequest) {
      body.removeAttribute("aria-busy");
      $("#pressureRefresh").disabled = false;
    }
  }
}

function openPressure(letter, targetMs, startMs) {
  countFeature("pressure");
  pressureDrive = letter;
  $("#pressureTitle").textContent = letter + tr(" 盘占用排查");
  if (!pressureDialog.open) pressureDialog.showModal();
  refreshPressure(targetMs, startMs);
}
$("#pressureRefresh").onclick = refreshPressure;
$("#pressureClose").onclick = () => pressureDialog.close();

// Compare only readings from the same volume and only allocation sizes.
// Logical lengths, process memory and project estimates are never added here.
function pressureComparison(series, index, peak = false, custom = null) {
  const end = series[index];
  if (!end || !index) return null;
  let first = custom ?? index - 1;
  if (!Number.isInteger(first) || first < 0 || first >= index) return null;
  const matches = s => s.drive.id === end.drive.id && s.drive.total === end.drive.total &&
    Number.isFinite(s.drive.free) && s.ms < end.ms;
  if (!matches(series[first]) || !Number.isFinite(end.drive.free)) return null;
  if (custom !== null && !series.slice(first,index).every(matches)) return null;
  if (peak && custom === null) {
    if (end.ms - series[first].ms > 600000) return null;
    for (let i = first - 1; i >= 0; --i) {
      if (!matches(series[i]) || end.ms - series[i].ms > 600000) break;
      if (series[i].drive.free > series[first].drive.free) first = i;
    }
  }
  const start = series[first], changes = [], unknown = [];
  const before = start.drive.files || {}, after = end.drive.files || {};
  function add(name, a, b) {
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a >= 0 && b >= 0)
      changes.push({name, delta: b-a});
    else unknown.push(name);
  }
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)]))
    add(name, before[name]?.disk, after[name]?.disk);
  const a = start.drive.temp, b = end.drive.temp;
  if (a || b) {
    const same = a?.scope && JSON.stringify(a.scope) === JSON.stringify(b?.scope);
    add("%TEMP%", same ? a.disk : null, b?.disk);
  }
  changes.sort((a,b) => b.delta - a.delta);
  const used = start.drive.free - end.drive.free;
  const sum = changes.reduce((n, item) => n + item.delta, 0);
  return {start:start.ms, end:end.ms, used, changes, unknown, sum, remainder:used-sum};
}

function nearestReading(series, ms) {
  if (!Number.isFinite(ms)) return -1;
  let found = -1, distance = 90000;
  series.forEach((s,i) => {
    const gap = Math.abs(s.ms - ms);
    if (gap <= distance) { found = i; distance = gap; }
  });
  return found;
}

// Export only known system filenames and aggregate values, never raw samples.
function comparisonText(letter, report) {
  const {start,end,used,changes,unknown,sum,remainder} = report;
  const time = ms => date(ms) + ":" + String(new Date(ms).getSeconds()).padStart(2,"0");
  const safeLabel = name => name === "%TEMP%" ? tr("临时目录（仅顶层文件）") :
    ["pagefile.sys","swapfile.sys","hiberfil.sys","memory.dmp"].includes(name) ? name : tr("其他文件");
  const lines = ["AgentTree · " + letter + " " + tr("变化排查"),
    time(start) + " → " + time(end), tr("磁盘已用变化 ") + deltaText(used)];
  if (changes.length) {
    lines.push(tr("可比项目净变化 ") + deltaText(sum));
    for (const item of changes) lines.push(safeLabel(item.name) + "  " + deltaText(item.delta));
    lines.push(tr("其余净变化 ") + deltaText(remainder));
  } else lines.push(tr("没有两次都读到实际占用的文件。"));
  if (unknown.length) lines.push(tr("未计入差额计算 ") + unknown.map(safeLabel).join(" · "));
  lines.push(tr("仅比较两端实际占用，无法据此确定写入程序。"));
  return lines.join("\n");
}

function renderComparison(report) {
  const target = $("#pressureDelta");
  const copy = $("#copyPressure");
  const feedback = $("#copyPressureStatus");
  feedback.textContent = "";
  copy.disabled = !report;
  copy.onclick = async () => {
    const text = comparisonText(pressureDrive,report);
    try {
      await navigator.clipboard.writeText(text);
      feedback.textContent = tr("已复制到剪贴板");
    } catch {
      feedback.textContent = tr("请手动复制下方报告");
      const field = document.createElement("textarea");
      field.readOnly = true;
      field.value = text;
      feedback.append(field);
      field.select();
    }
  };
  if (!report) {
    target.textContent = tr("此时段缺少两次可比较的占用采样。");
    return;
  }
  const {start,end,used,changes,unknown,sum,remainder} = report;
  const peakValue = Math.max(1, ...changes.map(e => Math.abs(e.delta)));
  let html = '<div class="deltaHeader"><strong>' + tr("磁盘已用变化 ") + deltaText(used) +
    '</strong><small>' + stamp(start) + " → " + stamp(end) + '</small></div>';
  if (changes.length) {
    html += '<div class="deltaHeader"><span>' + tr("可比项目净变化 ") + deltaText(sum) +
      '</span><span>' + tr("其余净变化 ") + deltaText(remainder) + '</span></div>';
    for (const item of changes) {
      const label = item.name === "%TEMP%" ? tr("临时目录（仅顶层文件）") : item.name;
      html += '<div class="deltaLine"><span>' + esc(label) + '</span><div><i class="' +
        (item.delta > 0 ? "plus" : "minus") + '" style="width:' +
        (100 * Math.abs(item.delta) / peakValue) + '%"></i></div><strong>' + deltaText(item.delta) + '</strong></div>';
    }
  } else html += '<p>' + tr("没有两次都读到实际占用的文件。") + '</p>';
  if (unknown.length) html += '<small>' + tr("未计入差额计算 ") + esc(unknown.join(" · ")) + '</small>';
  html += '<p class="pressureNote">' + tr("条形按变化绝对值缩放。其余变化包含未监测文件、回收空间和采样误差。") + '</p>';
  target.innerHTML = html;
}
