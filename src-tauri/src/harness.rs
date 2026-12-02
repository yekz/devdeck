//! Harness Cleanup —— 清理逻辑全部在 exe 外（`scripts/harness-cleanup/cleanup.mjs`）。
//!
//! 这里只做四件事：起脚本、解析它吐的单行 JSON、把每轮日志索引读回来、到点触发。
//! 为什么不在 Rust 里遍历磁盘删文件：规则（哪个目录能清、什么算缓存、哪些 sqlite 不能碰）
//! 会一直变，放在外部脚本里改完就能生效，不用重新打包 exe。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter, Manager};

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

/// 规则文件的 version 字段（读不出来返回 None）。
fn rules_version(path: &std::path::Path) -> Option<u64> {
    let text = std::fs::read_to_string(path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    json.get("version")?.as_u64()
}

/// 内容一样就不写，避免每次启动都刷一遍磁盘、刷一堆日志。
fn copy_if_changed(from: &std::path::Path, to: &std::path::Path) -> bool {
    if !from.is_file() {
        return false;
    }
    if let (Ok(a), Ok(b)) = (std::fs::read(from), std::fs::read(to)) {
        if a == b {
            return false;
        }
    }
    match std::fs::copy(from, to) {
        Ok(_) => {
            crate::applog::log(&format!("清理脚本已更新 {}", to.display()));
            true
        }
        Err(err) => {
            crate::applog::log(&format!("清理脚本复制失败 {}: {err}", from.display()));
            false
        }
    }
}

/// 把打包进去的清理脚本铺到用户目录（用户可写，改规则不用重装）。
///
/// 以前是「文件存在就整个跳过」，结果发版新增的规则永远到不了老用户手里——
/// 用户那份 script_candidates 里排第一，会把打包的新版本挡住。现在分两种：
/// - cleanup.mjs 是引擎，必须和规则配套，每次都以打包版本为准；
/// - harness-rules.json 只在打包版本 version 更大时覆盖，用户手改过的（版本号自己往上加）留住。
pub fn ensure_user_scripts(app: &AppHandle) {
    let target = user_script_dir();
    let Some(src_dir) = bundled_script_dir(app) else {
        return;
    };
    if std::fs::create_dir_all(&target).is_err() {
        return;
    }
    for name in ["cleanup.mjs", "README.md"] {
        copy_if_changed(&src_dir.join(name), &target.join(name));
    }
    let bundled_rules = src_dir.join("harness-rules.json");
    let user_rules = target.join("harness-rules.json");
    let replace = match (rules_version(&user_rules), rules_version(&bundled_rules)) {
        (None, _) => true,
        (Some(user), Some(bundled)) => bundled > user,
        (Some(_), None) => false,
    };
    if replace {
        if !user_rules.is_file() {
            crate::applog::log("清理规则已铺好");
        }
        copy_if_changed(&bundled_rules, &user_rules);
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

/// 平台上的 node 可执行文件名
#[cfg(windows)]
const NODE_EXE: &str = "node.exe";
#[cfg(not(windows))]
const NODE_EXE: &str = "node";

/// 用户主目录。Windows 用 USERPROFILE，其余用 HOME。
fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let key = "USERPROFILE";
    #[cfg(not(windows))]
    let key = "HOME";
    std::env::var_os(key)
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
}

/// 把 `v24.14.1` / `24.14.1` 这种目录名拆成可比较的数字段。
/// 直接按字符串倒序会让 v9 排在 v24 前面，所以必须数值比较。
fn version_key(name: &str) -> Vec<u32> {
    name.trim_start_matches('v')
        .split('.')
        .map(|s| {
            s.chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<u32>()
                .unwrap_or(0)
        })
        .collect()
}

/// 扫一个版本管理器目录，取版本号最高的那个 node。
///
/// nvm / fnm / asdf / mise 都是「一堆版本目录 + 里面同一条相对路径」，
/// 用户切到哪个版本我们猜不到，所以选最高的：新装的通常就是能用的。
fn newest_in(root: &std::path::Path, rel: &str) -> Option<PathBuf> {
    let mut best: Option<(Vec<u32>, PathBuf)> = None;
    for entry in std::fs::read_dir(root).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let candidate = entry.path().join(rel);
        if !candidate.is_file() {
            continue;
        }
        let key = version_key(&name);
        if best.as_ref().is_none_or(|(k, _)| key > *k) {
            best = Some((key, candidate));
        }
    }
    best.map(|(_, p)| p)
}

/// 版本管理器目录布局：(相对 home 的根, 根下每个版本目录里 node 的相对路径)。
/// nvm / fnm / asdf / mise 都是「一堆版本目录 + 里面同一条相对路径」的形状。
#[cfg(windows)]
const VERSION_MANAGER_LAYOUTS: &[(&str, &str)] = &[
    ("AppData/Roaming/nvm", "node.exe"),
    ("AppData/Roaming/fnm/node-versions", "installation/node.exe"),
    (".volta/tools/image/node", "bin/node.exe"),
];
#[cfg(not(windows))]
const VERSION_MANAGER_LAYOUTS: &[(&str, &str)] = &[
    (".nvm/versions/node", "bin/node"),
    (".fnm/node-versions", "installation/bin/node"),
    (".local/share/fnm/node-versions", "installation/bin/node"),
    (".asdf/installs/nodejs", "bin/node"),
    (".local/share/mise/installs/node", "bin/node"),
    ("Library/Application Support/fnm/node-versions", "installation/bin/node"),
];

/// 固定路径候选（按命中优先级排列），不含环境变量覆盖。
///
/// 纯函数：home 由调用方给，测试可以传任意目录，不碰进程环境变量
/// （改 env 的测试在并行跑时会互相污染）。
fn node_candidates(home: Option<&std::path::Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "macos")]
    {
        for c in [
            "/opt/homebrew/bin/node",
            "/opt/homebrew/opt/node/bin/node",
            "/usr/local/bin/node",
            "/usr/local/opt/node/bin/node",
            "/usr/bin/node",
        ] {
            out.push(PathBuf::from(c));
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for c in ["/usr/local/bin/node", "/usr/bin/node", "/snap/bin/node"] {
            out.push(PathBuf::from(c));
        }
    }
    #[cfg(windows)]
    {
        for c in [
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Program Files (x86)\nodejs\node.exe",
        ] {
            out.push(PathBuf::from(c));
        }
    }

    let Some(home) = home else { return out };
    out.extend(home_node_candidates(home));
    out
}

