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
