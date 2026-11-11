//! DevDeck：托盘里的开发服务面板（Tauri 2 版）。
//! Windows 是任务栏右下角；macOS 是菜单栏图标（不占 Dock）。
mod applog;
mod cache;
mod hotkey;
mod config;
mod control;
mod discovery;
mod importer;
mod logs;
mod model;
mod podman;
mod proc;
mod registry;

use model::*;
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    pub reg: Arc<Mutex<registry::Registry>>,
    pub store: Arc<Mutex<config::ConfigStore>>,
}

fn snapshot_of(state: &AppState) -> Snapshot {
    state.reg.lock().map(|r| r.snapshot()).unwrap_or_default_snapshot()
}

trait DefaultSnapshot {
    fn unwrap_or_default_snapshot(self) -> Snapshot;
}

impl DefaultSnapshot for Result<Snapshot, std::sync::PoisonError<std::sync::MutexGuard<'_, registry::Registry>>> {
    fn unwrap_or_default_snapshot(self) -> Snapshot {
        match self {
            Ok(s) => s,
            Err(_) => Snapshot {
                groups: Vec::new(),
                podman: PodmanStatus { available: false, distro: String::new(), error: Some("内部状态锁坏了".into()) },
                running_count: 0,
                total_count: 0,
                last_tick: 0,
                config_errors: Vec::new(),
                settings: Settings::default(),
            },
        }
    }
}

#[tauri::command]
fn get_snapshot(state: State<'_, AppState>) -> Snapshot {
    snapshot_of(&state)
}

#[tauri::command]
async fn act(app: AppHandle, state: State<'_, AppState>, id: String, action: String) -> Result<ActionResult, String> {
    let reg = state.reg.clone();
    let out = tauri::async_runtime::spawn_blocking(move || match reg.lock() {
        Ok(mut r) => r.act(&id, &action),
        Err(_) => ActionResult::err("内部状态锁坏了"),
    })
    .await
    .unwrap_or_else(|e| ActionResult::err(e.to_string()));
    let _ = app.emit("devdeck:snapshot", snapshot_of(&state));
    Ok(out)
}

