use super::{Entry, key, local_path, open_source, sources, uri_path};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

#[derive(Default)]
pub struct Details {
    pub project: bool,
    pub name: Option<String>,
    pub temporary: bool,
}

#[derive(Default)]
pub struct Catalog {
    projects: HashMap<(String, String), Option<String>>,
    sessions: HashMap<(String, String), (i64, Details)>,
    outputs: HashMap<String, Entry>,
}

fn title(value: String) -> Option<String> {
    let title = value.trim();
    if title.is_empty() {
        None
    } else {
        Some(title.chars().take(160).collect())
    }
}

impl Catalog {
    pub fn load(home: &Path, custom: Option<PathBuf>) -> Self {
        let mut catalog = Self::default();
        let generated = home.join("Documents").join("Codex");
        for (tool, path) in sources(home, custom) {
            let Ok(db) = open_source(&path) else { continue };
            match tool {
                "Codex" => {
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
                                || field.starts_with(
                                    "electron-owner-value:thread-projectless-output-directories:",
                                )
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
                                    catalog.projects.entry(("Codex".into(),key(&path))).or_insert_with(||title(name));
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
                                let date_folder =
                                    Path::new(path).strip_prefix(&generated).is_ok_and(|p| {
                                        let mut parts = p.components();
                                        let first =
                                            parts.next().map(|v| v.as_os_str().to_string_lossy());
                                        first.is_some_and(|q| {
                                            q.len() == 10
                                                && chrono::NaiveDate::parse_from_str(&q, "%Y-%m-%d")
                                                    .is_ok()
                                        }) && parts.next().is_some()
                                    });
                                let temporary = date_folder
                                    || outputs
                                        .get(&id)
                                        .is_some_and(|output| key(output) == key(path))
                                    || (projectless.contains(&id)
                                        && Path::new(path).starts_with(&generated));
                                catalog.add(tool, path, label.clone(), time, temporary);
                            }
                            if let Some(output) = outputs.get(&id) {
                                catalog.add(tool, output, label, time, true);
                                if Path::new(output).is_dir() {
                                    let candidate = catalog
                                        .outputs
                                        .entry(key(output))
                                        .or_insert_with(|| Entry {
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
                "WorkBuddy" => {
                    let sql = "SELECT cwd, coalesce(nullif(trim(custom_title),''),title,''), updated_at, is_playground FROM sessions WHERE deleted_at IS NULL AND cwd IS NOT NULL";
                    if let Ok(mut q) = db.prepare(sql)
                        && let Ok(rows) = q.query_map([], |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, i64>(2)?,
                                r.get::<_, bool>(3).unwrap_or(false),
                            ))
                        })
                    {
                        for (path, label, time, temp) in rows.flatten() {
                            if let Some(path) = local_path(&path) {
                                catalog.add(tool, &path, label, time, temp);
                            }
                        }
                    }
                }
                "Antigravity" => {
                    let sql = "SELECT workspace_uris, coalesce(title,''), last_modified_time, coalesce(project_id,'') FROM conversation_summaries WHERE workspace_uris IS NOT NULL";
                    if let Ok(mut q) = db.prepare(sql)
                        && let Ok(rows) = q.query_map([], |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, String>(3)?,
                            ))
                        })
                    {
                        for (uris, label, time, project) in rows.flatten() {
                            let time = chrono::DateTime::parse_from_rfc3339(&time)
                                .map_or(0, |v| v.timestamp_millis());
                            if let Ok(uris) = serde_json::from_str::<Vec<String>>(&uris) {
                                for path in uris.iter().filter_map(|u| uri_path(u)) {
                                    catalog.add(
                                        tool,
                                        &path,
                                        label.clone(),
                                        time,
                                        project.is_empty(),
                                    );
                                }
                            }
                        }
                    }
                }
                _ => (),
            }
        }
        catalog
    }

    fn add(&mut self, tool: &str, path: &str, label: String, time: i64, temporary: bool) {
        let index = (tool.into(), key(path));
        let name = title(label);
        let entry = self.sessions.entry(index).or_insert((
            i64::MIN,
            Details {
                temporary,
                ..Default::default()
            },
        ));
        // Use the latest readable title, while preserving evidence that the
        // same directory is also shared by a regular session.
        if time >= entry.0 && name.is_some() {
            entry.0 = time;
            entry.1.name = name;
        }
        entry.1.temporary &= temporary;
    }

    pub fn details(&self, entry: &Entry) -> Details {
        let index = (entry.tool.clone(), key(&entry.path));
        let found = self.sessions.get(&index).map(|(_, detail)| detail);
        let official = self.projects.get(&index);
        Details {
            project: official.is_some(),
            name: official
                .cloned()
                .flatten()
                .or_else(|| found.and_then(|d| d.name.clone())),
            temporary: official.is_none() && found.map_or(entry.playground, |d| d.temporary),
        }
    }

    pub fn output_entries(&self) -> impl Iterator<Item = Entry> + '_ {
        self.outputs.values().cloned()
    }
}

/// A cheap, bounded metadata check. Only a complete traversal may call a
/// directory empty. A zero-length file still counts as a file.
pub fn is_empty(path: &Path) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    let mut budget = 2048usize;
    let mut dirs = vec![path.to_owned()];
    while let Some(path) = dirs.pop() {
        let Ok(entries) = fs::read_dir(path) else {
            return false;
        };
        for entry in entries {
            if budget == 0 {
                return false;
            }
            budget -= 1;
            let Ok(entry) = entry else { return false };
            let Ok(kind) = entry.file_type() else {
                return false;
            };
            if kind.is_file() || kind.is_symlink() {
                return false;
            }
            if kind.is_dir() {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if entry
                        .metadata()
                        .map_or(true, |m| m.file_attributes() & 0x400 != 0)
                    {
                        return false;
                    }
                }
                dirs.push(entry.path());
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directories_without_files_are_empty_but_zero_byte_files_count() {
        let root = tempfile::tempdir().unwrap();
        let child = root.path().join("child");
        fs::create_dir(&child).unwrap();
        assert!(is_empty(root.path()));
        let file = child.join("empty-file");
        assert!(!is_empty(&file));
        fs::write(&file, []).unwrap();
        assert!(!is_empty(root.path()));
    }

    #[test]
    fn project_name_beats_session_title_and_temporary_status() {
        let path = "sample";
        let entry = Entry {
            tool: "Codex".into(),
            path: path.into(),
            time: None,
            playground: false,
        };
        let mut catalog = Catalog::default();
        catalog.add("Codex", path, "Conversation name".into(), 1, true);
        assert!(catalog.details(&entry).temporary);
        catalog
            .projects
            .insert(("Codex".into(), key(path)), Some("Project name".into()));
        let details = catalog.details(&entry);
        assert!(!details.temporary);
        assert_eq!(details.name.as_deref(), Some("Project name"));
    }
}
