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
        Some(Self {
            at,
            files,
            total,
            excluded: Default::default(),
        })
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
                "SELECT ms,scope FROM growth_base_v1 WHERE ms IS NOT NULL",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
            .filter(|(_, s)| s.split('\n').next() == Some(scope.as_str()))
        } else {
            None
        };
        let restored = if let Some((_, saved_scope)) = &stored
            && self.sources.is_empty()
            && !paths.is_empty()
        {
            db.query_row(
                "SELECT ms,data FROM growth_base_v1 WHERE scope=?",
                [saved_scope],
                |r| {
                    Ok(Baseline::decode(r.get(0)?, r.get(1)?).and_then(|mut b| {
                        if let Some((_, missing)) = saved_scope.split_once('\n') {
                            b.excluded = serde_json::from_str(missing).ok()?;
                        }
                        Some(b)
                    }))
                },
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
            let save_scope = match &self.base {
                Some(base) if !base.excluded.is_empty() => {
                    format!("{scope}\n{}", serde_json::to_string(&base.excluded)?)
                }
                _ => scope,
            };
            let saved = if paths.is_empty() || (stored.is_none() && report["growth"].is_null()) {
                db.execute("UPDATE growth_base_v1 SET scope=NULL,ms=NULL,data=NULL WHERE scope IS NOT NULL",[])
            } else if let Some(base) = &self.base
                && (stored.as_ref().map(|x| x.0) != Some(base.at)
                    || stored.as_ref().is_some_and(|x| x.1 != save_scope))
                && !report["growth"].is_null()
            {
                db.execute(
                    "UPDATE growth_base_v1 SET scope=?,ms=?,data=? WHERE id=1",
                    params![save_scope, base.at, base.encode()],
                )
            } else {
                Ok(0)
            };
            report["saveFailed"] = json!(saved.is_err());
        }
        Ok(report)
    }
}