/// 只依赖 home 目录的 node 候选：包管理器 shim 与各版本管理器布局。
///
/// 从 [`node_candidates`] 里拆出来是为了让测试能**只**验证这一层：
/// 固定路径候选（`/usr/local/bin/node`、`C:\Program Files\nodejs\node.exe`）
/// 在开发机与 CI runner 上通常真实存在，会盖住假 home 的结果，
/// 让「假 home 里找到 nvm 的 node」这类断言永远走不到。
fn home_node_candidates(home: &std::path::Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();

    // 包管理器 / shim 之类的直接路径
    for rel in [
        ".volta/bin",
        ".asdf/shims",
        ".local/bin",
        ".local/share/mise/shims",
        ".nvm/current/bin",
        "n/bin",
    ] {
        out.push(home.join(rel).join(NODE_EXE));
    }

    // 版本管理器：扫目录挑版本最高的那个
    for (root, rel) in VERSION_MANAGER_LAYOUTS {
        if let Some(p) = newest_in(&home.join(root), rel) {
            out.push(p);
        }
    }

    out
}

/// 纯解析逻辑：覆盖值 → 候选清单里第一个真实存在的文件 → 裸 `node`。
///
/// 抽出纯函数是为了让测试能构造任意 home 目录，不依赖本机装了什么、
/// 也不用改进程环境变量。
fn resolve_node(override_path: Option<&str>, home: Option<&std::path::Path>) -> std::ffi::OsString {
    resolve_from(override_path, node_candidates(home))
}

/// 同 [`resolve_node`]，但只扫 home 下的候选（不碰 `/usr/local/bin/node` 这类固定路径）。
///
/// 测试用：固定路径在开发机与 CI runner 上通常真实存在，会盖住假 home 的结果。
#[cfg(test)]
fn resolve_node_from_home_only(home: &std::path::Path) -> std::ffi::OsString {
    resolve_from(None, home_node_candidates(home))
}

