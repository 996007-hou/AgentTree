#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod git;
mod resident;
mod updates;
use agenttree::{Result, index, key, list};
use serde_json::{Value, json};
use std::sync::Mutex;
use tauri::Manager;
static PREVIEW: Mutex<Vec<agenttree::Entry>> = Mutex::new(Vec::new());
static USAGE: std::sync::LazyLock<Mutex<agenttree::usage::Cache>> =
    std::sync::LazyLock::new(Default::default);
static ALL: std::sync::LazyLock<Mutex<agenttree::usage::Cache>> =
    std::sync::LazyLock::new(|| Mutex::new(agenttree::usage::Cache::tracking()));
// Keep the last complete response when a window is recreated from the tray.
static LATEST: Mutex<Value> = Mutex::new(Value::Null);
static DISKS: std::sync::LazyLock<Mutex<agenttree::disks::Sampler>> =
    std::sync::LazyLock::new(Default::default);
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn checked(path: &Path) -> Result<PathBuf> {
    let canonical = path.canonicalize()?;
    for e in list(&index()?)? {
        let root = Path::new(&e.path);
        if path.starts_with(root) && root.canonicalize().is_ok_and(|r| canonical.starts_with(r)) {
            return Ok(path.to_owned());
        }
    }
    Err("路径超出已登记的工作目录，请先添加目录".into())
}

fn items(dir: &Path) -> Result<Value> {
    let mut items = Vec::new();
    let mut skipped = 0;
    for entry in fs::read_dir(dir)? {
        let Ok(entry) = entry else {
            skipped += 1;
            continue;
        };
        let Ok(name) = entry.file_name().into_string() else {
            skipped += 1;
            continue;
        };
        let p = entry.path();
        let meta = entry.metadata().ok();
        let time = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).timestamp_millis());
        items.push(
            json!({"name":name,"path":p,"dir":p.is_dir(),"time":time,"bytes":meta.map(|m|m.len())}),
        );
    }
    Ok(json!({"items":items,"skipped":skipped}))
}

// The UI groups recent timestamps by local day and tool/root. Do not persist session data.
fn recent_times() -> std::collections::HashMap<(String, String), Vec<i64>> {
    let mut times = std::collections::HashMap::<_, Vec<i64>>::new();
    let Some(home) = env::var_os("USERPROFILE") else {
        return times;
    };
    let now = chrono::Utc::now().timestamp_millis();
    for (tool, file) in agenttree::sources(
        Path::new(&home),
        env::var_os("CODEX_HOME")
            .filter(|v| !v.is_empty())
            .map(Into::into),
    ) {
        if let Ok(rows) = agenttree::read(tool, &file) {
            for row in rows {
                if let Some(t) = row.time
                    && (now - 8 * 86400000..=now).contains(&t)
                {
                    times.entry((row.tool, key(&row.path))).or_default().push(t);
                }
            }
        }
    }
    times
}

