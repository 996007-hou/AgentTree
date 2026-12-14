use agenttree::*;
use rusqlite::Connection;
use std::{fs, process::Command};
use tempfile::tempdir;
use url::Url;

#[test]
fn sidebar_projects_exclude_history_and_merge_shared_roots() -> Result<()> {
    let home = tempdir()?;
    let custom = home.path().join("custom");
    fs::create_dir(&custom)?;
    let c = Connection::open(custom.join("state_5.sqlite"))?;
    c.execute_batch(
        "CREATE TABLE projects(id TEXT,position INTEGER);
        CREATE TABLE project_roots(project_id TEXT,position INTEGER,path TEXT);
        CREATE TABLE threads(cwd TEXT,updated_at INTEGER);
        INSERT INTO projects VALUES('a',0),('b',1);",
    )?;
    let first = home.path().join("visible");
    let missing = home.path().join("unavailable");
    fs::create_dir(&first)?;
    let p = first.to_str().unwrap();
    c.execute(
        "INSERT INTO project_roots VALUES('a',0,?1),('a',1,?2),('b',0,?1)",
        [p, missing.to_str().unwrap()],
    )?;
    c.execute(
        "INSERT INTO threads VALUES(?1,1),(?1,7),(?2,8)",
        [p, home.path().to_str().unwrap()],
    )?;
    let entries = codex_projects(home.path(), Some(custom))?;
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].path, p);
    assert_eq!(entries[0].time, Some(7000));
    assert_eq!(entries[1].path, missing.to_str().unwrap());
    assert_eq!(entries[1].time, None);
    let mut db = Connection::open_in_memory()?;
    init(&db)?;
    import(&mut db, &entries)?;
    edit(&db, "Codex", p, false)?;
    import(&mut db, &entries)?;
    assert_eq!(list(&db)?, vec![entries[1].clone()]);
    Ok(())
}

#[test]
fn diagnostics_isolate_bad_databases_and_missing_timestamps() -> Result<()> {
    let home = tempdir()?;
    let invalid = home.path().join("wrong.db");
    fs::write(&invalid, "corrupt")?;
    let valid = home.path().join("data.db");
    let c = Connection::open(&valid)?;
    c.execute_batch("CREATE TABLE threads(cwd,updated_at)")?;
    c.execute(
        "INSERT INTO threads VALUES(?,NULL)",
        [home.path().to_str().unwrap()],
    )?;
    let report = diagnose(&[("Codex", invalid), ("Codex", valid)]);
    assert_eq!(report[0]["sources"], 2);
    assert_eq!(report[0]["failed"], 1);
    assert_eq!(report[0]["dirs"], 1);
    assert_eq!(report[0]["timed"], 0);
    assert!(
        !report
            .to_string()
            .contains(home.path().file_name().unwrap().to_str().unwrap())
    );
    Ok(())
}

#[test]
fn codex_discovers_both_roots_and_latest_session() -> Result<()> {
    let home = tempdir()?;
    let custom = home.path().join("custom");
    for root in [custom.clone(), home.path().join(".codex")] {
        fs::create_dir(&root)?;
        let db = Connection::open(root.join("state_5.sqlite"))?;
        db.execute_batch("CREATE TABLE threads(cwd TEXT,updated_at INTEGER, archived INTEGER);")?;
        db.execute(
            "INSERT INTO threads VALUES (?,100,1),(?,200,0)",
            [home.path().to_str().unwrap(); 2],
        )?;
        fs::write(root.join("state_backup.sqlite"), "invalid")?;
    }
    let files = sources(home.path(), Some(custom));
    assert_eq!(files.len(), 2);
    let status = diagnose(&files);
    assert_eq!(status[0]["sources"], 2);
    assert_eq!(status[0]["dirs"], 1);
    assert_eq!(status[0]["timed"], 1);
    assert_eq!(status[1]["sources"], 0);
    assert!(!status.to_string().contains("custom"));
    let mut index = Connection::open_in_memory()?;
    init(&index)?;
    for (tool, path) in files {
        let before = fs::read(&path)?;
        import(&mut index, &read(tool, &path)?)?;
        assert_eq!(before, fs::read(path)?);
    }
    let entries = list(&index)?;
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].time, Some(200000));
    Ok(())
}

