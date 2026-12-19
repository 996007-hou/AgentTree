use agenttree::*;
use chrono::{DateTime, Local};
use rusqlite::Connection;
use std::{
    collections::HashSet,
    env,
    path::{Path, PathBuf},
    time::Duration,
};

const HELP: &str = "AgentTree 0.1.1 · AI 工作目录
  preview                  只读预览（默认，不保存）
  import                   合并历史记录到本机索引
  list                     查看已导入的目录
  watch                    每 5 秒检查数据库变化，Ctrl+C 退出
  register <工具>           登记当前目录，尊重已移除的引用
  add <工具> <绝对路径>     添加或恢复引用
  remove <工具> <绝对路径>  隐藏引用，保留原文件
工具：Codex / Antigravity / WorkBuddy / Claude Code / Cursor / VS Code";

fn discover(watch: bool) -> Result<Vec<(&'static str, PathBuf)>> {
    let home = env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .ok_or("找不到用户目录")?;
    let custom = env::var_os("CODEX_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    Ok(if watch {
        sources(Path::new(&home), custom)
    } else {
        preview_sources(
            Path::new(&home),
            custom,
            env::var_os("APPDATA").as_deref().map(Path::new),
        )
    })
}

fn display(entries: &[Entry]) {
    let mut unique = HashSet::new();
    println!("最近会话（本地时间）\t工具\t状态\t目录");
    for e in entries {
        unique.insert(key(&e.path));
        let time = e
            .time
            .and_then(DateTime::from_timestamp_millis)
            .map(|d| {
                d.with_timezone(&Local)
                    .format("%Y-%m-%d %H:%M:%S")
                    .to_string()
            })
            .unwrap_or("未知".into());
        let status = if Path::new(&e.path).is_dir() {
            "可用"
        } else {
            "不可用"
        };
        let kind = if e.playground { " [Playground]" } else { "" };
        println!("{time}\t{}{kind}\t{status}\t{}", e.tool, e.path);
    }
    for tool in TOOLS {
        println!(
            "{tool}：{} 个目录",
            entries.iter().filter(|e| e.tool == tool).count()
        );
    }
    println!("共 {} 条关联，{} 个不同路径", entries.len(), unique.len());
}

fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("preview");
    match (cmd, args.len()) {
        ("register", 2) => {
            register(&args[1])?;
            println!("当前目录已登记。");
            return Ok(());
        }
        ("help" | "-h" | "--help", 1) => {
            println!("{HELP}");
            return Ok(());
        }
        ("preview", 0..=1) | ("import" | "watch" | "list", 1) | ("add" | "remove", 3) => (),
        _ => return Err(HELP.into()),
    }
    let mut c = if cmd == "preview" {
        Connection::open_in_memory()?
    } else {
        index()?
    };
    init(&c)?;
    if matches!(cmd, "add" | "remove") {
        edit(&c, &args[1], &args[2], cmd == "add")?;
        println!("目录引用已更新，原文件保持不变。");
        return Ok(());
    }
    if cmd == "list" {
        display(&list(&c)?);
        return Ok(());
    }
    let mut monitor = monitor::Monitor::default();
    let mut empty = false;
    let mut previous = None;
    loop {
        let files = discover(cmd == "watch")?;
        if cmd != "watch" {
            for (tool, path) in &files {
                match read(tool, path) {
                    Ok(entries) => import(&mut c, &entries)?,
                    Err(e) => eprintln!("{tool} 导入失败：{e}"),
                }
            }
            display(&list(&c)?);
            break;
        }
        if !empty && files.is_empty() && list(&c)?.is_empty() {
            eprintln!("未找到支持的本地数据库。")
        }
        empty = files.is_empty();
        let report = monitor.poll(&mut c, &files)?;
        for message in report.notices {
            eprintln!("{message}");
        }
        if report.changed {
            let entries = list(&c)?;
            if previous.as_ref() != Some(&entries) {
                println!("检测时间 {}", Local::now().format("%H:%M:%S"));
                display(&entries);
                previous = Some(entries);
            }
        }
        std::thread::sleep(Duration::from_secs(5));
    }
    Ok(())
}
fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("AgentTree：{e}");
            std::process::ExitCode::FAILURE
        }
    }
}
