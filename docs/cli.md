# 命令行

```powershell
cargo build --release --locked
$app = ".\target\release\agenttree.exe"
& $app preview
```

默认预览直接读取受支持工具的本地历史，不保存索引。预览包括已隐藏的来源路径。确认要保存后再运行以下命令。

| 命令 | 行为 |
| --- | --- |
| `& $app register Codex` | 将当前工作目录登记到 Codex，已隐藏的关联保持隐藏 |
| `& $app import` | 导入历史并显示已保存的关联，按最近会话排序 |
| `& $app list` | 只查看本地索引 |
| `& $app watch` | 每 5 秒检查数据源，只重读有变化的库，关联或会话时间变化时输出列表，Ctrl+C 退出 |
| `& $app remove Codex "D:\Projects\Demo"` | 隐藏该工具的引用，以后导入时保持隐藏 |
| `& $app add Codex "D:\Projects\Demo"` | 添加或恢复已有目录的引用 |

工具名可换成 Antigravity、WorkBuddy、"Claude Code"、Cursor 或 "VS Code"。含空格的名称要加引号。后三款仅支持按需导入和直接登记，不参加 watch 轮询。索引默认位于 `%LOCALAPPDATA%\AgentTree\index.sqlite`，可用 `AGENTTREE_HOME` 指定独立目录。索引保留路径和隐藏状态，移除引用不会擦除索引中的记录。请勿公开索引或未脱敏的命令输出。

当前按本地绝对路径合并，Windows 路径忽略大小写。跳过网络 URI、UNC 路径和已删除的 WorkBuddy 会话。历史采用追加合并，源记录消失时已导入的关联会保留。最近会话时间取自工具数据库，实际发现时间受工具写入和轮询间隔影响。数据库不兼容时会输出警告，其他来源可继续工作。

### 监测范围

`watch` 通过 SQLite 的 `PRAGMA data_version` 检查其他连接提交的变化。数据库内其他表的更新也可能触发重读。为了识别同路径替换的数据库，每约 60 秒重新连接并校验全部来源。数据源被锁定或结构不兼容时，程序保留现有索引，后续轮次自动重试，同一故障只提示一次。

只在输出列表时检查目录是否可用。单独移动目录或拔出移动硬盘不会触发会话更新，可用 `list` 重新查看状态。
