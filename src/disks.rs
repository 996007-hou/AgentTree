//! Local fixed drives only. Sample Windows capacity counters without walking a drive.
use crate::Result;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, hash_map::DefaultHasher},
    hash::{Hash, Hasher},
    time::{Duration, Instant},
};
use windows_sys::Win32::Storage::FileSystem::*;

const DAY: i64 = 86_400_000;
const BUCKET: i64 = 60_000;
const FIXED: u32 = 3;

#[cfg(test)]
mod tests {
    use super::*;
    fn drive(volume: &str, total: i64, free: i64) -> Vec<Reading> {
        vec![Reading {
            letter: "D:".into(),
            volume: Some(volume.into()),
            total,
            free,
        }]
    }
    #[test]
    fn changes_use_volume_identity_and_matching_scope() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let mut s = Sampler::default();
        let report =
            |path: &str, n: i64| json!({"byDrive":{"D:":n},"items":[{"path":path,"skipped":0}]});
        s.update(&report("D:/a", 15));
        let initial = s.record(&mut db, DAY, drive("a", 100, 60))?;
        assert!(initial[0]["history"].as_array().unwrap().is_empty());
        s.update(&report("D:/a", 22));
        let next = s.record(&mut db, DAY + 1, drive("a", 100, 50))?;
        assert_eq!(next[0]["change"], 7);
        assert_eq!(next[0]["history"][0]["comparable"], true);
        assert_eq!(next[0]["history"][0]["free"], 60);
        s.update(&report("D:/b", 25));
        let changed = s.record(&mut db, DAY + BUCKET, drive("a", 100, 40))?;
        assert!(changed[0]["change"].is_null());
        assert_eq!(changed[0]["history"][0]["comparable"], false);
        assert_eq!(changed[0]["history"].as_array().unwrap().len(), 1);
        for (id, total) in [("b", 100), ("a", 200)] {
            let reset = s.record(&mut db, DAY + 2 * BUCKET, drive(id, total, 30))?;
            assert!(reset[0]["history"].as_array().unwrap().is_empty());
        }
        let expired = s.record(&mut db, 3 * DAY, drive("a", 200, 70))?;
        assert!(expired[0]["history"].as_array().unwrap().is_empty());
        Ok(())
    }

    #[test]
    fn incomplete_reading_suppresses_workspace_delta_only() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let mut s = Sampler::default();
        let mut report = json!({"byDrive":{"D:":30},"items":[{"path":"D:/demo","skipped":0}]});
        s.update(&report);
        s.record(&mut db, DAY, drive("a", 100, 40))?;
        report["items"][0]["skipped"] = json!(1);
        s.update(&report);
        let now = s.record(&mut db, DAY + 1, drive("a", 100, 10))?;
        assert!(now[0]["change"].is_null());
        assert_eq!(now[0]["incomplete"], true);
        assert_eq!(now[0]["history"][0]["free"], 40);
        Ok(())
    }

    #[test]
    fn capacity_history_survives_restart_before_workspace_scan() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        Sampler::default().record_mode(&mut db, DAY, drive("a", 100, 70), false)?;
        let next = Sampler::default().record_mode(&mut db, DAY + 1, drive("a", 100, 60), false)?;
        assert_eq!(next[0]["history"][0]["free"], 70);
        assert!(next[0]["history"][0]["workspace"].is_null());
        assert!(next[0]["workspace"].is_null());
        assert!(next[0]["change"].is_null());
        Ok(())
    }
}

pub(crate) struct Reading {
    pub(crate) letter: String,
    pub(crate) volume: Option<String>,
    pub(crate) total: i64,
    pub(crate) free: i64,
}

// Until the first workspace scan finishes, show only OS counters. Never
// record an unknown workspace size as zero in the persistent timeline.
pub fn preview() -> Result<Value> {
    let (drives, failed) = fixed_drives()?;
    let rows = drives
        .into_iter()
        .map(
            |d| json!({"letter":d.letter,"free":d.free,"total":d.total,"history":[],"change":null}),
        )
        .collect::<Vec<_>>();
    Ok(
        json!({"at":chrono::Utc::now().timestamp_millis(),"pending":true,"rows":rows,"failed":failed}),
    )
}

pub(crate) fn fixed_drives() -> Result<(Vec<Reading>, Vec<String>)> {
    // All Windows buffers below stay alive for the duration of each call.
    let drives = unsafe { GetLogicalDrives() };
    if drives == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let mut found = vec![];
    let mut failed = vec![];
    for i in 0..26 {
        if drives & (1 << i) == 0 {
            continue;
        }
        let letter = format!("{}:", char::from(b'A' + i));
        let root = [(b'A' + i) as u16, 58, 92, 0];
        if unsafe { GetDriveTypeW(root.as_ptr()) } != FIXED {
            continue;
        }
        let (mut free, mut total) = (0u64, 0u64);
        if unsafe {
            GetDiskFreeSpaceExW(root.as_ptr(), &mut free, &mut total, std::ptr::null_mut())
        } == 0
            || total == 0
            || free > total
            || total > i64::MAX as u64
        {
            failed.push(letter);
            continue;
        }
        let mut guid = [0u16; 64];
        let volume = (unsafe {
            GetVolumeNameForVolumeMountPointW(root.as_ptr(), guid.as_mut_ptr(), guid.len() as u32)
        } != 0)
            .then(|| {
                String::from_utf16_lossy(
                    &guid[..guid.iter().position(|&x| x == 0).unwrap_or(guid.len())],
                )
            });
        found.push(Reading {
            letter,
            volume,
            total: total as i64,
            free: free as i64,
        });
    }
    Ok((found, failed))
}

