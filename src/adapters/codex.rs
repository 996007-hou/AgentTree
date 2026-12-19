use super::*;
use crate::{key, open_source, sources};
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
pub(super) fn read(db: &Connection) -> Result<Vec<Entry>> {
    check(db, "threads", &["cwd", "updated_at"])?;
    let mut stmt = db.prepare("SELECT cwd,updated_at FROM threads WHERE cwd IS NOT NULL")?;
    let mut rows = stmt.query([])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        let Ok(raw) = r.get::<_, String>(0) else {
            continue;
        };
        let Some(path) = local_path(&raw) else {
            continue;
        };
        out.push(Entry {
            tool: "Codex".into(),
            path,
            time: r.get::<_, i64>(1).ok().and_then(|s| s.checked_mul(1000)),
            playground: false,
        });
    }
    Ok(out)
}
pub(super) fn enrich(catalog: &mut Catalog, db: &Connection, path: &Path, generated: &Path) {
    let tool = "Codex";

    let mut outputs = HashMap::new();
    let mut projectless = HashSet::new();
    if let Some(root) = path.parent()
        && let Ok(content) = fs::read(root.join(".codex-global-state.json"))
        && let Ok(Value::Object(data)) = serde_json::from_slice::<Value>(&content)
    {
        for (field, val) in data {
            if field == "projectless-thread-ids" {
                projectless.extend(
                    val.as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|v| v.as_str().map(str::to_owned)),
                );
            }
            if field.ends_with("thread-projectless-output-directories")
                || field.starts_with("electron-owner-value:thread-projectless-output-directories:")
            {
                for (id, output) in val.as_object().into_iter().flatten() {
                    if let Some(path) = output.as_str().and_then(local_path) {
                        outputs.insert(id.clone(), path);
                    }
                }
            }
        }
    }
    if let Ok(mut q) = db.prepare("SELECT r.path,p.name FROM project_roots r JOIN projects p ON p.id=r.project_id ORDER BY p.position") {
                        let rows = q.query_map([], |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?)));
                        if let Ok(rows) = rows {
                            for (path,name) in rows.flatten() {
                                if let Some(path) = local_path(&path) {
                                    catalog.projects.entry(("Codex".into(),key(&path))).or_insert_with(||crate::catalog::title(name));
                                }
                            }
                        }
                    }
    let sql = "SELECT id, cwd, title, updated_at FROM threads";
    if let Ok(mut q) = db.prepare(sql)
        && let Ok(rows) = q.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                r.get::<_, i64>(3)?,
            ))
        })
    {
        for (id, cwd, label, time) in rows.flatten() {
            let cwd = cwd.as_deref().and_then(local_path);
            if let Some(ref path) = cwd {
                let date_folder = Path::new(path).strip_prefix(&generated).is_ok_and(|p| {
                    let mut parts = p.components();
                    let first = parts.next().map(|v| v.as_os_str().to_string_lossy());
                    first.is_some_and(|q| {
                        q.len() == 10 && chrono::NaiveDate::parse_from_str(&q, "%Y-%m-%d").is_ok()
                    }) && parts.next().is_some()
                });
                let temporary = date_folder
                    || outputs
                        .get(&id)
                        .is_some_and(|output| key(output) == key(path))
                    || (projectless.contains(&id) && Path::new(path).starts_with(&generated));
                catalog.add(tool, path, label.clone(), time, temporary);
            }
            if let Some(output) = outputs.get(&id) {
                catalog.add(tool, output, label, time, true);
                if Path::new(output).is_dir() {
                    let candidate = catalog.outputs.entry(key(output)).or_insert_with(|| Entry {
                        tool: "Codex".into(),
                        path: output.clone(),
                        time: None,
                        playground: true,
                    });
                    candidate.time = candidate.time.max(time.checked_mul(1000));
                }
            }
        }
    }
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
    for entry in read(&c)? {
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
