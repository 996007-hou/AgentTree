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

  const apps = sample.apps || [];
  html += tr("<h3>进程私有提交内存</h3>");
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
function pressureChart(series, selected, choose) {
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

async function refreshPressure(targetMs) {
  const request = ++pressureRequest;
  const body = $("#pressureBody");
  $("#pressureRefresh").disabled = true;
  body.setAttribute("aria-busy", "true");
  body.textContent = tr("正在读取…");
  try {
    const { enabled, series } = await api("pressure", "", pressureDrive);
    if (!pressureDialog.open || request !== pressureRequest) return;
    body.innerHTML = tr('<p id="pressureHistoryNote"></p><section id="pressureChart" hidden></section>' +
      '<label class="pressurePick">采样时间 <select id="pressureTime"></select></label><div id="pressureSample"></div>');
    $("#pressureHistoryNote").textContent = !enabled
      ? tr("当前仅显示实时用量，可在设置中开启 24 小时记录。")
      : series.length < 2
        ? tr("已开启 24 小时记录，至少 2 次采样后显示历史曲线。约每分钟采样一次。")
        : tr("在下拉列表切换最近 24 小时的采样。");
    const picker = $("#pressureTime");
    for (const [index, sample] of series.entries()) {
      picker.add(new Option(stamp(sample.ms) + (index === series.length - 1 ? tr(" · 当前") : ""), index));
    }
    picker.disabled = series.length < 2;
    const choose = (index) => {
      picker.selectedIndex = index;
      pressureChart(series, index, choose);
      renderPressureSample(series, index);
    };
    picker.onchange = () => choose(picker.selectedIndex);
    let selected = series.length - 1;
    if (Number.isFinite(targetMs)) {
      for (let i = 0; i < series.length; i++)
        if (Math.abs(series[i].ms - targetMs) < Math.abs(series[selected].ms - targetMs)) selected = i;
      if (Math.abs(series[selected].ms - targetMs) > 90000) {
        selected = series.length - 1;
        $("#pressureHistoryNote").textContent = tr("该时间附近没有采样，现显示当前用量。");
      } else $("#pressureHistoryNote").textContent = tr("已定位到最接近所选时间的采样。");
    }
    choose(selected);
  } catch (error) {
    if (request === pressureRequest) body.textContent = tr("读取失败。") + error;
  } finally {
    if (request === pressureRequest) {
      body.removeAttribute("aria-busy");
      $("#pressureRefresh").disabled = false;
    }
  }
}

function openPressure(letter, targetMs) {
  countFeature("pressure");
  pressureDrive = letter;
  $("#pressureTitle").textContent = letter + tr(" 盘占用排查");
  if (!pressureDialog.open) pressureDialog.showModal();
  refreshPressure(targetMs);
}
$("#pressureRefresh").onclick = refreshPressure;
$("#pressureClose").onclick = () => pressureDialog.close();
