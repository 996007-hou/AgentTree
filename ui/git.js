(() => {
  const modal = $("#gitView"),
    list = $("#gitList"),
    patch = $("#patch"),
    changes = $("#gitChanges"),
    history = $("#gitHistory");
  // The search texts are not in locale.js, so each one carries its English.
  const phrase = (zh, en) =>
    typeof language !== "undefined" && language === "en" ? en : zh;
  // Ignore case and let \ match the / that Git prints in paths.
  const fold = (s) => s.toLowerCase().replaceAll("\\", "/");
  const find = document.createElement("label"),
    input = document.createElement("input"),
    count = document.createElement("span"),
    tools = document.createElement("div"),
    empty = document.createElement("p");
  find.className = "gitFind";
  find.innerHTML = '<i aria-hidden="true">&#xE721;</i>';
  input.type = "search";
  input.autocomplete = "off";
  input.spellcheck = false;
  find.append(input);
  count.id = "gitCount";
  count.setAttribute("role", "status");
  tools.className = "gitTools";
  tools.append(count, find);
  empty.className = "gitEmpty";
  changes.parentElement.classList.add("gitTabs");
  changes.parentElement.append(tools);
  // Each tab keeps its own query: index 0 for changes, 1 for commits.
  const queries = ["", ""];
  let root,
    data,
    log = false,
    rows = [],
    current = null,
    timer,
    seq = 0,
    ticket = 0;
  const labels = {
    M: tr("修改"),
    A: tr("新增"),
    D: tr("删除"),
    R: tr("重命名"),
    C: tr("复制"),
    T: tr("类型改变"),
  };
  function draw(diff, clipped) {
    if (!diff) {
      patch.textContent = tr("没有可显示的文本差异。");
      return;
    }
    const lines = diff.split("\n");
    patch.innerHTML =
      lines
        .slice(0, 3000)
        .map((line) => {
          const cls =
            line.startsWith("+++") ||
            line.startsWith("---") ||
            line.startsWith("@@")
              ? "meta"
              : line.startsWith("+")
                ? "added"
                : line.startsWith("-")
                  ? "deleted"
                  : "";
          return '<span class="' + cls + '">' + esc(line) + "</span>";
        })
        .join("\n") +
      (clipped || lines.length > 3000 ? tr("\n… 仅显示部分内容") : "");
  }
  // Each selection takes a new ticket. A reply draws only while its ticket is
  // current, so a slow diff cannot replace the details of a newer selection.
  function preview(row, delay = 0) {
    clearTimeout(timer);
    const id = ++ticket;
    current?.el.setAttribute("aria-pressed", false);
    current = row;
    patch.scrollTop = patch.scrollLeft = 0;
    if (!row) {
      patch.textContent = "";
      return;
    }
    row.el.setAttribute("aria-pressed", true);
    if (!row.request) {
      patch.textContent = tr("尚未纳入版本记录，没有可比较的版本。");
      return;
    }
    patch.textContent = tr("正在读取差异…");
    const at = root;
    const load = async () => {
      if (id !== ticket) return;
      try {
        const { patch: diff, clipped } = await api("git", row.request, at);
        if (id === ticket) draw(diff, clipped);
      } catch (err) {
        if (id === ticket) patch.textContent = String(err);
      }
    };
    // When typing moves the selection, start Git once the query settles.
    if (delay) timer = setTimeout(load, delay);
    else load();
  }
  function filter(delay) {
    queries[+log] = input.value;
    const terms = fold(input.value).split(/\s+/).filter(Boolean);
    let first = null,
      shown = 0;
    for (const row of rows) {
      const hide = !terms.every((term) => row.text.includes(term));
      if (row.el.hidden !== hide) row.el.hidden = hide;
      if (hide) continue;
      shown++;
      first ??= row;
    }
    count.textContent =
      terms.length && rows.length
        ? phrase("匹配 ", "Matches ") + shown + " / " + rows.length
        : "";
    empty.hidden = !rows.length || !!first;
    if (!first) {
      if (current) preview(null);
    } else if (!current || current.el.hidden) {
      list.scrollTop = 0;
      preview(first, delay);
    } else current.el.scrollIntoView({ block: "nearest" });
  }
  function mode(showLog) {
    log = showLog;
    changes.setAttribute("aria-pressed", !log);
    history.setAttribute("aria-pressed", log);
    if (input.value !== queries[+log]) input.value = queries[+log];
    input.placeholder = log
      ? phrase(
          "搜索提交说明、作者、日期或哈希",
          "Search message, author, date or hash",
        )
      : phrase("搜索文件路径或状态", "Search file path or status");
    input.setAttribute(
      "aria-label",
      log
        ? phrase("筛选提交历史", "Filter commits")
        : phrase("筛选未提交改动", "Filter changes"),
    );
  }
  // Drop the rows and cancel any diff that is still loading.
  function reset() {
    clearTimeout(timer);
    ++ticket;
    current = null;
    rows = [];
    list.replaceChildren();
    patch.textContent = "";
    count.textContent = "";
  }
  function tab(showLog) {
    mode(showLog);
    reset();
    const add = (title, hint, request, extra = "") => {
      const b = document.createElement("button");
      b.innerHTML = esc(title) + "<small>" + esc(hint) + "</small>";
      b.title = title + "\n" + hint;
      b.setAttribute("aria-pressed", false);
      const row = { el: b, request, text: fold([title, hint, extra].join(" ")) };
      b.onclick = () => preview(row);
      rows.push(row);
      list.append(b);
    };
    if (log) {
      for (const c of data.history)
        add(
          c.title || tr("无标题"),
          c.id.slice(0, 7) +
            " · " +
            c.author +
            " · " +
            new Date(Number(c.time) * 1000).toLocaleDateString(),
          "commit:" + c.id,
          c.id,
        );
    } else {
      for (const { path, code, from } of data.files) {
        const title = from ? from + " → " + path : path;
        if (code === "??") add(title, tr("新文件或目录 · 未跟踪"));
        else if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(code))
          add(title, tr("存在冲突"), "work:" + path);
        else {
          if (code[0] !== " ")
            add(
              title,
              (labels[code[0]] || code) + tr(" · 已暂存"),
              "index:" + path,
            );
          if (code[1] !== " ")
            add(title, (labels[code[1]] || code) + tr(" · 未暂存"), "work:" + path);
        }
      }
    }
    const n = rows.length;
    empty.innerHTML =
      "<strong>" +
      (log
        ? phrase("没有匹配的提交", "No matching commits")
        : phrase("没有匹配的改动", "No matching changes")) +
      "</strong><span>" +
      (log
        ? phrase(
            "仅在最近 " + n + " 次提交中搜索，按 Esc 清空。",
            (n === 1
              ? "Only the latest commit is searched."
              : "Only the latest " + n + " commits are searched.") +
              " Press Esc to clear.",
          )
        : phrase(
            "可搜索文件路径或状态，按 Esc 清空。",
            "Search by file path or status. Press Esc to clear.",
          )) +
      "</span>";
    list.append(empty);
    list.scrollTop = 0;
    if (!n)
      patch.textContent = log
        ? tr("此分支还没有提交。")
        : tr("工作区干净，没有待提交的改动。");
    filter(0);
  }
  async function refresh() {
    const id = ++seq;
    mode(false);
    reset();
    changes.disabled = history.disabled = true;
    $("#gitSummary").textContent = tr("正在读取本地版本记录…");
    try {
      const result = await api("git", "", root);
      if (id !== seq) return;
      data = result;
      $("#gitSummary").textContent =
        tr("分支 ") +
        (data.branch.startsWith("HEAD (") ? tr("未附着") : data.branch) +
        "　·　" +
        data.files.length +
        tr(" 项改动　·　最近 ") +
        data.history.length +
        tr(" 次提交　·　只读");
      changes.disabled = history.disabled = false;
      tab(false);
    } catch (err) {
      if (id === seq) $("#gitSummary").textContent = String(err);
    }
  }
  input.oninput = (e) => {
    queries[+log] = input.value;
    // Filter once the IME commits instead of on each partial syllable.
    if (!e.isComposing) filter(250);
  };
  input.addEventListener("compositionend", () => filter(250));
  input.onkeydown = (e) => {
    // The first Esc clears the search, the next one closes the dialog.
    if (e.key === "Escape" && input.value && !e.isComposing) {
      e.preventDefault();
      input.value = "";
      filter(0);
    }
  };
  modal.onkeydown = (e) => {
    if (e.ctrlKey && !e.altKey && (e.key === "f" || e.key === "F")) {
      e.preventDefault();
      input.focus();
      input.select();
    }
  };
  changes.onclick = () => tab(false);
  history.onclick = () => tab(true);
  $("#gitRefresh").onclick = refresh;
  $("#gitClose").onclick = () => modal.close();
  modal.onclose = () => {
    ++seq;
    reset();
    data = null;
    queries.fill("");
    input.value = "";
  };
  $("#gitBtn").onclick = () => {
    root = isDir() ? here().dirs.at(-1) : selected.path;
    $("#gitTitle").textContent = "Git　" + name(root);
    modal.showModal();
    refresh();
  };
})();
