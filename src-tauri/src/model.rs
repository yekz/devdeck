//! 与前端共享的数据结构（字段名与 TypeScript 版完全一致，camelCase 序列化）。
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServiceView {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub project: String,
    pub state: String,
    pub owner: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub subtitle: String,
    pub status: String,
    /// 瞬时探活 / 认领 / 重启提示（区别于右栏稳定的 status 标签）
    #[serde(default)]
    pub probe: String,
    /// 该服务落盘日志文件的绝对路径（前端「日志文件」按钮可用）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub logs_path: Option<String>,
    pub detail: String,
    pub can_start: bool,
    pub can_stop: bool,
    /// 这个服务占的端口（一个脚本可能起多个）
    #[serde(default)]
    pub ports: Vec<u16>,
    /// 进程树里的 pid（只在跑的时候有）
    #[serde(default)]
    pub pids: Vec<u32>,
    /// 端口筹码（含每个端口的名字、url、是否在听）
    #[serde(default)]
    pub entries: Vec<ServiceEntry>,
    pub auto_start: bool,
    pub since: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_path: Option<String>,
    pub order: usize,
    /// 「全量」这种批量快捷方式
    #[serde(default)]
    pub batch: bool,
    /// 批量行下面的成员服务 id（缩进显示用）
    #[serde(default)]
    pub members: Vec<String>,
    /// 挂掉是否自动重启（界面显示「重」）
    #[serde(default)]
    pub auto_restart: bool,
    /// 如果这一行是某个批量行的成员，这里放批量行的 id
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// 启动时发现端口被别的进程占着：端口号与占用者 pid（界面据此问要不要杀掉）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_pid: Option<u32>,
    /// 占用这个端口的全部进程
    #[serde(default)]
    pub blocked_pids: Vec<u32>,
    /// 实时 CPU 占用（整棵进程树 / 容器），百分比
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_pct: Option<f32>,
    /// 实时内存占用（字节）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mem_bytes: Option<u64>,
    /// 最近几行输出（列表最后一列用），最多 3 行
    #[serde(default)]
    pub tail: Vec<String>,
    /// true = 这条来自上次缓存，界面先按旧状态显示，后台正在核对
    #[serde(default)]
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GroupView {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub services: Vec<ServiceView>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PodmanStatus {
    pub available: bool,
    pub distro: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub groups: Vec<GroupView>,
    pub podman: PodmanStatus,
    pub running_count: usize,
    pub total_count: usize,
    pub last_tick: u64,
    pub config_errors: Vec<ConfigError>,
    pub settings: Settings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PodmanSettings {
    pub enabled: bool,
    pub distro: String,
    pub rootful: bool,
}

impl Default for PodmanSettings {
    fn default() -> Self {
        // Windows 的 podman 在 WSL 里，所以有发行版和 rootful 两个概念；
        // macOS 走 podman machine，这两个字段只为配置格式统一保留。
        #[cfg(windows)]
        {
            Self { enabled: true, distro: "Ubuntu".into(), rootful: true }
        }
        // macOS 上 podman 要先装二进制、再起一台 podman machine，属于可选功能：
        // 默认关掉，免得没装的人一打开面板就顶着一条红色「找不到 podman」。
        #[cfg(target_os = "macos")]
        {
            Self { enabled: false, distro: "podman-machine-default".into(), rootful: false }
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            Self { enabled: true, distro: "podman-machine-default".into(), rootful: false }
        }
    }
}

/// 面板内切换三个主视图的快捷键（服务 / 清理 / 设置）。
/// 只在本应用窗口里生效，不占全局快捷键；存进配置，重启后仍有效。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ViewShortcuts {
    pub panel: String,
    pub cleanup: String,
    pub settings: String,
}

impl Default for ViewShortcuts {
    fn default() -> Self {
        // Windows 上 Win+数字是任务栏系统快捷键，收不到；改用 Ctrl+数字。
        // macOS / Linux 用 Super（mac 上就是 Cmd）。
        #[cfg(windows)]
        let m = "Ctrl";
        #[cfg(not(windows))]
        let m = "Super";
        Self {
            panel: format!("{m}+1"),
            cleanup: format!("{m}+2"),
            settings: format!("{m}+3"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UiSettings {
    pub launch_at_login: bool,
    pub stop_commands_on_quit: bool,
    pub show_undeclared_containers: bool,
    pub error_icon: bool,
    pub auto_start_on_launch: bool,
    /// 定时探活：已启动的服务定期确认还在应答，发现假活就标红/重启
    pub health_check: bool,
    /// 打开/收起面板的全局快捷键，空字符串表示不启用
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    /// 主题：auto（跟随系统）/ light / dark
    #[serde(default = "default_theme")]
    pub theme: String,
    /// 面板内切换主视图的快捷键（Cmd/Ctrl + 1/2/3），可在设置里改
    #[serde(default)]
    pub view_shortcuts: ViewShortcuts,
}

fn default_theme() -> String {
    "auto".to_string()
}

fn default_hotkey() -> String {
    "Alt+Shift+D".to_string()
}

impl Default for UiSettings {
    fn default() -> Self {
        Self {
            launch_at_login: false,
            stop_commands_on_quit: false,
            show_undeclared_containers: true,
            error_icon: true,
            auto_start_on_launch: true,
            health_check: true,
            hotkey: default_hotkey(),
            theme: default_theme(),
            view_shortcuts: ViewShortcuts::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub scan_roots: Vec<String>,
    pub scan_depth: u32,
    pub podman: PodmanSettings,
    pub ui: UiSettings,
    pub auto_start: HashMap<String, bool>,
    /// 挂掉自动重启的用户覆盖值（按服务 id）
    pub auto_restart: HashMap<String, bool>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            scan_roots: default_scan_roots(),
            scan_depth: 2,
            podman: PodmanSettings::default(),
            ui: UiSettings::default(),
            auto_start: HashMap::new(),
            auto_restart: HashMap::new(),
        }
    }
}

/// 默认扫描根：Windows 看 `%USERPROFILE%\projects` 和存在的盘符；
/// macOS / Linux 看家目录下常见的代码目录，存在才加。
fn default_scan_roots() -> Vec<String> {
    let mut roots: Vec<String> = Vec::new();
    #[cfg(windows)]
    {
        if let Some(home) = std::env::var_os("USERPROFILE") {
            let base = std::path::PathBuf::from(home).join("projects");
            if base.is_dir() {
                roots.push(base.to_string_lossy().to_string());
            }
        }
        for cand in ["E:\\projects", "D:\\projects", "C:\\projects"] {
            if std::path::Path::new(cand).is_dir() && !roots.iter().any(|r| r.eq_ignore_ascii_case(cand)) {
                roots.push(cand.to_string());
            }
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let home = std::path::PathBuf::from(home);
            for rel in ["projects", "dev", "code", "src", "workspace", "GitHub"] {
                let base = home.join(rel);
                let text = base.to_string_lossy().to_string();
                if base.is_dir() && !roots.iter().any(|r| r == &text) {
                    roots.push(text);
                }
            }
        }
    }
    roots
}

/// devdeck.json 里声明的「一个入口」：脚本一次起多个服务时，每个端口一枚筹码
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortEntry {
    pub port: u16,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub hint: Option<String>,
}

/// 面板上渲染的筹码：多一个「这个端口现在在听吗」
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceEntry {
    pub port: u16,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub hint: Option<String>,
    #[serde(default)]
    pub live: bool,
}
/// devdeck.json 里的一个服务声明。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ServiceDef {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: Option<String>,
    pub cmd: Option<String>,
    pub cwd: Option<String>,
    pub port: Option<u16>,
    pub url: Option<String>,
    pub ready_regex: Option<String>,
    pub container: Option<String>,
    pub subtitle: Option<String>,
    pub shell: Option<String>,
    pub auto_start: Option<bool>,
    /// type = "batch" 时，要一起启停的成员 id
    #[serde(default)]
    pub members: Option<Vec<String>>,
    /// "devdeck"（默认）：DevDeck 检查端口占用并拦下；"self"：接入方脚本自己回收端口，DevDeck 不管
    #[serde(default)]
    pub port_check: Option<String>,
    /// 进程意外挂掉时是否自动重启
    #[serde(default)]
    pub auto_restart: Option<bool>,
    /// 接入方自己写的日志文件（相对项目根，支持 * 通配），DevDeck 会跟着尾部输出
    #[serde(default)]
    pub log_files: Option<Vec<String>>,
    /// 一个脚本拉起多个服务时，可以一次声明多个端口
    #[serde(default)]
    pub ports: Option<Vec<u16>>,
    /// 端口筹码：每个入口带名字和自己的 url（推荐写法）
    #[serde(default)]
    pub entries: Option<Vec<PortEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DevdeckFile {
    pub version: Option<u32>,
    pub project: Option<String>,
    pub services: Vec<ServiceDef>,
}

#[derive(Debug, Clone, Default)]
pub struct Project {
    pub dir: String,
    pub file: String,
    pub name: String,
    pub services: Vec<ServiceDef>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ActionResult {
    pub fn ok() -> Self {
        Self { ok: true, error: None }
    }
    pub fn err(msg: impl Into<String>) -> Self {
        Self { ok: false, error: Some(msg.into()) }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub written: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub services: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 「新增项目」的第一步：只扫描、不落盘，让用户勾选要注册的服务。
#[derive(Debug, Clone, Serialize)]
pub struct ImportPreview {
    pub project: String,
    pub services: Vec<ServiceDef>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogChunk {
    pub service_id: String,
    pub lines: Vec<String>,
    pub state: String,
}

impl Default for Snapshot {
    fn default() -> Self {
        Snapshot {
            groups: Vec::new(),
            podman: PodmanStatus::default(),
            running_count: 0,
            total_count: 0,
            last_tick: 0,
            config_errors: Vec::new(),
            settings: Settings::default(),
        }
    }
}