fn run(action: &str, tool: &str, path: &str) -> Result<Value> {
    if action == "profileFiles" {
        let cache = ALL.lock().map_err(|_| "请重启以恢复统计")?;
        let mut result = cache
            .profile_files(Path::new(path), tool)
            .ok_or("请按 F5 更新项目统计")?;
        let latest = LATEST.lock().map_err(|_| "请重启以恢复统计")?;
        result["sampledAt"] = latest["sampledAt"].clone();
        return Ok(result);
    }
    let mut db = index()?;
    match action {
        "backupList" => agenttree::backup::list(),
        "backupCreate" => agenttree::backup::make(&db, path),
        "backupRestore" => {
            agenttree::backup::queue(path)?;
            Ok(Value::Null)
        }
        "saveUiState" => {
            agenttree::backup::save_ui(&db, path)?;
            Ok(Value::Null)
        }
        "restoredUiState" => agenttree::backup::restored_ui(&db),
        "ackRestoredUi" => {
            agenttree::backup::acknowledge(&db)?;
            Ok(Value::Null)
        }
        "checkUpdate" => updates::check(),
        "openRelease" => updates::open_release(),
        "wholeDiskLatest" => agenttree::whole_disk::latest(&db),
        "wholeDiskCompare" => agenttree::whole_disk::compare(&db, tool, path),
        "wholeDiskFiles" => agenttree::whole_disk::files(&db, path),
        "wholeDiskOpen" => {
            let folder = agenttree::whole_disk::recorded_folder(&db, path)?;
            Command::new(
                PathBuf::from(env::var_os("SystemRoot").ok_or("无法定位 Windows")?)
                    .join("explorer.exe"),
            )
            .arg(folder)
            .spawn()?;
            Ok(Value::Null)
        }
        "wholeDiskScan" => agenttree::whole_disk::scan(&mut db),
        "wholeDiskProgress" => Ok(agenttree::whole_disk::progress()),
        "wholeDiskCancel" => {
            agenttree::whole_disk::cancel();
            Ok(Value::Null)
        }
        "pressure" => agenttree::pressure::inspect(&db, path),
        "diskTrend" => sample_disk_trend(&mut db),
        "folderStats" if path.len() <= 2 => Err("需要已登记目录中的路径".into()),
        "overview" | "rescan" | "folderStats" => {
            let global = path.is_empty() && tool.is_empty();
            let children = path.len() > 2;
            let paths = if children {
                vec![checked(Path::new(path))?]
            } else {
                let mut unique = HashSet::new();
                let catalog = (!tool.is_empty()).then(load_catalog).unwrap_or_default();
                let (selected_tool, temporary) = tool
                    .strip_suffix(":temporary")
                    .map_or((tool, false), |base| (base, true));
                list(&db)?
                    .into_iter()
                    .filter(|e| {
                        tool.is_empty()
                            || (e.tool == selected_tool
                                && catalog.details(e).temporary == temporary)
                    })
                    .filter(|e| {
                        path.is_empty()
                            || e.path
                                .get(..2)
                                .is_some_and(|d| d.eq_ignore_ascii_case(path))
                    })
                    .filter(|e| unique.insert(key(&e.path)))
                    .map(|e| PathBuf::from(e.path))
                    .collect()
            };
            let mut cache = (if global { &ALL } else { &USAGE })
                .lock()
                .map_err(|_| "请重启以恢复统计")?;
            if global && action == "overview" {
                let latest = LATEST.lock().unwrap();
                let current: HashSet<_> = paths.iter().map(|p| key(&p.to_string_lossy())).collect();
                let cached = latest["items"].as_array().map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item["path"].as_str().map(key))
                        .collect::<HashSet<_>>()
                });
                if cached.as_ref() == Some(&current) {
                    return Ok(latest.clone());
                }
            }
            let mut report = if global {
                cache.scan_registered(&db, &paths)?
            } else {
                cache.poll(&paths, children, true).ok_or("未取得目录统计")?
            };
            let now = chrono::Utc::now().timestamp_millis();
            report["sampledAt"] = json!(now);
            if global {
                report["history"] = agenttree::history::capture(&mut db, &report, now)?;
                resident::sampled(&report);
                if let Ok(mut disks) = DISKS.lock() {
                    disks.update(&report);
                    // Capacity reporting does not block directory results on failure.
                    if let Ok(data) = disks.sample(&mut db, true) {
                        report["diskReport"] = data;
                    }
                }
                *LATEST.lock().unwrap() = report.clone();
            }
            Ok(report)
        }
        "list" => {
            let catalog = load_catalog();
            let mut empty = std::collections::HashMap::new();
            let registered = list(&db)?;
            let mut times = if registered.is_empty() {
                Default::default()
            } else {
                recent_times()
            };
            let entries = registered.into_iter().filter_map(|e| {
                let path = Path::new(&e.path);
                let available = path.is_dir();
                if available && *empty.entry(key(&e.path)).or_insert_with(|| agenttree::catalog::is_empty(path)) {
                    return None;
                }
                let details = catalog.details(&e);
                let recent=times.remove(&(e.tool.clone(),key(&e.path))).unwrap_or_default();
                Some(json!({"recent":recent,"path":e.path,"tool":e.tool,"time":e.time,"name":details.name,"temporary":details.temporary,"available":available}))
            }).collect::<Vec<_>>();
            Ok(json!(entries))
        }
        "registerCommand" if !agenttree::TOOLS.contains(&tool) => Err("不支持的工具".into()),
        "registerCommand" => Ok(json!(format!(
            "$p = Start-Process -FilePath '{}' -ArgumentList 'register','\"{}\"' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -Wait -PassThru; if ($p.ExitCode -ne 0) {{ throw '登记失败。请检查索引写入权限，或在 AgentTree 中手动添加目录。' }}; Write-Output ('已登记 ' + (Get-Location).Path)",
            env::current_exe()?
                .display()
                .to_string()
                .replace('\'', "''"),
            tool
        ))),
        "pick" => Ok(json!(
            rfd::FileDialog::new()
                .set_title("选择工作目录")
                .pick_folder()
        )),
        "add" | "remove" => {
            agenttree::edit(&db, tool, path, action == "add")?;
            Ok(Value::Null)
        }
        "import" => {
            let selected: HashSet<(String, String)> = serde_json::from_str(path)?;
            let mut preview = PREVIEW.lock().map_err(|_| "请重新预览")?;
            let entries: Vec<_> = preview
                .iter()
                .filter(|e| selected.contains(&(e.tool.clone(), e.path.clone())))
                .cloned()
                .collect();
            if entries.is_empty() || entries.len() != selected.len() {
                return Err("所选条目已失效，请关闭后重新预览。".into());
            }
            agenttree::import(&mut db, &entries)?;
            let visible = list(&db)?;
            let count = visible
                .iter()
                .filter(|e| selected.contains(&(e.tool.clone(), e.path.clone())))
                .count();
            let roots = visible
                .iter()
                .map(|e| key(&e.path))
                .collect::<HashSet<_>>()
                .len();
            let catalog = load_catalog();
            let mut imported = std::collections::HashMap::new();
            for e in visible
                .iter()
                .filter(|e| selected.contains(&(e.tool.clone(), e.path.clone())))
            {
                *imported.entry(key(&e.path)).or_insert(true) &= catalog.details(e).temporary;
            }
            let temporary = imported.values().filter(|v| **v).count();
            let projects = imported.len() - temporary;
            preview.clear();
            Ok(
                json!({"visible":count,"roots":roots,"projects":projects,"temporary":temporary,"merged":count-imported.len()}),
            )
        }
        "preview" | "diagnose" => {
            let home = env::var_os("USERPROFILE").ok_or("无法定位用户目录")?;
            let files = agenttree::preview_sources(
                Path::new(&home),
                env::var_os("CODEX_HOME")
                    .filter(|v| !v.is_empty())
                    .map(Into::into),
                env::var_os("APPDATA").as_deref().map(Path::new),
            );
            if action == "diagnose" {
                return Ok(agenttree::diagnose(&files));
            }
            let mut errors = vec![];
            let mut seen = HashSet::new();
            for row in db
                .prepare("SELECT tool,k FROM links")?
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            {
                seen.insert(row?);
            }
            let catalog = load_catalog();
            let projects = sidebar_projects().unwrap_or_default();
            let project_keys: HashSet<_> = projects.iter().map(|e| key(&e.path)).collect();
            let mut entries = projects;
            entries.extend(catalog.output_entries());
            for (source, file) in files {
                match agenttree::read(source, &file) {
                    Ok(rows) => entries.extend(rows),
                    Err(e) if agenttree::unsupported(&*e) => {
                        errors.push(format!("{source} 该版本暂不支持"))
                    }
                    Err(_) => errors.push(format!("{source} 暂时无法读取")),
                }
            }
            errors.sort();
            errors.dedup();
            entries.sort_by_key(|e| std::cmp::Reverse(e.time));
            let mut candidates_seen = HashSet::new();
            let mut duplicates = 0;
            entries.retain(|e| {
                let k = (e.tool.clone(), key(&e.path));
                if !candidates_seen.insert(k.clone()) {
                    duplicates += 1;
                    return false;
                }
                !seen.contains(&k)
            });
            let mut empty = std::collections::HashMap::new();
            let before = entries.len();
            entries.retain(|e| {
                !*empty
                    .entry(key(&e.path))
                    .or_insert_with(|| agenttree::catalog::is_empty(Path::new(&e.path)))
            });
            let hidden_empty = before - entries.len();
            let candidates = entries
                .iter()
                .map(|e| {
                    let details = catalog.details(e);
                    json!({"path":e.path,"tool":e.tool,"name":details.name,"temporary":details.temporary,"project":e.tool=="Codex"&&project_keys.contains(&key(&e.path))})
                })
                .collect::<Vec<_>>();
            *PREVIEW.lock().map_err(|_| "请重新预览")? = entries;
            Ok(
                json!({"items":candidates,"errors":errors,"hiddenEmpty":hidden_empty,"duplicates":duplicates}),
            )
        }
        "git" => git::view(&checked(Path::new(path))?, tool),
        "browse" => items(&checked(Path::new(path))?),
        "open" | "locate" => {
            let p = checked(Path::new(path))?;
            let mut cmd = Command::new(
                PathBuf::from(env::var_os("SystemRoot").ok_or("找不到资源管理器")?)
                    .join("explorer.exe"),
            );
            if action == "locate" {
                cmd.arg("/select,");
            }
            cmd.arg(p).spawn()?;
            Ok(Value::Null)
        }
        _ => Err("不支持的操作".into()),
    }
}

