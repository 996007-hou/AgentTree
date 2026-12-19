#![cfg(windows)]
use agenttree::usage::Cache;
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};
use tempfile::tempdir;

fn changed(c: &mut Cache, p: &[PathBuf], children: bool) -> serde_json::Value {
    let start = Instant::now();
    loop {
        if let Some(v) = c.poll(p, children, false) {
            return v;
        }
        assert!(
            start.elapsed() < Duration::from_secs(4),
            "notification missed"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn assert_idle(c: &mut Cache, paths: &[PathBuf], expected: &serde_json::Value) {
    let start = Instant::now();
    let mut quiet_polls = 0;
    // Windows may deliver delayed directory notifications after the first scan.
    // Verify that any follow-up scan preserves the totals and that polling settles.
    while quiet_polls < 3 {
        if let Some(report) = c.poll(paths, false, false) {
            for field in ["total", "shared", "count", "skipped", "unwatched"] {
                assert_eq!(report[field], expected[field]);
            }
            quiet_polls = 0;
        } else {
            quiet_polls += 1;
        }
        assert!(
            start.elapsed() < Duration::from_secs(4),
            "notifications did not settle"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn parallel_roots_reuse_clean_snapshots_and_preserve_totals() {
    let d = tempdir().unwrap();
    let roots: Vec<_> = (0..16).map(|i| d.path().join(i.to_string())).collect();
    for root in &roots {
        fs::create_dir(root).unwrap();
        fs::write(root.join("data"), [1; 1024]).unwrap();
    }
    let mut cache = Cache::tracking();
    let initial = changed(&mut cache, &roots, false);
    assert_eq!(initial["count"], 16);
    assert_eq!(initial["total"]["logical"], 16 * 1024);
    assert_idle(&mut cache, &roots, &initial);
    for root in &roots[..5] {
        fs::write(root.join("data"), [1; 2048]).unwrap();
    }
    let latest = changed(&mut cache, &roots, false);
    let forced = cache.poll(&roots, false, true).unwrap();
    assert_eq!(latest["total"], forced["total"]);
    assert_eq!(forced["total"]["logical"], 21 * 1024);
    assert_eq!(forced["growth"]["added"]["logical"], 5 * 1024);
    assert_eq!(forced["growth"]["at"], initial["growth"]["at"]);
}

#[test]
fn batched_metadata_matches_file_handles_across_multiple_buffers() {
    let d = tempdir().unwrap();
    let paths = [d.path().to_owned()];
    for n in 0..1100 {
        fs::write(d.path().join(format!("资料-{n:04}.txt")), vec![1; n % 17]).unwrap();
    }
    fs::write(d.path().join("large.bin"), vec![1; 131073]).unwrap();
    let mut cache = Cache::default();
    let batch = changed(&mut cache, &paths, false);
    let direct = changed(&mut cache, &paths, true);
    assert_eq!(batch["count"], 1101);
    assert_eq!(batch["total"], direct["total"]);
    assert_eq!(batch["skipped"], 0);
}

#[test]
fn overlapping_roots_and_hardlinks() {
    let d = tempdir().unwrap();
    let root = d.path();
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("a"), vec![3; 8192]).unwrap();
    fs::hard_link(sub.join("a"), root.join("copy")).unwrap();
    fs::write(root.join("b"), vec![1; 4096]).unwrap();
    let mut c = Cache::default();
    let paths = [root.to_owned(), root.to_owned(), sub];
    let s = changed(&mut c, &paths, false);
    assert_eq!(s["count"], 2);
    assert_eq!(s["total"]["logical"], 12288);
    assert_eq!(s["shared"]["logical"], 8192);
    assert_eq!(s["items"].as_array().unwrap().len(), 2);
    assert!(s["total"]["disk"].as_u64().unwrap() > 0);
    assert_eq!(s["skipped"], 0);
    assert_eq!(s["unwatched"], 0);
    assert_idle(&mut c, &paths, &s);
}

#[test]
fn real_changes_and_bulk_reconciliation() {
    let d = tempdir().unwrap();
    let paths = [d.path().to_owned()];
    let mut c = Cache::default();
    let file = d.path().join("one");
    assert_eq!(changed(&mut c, &paths, true)["count"], 0);
    fs::write(&file, [1; 1024]).unwrap();
    assert_eq!(changed(&mut c, &paths, true)["total"]["logical"], 1024);
    fs::write(&file, [2; 2048]).unwrap();
    assert_eq!(changed(&mut c, &paths, true)["total"]["logical"], 2048);
    let renamed = d.path().join("two");
    fs::rename(file, &renamed).unwrap();
    assert_eq!(
        changed(&mut c, &paths, true)["items"][0]["path"],
        renamed.to_str().unwrap()
    );
    fs::remove_file(renamed).unwrap();
    assert_eq!(changed(&mut c, &paths, true)["count"], 0);
    for i in 0..100 {
        fs::write(d.path().join(i.to_string()), [1; 2048]).unwrap()
    }
    let batch = changed(&mut c, &paths, true);
    assert_eq!(batch["count"], 100);
    assert_eq!(
        batch["total"],
        changed(&mut Cache::default(), &paths, true)["total"]
    );
}

#[test]
fn missing_path_is_incomplete_and_recovers() {
    let d = tempdir().unwrap();
    let paths = [d.path().join("absent")];
    let mut cache = Cache::default();
    let first = changed(&mut cache, &paths, false);
    assert_eq!(first["skipped"], 1);
    fs::create_dir(&paths[0]).unwrap();
    assert_eq!(changed(&mut cache, &paths, false)["skipped"], 0);
}

#[test]
fn write_through_another_hardlink_updates_every_owner() {
    let d = tempdir().unwrap();
    let roots = [d.path().join("a"), d.path().join("b")];
    for root in &roots {
        fs::create_dir(root).unwrap();
    }
    let a = roots[0].join("first");
    let b = roots[1].join("second");
    fs::write(&a, [1; 4096]).unwrap();
    fs::hard_link(&a, &b).unwrap();
    let mut cache = Cache::default();
    assert_eq!(changed(&mut cache, &roots, false)["count"], 1);
    fs::write(b, [0; 16384]).unwrap();
    let report = changed(&mut cache, &roots, false);
    for item in report["items"].as_array().unwrap() {
        assert_eq!(item["size"]["logical"], 16384);
    }
    assert_eq!(report["total"]["logical"], 16384);
    assert_eq!(report["shared"]["logical"], 16384);
}