#[tauri::command]
async fn get_logs(state: State<'_, AppState>, id: String, lines: usize) -> Result<Vec<String>, String> {
    let reg = state.reg.clone();
    let lines = tauri::async_runtime::spawn_blocking(move || reg.lock().map(|r| r.logs(&id, lines)).unwrap_or_default())
        .await
        .unwrap_or_default();
    Ok(lines)
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Settings {
    state.store.lock().map(|s| s.get().clone()).unwrap_or_default()
}

#[tauri::command]
fn set_settings(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> Settings {
    let next = match state.store.lock() {
        Ok(mut s) => s.set(settings).clone(),
        Err(_) => Settings::default(),
    };
    if let Ok(mut reg) = state.reg.lock() {
        reg.update_settings(next.clone());
    }
    let _ = apply_hotkey(&app, &next.ui.hotkey);
    let _ = app.emit("devdeck:snapshot", snapshot_of(&state));
    next
}

#[tauri::command]
fn set_auto_start(app: AppHandle, state: State<'_, AppState>, service_id: String, enabled: bool) -> Settings {
    let next = match state.store.lock() {
        Ok(mut s) => {
            let mut settings = s.get().clone();
            settings.auto_start.insert(service_id, enabled);
            s.set(settings).clone()
        }
        Err(_) => Settings::default(),
    };
    if let Ok(mut reg) = state.reg.lock() {
        reg.update_settings(next.clone());
    }
    let _ = app.emit("devdeck:snapshot", snapshot_of(&state));
    next
}

#[tauri::command]
fn set_auto_restart(app: AppHandle, state: State<'_, AppState>, service_id: String, enabled: bool) -> Settings {
    let next = match state.store.lock() {
        Ok(mut s) => {
            let mut settings = s.get().clone();
            settings.auto_restart.insert(service_id, enabled);
            s.set(settings).clone()
        }
        Err(_) => Settings::default(),
    };
    if let Ok(mut reg) = state.reg.lock() {
        reg.update_settings(next.clone());
    }
    let _ = app.emit("devdeck:snapshot", snapshot_of(&state));
    next
}

#[tauri::command]
async fn refresh(app: AppHandle, state: State<'_, AppState>) -> Result<Snapshot, String> {
    let store = state.store.clone();
    let reg = state.reg.clone();
    let snap = tauri::async_runtime::spawn_blocking(move || {
        let roots: Vec<std::path::PathBuf> = store
            .lock()
            .map(|s| s.get().scan_roots.iter().map(std::path::PathBuf::from).collect())
            .unwrap_or_default();
        let depth = store.lock().map(|s| s.get().scan_depth).unwrap_or(2);
        let found = discovery::scan_for_projects(&roots, depth);
        if let Ok(mut r) = reg.lock() {
            r.apply_discovery(&found);
            cache::save(&r.cache_file());
            return r.snapshot();
        }
        Snapshot::default()
    })
    .await
    .unwrap_or_default();
    let _ = app.emit("devdeck:snapshot", snap.clone());
    Ok(snap)
}

#[tauri::command]
fn add_scan_root(app: AppHandle, state: State<'_, AppState>, dir: String) -> Settings {
    let next = match state.store.lock() {
        Ok(mut s) => {
            let mut settings = s.get().clone();
            if !settings.scan_roots.iter().any(|r| r.eq_ignore_ascii_case(&dir)) {
                settings.scan_roots.push(dir);
            }
            s.set(settings).clone()
        }
        Err(_) => Settings::default(),
    };
    if let Ok(mut reg) = state.reg.lock() {
        reg.update_settings(next.clone());
    }
    let _ = app.emit("devdeck:snapshot", snapshot_of(&state));
    next
}

#[tauri::command]
fn remove_scan_root(app: AppHandle, state: State<'_, AppState>, dir: String) -> Settings {
    let next = match state.store.lock() {
        Ok(mut s) => {
            let mut settings = s.get().clone();
            settings.scan_roots.retain(|r| !r.eq_ignore_ascii_case(&dir));
            s.set(settings).clone()
        }
        Err(_) => Settings::default(),
    };
    if let Ok(mut reg) = state.reg.lock() {
        reg.update_settings(next.clone());
    }
    let _ = app.emit("devdeck:snapshot", snapshot_of(&state));
    next
}

#[tauri::command]
async fn pick_directory(app: AppHandle) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path);
    });
    rx.recv_timeout(std::time::Duration::from_secs(300))
        .ok()
        .flatten()
        .map(|p| p.to_string())
}

#[tauri::command]
async fn import_project_dir(app: AppHandle, state: State<'_, AppState>, dir: String) -> Result<ImportResult, String> {
    let path = std::path::PathBuf::from(&dir);
    let result = importer::import_project(&path);
    if result.ok {
        let _ = add_scan_root(app.clone(), state, dir);
    }
    Ok(result)
}

#[tauri::command]
fn open_service(app: AppHandle, state: State<'_, AppState>, id: String) {
    let url = state
        .reg
        .lock()
        .ok()
        .and_then(|r| r.snapshot().groups.iter().flat_map(|g| g.services.clone()).find(|s| s.id == id))
        .and_then(|s| s.url);
    match url {
        Some(u) => {
            let _ = app.opener().open_url(u, None::<&str>);
        }
        None => {
            if let Ok(r) = state.reg.lock() {
                if let Some(svc) = r.snapshot().groups.iter().flat_map(|g| g.services.clone()).find(|s| s.id == id) {
                    if let Some(path) = svc.project_path {
                        let _ = app.opener().open_path(path, None::<&str>);
                    }
                }
            }
        }
    }
}

#[tauri::command]
fn open_path(app: AppHandle, path: String) {
    let _ = app.opener().open_path(path, None::<&str>);
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) {
    let _ = app.opener().open_url(url, None::<&str>);
}

