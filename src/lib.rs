use chrono::DateTime;
use rusqlite::{Connection, OpenFlags, params};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    time::Duration,
};
use url::Url;
pub mod catalog;
#[cfg(windows)]
pub mod disks;
pub mod history;
pub mod monitor;
pub mod preferences;
#[cfg(windows)]
pub mod pressure;
#[cfg(windows)]
pub mod usage;

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub const TOOLS: [&str; 3] = ["Codex", "Antigravity", "WorkBuddy"];

pub fn index() -> Result<Connection> {
    use std::env;
    let root = env::var_os("AGENTTREE_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("AgentTree")))
        .ok_or("请设置 AGENTTREE_HOME")?;
    std::fs::create_dir_all(&root)?;
    let c = Connection::open(root.join("index.sqlite"))?;
    init(&c)?;
    Ok(c)
}

pub fn register(tool: &str) -> Result<()> {
    let tool = TOOLS
        .into_iter()
        .find(|t| t.eq_ignore_ascii_case(tool))
        .ok_or("不支持的工具")?;
    let path = std::env::current_dir()?;
    let path = path.to_str().and_then(local_path).ok_or("仅支持本地目录")?;
    let c = index()?;
    let changed = c.execute(
        "INSERT INTO links(tool,k,path,ms,playground) VALUES(?,?,?,?,0)
    ON CONFLICT(tool,k) DO UPDATE SET ms=excluded.ms WHERE links.hidden=0",
        params![
            tool,
            key(&path),
            path,
            chrono::Utc::now().timestamp_millis()
        ],
    )?;
    if changed == 0 {
        return Err("该引用已被用户移除，请由用户手动恢复".into());
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub tool: String,
    pub path: String,
    pub time: Option<i64>,
    pub playground: bool,
}

pub fn local_path(raw: &str) -> Option<String> {
    let raw = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    if raw.contains('\0') || raw.starts_with(['\\', '/']) && cfg!(windows) {
        return None;
    }
    let path = Path::new(raw);
    if !path.is_absolute() {
        return None;
    }
    let mut clean = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::ParentDir => {
                if !clean.pop() {
                    return None;
                }
            }
            std::path::Component::CurDir => (),
            _ => clean.push(part),
        }
    }
    let path = clean;
    Some(path.to_str()?.to_owned())
}
pub fn key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

pub fn sources(home: &Path, custom: Option<PathBuf>) -> Vec<(&'static str, PathBuf)> {
    let mut files = BTreeSet::new();
    for root in custom.into_iter().chain([home.join(".codex")]) {
        match std::fs::read_dir(&root) {
            Ok(dir) => {
                for file in dir.flatten() {
                    let p = file.path();
                    if p.extension().is_some_and(|x| x == "sqlite")
                        && p.file_stem()
                            .and_then(|x| x.to_str())
                            .and_then(|s| s.strip_prefix("state_"))
                            .is_some_and(|s| s.parse::<u32>().is_ok())
                    {
                        files.insert(("Codex", p));
                    }
                }
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                eprintln!("Codex 目录不可用：{e}")
            }
            _ => (),
        }
    }
    for (tool, name) in [
        (
            "Antigravity",
            ".gemini/antigravity/conversation_summaries.db",
        ),
        ("WorkBuddy", ".workbuddy/workbuddy.db"),
    ] {
        let p = home.join(name);
        if p.try_exists().unwrap_or(true) {
            files.insert((tool, p));
        }
    }
    files.into_iter().collect()
}

fn uri_path(s: &str) -> Option<String> {
    let u = Url::parse(s).ok()?;
    if u.scheme() != "file" || u.host_str().is_some() {
        return None;
    }
    local_path(u.to_file_path().ok()?.to_str()?)
}

/// Aggregate only. Never write or expose the user's session paths to the diagnostics UI.
pub fn diagnose(files: &[(&str, PathBuf)]) -> serde_json::Value {
    let mut results = Vec::new();
    for tool in TOOLS {
        let mut dirs = BTreeSet::new();
        let mut timed = BTreeSet::new();
        let mut sources = 0;
        let mut failed = 0;
        for (_, file) in files.iter().filter(|(t, _)| *t == tool) {
            sources += 1;
            let Ok(entries) = read(tool, file) else {
                failed += 1;
                continue;
            };
            for e in entries {
                let path = key(&e.path);
                if e.time.is_some_and(|t| t > 0) && Path::new(&e.path).parent().is_some() {
                    timed.insert(path.clone());
                }
                dirs.insert(path);
            }
        }
        results.push(serde_json::json!({"tool":tool,"sources":sources,"failed":failed,"dirs":dirs.len(),"timed":timed.len()}));
    }
    results.into()
}

pub fn read(tool: &str, path: &Path) -> Result<Vec<Entry>> {
    query(tool, &open_source(path)?)
}

