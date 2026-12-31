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
  // New labels carry their own English text until locale.js gains matching entries.
  const say = (zh, en) => (typeof language !== "undefined" && language === "en" ? en : zh);
  const make = (tag, props) => Object.assign(document.createElement(tag), props);
  // Styles for the controls this script adds to the dialog.
  document.head.append(make("style", { textContent: `
    #historyFilters { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 10px; }
    #historyFilters .metrics { margin: 0; flex-wrap: wrap; }
    #historyTools { flex-wrap: wrap; row-gap: 4px; }
    #historySelection { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    #historySelection button { min-height: 30px; padding: 4px 8px; gap: 6px; color: var(--ink); }
    #historySelection i { color: var(--accent); }
    #historyCount { flex-basis: 100%; }
    #historyNoMatch { display: flex; flex-direction: column; align-items: center; gap: 8px;
      padding: 22px 12px; color: var(--sub); text-align: center; line-height: 1.6; }
    #historyNoMatch button { color: var(--accent); }
  ` }));
  const filters = make("div", { id: "historyFilters", hidden: true }),
    kindGroup = make("div", { className: "metrics" }),
    toolGroup = make("div", { className: "metrics" }),
    selection = make("div", { id: "historySelection" }),
    allLabel = all.closest("label") || all,
    onlyLabel = make("label"),
    only = make("input", { type: "checkbox", id: "historySelectedOnly" }),
    clear = make("button", {
      type: "button",
      id: "historyClearSelection",
      title: say(
        "取消所有已选关联，包括不在当前结果中的",
        "Deselect every link, including links outside the current results",
      ),
    }),
    noMatch = make("div", { id: "historyNoMatch", hidden: true }),
    noMatchText = make("span"),
    showAll = make("button", {
      type: "button",
      textContent: say("清除搜索和筛选", "Clear search and filters"),
    });
  kindGroup.setAttribute("role", "group");
  kindGroup.setAttribute("aria-label", say("按类型筛选", "Filter by type"));
  toolGroup.setAttribute("role", "group");
  toolGroup.setAttribute("aria-label", say("按工具筛选", "Filter by tool"));
  filters.append(kindGroup, toolGroup);
  filter.after(filters);
  onlyLabel.append(only, say("只看已选", "Selected only"));
  clear.innerHTML = glyph("E8E6");
  clear.append(say("清空全部选择", "Deselect all"));
  allLabel.before(selection);
  selection.append(allLabel, onlyLabel, clear);
  noMatch.append(noMatchText, showAll);
  let emptyCount = 0, duplicates = 0, rows = [],
    busy = false, kindFilter = "", toolFilter = "", toolChips = [], notes = "", hint = "",
    reviewShownAt = -Infinity;
  const chip = (group, value, caption, pick) => {
    const b = make("button", { type: "button" });
    b.onclick = () => {
      pick(value);
      apply();
    };
    group.append(b);
    return { b, value, caption };
  };
  const kindChips = [
    ["", say("全部类型", "All types")],
    ["project", say("项目", "Projects")],
    ["temporary", say("临时工作", "Temporary")],
  ].map(([value, caption]) => chip(kindGroup, value, caption, (v) => (kindFilter = v)));
  const rank = (t) => (tools.includes(t) ? tools.indexOf(t) : tools.length);
  const fits = (r, kind, tool) =>
    (!kind || (kind === "temporary") === r.temporary) && (!tool || r.tool === tool);
  // Each option shows how many links choosing it would list.
  const matches = (r, kind, tool) =>
    r.hit && (!only.checked || r.box.checked) && fits(r, kind, tool);
  const reach = (kind, tool) => rows.filter((r) => matches(r, kind, tool)).length;
  const paint = (c, active, count) => {
    c.b.textContent = c.caption + " · " + count;
    c.b.setAttribute("aria-pressed", active);
    c.b.disabled = busy;
  };
  function buildToolChips() {
    const present = [...new Set(rows.map((r) => r.tool))]
      .sort((a, b) => rank(a) - rank(b) || String(a).localeCompare(String(b)));
    toolGroup.replaceChildren();
    toolGroup.hidden = present.length < 2;
    toolChips = ["", ...present].map((t) =>
      chip(toolGroup, t, t || say("全部工具", "All tools"), (v) => (toolFilter = v)),
    );
  }
  function setHint(message) {
    if (message === hint) return;
    hint = message;
    error.textContent = [hint, notes].filter(Boolean).join(" ");
  }
  function describeNoMatch(total) {
    if (only.checked && !total) return say("尚未选择任何关联。", "No links are selected.");
    const query = filter.value.trim(),
      parts = [];
    if (query) parts.push(say("搜索“", "search “") + query + "”");
    if (kindFilter) parts.push(kindChips.find((c) => c.value === kindFilter).caption);
    if (toolFilter) parts.push(toolFilter);
    if (only.checked) parts.push(say("只看已选", "selected only"));
    return (
      say("没有符合条件的关联：", "No links match: ") + parts.join(" · ") + say("。", ".") +
      (total ? say("已选的 " + total + " 条关联仍会保留。", " Selection kept: " + total + ".") : "")
    );
  }
  function update() {
    for (const r of rows) {
      const hidden = !matches(r, kindFilter, toolFilter);
      if (r.label.hidden !== hidden) r.label.hidden = hidden;
    }
    const visible = rows.filter((r) => !r.label.hidden);
    const n = visible.filter((r) => r.box.checked).length;
    const selectedRows = rows.filter((r) => r.box.checked);
    const total = selectedRows.length;
    const temporary = selectedRows.filter((r) => r.temporary).length;
    const unseen = total - n;
    all.checked = !!visible.length && n === visible.length;
    all.indeterminate = n > 0 && n < visible.length;
    all.disabled = busy || !visible.length;
    only.disabled = busy || !rows.length;
    clear.disabled = busy || !total;
    save.disabled = busy || !total;
    filters.hidden = !rows.length;
    for (const c of kindChips) paint(c, c.value === kindFilter, reach(c.value, toolFilter));
    for (const c of toolChips) paint(c, c.value === toolFilter, reach(kindFilter, c.value));
    noMatch.hidden = !rows.length || visible.length > 0;
    if (!noMatch.hidden) noMatchText.textContent = describeNoMatch(total);
    counter.textContent =
      tr("匹配 ") +
      visible.length +
      " / " +
      rows.length +
      tr(" 条关联，已选 ") +
      total +
      (unseen ? tr("（含筛选外 ") + unseen + tr(" 条）") : "") +
      (total ? " · " + tr("项目关联 ") + (total - temporary) +
        " · " + tr("临时工作关联 ") + temporary : "");
    // A selection hidden by search or filters is listed for review before it can be imported.
    save.textContent = busy
      ? tr("正在保存…")
      : total
        ? (unseen ? say("核对所选 (", "Review selected (") : tr("导入所选 (")) + total + ")"
        : tr("导入所选");
    save.title = !busy && unseen
      ? say(
        "有 " + unseen + " 条已选关联不在当前结果中。点击后先列出全部已选关联供核对。",
        "Selected links outside the current results: " + unseen + ". Click to review all selected links first.",
      )
      : "";
  }
  function apply() {
    const terms = filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    for (const r of rows) {
      r.hit = terms.every((term) => r.text.includes(term));
    }
    list.scrollTop = 0;
    setHint("");
    update();
  }
  function reveal(unseen) {
    filter.value = "";
    kindFilter = toolFilter = "";
    only.checked = true;
    apply();
    reviewShownAt = performance.now();
    setHint(say(
      "已切换为「只看已选」并清除搜索和筛选，其中 " + unseen +
        " 条已选关联原先不在结果中。核对后再次点击「导入所选」才会导入。",
      "Search and filters were cleared so all selected links are listed (hidden before: " + unseen +
        "). Review them, then choose Import selected again.",
    ));
  }
  filter.oninput = apply;
  only.onchange = apply;
  all.onchange = () => {
    for (const r of rows) if (!r.label.hidden) r.box.checked = all.checked;
    setHint("");
    update();
    if (all.disabled) only.focus();
  };
  clear.onclick = () => {
    for (const r of rows) r.box.checked = false;
    setHint("");
    update();
    (only.checked ? only : all.disabled ? filter : all).focus();
  };
  showAll.onclick = () => {
    filter.value = "";
    kindFilter = toolFilter = "";
    only.checked = false;
    apply();
    filter.focus();
  };
  list.onchange = (event) => {
    const box = event.target;
    setHint("");
    update();
    if (!only.checked || box.checked) return;
    const index = rows.findIndex(r => r.box === box);
    const next = rows.find((r, i) => i > index && !r.label.hidden)
      || rows.findLast(r => !r.label.hidden);
    (next?.box || only).focus();
  };
  cancel.onclick = () => modal.close();
  modal.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  modal.onclose = () => {
    rows = [];
    list.replaceChildren();
    filter.value = "";
    kindFilter = toolFilter = "";
    only.checked = false;
    toolGroup.replaceChildren();
    toolChips = [];
    notes = hint = "";
    reviewShownAt = -Infinity;
  };
  openHistory = async () => {
    if (modal.open || busy) return;
    countFeature("history");
    notes = hint = "";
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
      notes = messages.join(" ");
      error.textContent = notes;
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
          temporary: !!temporary,
          hit: true,
          text: [path, title, tool, temporary ? "临时工作 Temporary" : "项目 Project",
            experimental.includes(tool) ? "实验性 Experimental" : ""].join(" ").toLowerCase(),
        };
      });
      buildToolChips();
      if (rows.length) list.append(noMatch);
      apply();
    } catch (e) {
      list.textContent = tr("读取失败，请关闭后重试。");
      error.textContent = String(e);
    }
  };
  $("#historyBtn").onclick = () => openHistory();
  save.onclick = async () => {
    // A double click or repeated Enter must not confirm the review it just opened.
    if (busy || performance.now() - reviewShownAt < 800) return;
    const chosen = rows.filter((r) => r.box.checked);
    if (!chosen.length) return;
    const unseen = chosen.filter((r) => r.label.hidden).length;
    if (unseen) return reveal(unseen);
    const picked = chosen.map((r) => [r.tool, r.path]);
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
      hint = "";
      error.textContent = tr("导入未确认，请重试或重新预览。") + e;
    } finally {
      busy = false;
      cancel.disabled = filter.disabled = list.inert = false;
      update();
    }
  };
})();
