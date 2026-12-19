//! Read-only source formats. Required fields are independent of optional titles.
mod antigravity;
mod claude;
mod codex;
mod editor;
mod workbuddy;
use crate::{Entry, Result, catalog::Catalog, local_path};
pub use codex::codex_projects;
use rusqlite::Connection;
use std::path::Path;
#[derive(Debug)]
struct Unsupported;
impl std::fmt::Display for Unsupported {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("该版本暂不支持，请检查工具数据格式")
    }
}
impl std::error::Error for Unsupported {}
pub fn unsupported(e: &(dyn std::error::Error + 'static)) -> bool {
    e.is::<Unsupported>()
}
fn check(db: &Connection, table: &str, fields: &[&str]) -> Result<()> {
    let mut stmt = db.prepare("SELECT name FROM pragma_table_info(?1)")?;
    let columns = stmt
        .query_map([table], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !fields
        .iter()
        .all(|name| columns.iter().any(|c| c.eq_ignore_ascii_case(name)))
    {
        return Err(Unsupported.into());
    }
    Ok(())
}
pub(crate) fn query(tool: &str, db: &Connection) -> Result<Vec<Entry>> {
    match tool {
        "Codex" => codex::read(db),
        "WorkBuddy" => workbuddy::read(db),
        "Antigravity" => antigravity::read(db),
        _ => Err(Unsupported.into()),
    }
}
pub(crate) fn enrich(
    tool: &str,
    catalog: &mut Catalog,
    db: &Connection,
    path: &Path,
    generated: &Path,
) {
    match tool {
        "Codex" => codex::enrich(catalog, db, path, generated),
        "WorkBuddy" => workbuddy::enrich(catalog, db),
        "Antigravity" => antigravity::enrich(catalog, db),
        _ => (),
    }
}

pub(crate) fn read(tool: &str, path: &Path) -> Result<Vec<Entry>> {
    match tool {
        "Claude Code" => claude::read(path),
        "Cursor" | "VS Code" => editor::read(tool, path),
        _ => query(tool, &crate::open_source(path)?),
    }
}

// Experimental sources are previewed on demand only. Keep background polling SQLite-only.
pub fn preview_sources(
    home: &Path,
    custom: Option<std::path::PathBuf>,
    roaming: Option<&Path>,
) -> Vec<(&'static str, std::path::PathBuf)> {
    let mut files = crate::sources(home, custom);
    for folder in children(&home.join(".claude/projects")) {
        for file in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = file.path();
            if path.extension().is_some_and(|ext| ext == "jsonl") && regular(&path, false) {
                files.push(("Claude Code", path));
            }
        }
    }
    if let Some(root) = roaming {
        for (tool, product) in [("Cursor", "Cursor"), ("VS Code", "Code")] {
            let storage = root.join(product).join("User/workspaceStorage");
            for dir in children(&storage) {
                let file = dir.join("workspace.json");
                if regular(&file, false) {
                    files.push((tool, file));
                }
            }
        }
    }
    files
}
fn regular(path: &Path, dir: bool) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if dir { meta.is_dir() } else { meta.is_file() }
}
fn children(root: &Path) -> Vec<std::path::PathBuf> {
    if !regular(root, true) {
        return vec![];
    }
    std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| regular(p, true))
        .collect()
}
