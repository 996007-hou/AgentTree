//! On-demand folder-size snapshots of local fixed drives. Only metadata is read.
use crate::{Result, disks::fixed_drives, key};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const DEPTH: usize = 4;
static RUNNING: Mutex<()> = Mutex::new(());
static CANCEL: AtomicBool = AtomicBool::new(false);
static FILES: AtomicU64 = AtomicU64::new(0);
static DRIVE: Mutex<String> = Mutex::new(String::new());

#[derive(Clone, Default, Deserialize, Serialize)]
struct Folder {
    path: String,
    bytes: u64,
    unreadable: u64,
    links: u64,
    #[serde(default)]
    listed: bool,
}

#[derive(Deserialize, Serialize)]
struct Snapshot {
    at: i64,
    volume: String,
    folders: BTreeMap<String, Folder>,
}

fn walk(path: &Path, depth: usize, folders: &mut BTreeMap<String, Folder>) -> Result<Folder> {
    if CANCEL.load(Relaxed) {
        return Err("已取消全盘扫描".into());
    }
    let mut result = Folder {
        path: path.to_string_lossy().into_owned(),
        ..Default::default()
    };
    match fs::read_dir(path) {
        Ok(entries) => {
            result.listed = true;
            for entry in entries {
                if CANCEL.load(Relaxed) {
                    return Err("已取消全盘扫描".into());
                }
                let Ok(entry) = entry else {
                    result.unreadable += 1;
                    result.listed = false;
                    continue;
                };
                let Ok(meta) = entry.metadata() else {
                    result.unreadable += 1;
                    result.listed = false;
                    continue;
                };
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    result.links += 1;
                } else if meta.is_dir() {
                    let child = walk(&entry.path(), depth + 1, folders)?;
                    result.bytes = result.bytes.saturating_add(child.bytes);
                    result.unreadable += child.unreadable;
                    result.links += child.links;
                } else if meta.is_file() {
                    result.bytes = result.bytes.saturating_add(meta.len());
                    FILES.fetch_add(1, Relaxed);
                }
            }
        }
        Err(_) => result.unreadable += 1,
    }
    if depth <= DEPTH {
        folders.insert(key(&result.path), result.clone());
    }
    Ok(result)
}

fn comparable_before(old: &Snapshot, folder: &Folder) -> Option<u64> {
    if folder.unreadable != 0 {
        return None;
    }
    if let Some(prior) = old.folders.get(&key(&folder.path)) {
        return (prior.unreadable == 0).then_some(prior.bytes);
    }
    // A new directory is only known to be absent if its nearest tracked ancestor was readable.
    for parent in Path::new(&folder.path).ancestors().skip(1) {
        if let Some(prior) = old.folders.get(&key(&parent.to_string_lossy())) {
            return prior.listed.then_some(0);
        }
    }
    None
}

fn report(current: &Snapshot, previous: Option<&Snapshot>, letter: &str, root: &Folder) -> Value {
    let previous = previous.filter(|old| old.volume == current.volume);
    let mut rows = current.folders.values().filter(|folder| folder.path != root.path).filter_map(|folder| {
        let before = previous.and_then(|old| comparable_before(old, folder));
        let growth = before.map(|bytes| folder.bytes as i128 - bytes as i128);
        if previous.is_some() && !growth.is_some_and(|n| n > 0) { return None; }
        Some(json!({"path":folder.path,"bytes":folder.bytes,"growth":growth.map(|n| n.clamp(i64::MIN as i128, i64::MAX as i128) as i64),"unreadable":folder.unreadable}))
    }).collect::<Vec<_>>();
    rows.sort_by_key(|row| {
        std::cmp::Reverse(
            row["growth"]
                .as_u64()
                .unwrap_or_else(|| row["bytes"].as_u64().unwrap_or(0)),
        )
    });
    rows.truncate(100);
    json!({"letter":letter,"previousAt":previous.map(|old| old.at),"at":current.at,"unreadable":root.unreadable,"links":root.links,"rows":rows})
}

fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS whole_disk_snapshot(letter TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS whole_disk_report(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);")?;
    Ok(())
}

