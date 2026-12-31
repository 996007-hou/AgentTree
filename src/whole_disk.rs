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
        Mutex, TryLockError,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const DEPTH: usize = 4;
/// Folders kept per report. Only these become JSON, however many folders a drive has.
const ROWS: usize = 100;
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

fn walk(
    path: &Path,
    depth: usize,
    folders: &mut BTreeMap<String, Folder>,
    cancel: &AtomicBool,
) -> Result<Folder> {
    if cancel.load(Relaxed) {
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
                if cancel.load(Relaxed) {
                    return Err("已取消全盘扫描".into());
                }
                // Stop at the first enumeration error: a failing handle can repeat it forever.
                let Ok(entry) = entry else {
                    result.unreadable += 1;
                    result.listed = false;
                    break;
                };
                let Ok(meta) = entry.metadata() else {
                    result.unreadable += 1;
                    result.listed = false;
                    continue;
                };
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    result.links += 1;
                } else if meta.is_dir() {
                    let child = walk(&entry.path(), depth + 1, folders, cancel)?;
                    result.bytes = result.bytes.saturating_add(child.bytes);
                    result.unreadable += child.unreadable;
                    result.links += child.links;
                } else if meta.is_file() {
                    result.bytes = result.bytes.saturating_add(meta.len());
                    FILES.fetch_add(1, Relaxed);
                }
            }
        }
        // Removed after its parent listed it: nothing is left to count, so the parent stays complete.
        Err(error) if depth > 0 && error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(result);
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
    let scope = key(&root.path);
    let candidates = current.folders.values().filter(|folder| {
        folder.path != root.path
            && (!children
                || Path::new(&folder.path)
                    .parent()
                    .is_some_and(|p| key(&p.to_string_lossy()) == scope))
    });
    // The best ROWS candidates so far, best first: by growth, or by size without a baseline.
    let mut top: Vec<(i128, &Folder, Option<i64>)> = Vec::with_capacity(ROWS + 1);
    for folder in candidates {
        let before = previous.and_then(|old| comparable_before(old, folder));
        let growth = before.map(|bytes| folder.bytes as i128 - bytes as i128);
        if !children && previous.is_some() && !growth.is_some_and(|n| n > 0) {
            continue;
        }
        // Rank by the reported value, so saturated growth ties like any other equal growth.
        let growth = growth.map(|n| n.clamp(i64::MIN as i128, i64::MAX as i128) as i64);
        let rank = growth.map_or(i128::from(folder.bytes), i128::from);
        // After equal ranks: ties keep snapshot order, as a stable sort of every row would.
        let at = top.partition_point(|(kept, ..)| *kept >= rank);
        if at < ROWS {
            top.insert(at, (rank, folder, growth));
            top.truncate(ROWS);
        }
    }
    let rows = top
        .into_iter()
        .map(|(_, folder, growth)| json!({"path":folder.path,"bytes":folder.bytes,"growth":growth,"unreadable":folder.unreadable}))
        .collect::<Vec<_>>();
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
        if !scope.is_empty()
            && !scope
                .get(..2)
                .is_some_and(|s| s.eq_ignore_ascii_case(&letter))
        {
            continue;
        }
        let current: Snapshot = serde_json::from_str(&raw)?;
        let root_path = if scope.is_empty() {
            format!("{letter}\\")
        } else {
            scope.to_owned()
        };
        let root_key = key(&root_path);
        let Some(root) = current.folders.get(&root_key) else {
            continue;
        };
        let sql = if days == 0 {
            "SELECT at,data FROM whole_disk_history WHERE letter=?1 AND at<?2 AND at>=?3 ORDER BY at DESC"
        } else {
            "SELECT at,data FROM whole_disk_history WHERE letter=?1 AND at<?2 AND at>=?3 ORDER BY at ASC"
        };
        let mut past = db.prepare(sql)?;
        let cutoff = if days == 0 {
            0
        } else {
            current.at - days * 86400000
        };
        let mut history = past.query(params![letter, current.at, cutoff])?;
        let mut previous = None;
        let mut trend = Vec::new();
        let point = |at: i64, folder: Option<&Folder>| {
            let bytes = folder.filter(|f| f.unreadable == 0).map(|f| f.bytes);
            json!({"at":at,"bytes":bytes})
        };
        while let Some(row) = history.next()? {
            let at: i64 = row.get(0)?;
            let raw: String = row.get(1)?;
            let sample = serde_json::from_str::<Snapshot>(&raw)
                .ok()
                .filter(|s| s.volume == current.volume && s.at == at);
            // The last-scan trend uses the immediate predecessor, even if the
            // ranking can fall back to an older snapshot of the same volume.
            if !scope.is_empty() && (days > 0 || trend.is_empty()) {
                trend.push(point(
                    at,
                    sample.as_ref().and_then(|s| s.folders.get(&root_key)),
                ));
            }
            if previous.is_none() && sample.is_some() {
                previous = sample;
                if scope.is_empty() || days == 0 {
                    break;
                }
            }
        }
        let mut report = report_scope(
            &current,
            previous.as_ref(),
            &letter,
            root,
            !scope.is_empty(),
        );
        if !scope.is_empty() {
            trend.push(point(current.at, Some(root)));
            report["trend"] = Value::Array(trend);
        }
        drives.push(report);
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
    // A panic in an earlier scan must not report "running" until restart.
    let _guard = match RUNNING.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(TryLockError::WouldBlock) => return Err("全盘扫描正在运行".into()),
    };
    CANCEL.store(false, Relaxed);
    FILES.store(0, Relaxed);
    init(db)?;
    let (drives, failed) = fixed_drives()?;
    let drives = drives
        .into_iter()
        .map(|drive| {
            let path = PathBuf::from(format!("{}\\", drive.letter));
            (drive.letter, drive.volume, path)
        })
        .collect();
    scan_drives(db, drives, failed, &CANCEL)
}

