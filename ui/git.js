(() => {
  const modal = $("#gitView"),
    list = $("#gitList"),
    patch = $("#patch"),
    changes = $("#gitChanges"),
    history = $("#gitHistory");
  let root,
    data,
    seq = 0;
  const labels = {
    M: tr("修改"),
    A: tr("新增"),
    D: tr("删除"),
    R: tr("重命名"),
    C: tr("复制"),
    T: tr("类型改变"),
  };
  async function preview(btn, request) {
    const id = ++seq;
    for (const el of list.children) el.setAttribute("aria-pressed", el === btn);
    patch.scrollTop = patch.scrollLeft = 0;
    if (!request) {
      patch.textContent = tr("尚未纳入版本记录，没有可比较的版本。");
      return;
    }
    patch.textContent = tr("正在读取差异…");
    try {
      const { patch: text, clipped } = await api("git", request, root);
      if (id !== seq) return;
      if (!text) {
        patch.textContent = tr("没有可显示的文本差异。");
        return;
      }
      const lines = text.split("\n");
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
    } catch (err) {
      if (id === seq) patch.textContent = String(err);
    }
  }
  function tab(log) {
    ++seq;
    list.replaceChildren();
    patch.textContent = "";
    changes.setAttribute("aria-pressed", !log);
    history.setAttribute("aria-pressed", log);
    const add = (title, hint, request) => {
      const b = document.createElement("button");
      b.innerHTML = esc(title) + "<small>" + esc(hint) + "</small>";
      b.title = title + "\n" + hint;
      b.onclick = () => preview(b, request);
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
    list.scrollTop = 0;
    if (list.firstChild) list.firstChild.click();
    else
      patch.textContent = log
        ? tr("此分支还没有提交。")
        : tr("工作区干净，没有待提交的改动。");
  }
  async function refresh() {
    const id = ++seq;
    list.replaceChildren();
    patch.textContent = "";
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
  changes.onclick = () => tab(false);
  history.onclick = () => tab(true);
  $("#gitRefresh").onclick = refresh;
  $("#gitClose").onclick = () => modal.close();
  modal.onclose = () => {
    ++seq;
    data = null;
    list.replaceChildren();
    patch.replaceChildren();
  };
  $("#gitBtn").onclick = () => {
    root = isDir() ? here().dirs.at(-1) : selected.path;
    $("#gitTitle").textContent = "Git　" + name(root);
    modal.showModal();
    refresh();
  };
})();
