//! One opt-in comparison point. No individual filenames or contents.
use super::*;
use crate::Result;
use rusqlite::{Connection, OptionalExtension, params};

pub fn keep_growth(db: &Connection) -> Result<bool> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS growth_base_v1(id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT, ms INTEGER, data BLOB)")?;
    Ok(
        db.query_row("SELECT EXISTS(SELECT 1 FROM growth_base_v1)", [], |r| {
            r.get(0)
        })?,
    )
}
pub fn set_keep_growth(db: &Connection, on: bool) -> Result<()> {
    if keep_growth(db)? != on {
        db.execute_batch(if on {
            "INSERT INTO growth_base_v1(id) VALUES(1)"
        } else {
            "DELETE FROM growth_base_v1"
        })?;
    }
    Ok(())
}
impl Baseline {
    fn encode(&self) -> Vec<u8> {
        let mut data = Vec::with_capacity(self.files.len() * 40);
        for ((vol, id), size) in &self.files {
            data.extend(vol.to_le_bytes());
            data.extend(id);
            data.extend(size.disk.to_le_bytes());
            data.extend(size.logical.to_le_bytes());
        }
        data
    }
    fn decode(at: i64, bytes: Vec<u8>) -> Option<Self> {
        if !bytes.len().is_multiple_of(40) {
            return None;
        }
        let mut total = Size::default();
        let mut files = HashMap::with_capacity(bytes.len() / 40);
        for row in bytes.chunks_exact(40) {
            let num = |i| u64::from_le_bytes(row[i..i + 8].try_into().unwrap());
            let size = Size {
                disk: num(24),
                logical: num(32),
            };
            total.disk = total.disk.checked_add(size.disk)?;
            total.logical = total.logical.checked_add(size.logical)?;
            files.insert((num(0), row[8..24].try_into().ok()?), size);
        }
        Some(Self { at, files, total })
    }
}
impl Cache {
    pub fn scan_registered(&mut self, db: &Connection, paths: &[PathBuf]) -> Result<Value> {
        let scope = serde_json::to_string(
            &paths
                .iter()
                .map(|p| crate::key(&p.to_string_lossy()))
                .collect::<BTreeSet<_>>(),
        )?;
        let enabled = keep_growth(db)?;
        let stored = if enabled {
            db.query_row(
                "SELECT ms FROM growth_base_v1 WHERE scope=? AND ms IS NOT NULL",
                [&scope],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
        } else {
            None
        };
        let restored = if stored.is_some() && self.sources.is_empty() && !paths.is_empty() {
            db.query_row(
                "SELECT ms,data FROM growth_base_v1 WHERE scope=?",
                [&scope],
                |r| Ok(Baseline::decode(r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .flatten()
        } else {
            None
        };
        let mut report = self
            .poll_inner(paths, false, true, restored)
            .ok_or("未取得统计")?;
        if enabled {
            let saved = if paths.is_empty() || (stored.is_none() && report["growth"].is_null()) {
                db.execute("UPDATE growth_base_v1 SET scope=NULL,ms=NULL,data=NULL WHERE scope IS NOT NULL",[])
            } else if let Some(base) = &self.base
                && stored != Some(base.at)
                && !report["growth"].is_null()
            {
                db.execute(
                    "UPDATE growth_base_v1 SET scope=?,ms=?,data=? WHERE id=1",
                    params![scope, base.at, base.encode()],
                )
            } else {
                Ok(0)
            };
            report["saveFailed"] = json!(saved.is_err());
        }
        Ok(report)
    }
}
