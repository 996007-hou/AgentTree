const settings = $("#settings");
const prefFields = ["automatic", "tray", "startup", "threshold", "interval"];
$("#settingsBtn").onclick = async () => {
  const prefs = await api("preferences");
  for (const k of prefFields) {
    const el = $("#" + k);
    if (el.type === "checkbox") el.checked = prefs[k];
    else el.value = prefs[k];
  }
  $("#startup").disabled = !prefs.canStart;
  $("#loginHint").textContent = prefs.canStart
    ? "在当前用户的系统托盘中启动，不打开窗口。"
    : "无法读取 Windows 启动项。";
  $("#saveError").hidden = true;
  settings.showModal();
};
$("#cancelPrefs").onclick = () => settings.close();
$("#park").onclick = () => api("park");
$("#quit").onclick = () => api("quit");
settings.querySelector("form").onsubmit = async (event) => {
  event.preventDefault();
  const input = {};
  for (const k of prefFields) {
    const el = $("#" + k);
    input[k] = el.type === "checkbox" ? el.checked : Number(el.value);
  }
  $("#savePrefs").disabled = true;
  try {
    await api("savePreferences", "", JSON.stringify(input));
    settings.close();
    await checkStatus();
  } catch (err) {
    $("#saveError").hidden = false;
    $("#saveError").textContent = "设置未保存。" + err;
  } finally {
    $("#savePrefs").disabled = false;
  }
};
async function checkStatus() {
  if (document.hidden) return;
  const status = await api("status");
  $("#discoveryError").textContent = status.discovery || "";
  const intro = $("#autoIntro");
  if (intro)
    intro.textContent = status.automatic
      ? "自动登记已开启，正在等待新的会话记录。"
      : "可开启自动登记，也可以让 AI 登记当前项目。";
  const el = $("#alert");
  el.hidden = !status.error && !status.bytes;
  el.textContent = status.error
    ? "后台统计暂不可用。" + status.error
    : status.bytes
      ? "近一小时内已记录的磁盘占用增加了 " +
        size(status.bytes) +
        "，查看空间分析 →"
      : "";
}
$("#alert").onclick = () => go({ ...home, analysis: true });
checkStatus();
setInterval(checkStatus, 3000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    checkStatus();
    load(true);
  }
});
