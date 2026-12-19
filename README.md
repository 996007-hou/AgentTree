# AgentTree

English · [简体中文](README.zh-CN.md)

AgentTree helps Windows users who switch between AI coding tools find recent work folders and see which ones are taking up disk space.

**Local data.** AgentTree reads session databases in read-only mode, works offline and sends no telemetry. The optional update check requests public release information from GitHub. A tool association does not identify who changed a file. For English, open ⚙ → 常规设置 → Language / 中文, select English and click 保存.

![AgentTree showing example projects and disk usage](docs/home-en.png)

## Install

Download the Windows x64 installer and matching SHA-256 file from [Releases](https://github.com/996007-hou/AgentTree/releases/latest). Preview builds are unsigned. Compare the checksum with PowerShell before running the installer. The source branch may include changes newer than the latest release.

~~~powershell
Get-FileHash .\AgentTree-*-x64-setup.exe -Algorithm SHA256
~~~

## Get started

1. Review the detected folders at first launch or select **导入历史** (Import history).
2. Check the folders you want and select **导入所选** (Import selected). Files stay in place.
3. Browse by tool and drive, then open **空间分析** (Storage) to compare usage. Press F5 for a new reading.

## Tools

- Codex, WorkBuddy and Antigravity support history import and optional automatic registration.
- [Experimental](docs/adapters.md) imports include Claude Code sessions and local single-folder workspaces from Cursor and VS Code.

[Guide](docs/usage.md) · [Statistics](docs/statistics.md) · [Privacy](docs/privacy.md) · [CLI](docs/cli.md) · [Build](docs/build.md) · [MIT](LICENSE)
