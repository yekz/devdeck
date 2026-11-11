//! Harness Cleanup —— 清理逻辑全部在 exe 外（`scripts/harness-cleanup/cleanup.mjs`）。
//!
//! 这里只做四件事：起脚本、解析它吐的单行 JSON、把每轮日志索引读回来、到点触发。
//! 为什么不在 Rust 里遍历磁盘删文件：规则（哪个目录能清、什么算缓存、哪些 sqlite 不能碰）
//! 会一直变，放在外部脚本里改完就能生效，不用重新打包 exe。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
/// 别让每次清理都在屏幕上闪一个黑框
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// ── 设置 ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupSettings {
    pub keep_days: u32,
    pub auto_enabled: bool,
    pub auto_time: String,
    pub last_auto_date: Option<String>,
}

impl Default for CleanupSettings {
    fn default() -> Self {
        Self {
            keep_days: 3,
            auto_enabled: true,
            auto_time: "03:00".to_string(),
            last_auto_date: None,
        }
    }
}

fn settings_path(app: &AppHandle) -> PathBuf {
    let _ = app;
    crate::config::user_data_dir().join("cleanup-settings.json")
}

pub fn load_settings(app: &AppHandle) -> CleanupSettings {
    let path = settings_path(app);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str::<CleanupSettings>(&t).ok())
        .map(|s| CleanupSettings {
            keep_days: s.keep_days.clamp(1, 365),
            auto_time: if s.auto_time.len() == 5 { s.auto_time } else { "03:00".into() },
            ..s
        })
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, s: &CleanupSettings) -> Result<(), String> {
    let path = settings_path(app);
    let text = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("写设置失败：{e}"))
}

#[tauri::command]
pub fn harness_settings(app: AppHandle) -> CleanupSettings {
    load_settings(&app)
}

#[tauri::command]
pub fn harness_set_settings(app: AppHandle, patch: Value) -> Result<CleanupSettings, String> {
    let mut s = load_settings(&app);
    if let Some(v) = patch.get("keepDays").and_then(|v| v.as_u64()) {
        s.keep_days = (v as u32).clamp(1, 365);
    }
    if let Some(v) = patch.get("autoEnabled").and_then(|v| v.as_bool()) {
        s.auto_enabled = v;
    }
    if let Some(v) = patch.get("autoTime").and_then(|v| v.as_str()) {
        if v.len() == 5 {
            s.auto_time = v.to_string();
        }
    }
    save_settings(&app, &s)?;
    Ok(s)
}

// ── 脚本定位与执行 ──────────────────────────────────────────────────────────

/// 用户可写的那份脚本目录：`%APPDATA%\DevDeck\harness-cleanup`（mac 是 Application Support）。
/// 装好之后优先跑这里，改规则不用重新打包 exe。
fn user_script_dir() -> PathBuf {
    crate::config::user_data_dir().join("harness-cleanup")
}

/// 打包进 exe 的模板目录。Tauri 2 把 `bundle.resources` 铺在 `resource_dir()/resources/` 下，
/// 但 resource_dir() 本身也可能直接就是资源根，两个位置都试，认出真正装着 cleanup.mjs 的那个。
fn bundled_script_dir(app: &AppHandle) -> Option<PathBuf> {
    let res = app.path().resource_dir().ok()?;
    let nested = res.join("resources").join("harness-cleanup");
    if nested.join("cleanup.mjs").is_file() {
        return Some(nested);
    }
    let flat = res.join("harness-cleanup");
    if flat.join("cleanup.mjs").is_file() {
        return Some(flat);
    }
    Some(nested)
}

/// 首次运行把打包进去的脚本铺到用户目录；之后不再覆盖，用户改过的东西要留住。
pub fn ensure_user_scripts(app: &AppHandle) {
    let target = user_script_dir();
    let script = target.join("cleanup.mjs");
    if script.is_file() {
        return;
    }
    let Some(src_dir) = bundled_script_dir(app) else {
        return;
    };
    if std::fs::create_dir_all(&target).is_err() {
        return;
    }
    for name in ["cleanup.mjs", "harness-rules.json", "README.md"] {
        let from = src_dir.join(name);
        if from.is_file() {
            let to = target.join(name);
            match std::fs::copy(&from, &to) {
                Ok(_) => crate::applog::log(&format!("清理脚本已铺到 {}", to.display())),
                Err(err) => crate::applog::log(&format!("清理脚本复制失败 {}: {err}", from.display())),
            }
        }
    }
}

