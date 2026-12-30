#![cfg(windows)]
use agenttree::usage::Cache;
use std::fs;
use tempfile::tempdir;

#[test]
fn session_deltas_count_each_identity_once_and_keep_the_original_baseline() {
    let d = tempdir().unwrap();
    let child = d.path().join("child");
    fs::create_dir(&child).unwrap();
    let paths = [d.path().to_owned(), child.clone()];
    let a = child.join("render.bin");
    let b = d.path().join("alias");
    let gone = child.join("gone");
    fs::write(&a, vec![7; 8192]).unwrap();
    fs::hard_link(&a, &b).unwrap();
    fs::write(&gone, vec![3; 4096]).unwrap();
    let mut c = Cache::tracking();
    let first = c.poll(&paths, false, true).unwrap();
    let letter = paths[0].to_string_lossy()[..2].to_ascii_uppercase();
    assert_eq!(first["byDrive"][letter], first["total"]["disk"]);
    assert_eq!(first["growth"]["added"]["logical"], 0);
    fs::write(&a, vec![3; 32768]).unwrap();
    fs::remove_file(&gone).unwrap();
    let r = c.poll(&paths, false, true).unwrap();
    let g = &r["growth"];
    assert_eq!(g["added"]["logical"], 24576);
    assert_eq!(g["removed"]["logical"], 4096);
    assert_eq!(g["top"]["logical"].as_array().unwrap().len(), 1);
    assert_eq!(g["top"]["logical"][0]["before"], 8192);
    for k in ["logical", "disk"] {
        assert_eq!(
            g["added"][k].as_i64().unwrap() - g["removed"][k].as_i64().unwrap(),
            r["total"][k].as_i64().unwrap() - first["total"][k].as_i64().unwrap()
        );
    }
    fs::rename(&a, child.join("renamed")).unwrap();
    fs::write(&b, vec![1; 8192]).unwrap();
    let r = c.poll(&paths, false, true).unwrap();
    assert_eq!(r["growth"]["added"]["logical"], 0);
    assert_eq!(r["growth"]["removed"]["logical"], 4096);
    assert_eq!(r["growth"]["at"], first["growth"]["at"]);
}

#[test]
fn ranks_by_delta_not_size_and_resets_on_scope_changes() {
    let d = tempdir().unwrap();
    let second = tempdir().unwrap();
    let roots = [d.path().to_owned(), second.path().to_owned()];
    fs::write(d.path().join("unchanged"), vec![1; 50000]).unwrap();
    let mut c = Cache::tracking();
    c.poll(&roots, false, true).unwrap();
    for n in 1..=15 {
        fs::write(d.path().join(n.to_string()), vec![1; n]).unwrap();
    }
    fs::write(second.path().join("new"), [2]).unwrap();
    let r = c.poll(&roots, false, true).unwrap();
    let g = &r["growth"];
    assert_eq!(g["top"]["logical"].as_array().unwrap().len(), 10);
    assert_eq!(g["top"]["logical"][0]["bytes"], 15);
    assert!(g["top"]["logical"][0]["before"].is_null());
    assert_eq!(g["added"]["logical"], 121);
    assert_eq!(
        g["roots"][roots[1].to_str().unwrap()]["logical"][0]["bytes"],
        1
    );
    let r = c.poll(&roots[..1], false, false).unwrap();
    assert_eq!(r["growth"]["added"]["logical"], 0);
    assert!(r["growth"]["top"]["logical"].as_array().unwrap().is_empty());
}

#[test]
fn missing_directory_never_becomes_a_false_drop() {
    let d = tempdir().unwrap();
    let p = d.path().join("data");
    let moved = d.path().join("other");
    fs::create_dir(&p).unwrap();
    let paths = [p.clone()];
    let mut c = Cache::tracking();
    c.poll(&paths, false, true).unwrap();
    fs::rename(&p, &moved).unwrap();
    assert!(c.poll(&paths, false, true).unwrap()["growth"].is_null());
    fs::rename(&moved, &p).unwrap();
    fs::write(p.join("new"), [1, 2]).unwrap();
    assert_eq!(
        c.poll(&paths, false, true).unwrap()["growth"]["added"]["logical"],
        2
    );
}

