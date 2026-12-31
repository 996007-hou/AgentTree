const { chromium } = require("playwright-core"),
  assert = require("node:assert/strict");
(async () => {
  const b = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const p = await b.newPage({ viewport: { width: 1050, height: 740 } });
    p.setDefaultTimeout(4000);
    const errors = [];
    p.on("pageerror", (e) => {
      errors.push(e.message);
      console.log(e.message);
    });
    await p.addInitScript(() => {
      window.ops = [];
      window.discoveryRevision = 0;
      const now = Date.now();
      const rows = ["Alpha", "Beta", "Chat"].map((name, i) => ({
        path: "C:\\" + name,
        tool: i === 1 ? "WorkBuddy" : "Codex",
        name,
        time: now - i * 86400000,
        recent: i === 0 ? [now - 86400000, now - 86400001] : [],
        temporary: i === 2,
        available: true,
      }));
      const sz = (disk) => ({ disk, logical: disk });
      const top = {
        disk: [{ path: "C:\\Alpha\\build.bin", bytes: 30, before: 0 }],
        logical: [],
      };
      const report = {
        total: sz(160),
        count: 4,
        items: rows.map((r, i) => ({
          path: r.path,
          count: 2,
          skipped: 0,
          unwatched: false,
          profile: {
            source:{disk:20,count:1,largest:20,path:r.path+"\\entry.ts"},
            build:{disk:40,count:12,largest:20,path:r.path+"\\build\\demo.bin"},
          },
          size: sz(60),
          exclusive: sz(50),
        })),
        shared: sz(10),
        overlaps: [{ paths: rows.map((r) => r.path), size: sz(10), count: 1 }],
        sampledAt: now,
        history: {
          now,
          periods: [{start:0, at:now-5000, sizes:{[rows[0].path.toLowerCase()]:{ms:now-5000,size:sz(40)}}},
            {start:0,sizes:{}},{start:0,sizes:{}}],
          points: [],
        },
        largest: { disk: [], logical: [] },
        growth: {
          at: now - 9000,
          top,
          drives: { "C:": {...top, categories:{cache:{
            disk:[{path:"C:\\Alpha\\.cache\\item.bin",bytes:8,before:12}],
            logical:[{path:"C:\\Alpha\\.cache\\item.bin",bytes:5,before:10}]
          }}} },
          added: sz(30),
          removed: sz(0),
          roots: {},
        },
        diskReport: {
          at: now,
          failed: [],
          rows: [
            {
              letter: "C:",
              count: 3,
              total: 1000,
              free: 100,
              workspace: 160,
              history: [
                { ms: now - 60000, free: 200, workspace: 130, comparable: true },
              ],
              change: 30,
            },
          ],
        },
      };
      window.__TAURI__ = {
        core: {
          invoke: async (_, { action, path, tool }) => {
            ops.push(action);
            if (action === "git") {
              if (tool) return { patch: "+demo", clipped: false };
              return {
                branch: "main",
                files: [{ path: "one.js", code: " M" }, { path: "two.js", code: "??" }],
                history: [{ id: "abc123456", title: "Demo fix", author: "Tester", time: 100 }],
              };
            }
            if (action === "rescan" || action === "overview") {
              await new Promise((r) => setTimeout(r, 650));
              return report;
            }
            return {
              list: rows,
              profileFiles: {sampledAt:window.staleProfile ? now-1 : now,disk:tool==="build"?40:20,count:tool==="build"?12:1,
                files:tool==="build"?Array.from({length:10},(_,i)=>({
                  path:path+"\\build\\"+(i?"part"+i:"demo")+".bin",disk:i?2:20,logical:i?2:12
                })):[{path:path+"\\entry.ts",disk:20,logical:12}]},
              browse: {items:[{path:path+"\\demo.bin",name:"demo.bin",bytes:100,dir:false}],skipped:0},
              folderStats: {items:[{path:path+"\\demo.bin",size:sz(128),exclusive:sz(128),skipped:0}],total:sz(128),count:1,shared:sz(0)},
              pressure: {enabled:true,series:[
                {ms:now-120000,drive:{total:1000,free:350,files:{"pagefile.sys":{bytes:90,disk:100,time:now-120000}}},memory:null,apps:[]},
                {ms:now-60000,drive:{total:1000,free:200,files:{"pagefile.sys":{bytes:100,disk:110,time:now-60000}}},memory:null,apps:[]},
                {ms:now,drive:{total:1000,free:100,files:{"pagefile.sys":{bytes:200,disk:190,time:now}}},
                  memory:{available:400,physical:800,commit:700,limit:900},apps:[{name:"Demo.exe",bytes:100,count:2}]},
              ]},
              status: { drop: window.testDrop, automatic: true, discoveryRevision: window.discoveryRevision },
              progress: { done: 1, total: 3, paths: ["C:\\Alpha"], files: 600 },
              preview: {
                items: rows,
                errors: [],
                duplicates: 4,
                hiddenEmpty: 2,
              },
              wholeDiskLatest: null,
              wholeDiskScan: { failed: [], files: 10, drives: [{ letter: "C:", at: now, previousAt: now - 60000,
                unreadable: 0, links: 0, rows: [{ path: "C:\\Demo", bytes: 300, growth: 200 }] }] },
              wholeDiskProgress: { drive: "C:", files: 10 },
              wholeDiskCompare: { failed: [], drives: [{ letter: "C:", at: now, previousAt: now - 60000, unreadable: 0, links: 0,
                trend: path ? [{at:now-60000,bytes:100},{at:now,bytes:300}] : undefined,
                rows: [{ path: path ? "C:\\Demo\\Child" : "C:\\Demo", bytes: 300, growth: 200 }] }] },
              wholeDiskFiles: [{ path: "C:\\Demo\\large.bin", bytes: 100, time: now }],
              backupList: [{name:"AgentTree-demo.sqlite", bytes: 100, time: now}],
              backupCreate: {name:"AgentTree-demo.sqlite"},
              checkUpdate: {current:"0.9.9",latest:"v1.0.0",available:true,notes:"Demo release"},
              import: {
                visible: 3,
                temporary: 1,
                projects: 2,
                merged: 0,
                roots: 3,
              },
              preferences: { interval: 30, threshold: 0 },
            }[action];
          },
        },
      };
    });
    const start = await b.newPage();
    start.setDefaultTimeout(5000);
    start.on("pageerror", (e) => errors.push(e.message));
    await start.addInitScript(() => {
      window.calls = [];
      window.__TAURI__ = {
        core: {
          invoke: async (_, { action }) => {
            calls.push(action);
            return {
              status: {},
              list: [],
              preview: {
                items: [{ path: "X:\\Demo", tool: "Cursor" }],
                errors: [],
                duplicates: 0,
                hiddenEmpty: 0,
              },
              overview: { items: [], overlaps: [], sampledAt: Date.now() },
              preferences: { interval: 30, threshold: 0 },
            }[action];
          },
        },
      };
    });
    await start.goto(
      require("url").pathToFileURL(require("path").resolve("ui/index.html"))
        .href,
    );
    await start.waitForSelector("#historyPicker[open] #historyList label");
    assert.equal(await start.locator("#historyList input:checked").count(), 0);
    assert.match(await start.innerText("#historyList"), /实验性/);
    await start.click("#historyCancel");
    assert.equal(await start.evaluate(() => calls.includes("import")), false);
    await start.reload();
    await start.waitForSelector("#refresh:enabled");
    assert.equal(await start.evaluate(() => calls.includes("preview")), false);
    await start.click("#more");
    await start.click("#ai");
    await start.waitForSelector("#registerAll");
    await start.keyboard.press("Escape");
    await start.click("#settingsBtn");
    await start.click("#usageCounts summary");
    assert.match(await start.innerText("#featureCounts"), /让 AI 登记 · 1/);
    await start.click("#clearCounts");
    assert.match(await start.innerText("#featureCounts"), /让 AI 登记 · 0/);
    await start.selectOption("#language", "en");
    await start.click("#savePrefs");
    await start.waitForSelector('html[lang="en"] #refresh:enabled');
    assert.equal(
      await start
        .innerText("#historyBtn")
        .then((s) => s.includes("Import history")),
      true,
    );
    await start.click("#historyBtn");
    await start.waitForSelector("#historyList input");
    assert.match(await start.innerText("#historyList"), /Experimental/);
    await start.click("#historyCancel");
    await start.close();
    await p.goto(
      require("url").pathToFileURL(require("path").resolve("ui/index.html"))
        .href,
    );
    await p.waitForFunction(() =>
      document.querySelector("#progress").innerText.includes("600"),
    );
    await p.waitForSelector("#refresh:enabled");
    const nav = (t) =>
      p.locator("nav button").filter({ hasText: t }).first().click();
    await p.waitForSelector(".dashboard");
    assert.deepEqual(await p.locator(".dashCards strong").allTextContents(), ["2","1","160 B","—"]);
    assert.match(await p.innerText(".dashLists"), /[+]20 B/);
    assert.equal(await p.locator(".dashDrives button").count(),1);
    assert.match(await p.innerText(".dashCurve"), /−100 B/);
    await p.fill("#search","WorkBuddy");
    assert.match(await p.innerText(".dashLists"), /Beta/);
    assert.doesNotMatch(await p.innerText(".dashLists"), /Alpha/);
    await p.fill("#search","");
    assert.equal(await p.locator(".dashLists section:first-child .dashPair").count(),2);
    await p.locator(".dashCards button").nth(1).click();
    assert.match(await p.innerText("#rows"), /Chat/);
    await nav("首页");
    await nav("全部工作目录");
    const total = () => p.innerText("#total");
    assert.equal(await total(), "110 B");
    const grip = p.locator(".columnGrip").first(),
      width = async () =>
        (await p.locator("#columns button").first().boundingBox()).width;
    const drag = async (dx) => {
      const box = await grip.boundingBox();
      const x = box.x + 6,
        y = box.y + 12;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + dx, y, { steps: 5 });
      await p.mouse.up();
    };
    const orig = await width();
    await drag(-48);
    assert(Math.abs((await width()) - orig + 48) < 2);
    await drag(62);
    assert(Math.abs((await width()) - orig - 14) < 2);
    assert(
      Math.abs(
        (await width()) -
          (await p.locator(".row > span").first().boundingBox()).width,
      ) < 1,
    );
    await nav("Codex");
    assert(Math.abs((await width()) - orig - 14) < 2);
    await grip.dblclick();
    assert(Math.abs((await width()) - orig) < 1);
    const secondGrip = p.locator(".columnGrip").nth(1);
    const secondWidth = async () => (await p.locator("#columns button").nth(1).boundingBox()).width;
    const beforeSecond = await secondWidth();
    const secondBox = await secondGrip.boundingBox();
    await p.mouse.move(secondBox.x + 6, secondBox.y + 12);
    await p.mouse.down();
    await p.mouse.move(secondBox.x + 106, secondBox.y + 12, { steps: 5 });
    await p.mouse.up();
    assert(Math.abs((await secondWidth()) - beforeSecond - 100) < 2);
    assert(Math.abs((await secondWidth()) - (await p.locator(".row > span").nth(1).boundingBox()).width) < 2);
    await secondGrip.dblclick();
    assert(Math.abs((await secondWidth()) - beforeSecond) < 2);
    const lastGrip = p.locator(".columnGrip").last();
    await lastGrip.press("Shift+ArrowRight");
    await grip.press("ArrowRight");
    await p.locator(".columnReset").click();
    assert(await p.locator(".columnReset").isHidden());
    assert(Math.abs((await width()) - orig) < 2);
    assert.equal(await p.evaluate(() => localStorage.getItem("projectColumnWidth4")), null);

    await nav("Codex");
    assert.equal(await total(), "60 B");
    await nav("临时工作");
    assert.equal(await total(), "60 B");
    await nav("C:");
    assert.equal(await total(), "60 B");
    await nav("全部工作目录");
    await p.locator(".row").last().click();
    await p.click("#more");
    await p.click("#gitBtn");
    await p.waitForSelector("#gitList button");
    await p.fill(".gitFind input", "two");
    assert.equal(await p.locator("#gitList button:visible").count(), 1);
    await p.click("#gitHistory");
    await p.fill(".gitFind input", "missing");
    assert.equal(await p.locator("#gitList button:visible").count(), 0);
    await p.fill(".gitFind input", "tester abc123");
    assert.equal(await p.locator("#gitList button:visible").count(), 1);
    await p.click("#gitChanges");
    assert.equal(await p.inputValue(".gitFind input"), "two");
    await p.click("#gitClose");
    await p.click("#pin");
    assert.match(await p.locator(".row").first().innerText(), /★ Beta/);
    await nav("收藏夹");
    assert.equal(await total(), "60 B");
    await nav("最近工作");
    assert.equal(await p.locator(".timeline button").count(), 4);
    const ranges = p.locator('[data-recent="days"] button');
    await ranges.first().click();
    assert.equal(await p.locator(".timeline button").count(), 1);
    await ranges.last().click();
    const recentTools = p.locator('[data-recent="tool"] button');
    await recentTools.filter({ hasText: "WorkBuddy" }).click();
    assert.equal(await p.locator(".timeline button").count(), 1);
    await recentTools.first().click();
    await p.locator(".timeline button").last().click();
    assert.match(await p.innerText("#detail"), /Chat/);
    await p.evaluate(async () => { window.testDrop = ["C:", 2147483648]; await checkStatus(); });
    assert.match(await p.innerText("#dropAlert"), /C:.*2.0 GB/);
    await p.click("#dropAlert");
    await p.waitForSelector(".spaceEvent");
    assert.match(await p.innerText(".spaceEvent"), /−100 B/);
    await p.click(".spaceEvent button");
    await p.waitForSelector("#pressureTime");
    assert.match(await p.innerText("#pressureHistoryNote"), /最接近/);
    assert.match(await p.innerText("#pressureSample"), /相比上次采样.*[+]100 B/);
    assert.match(await p.innerText("#pressureDelta"), /其余净变化 [+]20 B/);
    assert.match(await p.innerText(".deltaLine"), /[+]80 B/);
    assert.equal(await p.inputValue("#pressureFrom"),"1");
    for (const selector of ["#pressureTime","#pressureFrom","#pressureRange"])
      assert.ok((await p.locator(selector).boundingBox()).width >= 220);
    await p.selectOption("#pressureFrom","0");
    assert.match(await p.innerText("#pressureDelta"), /磁盘已用变化 [+]250 B/);
    assert.equal(await p.locator("#pressureChart rect").count(),1);
    await p.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      configurable:true, value:{writeText:async text => {window.copied=text;}}
    }));
    await p.click("#copyPressure");
    const reportText = await p.evaluate(() => window.copied);
    assert.match(reportText,/pagefile[.]sys  [+]90 B/);
    assert.doesNotMatch(reportText,/Demo[.]exe|Alpha/);
    await p.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error("blocked"); }; });
    await p.click("#copyPressure");
    assert.equal(await p.inputValue("#copyPressureStatus textarea"),reportText);
    await p.evaluate(() => { delete navigator.clipboard; });
    await p.selectOption("#pressureTime","0");
    assert.ok(await p.isDisabled("#copyPressure"));
    await p.click("#pressureClose");
    await p.evaluate(async () => { window.testDrop = null; await checkStatus(); });
    assert.ok(await p.isHidden("#dropAlert"));
    await nav("磁盘总览");
    await p.waitForSelector(".driveTrend svg");
    await p.locator(".inspectDrive").first().click();
    await p.waitForSelector("#pressureChart svg");
    assert.equal(await p.locator("#pressureSample [role=meter]").count(), 3);
    assert.match(await p.innerText("#pressureSample"), /Demo\.exe/);
    await p.selectOption("#pressureTime", "0");
    assert.equal(await p.locator("#pressureSample [role=meter]").count(), 1);
    await p.click("#pressureClose");
    assert.match(await p.innerText(".driveChanges"), /差额 \+70 B/);
    await p.selectOption(".rankControls select:first-child","build");
    assert.equal(await p.locator(".rankFile").count(),0);
    await p.selectOption(".rankControls select:first-child","cache");
    assert.match(await p.innerText(".rankFiles"), /item.bin/);
    assert.match(await p.innerText(".rankControls span"), /[+]8 B/);
    await p.selectOption(".rankControls select:nth-child(2)","logical");
    assert.match(await p.innerText(".rankFiles"), /10 B → 15 B/);
    await p.evaluate(() => renderDisks());
    assert.equal(await p.inputValue(".rankControls select:first-child"),"cache");
    await p.click(".rankFile");
    assert.ok(await p.evaluate(() => ops.includes("locate")));
    await nav("全盘增长检测");
    await p.locator(".wholeDiskControls button").first().click();
    await p.waitForSelector(".wholeDiskRow");
    assert.equal(await p.locator(".wholeDiskTopRank").count(), 1);
    await p.locator(".wholeDiskTopActions button").first().click();
    assert.ok(await p.evaluate(() => ops.includes("wholeDiskOpen")));
    await p.fill("#search", "Demo");
    await p.click(".wholeDiskDrill");
    await p.waitForSelector(".wholeDiskScope");
    assert.equal(await p.locator(".folderSample").count(), 2);
    assert.match(await p.innerText(".folderTrend"), /单次最大增长 \+200 B/);
    assert.equal(await p.inputValue("#search"), "");
    assert.match(await p.innerText("#analysis"), /large\.bin/);
    await p.fill("#search", "child");
    assert.doesNotMatch(await p.innerText("#analysis"), /large\.bin/);
    await p.getByRole("button", {name:"返回全盘"}).click();
    await p.waitForSelector(".wholeDiskDrill");
    assert.equal(await p.locator(".folderTrend").count(), 0);
    assert.equal(await p.inputValue("#search"), "Demo");
    assert.equal(await p.evaluate(() => ops.filter(op => op === "wholeDiskCompare").length), 1);
    await p.fill("#search", "");
    assert.match(await p.innerText(".wholeDiskRow"), /\+200 B/);
    await p.selectOption("#wholeDiskSortBy", "rate");
    assert.match(await p.innerText(".wholeDiskRow"), /11\.7 KB\/小时/);
    await p.selectOption("#wholeDiskMin", "1048576");
    assert.equal(await p.locator(".wholeDiskTopRank").count(), 0);
    assert.equal(await p.locator(".wholeDiskRow").count(), 0);
    await p.selectOption("#wholeDiskMin", "0");
    assert.equal(await p.locator(".wholeDiskRow").count(), 1);
    assert.equal(await p.evaluate(() => ops.filter(op => op === "wholeDiskScan").length), 1);
    await p.selectOption(".wholeDiskControls select", "7");
    await p.waitForFunction(() => !document.querySelector(".wholeDiskControls select").disabled);
    await p.getByRole("button", {name:"查看子目录"}).first().click();
    await p.waitForFunction(() => document.querySelector("#analysis").innerText.includes("large.bin"));
    await p.getByRole("button", {name:"返回全盘"}).click();
    await p.waitForFunction(() => !document.querySelector(".wholeDiskControls select").disabled);
    await nav("项目空间体检");
    assert.equal(await p.locator(".healthList button").count(),2);
    assert.equal(await p.locator("#treemap button").count(),2);
    assert.match(await p.innerText(".healthTotals"), /40 B/);
    await p.click('[data-health="sort:name"]');
    await p.click('[data-health="filter:abnormal"]');
    assert.equal(await p.locator(".healthList button").count(), 0);
    await p.click('[data-health="filter:all"]');
    await p.click('[data-health="sort:total"]');
    await p.locator(".healthList button").last().click();
    assert.match(await p.innerText(".healthHeader"),/Beta/);
    const locateBefore = await p.evaluate(() => ops.filter(op => op==="locate").length);
    await p.locator(".healthLegend button").first().click();
    await p.waitForSelector("#profileDialog[open] button.profileRow");
    assert.match(await p.innerText("#profileStatus"), /100.0%/);
    assert.match(await p.innerText("button.profileRow"),/entry.ts/);
    assert.match(await p.innerText("button.profileRow"),/12 B/);
    await p.click("button.profileRow");
    await p.click("#profileClose");
    await p.locator("#treemap button").first().click();
    await p.waitForSelector("button.profileRow");
    assert.equal(await p.locator("button.profileRow").count(),10);
    assert.match(await p.innerText("#profileBody"),/demo.bin/);
    assert.match(await p.innerText("#profileBody"),/榜外文件 2 · 2 B/);
    assert.match(await p.innerText("#profileStatus"),/95.0%/);
    await p.keyboard.press("Escape");
    await p.evaluate(() => {window.staleProfile=true;});
    await p.locator(".healthLegend button").first().click();
    await p.waitForFunction(() => document.querySelector("#profileStatus").textContent.includes("统计已改变"));
    assert.equal(await p.locator("button.profileRow").count(),0);
    await p.click("#profileClose");
    await p.evaluate(() => {window.staleProfile=false;});
    assert.equal(await p.evaluate(() => ops.filter(op => op==="locate").length),locateBefore+1);
    await p.locator(".healthLocate").first().click();
    assert.equal(await p.evaluate(() => ops.filter(op => op==="locate").length),locateBefore+2);
    await p.fill("#search","Codex");
    assert.equal(await p.locator(".healthList button").count(),1);
    await p.fill("#search","");
    await p.locator(".healthFilters button").last().click();
    assert.match(await p.innerText(".healthBody"),/暂无匹配项目/);
    await p.locator(".healthFilters button").first().click();
    await nav("空间分析");
    assert.equal(
      await p.evaluate(
        () => ops.filter((x) => x === "rescan" || x === "overview").length,
      ),
      1,
    );
    await p.evaluate(() => {
      stats.incomplete = true;
      stats.history.comparable = true;
      stats.history.excluded = [{ path: stats.items[0].path, missing: 122 }];
      stats.history.points = [{ ms: Date.now() - 90000, disk: 100 }];
      renderAnalysis();
    });
    assert.match(await p.innerText("#trend"), /已记录起点/);
    assert.match(await p.innerText(".context"), /122 项未读到/);
    await p.evaluate(() => {
      stats.history.points.push({ ms: Date.now(), disk: 130 });
      renderAnalysis();
    });
    assert.equal(await p.locator("#trend svg").count(), 1);
    const discoveryReads = await p.evaluate(async () => {
      const before = ops.filter(action => action === "list").length;
      window.discoveryRevision = 1;
      await Promise.all([checkStatus(), checkStatus()]);
      await checkStatus();
      return ops.filter(action => action === "list").length - before;
    });
    assert.equal(discoveryReads, 1);
    assert.equal(await p.evaluate(() => discoveryRevision), 1);
    const race = await p.evaluate(async () => {
      const core = window.__TAURI__.core;
      const invoke = core.invoke;
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      try {
        window.discoveryRevision = 2;
        core.invoke = (cmd, args) => args.action === "list" ? pending : invoke(cmd, args);
        const check = checkStatus();
        await Promise.resolve();
        const newer = links.slice();
        links = newer;
        release([]);
        await check;
        return [links === newer, discoveryRevision];
      } finally {
        core.invoke = invoke;
      }
    });
    assert.deepEqual(race, [true, 1]);
    await p.evaluate(() => checkStatus());
    assert.equal(await p.evaluate(() => discoveryRevision), 2);
    assert.equal(await p.evaluate(() => ops.filter(x => x === "rescan" || x === "overview").length), 1);
    await p.click("#historyBtn");
    await p.waitForSelector("#historyList input");
    const visibleLinks = p.locator("#historyList label:visible");
    await p.check("#historyAll");
    await p.check("#historySelectedOnly");
    await visibleLinks.first().locator("input").click();
    assert.equal(await visibleLinks.count(), 2);
    await p.click("#historyClearSelection");
    assert.equal(await visibleLinks.count(), 0);
    assert.match(await p.innerText("#historyCount"), /匹配 0.*已选 0/);
    assert.ok(await p.isDisabled("#historySave"));
    assert.ok(await p.isVisible("#historyNoMatch"));
    await p.uncheck("#historySelectedOnly");
    assert.equal(await visibleLinks.count(), 3);
    await p.check("#historyAll");
    await p.check("#historySelectedOnly");
    await p.click("#historyAll");
    assert.equal(await visibleLinks.count(), 0);
    await p.uncheck("#historySelectedOnly");
    await p.fill("#historySearch", "Codex 临时工作");
    assert.equal(await p.locator("#historyList label:visible").count(), 1);
    await p.check("#historyAll");
    assert.match(await p.innerText("#historyCount"), /项目关联 0.*临时工作关联 1/);
    await p.fill("#historySearch", "WorkBuddy project");
    assert.equal(await p.locator("#historyList label:visible").count(), 1);
    assert.match(await p.innerText("#historyCount"), /含筛选外 1/);
    await p.fill("#historySearch", "");
    await p.check("#historyAll");
    await p.click("#historySave");
    await p.waitForFunction(() => ops.includes("rescan"));
    await p.waitForSelector("#refresh:enabled");
    assert.match(
      await p.innerText("#notice"),
      /临时工作 1.*空目录关联 2.*重复记录 4/,
    );
    await p.waitForSelector("#notice", { state: "hidden", timeout: 8000 });
    await p.evaluate(() => {
      notice("success", 50);
      notice("error");
    });
    await p.waitForTimeout(100);
    assert.equal(await p.innerText("#notice"), "error");
    await p.click("#settingsBtn");
    await p.locator('[data-panel="maintenance"]').click();
    await p.waitForSelector("#backupList .pref");
    await p.click("#backupNow");
    await p.waitForFunction(() => document.querySelector("#backupStatus").innerText.includes("备份完成"));
    await p.click("#checkUpdate");
    await p.waitForSelector("#openRelease:visible");
    assert.match(await p.innerText("#updateStatus"), /v1\.0\.0/);
    await p.locator('[data-panel="general"]').click();
    await p.selectOption("#startPage","folders");
    await p.check("#keepGrowth");
    await p.click("#savePrefs");
    await p.reload();
    await p.waitForSelector("#refresh:enabled");
    assert.ok(await p.isVisible("#rows"));
    await nav("收藏夹");
    assert.equal(await total(), "60 B");
    await p.locator(".row").first().dblclick();
    await p.waitForFunction(() => document.querySelector("#rows").innerText.includes("128 B"));
    const folderRequests = await p.evaluate(() => ops.filter(x => x === "folderStats").length);
    await p.click("#up");
    await p.locator(".row").first().dblclick();
    await p.waitForFunction(() => document.querySelector("#rows").innerText.includes("128 B"));
    assert.equal(await p.evaluate(() => ops.filter(x => x === "folderStats").length), folderRequests);
    await p.evaluate(() => localStorage.setItem("language", "en"));
    await p.reload();
    await p.waitForSelector("#refresh:enabled");
    for (const name of [
      "Home",
      "Project checkup",
      "All folders",
      "Recent",
      "Drives",
      "Storage",
      "Favorites",
    ]) {
      await nav(name);
      const chinese = (await p.innerText("body"))
        .split("\n")
        .filter((l) => /[一-龥]/.test(l));
      assert.deepEqual(chinese, [], name);
    }
    await p.click("#settingsBtn");
    console.log(
      "Settings leftovers",
      (await p.innerText("#general"))
        .split("\n")
        .filter((l) => /[一-龥]/.test(l)),
    );
    assert.deepEqual(errors, []);
    console.log("Edge UI passed");
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
