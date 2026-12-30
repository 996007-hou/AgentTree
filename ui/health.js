// Read the current global snapshot. No extra filesystem operations on navigation.
const healthKinds = {
  source: ["源码文件", "#1268ad"],
  dependencies: ["项目依赖", "#08796e"],
  build: ["可能的构建产物", "#a85918"],
  cache: ["可能的缓存", "#7452ad"],
  other: ["其他文件", "#50637c"],
};
let healthFilter = "all", healthPath = "";

function projectChecks(items, associations, now) {
  const day = 86400000, mb = 1024 * 1024;
  const projects = new Map();
  for (const entry of associations) {
    const key = entry.path.toLowerCase();
    const p = projects.get(key) || {tools:new Set(), time:0};
    if (!entry.temporary) p.project = true;
    if (!entry.temporary && entry.name) p.label = entry.name;
    p.tools.add(entry.tool);
    p.time = Math.max(p.time, entry.time || 0);
    projects.set(key,p);
  }
  const rows = [];
  for (const item of items) {
    const p = projects.get(item.path.toLowerCase());
    if (!p?.project) continue;
    const total = item.size.disk;
    const review = (item.profile?.cache?.disk || 0) + (item.profile?.build?.disk || 0);
    const days = p.time && now >= p.time ? Math.floor((now-p.time)/day) : null;
    const incomplete = item.skipped > (item.links || 0);
    rows.push({item, total, review, days, incomplete, time:p.time, tools:[...p.tools],
      label:p.label || name(item.path), stale:total >= 1024*mb && days != null && days >= 30,
      heavy:!incomplete && review >= 512*mb && review >= total/2});
  }
  return rows.sort((a,b) => b.total-a.total || a.item.path.localeCompare(b.item.path));
}

function renderHealth() {
  const area = $("#analysis");
  const rows = projectChecks(stats?.items || [], links, Date.now());
  const query = search.value.trim().toLowerCase();
  const filtered = rows.filter(r => [r.label,r.item.path,...r.tools].join(" ").toLowerCase().includes(query));
  const visible = filtered.filter(r => healthFilter === "all" || r[healthFilter]);
  const current = visible.find(r => r.item.path === healthPath) || visible[0];
  $("#count").textContent = visible.length + " / " + rows.length + tr(" 个项目");
  $("#detail").textContent = current?.item.path || "";
  $("#detail").title = current?.item.path || "";
  area.innerHTML = tr('<div class="analysisTitle"><h2>项目空间体检</h2><small>按磁盘占用排序 · 不含临时工作</small></div>') +
    '<div class="healthFilters"></div><div class="healthBody"><div class="healthList"></div><section class="healthPanel"></section></div>';
  const filters = area.querySelector(".healthFilters");
  for (const [key,label] of [["all","全部项目"],["heavy","构建与缓存偏高"],["stale","长期无会话的大项目"]]) {
    const count = key === "all" ? filtered.length : filtered.filter(r => r[key]).length;
    const tab = button(filters, tr(label) + " · " + count, () => { healthFilter = key; renderHealth(); });
    tab.setAttribute("aria-pressed", key === healthFilter);
  }
  const body = area.querySelector(".healthBody");
  const rules = document.createElement("p");
  rules.className = "healthRules";
  rules.textContent = tr("构建与缓存合计至少 512 MB 且占项目一半时提示。至少 1 GB 且 30 天没有已知 AI 会话的项目单独列出。");
  area.append(rules);
  if (!current) {
    body.textContent = !stats && refreshing ? tr("正在统计工作目录…") : tr("暂无匹配项目");
    return;
  }
  const list = body.querySelector(".healthList");
  const panel = body.querySelector(".healthPanel");
  for (const r of visible) {
    const hint = r.incomplete ? tr("统计不完整") : r.heavy ? tr("构建与缓存偏高") :
      r.stale ? tr("长期无会话的大项目") : r.tools.join(" · ");
    const b = button(list, "<b>" + esc(r.label) + "</b><strong>" + size(r.total) +
      "</strong><small>" + esc(hint) + "</small>", () => {
      healthPath = r.item.path;
      for (const entry of list.children) entry.setAttribute("aria-pressed", entry === b);
      $("#detail").textContent = $("#detail").title = healthPath;
      healthDetails(panel,r);
    });
    b.title = r.item.path;
    b.setAttribute("aria-pressed",r === current);
  }
  healthDetails(panel,current);
  const active = list.querySelector('[aria-pressed="true"]');
  list.scrollTop = Math.max(0, active.offsetTop - list.clientHeight/3);
}