#[test]
fn optional_baseline_survives_restart_and_resets_on_scope_change() {
    use agenttree::usage::{keep_growth, set_keep_growth};
    let root = tempdir().unwrap();
    let other = tempdir().unwrap();
    let db_path = other.path().join("index.sqlite");
    let roots = [root.path().to_owned()];
    let f = root.path().join("example");
    fs::write(&f, [1; 32]).unwrap();
    let first = {
        let db = rusqlite::Connection::open(&db_path).unwrap();
        assert!(!keep_growth(&db).unwrap());
        set_keep_growth(&db, true).unwrap();
        Cache::tracking().scan_registered(&db, &roots).unwrap()
    };
    fs::write(&f, [1; 96]).unwrap();
    let db = rusqlite::Connection::open(db_path).unwrap();
    let next = Cache::tracking().scan_registered(&db, &roots).unwrap();
    assert_eq!(first["growth"]["at"], next["growth"]["at"]);
    assert_eq!(next["growth"]["added"]["logical"], 64);
    let drive = roots[0].to_string_lossy()[..2].to_ascii_uppercase();
    assert_eq!(next["growth"]["drives"][drive]["logical"][0]["bytes"], 64);
    let child = root.path().join("nested");
    fs::create_dir(&child).unwrap();
    fs::write(child.join("item"), [1; 5]).unwrap();
    let changed = Cache::tracking()
        .scan_registered(&db, &[roots[0].clone(), child])
        .unwrap();
    assert_eq!(changed["growth"]["added"]["logical"], 0);
    assert_eq!(changed["overlaps"][0]["count"], 1);
    assert_eq!(changed["overlaps"][0]["size"]["logical"], 5);
    set_keep_growth(&db, false).unwrap();
    assert!(!keep_growth(&db).unwrap());
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM growth_base_v1", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        0
    );
}

#[test]
fn partial_growth_survives_restart_and_recovery_is_not_an_addition() {
    let d = tempdir().unwrap();
    let paths = [d.path().join("good"), d.path().join("offline")];
    fs::create_dir(&paths[0]).unwrap();
    let db = rusqlite::Connection::open_in_memory().unwrap();
    agenttree::usage::set_keep_growth(&db, true).unwrap();
    let scan = || Cache::tracking().scan_registered(&db, &paths).unwrap()["growth"].clone();
    let first = scan();
    assert_eq!(first["roots"].as_object().unwrap().len(), 1);
    fs::write(paths[0].join("output"), [1; 17]).unwrap();
    let next = scan();
    assert_eq!(next["at"], first["at"]);
    assert_eq!(next["added"]["logical"], 17);
    assert_eq!(next["top"]["logical"][0]["bytes"], 17);
    fs::create_dir(&paths[1]).unwrap();
    fs::write(paths[1].join("old"), [2; 100]).unwrap();
    assert_eq!(scan()["added"]["logical"], 0);
    fs::rename(&paths[1], d.path().join("away")).unwrap();
    fs::write(paths[0].join("output"), [3; 21]).unwrap();
    let partial = scan();
    assert_eq!(partial["added"]["logical"], 4);
    assert!(partial["removed"].is_null());
    fs::rename(d.path().join("away"), &paths[1]).unwrap();
    assert_eq!(scan()["removed"]["logical"], 0);
}

