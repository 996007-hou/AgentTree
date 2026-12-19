//! Keep only folder and activity metadata. Project slugs are not reversible.
use super::*;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader, Read},
};
#[derive(serde::Deserialize)]
struct Record {
    cwd: Option<String>,
    timestamp: Option<String>,
}

pub(super) fn read(path: &Path) -> Result<Vec<Entry>> {
    const LIMIT: u64 = 4 * 1024 * 1024;
    let mut input = BufReader::new(File::open(path)?);
    let mut line = Vec::new();
    let mut recognized = false;
    let mut latest = BTreeMap::<String, Entry>::new();
    loop {
        line.clear();
        if input
            .by_ref()
            .take(LIMIT + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            break;
        }
        if line.len() as u64 > LIMIT {
            if !line.ends_with(b"\n") {
                input.skip_until(b'\n')?;
            }
            continue;
        }
        let Ok(Record {
            cwd: Some(raw),
            timestamp,
        }) = serde_json::from_slice(&line)
        else {
            continue;
        };
        recognized = true;
        let Some(folder) = local_path(&raw) else {
            continue;
        };
        if Path::new(&folder).parent().is_none() {
            continue;
        }
        let time = timestamp
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
            .map(|t| t.timestamp_millis());
        let entry = latest.entry(crate::key(&folder)).or_insert_with(|| Entry {
            path: folder,
            time: None,
            tool: "Claude Code".into(),
            playground: false,
        });
        entry.time = entry.time.max(time);
    }
    if !recognized && input.get_ref().metadata()?.len() > 0 {
        return Err(Unsupported.into());
    }
    Ok(latest.into_values().collect())
}
