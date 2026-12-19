#![cfg(windows)]
use agenttree::{Result, diagnose, read};
use rusqlite::Connection;
#[test]
fn sqlite_formats_are_independent_and_read_only() -> Result<()> {
    let root = tempfile::tempdir()?;
    for (tool, sql, folder, temporary) in [
        ("Codex", include_str!("fixtures/codex.sql"), "Alpha", false),
        (
            "WorkBuddy",
            include_str!("fixtures/workbuddy.sql"),
            "Beta",
            true,
        ),
        (
            "Antigravity",
            include_str!("fixtures/antigravity.sql"),
            "Space Test",
            false,
        ),
    ] {
        let path = root.path().join(tool);
        let db = Connection::open(&path)?;
        db.execute_batch(sql)?;
        let before = std::fs::read(&path)?;
        let data = read(tool, &path)?;
        assert_eq!(data.len(), 1);
        assert_eq!(data[0].tool, tool);
        assert_eq!(data[0].time, Some(1_700_000_000_000));
        assert_eq!(data[0].playground, temporary);
        assert_eq!(data[0].path, format!(r"X:\Demo\{folder}"));
        assert_eq!(before, std::fs::read(&path)?);
        let drift = root.path().join(format!("{tool}.old"));
        Connection::open(&drift)?.execute_batch("CREATE TABLE threads(cwd TEXT); CREATE TABLE sessions(cwd TEXT); CREATE TABLE conversation_summaries(workspace_uris TEXT)")?;
        let result = diagnose(&[(tool, drift), (tool, path)]);
        let row = result
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["tool"] == tool)
            .unwrap();
        assert_eq!(row["unsupported"], 1);
        assert_eq!(row["dirs"], 1);
    }
    Ok(())
}

#[test]
fn workspace_preview_reads_only_local_single_folders() -> Result<()> {
    let root = tempfile::tempdir()?;
    let dir = root.path().join("Code/User/workspaceStorage/opaque");
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("workspace.json");
    std::fs::write(&file, include_bytes!("fixtures/workspace.json"))?;
    let sources = agenttree::preview_sources(root.path(), None, Some(root.path()));
    assert_eq!(sources, vec![("VS Code", file.clone())]);
    let entries = read("VS Code", &file)?;
    assert_eq!(entries[0].path, r"X:\Demo\Sample Space");
    assert_eq!(entries[0].time, None);
    for data in [
        r#"{"folder":"file://server/share"}"#,
        r#"{"folder":"vscode-remote://ssh-remote/project"}"#,
        r#"{"folder":"file:///X:/"}"#,
    ] {
        std::fs::write(&file, data)?;
        assert!(read("VS Code", &file)?.is_empty());
    }
    std::fs::write(&file, "{}")?;
    assert!(agenttree::unsupported(
        &*read("VS Code", &file).unwrap_err()
    ));
    Ok(())
}

#[test]
fn cursor_encoded_drive_letter() -> Result<()> {
    let root = tempfile::tempdir()?;
    let dir = root.path().join("Cursor/User/workspaceStorage/example");
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("workspace.json");
    std::fs::write(&file, include_bytes!("fixtures/cursor.json"))?;
    let sources = agenttree::preview_sources(root.path(), None, Some(root.path()));
    assert_eq!(sources, vec![("Cursor", file.clone())]);
    let entries = read("Cursor", &file)?;
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].path.to_lowercase(), r"x:\demo\sample space");
    Ok(())
}

#[test]
fn claude_uses_metadata_not_the_project_slug() -> Result<()> {
    let root = tempfile::tempdir()?;
    let dir = root.path().join(".claude/projects/cannot-infer");
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("example.jsonl");
    std::fs::write(&file, include_bytes!("fixtures/claude.jsonl"))?;
    let sources = agenttree::preview_sources(root.path(), None, None);
    assert_eq!(sources, vec![("Claude Code", file.clone())]);
    let entries = read("Claude Code", &file)?;
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].path, r"X:\Demo\A-B");
    assert_eq!(entries[0].time, Some(1704067202999));
    std::fs::write(&file, "{\"unknown\":true}\n")?;
    assert!(agenttree::unsupported(
        &*read("Claude Code", &file).unwrap_err()
    ));
    Ok(())
}
