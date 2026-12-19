# 构建与验证

**安装版**　在 Windows x64 上运行 `AgentTree-<版本号>-x64-setup.exe`。程序默认安装到当前用户的 `%LOCALAPPDATA%\Programs\AgentTree`，可从开始菜单启动。安装目录包含 `AgentTree-LICENSE.txt`。当前预览包未签名。

**启动故障**　如果启动时提示未检测到 WebView2，请安装或修复 Microsoft Edge WebView2 Evergreen 运行时再重试，无需重新添加目录。程序正常启动后，可在「设置与帮助 → 工具检测」查看运行时版本。

**升级和卸载**　先从托盘完全退出。升级时运行新版安装程序。要卸载，请在 Windows「设置 → 应用 → 安装的应用」中选择 AgentTree。工作目录和本地索引都会保留。

**本地构建**　准备 Rust 稳定工具链、Visual Studio C++ 构建工具和 WebView2 运行时，在仓库根目录打开 PowerShell。

```powershell
cargo build --release --locked --manifest-path desktop/Cargo.toml
& .\desktop\target\release\agenttree-desktop.exe
```

首次打开且索引为空时，先预览本机目录。缺少项目时，点击「更多 → 让 AI 登记」，选择工具并复制命令，让 AI 在目标工作目录执行一次。命令只登记当前目录，不会修改 AI 配置或安装钩子。换目录时需再次登记。已移除的目录需要用户通过「添加目录」恢复。也可点「导入历史」预览并导入新增关联。

## 构建安装包

在 Windows x64 MSVC 环境中准备 NSIS 3.x（本地使用 3.11），将 `makensis.exe` 所在目录加入 PATH，或通过 `-MakeNsis` 指定其路径。GitHub Actions 使用 Windows Server 2022 镜像自带的 NSIS。运行 [打包脚本](../desktop/installer/package.ps1) 生成安装包及 SHA-256 校验文件，输出在 `desktop/target/release/bundle`。另有 [隔离安装测试](../desktop/installer/smoke.ps1)，跳过开始菜单及注册表写入。

## 项目状态

核心程序使用 Rust 与 SQLite。桌面版使用 Tauri 2 和本地 HTML、CSS、JavaScript，无需 Node.js 即可构建。运行 `cargo test --locked` 执行核心隔离测试。第三方依赖遵循各自许可证。欢迎通过 Issues 反馈使用场景，请先隐去私人路径、账号和会话信息。

在仓库根目录执行命令。版本标签必须和桌面版本一致。Windows 工作流运行核心测试、前端测试以及独立安装和卸载检查。维护者推送版本标签后，构建成功才会上传安装程序和 SHA-256 文件，并公开发布。平时每积累五个桌面版本同步源码，明确要求立即上传时可运行 `./scripts/sync-updates.ps1 -PublishNow`。校验值可以检测文件是否变化，不能代替发行者签名。

## 桌面界面回归

在装有 Edge 和 Node.js 22 的 Windows 测试环境执行以下命令。测试使用虚构目录和模拟的 Tauri 接口，不读取本机索引。

~~~powershell
npm install --no-save --no-package-lock --ignore-scripts playwright-core@1.66.0
node --test tests/workspace.cjs tests/desktop.cjs
~~~