/// 覆盖值 → 候选清单里第一个真实存在的文件 → 裸 `node`。
fn resolve_from(
    override_path: Option<&str>,
    candidates: Vec<PathBuf>,
) -> std::ffi::OsString {
    if let Some(explicit) = override_path {
        let explicit = explicit.trim();
        if !explicit.is_empty() && std::path::Path::new(explicit).is_file() {
            return explicit.into();
        }
    }
    for c in candidates {
        if c.is_file() {
            return c.into_os_string();
        }
    }
    "node".into()
}

/// 找 node 可执行文件：环境变量覆盖 → 固定位置 / 版本管理器目录 → PATH 里的 `node`。
///
/// 打包应用从 Finder / 桌面启动时拿不到 shell 的 PATH（mac 尤其明显），
/// 而 nvm 这类版本管理器把 node 放在 `~/.nvm/versions/node/vXX/bin/` 这种
/// 绝不进系统 PATH 的地方——只认 homebrew 那几个固定路径是不够的（实测踩过：
/// 用户机器上 `/opt/homebrew/bin/node`、`/usr/local/bin/node`、`/usr/bin/node`
/// 全不存在，于是退回裸 `node` 直接 os error 2，清理功能整块不可用）。
fn node_bin() -> std::ffi::OsString {
    let explicit = std::env::var("DEV_DECK_NODE").ok();
    let home = home_dir();
    resolve_node(explicit.as_deref(), home.as_deref())
}

/// 每轮清理一个短 id：进度事件和完成事件都带着它，前端可以判断
/// 「这是我自己点的那次」还是「定时器在后台跑的那次」。
fn new_run_id() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{ms:x}")
}

/// 清理进度的广播名。前端 listen 它来画进度条。
pub const PROGRESS_EVENT: &str = "devdeck:cleanup-progress";
/// 一轮清理/扫描结束（含自动清理）后广播，前端据此重读 lastScan 与日志索引。
pub const DONE_EVENT: &str = "devdeck:cleanup-done";