#[derive(Default)]
struct Workspace {
    paths: Vec<String>,
    bytes: i64,
    incomplete: bool,
}
impl Workspace {
    fn scope(&self) -> i64 {
        let mut h = DefaultHasher::new();
        self.paths.hash(&mut h);
        h.finish() as i64
    }
}
#[derive(Default)]
pub struct Sampler {
    work: HashMap<String, Workspace>,
    has_workspace: bool,
    last: Option<Instant>,
    data: Value,
}

impl Sampler {
    pub fn update(&mut self, report: &Value) {
        self.has_workspace = true;
        self.work.clear();
        for item in report["items"].as_array().into_iter().flatten() {
            let Some(path) = item["path"].as_str() else {
                continue;
            };
            let Some(drive) = path.get(..2).map(str::to_ascii_uppercase) else {
                continue;
            };
            let entry = self.work.entry(drive.clone()).or_default();
            entry.paths.push(crate::key(path));
            entry.incomplete |=
                item["skipped"].as_u64().unwrap_or(0) > item["links"].as_u64().unwrap_or(0);
            entry.bytes = report["byDrive"][drive].as_i64().unwrap_or_default();
        }
        for entry in self.work.values_mut() {
            entry.paths.sort();
        }
        self.last = None;
    }
    pub fn sample(&mut self, db: &mut Connection, force: bool) -> Result<Value> {
        if !force
            && self
                .last
                .is_some_and(|t| t.elapsed() < Duration::from_secs(15))
        {
            return Ok(self.data.clone());
        }
        let (readings, failed) = fixed_drives()?;
        let now = chrono::Utc::now().timestamp_millis();
        let rows = self.record_mode(db, now, readings, force && self.has_workspace)?;
        self.data = json!({"at":now,"rows":rows,"failed":failed,"pending":!self.has_workspace});
        self.last = Some(Instant::now());
        Ok(self.data.clone())
    }

    #[cfg(test)]
    fn record(&self, db: &mut Connection, now: i64, readings: Vec<Reading>) -> Result<Vec<Value>> {
        self.record_mode(db, now, readings, true)
    }

    fn record_mode(
        &self,
        db: &mut Connection,
        now: i64,
        readings: Vec<Reading>,
        fresh_workspace: bool,
    ) -> Result<Vec<Value>> {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS drive_samples(
          volume TEXT NOT NULL,bucket INTEGER NOT NULL,ms INTEGER NOT NULL,total INTEGER NOT NULL,
          free INTEGER NOT NULL,workspace INTEGER,scope INTEGER NOT NULL,PRIMARY KEY(volume,bucket));")?;
        tx.execute("DELETE FROM drive_samples WHERE ms < ?", [now - DAY])?;
        let mut result = vec![];
        let empty = Workspace::default();
        for Reading {
            letter,
            volume,
            total,
            free,
        } in readings
        {
            let w = self.work.get(&letter).unwrap_or(&empty);
            let scope = w.scope();
            let bytes = (fresh_workspace && !w.incomplete).then_some(w.bytes);
            let mut history = vec![];
            let mut same = true;
            if let Some(id) = volume {
                tx.execute(
                    "INSERT OR IGNORE INTO drive_samples VALUES(?,?,?,?,?,?,?)",
                    params![
                        id,
                        (now / BUCKET) * BUCKET + i64::from(fresh_workspace),
                        now,
                        total,
                        free,
                        bytes,
                        scope
                    ],
                )?;
                // Older versions used a bucket number instead of an epoch bucket.
                let mut stmt=tx.prepare("SELECT ms,total,free,workspace,scope FROM drive_samples WHERE volume=? AND ms<? ORDER BY ms")?;
                let mut rows = stmt.query(params![id, now])?;
                while let Some(r) = rows.next()? {
                    if r.get::<_, i64>(1)? != total {
                        history.clear();
                        same = true;
                        continue;
                    }
                    let prior = r.get::<_, Option<i64>>(3)?;
                    let comparable = prior.is_some() && r.get::<_, i64>(4)? == scope;
                    same &= prior.is_none() || comparable;
                    history.push(json!({"comparable":comparable,"ms":r.get::<_,i64>(0)?,"free":r.get::<_,i64>(2)?,"workspace":prior}));
                }
            }
            let change = history
                .iter()
                .find(|p| p["comparable"] == true)
                .and_then(|p| {
                    Some(
                        (self.has_workspace && !w.incomplete).then_some(w.bytes)?
                            - p["workspace"].as_i64()?,
                    )
                })
                .filter(|_| same);
            result.push(json!({"letter":letter,"total":total,"free":free,"workspace":self.has_workspace.then_some(w.bytes),"sampledWorkspace":bytes,"count":w.paths.len(),"incomplete":w.incomplete,"change":change,"history":history}));
        }
        tx.commit()?;
        Ok(result)
    }
}
