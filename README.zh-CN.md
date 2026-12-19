# AgentTree

[English](README.md) · 简体中文

AgentTree 面向在 Windows 上交替使用多款 AI 编程工具的人，帮你找回最近工作的目录，查清哪些项目占用了更多磁盘空间。

**核心功能本地运行，不上传遥测数据。** 会话库只读，手动检查更新时会请求 GitHub 的公开版本信息。目录关联不能证明某个 AI 修改了文件。

![AgentTree 工作目录与空间分布示例](docs/home-zh-CN.png)

## 下载安装

从 [GitHub Releases](https://github.com/996007-hou/AgentTree/releases/latest) 下载 Windows x64 安装包及对应的 SHA-256 文件。预览版暂未签名，请用 PowerShell 核对校验值再安装。主分支可能包含尚未发布的功能。

~~~powershell
Get-FileHash .\AgentTree-*-x64-setup.exe -Algorithm SHA256
~~~

## 三步上手

1. 首次打开时预览本机检测到的目录，之后可点「导入历史」。
2. 勾选需要的目录，点击「导入所选」。原文件留在原处。
3. 按工具和盘符浏览，打开「空间分析」比较占用，按 F5 更新统计。

## 支持的工具

- Codex、WorkBuddy、Antigravity 支持历史导入和可选的自动登记。
- [实验性导入](docs/adapters.md)支持 Claude Code 会话，以及 Cursor 和 VS Code 打开的本地单文件夹。

[使用指南](docs/usage.md) · [统计口径](docs/statistics.md) · [隐私](docs/privacy.md) · [命令行](docs/cli.md) · [构建](docs/build.md) · [MIT](LICENSE)