function healthDetails(panel,r) {
  panel.innerHTML = '<div class="healthHeader"><h3>' + esc(r.label) + '</h3></div>' +
    '<small>' + esc(r.tools.join(" · ")) + " · " + tr("最近会话") + " " + date(r.time) + '</small>' +
    '<div class="healthTotals"><span>' + tr("磁盘占用") + '<b>' + size(r.total) + '</b></span><span>' +
    tr("待核查占用") + '<b>' + size(r.review) + '</b></span></div>' +
    '<div id="treemap"></div><div class="healthLegend"></div>';
  button(panel.querySelector(".healthHeader"),tr("打开项目"),() => drill(r.item.path));
  const parts = [];
  for (const [key,[label,color]] of Object.entries(healthKinds)) {
    const category = r.item.profile?.[key];
    if (!category?.count) continue;
    const bytes = category.disk;
    const locate = () => api("locate","",category.path);
    const tip = tr("定位该类最大文件") + " · " + category.path + " · " + size(category.largest);
    const line = document.createElement("div");
    panel.querySelector(".healthLegend").append(line);
    const show = () => showProfileFiles(r,key);
    const b = button(line,
      '<i></i><span>' + tr(label) + ' · ' + category.count + '</span><strong>' + size(bytes) +
      '</strong><small>' + (r.total ? (100*bytes/r.total).toFixed(1)+"%" : "—") + '</small>' + glyph("E76C"), show);
    b.firstChild.style.background = color;
    b.title = tr("查看分类大文件");
    const reveal = button(line,glyph("E8DA"),locate,"healthLocate");
    reveal.title = tip;
    reveal.setAttribute("aria-label",tip);
    if (bytes) parts.push({label:tr(label), color, bytes, action:show, tip:tr(label) + " · " + tr("查看分类大文件")});
  }
  paintMap(panel.querySelector("#treemap"),parts);
  const warning = document.createElement("p");
  warning.className = "healthRules";
  warning.textContent = (r.incomplete ? tr("统计不完整") + " · " : "") +
    tr("点击色块或分类查看前 10 个大文件，右侧图标定位最大文件。待核查占用为构建和缓存的估算上限，可能包含发布文件或共享文件，请勿直接删除。");
  panel.append(warning);
}

// The dialog always uses the same snapshot as its project card.
let profileRequest = 0;
async function showProfileFiles(project, key) {
  const dialog = $("#profileDialog"), body = $("#profileBody"), note = $("#profileStatus");
  const request = ++profileRequest;
  const sampledAt = stats?.sampledAt;
  const active = () => dialog.open && request === profileRequest;
  $("#profileTitle").textContent = project.label + " · " + tr(healthKinds[key][0]);
  note.textContent = tr("正在读取…");
  body.replaceChildren();
  if (!dialog.open) dialog.showModal();
  try {
    const result = await api("profileFiles",key,project.item.path);
    if (!active()) return;
    if (!result || result.sampledAt !== sampledAt) {
      note.textContent = tr("统计已改变，请关闭后重新查看。");
      return;
    }
    const {disk, count, files} = result;
    const listed = files.reduce((sum,f) => sum+f.disk,0);
    const share = n => disk ? (100*n/disk).toFixed(1)+"%" : "—";
    note.textContent = (result.incomplete ? tr("统计不完整") + " · " : "") +
      tr("磁盘占用") + " " + size(disk) + " · " + files.length + " / " + count +
      tr(" 个文件") + " · " + tr("榜内占比 ") + share(listed) + " · " + stamp(sampledAt);
    const add = (tag, parent, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    };
    const header = add("div", body, "");
    header.className = "profileRow profileHeading";
    for (const key of ["名称","文件大小","磁盘占用","占比"]) add("span",header,tr(key));
    for (const f of files) {
      const row = button(body,"",async () => {
        try { await api("locate","",f.path); }
        catch {
          if (active()) note.textContent = tr("无法定位文件，请检查路径或按 F5 更新。");
        }
      },"profileRow");
      row.title = tr("定位 ") + f.path;
      const info = add("span",row,"");
      add("b",info,name(f.path));
      add("small",info,f.path);
      add("span",row,size(f.logical));
      const amount = add("strong",row,size(f.disk));
      const bar = add("span",amount,"");
      bar.style.width = disk ? (100*f.disk/disk)+"%" : "0%";
      bar.style.background = healthKinds[key][1];
      add("span",row,share(f.disk));
      row.insertAdjacentHTML("beforeend",glyph("E8DA"));
    }
    if (count > files.length) add("p",body,tr("榜外文件 ") + (count-files.length) + " · " + size(Math.max(0,disk-listed)));
    body.scrollTop = 0;
  } catch {
    if (active()) note.textContent = tr("无法读取分类明细，请按 F5 更新统计。");
  }
}
