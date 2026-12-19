const pressureDialog = $("#pressureView");
let pressureDrive = "";
let pressureRequest = 0;

function renderPressureSample(sample) {
  const memory = sample.memory;
  const headline = memory
    ? tr("可用内存 ") + size(memory.available) + " / " + size(memory.physical) +
      tr(" · 已提交 ") + size(memory.commit) + " / " + size(memory.limit)
    : tr("无法读取系统内存");
  const files = Object.entries(sample.drive.files);
  const rows = (sample.apps || []).map((app) =>
    "<li>" + esc(app.name) + (app.parent ? tr(" · 上级 ") + esc(app.parent) : "") +
    " · " + app.count + tr(" 个进程 · ") + size(app.bytes) + "</li>",
  );
  $("#pressureSample").innerHTML =
    tr("<p>磁盘可用 ") + size(sample.drive.free) + " · " + headline + "</p>" +
    tr("<h3>系统文件大小</h3>") +
    (files.length
      ? "<ul>" + files.map(([name, file]) =>
          "<li>" + esc(pressureDrive + "\\" + name) + " · " + size(file.bytes) +
          tr(" · 修改于 ") + esc(date(file.time)) + "</li>",
        ).join("") + "</ul>"
      : tr("<p>此盘未读到受监测的系统文件。</p>")) +
    tr("<h3>进程私有提交内存</h3>") +
    (rows.length ? "<ol>" + rows.join("") + "</ol>" : tr("<p>暂无可读取的进程数据。</p>")) +
    tr("<p>内存用量与文件大小使用各自的采样，无法据此确定哪个程序写入了文件。</p>");
}

async function refreshPressure() {
  const request = ++pressureRequest;
  const body = $("#pressureBody");
  $("#pressureRefresh").disabled = true;
  body.textContent = tr("正在读取…");
  try {
    const { enabled, series } = await api("pressure", "", pressureDrive);
    if (!pressureDialog.open || request !== pressureRequest) return;
    body.innerHTML = tr('<p id="pressureHistoryNote"></p><select id="pressureTime" aria-label="采样时间"></select><div id="pressureSample"></div>');
    $("#pressureHistoryNote").textContent = enabled
      ? tr("在下拉列表切换最近 24 小时的采样。")
      : tr("当前仅显示实时用量，可在设置中开启 24 小时记录。");
    const picker = $("#pressureTime");
    for (const [index, sample] of series.entries()) {
      picker.add(new Option(stamp(sample.ms) + (index === series.length - 1 ? tr(" · 当前") : ""), index));
    }
    picker.selectedIndex = series.length - 1;
    picker.onchange = () => renderPressureSample(series[picker.selectedIndex]);
    picker.onchange();
  } catch (error) {
    if (request === pressureRequest) body.textContent = tr("读取失败。") + error;
  } finally {
    if (request === pressureRequest) $("#pressureRefresh").disabled = false;
  }
}

function openPressure(letter) {
  countFeature("pressure");
  pressureDrive = letter;
  $("#pressureTitle").textContent = letter + tr(" 盘占用排查");
  if (!pressureDialog.open) pressureDialog.showModal();
  refreshPressure();
}
$("#pressureRefresh").onclick = refreshPressure;
$("#pressureClose").onclick = () => pressureDialog.close();
