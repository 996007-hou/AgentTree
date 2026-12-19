use super::{Entry, key, open_source, sources};
use std::{
    collections::HashMap,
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
    pub(crate) projects: HashMap<(String, String), Option<String>>,
    sessions: HashMap<(String, String), (i64, Details)>,
    pub(crate) outputs: HashMap<String, Entry>,
}

pub(crate) fn title(value: String) -> Option<String> {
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
            crate::adapters::enrich(tool, &mut catalog, &db, &path, &generated);
        }
        catalog
    }

    pub(crate) fn add(
        &mut self,
        tool: &str,
        path: &str,
        label: String,
        time: i64,
        temporary: bool,
    ) {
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
