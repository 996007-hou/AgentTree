const settings = $("#settings");
const prefFields = [
  "automatic",
  "tray",
  "startup",
  "threshold", "dropMB",
  "interval",
  "recordMemory",
  "keepGrowth",
];
function showPanel(id) {
  for (const tab of document.querySelectorAll("#settingsTabs button")) {
    const on = tab.dataset.panel === id;
    tab.setAttribute("aria-pressed", on);
    $("#" + tab.dataset.panel).hidden = !on;
  }
  $("#settingsBody").scrollTop = 0;
  if (id === "maintenance") loadBackups();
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
$("#dropMB").oninvalid = $("#threshold").oninvalid = () => showPanel("general");
async function openSettings(panel) {
  countFeature("settings");
  renderCounts();
  $("#language").value = language;
  $("#startPage").value = localStorage.getItem("startPage") === "folders" ? "folders" : "dashboard";
  const prefs = await api("preferences");
  if ($("dialog[open]")) return;
  $("#buildVersion").textContent = "AgentTree " + prefs.version;
  $("#runtimeVersion").textContent = prefs.webview || tr("版本未知");
  $("#checks").replaceChildren();
  $("#diagnose").textContent = tr("开始检测");
  showPanel(panel);
  for (const k of prefFields) {
    const el = $("#" + k);
    if (el.type === "checkbox") el.checked = prefs[k];
    else el.value = prefs[k] ?? (k === "dropMB" ? 2048 : "");
  }
  $("#startup").disabled = !prefs.canStart;
  $("#loginHint").textContent = prefs.canStart
    ? tr("在当前用户的系统托盘中启动，不打开窗口。")
    : tr("无法读取 Windows 启动项。");
  $("#saveError").hidden = true;
  settings.showModal();
}
$("#diagnose").onclick = async () => {
  const btn = $("#diagnose"),
    out = $("#checks");
  btn.disabled = true;
  out.textContent = tr("正在检查本地数据源…");
  try {
    const results = await api("diagnose");
    out.replaceChildren();
    for (const { tool, sources, failed, unsupported, dirs, timed } of results) {
      const status = !sources
        ? tr("未找到本地记录")
        : unsupported === sources ? tr("该版本暂不支持")
        : failed === sources
          ? tr("无法读取")
          : failed
            ? tr("部分可读")
            : timed || dirs
              ? tr("可识别")
              : tr("暂无有效记录");
      const detail = !sources
        ? tr("可在该工具中打开本地目录并启动会话后重试。")
        : unsupported ? tr("有 ") + unsupported + tr(" 个数据源格式不兼容，已保留原有索引。")
        : failed === sources
          ? tr("可能被占用或数据格式发生变化，请稍后重试。")
          : tr("识别到 ") + dirs + tr(" 个目录，其中 ") + timed + tr(" 个有可用时间。");
      const row = document.createElement("div");
      row.className = "pref";
      row.innerHTML =
        "<div><strong>" +
        esc(tool) + (experimental.includes(tool) ? tr(" · 实验性") : "") +
        "</strong><small>" +
        detail +
        "</small></div><span>" +
        status +
        "</span>";
      out.append(row);
    }
  } catch {
    out.textContent = tr("检测失败，请检查本地会话库的访问权限。");
  } finally {
    btn.disabled = false;
    btn.textContent = tr("重新检测");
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
    localStorage.setItem("startPage", $("#startPage").value);
    await persistUiState();
    settings.close();
    if ($("#language").value !== language) {
      localStorage.setItem("language", $("#language").value);
      await persistUiState();
      location.reload();
      return;
    }
    await checkStatus();
  } catch (err) {
    $("#saveError").hidden = false;
    $("#saveError").textContent = tr("设置未保存。") + err;
  } finally {
    $("#savePrefs").disabled = false;
  }
};
let discoveryRevision = 0;
let updatingDiscovery = false;
async function checkStatus() {
  if (document.hidden) return;
  if (here().analysis === "drives" && Date.now() - (diskReport?.at || 0) >= 30000) loadDiskTrend();
  const status = await api("status");
  // Apply each revision once, also one still pending after automatic registration was switched off.
  const revision = Number(status.discoveryRevision) || 0;
  if (globalStats && revision > discoveryRevision && !refreshing && !updatingDiscovery) {
    updatingDiscovery = true;
    try {
      const base = links;
      const updated = await api("list");
      // If another refresh replaced the list meanwhile, this result may be older. Retry on the next check.
      if (!refreshing && links === base) {
        const pathKey = (item) => item.path.toLowerCase();
        const covered = new Set((globalStats.items || []).map(pathKey));
        const before = new Set(base.map(pathKey));
        const after = new Set(updated.map(pathKey));
        // Scan only for roots that appear without statistics or disappear with them. Comparing with the previous
        // list keeps roots missing from the statistics from triggering a scan on every revision.
        const needsScan = [...after].some(p => !before.has(p) && !covered.has(p)) ||
          [...before].some(p => !after.has(p) && covered.has(p));
        discoveryRevision = revision;
        if (needsScan) {
          links = updated;
          // The overview reuses the last result when the registered roots are unchanged and keeps folder caches.
          await refresh();
          // A successful refresh reads the status again, so do not show this older one.
          return;
        }
        if (JSON.stringify(updated) !== JSON.stringify(base)) {
          links = updated;
          await showView();
        }
      }
    } catch (error) {
      showReadError(error);
    } finally {
      updatingDiscovery = false;
    }
  }
  $("#discoveryError").textContent = status.discovery || "";
  const intro = $("#autoIntro");
  if (intro)
    intro.textContent = status.automatic
      ? tr("自动登记已开启，正在等待新的会话记录。")
      : tr("从本机工具导入已有项目，或手动选择目录。");
  const warning = $("#dropAlert");
  warning.hidden = !status.drop;
  const message = status.drop ? status.drop[0] + tr(" 近 10 分钟内可用空间下降 ") +
    size(status.drop[1]) + tr("，查看变化时间轴 →") : "";
  if (warning.textContent !== message) warning.textContent = message;
  const el = $("#alert");
  el.hidden = !status.bytes;
  el.textContent = status.bytes
    ? tr("近一小时内已记录的磁盘占用增加了 ") +
      size(status.bytes) +
      tr("，查看空间分析 →")
    : "";
}
$("#dropAlert").onclick = async () => {
  timelineOpen = true;
  go({ ...home, analysis: "drives" });
  await loadDiskTrend();
  if (here().analysis === "drives") {
    renderDisks();
    $("#spaceTimeline")?.scrollIntoView({block:"start"});
  }
};
$("#alert").onclick = () => go({ ...home, analysis: true });
checkStatus();
setInterval(checkStatus, 3000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    checkStatus();
  }
});

