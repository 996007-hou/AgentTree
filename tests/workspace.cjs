// Run with node --test tests/workspace.cjs. No WebView or real index needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const context = vm.createContext({
  $: () => ({}), tr: s => s,
  document: { querySelector: () => ({}) },
  localStorage: { getItem: () => null },
});
for (const file of ["workspace.js", "disks.js", "pressure.js", "health.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../ui", file), "utf8"), context);
}

test("folder trends break growth streaks at gaps and keep real zero sizes", () => {
  const changes = sizes => context.folderChanges(sizes.map((bytes, at) => ({ at, bytes })));
  const report = changes([0, 40, null, 500, 515, 525]);
  assert.deepEqual(Array.from(report.rows, row => row.delta), [null, 40, null, null, 15, 10]);
  assert.equal(report.streak, 2);
  assert.equal(report.peak.delta, 40);
  assert.equal(changes([10, 50, 30]).streak, 0);
  assert.equal(changes([10, null, 50]).peak, null);
});

test("arbitrary root subsets count a shared identity just once", () => {
  const size = disk => ({ disk, logical: disk * 2 });
  const paths = ["A", "B", "C"];
  const items = paths.map(path => ({
    path, size: size(60), exclusive: size(50), skipped: 0, unwatched: false, count: 2,
  }));
  const report = { items, overlaps: [{ paths, size: size(10), count: 1 }] };
  for (const n of [3, 1, 2, 1]) {
    const subset = context.scopeReport(report, items.slice(0, n));
    assert.equal(subset.count, n + 1);
    assert.equal(subset.total.disk, n * 50 + 10);
    assert.equal(subset.total.logical, n * 100 + 20);
    assert.equal(subset.shared.disk, n > 1 ? 10 : 0);
    assert.equal(subset.items[0].exclusive.disk, n > 1 ? 50 : 60);
  }
  assert.equal(items[0].exclusive.disk, 50);
  assert.equal(context.scopeReport(report, [{ path: "new" }]), null);
});

test("largest drop compares adjacent samples and requires matching coverage", () => {
  const row = { history: [
    { ms: 1, free: 200, workspace: 20, comparable: true },
    { ms: 2, free: 250, workspace: 10, comparable: true },
    { ms: 3, free: 130, workspace: 40, comparable: true },
  ], free: 100, workspace: 50 };
  const event = context.largestDrop(row, 4);
  assert.equal(event.start, 2);
  assert.equal(event.end, 3);
  assert.equal(event.drop - event.net, 90);
  row.history[1].comparable = false;
  assert.equal(context.largestDrop(row, 4).net, null);
  row.history = [];
  assert.equal(context.largestDrop(row, 4), null);
});

test("diagnostics compare allocations, matching temp scope and actual peak", () => {
  const sample = (ms, free, disk, temp) => ({ms,drive:{id:"a",total:5000,free,
    files:{sys:{disk,bytes:9999},legacy:{bytes:999}},temp:{disk:temp,scope:[1]}}});
  const data = [sample(1,3000,5,10),sample(100000,600,30,50),
    sample(630000,500,90,40),sample(700000,400,200,20)];
  let r = context.pressureComparison(data,3,true);
  assert.equal(r.start,100000);
  assert.equal(r.sum,140);
  assert.equal(r.remainder,60);
  assert.equal(r.unknown.join(), "legacy");
  assert.equal(context.pressureComparison(data,3).sum,90);
  data[3].drive.temp.scope=[2];
  assert.equal(context.pressureComparison(data,3).sum,110);
  data[3].drive.id="b";
  assert.equal(context.pressureComparison(data,3),null);
  assert.equal(context.pressureComparison(data,0),null);
});
test("drive rankings use independent categories and sum only listed gains", () => {
  const drive={disk:[{bytes:99}],categories:{cache:{disk:[{bytes:7},{bytes:3}],logical:[{bytes:4}]}}};
  assert.equal(context.rankedFiles(drive,"cache","disk").subtotal,10);
  assert.equal(context.rankedFiles(drive,"cache","logical").subtotal,4);
  assert.equal(context.rankedFiles(drive,"build","disk").files.length,0);
  assert.equal(context.rankedFiles(drive,"all","disk").subtotal,99);
});

test("custom interval rejects reversed, missing and cross-volume readings", () => {
  const rows=[1,2,3].map(n=>({ms:n*60000,drive:{id:"same",total:1000,free:600-10*n}}));
  assert.equal(context.nearestReading(rows,58000),0);
  assert.equal(context.nearestReading(rows,300000),-1);
  assert.equal(context.pressureComparison(rows,2,false,0).used,20);
  assert.equal(context.pressureComparison(rows,1,false,1),null);
  assert.equal(context.pressureComparison(rows,1,false,2),null);
  assert.equal(context.pressureComparison(rows,2,false,-1),null);
  rows[1].drive.id="other";
  assert.equal(context.pressureComparison(rows,2,false,0),null);
});

test("project checkup uses latest association, exact thresholds and complete scans", () => {
  const mb=1048576, day=86400000, now=100*day;
  const item={path:"C:/Demo",size:{disk:1024*mb},profile:{cache:{disk:200*mb},build:{disk:312*mb}}};
  const old={path:"c:/demo",tool:"A",name:"Demo",time:now-30*day};
  const recent={...old,tool:"B",time:now-day,temporary:true};
  const check = (...links) => context.projectChecks([item],links,now)[0];
  assert.equal(check(recent),undefined);
  assert.equal(check(old).heavy,true);
  assert.equal(check(old).stale,true);
  assert.equal(check({...old,time:0}).stale,false);
  assert.equal(check(old,recent).stale,false);
  assert.equal(check(old,recent).tools.length,2);
  assert.equal(check(old,recent).review,512*mb);
  item.skipped=1;
  assert.equal(check(old).heavy,false);
  item.links=1;
  assert.equal(check(old).heavy,true);
  item.size.disk++;
  assert.equal(check(old).heavy,false);
});
