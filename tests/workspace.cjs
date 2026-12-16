// Run with node --test tests/workspace.cjs. No WebView or real index needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const context = vm.createContext({
  document: { querySelector: () => ({}) },
  localStorage: { getItem: () => null },
});
for (const file of ["workspace.js", "disks.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../ui", file), "utf8"), context);
}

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
