use agenttree::Result;
use serde_json::{Value, json};
use std::{
    io::Read,
    os::windows::process::CommandExt,
    path::{Component, Path},
    process::{Command, Stdio},
};

fn read(root: &Path, args: &[&str], limit: u64) -> Result<(String, bool)> {
    let mut child = Command::new("git.exe")
        .creation_flags(0x08000000)
        .current_dir(root)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--no-lazy-fetch",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "color.ui=false",
            "-c",
            "core.quotepath=false",
            "-c",
            "log.showSignature=false",
            "-c",
            "core.hooksPath=NUL",
        ])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动 Git，请检查是否已安装 Git for Windows。")?;
    let mut bytes = vec![];
    let result = child
        .stdout
        .take()
        .unwrap()
        .take(limit + 1)
        .read_to_end(&mut bytes);
    let clipped = bytes.len() > limit as usize;
    if clipped || result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    result?;
    if !clipped && !status.success() {
        return Err("Git 读取失败，请检查 Git 版本、仓库权限和本地记录。".into());
    }
    bytes.truncate(limit as usize);
    Ok((String::from_utf8_lossy(&bytes).into_owned(), clipped))
}

pub fn view(root: &Path, request: &str) -> Result<Value> {
    if !root.join(".git").exists() {
        return Err("此处没有 Git 记录。请选择包含 .git 的项目根目录。".into());
    }
    // Repository-local clean filters can execute external programs during status.
    let (config, large) = read(
        root,
        &["config", "--local", "--includes", "--name-only", "--list"],
        65536,
    )?;
    if large
        || config
            .lines()
            .any(|k| k.starts_with("filter.") || k == "core.worktree")
    {
        return Err("仓库配置了外部过滤器或独立工作区，暂不预览。".into());
    }
    if !request.is_empty() {
        let (kind, arg) = request.split_once(':').ok_or("无效的选择")?;
        let options = [
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=all",
            "--no-color",
        ];
        let mut args = vec![];
        match kind {
            "commit"
                if matches!(arg.len(), 40 | 64) && arg.bytes().all(|b| b.is_ascii_hexdigit()) =>
            {
                args.extend(["show", "--format="]);
                args.extend(options);
                args.extend([arg, "--"]);
            }
            "work" | "index"
                if !arg.is_empty()
                    && Path::new(arg)
                        .components()
                        .all(|c| matches!(c, Component::Normal(_))) =>
            {
                args.push("diff");
                args.extend(options);
                if kind == "index" {
                    args.push("--cached")
                }
                args.extend(["--", arg]);
            }
            _ => return Err("无效的选择".into()),
        }
        let (patch, clipped) = read(root, &args, 262144)?;
        return Ok(json!({"patch":patch,"clipped":clipped}));
    }
    let (status, large) = read(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--branch",
            "--untracked-files=normal",
            "--ignore-submodules=all",
        ],
        4194304,
    )?;
    if large {
        return Err("改动列表超过 4 MiB，暂无法显示。".into());
    }
    let mut lines = status.split_terminator('\0');
    let head = lines.next().unwrap_or_default().trim_start_matches("## ");
    let unborn = head.starts_with("No commits yet on ");
    let branch = head
        .trim_start_matches("No commits yet on ")
        .split("...")
        .next();
    let mut files = vec![];
    while let Some(line) = lines.next() {
        let code = line.get(..2).ok_or("无法读取文件状态")?;
        let path = line.get(3..).ok_or("无法读取路径")?;
        let from = if code.contains(['R', 'C']) {
            lines.next()
        } else {
            None
        };
        files.push(json!({"code":code,"path":path,"from":from}));
    }
    let mut history = vec![];
    if !unborn {
        let (log, large) = read(
            root,
            &["log", "-30", "--format=%H%x00%at%x00%an%x00%s", "--"],
            1048576,
        )?;
        if !large {
            for row in log.lines() {
                let fields: Vec<_> = row.splitn(4, '\0').collect();
                if let [id, time, author, title] = fields.as_slice() {
                    history.push(json!({"id":id,"time":time,"author":author,"title":title}));
                }
            }
        }
    }
    Ok(json!({"files":files,"history":history,"branch":branch}))
}