pub fn latest(db: &Connection) -> Result<Value> {
    init(db)?;
    let data: Option<String> = db
        .query_row("SELECT data FROM whole_disk_report WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(data
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or(Value::Null))
}

pub fn progress() -> Value {
    json!({"drive":*DRIVE.lock().unwrap(),"files":FILES.load(Relaxed)})
}

pub fn cancel() {
    CANCEL.store(true, Relaxed);
}

pub fn scan(db: &mut Connection) -> Result<Value> {
    let _guard = RUNNING.try_lock().map_err(|_| "全盘扫描正在运行")?;
    CANCEL.store(false, Relaxed);
    FILES.store(0, Relaxed);
    init(db)?;
    let (drives, mut failed) = fixed_drives()?;
    let mut snapshots = Vec::new();
    let mut reports = Vec::new();
    for drive in drives {
        let letter = drive.letter;
        let Some(volume) = drive.volume else {
            failed.push(letter);
            continue;
        };
        *DRIVE.lock().unwrap() = letter.clone();
        let path = PathBuf::from(format!("{}\\", letter));
        let mut folders = BTreeMap::new();
        let root = walk(&path, 0, &mut folders)?;
        let snapshot = Snapshot {
            at: chrono::Utc::now().timestamp_millis(),
            volume,
            folders,
        };
        let old: Option<String> = db
            .query_row(
                "SELECT data FROM whole_disk_snapshot WHERE letter=?",
                [&letter],
                |r| r.get(0),
            )
            .optional()?;
        let previous = old
            .as_deref()
            .and_then(|s| serde_json::from_str::<Snapshot>(s).ok());
        reports.push(report(&snapshot, previous.as_ref(), &letter, &root));
        snapshots.push((letter, snapshot));
    }
    if CANCEL.load(Relaxed) {
        return Err("已取消全盘扫描".into());
    }
    let result = json!({"drives":reports,"failed":failed,"files":FILES.load(Relaxed)});
    let tx = db.transaction()?;
    for (letter, snapshot) in snapshots {
        tx.execute(
            "INSERT OR REPLACE INTO whole_disk_snapshot VALUES(?,?)",
            params![letter, serde_json::to_string(&snapshot)?],
        )?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO whole_disk_report VALUES(1,?)",
        [serde_json::to_string(&result)?],
    )?;
    tx.commit()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(path: &str, bytes: u64, unreadable: u64) -> Folder {
        Folder {
            path: path.into(),
            bytes,
            unreadable,
            links: 0,
            listed: true,
        }
    }

    fn snapshot(volume: &str, rows: Vec<Folder>) -> Snapshot {
        Snapshot {
            at: 1,
            volume: volume.into(),
            folders: rows.into_iter().map(|row| (key(&row.path), row)).collect(),
        }
    }

    #[test]
    fn grows_only_when_both_samples_are_comparable() {
        let root = folder("C:\\", 500, 0);
        let old = snapshot(
            "v",
            vec![root.clone(), folder("C:\\A", 20, 0), folder("C:\\B", 10, 1)],
        );
        let now = snapshot(
            "v",
            vec![
                root.clone(),
                folder("C:\\A", 50, 0),
                folder("C:\\B", 40, 0),
                folder("C:\\New", 25, 0),
                folder("C:\\Partial", 90, 1),
            ],
        );
        let result = report(&now, Some(&old), "C:", &root);
        let rows = result["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["growth"], 30);
        assert_eq!(rows[1]["growth"], 25);
        assert!(
            report(&now, Some(&snapshot("other", vec![])), "C:", &root)["previousAt"].is_null()
        );
    }

    #[test]
    fn nested_sizes_are_aggregated_from_metadata() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let child = temp.path().join("Child");
        fs::create_dir(&child)?;
        fs::write(temp.path().join("a.bin"), [0; 10])?;
        fs::write(child.join("b.bin"), [0; 20])?;
        let mut rows = BTreeMap::new();
        let root = walk(temp.path(), 0, &mut rows)?;
        assert_eq!(root.bytes, 30);
        assert_eq!(rows[&key(&child.to_string_lossy())].bytes, 20);
        assert_eq!(root.unreadable, 0);
        Ok(())
    }
}
