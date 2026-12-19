//! Snapshots cover the deduplicated, unfiltered workspace view.
use crate::{Result, key};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const DAY: i64 = 86_400_000;
const BUCKET: i64 = 15 * 60_000;

pub fn capture(db: &mut Connection, report: &Value, now: i64) -> Result<Value> {
    // Only compare complete roots. A shared file still belongs to the scope
    // if at least one of its owners was scanned successfully.
    let mut roots = BTreeMap::new();
    let mut excluded = vec![];
    let mut total = report["total"].clone();
    let partial = report["incomplete"] == true;
    let mut bytes = [0u64; 2];
    let mut add = |size: &Value| -> Result<()> {
        for (i, unit) in ["disk", "logical"].iter().enumerate() {
            bytes[i] += size[*unit].as_u64().ok_or("缺少去重容量")?;
        }
        Ok(())
    };
    for row in report["items"].as_array().ok_or("缺少目录统计")? {
        if partial {
            let missing = row["skipped"]
                .as_u64()
                .unwrap_or_default()
                .saturating_sub(row["links"].as_u64().unwrap_or_default());
            if missing > 0 {
                excluded.push(json!({"path":row["path"],"missing":missing}));
                continue;
            }
        }
        roots.insert(
            key(row["path"].as_str().ok_or("缺少路径")?),
            row["size"].clone(),
        );
    }
    let comparable =
        !partial || (!excluded.is_empty() && !roots.is_empty() && report["overlaps"].is_array());
    if partial && comparable {
        for row in report["items"].as_array().unwrap() {
            if roots.contains_key(&key(row["path"].as_str().ok_or("缺少路径")?)) {
                add(&row["exclusive"])?;
            }
        }
        for group in report["overlaps"].as_array().unwrap() {
            if group["paths"]
                .as_array()
                .ok_or("缺少共享目录")?
                .iter()
                .filter_map(Value::as_str)
                .any(|p| roots.contains_key(&key(p)))
            {
                add(&group["size"])?;
            }
        }
        total = json!({"disk":bytes[0],"logical":bytes[1]});
    }
    let tx = db.transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS capacity(
        ms INTEGER PRIMARY KEY, disk INTEGER NOT NULL, logical INTEGER NOT NULL, roots TEXT NOT NULL, scope TEXT NOT NULL
    );",
    )?;
    tx.execute("DELETE FROM capacity WHERE ms < ?", [now - 32 * DAY])?;
    let serialized = serde_json::to_string(&roots)?;
    let scope = serde_json::to_string(&roots.keys().collect::<Vec<_>>())?;
    let duplicate: bool = tx.query_row(
        "SELECT EXISTS(
        SELECT 1 FROM capacity WHERE ms=(SELECT MAX(ms) FROM capacity)
        AND ms BETWEEN ?1 AND ?2 AND roots=?3 AND disk=?4 AND logical=?5)",
        params![
            now - 60_000,
            now,
            serialized,
            total["disk"].as_i64(),
            total["logical"].as_i64()
        ],
        |row| row.get(0),
    )?;
    if comparable && !duplicate {
        // Preserve the first reading after any scope change, even in a busy bucket.
        let start = now.div_euclid(BUCKET) * BUCKET;
        tx.execute(
            "DELETE FROM capacity WHERE ms=(SELECT MAX(ms) FROM capacity)
            AND ms<=?2 AND scope=?3 AND
            (SELECT COUNT(*) FROM capacity WHERE ms>=?1 AND scope=?3
            AND ms>COALESCE((SELECT MAX(ms) FROM capacity WHERE scope<>?3 AND ms>=?1),0))>1",
            params![start, now, scope],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO capacity VALUES (?,?,?,?,?)",
            params![
                now,
                total["disk"].as_i64(),
                total["logical"].as_i64(),
                serialized,
                scope
            ],
        )?;
    }
    tx.commit()?;
    let mut stmt = db.prepare(
        "SELECT ms,disk,logical,roots,scope FROM capacity WHERE ms BETWEEN ? AND ? ORDER BY ms",
    )?;
    let mut rows = stmt.query([now - 30 * DAY, now])?;
    let mut timeline = vec![];
    let mut baseline = [const { BTreeMap::new() }; 3];
    let mut first = [0; 3];
    let local = chrono::DateTime::from_timestamp_millis(now)
        .ok_or("时间无效")?
        .with_timezone(&chrono::Local);
    let today = local
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_local_timezone(chrono::Local)
        .earliest()
        .map(|date| date.timestamp_millis())
        .unwrap_or(now);
    let starts = [today, now - 7 * DAY, now - 30 * DAY];
    let mut reset = None;
    let mut last_scope = String::new();
    let mut last_time = 0;
    while let Some(row) = rows.next()? {
        let ms: i64 = row.get(0)?;
        last_time = ms;
        let recorded = row.get_ref(4)?.as_str()?;
        if recorded != scope {
            timeline.clear();
            reset = Some(ms);
        } else {
            timeline
                .push(json!({"ms":ms,"disk":row.get::<_,i64>(1)?,"logical":row.get::<_,i64>(2)?}));
        }
        // Within an unchanged scope, only period boundaries need per-root sizes.
        if last_scope == recorded
            && !starts
                .iter()
                .enumerate()
                .any(|(i, start)| first[i] == 0 && ms >= *start)
        {
            continue;
        }
        last_scope = recorded.to_owned();
        let values: BTreeMap<String, Value> = serde_json::from_str(row.get_ref(3)?.as_str()?)?;
        for (i, &start) in starts.iter().enumerate() {
            if ms >= start {
                if first[i] == 0 {
                    first[i] = ms;
                }
                baseline[i].retain(|k, _| values.contains_key(k));
                for (k, v) in &values {
                    if roots.contains_key(k) && !baseline[i].contains_key(k) {
                        baseline[i].insert(k.clone(), json!({"ms":ms,"size":v}));
                    }
                }
            }
        }
    }
    let periods = starts
        .iter()
        .zip(baseline)
        .enumerate()
        .map(|(i, (start, sizes))| json!({"start":start,"at":first[i],"sizes":sizes}))
        .collect::<Vec<_>>();
    Ok(
        json!({"comparable":comparable,"excluded":excluded,"points":timeline,"periods":periods,"reset":reset,"now":last_time}),
    )
}
