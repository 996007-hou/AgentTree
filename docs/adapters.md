# 导入来源与兼容性

适配器向索引提供工具、目录、最近活动时间和临时工作标记。缺少时间时显示「—」。同一路径可关联多个工具。预览时检查来源结构，单一来源不兼容不阻断其他来源。

| 来源 | 读取位置或字段 | 范围 |
| --- | --- | --- |
| Codex | threads.cwd，另读可用的项目表 | 导入和自动登记 |
| WorkBuddy | sessions.cwd | 导入和自动登记，忽略已删除会话 |
| Antigravity | workspace_uris | 导入和自动登记，仅本地路径 |
| Claude Code（实验性） | %USERPROFILE%\.claude\projects\*\*.jsonl | 按需读取 cwd 和 timestamp，跳过超过 4 MiB 的行 |
| Cursor（实验性） | %APPDATA%\Cursor\User\workspaceStorage\*\workspace.json | 按需读取本地 folder，无会话时间 |
| VS Code（实验性） | %APPDATA%\Code\User\workspaceStorage\*\workspace.json | 同 Cursor |

实验性来源只在预览、导入和检测时读取。已在 Windows 上用 Claude Code 2.1.345 的隔离会话、Cursor 3.34.8 的测试目录和 VS Code 本地工作区核对格式。Claude Code 测试使用本机模拟响应。编辑器记录只能说明打开过目录。暂不解析多根工作区或远程地址。

运行 cargo test --test adapters 复测[模拟样例](../tests/fixtures)。如遇格式变化，请使用适配请求模板提供版本号及最小虚构样例，保留字段类型，将路径替换为 X:\Demo。不要附上原始数据库、日志或对话正文。
