use agenttree::{monitor::Monitor, *};
use rusqlite::Connection;
use tempfile::tempdir;

#[test]
fn automatic_discovery_skips_old_unknown_and_removed_links() -> Result<()> {
    let dir = tempdir()?;
    let path = dir.path().to_str().unwrap();
    let files = [("Codex", dir.path().join("state_5.sqlite"))];
    let db = Connection::open(&files[0].1)?;
    db.execute_batch("CREATE TABLE threads(cwd,updated_at)")?;
    db.execute("INSERT INTO threads VALUES (?1,1),(?1,NULL)", [path])?;
    let mut index = Connection::open_in_memory()?;
    init(&index)?;
    let mut m = Monitor::default();
    m.poll_since(&mut index, &files, Some(1500))?;
    assert!(list(&index)?.is_empty());
    db.execute_batch("UPDATE threads SET updated_at=2")?;
    m.poll_since(&mut index, &files, Some(1500))?;
    assert_eq!(list(&index)?[0].time, Some(2000));
    edit(&index, "Codex", path, false)?;
    db.execute_batch("UPDATE threads SET updated_at=3")?;
    m.poll_since(&mut index, &files, Some(1500))?;
    assert!(list(&index)?.is_empty());
    assert!(files[0].1.is_file());
    Ok(())
}

#[test]
fn wal_changes_idle_and_external_edits() -> Result<()> {
    let dir = tempdir()?;
    let path = dir.path().to_str().unwrap();
    let files = [("Codex", dir.path().join("state_5.sqlite"))];
    let db = Connection::open(&files[0].1)?;
    db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE threads(cwd,updated_at)")?;
    db.execute("INSERT INTO threads VALUES (?,1)", [path])?;
    let file = dir.path().join("index");
    let mut index = Connection::open(&file)?;
    init(&index)?;
    let mut m = Monitor::default();
    assert_eq!(m.poll(&mut index, &files)?.scanned, 1);
    for _ in 0..12 {
        let idle = m.poll(&mut index, &files)?;
        assert_eq!(idle.scanned, 0);
        assert!(!idle.changed);
    }
    db.execute_batch("UPDATE threads SET updated_at=42")?;
    assert!(m.poll(&mut index, &files)?.changed);
    assert_eq!(list(&index)?[0].time, Some(42000));
    let other = Connection::open(&file)?;
    edit(&other, "Codex", path, false)?;
    let r = m.poll(&mut index, &files)?;
    assert!(r.changed);
    assert_eq!(r.scanned, 0);
    assert!(list(&index)?.is_empty());
    Ok(())
}

#[test]
fn failures_are_isolated_and_retried() -> Result<()> {
    let dir = tempdir()?;
    let files = [
        ("Codex", dir.path().join("a")),
        ("Codex", dir.path().join("b")),
    ];
    let mut index = Connection::open_in_memory()?;
    init(&index)?;
    let mut m = Monitor::default();
    let a = Connection::open(&files[0].1)?;
    let b = Connection::open(&files[1].1)?;
    b.execute_batch("CREATE TABLE threads(cwd,updated_at)")?;
    b.execute(
        "INSERT INTO threads VALUES (?, 'bad time')",
        [dir.path().to_str().unwrap()],
    )?;
    assert_eq!(m.poll(&mut index, &files)?.notices.len(), 1);
    assert!(m.failure().is_some());
    assert_eq!(list(&index)?[0].time, None);
    assert!(m.poll(&mut index, &files)?.notices.is_empty());
    a.execute_batch("CREATE TABLE threads(cwd,updated_at)")?;
    assert_eq!(m.poll(&mut index, &files)?.notices.len(), 1);
    assert!(m.failure().is_none());
    a.execute_batch("BEGIN EXCLUSIVE")?;
    assert_eq!(m.poll(&mut index, &files)?.notices.len(), 1);
    a.execute_batch("ROLLBACK")?;
    assert_eq!(m.poll(&mut index, &files)?.scanned, 1);
    m.poll(&mut index, &files[1..])?;
    drop(a);
    std::fs::remove_file(&files[0].1)?;
    let replacement = Connection::open(&files[0].1)?;
    replacement.execute_batch("CREATE TABLE threads(cwd,updated_at)")?;
    replacement.execute(
        "INSERT INTO threads VALUES (?,99)",
        [dir.path().to_str().unwrap()],
    )?;
    assert!(m.poll(&mut index, &files)?.changed);
    assert_eq!(list(&index)?[0].time, Some(99000));
    Ok(())
}

#[test]
#[ignore = "reads real workspace metadata into memory only"]
fn local_smoke() -> Result<()> {
    let home = std::env::var_os("USERPROFILE").unwrap();
    let files = sources(
        std::path::Path::new(&home),
        std::env::var_os("CODEX_HOME").map(Into::into),
    );
    let mut index = Connection::open_in_memory()?;
    init(&index)?;
    let mut m = Monitor::default();
    for round in 0..3 {
        if round > 0 {
            std::thread::sleep(std::time::Duration::from_secs(5));
        }
        let r = m.poll(&mut index, &files)?;
        let entries = list(&index)?;
        println!(
            "round={round} sources={} scans={} links={} current={} failures={}",
            files.len(),
            r.scanned,
            entries.len(),
            entries
                .iter()
                .any(|e| key(&e.path) == key(std::env::current_dir().unwrap().to_str().unwrap())),
            r.notices.len()
        );
        assert!(r.notices.is_empty());
    }
    Ok(())
}