#[test]
fn drive_categories_rank_beyond_the_global_top_ten() {
    let d = tempdir().unwrap();
    let build = d.path().join("TARGET");
    let cache = build.join(".cache");
    let deps = cache.join("node_modules");
    fs::create_dir_all(&deps).unwrap();
    let paths = [d.path().to_owned(), build.clone()];
    let mut c = Cache::tracking();
    c.poll(&paths, false, true).unwrap();
    for i in 0..12 {
        fs::write(build.join(i.to_string()), vec![5; 32768 + i]).unwrap();
    }
    fs::write(cache.join("item"), [1; 8192]).unwrap();
    fs::hard_link(cache.join("item"), cache.join("alias")).unwrap();
    fs::write(deps.join("item"), [2; 4096]).unwrap();
    let r = c.poll(&paths, false, true).unwrap();
    let letter = d.path().to_string_lossy()[..2].to_ascii_uppercase();
    let drive = &r["growth"]["drives"][letter];
    let categories = &drive["categories"];
    assert_eq!(drive["logical"].as_array().unwrap().len(), 10);
    assert_eq!(categories["build"]["logical"].as_array().unwrap().len(), 10);
    assert_eq!(categories["build"]["logical"][0]["bytes"], 32779);
    assert_eq!(categories["cache"]["logical"].as_array().unwrap().len(), 1);
    assert_eq!(categories["cache"]["disk"].as_array().unwrap().len(), 1);
    assert_eq!(categories["dependencies"]["logical"][0]["bytes"], 4096);
}

#[test]
fn profile_counts_files_once_relative_to_each_project_on_first_scan() {
    let d = tempdir().unwrap();
    let root = d.path().join("target").join("demo");
    for name in ["src", "node_modules", "build/.cache", "build/out"] {
        fs::create_dir_all(root.join(name)).unwrap();
    }
    for name in [
        "src/entry.RS",
        "node_modules/lib.js",
        "build/.cache/data",
        "build/out/app.js",
        "notes.txt",
    ] {
        fs::write(root.join(name), [1; 8192]).unwrap();
    }
    fs::hard_link(root.join("src/entry.RS"), root.join("src/alias.rs")).unwrap();
    let r = Cache::tracking()
        .poll(&[root.clone(), root.join("src")], false, true)
        .unwrap();
    let items = r["items"].as_array().unwrap();
    let row = items.iter().find(|item| item["count"] == 5).unwrap();
    let profile = &row["profile"];
    let mut sum = 0;
    for kind in ["source", "cache", "build", "dependencies", "other"] {
        assert_eq!(profile[kind]["count"], 1);
        sum += profile[kind]["disk"].as_u64().unwrap();
        assert_eq!(profile[kind]["largest"], profile[kind]["disk"]);
    }
    assert_eq!(row["size"]["disk"], sum);
    assert_eq!(r["total"]["disk"], sum);
    assert_eq!(r["growth"]["added"]["disk"], 0);
}

#[test]
fn category_details_are_bounded_sorted_and_use_the_existing_snapshot() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let build = root.join("build");
    fs::create_dir(&build).unwrap();
    for i in 1..=12 {
        fs::write(build.join(format!("file{i}")), vec![1; 8192 * i]).unwrap();
    }
    fs::hard_link(build.join("file12"), build.join("alias")).unwrap();
    let mut cache = Cache::tracking();
    assert!(cache.profile_files(root, "build").is_none());
    let paths = [root.to_owned()];
    let report = cache.poll(&paths, false, true).unwrap();
    let summary = &report["items"][0]["profile"]["build"];
    assert!(summary.get("files").is_none());
    assert!(cache.profile_files(&build, "build").is_none());
    assert!(cache.profile_files(root, "unknown").is_none());
    let data = cache.profile_files(root, "build").unwrap();
    let files = data["files"].as_array().unwrap();
    assert_eq!(files.len(), 10);
    assert_eq!(data["count"], 12);
    assert_eq!(data["disk"], summary["disk"]);
    assert_eq!(files[0]["path"], summary["path"]);
    assert_eq!(files[0]["logical"], 12 * 8192);
    assert!(
        files
            .windows(2)
            .all(|w| w[0]["disk"].as_u64() >= w[1]["disk"].as_u64())
    );
    fs::rename(&build, root.join("moved")).unwrap();
    assert_eq!(cache.profile_files(root, "build").unwrap(), data);
    cache.poll(&paths, false, true).unwrap();
    assert!(cache.profile_files(root, "build").is_none());
}
