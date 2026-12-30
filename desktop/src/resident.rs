use agenttree::{
    Result, index,
    preferences::{Preferences, growth},
};
use serde_json::{Value, json};
use std::{
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicBool, AtomicI64, Ordering::SeqCst},
    },
    thread,
    time::Duration,
};
use tauri::{
    AppHandle, Manager, WebviewWindowBuilder,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE},
};

static PREFS: LazyLock<Mutex<Preferences>> = LazyLock::new(Default::default);
static PARKED: AtomicBool = AtomicBool::new(false);
static DROP: Mutex<Option<(String, u64)>> = Mutex::new(None);
static ALERT: Mutex<Option<u64>> = Mutex::new(None);
static OPENING: AtomicBool = AtomicBool::new(false);
static SINCE: AtomicI64 = AtomicI64::new(0);
static DISCOVERY_REVISION: AtomicI64 = AtomicI64::new(0);
static DISCOVERY_ERROR: Mutex<Option<String>> = Mutex::new(None);

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
fn autostart(change: Option<bool>) -> Result<bool> {
    let exe = std::env::current_exe()?;
    let expected = format!("\"{}\" --tray", exe.display());
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let key = user.open_subkey_with_flags(
        RUN,
        if change.is_some() {
            KEY_READ | KEY_WRITE
        } else {
            KEY_READ
        },
    )?;
    let current = match key.get_value::<String, _>("AgentTree") {
        Ok(v) => Some(v),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    if let Some(enable) = change {
        if current.as_ref().is_some_and(|v| v != &expected) {
            return Err("已有其他 AgentTree 启动项，请在 Windows 中检查".into());
        }
        if enable {
            key.set_value("AgentTree", &expected)?;
        } else if current.is_some() {
            key.delete_value("AgentTree")?;
        }
        return Ok(enable);
    }
    Ok(current.as_ref() == Some(&expected))
}

pub fn settings(change: Option<&str>) -> Result<Value> {
    let mut prefs = PREFS.lock().unwrap();
    let initial = autostart(None);
    if let Some(raw) = change {
        let input: Value = serde_json::from_str(raw)?;
        let next = Preferences::parse(&input)?;
        let desired = input["startup"].as_bool().ok_or("启动项设置无效")?;
        let toggle = initial.as_ref().copied().unwrap_or(false) != desired;
        let mut db = index()?;
        let tx = db.transaction()?;
        next.save(&tx)?;
        if let Some(on) = input["keepGrowth"].as_bool() {
            agenttree::usage::set_keep_growth(&tx, on)?;
        }
        if let Some(on) = input["recordMemory"].as_bool() {
            agenttree::pressure::set_enabled(&tx, on)?;
        }
        let since = match (input["automatic"].as_bool(), SINCE.load(SeqCst)) {
            (Some(false), _) => 0,
            (Some(true), 0) => chrono::Utc::now().timestamp_millis(),
            (_, prior) => prior,
        };
        tx.execute("UPDATE discovery SET since=? WHERE id=1", [since])?;
        if toggle {
            autostart(Some(desired))?;
        }
        if let Err(err) = tx.commit() {
            if toggle {
                let _ = autostart(Some(!desired));
            }
            return Err(err.into());
        }
        if next.threshold_mb != prefs.threshold_mb {
            *ALERT.lock().unwrap() = None;
        }
        if next.drop_mb != prefs.drop_mb {
            *DROP.lock().unwrap() = None;
        }
        *prefs = next;
        SINCE.store(since, SeqCst);
    }
    Ok(
        json!({"keepGrowth":agenttree::usage::keep_growth(&index()?)?,"recordMemory":agenttree::pressure::enabled(&index()?)?,"version":env!("CARGO_PKG_VERSION"),"webview":tauri::webview_version().ok(),"automatic":SINCE.load(SeqCst)>0,"tray":prefs.tray,"dropMB":prefs.drop_mb,"threshold":prefs.threshold_mb,"interval":prefs.interval,"startup":autostart(None).unwrap_or(false),"canStart":initial.is_ok()}),
    )
}

pub fn status() -> Value {
    json!({"drop":*DROP.lock().unwrap(),"bytes":*ALERT.lock().unwrap(),"discovery":DISCOVERY_ERROR.lock().unwrap().clone(),"automatic":SINCE.load(SeqCst)>0,"discoveryRevision":DISCOVERY_REVISION.load(SeqCst)})
}

fn discover() {
    let mut monitor = agenttree::monitor::Monitor::default();
    let mut prior = 0;
    let mut previous_entries = None;
    loop {
        let since = SINCE.load(SeqCst);
        if prior != since {
            monitor = Default::default();
            previous_entries = None;
            prior = since;
            *DISCOVERY_ERROR.lock().unwrap() = None;
        }
        if since > 0 {
            let result = (|| -> Result<_> {
                let home = std::env::var_os("USERPROFILE").ok_or("找不到用户目录")?;
                let files = agenttree::sources(
                    std::path::Path::new(&home),
                    std::env::var_os("CODEX_HOME")
                        .filter(|v| !v.is_empty())
                        .map(Into::into),
                );
                let mut db = index()?;
                monitor.poll_since(&mut db, &files, Some(since))?;
                agenttree::list(&db)
            })();
            match result {
                Ok(entries) => {
                    if previous_entries.as_ref() != Some(&entries) {
                        DISCOVERY_REVISION.fetch_add(1, SeqCst);
                        previous_entries = Some(entries);
                    }
                    *DISCOVERY_ERROR.lock().unwrap() = monitor.failure();
                }
                Err(e) => *DISCOVERY_ERROR.lock().unwrap() = Some(e.to_string()),
            }
        }
        for _ in 0..5 {
            thread::sleep(Duration::from_secs(1));
            if SINCE.load(SeqCst) != since {
                break;
            }
        }
    }
}

pub fn sampled(report: &Value) {
    let threshold = PREFS.lock().unwrap().threshold_mb;
    *ALERT.lock().unwrap() = growth(report, threshold);
}

fn decorate(app: &AppHandle, (bytes, drop): (Option<u64>, Option<(String, u64)>)) {
    let Some(tray) = app.tray_by_id("agenttree") else {
        return;
    };
    let Some(icon) = app.default_window_icon() else {
        return;
    };
    if bytes.is_some() || drop.is_some() {
        let mut pixels = icon.rgba().to_vec();
        let w = icon.width();
        for y in 0..icon.height() / 2 {
            for x in w / 2..w {
                let offset = ((y * w + x) * 4) as usize;
                pixels[offset..offset + 4].copy_from_slice(&[245, 119, 20, 255]);
            }
        }
        let _ = tray.set_icon(Some(tauri::image::Image::new_owned(
            pixels,
            w,
            icon.height(),
        )));
        let _ = tray.set_tooltip(Some(match drop {
            Some((letter, n)) => format!(
                "AgentTree · {letter} 近 10 分钟内可用空间下降 {:.1} MB",
                n as f64 / 1048576.0
            ),
            None => format!(
                "AgentTree · 近一小时已记录增长 {:.1} MB",
                bytes.unwrap_or_default() as f64 / 1048576.0
            ),
        }));
    } else {
        let _ = tray.set_icon(Some(icon.clone()));
        let _ = tray.set_tooltip(Some("AgentTree · 工作目录"));
    }
}

pub fn show(app: &AppHandle) {
    if OPENING.swap(true, SeqCst) {
        return;
    }
    let app = app.clone();
    // WebView2 window creation must not block its event-loop thread.
    thread::spawn(move || {
        let result = if let Some(window) = app.get_webview_window("main") {
            Ok(window)
        } else {
            WebviewWindowBuilder::from_config(&app, &app.config().app.windows[0])
                .and_then(|b| b.visible(true).build())
        };
        match result {
            Ok(window) => {
                PARKED.store(false, SeqCst);
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            Err(e) => {
                let _ = rfd::MessageDialog::new()
                    .set_title("AgentTree")
                    .set_description(e.to_string())
                    .show();
            }
        }
        OPENING.store(false, SeqCst);
    });
}
pub fn parked() -> bool {
    PARKED.load(SeqCst)
}
pub fn set_parked(park: bool) {
    PARKED.store(park, SeqCst)
}
pub fn on_close() {
    set_parked(PREFS.lock().unwrap().tray)
}

pub fn install(app: &mut tauri::App) -> Result<()> {
    agenttree::backup::before_upgrade(env!("CARGO_PKG_VERSION"))?;
    agenttree::backup::startup()?;
    let db = index()?;
    agenttree::pressure::init(&db)?;
    *PREFS.lock().unwrap() = Preferences::load(&db)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS discovery(id INTEGER PRIMARY KEY, since INTEGER NOT NULL);
        INSERT OR IGNORE INTO discovery VALUES(1,0);",
    )?;
    SINCE.store(
        db.query_row("SELECT since FROM discovery WHERE id=1", [], |r| r.get(0))?,
        SeqCst,
    );
    // Let the foreground window perform the initial scan.
    let open = MenuItem::with_id(app, "open", "打开 AgentTree", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "完全退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::with_id("agenttree")
        .icon(app.default_window_icon().ok_or("缺少程序图标")?.clone())
        .tooltip("AgentTree · 工作目录")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => (),
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show(tray.app_handle())
            }
        })
        .build(app)?;
    let handle = app.handle().clone();
    thread::spawn(discover);
    thread::spawn(|| {
        loop {
            let report = index().and_then(|mut db| super::sample_disk_trend(&mut db));
            let prefs = PREFS.lock().unwrap();
            *DROP.lock().unwrap() = match report {
                Ok(r) => agenttree::preferences::disk_drop(&r, prefs.drop_mb),
                Err(e) => {
                    eprintln!("无法记录磁盘容量 {e}");
                    None
                }
            };
            drop(prefs);
            if let Err(e) = index().and_then(|mut db| agenttree::pressure::sample(&mut db)) {
                eprintln!("无法记录占用快照 {e}");
            }
            thread::sleep(Duration::from_secs(60));
        }
    });
    thread::spawn(move || {
        let mut displayed = (None, None);
        loop {
            thread::sleep(Duration::from_secs(1));
            let bytes = *ALERT.lock().unwrap();
            let current = (bytes, DROP.lock().unwrap().clone());
            if displayed != current {
                decorate(&handle, current.clone());
                displayed = current;
            }
        }
    });
    Ok(())
}