/// 面板宽度：窄 400（列表）、宽 724（右侧日志）。
#[tauri::command]
/// 选中服务时如果窗口太窄，就自动加宽到能并排放下日志（用户之后可以自己拖）
fn set_wide(window: tauri::WebviewWindow, wide: bool) {
    if !wide {
        return;
    }
    let Ok(size) = window.outer_size() else { return };
    let Ok(scale) = window.scale_factor() else { return };
    let logical_w = size.width as f64 / scale;
    if logical_w >= 820.0 {
        return;
    }
    let height = size.height as f64 / scale;
    let _ = window.set_size(tauri::LogicalSize::new(860.0, height.max(560.0)));
}

#[tauri::command]
fn hide_panel(window: tauri::Window) {
    let _ = window.hide();
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

static PLACED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Debug)]
struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn window_state_file() -> std::path::PathBuf {
    config::user_data_dir().join("window.json")
}

/// 上次关窗口时的位置和大小；没有或坏掉就返回 None。
fn load_window_state() -> Option<WindowState> {
    let text = std::fs::read_to_string(window_state_file()).ok()?;
    serde_json::from_str::<WindowState>(&text).ok()
}

fn store_window_state(window: &tauri::Window) {
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };
    if size.width < 200 || size.height < 200 {
        return;
    }
    let state = WindowState { x: pos.x, y: pos.y, width: size.width, height: size.height };
    if let Ok(text) = serde_json::to_string(&state) {
        let _ = std::fs::write(window_state_file(), text);
    }
}

/// 当前屏幕的 (x, y, 宽, 高, 缩放)。注意显示器原点不一定是 (0,0)：
/// 外接屏可以挂在主屏左边（负坐标）或上边，按 0 夹边界会把窗口挤到别的屏上。
fn monitor_bounds(window: &tauri::WebviewWindow) -> (f64, f64, f64, f64, f64) {
    match window.current_monitor().ok().flatten() {
        Some(m) => {
            let p = m.position();
            let s = m.size();
            (p.x as f64, p.y as f64, s.width as f64, s.height as f64, m.scale_factor())
        }
        None => (0.0, 0.0, 1920.0, 1080.0, 1.0),
    }
}

/// 有记录就按记录摆回去（并夹进当前屏幕范围内），返回是否用上了记录。
fn restore_window_state(window: &tauri::WebviewWindow) -> bool {
    let Some(state) = load_window_state() else {
        return false;
    };
    let (mx, my, sw, sh, scale) = monitor_bounds(window);
    let min_w = (720.0 * scale).min(sw);
    let w = (state.width as f64).min(sw).max(min_w);
    let h = (state.height as f64).min(sh).max(240.0 * scale);
    let x = (state.x as f64).clamp(mx, (mx + sw - w).max(mx));
    let y = (state.y as f64).clamp(my, (my + sh - h).max(my));
    let _ = window.set_size(tauri::PhysicalSize::new(w.round() as u32, h.round() as u32));
    let _ = window.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
    true
}

/// 第一次显示时贴着托盘图标摆：Windows 在任务栏上方，macOS 在菜单栏下方。
fn place_panel(window: &tauri::WebviewWindow, anchor: Option<tauri::PhysicalPosition<f64>>) {
    if PLACED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        // 用户已经挪过窗口，不再抢位置
        return;
    }
    let size = window.outer_size().unwrap_or(tauri::PhysicalSize::new(400, 620));
    let (mx, my, sw, sh, scale) = monitor_bounds(window);
    let (ax, ay) = match anchor {
        Some(p) => (p.x, p.y),
        None => {
            #[cfg(target_os = "macos")]
            {
                (mx + sw - 200.0 * scale, my + 30.0 * scale)
            }
            #[cfg(not(target_os = "macos"))]
            {
                (mx + sw - 200.0 * scale, my + sh - 40.0 * scale)
            }
        }
    };
    let w = size.width as f64;
    let h = size.height as f64;
    let x = (ax - w / 2.0).clamp(mx + 8.0 * scale, (mx + sw - w - 8.0 * scale).max(mx + 8.0 * scale));
    #[cfg(target_os = "macos")]
    let y = (ay + 8.0 * scale).clamp(my + 8.0 * scale, (my + sh - h - 8.0 * scale).max(my + 8.0 * scale));
    #[cfg(not(target_os = "macos"))]
    let y = (ay - h - 8.0 * scale).max(my + 8.0 * scale);
    let _ = window.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

