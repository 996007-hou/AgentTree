use agenttree::history::capture;
use rusqlite::Connection;
use serde_json::{Value, json};
const DAY: i64 = 86_400_000;
const NOW: i64 = 1_797_242_400_000;
fn data(dirs: &[(&str, i64)]) -> Value {
    let items = dirs
        .iter()
        .map(|(path, n)| json!({"path":path,"size":{"logical":n,"disk":n}}))
        .collect::<Vec<_>>();
    let n: i64 = dirs.iter().map(|p| p.1).sum();
    json!({"items":items,"total":{"logical":n,"disk":n},"incomplete":false})
}
#[test]
fn immediate_navigation_is_not_a_second_baseline() {
    let mut db = Connection::open_in_memory().unwrap();
    let report = data(&[("a", 100)]);
    capture(&mut db, &report, NOW).unwrap();
    let h = capture(&mut db, &report, NOW + 5000).unwrap();
    assert_eq!(h["points"].as_array().unwrap().len(), 1);
    assert_eq!(h["now"], NOW);
}
#[test]
fn ranges_retention_and_partial_scans() {
    let mut db = Connection::open_in_memory().unwrap();
    for days in [40, 20, 5, 0] {
        capture(&mut db, &data(&[("a", 100 - days)]), NOW - days * DAY).unwrap();
    }
    let mut partial = data(&[("a", 0)]);
    partial["incomplete"] = json!(true);
    let h = capture(&mut db, &partial, NOW + 1).unwrap();
    assert_eq!(h["points"].as_array().unwrap().len(), 3);
    for (i, n) in [100, 95, 80].iter().enumerate() {
        assert_eq!(h["periods"][i]["sizes"]["a"]["size"]["logical"], *n);
    }
}
#[test]
fn additions_removals_and_restarts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.sqlite");
    let mut db = Connection::open(&path).unwrap();
    let h = capture(&mut db, &data(&[("a", 10)]), NOW).unwrap();
    assert_eq!(h["points"].as_array().unwrap().len(), 1);
    capture(&mut db, &data(&[("a", 11), ("b", 999)]), NOW + 1000).unwrap();
    drop(db);
    let mut db = Connection::open(path).unwrap();
    for i in 2..9 {
        capture(
            &mut db,
            &data(&[("a", 11 + i), ("b", 999 + i)]),
            NOW + i * 1000,
        )
        .unwrap();
    }
    let h = capture(&mut db, &data(&[("a", 11), ("b", 1001)]), NOW + 9900).unwrap();
    assert_eq!(h["points"][0]["disk"], 1010);
    assert_eq!(h["points"][1]["disk"], 1012);
    assert_eq!(h["periods"][1]["sizes"]["b"]["size"]["disk"], 999);
    assert_eq!(h["periods"][1]["sizes"]["a"]["size"]["disk"], 10);
    let h = capture(&mut db, &data(&[("a", 11)]), NOW + 12000).unwrap();
    assert_eq!(h["points"].as_array().unwrap().len(), 1);
}
#[cfg(windows)]
#[test]
fn actual_copy_move_delete_and_top_files() {
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let roots = [dir.path().join("a"), dir.path().join("b")];
    for d in &roots {
        fs::create_dir(d).unwrap();
    }
    let mut db = Connection::open_in_memory().unwrap();
    let mut c = agenttree::usage::Cache::default();
    let mut scan = |i| {
        let report = c.poll(&roots, false, true).unwrap();
        let h = capture(&mut db, &report, NOW + i * 1000000i64).unwrap();
        (report, h)
    };
    scan(0i64);
    let file = roots[0].join("sample");
    let new = roots[1].join("sample");
    fs::write(&file, [0; 8192]).unwrap();
    let (_, h) = scan(1);
    assert_eq!(h["points"][1]["logical"], 8192);
    fs::rename(file, &new).unwrap();
    let (r, h) = scan(2);
    assert_eq!(h["points"][2]["logical"], 8192);
    assert_eq!(r["largest"]["logical"][0]["path"], new.to_str().unwrap());
    fs::remove_file(new).unwrap();
    let (_, h) = scan(3);
    assert_eq!(h["points"][3]["logical"], 0);
    for n in 1..=15 {
        fs::write(roots[0].join(n.to_string()), vec![0; n * 1024]).unwrap();
    }
    fs::hard_link(roots[0].join("15"), roots[1].join("shared")).unwrap();
    let (r, _) = scan(4);
    let top = r["largest"]["logical"].as_array().unwrap();
    assert_eq!(top.len(), 10);
    assert_eq!(top[0]["bytes"], 15360);
    assert_eq!(top[9]["bytes"], 6144);
}

#[test]
fn incomplete_root_does_not_block_healthy_roots_or_inflate_shared_bytes() {
    let mut db = Connection::open_in_memory().unwrap();
    let mut report = data(&[("a", 20), ("b", 30), ("c", 40)]);
    report["incomplete"] = json!(true);
    report["items"][0]["skipped"] = json!(3);
    report["items"][0]["links"] = json!(1);
    report["items"][1]["exclusive"] = json!({"disk":20,"logical":20});
    report["items"][2]["exclusive"] = json!({"disk":30,"logical":30});
    report["overlaps"] = json!([{"paths":["a","b","c"],"size":{"disk":10,"logical":10}}]);
    let first = capture(&mut db, &report, NOW).unwrap();
    assert_eq!(first["excluded"], json!([{"path":"a","missing":2}]));
    assert_eq!(first["points"][0]["disk"], 60);
    assert!(first["periods"][1]["sizes"]["a"].is_null());
    let next = capture(&mut db, &report, NOW + 61000).unwrap();
    assert_eq!(next["points"].as_array().unwrap().len(), 2);
    let recovered = capture(
        &mut db,
        &data(&[("a", 20), ("b", 30), ("c", 40)]),
        NOW + 62000,
    )
    .unwrap();
    assert_eq!(recovered["points"].as_array().unwrap().len(), 1);
    for row in report["items"].as_array_mut().unwrap() {
        row["skipped"] = json!(4);
    }
    let none = capture(&mut db, &report, NOW + 63000).unwrap();
    assert_eq!(none["comparable"], false);
    assert_eq!(none["now"], NOW + 62000);
}
