use agenttree::Result;
use serde_json::{Value, json};
use std::{os::windows::process::CommandExt, path::PathBuf, process::Command};

const RELEASE: &str = "https://github.com/996007-hou/AgentTree/releases/latest";
const API: &str = "https://api.github.com/repos/996007-hou/AgentTree/releases/latest";
fn version(tag: &str) -> Option<[u32; 3]> {
    let parts: Vec<_> = tag
        .trim_start_matches('v')
        .split('.')
        .map(str::parse::<u32>)
        .collect::<std::result::Result<_, _>>()
        .ok()?;
    parts.try_into().ok()
}
fn system_exe(name: &str) -> Result<PathBuf> {
    Ok(
        PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位 Windows")?)
            .join("System32")
            .join(name),
    )
}
pub fn check() -> Result<Value> {
    let output = Command::new(system_exe("curl.exe")?)
        .creation_flags(0x08000000)
        .args([
            "--disable",
            "--fail",
            "--silent",
            "--show-error",
            "--connect-timeout",
            "8",
            "--max-time",
            "15",
            "--max-filesize",
            "1048576",
            "--proto",
            "=https",
            "--header",
            "Accept: application/vnd.github+json",
            "--user-agent",
            "AgentTree update check",
            API,
        ])
        .output()?;
    if !output.status.success() {
        return Err("无法连接 GitHub，请稍后重试".into());
    }
    let release: Value = serde_json::from_slice(&output.stdout)?;
    let latest = release["tag_name"].as_str().ok_or("版本信息无效")?;
    let new = version(latest).ok_or("版本信息无效")?;
    let current = env!("CARGO_PKG_VERSION");
    let available = new > version(current).ok_or("当前版本无效")?;
    Ok(
        json!({"current":current,"latest":latest,"available":available,"notes":release["body"].as_str().unwrap_or("").chars().take(4000).collect::<String>()}),
    )
}
pub fn open_release() -> Result<Value> {
    let explorer = PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位 Windows")?)
        .join("explorer.exe");
    Command::new(explorer).arg(RELEASE).spawn()?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn numeric_versions() {
        assert!(version("v0.10.0") > version("0.9.9"));
        assert!(version("v1.0.0-beta").is_none());
    }
}
