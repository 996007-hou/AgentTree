//! Local, opt-in diagnostics. No command lines, window titles or process memory contents.
use crate::{Result, disks::fixed_drives};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, time::UNIX_EPOCH};
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::*,
        ProcessStatus::*,
        Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    },
};
const DAY: i64 = 86400000;

struct Proc {
    name: String,
    parent: u32,
    created: u64,
    bytes: usize,
}

fn processes() -> Option<Vec<Value>> {
    let mut procs = HashMap::new();
    // Toolhelp supplies names and parent IDs. Open with query-only rights;
    // every successful process/snapshot handle is closed in this block.
    unsafe {
        let h = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if h == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(h, &mut entry);
        while more != 0 {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
            if !handle.is_null() {
                let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
                let [mut start, mut end, mut kernel, mut user] = [FILETIME::default(); 4];
                if K32GetProcessMemoryInfo(
                    handle,
                    (&raw mut counters).cast(),
                    size_of_val(&counters) as u32,
                ) != 0
                    && GetProcessTimes(handle, &mut start, &mut end, &mut kernel, &mut user) != 0
                {
                    let name = String::from_utf16_lossy(
                        entry
                            .szExeFile
                            .split(|v| *v == 0)
                            .next()
                            .unwrap_or_default(),
                    );
                    procs.insert(
                        entry.th32ProcessID,
                        Proc {
                            name,
                            parent: entry.th32ParentProcessID,
                            created: (start.dwHighDateTime as u64) << 32
                                | start.dwLowDateTime as u64,
                            bytes: counters.PrivateUsage,
                        },
                    );
                }
                CloseHandle(handle);
            }
            more = Process32NextW(h, &mut entry);
        }
        CloseHandle(h);
    }
    Some(rank(&procs))
}

fn rank(procs: &HashMap<u32, Proc>) -> Vec<Value> {
    let mut groups = HashMap::new();
    for p in procs.values() {
        let mut child = p;
        let mut parent = "";
        for _ in 0..6 {
            let Some(next) = procs.get(&child.parent) else {
                break;
            };
            if next.created > child.created {
                break;
            }
            if !next.name.eq_ignore_ascii_case(&p.name) {
                parent = &next.name;
                break;
            }
            child = next;
        }
        let entry = groups.entry((&p.name, parent)).or_insert((0usize, 0usize));
        entry.0 += p.bytes;
        entry.1 += 1;
    }
    let mut top = groups.into_iter().collect::<Vec<_>>();
    top.sort_unstable_by_key(|(_, v)| std::cmp::Reverse(v.0));
    top.into_iter().take(10).map(|((name,parent),(bytes,count))|json!({"name":name,"parent":parent,"count":count,"bytes":bytes})).collect()
}

fn memory() -> Value {
    let mut perf = PERFORMANCE_INFORMATION::default();
    // The supplied structure and byte count match the Windows API.
    if unsafe { K32GetPerformanceInfo(&mut perf, size_of_val(&perf) as u32) } == 0 {
        return Value::Null;
    }
    json!({"available":perf.PhysicalAvailable*perf.PageSize,"physical":perf.PhysicalTotal*perf.PageSize,
        "commit":perf.CommitTotal*perf.PageSize,"limit":perf.CommitLimit*perf.PageSize})
}

fn snapshot() -> Result<Value> {
    let mut drives = serde_json::Map::new();
    let temp = std::env::temp_dir();
    for d in fixed_drives()?.0 {
        let mut files = serde_json::Map::new();
        let root = format!("{}\\", d.letter);
        // Directory entries also expose the metadata of locked system files.
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if matches!(
                    name.as_str(),
                    "pagefile.sys" | "swapfile.sys" | "hiberfil.sys" | "memory.dmp"
                ) && let Ok(m) = entry.metadata()
                    && m.is_file()
                {
                    let time = m
                        .modified()
                        .ok()
                        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64);
                    files.insert(name, json!({"bytes":m.len(),"time":time}));
                }
            }
        }
        let root = std::path::Path::new(&root);
        let temp_usage = crate::usage::pressure_usage(
            root,
            temp.starts_with(root).then_some(temp.as_path()),
            &mut files,
        );
        drives.insert(
            d.letter,
            json!({"id":d.volume,"total":d.total,"free":d.free,"files":files,"temp":temp_usage}),
        );
    }
    Ok(
        json!({"ms":chrono::Utc::now().timestamp_millis(),"drives":drives,"memory":memory(),"apps":processes()}),
    )
}

pub fn init(c: &Connection) -> Result<()> {
    c.execute_batch("CREATE TABLE IF NOT EXISTS pressure_settings(id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL);
        INSERT OR IGNORE INTO pressure_settings VALUES(1,0);
        CREATE TABLE IF NOT EXISTS pressure_samples(ms INTEGER PRIMARY KEY,reading TEXT NOT NULL);")?;
    c.execute(
        "DELETE FROM pressure_samples WHERE ms < ?",
        [chrono::Utc::now().timestamp_millis() - DAY],
    )?;
    Ok(())
}
pub fn enabled(c: &Connection) -> Result<bool> {
    Ok(c.query_row(
        "SELECT enabled FROM pressure_settings WHERE id=1",
        [],
        |r| r.get(0),
    )?)
}
pub fn set_enabled(c: &Connection, on: bool) -> Result<()> {
    c.execute("UPDATE pressure_settings SET enabled=? WHERE id=1", [on])?;
    if !on {
        c.execute("DELETE FROM pressure_samples", [])?;
    }
    Ok(())
}
fn store(c: &mut Connection, data: &Value) -> Result<()> {
    let now = data["ms"].as_i64().ok_or("无效时间")?;
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if enabled(&tx)? {
        tx.execute(
            "DELETE FROM pressure_samples WHERE ms<? OR ms>?",
            params![now - DAY, now],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO pressure_samples VALUES (?,?)",
            params![now, data.to_string()],
        )?;
    }
    tx.commit()?;
    Ok(())
}
pub fn sample(c: &mut Connection) -> Result<()> {
    if enabled(c)? {
        store(c, &snapshot()?)?;
    }
    Ok(())
}

pub fn inspect(c: &Connection, letter: &str) -> Result<Value> {
    let now = snapshot()?;
    let drive = &now["drives"][letter];
    if drive.is_null() {
        return Err("磁盘不可用".into());
    }
    let on = enabled(c)?;
    let mut series = vec![];
    if on && drive["id"].is_string() {
        let ms = now["ms"].as_i64().unwrap();
        let mut stmt =
            c.prepare("SELECT reading FROM pressure_samples WHERE ms>=? AND ms<? ORDER BY ms")?;
        let mut rows = stmt.query([ms - DAY, ms])?;
        while let Some(row) = rows.next()? {
            let mut data: Value = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
            let past = data["drives"][letter].take();
            if past["id"] != drive["id"] || past["total"] != drive["total"] {
                series.clear();
                continue;
            }
            series.push(
                json!({"ms":data["ms"],"drive":past,"memory":data["memory"],"apps":data["apps"]}),
            );
        }
    }
    series.push(json!({"ms":now["ms"],"drive":drive,"memory":now["memory"],"apps":now["apps"]}));
    Ok(json!({"enabled":on,"series":series}))
}