/// 注册（或重注册）全局快捷键；传空串表示关掉。失败时返回给界面看的原因。
fn apply_hotkey(app: &AppHandle, spec: &str) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let spec = spec.trim();
    if spec.is_empty() {
        let _ = std::fs::write(config::user_data_dir().join("hotkey.log"), "off\n");
        applog::log("全局快捷键已关闭");
        return Ok(());
    }
    let outcome = match spec.parse::<tauri_plugin_global_shortcut::Shortcut>() {
        Ok(sc) => match gs.register(sc) {
            Ok(_) => format!("ok {spec}"),
            Err(e) => format!("注册失败 {spec}：{e}"),
        },
        Err(e) => format!("无法解析 {spec}：{e}"),
    };
    // 写一行记录，方便排查快捷键没生效
    let _ = std::fs::write(config::user_data_dir().join("hotkey.log"), format!("{}\n", outcome));
    applog::log(if outcome.starts_with("ok ") {
        format!("全局快捷键已注册：{}", outcome[3..].to_string())
    } else {
        format!("全局快捷键没生效：{outcome}")
    });
    eprintln!("[devdeck] 全局快捷键 {outcome}");
    if outcome.starts_with("ok ") {
        Ok(())
    } else {
        Err(outcome)
    }
}

/// 界面「点一下、按一下」录到的组合键交给这里：先规范化，能注册才落盘。
/// 注册失败时把旧快捷键恢复回去，避免用户点错一下就没快捷键了。
#[tauri::command]
fn set_hotkey(app: AppHandle, state: State<'_, AppState>, spec: String) -> Result<Settings, String> {
    let normalized = hotkey::normalize(&spec).map_err(|e| {
        applog::log(format!("快捷键 {spec} 不规范：{e}"));
        e
    })?;
    let previous = state
        .store
        .lock()
        .map(|s| s.get().ui.hotkey.clone())
        .unwrap_or_default();
    if let Err(e) = apply_hotkey(&app, &normalized) {
        let _ = apply_hotkey(&app, &previous);
        applog::log(format!("快捷键 {} 没设成：{}", normalized, e));
        return Err(format!("这个组合用不了（{e}），换一个试试"));
    }
    let next = match state.store.lock() {
        Ok(mut s) => {
            let mut settings = s.get().clone();
            settings.ui.hotkey = normalized.clone();
            s.set(settings).clone()
        }
        Err(_) => Settings::default(),
    };
    // registry 里那份 settings 也要同步，否则下一次快照会用旧值把界面上刚录的快捷键顶回去
    if let Ok(mut reg) = state.reg.lock() {
        reg.update_settings(next.clone());
    }
    let _ = app.emit("devdeck:snapshot", snapshot_of(&state));
    Ok(next)
}

fn toggle_panel(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("panel") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            place_panel(&win, None);
            let _ = win.show();
            let _ = win.set_focus();
            let _ = win.emit("devdeck:view", serde_json::json!({"view": "panel"}));
        }
    }
}