#[test]
fn antigravity_multiroot_and_invalid_rows() -> Result<()> {
    let dir = tempdir()?;
    let file = dir.path().join("db");
    let db = Connection::open(&file)?;
    db.execute_batch(
        "CREATE TABLE conversation_summaries(workspace_uris TEXT,last_modified_time TEXT);
 INSERT INTO conversation_summaries VALUES ('bad',NULL),('[]',NULL);",
    )?;
    let paths = [dir.path().join("测试 项目"), dir.path().join("web")];
    let uri = |p: &std::path::Path| Url::from_file_path(p).unwrap().to_string();
    let data = serde_json::json!([
        uri(&paths[0]),
        uri(&paths[1]),
        "file://host/share",
        "https://example.org",
        "ssh://example.org"
    ]);
    db.execute(
        "INSERT INTO conversation_summaries VALUES (?,'1970-01-01 00:00:01.1234567+00:00')",
        [data.to_string()],
    )?;
    let rows = read("Antigravity", &file)?;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].time, Some(1123));
    assert_eq!(rows[0].path, paths[0].to_str().unwrap());
    Ok(())
}

#[test]
fn workbuddy_excludes_deleted_and_empty() -> Result<()> {
    let dir = tempdir()?;
    let file = dir.path().join("db");
    let db = Connection::open(&file)?;
    db.execute_batch("CREATE TABLE sessions(cwd TEXT,updated_at INTEGER,is_playground INTEGER,deleted_at INTEGER);")?;
    db.execute(
        "INSERT INTO sessions VALUES (?1,345,1,NULL),(?1,456,0,1),('',777,0,NULL)",
        [dir.path().to_str().unwrap()],
    )?;
    let rows = read("WorkBuddy", &file)?;
    assert_eq!(rows.len(), 1);
    assert!(rows[0].playground);
    assert_eq!(rows[0].time, Some(345));
    Ok(())
}

#[test]
fn hidden_link_survives_restart_and_preserves_files() -> Result<()> {
    let root = tempdir()?;
    let path = root.path().to_str().unwrap();
    let file = root.path().join("keep.txt");
    fs::write(&file, "keep")?;
    let index = root.path().join("index");
    let c = Connection::open(&index)?;
    init(&c)?;
    for tool in ["Codex", "WorkBuddy"] {
        edit(&c, tool, path, true)?;
    }
    edit(&c, "Codex", path, false)?;
    drop(c);
    let mut c = Connection::open(&index)?;
    let data = [Entry {
        tool: "Codex".into(),
        path: path.into(),
        time: Some(999),
        playground: false,
    }];
    import(&mut c, &data)?;
    import(&mut c, &data)?;
    assert_eq!(list(&c)?.len(), 1);
    assert_eq!(list(&c)?[0].tool, "WorkBuddy");
    edit(&c, "codex", path, true)?;
    assert_eq!(list(&c)?.len(), 2);
    assert_eq!(fs::read_to_string(file)?, "keep");
    Ok(())
}

#[test]
fn cli_previews_without_saving_and_recovers_after_schema_error() -> Result<()> {
    let home = tempdir()?;
    let root = home.path().join(".codex");
    let index = home.path().join("local");
    fs::create_dir(&root)?;
    fs::write(root.join("state_1.sqlite"), "bad")?;
    let db = Connection::open(root.join("state_2.sqlite"))?;
    db.execute_batch("CREATE TABLE threads(cwd TEXT,updated_at INTEGER);")?;
    db.execute(
        "INSERT INTO threads VALUES (?,42)",
        [home.path().to_str().unwrap()],
    )?;
    let run = |cmd: &str| {
        Command::new(env!("CARGO_BIN_EXE_agenttree"))
            .env("USERPROFILE", home.path())
            .env("CODEX_HOME", &root)
            .env("AGENTTREE_HOME", &index)
            .arg(cmd)
            .output()
            .unwrap()
    };
    let p = run("preview");
    assert!(p.status.success());
    assert!(!p.stderr.is_empty());
    assert!(!index.exists());
    assert_eq!(p.stdout, run("import").stdout);
    db.execute_batch("DROP TABLE threads;")?;
    assert_eq!(p.stdout, run("import").stdout);
    assert_eq!(p.stdout, run("list").stdout);
    Ok(())
}

#[test]
#[cfg(windows)]
fn windows_paths() {
    assert_eq!(
        key(&local_path(r"\\?\D:\Folder\..\Test\").unwrap()),
        r"d:\test"
    );
    for p in [
        r"\\server\share",
        r"\\?\UNC\server\share",
        "relative",
        "C:folder",
        "",
    ] {
        assert!(local_path(p).is_none());
    }
}
