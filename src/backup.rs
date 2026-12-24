//! Local index backups, including SQLite WAL contents. No workspace files are copied.
use crate::{Result, data_root};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

fn directory(root: &Path) -> PathBuf {
    root.join("backups")
}

// Retain three copies per automatic category after a new backup is verified.
// Manual backups and a queued restore source are exempt.
fn prune_automatic(root: &Path, kind: &str) {
    if !matches!(kind, "upgrade" | "before-restore") {
        return;
    }
    let dir = directory(root);
    let protected = fs::read_to_string(root.join("restore.pending")).ok();
    let suffix = format!("-{kind}.sqlite");
    let mut backups: Vec<_> = fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let stamp = name.strip_prefix("AgentTree-")?.strip_suffix(&suffix)?;
            if !entry.file_type().ok()?.is_file()
                || chrono::NaiveDateTime::parse_from_str(stamp, "%Y%m%dT%H%M%S%9f").is_err()
            {
                return None;
            }
            Some(name)
        })
        .collect();
    backups.sort_unstable_by(|a, b| b.cmp(a));
    for name in backups.into_iter().skip(3) {
        if protected.as_deref() != Some(&name) {
            let _ = fs::remove_file(dir.join(name));
        }
    }
}
fn valid_name(name: &str) -> bool {
    name.starts_with("AgentTree-")
        && name.ends_with(".sqlite")
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
}
fn open_read(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;
    Ok(db)
}
fn validate(db: &Connection) -> Result<()> {
    let check: String = db.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if check != "ok" {
        return Err("备份数据库损坏".into());
    }
    db.prepare("SELECT tool,k,path,ms,playground,hidden FROM links LIMIT 0")?;
    Ok(())
}
fn create(root: &Path, kind: &str) -> Result<Option<String>> {
    let source = root.join("index.sqlite");
    if !source.try_exists()? {
        return Ok(None);
    }
    let db = open_read(&source)?;
    validate(&db)?;
    let dir = directory(root);
    fs::create_dir_all(&dir)?;
    let name = format!(
        "AgentTree-{}-{}.sqlite",
        chrono::Utc::now().format("%Y%m%dT%H%M%S%9f"),
        kind
    );
    let target = dir.join(&name);
    let temp = dir.join(format!("{name}.partial"));
    let result = (|| -> Result<()> {
        db.execute("VACUUM INTO ?1", [temp.to_string_lossy().as_ref()])?;
        validate(&open_read(&temp)?)?;
        fs::rename(&temp, &target)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result?;
    prune_automatic(root, kind);
    Ok(Some(name))
}
pub fn before_upgrade(version: &str) -> Result<()> {
    let root = data_root()?;
    let marker = root.join("backup-version.txt");
    if fs::read_to_string(&marker).ok().as_deref() == Some(version) {
        return Ok(());
    }
    create(&root, "upgrade")?;
    fs::create_dir_all(&root)?;
    fs::write(marker, version)?;
    Ok(())
}
pub fn make(db: &Connection, state: &str) -> Result<Value> {
    save_ui(db, state)?;
    Ok(json!({"name":create(&data_root()?, "manual")?}))
}
pub fn list() -> Result<Value> {
    let mut rows = vec![];
    let dir = directory(&data_root()?);
    if dir.exists() {
        for item in fs::read_dir(dir)? {
            let item = item?;
            let name = item.file_name().to_string_lossy().into_owned();
            if valid_name(&name) && item.file_type()?.is_file() {
                let meta = item.metadata()?;
                let time = meta
                    .modified()
                    .ok()
                    .map(|t| chrono::DateTime::<chrono::Utc>::from(t).timestamp_millis());
                rows.push(json!({"name":name,"bytes":meta.len(),"time":time}));
            }
        }
    }
    rows.sort_by(|a, b| b["name"].as_str().cmp(&a["name"].as_str()));
    Ok(json!(rows))
}
fn checked(root: &Path, name: &str) -> Result<PathBuf> {
    if !valid_name(name) {
        return Err("无效的备份名称".into());
    }
    let path = directory(root).join(name);
    if !fs::symlink_metadata(&path)?.file_type().is_file() {
        return Err("备份不可用".into());
    }
    validate(&open_read(&path)?)?;
    Ok(path)
}
pub fn queue(name: &str) -> Result<()> {
    let root = data_root()?;
    checked(&root, name)?;
    fs::write(root.join("restore.pending"), name)?;
    Ok(())
}
pub fn startup() -> Result<()> {
    let root = data_root()?;
    restore_at(&root)
}

fn restore_at(root: &Path) -> Result<()> {
    let marker = root.join("restore.pending");
    if !marker.try_exists()? {
        return Ok(());
    }
    let name = fs::read_to_string(&marker)?;
    let source = open_read(&checked(root, &name)?)?;
    create(root, "before-restore")?;
    let mut dest = Connection::open(root.join("index.sqlite"))?;
    dest.busy_timeout(Duration::from_secs(5))?;
    rusqlite::backup::Backup::new(&source, &mut dest)?.run_to_completion(
        64,
        Duration::from_millis(10),
        None,
    )?;
    validate(&dest)?;
    dest.execute_batch("CREATE TABLE IF NOT EXISTS backup_ui(id INTEGER PRIMARY KEY, data TEXT NOT NULL, restore INTEGER NOT NULL DEFAULT 0); UPDATE backup_ui SET restore=1 WHERE id=1;")?;
    fs::remove_file(marker)?;
    Ok(())
}
pub fn save_ui(db: &Connection, raw: &str) -> Result<()> {
    if raw.len() > 1024 * 1024 {
        return Err("界面设置过大".into());
    }
    let state: Value = serde_json::from_str(raw)?;
    if !state.is_object() || !state.as_object().unwrap().values().all(Value::is_string) {
        return Err("界面设置无效".into());
    }
    db.execute_batch("CREATE TABLE IF NOT EXISTS backup_ui(id INTEGER PRIMARY KEY, data TEXT NOT NULL, restore INTEGER NOT NULL DEFAULT 0);")?;
    db.execute("INSERT INTO backup_ui VALUES(1,?1,0) ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE backup_ui.restore=0", [raw])?;
    Ok(())
}
pub fn restored_ui(db: &Connection) -> Result<Value> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS backup_ui(id INTEGER PRIMARY KEY, data TEXT NOT NULL, restore INTEGER NOT NULL DEFAULT 0);")?;
    let raw: Option<String> = db
        .query_row(
            "SELECT data FROM backup_ui WHERE id=1 AND restore=1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or(Value::Null))
}
pub fn acknowledge(db: &Connection) -> Result<()> {
    db.execute("UPDATE backup_ui SET restore=0 WHERE id=1", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retention_preserves_manual_and_pending_backups() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dir = directory(root.path());
        fs::create_dir(&dir)?;
        let path = |day, kind| format!("AgentTree-202601{day:02}T010000123456789-{kind}.sqlite");
        for day in 1..=5 {
            fs::write(dir.join(path(day, "upgrade")), [])?;
        }
        fs::write(dir.join(path(1, "manual")), [])?;
        fs::write(root.path().join("restore.pending"), path(1, "upgrade"))?;
        prune_automatic(root.path(), "upgrade");
        assert!(dir.join(path(1, "upgrade")).exists());
        assert!(!dir.join(path(2, "upgrade")).exists());
        for day in 3..=5 {
            assert!(dir.join(path(day, "upgrade")).exists());
        }
        assert!(dir.join(path(1, "manual")).exists());
        Ok(())
    }
    #[test]
    fn snapshot_preserves_committed_wal_and_ui() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = Connection::open(temp.path().join("index.sqlite"))?;
        crate::init(&db)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL; INSERT INTO links VALUES('Codex','demo','X:\\Demo',1,0,1);",
        )?;
        save_ui(&db, r#"{"favorites":"[]"}"#)?;
        let name = create(temp.path(), "manual")?.unwrap();
        let copy = open_read(&checked(temp.path(), &name)?)?;
        assert_eq!(
            copy.query_row("SELECT hidden FROM links", [], |r| r.get::<_, i64>(0))?,
            1
        );
        assert_eq!(
            copy.query_row("SELECT data FROM backup_ui", [], |r| r.get::<_, String>(0))?,
            r#"{"favorites":"[]"}"#
        );
        assert!(checked(temp.path(), "../index.sqlite").is_err());
        drop(copy);
        db.execute("UPDATE links SET hidden=0", [])?;
        save_ui(&db, r#"{"favorites":"[1]"}"#)?;
        drop(db);
        fs::write(temp.path().join("restore.pending"), &name)?;
        restore_at(temp.path())?;
        let restored = Connection::open(temp.path().join("index.sqlite"))?;
        assert_eq!(
            restored.query_row("SELECT hidden FROM links", [], |r| r.get::<_, i64>(0))?,
            1
        );
        assert_eq!(restored_ui(&restored)?["favorites"], "[]");
        acknowledge(&restored)?;
        assert!(restored_ui(&restored)?.is_null());
        assert!(!temp.path().join("restore.pending").exists());
        assert!(
            fs::read_dir(directory(temp.path()))?
                .flatten()
                .any(|e| e.file_name().to_string_lossy().contains("before-restore"))
        );
        Ok(())
    }
}
