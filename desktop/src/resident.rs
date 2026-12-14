use agenttree::{
    Result, index,
    preferences::{Preferences, growth},
};
use serde_json::{Value, json};
use std::{
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicBool, Ordering::SeqCst},
    },
    thread,
    time::{Duration, Instant},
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
static ALERT: Mutex<Option<u64>> = Mutex::new(None);
static LAST: Mutex<Option<Instant>> = Mutex::new(None);
static ERROR: Mutex<Option<String>> = Mutex::new(None);
static OPENING: AtomicBool = AtomicBool::new(false);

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
            *LAST.lock().unwrap() = None;
        }
        *prefs = next;
    }
    Ok(
        json!({"tray":prefs.tray,"threshold":prefs.threshold_mb,"interval":prefs.interval,"startup":autostart(None).unwrap_or(false),"canStart":initial.is_ok()}),
    )
}

pub fn status() -> Value {
    json!({"bytes":*ALERT.lock().unwrap(),"error":ERROR.lock().unwrap().clone()})
}

pub fn sampled(report: &Value) {
    let threshold = PREFS.lock().unwrap().threshold_mb;
    *ALERT.lock().unwrap() = growth(report, threshold);
    *LAST.lock().unwrap() = Some(Instant::now());
    *ERROR.lock().unwrap() = None;
}

fn decorate(app: &AppHandle, bytes: Option<u64>) {
    let Some(tray) = app.tray_by_id("agenttree") else {
        return;
    };
    let Some(icon) = app.default_window_icon() else {
        return;
    };
    if let Some(n) = bytes {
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
        let _ = tray.set_tooltip(Some(format!(
            "AgentTree · 近一小时已记录增长 {:.1} MB",
            n as f64 / 1048576.0
        )));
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
    *PREFS.lock().unwrap() = Preferences::load(&index()?)?;
    // Let the foreground window perform the initial scan.
    *LAST.lock().unwrap() = Some(Instant::now());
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
    thread::spawn(move || {
        let mut displayed = None;
        let mut was_parked = false;
        loop {
            thread::sleep(Duration::from_secs(1));
            let hidden = parked();
            if hidden
                && !was_parked
                && let Ok(mut cache) = super::USAGE.lock()
            {
                *cache = Default::default();
            }
            let interval = PREFS.lock().unwrap().interval;
            let due = LAST
                .lock()
                .unwrap()
                .is_none_or(|t| t.elapsed().as_secs() >= interval);
            if due || hidden && !was_parked {
                *LAST.lock().unwrap() = Some(Instant::now());
                if let Err(e) = super::run("background", "", "") {
                    *ERROR.lock().unwrap() = Some(e.to_string())
                }
            }
            was_parked = hidden;
            let current = *ALERT.lock().unwrap();
            if displayed != current {
                decorate(&handle, current);
                displayed = current;
            }
        }
    });
    Ok(())
}