/// 托盘图标：macOS 用模板图（纯 alpha，随菜单栏明暗自动反色），
/// Windows 用红底白条的彩色徽标。
fn tray_image(alert: bool) -> tauri::image::Image<'static> {
    #[cfg(target_os = "macos")]
    let bytes: &'static [u8] = if alert {
        include_bytes!("../icons/tray-alert-template.png")
    } else {
        include_bytes!("../icons/tray-template.png")
    };
    #[cfg(not(target_os = "macos"))]
    let bytes: &'static [u8] = if alert {
        include_bytes!("../icons/tray-alert.png")
    } else {
        include_bytes!("../icons/tray.png")
    };
    tauri::image::Image::from_bytes(bytes).unwrap_or_else(|_| tauri::image::Image::new_owned(vec![0, 0, 0, 255], 1, 1))
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开面板", true, None::<&str>)?;
    let refresh = MenuItem::with_id(app, "refresh", "刷新项目", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 DevDeck", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &refresh, &settings, &sep, &quit])?;

    let mut builder = TrayIconBuilder::with_id("devdeck")
        .icon(tray_image(false))
        .tooltip("DevDeck · 开发服务面板")
        .menu(&menu)
        .show_menu_on_left_click(false);
    #[cfg(target_os = "macos")]
    {
        // 模板图：黑色由系统按菜单栏明暗渲染，不用自己准备两套图
        builder = builder.icon_as_template(true);
    }
    builder
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => toggle_panel(app),
            "refresh" => {
                let _ = app.emit("devdeck:refresh", ());
            }
            "settings" => {
                if let Some(win) = app.get_webview_window("panel") {
                    let _ = win.show();
                    let _ = win.set_focus();
                    let _ = win.emit("devdeck:view", serde_json::json!({"view": "settings"}));
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, position, .. } = event {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("panel") {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                    } else {
                        place_panel(&win, Some(position));
                        let _ = win.show();
                        let _ = win.set_focus();
                        let _ = win.emit("devdeck:view", serde_json::json!({"view": "panel"}));
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

/// 启动时间线：写 %APPDATA%\DevDeck\timeline.log，用来回答「为什么慢」
pub fn timeline(label: &str) {
    static BOOT: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    let boot = BOOT.get_or_init(std::time::Instant::now);
    let line = format!("{}ms {label}\n", boot.elapsed().as_millis());
    let path = config::user_data_dir().join("timeline.log");
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(line.as_bytes());
    }
}

fn spawn_ticker(app: AppHandle, gate: std::sync::Arc<std::sync::atomic::AtomicBool>) {
    std::thread::spawn(move || {
        // 头几拍密一点：让首屏与 podman 结果尽快出现，之后回到 1s
        let mut beat: u32 = 0;
        loop {
            if beat > 0 {
                let wait = if beat < 16 { 120 } else { 1000 };
                std::thread::sleep(std::time::Duration::from_millis(wait));
            }
            beat = beat.saturating_add(1);
        let state = app.state::<AppState>();
        let reg = state.reg.clone();
        let visible = app
            .get_webview_window("panel")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        let snap = match reg.lock() {
            Ok(mut r) => {
                r.tick(visible);
                r.snapshot()
            }
            Err(_) => continue,
        };
        if beat == 2 {
            gate.store(true, std::sync::atomic::Ordering::Relaxed);
            timeline("首屏服务已列完，放行 MCP");
        }
        if beat <= 2 {
            timeline(&format!(
                "tick#{beat} 服务 {} 个 / 运行 {}（可见 {visible}）",
                snap.total_count, snap.running_count
            ));
            if snap.podman.available {
                timeline("podman 已有结果");
            }
        }
        // 每 5 秒把「项目清单 + 状态」存一份，下次启动先贴图再核对
        if beat % 5 == 0 {
            if let Ok(r) = reg.lock() {
                cache::save(&r.cache_file());
            }
        }
        if visible {
            let _ = app.emit("devdeck:snapshot", snap.clone());
        }
        let tip = format!("DevDeck · {}/{} 运行中", snap.running_count, snap.total_count);
        if let Some(tray) = app.tray_by_id("devdeck") {
            let _ = tray.set_tooltip(Some(&tip));
            let has_error = snap.groups.iter().flat_map(|g| &g.services).any(|s| s.state == "error");
            let _ = tray.set_icon(Some(tray_image(has_error)));
        }
        }
    });
}

#[tauri::command]
fn get_app_log(n: Option<usize>) -> Vec<applog::AppLogLine> {
    applog::tail(n.unwrap_or(300))
}

#[tauri::command]
fn get_mcp_info() -> control::McpInfo {
    control::mcp_info()
}

/// 前端拿它决定设置页显示哪些平台专属项（WSL 发行版只在 Windows 有意义）。
#[tauri::command]
fn get_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

#[tauri::command]
fn clear_app_log() {
    applog::clear();
}

pub fn run() {
    timeline("进程启动");
    let boot = std::time::Instant::now();
    let startup_log = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let mark = {
        let startup_log = startup_log.clone();
        move |label: &str| {
            let ms = boot.elapsed().as_millis();
            if let Ok(mut s) = startup_log.lock() {
                s.push_str(&format!("{ms}ms {label}\n"));
            }
        }
    };
    let flush = {
        let startup_log = startup_log.clone();
        move || {
            if let Ok(s) = startup_log.lock() {
                let _ = std::fs::write(config::user_data_dir().join("startup.log"), s.as_bytes());
            }
        }
    };
    applog::log(format!("DevDeck {} 启动", env!("CARGO_PKG_VERSION")));
    std::panic::set_hook(Box::new(|info| {
        applog::log(format!("内部错误：{info}"));
        eprintln!("DevDeck panic: {info}");
    }));
    let store = config::ConfigStore::load();
    let settings = store.get().clone();
    let runtimes = config::RuntimesStore::load();
    let reg = Arc::new(Mutex::new(registry::Registry::new(settings, runtimes)));
    let store = Arc::new(Mutex::new(store));

    let app_state = AppState { reg: reg.clone(), store: store.clone() };

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("panel") {
                place_panel(&win, None);
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::Builder::new().args(["--hidden"]).build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        toggle_panel(app);
                    }
                })
                .build(),
        )
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            act,
            get_logs,
            get_settings,
            set_settings,
            set_auto_start,
            set_auto_restart,
            set_hotkey,
            refresh,
            add_scan_root,
            remove_scan_root,
            pick_directory,
            import_project_dir,
            open_service,
            open_path,
            open_url,
            set_wide,
            hide_panel,
            quit_app,
            get_app_log,
            clear_app_log,
            get_mcp_info,
            get_platform
        ])
        .setup(move |app| {
            mark("setup 进入");
            // 菜单栏应用：不占 Dock、不进 Cmd-Tab，面板只从托盘 / 快捷键唤起。
            #[cfg(target_os = "macos")]
            {
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            let handle = app.handle().clone();
            build_tray(&handle)?;
            mark("托盘就绪");
            if let Some(win) = handle.get_webview_window("panel") {
                if restore_window_state(&win) {
                    PLACED.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                let scale = win.scale_factor().unwrap_or(1.0);
                let inner = win.inner_size().map(|s| (s.width, s.height)).unwrap_or((0, 0));
                let outer = win.outer_size().map(|s| (s.width, s.height)).unwrap_or((0, 0));
                let _ = std::fs::write(
                    config::user_data_dir().join("window.log"),
                    format!("scale={scale} inner={inner:?} outer={outer:?}\n"),
                );
            }
            mark("窗口状态/尺寸读完");

            // 先把项目和服务的清单扫出来，再亮窗口 —— 首帧就有东西可看。
            // 扫描只读目录、认 devdeck.json，几十个项目的量级是毫秒级；
            // 认领进程、探端口、探活、用量这些慢活全部留到首帧之后的 tick 里。
            {
                let t0 = std::time::Instant::now();
                let (roots, depth) = match store.lock() {
                    Ok(s) => (s.get().scan_roots.clone(), s.get().scan_depth),
                    Err(_) => (Vec::new(), 2),
                };
                let roots: Vec<std::path::PathBuf> =
                    roots.into_iter().map(std::path::PathBuf::from).collect();
                // 先贴上次的快照，首帧就有内容；随后这次扫描的结果覆盖它
                if let Some(c) = cache::load() {
                    if !c.discovery.projects.is_empty() {
                        if let Ok(mut r) = reg.lock() {
                            r.apply_cache(&c.discovery, &c.states);
                        }
                        mark(&format!(
                            "缓存首帧 {} 个项目（{} 条状态）",
                            c.discovery.projects.len(),
                            c.states.len()
                        ));
                    }
                }
                let found = discovery::scan_for_projects(&roots, depth);
                if let Ok(mut r) = reg.lock() {
                    r.apply_discovery(&found);
                }
                mark(&format!(
                    "项目扫描完 {} 个（{}ms）",
                    found.projects.len(),
                    t0.elapsed().as_millis()
                ));
            }

            // 先把窗口和内容亮出来，其余（快捷键、控制 API、容器、慢活）都在后面
            let hidden = std::env::args().any(|a| a == "--hidden");
            if !hidden {
                if let Some(win) = handle.get_webview_window("panel") {
                    place_panel(&win, None);
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            mark("面板已显示");
            let hotkey = store.lock().map(|s| s.get().ui.hotkey.clone()).unwrap_or_default();
            let _ = apply_hotkey(&handle, &hotkey);


            mark("快捷键注册完");
            let mcp_gate = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

            // WSL 冷启动要 7s 左右：先踢一脚，MCP/容器列表都能快一点。
            // macOS 走 podman machine，没有这一步（也不该在启动时去拉虚拟机）。
            #[cfg(windows)]
            {
                let cfg = store.lock().map(|s| s.get().podman.clone()).unwrap_or_default();
                if cfg.enabled {
                    std::thread::spawn(move || {
                        let _ = proc::silent(std::process::Command::new("wsl.exe"))
                            .args(["-d", &cfg.distro, "-e", "true"])
                            .output();
                        timeline("WSL 预热返回");
                    });
                }
            }

            // 控制 API（给 MCP 用）
            {
                let reg = reg.clone();
                let store = store.clone();
                let reg_snap = reg.clone();
                let reg_act = reg.clone();
                let reg_logs = reg.clone();
                let store_get = store.clone();
                let store_set = store.clone();
                let app_for_open = handle.clone();
                let app_for_quit = handle.clone();
                let app_for_refresh = handle.clone();
                let handles = control::Handles {
                    snapshot: Arc::new(move || reg_snap.lock().map(|r| r.snapshot()).unwrap_or_else(|_| Snapshot::default())),
                    act: Arc::new(move |id, action| reg_act.lock().map(|mut r| r.act(id, action)).unwrap_or_else(|_| ActionResult::err("锁坏了"))),
                    logs: Arc::new(move |id, n| reg_logs.lock().map(|r| r.logs(id, n)).unwrap_or_default()),
                    settings: Arc::new(move || store_get.lock().map(|s| s.get().clone()).unwrap_or_default()),
                    set_settings: Arc::new(move |next| {
                        let saved = store_set.lock().map(|mut s| s.set(next).clone()).unwrap_or_default();
                        if let Ok(mut r) = reg.lock() {
                            r.update_settings(saved.clone());
                        }
                        saved
                    }),
                    refresh: Arc::new(move || {
                        let _ = app_for_refresh.emit("devdeck:refresh", ());
                    }),
                    open: Arc::new(move |id, view| {
                        if let Some(win) = app_for_open.get_webview_window("panel") {
                            place_panel(&win, None);
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = win.emit("devdeck:view", serde_json::json!({"view": view.unwrap_or("panel".into()), "id": id}));
                        }
                    }),
                    quit: Arc::new(move || app_for_quit.exit(0)),
                };
                // 等首屏把项目/服务都列出来了，再把控制 API 起来（MCP 是给外部用的，
                // 不该跟界面抢启动那几百毫秒）
                let gate = mcp_gate.clone();
                std::thread::spawn(move || {
                    while !gate.load(std::sync::atomic::Ordering::Relaxed) {
                        std::thread::sleep(std::time::Duration::from_millis(40));
                    }
                    timeline("控制 API 开始启动");
                    match control::start(handles) {
                        Ok(file) => {
                            timeline(&format!("控制 API 就绪 :{}", file.port));
                            applog::log(format!("控制 API 已就绪：127.0.0.1:{}", file.port));
                        }
                        Err(e) => applog::log(format!("控制 API 起不来：{e}")),
                    }
                });
            }

            let _ = std::fs::write(config::user_data_dir().join("installed.marker"), b"1");

            mark("控制 API 起来");
            spawn_ticker(handle.clone(), mcp_gate.clone());
            mark("ticker 已起");
            flush();
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
            // 这是一扇普通桌面窗口，失焦不该消失
            if let WindowEvent::Focused(false) = event {
                let _ = window;
            }
            // 记住用户最后摆的位置和大小（拖动时抽屉式保存，节流 300ms）
            if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
                static LAST: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
                let now = std::time::Instant::now();
                let mut due = false;
                if let Ok(mut last) = LAST.lock() {
                    if last.map(|t| now.duration_since(t).as_millis() >= 300).unwrap_or(true) {
                        *last = Some(now);
                        due = true;
                    }
                }
                if due {
                    store_window_state(window);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("DevDeck 起不来");
}
