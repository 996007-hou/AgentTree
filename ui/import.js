let openHistory;
(() => {
  const modal = $("#historyPicker"),
    list = $("#historyList"),
    all = $("#historyAll"),
    save = $("#historySave"),
    cancel = $("#historyCancel"),
    filter = $("#historySearch"),
    error = $("#historyError"),
    counter = $("#historyCount");
  let emptyCount = 0, duplicates = 0, rows = [],
    busy = false;
  function update() {
    const visible = rows.filter((r) => !r.label.hidden);
    const n = visible.filter((r) => r.box.checked).length;
    const total = rows.filter((r) => r.box.checked).length;
    all.checked = !!visible.length && n === visible.length;
    all.indeterminate = n > 0 && n < visible.length;
    all.disabled = busy || !visible.length;
    save.disabled = busy || !total;
    counter.textContent =
      "匹配 " +
      visible.length +
      " / " +
      rows.length +
      " 条关联，已选 " +
      total +
      (total > n ? "（含筛选外 " + (total - n) + " 条）" : "");
    save.textContent = busy
      ? "正在保存…"
      : total
        ? "导入所选 (" + total + ")"
        : "导入所选";
  }
  filter.oninput = () => {
    const q = filter.value.trim().toLowerCase();
    for (const r of rows) r.label.hidden = !r.text.includes(q);
    list.scrollTop = 0;
    update();
  };
  all.onchange = () => {
    for (const r of rows) if (!r.label.hidden) r.box.checked = all.checked;
    update();
  };
  list.onchange = update;
  cancel.onclick = () => modal.close();
  modal.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  modal.onclose = () => {
    rows = [];
    list.replaceChildren();
    filter.value = "";
  };
  openHistory = async () => {
    if (modal.open || busy) return;
    error.textContent = "";
    update();
    list.textContent = "正在读取本地会话…";
    modal.showModal();
    const request = Symbol();
    modal.request = request;
    try {
      const data = await api("preview");
      if (!modal.open || modal.request !== request) return;
      const { items } = data;
      list.replaceChildren();
      emptyCount = data.hiddenEmpty;
      duplicates = data.duplicates;
      const messages = [];
      if (duplicates) messages.push("已合并 " + duplicates + " 条重复记录。");
      if (data.errors.length)
        messages.push("暂时无法读取 " + data.errors.join("、"));
      if (data.hiddenEmpty)
        messages.push(
          "已跳过 " + data.hiddenEmpty + " 条空目录关联（所有工具）。",
        );
      error.textContent = messages.join(" ");
      if (!items.length)
        list.textContent =
          "暂无可新增的关联。已登记和已移除的目录不会重复列出。";
      rows = items.map(({ tool, path, project, temporary, name: title }) => {
        const label = document.createElement("label");
        label.innerHTML =
          '<input type="checkbox"><span><strong>' +
          esc(title || name(path)) +
          "</strong> · " +
          esc(tool) +
          (temporary ? " · 临时工作" : project ? " · 左侧项目" : "") +
          "<small>" +
          esc(path) +
          "</small></span>";
        list.append(label);
        return {
          label,
          box: label.firstChild,
          tool,
          path,
          text: (path + " " + (title || "")).toLowerCase(),
        };
      });
      filter.oninput();
    } catch (e) {
      list.textContent = "读取失败，请关闭后重试。";
      error.textContent = String(e);
    }
  };
  $("#historyBtn").onclick = () => openHistory();
  save.onclick = async () => {
    if (busy) return;
    const picked = rows
      .filter((r) => r.box.checked)
      .map((r) => [r.tool, r.path]);
    if (!picked.length) return;
    busy = true;
    cancel.disabled = filter.disabled = true;
    list.inert = true;
    update();
    try {
      const result = await api("import", "", JSON.stringify(picked));
      modal.close();
      go(home);
      const skipped = picked.length - result.visible;
      notice(
        "已确认 " +
          result.visible +
          " 条关联。本次项目 " + result.projects + " 个，临时工作 " +
          result.temporary + " 个，跨工具合并 " + result.merged +
          " 条。预览跳过空目录关联 " + emptyCount + " 条，合并重复记录 " +
          duplicates + " 条。索引共 " + result.roots + " 个目录。" +
          (skipped ? "另有 " + skipped + " 条未显示，请重新预览。" : ""),
      );
      if (result.visible > 0) refresh(true, true);
      else readLinks().catch(showReadError);
    } catch (e) {
      error.textContent = "导入未确认，请重试或重新预览。" + e;
    } finally {
      busy = false;
      cancel.disabled = filter.disabled = list.inert = false;
      update();
    }
  };
})();
