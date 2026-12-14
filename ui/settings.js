const settings = $("#settings");
const prefFields = ["automatic", "tray", "startup", "threshold", "interval"];
function showPanel(id) {
  for (const tab of document.querySelectorAll("#settingsTabs button")) {
    const on = tab.dataset.panel === id;
    tab.setAttribute("aria-pressed", on);
    $("#" + tab.dataset.panel).hidden = !on;
  }
  $("#settingsBody").scrollTop = 0;
}
for (const tab of document.querySelectorAll("#settingsTabs button"))
  tab.onclick = () => showPanel(tab.dataset.panel);
$("#settingsBtn").onclick = () => openSettings("general");
document.addEventListener("keydown", (e) => {
  if (e.key === "F1" && !$("dialog[open]")) {
    e.preventDefault();
    openSettings("help");
  }
});
$("#threshold").oninvalid = () => showPanel("general");
async function openSettings(panel) {
  const prefs = await api("preferences");
  if ($("dialog[open]")) return;
  $("#buildVersion").textContent = "AgentTree " + prefs.version;
  $("#runtimeVersion").textContent = prefs.webview || "版本未知";
  $("#checks").replaceChildren();
  $("#diagnose").textContent = "开始检测";
  showPanel(panel);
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
}
$("#diagnose").onclick = async () => {
  const btn = $("#diagnose"),
    out = $("#checks");
  btn.disabled = true;
  out.textContent = "正在检查本地数据源…";
  try {
    const results = await api("diagnose");
    out.replaceChildren();
    for (const { tool, sources, failed, dirs, timed } of results) {
      const status = !sources
        ? "未找到会话库"
        : failed === sources
          ? "无法读取"
          : failed
            ? "部分可读"
            : timed
              ? "可识别"
              : "暂无有效记录";
      const detail = !sources
        ? "可在该工具中打开本地目录并启动会话后重试。"
        : failed === sources
          ? "可能被占用或数据格式发生变化，请稍后重试。"
          : "识别到 " + dirs + " 个目录，其中 " + timed + " 个有可用时间。";
      const row = document.createElement("div");
      row.className = "pref";
      row.innerHTML =
        "<div><strong>" +
        esc(tool) +
        "</strong><small>" +
        detail +
        "</small></div><span>" +
        status +
        "</span>";
      out.append(row);
    }
  } catch {
    out.textContent = "检测失败，请检查本地会话库的访问权限。";
  } finally {
    btn.disabled = false;
    btn.textContent = "重新检测";
  }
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
