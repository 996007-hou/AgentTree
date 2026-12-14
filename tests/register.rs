use std::process::Command;
use tempfile::tempdir;

#[test]
fn registration_respects_user_removal() {
    let home = tempdir().unwrap();
    let project = home.path().join("demo");
    std::fs::create_dir(&project).unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_agenttree"))
            .current_dir(&project)
            .env("AGENTTREE_HOME", home.path())
            .args(args)
            .output()
            .unwrap()
    };
    for tool in ["Codex", "WorkBuddy", "Codex"] {
        assert!(run(&["register", tool]).status.success());
    }
    let list = || String::from_utf8(run(&["list"]).stdout).unwrap();
    assert_eq!(list().matches("demo").count(), 2);
    assert!(
        run(&["remove", "Codex", project.to_str().unwrap()])
            .status
            .success()
    );
    assert!(!run(&["register", "Codex"]).status.success());
    assert_eq!(list().matches("demo").count(), 1);
    assert!(project.is_dir());
}