const features = {
  health: tr("项目空间体检"), dashboard: tr("首页"), home: tr("全部工作目录"), scope: tr("工具与盘符"), folder: tr("文件夹"), drives: tr("磁盘总览"),
  analysis: tr("空间分析"), recent: tr("最近工作"), favorites: tr("收藏夹"), history: tr("导入预览"),
  add: tr("添加目录"), ai: tr("让 AI 登记"), git: "Git", settings: tr("设置与帮助"), pressure: tr("占用排查"),
};
function countFeature(id) {
  if (!Object.hasOwn(features, id)) return;
  const key = "feature." + id;
  localStorage.setItem(key, String((Number(localStorage.getItem(key)) || 0) + 1));
}
function renderCounts() {
  const area = $("#featureCounts");
  area.replaceChildren();
  for (const [id, label] of Object.entries(features)) {
    const row = document.createElement("span");
    row.textContent = label + " · " + (localStorage.getItem("feature." + id) || "0");
    area.append(row);
  }
}
$("#clearCounts").onclick = () => {
  for (const id of Object.keys(features)) localStorage.removeItem("feature." + id);
  renderCounts();
};
$("#gitBtn").addEventListener("click", () => countFeature("git"));

const backupKeys = /^(startPage|favorites|theme|language|previewOffered|feature\.[\w]+|(file|project)(NameWidth|ColumnWidth[1-4]))$/;
function uiState() {
  return Object.fromEntries(Object.keys(localStorage).filter(k => backupKeys.test(k)).map(k => [k, localStorage.getItem(k)]));
}
let savedUiState = "";
let uiSaveQueue = Promise.resolve();
function persistUiState() {
  uiSaveQueue = uiSaveQueue.then(async () => {
    const raw = JSON.stringify(uiState());
    if (raw === savedUiState) return;
    try { await api("saveUiState", "", raw); savedUiState = raw; } catch {}
  });
  return uiSaveQueue;
}
async function initializeUiState() {
  try {
    const restored = await api("restoredUiState");
    if (restored && typeof restored === "object") {
      for (const key of Object.keys(localStorage)) if (backupKeys.test(key)) localStorage.removeItem(key);
      for (const [key, value] of Object.entries(restored)) if (backupKeys.test(key) && typeof value === "string") localStorage.setItem(key, value);
      await api("ackRestoredUi");
      location.reload();
      return false;
    }
  } catch {}
  await persistUiState();
  return true;
}
setInterval(persistUiState, 2000);
async function loadBackups() {
  const out = $("#backupList");
  try {
    const rows = await api("backupList");
    out.replaceChildren();
    if (!rows.length) out.textContent = tr("暂无备份");
    for (const row of rows) {
      const line = document.createElement("div"); line.className = "pref";
      const label = document.createElement("span"); label.textContent = date(row.time) + " · " + size(row.bytes) + " · " + row.name;
      const restore = document.createElement("button"); restore.type = "button"; restore.textContent = tr("恢复");
      restore.onclick = async () => {
        if (!confirm(tr("恢复此备份并退出 AgentTree？请重新打开软件，当前索引会先备份。"))) return;
        try { await persistUiState(); await api("backupRestore", "", row.name); await api("quit"); }
        catch (e) { $("#backupStatus").textContent = String(e); }
      };
      line.append(label, restore); out.append(line);
    }
  } catch (e) { out.textContent = String(e); }
}
$("#backupRefresh").onclick = loadBackups;
$("#backupNow").onclick = async () => {
  const btn = $("#backupNow"), status = $("#backupStatus"); btn.disabled = true;
  try { await api("backupCreate", "", JSON.stringify(uiState())); status.textContent = tr("备份完成"); await loadBackups(); }
  catch (e) { status.textContent = String(e); } finally { btn.disabled = false; }
};
$("#checkUpdate").onclick = async () => {
  const btn = $("#checkUpdate"), status = $("#updateStatus");
  btn.disabled = true; status.textContent = tr("正在检查更新…"); $("#updateNotes").textContent = ""; $("#openRelease").hidden = true;
  try {
    const r = await api("checkUpdate");
    status.textContent = tr(r.available ? "发现新版本" : "当前已是最新版本") + " · " + r.current + " / " + r.latest;
    $("#updateNotes").textContent = r.notes; $("#openRelease").hidden = !r.available;
  } catch (e) { status.textContent = tr("检查更新失败") + " · " + String(e); } finally { btn.disabled = false; }
};
$("#openRelease").onclick = () => api("openRelease");