/// Writes nothing when cancelled. A drive whose root cannot be fully listed is
/// reported as failed and keeps its previous snapshot as the comparison baseline.
fn scan_drives(
    db: &mut Connection,
    drives: Vec<(String, Option<String>, PathBuf)>,
    mut failed: Vec<String>,
    cancel: &AtomicBool,
) -> Result<Value> {
    let mut snapshots = Vec::new();
    let mut reports = Vec::new();
    for (letter, volume, path) in drives {
        let Some(volume) = volume else {
            failed.push(letter);
            continue;
        };
        *DRIVE.lock().unwrap() = letter.clone();
        let mut folders = BTreeMap::new();
        let root = walk(&path, 0, &mut folders, cancel)?;
        // Recheck the root: a drive lost mid-scan makes its folders look removed.
        if !root.listed || fs::read_dir(&path).is_err() {
            failed.push(letter);
            continue;
        }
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
    if cancel.load(Relaxed) {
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

    fn paths(report: &Value) -> Vec<&str> {
        report["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["path"].as_str().unwrap())
            .collect()
    }

    #[test]
    fn keeps_the_largest_hundred_with_ties_in_path_order() {
        let root = folder("C:\\", 0, 0);
        // Mixed case: ties follow the case-insensitive snapshot order, not raw path order.
        let tie = |i: u64| format!("C:\\{}{i:02}", ["tie", "TIE"][i as usize % 2]);
        let mut rows = vec![root.clone(), folder("C:\\Small", 1, 0)];
        rows.extend((0..60).map(|i| folder(&format!("C:\\Big{i:02}"), 1000 + i, 0)));
        rows.extend((0..90).map(|i| folder(&tie(i), 500, 0)));
        let result = report(&snapshot("v", rows), None, "C:", &root);
        let expected = (0..60)
            .rev()
            .map(|i| format!("C:\\Big{i:02}"))
            .chain((0..40).map(tie))
            .collect::<Vec<_>>();
        assert_eq!(paths(&result), expected);
        let rows = result["rows"].as_array().unwrap();
        assert!(rows.iter().all(|row| row["growth"].is_null()));
    }

    #[test]
    fn incomplete_folders_take_no_growth_rank() {
        let root = folder("C:\\", 0, 0);
        let was = Folder {
            listed: false,
            ..folder("C:\\Was", 0, 1)
        };
        let old = snapshot("v", vec![root.clone(), was]);
        let mut rows = vec![
            root.clone(),
            folder("C:\\Now", u64::MAX, 2), // unreadable in this scan
            folder("C:\\Was", u64::MAX, 0), // unreadable in the baseline
            folder("C:\\Was\\New", u64::MAX, 0), // new below a baseline listing that stopped early
        ];
        // New below the fully listed root, so each grew by its whole size.
        rows.extend((0..120).map(|i| folder(&format!("C:\\Grow{i:03}"), 1 + i, 0)));
        let result = report(&snapshot("v", rows), Some(&old), "C:", &root);
        let expected = (20..120)
            .rev()
            .map(|i| format!("C:\\Grow{i:03}"))
            .collect::<Vec<_>>();
        assert_eq!(paths(&result), expected);
        assert_eq!(result["rows"][0]["growth"], 120);
        assert_eq!(result["rows"][99]["growth"], 21);
    }

    #[test]
    fn direct_children_rank_growth_and_unbaselined_size_together() {
        let root = folder("C:\\Demo", 0, 0);
        let old = snapshot(
            "v",
            vec![
                root.clone(),
                folder("C:\\Demo\\Grew", 100, 0),
                folder("C:\\Demo\\Huge", 0, 0),
                folder("C:\\Demo\\Shrank", 500, 0),
            ],
        );
        let now = snapshot(
            "v",
            vec![
                root.clone(),
                folder("C:\\Demo\\Apart", 300, 1), // no baseline: its size ties with Grew's growth
                folder("C:\\Demo\\Grew", 400, 0),
                folder("C:\\Demo\\Grew\\Deep", 9999, 0), // not a direct child
                folder("C:\\Demo\\Huge", u64::MAX, 0),   // growth saturates at i64::MAX
                folder("C:\\Demo\\Locked", u64::MAX, 1), // no baseline: size outranks saturated growth
                folder("C:\\Demo\\Shrank", 450, 0),
                folder("C:\\Other", 9999, 0), // outside the scope
            ],
        );
        let result = report_scope(&now, Some(&old), "C:", &root, true);
        let rows = result["rows"].as_array().unwrap();
        let ranked = rows
            .iter()
            .map(|row| (row["path"].as_str().unwrap(), row["growth"].clone()))
            .collect::<Vec<_>>();
        assert_eq!(
            ranked,
            [
                ("C:\\Demo\\Locked", Value::Null),
                ("C:\\Demo\\Huge", json!(i64::MAX)),
                ("C:\\Demo\\Apart", Value::Null),
                ("C:\\Demo\\Grew", json!(300)),
                ("C:\\Demo\\Shrank", json!(-50)),
            ]
        );
        assert_eq!(
            rows[0],
            json!({"path":"C:\\Demo\\Locked","bytes":u64::MAX,"growth":null,"unreadable":1})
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
        let root = walk(temp.path(), 0, &mut rows, &AtomicBool::new(false))?;
        assert_eq!(root.bytes, 30);
        assert_eq!(rows[&key(&child.to_string_lossy())].bytes, 20);
        assert_eq!(root.unreadable, 0);
        Ok(())
    }

    fn stored(db: &Connection) -> Result<Option<String>> {
        Ok(db
            .query_row(
                "SELECT data FROM whole_disk_snapshot WHERE letter='Z:'",
                [],
                |r| r.get(0),
            )
            .optional()?)
    }

    fn history_count(db: &Connection) -> Result<i64> {
        Ok(db.query_row("SELECT COUNT(*) FROM whole_disk_history", [], |r| r.get(0))?)
    }

    #[test]
    fn removed_folder_is_not_unreadable_but_missing_root_is() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let idle = AtomicBool::new(false);
        let gone = temp.path().join("gone");
        let mut rows = BTreeMap::new();
        let child = walk(&gone, 1, &mut rows, &idle)?;
        assert_eq!((child.bytes, child.unreadable), (0, 0));
        assert!(rows.is_empty());
        let root = walk(&gone, 0, &mut rows, &idle)?;
        assert!(!root.listed);
        assert_eq!(root.unreadable, 1);
        Ok(())
    }

    #[test]
    fn unreadable_drive_keeps_previous_baseline() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let mut db = Connection::open_in_memory()?;
        init(&db)?;
        let mut old = snapshot("v", vec![folder(&temp.path().to_string_lossy(), 5, 0)]);
        old.at = chrono::Utc::now().timestamp_millis() - 1000;
        let old = serde_json::to_string(&old)?;
        db.execute("INSERT INTO whole_disk_snapshot VALUES('Z:',?1)", [&old])?;
        let idle = AtomicBool::new(false);
        let drive = |path: PathBuf| vec![("Z:".to_owned(), Some("v".to_owned()), path)];

        let failed = scan_drives(&mut db, drive(temp.path().join("missing")), vec![], &idle)?;
        assert_eq!(failed["failed"].as_array().unwrap().len(), 1);
        assert_eq!(failed["failed"][0], "Z:");
        assert!(failed["drives"].as_array().unwrap().is_empty());
        assert_eq!(stored(&db)?.as_deref(), Some(old.as_str()));
        assert_eq!(history_count(&db)?, 0);

        fs::write(temp.path().join("a.bin"), [0; 10])?;
        let done = scan_drives(&mut db, drive(temp.path().to_owned()), vec![], &idle)?;
        assert!(done["failed"].as_array().unwrap().is_empty());
        assert_eq!(done["drives"][0]["letter"], "Z:");
        assert_ne!(stored(&db)?.as_deref(), Some(old.as_str()));
        assert_eq!(history_count(&db)?, 1);
        Ok(())
    }

    #[test]
    fn cancelled_scan_writes_nothing() -> Result<()> {
        let temp = tempfile::tempdir()?;
        fs::write(temp.path().join("a.bin"), [0; 10])?;
        let mut db = Connection::open_in_memory()?;
        init(&db)?;
        db.execute("INSERT INTO whole_disk_snapshot VALUES('Z:','old')", [])?;
        let cancelled = AtomicBool::new(true);
        let drive = vec![(
            "Z:".to_owned(),
            Some("v".to_owned()),
            temp.path().to_owned(),
        )];
        assert!(scan_drives(&mut db, drive, vec![], &cancelled).is_err());
        assert!(scan_drives(&mut db, vec![], vec!["Y:".into()], &cancelled).is_err());
        assert_eq!(stored(&db)?.as_deref(), Some("old"));
        assert_eq!(history_count(&db)?, 0);
        assert!(latest(&db)?.is_null());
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
        assert_eq!(
            last["drives"][0]["trend"],
            json!([
                {"at":6 * day,"bytes":70}, {"at":9 * day,"bytes":100}
            ])
        );
        let mut partial = snapshot("volume", vec![folder("C:\\Demo", 2, 1)]);
        partial.at = 7 * day;
        db.execute(
            "INSERT INTO whole_disk_history VALUES('C:',?1,?2)",
            params![partial.at, serde_json::to_string(&partial)?],
        )?;
        let detail = compare(&db, "30", "c:\\Demo")?;
        assert_eq!(
            detail["drives"][0]["trend"],
            json!([
                {"at":day,"bytes":40}, {"at":6 * day,"bytes":70},
                {"at":7 * day,"bytes":null}, {"at":9 * day,"bytes":100}
            ])
        );
        assert_eq!(detail["drives"][0]["previousAt"], day);
        assert!(compare(&db, "30", "")?["drives"][0].get("trend").is_none());
        assert_eq!(last["drives"][0]["rows"].as_array().unwrap().len(), 1);
        assert_eq!(compare(&db, "7", "")?["drives"][0]["previousAt"], 6 * day);
        assert_eq!(compare(&db, "30", "")?["drives"][0]["previousAt"], day);
        let mut other = snapshot("other", vec![folder("C:\\Demo", 5, 0)]);
        other.at = 8 * day;
        db.execute(
            "INSERT INTO whole_disk_history VALUES('C:',?1,?2)",
            params![other.at, serde_json::to_string(&other)?],
        )?;
        let swapped = compare(&db, "last", "C:\\Demo")?;
        assert_eq!(
            swapped["drives"][0]["trend"],
            json!([{"at":8 * day,"bytes":null}, {"at":9 * day,"bytes":100}])
        );
        Ok(())
    }
}
