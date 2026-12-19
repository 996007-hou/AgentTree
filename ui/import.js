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
    const selectedRows = rows.filter((r) => r.box.checked);
    const total = selectedRows.length;
    const temporary = selectedRows.filter((r) => r.temporary).length;
    all.checked = !!visible.length && n === visible.length;
    all.indeterminate = n > 0 && n < visible.length;
    all.disabled = busy || !visible.length;
    save.disabled = busy || !total;
    counter.textContent =
      tr("匹配 ") +
      visible.length +
      " / " +
      rows.length +
      tr(" 条关联，已选 ") +
      total +
      (total > n ? tr("（含筛选外 ") + (total - n) + tr(" 条）") : "") +
      (total ? " · " + tr("项目关联 ") + (total - temporary) +
        " · " + tr("临时工作关联 ") + temporary : "");
    save.textContent = busy
      ? tr("正在保存…")
      : total
        ? tr("导入所选 (") + total + ")"
        : tr("导入所选");
  }
  filter.oninput = () => {
    const terms = filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    for (const r of rows)
      r.label.hidden = !terms.every((term) => r.text.includes(term));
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
    countFeature("history");
    error.textContent = "";
    update();
    list.textContent = tr("正在读取本地会话…");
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
      if (duplicates) messages.push(tr("已合并 ") + duplicates + tr(" 条重复记录。"));
      if (data.errors.length)
        messages.push(data.errors.map(tr).join(" · "));
      if (data.hiddenEmpty)
        messages.push(
          tr("已跳过 ") + data.hiddenEmpty + tr(" 条空目录关联（所有工具）。"),
        );
      error.textContent = messages.join(" ");
      if (!items.length)
        list.textContent =
          tr("暂无可新增的关联。已登记和已移除的目录不会重复列出。缺少项目时，可通过「更多 → 让 AI 登记」补充。");
      rows = items.map(({ tool, path, project, temporary, name: title }) => {
        const label = document.createElement("label");
        label.innerHTML =
          '<input type="checkbox"><span><strong>' +
          esc(title || name(path)) +
          "</strong> · " +
          esc(tool) + (experimental.includes(tool) ? tr(" · 实验性") : "") +
          (temporary ? tr(" · 临时工作") : project ? tr(" · 左侧项目") : "") +
          "<small>" +
          esc(path) +
          "</small></span>";
        list.append(label);
        return {
          label,
          box: label.firstChild,
          tool,
          path,
          temporary,
          text: [path, title, tool, temporary ? "临时工作 Temporary" : "项目 Project",
            experimental.includes(tool) ? "实验性 Experimental" : ""].join(" ").toLowerCase(),
        };
      });
      filter.oninput();
    } catch (e) {
      list.textContent = tr("读取失败，请关闭后重试。");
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
        tr("已确认 ") +
          result.visible +
          tr(" 条关联。本次项目 ") + result.projects + tr(" 个，临时工作 ") +
          result.temporary + tr(" 个，跨工具合并 ") + result.merged +
          tr(" 条。预览跳过空目录关联 ") + emptyCount + tr(" 条，合并重复记录 ") +
          duplicates + tr(" 条。索引共 ") + result.roots + tr(" 个目录。") +
          (skipped ? tr("另有 ") + skipped + tr(" 条未显示，请重新预览。") : ""),
        skipped ? 0 : 6000,
      );
      if (result.visible > 0) refresh(true, true);
      else readLinks().catch(showReadError);
    } catch (e) {
      error.textContent = tr("导入未确认，请重试或重新预览。") + e;
    } finally {
      busy = false;
      cancel.disabled = filter.disabled = list.inert = false;
      update();
    }
  };
})();
