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
    report_scope(current, previous, letter, root, false)
}

fn report_scope(
    current: &Snapshot,
    previous: Option<&Snapshot>,
    letter: &str,
    root: &Folder,
    children: bool,
) -> Value {
    let previous = previous.filter(|old| old.volume == current.volume);
    let mut rows = current.folders.values().filter(|folder| folder.path != root.path && (!children || Path::new(&folder.path).parent().is_some_and(|p| key(&p.to_string_lossy()) == key(&root.path)))).filter_map(|folder| {
        let before = previous.and_then(|old| comparable_before(old, folder));
        let growth = before.map(|bytes| folder.bytes as i128 - bytes as i128);
        if !children && previous.is_some() && !growth.is_some_and(|n| n > 0) { return None; }
        Some(json!({"path":folder.path,"bytes":folder.bytes,"growth":growth.map(|n| n.clamp(i64::MIN as i128, i64::MAX as i128) as i64),"unreadable":folder.unreadable}))
    }).collect::<Vec<_>>();
    rows.sort_by_key(|row| {
        std::cmp::Reverse(
            row["growth"]
                .as_i64()
                .map(i128::from)
                .unwrap_or_else(|| i128::from(row["bytes"].as_u64().unwrap_or(0))),
        )
    });
    rows.truncate(100);
    json!({"letter":letter,"previousAt":previous.map(|old| old.at),"at":current.at,"unreadable":root.unreadable,"links":root.links,"rows":rows})
}

fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS whole_disk_snapshot(letter TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS whole_disk_report(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS whole_disk_history(letter TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(letter,at));")?;
    Ok(())
}

/// Compare only recorded snapshots. A range with no earlier sample has no growth baseline.
pub fn compare(db: &Connection, range: &str, scope: &str) -> Result<Value> {
    init(db)?;
    let days = match range {
        "last" => 0,
        "7" => 7,
        "30" => 30,
        _ => return Err("无效的统计范围".into()),
    };
    let mut q = db.prepare("SELECT letter,data FROM whole_disk_snapshot ORDER BY letter")?;
    let snapshots = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut drives = vec![];
    for (letter, raw) in snapshots {
        let current: Snapshot = serde_json::from_str(&raw)?;
        let root_path = if scope.is_empty() {
            format!("{letter}\\")
        } else {
            scope.to_owned()
        };
        let Some(root) = current.folders.get(&key(&root_path)) else {
            continue;
        };
        let sql = if days == 0 {
            "SELECT data FROM whole_disk_history WHERE letter=?1 AND at<?2 AND at>=?3 ORDER BY at DESC"
        } else {
            "SELECT data FROM whole_disk_history WHERE letter=?1 AND at<?2 AND at>=?3 ORDER BY at ASC"
        };
        let mut past = db.prepare(sql)?;
        let cutoff = if days == 0 {
            0
        } else {
            current.at - days * 86400000
        };
        let mut history = past.query(params![letter, current.at, cutoff])?;
        let mut previous = None;
        while let Some(row) = history.next()? {
            let raw: String = row.get(0)?;
            if let Ok(sample) = serde_json::from_str::<Snapshot>(&raw)
                && sample.volume == current.volume
            {
                previous = Some(sample);
                break;
            }
        }
        drives.push(report_scope(
            &current,
            previous.as_ref(),
            &letter,
            root,
            !scope.is_empty(),
        ));
    }
    let failed = latest(db)?["failed"].clone();
    Ok(json!({"drives":drives,"failed":failed.as_array().cloned().unwrap_or_default()}))
}

/// On-demand direct files from a recorded folder, without following junctions.
pub fn recorded_folder(db: &Connection, scope: &str) -> Result<PathBuf> {
    init(db)?;
    let letter = scope.get(..2).ok_or("目录无效")?.to_uppercase();
    let raw: String = db.query_row(
        "SELECT data FROM whole_disk_snapshot WHERE letter=?",
        [&letter],
        |r| r.get(0),
    )?;
    let snapshot: Snapshot = serde_json::from_str(&raw)?;
    let (drives, _) = fixed_drives()?;
    if !drives
        .iter()
        .any(|d| d.letter == letter && d.volume.as_deref() == Some(snapshot.volume.as_str()))
    {
        return Err("磁盘已变更，请重新扫描".into());
    }
    let folder = snapshot
        .folders
        .get(&key(scope))
        .ok_or("目录不在扫描记录中")?;
    let path = Path::new(&folder.path);
    for part in path.ancestors() {
        if part.as_os_str().is_empty() {
            continue;
        }
        if fs::symlink_metadata(part)?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("目录联接已跳过".into());
        }
    }
    Ok(path.to_owned())
}

pub fn files(db: &Connection, scope: &str) -> Result<Value> {
    let path = recorded_folder(db, scope)?;
    let mut rows = Vec::<Value>::new();
    for item in fs::read_dir(path)?.flatten() {
        let Ok(meta) = item.metadata() else {
            continue;
        };
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 && meta.is_file() {
            rows.push(json!({"path":item.path(),"bytes":meta.len(),"time":meta.modified().ok().map(|t|chrono::DateTime::<chrono::Utc>::from(t).timestamp_millis())}));
            rows.sort_by_key(|r| std::cmp::Reverse(r["bytes"].as_u64().unwrap_or(0)));
            rows.truncate(20);
        }
    }
    Ok(json!(rows))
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
        snapshots.push((letter, snapshot, previous));
    }
    if CANCEL.load(Relaxed) {
        return Err("已取消全盘扫描".into());
    }
    let result = json!({"drives":reports,"failed":failed,"files":FILES.load(Relaxed)});
    let tx = db.transaction()?;
    for (letter, snapshot, previous) in snapshots {
        if let Some(old) = previous {
            tx.execute(
                "INSERT OR IGNORE INTO whole_disk_history VALUES(?1,?2,?3)",
                params![letter, old.at, serde_json::to_string(&old)?],
            )?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO whole_disk_snapshot VALUES(?,?)",
            params![letter, serde_json::to_string(&snapshot)?],
        )?;
        tx.execute("DELETE FROM whole_disk_history WHERE letter=?1 AND (at<?2 OR at NOT IN (SELECT at FROM whole_disk_history WHERE letter=?1 ORDER BY at DESC LIMIT 12))", params![letter,snapshot.at-30*86400000_i64])?;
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

    #[test]
    fn comparisons_choose_recorded_baselines_and_direct_children() -> Result<()> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let day = 86400000_i64;
        for (at, bytes) in [(day, 40), (6 * day, 70), (9 * day, 100)] {
            let mut sample = snapshot(
                "volume",
                vec![
                    folder("C:\\", bytes, 0),
                    folder("C:\\Demo", bytes, 0),
                    folder("C:\\Demo\\Child", bytes, 0),
                ],
            );
            sample.at = at;
            if at == 9 * day {
                db.execute(
                    "INSERT INTO whole_disk_snapshot VALUES('C:',?1)",
                    [serde_json::to_string(&sample)?],
                )?;
            } else {
                db.execute(
                    "INSERT INTO whole_disk_history VALUES('C:',?1,?2)",
                    params![at, serde_json::to_string(&sample)?],
                )?;
            }
        }
        let last = compare(&db, "last", "C:\\Demo")?;
        assert_eq!(last["drives"][0]["rows"][0]["growth"], 30);
        assert_eq!(last["drives"][0]["rows"].as_array().unwrap().len(), 1);
        assert_eq!(compare(&db, "7", "")?["drives"][0]["previousAt"], 6 * day);
        assert_eq!(compare(&db, "30", "")?["drives"][0]["previousAt"], day);
        Ok(())
    }
}