fn sample_disk_trend(db: &mut rusqlite::Connection) -> Result<Value> {
    DISKS
        .lock()
        .map_err(|_| "无法读取磁盘趋势")?
        .sample(db, false)
}

#[tauri::command]
async fn explorer(
    app: tauri::AppHandle,
    action: String,
    tool: String,
    path: String,
) -> std::result::Result<Value, String> {
    match action.as_str() {
        "preferences" | "savePreferences" => {
            return resident::settings((action == "savePreferences").then_some(path.as_str()))
                .map_err(|e| e.to_string());
        }
        "progress" => return Ok(agenttree::usage::progress()),
        "status" => return Ok(resident::status()),
        "park" => {
            let window = app.get_webview_window("main").ok_or("找不到主窗口")?;
            resident::set_parked(true);
            if let Err(e) = window.destroy() {
                resident::set_parked(false);
                return Err(e.to_string());
            }
            return Ok(Value::Null);
        }
        "quit" => {
            app.exit(0);
            return Ok(Value::Null);
        }
        _ => (),
    }
    tauri::async_runtime::spawn_blocking(move || {
        run(&action, &tool, &path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn startup_error(message: &str) -> ! {
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("AgentTree 无法启动")
        .set_description(message)
        .show();
    std::process::exit(1)
}

fn load_catalog() -> agenttree::catalog::Catalog {
    let Some(home) = env::var_os("USERPROFILE") else {
        return Default::default();
    };
    agenttree::catalog::Catalog::load(
        Path::new(&home),
        env::var_os("CODEX_HOME")
            .filter(|v| !v.is_empty())
            .map(Into::into),
    )
}

fn sidebar_projects() -> Result<Vec<agenttree::Entry>> {
    let home = env::var_os("USERPROFILE").ok_or("无法定位用户目录")?;
    agenttree::codex_projects(
        Path::new(&home),
        env::var_os("CODEX_HOME")
            .filter(|v| !v.is_empty())
            .map(Into::into),
    )
}

fn main() {
    let args: Vec<_> = env::args().collect();
    if args.get(1).is_some_and(|s| s == "--backup-before-upgrade") {
        std::process::exit(
            if agenttree::backup::before_upgrade(env!("CARGO_PKG_VERSION")).is_ok() {
                0
            } else {
                1
            },
        );
    }
    if args.get(1).is_some_and(|s| s == "import-codex-projects") {
        let result =
            sidebar_projects().and_then(|entries| agenttree::import(&mut index()?, &entries));
        if result.is_err() {
            std::process::exit(1)
        }
        return;
    }
    if args.get(1).is_some_and(|s| s == "register") {
        if args.len() != 3 || agenttree::register(&args[2]).is_err() {
            std::process::exit(1)
        }
        return;
    }
    if tauri::webview_version().is_err() {
        startup_error(
            "未检测到可用的 Microsoft Edge WebView2 运行时。请从微软官网下载或修复 WebView2 Evergreen 运行时，再重新打开 AgentTree。工作目录无需重新添加。",
        )
    }
    let mut context = tauri::generate_context!();
    if args.get(1).is_some_and(|a| a == "--tray") {
        resident::set_parked(true);
        context.config_mut().app.windows[0].create = false;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            resident::show(app)
        }))
        .setup(resident::install)
        .on_window_event(|_, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                resident::on_close()
            }
        })
        .invoke_handler(tauri::generate_handler![explorer])
        .build(context)
        .unwrap_or_else(|e| {
            startup_error(&format!(
                "请检查本地索引目录的访问权限，并确认 WebView2 运行正常。\n\n错误详情\n{e}"
            ))
        })
        .run(|_, event| {
            if let tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } = event
                && resident::parked()
            {
                api.prevent_exit()
            }
        });
}