/// 用户目录（可改）→ 资源目录（打包后）→ 源码目录（tauri dev）→ exe 旁边（手动解压的运行方式）
fn script_candidates(app: &AppHandle) -> Vec<PathBuf> {
    let mut out = vec![user_script_dir().join("cleanup.mjs")];
    if let Some(dir) = bundled_script_dir(app) {
        out.push(dir.join("cleanup.mjs"));
    }
    if let Some(dir) = option_env!("CARGO_MANIFEST_DIR") {
        out.push(
            PathBuf::from(dir)
                .join("..")
                .join("scripts")
                .join("harness-cleanup")
                .join("cleanup.mjs"),
        );
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(p) = exe.parent() {
            out.push(p.join("harness-cleanup").join("cleanup.mjs"));
            out.push(p.join("resources").join("harness-cleanup").join("cleanup.mjs"));
        }
    }
    out
}

/// 找 node 可执行文件：先看环境变量覆盖，再按平台的常见安装位置找，最后退回 PATH 里的 `node`。
/// 打包应用从 Finder / 桌面启动时拿不到 shell 的 PATH（mac 尤其明显），所以要显式列位置。
fn node_bin() -> std::ffi::OsString {
    if let Ok(explicit) = std::env::var("DEV_DECK_NODE") {
        if !explicit.trim().is_empty() {
            return explicit.into();
        }
    }
    #[cfg(target_os = "macos")]
    {
        for c in [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ] {
            if std::path::Path::new(c).is_file() {
                return c.into();
            }
        }
    }
    #[cfg(windows)]
    {
        // nvm / volta / 官方安装包：都不一定进了 PATH
        if let Ok(home) = std::env::var("USERPROFILE") {
            for c in [
                format!("{home}\\AppData\\Roaming\\nvm\\node.exe"),
                format!("{home}\\.volta\\bin\\node.exe"),
            ] {
                if std::path::Path::new(&c).is_file() {
                    return c.into();
                }
            }
        }
        for c in [
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Program Files (x86)\nodejs\node.exe",
        ] {
            if std::path::Path::new(c).is_file() {
                return c.into();
            }
        }
    }
    "node".into()
}

fn run_engine(app: &AppHandle, args: &[String]) -> Result<Value, String> {
    let script = script_candidates(app)
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "找不到 cleanup.mjs（应在 scripts/harness-cleanup/ 或安装目录 harness-cleanup/）".to_string())?;

    let mut cmd = Command::new(node_bin());
    cmd.arg(&script)
        .args(args)
        // 日志目录交给脚本，保证两边写在同一个地方（mac 是 Application Support，Windows 是 %APPDATA%）
        .arg("--log-dir")
        .arg(log_dir())
        .env("PYTHONIOENCODING", "utf-8")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd
        .output()
        .map_err(|e| format!("起不了 node：{e}（清理脚本需要本机装有 Node.js）"))?;

    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    let line = stdout
        .lines()
        .rev()
        .find(|l| l.trim_start().starts_with('{'))
        .ok_or_else(|| {
            format!(
                "清理脚本没有输出 JSON（exit={:?}）\n{}\n{}",
                out.status.code(),
                stdout.chars().take(400).collect::<String>(),
                stderr.chars().take(400).collect::<String>()
            )
        })?;

    let value: Value = serde_json::from_str(line).map_err(|e| format!("清理脚本输出无法解析：{e}"))?;
    if value.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        let err = value
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("未知错误")
            .to_string();
        return Err(err);
    }
    Ok(value)
}