/// Sidebar membership is independent of thread history. Keep missing paths
/// visible so a temporarily unavailable project can come back online.
pub fn codex_projects(home: &Path, custom: Option<PathBuf>) -> Result<Vec<Entry>> {
    let root = custom.unwrap_or_else(|| home.join(".codex"));
    let file = sources(home, Some(root.clone()))
        .into_iter()
        .filter(|(t, p)| *t == "Codex" && p.parent() == Some(root.as_path()))
        .max_by_key(|(_, p)| {
            p.file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| s.strip_prefix("state_"))
                .and_then(|s| s.parse::<u32>().ok())
        })
        .ok_or("未找到 Codex 项目库")?
        .1;
    let c = open_source(&file)?;
    let mut times = std::collections::HashMap::new();
    for entry in query("Codex", &c)? {
        if let Some(t) = entry.time {
            let latest = times.entry(key(&entry.path)).or_insert(t);
            *latest = (*latest).max(t);
        }
    }
    let mut stmt=c.prepare("SELECT r.path FROM projects p JOIN project_roots r ON p.id=r.project_id ORDER BY p.position,r.position")?;
    let mut seen = BTreeSet::new();
    let mut entries = vec![];
    for raw in stmt.query_map([], |row| row.get::<_, String>(0))? {
        if let Some(path) = local_path(&raw?)
            && seen.insert(key(&path))
        {
            entries.push(Entry {
                tool: "Codex".into(),
                time: times.get(&key(&path)).copied(),
                path,
                playground: false,
            });
        }
    }
    Ok(entries)
}

fn open_source(path: &Path) -> Result<Connection> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    c.busy_timeout(Duration::from_millis(600))?;
    Ok(c)
}

fn query(tool: &str, c: &Connection) -> Result<Vec<Entry>> {
    let sql = match tool {
        "Codex" => "SELECT cwd, updated_at, 0 FROM threads WHERE cwd IS NOT NULL",
        "WorkBuddy" => {
            "SELECT cwd, updated_at, is_playground FROM sessions WHERE deleted_at IS NULL AND cwd IS NOT NULL"
        }
        "Antigravity" => {
            "SELECT workspace_uris, last_modified_time, 0 FROM conversation_summaries WHERE workspace_uris IS NOT NULL"
        }
        _ => return Err("未知工具".into()),
    };
    let mut q = c.prepare(sql)?;
    let mut rows = q.query([])?;
    let mut found = vec![];
    while let Some(row) = rows.next()? {
        let Ok(raw) = row.get::<_, String>(0) else {
            continue;
        };
        let time = match tool {
            "Antigravity" => row
                .get::<_, String>(1)
                .ok()
                .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
                .map(|t| t.timestamp_millis()),
            "Codex" => row.get::<_, i64>(1).ok().and_then(|s| s.checked_mul(1000)),
            _ => row.get(1).ok(),
        };
        let playground = row.get::<_, bool>(2).unwrap_or(false);
        let paths = if tool == "Antigravity" {
            let Ok(uris) = serde_json::from_str::<Vec<String>>(&raw) else {
                continue;
            };
            uris.iter().filter_map(|u| uri_path(u)).collect::<Vec<_>>()
        } else {
            local_path(&raw).into_iter().collect()
        };
        for path in paths {
            found.push(Entry {
                tool: tool.into(),
                path,
                time,
                playground,
            });
        }
    }
    Ok(found)
}

pub fn init(c: &Connection) -> Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS links(
 tool TEXT NOT NULL, k TEXT NOT NULL, path TEXT NOT NULL, ms INTEGER,
 playground INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tool,k));",
    )?;
    Ok(())
}

// A hidden link survives future scans until the user explicitly restores it.
pub fn import(c: &mut Connection, entries: &[Entry]) -> Result<()> {
    let tx = c.transaction()?;
    {
        let mut q = tx.prepare(
            "INSERT INTO links(tool,k,path,ms,playground) VALUES(?,?,?,?,?)
 ON CONFLICT(tool,k) DO UPDATE SET ms=excluded.ms,path=excluded.path,playground=excluded.playground
 WHERE excluded.ms IS NOT NULL AND (links.ms IS NULL OR excluded.ms>links.ms)",
        )?;
        for e in entries {
            q.execute(params![e.tool, key(&e.path), e.path, e.time, e.playground])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn edit(c: &Connection, tool: &str, raw: &str, add: bool) -> Result<()> {
    let tool = TOOLS
        .into_iter()
        .find(|t| t.eq_ignore_ascii_case(tool))
        .ok_or("不支持的工具")?;
    let path = local_path(raw).ok_or("请输入本地绝对路径")?;
    if add {
        if !Path::new(&path).is_dir() {
            return Err("目录不存在或不可访问".into());
        }
        c.execute(
            "INSERT INTO links(tool,k,path,playground) VALUES(?,?,?,0)
 ON CONFLICT(tool,k) DO UPDATE SET hidden=0,path=excluded.path",
            params![tool, key(&path), path],
        )?;
    } else if c.execute(
        "UPDATE links SET hidden=1 WHERE tool=? AND k=? AND hidden=0",
        params![tool, key(&path)],
    )? == 0
    {
        return Err("没有找到此关联".into());
    }
    Ok(())
}

pub fn list(c: &Connection) -> Result<Vec<Entry>> {
    let mut q = c.prepare(
        "SELECT tool,path,ms,playground FROM links WHERE hidden=0 ORDER BY ms DESC,tool,k",
    )?;
    Ok(q.query_map([], |r| {
        Ok(Entry {
            tool: r.get(0)?,
            path: r.get(1)?,
            time: r.get(2)?,
            playground: r.get(3)?,
        })
    })?
    .collect::<rusqlite::Result<_>>()?)
}