/// 跑清理脚本。`run_id` 有值时把它塞进每条进度里，前端可以据此区分「我点的那次」
/// 和后台定时器发起的那次。
fn run_engine_with(app: &AppHandle, args: &[String], run_id: Option<&str>) -> Result<Value, String> {
    let script = script_candidates(app)
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "找不到 cleanup.mjs（应在 scripts/harness-cleanup/ 或安装目录 harness-cleanup/）".to_string())?;

    let node = node_bin();
    let mut cmd = Command::new(&node);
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

    let mut child = cmd.spawn().map_err(|e| {
        // 到这一步说明连探测到的路径都起不来：要么没装 Node，要么装法我们还没覆盖到。
        // 提示里带上试过的路径，用户才能一眼看出问题在哪（而不是一句 os error 2）。
        let tried = if node.to_string_lossy() == "node" {
            "PATH 里的 node".to_string()
        } else {
            node.to_string_lossy().to_string()
        };
        format!(
            "起不了 node：{e}（试过 {tried}；清理脚本需要本机装有 Node.js，用 nvm 等版本管理器装的请确认已装某个版本，或设环境变量 DEV_DECK_NODE 指向 node 可执行文件）"
        )
    })?;

    // stderr 里是逐行进度 JSON：边跑边读、边读边广播，界面才有东西可画。
    // 读线程要独立于 stdout，否则子进程把 stderr 管道写满就会互相卡死。
    let stderr_handle = child.stderr.take().map(|stderr| {
        let app = app.clone();
        let run_id = run_id.map(|s| s.to_string());
        std::thread::spawn(move || {
            use std::io::BufRead;
            let reader = std::io::BufReader::new(stderr);
            let mut rest = String::new();
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                // 非 JSON 的 stderr 是诊断信息，留着拼进错误消息
                match serde_json::from_str::<Value>(trimmed) {
                    Ok(mut v) if v.get("type").and_then(|t| t.as_str()) == Some("progress") => {
                        if let Some(id) = &run_id {
                            if let Some(obj) = v.as_object_mut() {
                                obj.insert("runId".into(), Value::String(id.clone()));
                            }
                        }
                        let _ = app.emit(PROGRESS_EVENT, v);
                    }
                    _ => {
                        if rest.len() < 2000 {
                            rest.push_str(trimmed);
                            rest.push('\n');
                        }
                    }
                }
            }
            rest
        })
    });

    let output = child
        .wait_with_output()
        .map_err(|e| format!("等待清理脚本结束失败：{e}"))?;
    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr_all = format!("{stderr_text}{}", String::from_utf8_lossy(&output.stderr));
    let line = stdout
        .lines()
        .rev()
        .find(|l| l.trim_start().starts_with('{'))
        .ok_or_else(|| {
            format!(
                "清理脚本没有输出 JSON（exit={:?}）\n{}\n{}",
                output.status.code(),
                stdout.chars().take(400).collect::<String>(),
                stderr_all.chars().take(400).collect::<String>()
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
    run_id: Option<String>,
) -> Result<Value, String> {
    let days = keep_days.unwrap_or_else(|| load_settings(&app).keep_days).clamp(1, 365);
    let handle = app.clone();
    // 前端发起时带上自己生成的 runId：done 事件回到前端时能认出「这轮是我点的」
    let run_id = run_id.unwrap_or_else(new_run_id);
    let rid = run_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["--scan".to_string(), "--keep-days".to_string(), days.to_string()];
        if include_confirm.unwrap_or(false) {
            args.push("--include-confirm".to_string());
        }
        if let Some(o) = only {
            args.push("--only".to_string());
            args.push(o);
        }
        let value = run_engine_with(&handle, &args, Some(&rid))?;
        let _ = handle.emit(
            DONE_EVENT,
            json!({ "runId": rid, "action": "scan", "trigger": "manual", "result": value }),
        );
        Ok(value)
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
    run_id: Option<String>,
) -> Result<Value, String> {
    let days = keep_days.unwrap_or_else(|| load_settings(&app).keep_days).clamp(1, 365);
    let trigger = trigger.unwrap_or_else(|| "manual".to_string());
    let handle = app.clone();
    // 前端发起时带上自己生成的 runId；定时器发起的没有，由后端自己造一个
    let run_id = run_id.unwrap_or_else(new_run_id);
    let rid = run_id.clone();
    // 单条清理的结果只含那一个 harness，事件里带上 only，前端才知道该 merge 而非整表替换
    let only_id = only.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec![
            "--clean".to_string(),
            "--keep-days".to_string(),
            days.to_string(),
            "--trigger".to_string(),
            trigger.clone(),
        ];
        if include_confirm.unwrap_or(false) {
            args.push("--include-confirm".to_string());
        }
        if let Some(o) = only {
            args.push("--only".to_string());
            args.push(o);
        }
        let value = run_engine_with(&handle, &args, Some(&rid))?;
        let _ = handle.emit(
            DONE_EVENT,
            json!({ "runId": rid, "action": "clean", "trigger": trigger, "only": only_id, "result": value }),
        );
        Ok(value)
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
pub fn harness_open_log_dir() -> Result<(), String> {
    let dir = log_dir();
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return Err(format!("建不了日志目录 {}：{e}", dir.display()));
    }
    crate::proc::open_path(&dir)
}

// ── 定时 ────────────────────────────────────────────────────────────────────

/// 每 30 秒看一眼是不是到了设定的清理时刻。
/// 机器休眠时这个线程不动，醒来也不补跑 —— 用户要的是「每天一次」，不是「欠的补齐」。
pub fn start_scheduler(app: AppHandle) {
    // 先把脚本铺到用户可写目录：清理时会优先跑那份，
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
        let run_id = new_run_id();
        match run_engine_with(&app, &args, Some(&run_id)) {
            Ok(v) => {
                let reclaim = v
                    .get("totals")
                    .and_then(|t| t.get("reclaim"))
                    .and_then(|x| x.as_u64())
                    .unwrap_or(0);
                crate::applog::log(&format!("自动清理完成，释放 {:.1} MB", reclaim as f64 / 1048576.0));
                // 界面可能正开着：告诉它刷新，否则用户看到的是清理前的旧台账
                let _ = app.emit(
                    DONE_EVENT,
                    json!({ "runId": run_id, "action": "clean", "trigger": "auto", "result": v }),
                );
            }
            Err(e) => crate::applog::log(&format!("自动清理失败：{e}")),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_key_sorts_numerically_not_lexically() {
        // 关键回归点：字符串比较会让 v9 排在 v24 前面
        assert!(version_key("v24.14.1") > version_key("v9.11.2"));
        assert!(version_key("v24.14.1") > version_key("v24.9.0"));
        assert_eq!(version_key("v24.14.1"), version_key("24.14.1"));
        assert_eq!(version_key("v18"), vec![18]);
    }

    fn tmp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "devdeck-node-{}-{}-{tag}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn newest_in_picks_highest_version_directory() {
        let root = tmp_root("newest");
        for v in ["v9.11.2", "v24.14.1", "v18.20.0"] {
            let bin = root.join(v).join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("node"), b"").unwrap();
        }
        // 干扰项：没有 node 的目录不该被选中
        std::fs::create_dir_all(root.join("v99.0.0")).unwrap();

        let picked = newest_in(&root, "bin/node").expect("应找到一个 node");
        assert!(
            picked.to_string_lossy().contains("v24.14.1"),
            "应选最高版本而不是字典序最大，实际 {}",
            picked.display()
        );
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn newest_in_ignores_dirs_without_the_binary() {
        let root = tmp_root("empty");
        std::fs::create_dir_all(root.join("v20.0.0")).unwrap();
        assert!(newest_in(&root, "bin/node").is_none());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn newest_in_tolerates_missing_root() {
        assert!(newest_in(&PathBuf::from("/definitely/not/here"), "bin/node").is_none());
    }

    #[test]
    fn override_wins_only_when_it_points_at_a_real_file() {
        let root = tmp_root("override");
        let fake = root.join("custom-node");
        std::fs::write(&fake, b"").unwrap();

        assert_eq!(
            resolve_node(Some(fake.to_str().unwrap()), None),
            fake.clone().into_os_string(),
            "指向真实文件时覆盖必须生效"
        );

        // 指向不存在的路径不能盲信，否则用户写错一个字符就整块不可用
        let missing = root.join("nope");
        assert_ne!(
            resolve_node(Some(missing.to_str().unwrap()), None),
            missing.into_os_string()
        );

        // 空白串当作没设
        assert_ne!(resolve_node(Some("   "), None), std::ffi::OsString::from("   "));

        std::fs::remove_dir_all(&root).ok();
    }

    // 下面三条构造的是 POSIX 的 `.nvm/versions/node/vXX/bin/node` 布局，并且假设
    // 「系统上没有任何固定路径的 node」——两条前提在 Windows 上都不成立：
    // ① Windows 的 VERSION_MANAGER_LAYOUTS 是 AppData/Roaming/nvm + node.exe，不是这个布局；
    // ② 本机 C:\Program Files\nodejs\node.exe 真实存在且排在候选首位，resolve_node
    //    直接返回它，根本走不到假 home。所以只在 unix 上跑，Windows 用下面那条
    //    resolution_finds_node_in_windows_nvm_home 覆盖自己的布局。
    #[cfg(not(windows))]
    #[test]
    fn resolution_finds_node_inside_a_fake_nvm_home() {
        // 复现用户机器的形状：home 下只有 nvm 的版本目录，没有任何固定路径命中。
        let root = tmp_root("nvmhome");
        let bin = root.join(".nvm/versions/node/v24.14.1/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("node"), b"").unwrap();

        let found = resolve_node_from_home_only(&root);
        assert!(
            found.to_string_lossy().ends_with(".nvm/versions/node/v24.14.1/bin/node"),
            "应解析到 nvm 里的 node，实际 {}",
            found.to_string_lossy()
        );

        std::fs::remove_dir_all(&root).ok();
    }

    #[cfg(not(windows))]
    #[test]
    fn resolution_prefers_highest_nvm_version() {
        let root = tmp_root("nvmpick");
        for v in ["v9.11.2", "v24.14.1", "v18.20.0"] {
            let bin = root.join(".nvm/versions/node").join(v).join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("node"), b"").unwrap();
        }
        let found = resolve_node_from_home_only(&root).to_string_lossy().to_string();
        assert!(found.contains("v24.14.1"), "应选最高版本，实际 {found}");
        std::fs::remove_dir_all(&root).ok();
    }

    // Windows 的固定候选（C:\Program Files\nodejs\node.exe）无条件排在最前，
    // 本机又真的装了 node，所以「没有任何候选」这个前提在 Windows 上不成立；
    // 裸 "node" 兜底只在 unix 上可达。
    #[cfg(not(windows))]
    #[test]
    fn resolution_falls_back_to_bare_node_without_any_candidate() {
        let root = tmp_root("emptyhome");
        // home 里什么都没有：不该 panic，退回裸 "node" 交给 PATH。
        // 只看 home 层，避免 CI runner 上真实存在的 /usr/local/bin/node 抢先命中。
        assert_eq!(resolve_node_from_home_only(&root), std::ffi::OsString::from("node"));
        std::fs::remove_dir_all(&root).ok();
    }

    /// Windows 的版本管理器布局清单必须覆盖 nvm / fnm / volta。
    /// 上面三条 resolve_node 测试在 Windows 上被固定路径候选挡住、不可达，
    /// 这一条直接校验常量本身，保证 Windows 用户不会被漏掉。
    #[cfg(windows)]
    #[test]
    fn windows_version_manager_layouts_cover_common_managers() {
        let roots: Vec<&str> = VERSION_MANAGER_LAYOUTS.iter().map(|(r, _)| *r).collect();
        assert!(roots.iter().any(|r| r.contains("nvm")), "缺 nvm 扫描布局");
        assert!(roots.iter().any(|r| r.contains("fnm")), "缺 fnm 扫描布局");
        assert!(roots.iter().any(|r| r.contains("volta")), "缺 volta 扫描布局");
    }

    #[test]
    fn version_manager_layouts_cover_the_common_managers() {
        // 这是「扫描目录」那一路的配置清单：漏掉谁，谁的用户就解析不到。
        // 查常量而不是 node_candidates()，因为后者只在目录真实存在时才含这些项。
        let roots: Vec<&str> = VERSION_MANAGER_LAYOUTS.iter().map(|(r, _)| *r).collect();
        let has = |needle: &str| roots.iter().any(|r| r.contains(needle));

        #[cfg(unix)]
        {
            assert!(has(".nvm/versions/node"), "缺 nvm 扫描布局");
            assert!(has(".fnm/node-versions"), "缺 fnm 扫描布局");
            assert!(has(".asdf/installs/nodejs"), "缺 asdf 扫描布局");
            assert!(has(".local/share/mise/installs/node"), "缺 mise 扫描布局");
        }
    }

    #[test]
    fn candidates_cover_shim_paths_of_version_managers() {
        // 这一路是「固定位置」：volta / asdf / mise 的 shim 不扫目录，
        // 直接拼路径，所以必须无条件出现在候选清单里。
        let root = PathBuf::from("/tmp/devdeck-fake-home");
        let list = node_candidates(Some(&root));
        let has = |needle: &str| list.iter().any(|p| p.to_string_lossy().contains(needle));

        #[cfg(unix)]
        {
            assert!(has(".volta/bin"), "缺 volta shim 候选");
            assert!(has(".asdf/shims"), "缺 asdf shim 候选");
            assert!(has("mise/shims"), "缺 mise shim 候选");
            assert!(has(".nvm/current/bin"), "缺 nvm current 候选");
        }
    }

    #[test]
    fn real_home_resolves_to_an_executable_node() {
        // 本机断言：真实 HOME 下解析出的 node 必须真实存在且可执行。
        // 若本机根本没装 Node，这条退化为只看非空（下面 assert 已覆盖）。
        let found = node_bin();
        let text = found.to_string_lossy().to_string();
        if text != "node" {
            let p = std::path::Path::new(&found);
            assert!(p.is_file(), "解析到不存在的路径：{text}");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(p).unwrap().permissions().mode();
                assert!(mode & 0o111 != 0, "解析到的 node 不可执行：{text}");
            }
            eprintln!("[real-home] node = {text}");
        } else {
            eprintln!("[real-home] 退回裸 node（本机可能没装）");
        }
    }

    #[test]
    fn node_bin_never_returns_an_empty_path() {
        // 兜底必须是个能交给 Command::new 的非空值
        assert!(!node_bin().to_string_lossy().trim().is_empty());
    }
}