/// 扫描比较慢（本机 16 个 harness 约 4 秒），所以只在用户主动点、或自动清理前调用。
#[tauri::command]
pub async fn harness_scan(
    app: AppHandle,
    keep_days: Option<u32>,
    only: Option<String>,
    include_confirm: Option<bool>,
) -> Result<Value, String> {
    let days = keep_days.unwrap_or_else(|| load_settings(&app).keep_days).clamp(1, 365);
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["--scan".to_string(), "--keep-days".to_string(), days.to_string()];
        if include_confirm.unwrap_or(false) {
            args.push("--include-confirm".to_string());
        }
        if let Some(o) = only {
            args.push("--only".to_string());
            args.push(o);
        }
        run_engine(&handle, &args)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn harness_clean(
    app: AppHandle,
    keep_days: Option<u32>,
    only: Option<String>,
    include_confirm: Option<bool>,
    trigger: Option<String>,
) -> Result<Value, String> {
    let days = keep_days.unwrap_or_else(|| load_settings(&app).keep_days).clamp(1, 365);
    let trigger = trigger.unwrap_or_else(|| "manual".to_string());
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec![
            "--clean".to_string(),
            "--keep-days".to_string(),
            days.to_string(),
            "--trigger".to_string(),
            trigger,
        ];
        if include_confirm.unwrap_or(false) {
            args.push("--include-confirm".to_string());
        }
        if let Some(o) = only {
            args.push("--only".to_string());
            args.push(o);
        }
        run_engine(&handle, &args)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ── 日志 ────────────────────────────────────────────────────────────────────

fn log_dir() -> PathBuf {
    let dir = crate::config::user_data_dir().join("cleanup-logs");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// 每轮清理的索引（由脚本写，这里只读）；文件被用户删过就直接返回空表
#[tauri::command]
pub fn harness_log_index() -> Value {
    let path = log_dir().join("index.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .unwrap_or_else(|| json!([]))
}

/// 上一次扫描的结果：打开面板时直接贴这份，不重扫磁盘
#[tauri::command]
pub fn harness_last_scan() -> Value {
    std::fs::read_to_string(log_dir().join("last-scan.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .unwrap_or(Value::Null)
}

#[tauri::command]
pub fn harness_log_read(file: String) -> Result<String, String> {
    let dir = log_dir();
    let target = PathBuf::from(&file);
    // 只允许读日志目录里的文件：这个参数会从界面传进来，不能让它读到别处
    let ok = target
        .parent()
        .map(|p| {
            std::fs::canonicalize(p)
                .ok()
                .zip(std::fs::canonicalize(&dir).ok())
                .map(|(a, b)| a == b)
                .unwrap_or(false)
        })
        .unwrap_or(false);
    if !ok {
        return Err("只能读清理日志目录里的文件".to_string());
    }
    std::fs::read_to_string(&target).map_err(|e| format!("读日志失败：{e}"))
}

#[tauri::command]
pub fn harness_open_log_dir(app: AppHandle) {
    let _ = app
        .opener()
        .open_path(log_dir().to_string_lossy().to_string(), None::<&str>);
}

// ── 定时 ────────────────────────────────────────────────────────────────────

/// 每 30 秒看一眼是不是到了设定的清理时刻。
/// 机器休眠时这个线程不动，醒来也不补跑 —— 用户要的是「每天一次」，不是「欠的补齐」。
pub fn start_scheduler(app: AppHandle) {
    // 先把脚本铺到用户可写目录：之后 run_engine 会优先跑那份，
    // 用户改规则 / 脚本不用重新打包 exe（安装目录那份只当模板）。
    ensure_user_scripts(&app);
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let s = load_settings(&app);
        if !s.auto_enabled {
            continue;
        }
        let now = chrono::Local::now();
        if now.format("%H:%M").to_string() != s.auto_time {
            continue;
        }
        let today = now.format("%Y-%m-%d").to_string();
        if s.last_auto_date.as_deref() == Some(today.as_str()) {
            continue;
        }
        // 先记账再跑：清理可能耗时几十秒，中途被杀不该在同一天重跑一次
        let mut next = s.clone();
        next.last_auto_date = Some(today);
        let _ = save_settings(&app, &next);

        let args = vec![
            "--clean".to_string(),
            "--keep-days".to_string(),
            next.keep_days.to_string(),
            "--trigger".to_string(),
            "auto".to_string(),
        ];
        match run_engine(&app, &args) {
            Ok(v) => {
                let reclaim = v
                    .get("totals")
                    .and_then(|t| t.get("reclaim"))
                    .and_then(|x| x.as_u64())
                    .unwrap_or(0);
                crate::applog::log(&format!("自动清理完成，释放 {:.1} MB", reclaim as f64 / 1048576.0));
            }
            Err(e) => crate::applog::log(&format!("自动清理失败：{e}")),
        }
    });
}
