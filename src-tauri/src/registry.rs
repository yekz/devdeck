//! 服务注册表：把发现的 devdeck.json 变成可操作的服务，维护状态机、进程、日志与 Podman 同步。
use crate::config::{RuntimeRecord, RuntimesStore};
use crate::discovery::{DiscoveredProject, DiscoveryResult};
use crate::logs::LogBuffer;
use crate::model::*;
use crate::podman::{self, Container};
use crate::proc;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 容器这类「哪台机器都能用」的服务统一挂在全局分组里
pub const GLOBAL_GROUP: &str = "全局";

pub const START_TIMEOUT_MS: u64 = 60_000;
/// 声明了 url 的服务，HTTP 探不通时最多等这么久；超过就退回端口判据（原因里标注 HTTP 未应答）。
/// 比 START_TIMEOUT_MS 短得多：端口都已经在听了，没必要让用户干等满一分钟。
pub const HTTP_GRACE_MS: u64 = 12_000;
/// 定时探活：面板开着时勤一点，收起来后稀一点
pub const HEALTH_VISIBLE_MS: u64 = 5_000;
pub const HEALTH_HIDDEN_MS: u64 = 20_000;
/// 连续几次没应答才判定「假活」，避免一次 GC 抖动就报警
pub const HEALTH_FAILS: u32 = 3;
pub const PODMAN_VISIBLE_MS: u64 = 5_000;
pub const PODMAN_HIDDEN_MS: u64 = 30_000;
pub const PODMAN_BACKOFF_MS: u64 = 120_000;
/// podman list 成功但 stats 迟迟不回时的兜底超时：否则 pending 永远挂着，容器状态再也不刷新
pub const PODMAN_STATS_TIMEOUT_MS: u64 = 15_000;
/// 自动重启的最大连续尝试次数，超过就停下来等人看
pub const MAX_RESTARTS: u32 = 8;

/// 杀掉占着端口的进程，并等内核真的把端口释放掉。
/// 只杀一次就立刻启动，很容易被 vite 的 strictPort 撞回 EADDRINUSE：进程退出、句柄回收、
/// 端口从 LISTENING 消失之间有几十到几百毫秒的窗口。最多三轮，仍然占着就返回 false。
pub fn force_free_port(port: u16) -> bool {
    force_free_port_for(port, "")
}

/// 同上，但每一步都写进 DevDeck 日志：谁占着端口、杀了哪些 pid、等了多久、最后空没空。
/// 强启是唯一会「主动结束别人进程」的动作，用户必须能在日志里看清楚到底动了谁。
pub fn force_free_port_for(port: u16, label: &str) -> bool {
    let say = |msg: String| {
        if !label.is_empty() {
            crate::applog::log(format!("{label} · {msg}"));
        }
    };
    if !proc::probe_port(port) {
        say(format!("端口 {port} 本来就空着"));
        return true;
    }
    for round in 1..=3u32 {
        let pids = proc::port_owner_pids(port);
        if pids.is_empty() {
            say(format!(
                "端口 {port} 还在监听，但查不到占用它的进程（可能权限不够）"
            ));
            return false;
        }
        // 强启是唯一会主动结束别人进程的动作：先把进程名亮出来，系统关键进程直接拒绝，
        // 免得手滑把 svchost / lsass 这种端口宿主当成自家 dev server 杀掉。
        let named = pids
            .iter()
            .map(|p| match proc::pid_name(*p) {
                Some(n) if !n.is_empty() => format!("{p}({n})"),
                _ => p.to_string(),
            })
            .collect::<Vec<_>>()
            .join("、");
        if let Some((pid, name)) = pids
            .iter()
            .find_map(|p| proc::pid_name(*p).map(|n| (*p, n)))
            .filter(|(_, n)| is_system_process(n))
        {
            say(format!(
                "端口 {port} 的占用者是系统进程 {name}（pid {pid}），拒绝强启；请手动确认后再处理"
            ));
            return false;
        }
        say(format!("端口 {port} 被 {named} 占着，开始结束它（第 {round} 轮）"));
        for pid in &pids {
            proc::kill_tree(*pid);
            say(format!("已结束 pid {pid}（{}）", kill_note()));
        }
        let start = std::time::Instant::now();
        while proc::probe_port(port) && start.elapsed() < Duration::from_millis(1500) {
            std::thread::sleep(Duration::from_millis(100));
        }
        if !proc::probe_port(port) {
            say(format!(
                "端口 {port} 已释放（{:.1}s）",
                start.elapsed().as_secs_f32()
            ));
            return true;
        }
        say(format!("端口 {port} 第 {round} 轮还没释放，再试一次"));
    }
    say(format!("3 轮之后端口 {port} 仍被占用"));
    false
}

/// 结束进程树用的手法，只用来写日志（实现见 proc::kill_tree）。
fn kill_note() -> &'static str {
    #[cfg(windows)]
    {
        "taskkill /T /F"
    }
    #[cfg(unix)]
    {
        "SIGTERM → SIGKILL（整个进程组）"
    }
    #[cfg(not(any(windows, unix)))]
    {
        "结束进程"
    }
}

/// 系统进程白名单：这些进程占着端口多半是系统服务，强启杀掉会连带影响整机。
fn is_system_process(name: &str) -> bool {
    let n = name.trim().trim_end_matches(".exe").to_ascii_lowercase();
    matches!(
        n.as_str(),
        "system" | "system idle process" | "smss" | "csrss" | "wininit" | "winlogon"
            | "services" | "lsass" | "svchost" | "dwm" | "explorer" | "spoolsv" | "audiodg"
            | "fontdrvhost" | "sihost" | "taskhostw" | "runtimebroker" | "searchindexer"
    )
}

/// 停下服务后要不要顺手清端口：只清「自己管端口」的服务声明过的端口。
/// `npm run dev` 会套 npm → node 好几层，结束进程树偶尔只带走中间层，
/// 剩下的 vite 一直占着端口，下一次「启动」就成了「端口被占」，用户看到的就是「强启没用」。
fn should_sweep_port(port: Option<u16>, self_managed: bool) -> Option<u16> {
    if self_managed {
        return None;
    }
    port
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn id_for(project_dir: &Path, def: &ServiceDef) -> String {
    if def.kind == "podman" {
        format!("podman:{}", def.container.clone().unwrap_or_default())
    } else {
        format!("{}:{}:{}", def.kind, project_dir.to_string_lossy(), def.id)
    }
}

pub fn group_name(kind: &str, project: &str) -> String {
    if kind == "podman" {
        GLOBAL_GROUP.to_string()
    } else {
        project.to_string()
    }
}

/// 全局分组永远排第一，其余按名字排
pub fn group_sort_key(name: &str) -> (bool, String) {
    (name != GLOBAL_GROUP, name.to_string())
}

pub fn all_ports(def: &ServiceDef) -> Vec<u16> {
    if let Some(entries) = &def.entries {
        if !entries.is_empty() {
            return entries.iter().map(|e| e.port).collect();
        }
    }
    if let Some(list) = &def.ports {
        if !list.is_empty() {
            return list.clone();
        }
    }
    def.port.into_iter().collect()
}

/// 一个脚本拉起多个服务时，声明的端口全在听才算就绪
/// vite/nuxt 之类默认只绑 `::1`。配置里写的是 127.0.0.1 时，点开就是空页面，
/// 所以按实际监听改主机名：只有 IPv6 活着就换成 localhost（浏览器能解析到 ::1）。
pub fn reachable_url(port: u16, url: Option<&str>) -> Option<String> {
    let url = url?;
    if !url.contains("127.0.0.1") {
        return Some(url.to_string());
    }
    if proc::probe_host("127.0.0.1", port) || !proc::probe_host("::1", port) {
        return Some(url.to_string());
    }
    Some(url.replace("127.0.0.1", "localhost"))
}

pub fn ports_ready(ports: &[u16]) -> bool {
    ports.iter().all(|p| proc::probe_port(*p))
}

pub fn first_port(ports: &str) -> Option<u16> {
    let host = ports.split("->").next()?;
    host.split(',').next()?.trim().parse::<u16>().ok()
}

/// 重启后认领旧进程的三种结论。
/// podman 一次轮询拆成两拍：容器列表先回来让 MySQL 立刻出现，stats 慢慢补。
enum PodMsg {
    List(Vec<Container>),
    Stats(HashMap<String, podman::ContainerStat>),
    Err(String),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Adoption {
    /// 进程活着、端口在听、HTTP 也应答 → 直接显示运行中
    Running,
    /// 端口在听但服务不应答（僵尸进程）→ 交给「强启」让用户决定杀不杀
    Blocked,
    /// 进程没了或端口没在听 → 丢掉记录
    Stale,
}

pub fn adoption(alive: bool, port_ok: bool, url_ok: bool) -> Adoption {
    if !alive || !port_ok {
        Adoption::Stale
    } else if url_ok {
        Adoption::Running
    } else {
        Adoption::Blocked
    }
}

fn join_pids(pids: &[u32]) -> String {
    pids.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", ")
}

/// 「起来了」的判据。声明了 url 的服务默认必须 HTTP 应答，否则端口/日志命中都不算数。
///
/// `http_grace` 是给「探不通但确实活着」的服务留的降级口：
/// 有些服务要 Host 头路由、要认证、或者只在自己解析得到的地址上应答，
/// 裸 TCP 发一个 `GET /` 永远拿不到 `HTTP/`，于是一个正常工作的服务会被判死，
/// 用户看到的是 60 秒后「启动超时」。宽限期到了就退回端口判据，并在原因里写明「HTTP 未应答」，
/// 既不静默假装健康，也不无限卡住。
pub fn readiness(
    url: Option<&str>,
    http_ok: bool,
    regex: bool,
    port: bool,
    grace: bool,
    http_grace: bool,
) -> Option<&'static str> {
    if url.is_some() && !http_ok {
        if http_grace && (port || regex) {
            return Some(if port { "端口就绪（HTTP 未应答）" } else { "日志命中（HTTP 未应答）" });
        }
        return None;
    }
    if url.is_some() {
        return Some("HTTP 应答");
    }
    if port {
        Some("端口就绪")
    } else if regex {
        Some("日志命中 readyRegex")
    } else if grace {
        Some("宽限期到")
    } else {
        None
    }
}

/// 探活结论：(连续失败次数, 是否判定假活)
pub fn health_verdict(fails_before: u32, ok: bool) -> (u32, bool) {
    if ok {
        (0, false)
    } else {
        let fails = fails_before.saturating_add(1);
        (fails, fails >= HEALTH_FAILS)
    }
}

pub fn auto_start_wanted(settings: &Settings, id: &str, def: &ServiceDef) -> bool {
    settings.auto_start.get(id).copied().unwrap_or_else(|| def.auto_start.unwrap_or(false))
}

pub fn auto_restart_wanted(settings: &Settings, id: &str, def: &ServiceDef) -> bool {
    settings.auto_restart.get(id).copied().unwrap_or_else(|| def.auto_restart.unwrap_or(false))
}

fn idle_state(state: &str) -> bool {
    state == "stopped" || state == "error" || state == "unavailable" || state == "blocked"
}

struct Svc {
    id: String,
    kind: String,
    name: String,
    project: String,
    project_path: Option<String>,
    def: ServiceDef,
    /// 声明式日志文件：路径 → 已读到的字节偏移
    file_tails: HashMap<String, u64>,
    order: usize,
    state: String,
    owner: String,
    port: Option<u16>,
    url: Option<String>,
    subtitle: String,
    status: String,
    probe: String,
    detail: String,
    since: u64,
    error_line: Option<String>,
    logs: Arc<Mutex<LogBuffer>>,
    child: Option<Child>,
    pid: Option<u32>,
    intent_stop: bool,
    ready_seen: Arc<AtomicBool>,
    /// 这条状态来自上一次的缓存，还没被真实探活核对过
    from_cache: bool,
    started_at: u64,
    pending_restart: bool,
    /// 自动重启退避：这是第几次连续尝试，以及下一次最早什么时候允许再试
    restart_attempts: u32,
    next_restart_ms: u64,
    /// 端口被占时的 (端口, 占用者 pid)，界面据此问「要不要杀掉」
    blocked: Option<(u16, Vec<u32>)>,
    /// 连续几次探活没应答（0 = 健康）
    health_fails: u32,
    /// 上次探活时间（毫秒）
    last_health_ms: u64,
    last_usage: Option<(u64, u64)>,
    cpu_pct: Option<f32>,
    mem_bytes: Option<u64>,
}

impl Svc {
    fn can_start(&self) -> bool {
        match self.kind.as_str() {
            "command" => idle_state(&self.state) || self.state == "blocked",
            "podman" => self.state == "stopped",
            "batch" => !matches!(self.state.as_str(), "running" | "starting"),
            _ => false,
        }
    }
    fn can_stop(&self) -> bool {
        match self.kind.as_str() {
            "command" => matches!(self.state.as_str(), "running" | "starting" | "stopping"),
            "podman" => self.state == "running" || self.state == "starting",
            "batch" => matches!(self.state.as_str(), "running" | "starting"),
            _ => false,
        }
    }
}

pub struct Registry {
    services: Vec<Svc>,
    index: HashMap<String, usize>,
    settings: Settings,
    runtimes: RuntimesStore,
    podman_available: bool,
    podman_error: Option<String>,
    podman_last: u64,
    podman_fail: u32,
    podman_pending: Option<Receiver<PodMsg>>,
    /// 这一轮 podman 刷新是什么时候发起的（stats 卡死时用来越时收尾）
    podman_started_ms: u64,
    /// tick 开头抓一次全系统 pid，避免每个服务都 spawn tasklist
    live_pids: std::collections::HashSet<u32>,
    /// 端口探测结果缓存（每 3s 刷一次，view 里不再现场探）
    port_live: HashMap<u16, bool>,
    port_probe_at: u64,
    boot_at: u64,
    need_claim: bool,
    usage_at: u64,
    podman_containers: Vec<Container>,
    podman_stats: HashMap<String, podman::ContainerStat>,
    last_tick: u64,
    auto_start_done: bool,
    config_errors: Vec<ConfigError>,
    /// 「退出时停止服务」开启时用的进程收养所；句柄一关，spawn 出来的整组进程跟着死。
    /// 只在用户明确要求「退出就停」时才建，默认配置（退出后服务继续跑）下是 None。
    #[cfg(windows)]
    job: Option<proc::JobGuard>,
    /// 最近一次扫描结果，落盘缓存要用
    last_discovery: Option<DiscoveryResult>,
}

impl Registry {
    pub fn new(settings: Settings, runtimes: RuntimesStore) -> Self {
        // 「退出时停止服务」才建 Job：那种语义下，DevDeck 崩掉也该把 dev server 一起带走。
        // 默认 false（退出后服务继续跑、下次靠 runtimes.json 认领），这时绝不能建
        // kill-on-close 的 Job，否则关闭面板会把用户的服务全杀了。
        let stop_on_quit = settings.ui.stop_commands_on_quit;
        Self {
            services: Vec::new(),
            index: HashMap::new(),
            settings,
            runtimes,
            podman_available: true,
            podman_error: None,
            podman_last: 0,
            podman_fail: 0,
            podman_pending: None,
            podman_started_ms: 0,
            live_pids: std::collections::HashSet::new(),
            port_live: HashMap::new(),
            port_probe_at: 0,
            boot_at: 0,
            need_claim: true,
            usage_at: 0,
            podman_stats: HashMap::new(),
            podman_containers: Vec::new(),
            last_tick: 0,
            auto_start_done: false,
            config_errors: Vec::new(),
            #[cfg(windows)]
            job: if stop_on_quit {
                proc::JobGuard::new()
            } else {
                None
            },
            last_discovery: None,
        }
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    pub fn update_settings(&mut self, settings: Settings) {
        // 用户在设置里开关了「退出时停止服务」，Job 得跟着建/拆：
        // 打开 → 新建一个收养所，之后 spawn 的进程都挂进去；
        // 关闭 → 撤销 kill-on-close 再放手，回到「退出后继续跑」。
        #[cfg(windows)]
        {
            let before = self.settings.ui.stop_commands_on_quit;
            let after = settings.ui.stop_commands_on_quit;
            if before != after {
                if after {
                    self.job = proc::JobGuard::new();
                } else if let Some(job) = self.job.as_ref() {
                    // 先撤销 kill-on-close 再放手，否则 drop 会立刻杀掉用户刚要求「继续跑」的进程
                    job.release();
                    self.job = None;
                }
            }
        }
        self.settings = settings;
    }

    pub fn config_errors(&self) -> &[ConfigError] {
        &self.config_errors
    }

    pub fn auto_start_done(&self) -> bool {
        self.auto_start_done
    }

    /// 用上次落盘的「项目清单 + 每个服务的最后状态」先把画面铺出来。
    /// 真正状态由首拍之后的 tick 逐个核对，核对到就清掉 from_cache。
    pub fn apply_cache(
        &mut self,
        discovery: &DiscoveryResult,
        states: &HashMap<String, crate::cache::CachedState>,
    ) {
        self.apply_discovery(discovery);
        let mut hit = 0usize;
        for svc in self.services.iter_mut() {
            let Some(c) = states.get(&svc.id) else { continue };
            if c.state.is_empty() {
                continue;
            }
            svc.state = c.state.clone();
            svc.status = c.status.clone();
            svc.probe = c.probe.clone();
            // 停着的服务没有运行态细节；把上次的「正在停止 pid …」贴回来只会误导
            svc.detail = if matches!(c.state.as_str(), "running" | "starting" | "stopping" | "blocked") {
                c.detail.clone()
            } else {
                String::new()
            };
            if c.port.is_some() {
                svc.port = c.port;
            }
            svc.from_cache = true;
            hit += 1;
        }
        crate::applog::log(&format!(
            "缓存首帧：{} 个服务、{} 条上次状态（后台核对中）",
            self.services.len(),
            hit
        ));
    }

    /// 把当前的项目清单与状态打包，供下次启动直接贴图。
    pub fn cache_file(&self) -> crate::cache::CacheFile {
        let mut states = HashMap::new();
        for svc in &self.services {
            states.insert(
                svc.id.clone(),
                crate::cache::CachedState {
                    state: svc.state.clone(),
                    detail: svc.detail.clone(),
                    status: svc.status.clone(),
                    probe: svc.probe.clone(),
                    port: svc.port,
                },
            );
        }
        crate::cache::CacheFile {
            saved_at: now_ms(),
            discovery: self.last_discovery.clone().unwrap_or_default(),
            states,
        }
    }

    pub fn apply_discovery(&mut self, result: &DiscoveryResult) {
        self.config_errors = result.errors.clone();
        self.last_discovery = Some(result.clone());
        let mut old: HashMap<String, Svc> = self.services.drain(..).map(|s| (s.id.clone(), s)).collect();
        self.index.clear();
        for project in &result.projects {
            for (order, def) in project.services.iter().enumerate() {
                let id = id_for(&project.dir, def);
                let mut svc = match old.remove(&id) {
                    Some(keep) => keep,
                    None => self.fresh_svc(id, def, project, order),
                };
                svc.project = group_name(&svc.kind, &project.name);
                svc.project_path = Some(project.dir.to_string_lossy().to_string());
                svc.name = def.name.clone().unwrap_or_else(|| def.id.clone());
                svc.def = def.clone();
                svc.order = order;
                svc.port = def.port.or(svc.port);
                svc.url = def.url.clone();
                svc.subtitle = def.subtitle.clone().unwrap_or_default();
                self.index.insert(svc.id.clone(), self.services.len());
                self.services.push(svc);
            }
        }
        let n_svc: usize = result.projects.iter().map(|p| p.services.len()).sum();
        crate::applog::log(format!(
            "扫描完成：{} 个项目 / {} 个服务{}",
            result.projects.len(),
            n_svc,
            if result.errors.is_empty() {
                String::new()
            } else {
                format!("，{} 个配置错误", result.errors.len())
            }
        ));
        for e in &result.errors {
            crate::applog::log(format!("配置错误：{} — {}", e.path, e.message));
        }
        self.sync_podman_services();
        self.need_claim = true;
    }

    fn fresh_svc(&self, id: String, def: &ServiceDef, project: &DiscoveredProject, order: usize) -> Svc {
        Svc {
            file_tails: HashMap::new(),
            id,
            kind: def.kind.clone(),
            name: def.name.clone().unwrap_or_else(|| def.id.clone()),
            project: group_name(&def.kind, &project.name),
            project_path: Some(project.dir.to_string_lossy().to_string()),
            def: def.clone(),
            order,
            state: "stopped".into(),
            owner: "managed".into(),
            port: def.port,
            url: def.url.clone(),
            subtitle: def.subtitle.clone().unwrap_or_default(),
            status: String::new(),
            probe: String::new(),
            detail: String::new(),
            since: now_ms(),
            error_line: None,
            logs: Arc::new(Mutex::new(LogBuffer::default())),
            child: None,
            pid: None,
            intent_stop: false,
            ready_seen: Arc::new(AtomicBool::new(false)),
            from_cache: false,
            started_at: 0,
            pending_restart: false,
            restart_attempts: 0,
            next_restart_ms: 0,
            blocked: None,
            health_fails: 0,
            last_health_ms: 0,
            last_usage: None,
            cpu_pct: None,
            mem_bytes: None,
        }
    }

    fn claim_runtimes(&mut self) {
        let mut claimed = 0usize;
        let mut stale: Vec<String> = Vec::new();
        for i in 0..self.services.len() {
            let id = self.services[i].id.clone();
            let kind = self.services[i].kind.clone();
            // 缓存里贴出来的「运行中」也要核对：不然重启后面板显示在跑，
            // 实际 pid 没认领回来，点停止只会得到「本来就没在跑」。
            let from_cache = self.services[i].from_cache;
            if kind != "command" || (self.services[i].state != "stopped" && !from_cache) {
                continue;
            }
            let rec = self.runtimes.get(&id);
            let Some(rec) = rec else {
                // 没有 pid 记录就没法认领；缓存里的运行态如果端口全灭，就当它停了
                if from_cache {
                    let ports = all_ports(&self.services[i].def);
                    if !ports.is_empty() && !ports.iter().any(|p| proc::probe_port(*p)) {
                        let svc = &mut self.services[i];
                        svc.state = "stopped".into();
                        svc.pid = None;
                        svc.detail = String::new();
                        svc.status = String::new();
                        svc.from_cache = false;
                    }
                }
                continue;
            };
            let declared_port = self.services[i].def.port;
            let port_ok = match (declared_port, self.services[i].def.port_check.as_deref()) {
                (Some(_), Some("self")) => true,
                (Some(p), _) => proc::probe_port(p),
                (None, _) => true,
            };
            let alive = self.alive(rec.pid);
            // 端口在听不等于服务能用：python/vite 之类的进程可能已经半死，只剩 socket 在 accept。
            // 有 url 的话，只有真的应答 HTTP 才敢认领成「运行中」。
            // 这里不做 HTTP 探活：认领发生在首屏之后的那一拍，十几个服务各来一次
            // 1.2s 的 GET 会把整把 registry 锁按住好几秒，界面上的点击就全卡住。
            // 端口在听就先按「运行中」认领，真有僵尸由后面的 health_sweep 判死。
            let url_ok = port_ok;
            match adoption(alive, port_ok, url_ok) {
                Adoption::Running => {
                    claimed += 1;
                    // 认领的进程拿不到 stdout，但上次写的日志文件还在：先灌进缓冲，
                    // 右侧面板和列表的「最近 3 行」才不会一片空白。
                    let hist = crate::logs::read_tail(&crate::config::log_path(&id), 200);
                    let svc = &mut self.services[i];
                    if !hist.is_empty() {
                        if let Ok(mut buf) = svc.logs.lock() {
                            for line in hist {
                                buf.write(&format!("{line}\n"));
                            }
                        }
                    }
                    svc.state = "running".into();
                    svc.pid = Some(rec.pid);
                    svc.started_at = rec.started_at;
                    svc.since = rec.started_at;
                    // 认领时没做 HTTP 探活（见上面的注释），所以把 last_health_ms 归零，
                    // 让 health_sweep 下一拍就去真探一次；在那之前状态标成「待确认」，
                    // 免得用户看到一个其实已经半死的「运行中」。
                    svc.last_health_ms = 0;
                    svc.detail = format!("pid {} · 上次启动后仍在运行（探活待确认）", rec.pid);
                    svc.status.clear();
                    svc.probe = "已认领 · 待确认".into();
                    svc.from_cache = false;
                }
                Adoption::Blocked => {
                    let port = self.services[i].def.port.unwrap_or(0);
                    let pids = proc::port_owner_pids(port);
                    let excluded = proc::excluded_port_range(port);
                    let svc = &mut self.services[i];
                    svc.state = "blocked".into();
                    svc.owner = "external".into();
                    svc.blocked = Some((port, pids.clone()));
                    svc.status.clear();
                    svc.probe = "端口在听，但进程不应答".into();
                    // 三种情况要分开说，否则用户拿到的建议是错的：
                    // 1. 落在系统保留区（Hyper-V/WSL2/Docker 登记的段）——没有任何进程占用，
                    //    换端口才行，杀进程/强启都没用；
                    // 2. 找得到占用者——正常提示 pid；
                    // 3. 找不到——权限不够看不到，或者是个已经卡死的僵尸。
                    svc.detail = if let Some((lo, hi)) = excluded {
                        format!(
                            "端口 {port} 落在系统保留区 {lo}-{hi} 里（Hyper-V/WSL2/Docker 常见），这个段里的端口任何程序都绑不上，请换一个端口"
                        )
                    } else if pids.is_empty() {
                        format!("端口 {port} 有僵尸进程占着，没有应答（看不到进程，可能需要管理员权限）")
                    } else {
                        format!("端口 {port} 被 pid {} 占着（不应答）", join_pids(&pids))
                    };
                    svc.from_cache = false;
                    crate::applog::log(format!(
                        "{} 上次的进程不应答（端口 {}），当作端口占用处理",
                        svc.name, port
                    ));
                }
                Adoption::Stale => {
                    if from_cache {
                        let svc = &mut self.services[i];
                        svc.state = "stopped".into();
                        svc.pid = None;
                        svc.detail = String::new();
                        svc.status = String::new();
                        svc.from_cache = false;
                    }
                    stale.push(id);
                }
            }
        }
        let count_removed = stale.len();
        for id in stale {
            self.runtimes.remove(&id);
        }
        crate::applog::log(format!(
            "认领完成：{claimed} 个服务接回上次的运行状态（丢弃 {} 条过期记录）",
            count_removed
        ));
    }

    fn find_container(&self, name: &str) -> Option<Container> {
        self.podman_containers.iter().find(|c| c.name == name).cloned()
    }

    fn sync_podman_services(&mut self) {
        let mut updates: Vec<(usize, Option<Container>)> = Vec::new();
        for (i, svc) in self.services.iter().enumerate() {
            if svc.kind != "podman" {
                continue;
            }
            let name = svc.def.container.clone().unwrap_or_default();
            updates.push((i, self.find_container(&name)));
        }
        for (i, found) in updates {
            let name = self.services[i].def.container.clone().unwrap_or_default();
            let perr = self.podman_error.clone();
            let svc = &mut self.services[i];
            match found {
                Some(c) => {
                    if svc.state != "stopping" {
                        svc.state = podman::map_state(&c.state).to_string();
                        svc.since = now_ms();
                    }
                    svc.status = c.status.clone();
                    svc.probe.clear();
                    svc.port = svc.def.port.or_else(|| first_port(&c.ports));
                    svc.detail = format!("{} · {}", c.image, if c.ports.is_empty() { "无端口映射".to_string() } else { c.ports.clone() });
                    svc.error_line = None;
                }
                None => {
                    if let Some(err) = perr {
                        svc.state = "unavailable".into();
                        svc.detail = err;
                    } else {
                        svc.state = "stopped".into();
                        svc.status.clear();
                        svc.probe = "无此容器".into();
                        svc.detail = format!("容器 {name} 不存在");
                    }
                }
            }
        }
    }

    /// 采样每个运行中的服务占用的 CPU / 内存（进程树或容器）。
    fn sample_usage(&mut self) {
        let now = now_ms();
        let cores = std::thread::available_parallelism().map(|n| n.get() as f32).unwrap_or(8.0);
        let stats = self.podman_stats.clone();
        for svc in self.services.iter_mut() {
            if svc.kind == "podman" {
                let name = svc.def.container.clone().unwrap_or_default();
                match stats.get(&name) {
                    Some(st) if svc.state == "running" => {
                        svc.cpu_pct = Some(st.cpu_pct);
                        svc.mem_bytes = Some(st.mem_bytes);
                    }
                    _ => {
                        svc.cpu_pct = None;
                        svc.mem_bytes = None;
                    }
                }
                continue;
            }
            if svc.kind == "batch" {
                continue;
            }
            let running = svc.state == "running" || svc.state == "starting";
            let Some(pid) = svc.pid.filter(|p| *p > 0 && running) else {
                svc.cpu_pct = None;
                svc.mem_bytes = None;
                svc.last_usage = None;
                continue;
            };
            match proc::usage(pid) {
                Some(u) => {
                    let cur = (u.cpu_ms, now);
                    svc.cpu_pct = Some(proc::cpu_percent(svc.last_usage, cur, cores));
                    svc.mem_bytes = Some(u.mem_bytes);
                    svc.last_usage = Some(cur);
                }
                None => {
                    svc.cpu_pct = None;
                    svc.mem_bytes = None;
                    svc.last_usage = None;
                }
            }
        }
    }

    fn refresh_podman(&mut self) {
        if !self.settings.podman.enabled || self.podman_pending.is_some() {
            return;
        }
        let cfg = self.settings.podman.clone();
        let (tx, rx) = channel();
        std::thread::spawn(move || match podman::list_containers(&cfg) {
            Ok(list) => {
                let _ = tx.send(PodMsg::List(list));
                let stats = podman::container_stats(&cfg).unwrap_or_default();
                let _ = tx.send(PodMsg::Stats(stats));
            }
            Err(err) => {
                let _ = tx.send(PodMsg::Err(err));
            }
        });
        self.podman_pending = Some(rx);
        self.podman_started_ms = now_ms();
    }

    fn drain_podman(&mut self) {
        let Some(rx) = self.podman_pending.take() else { return };
        let mut done = false;
        loop {
            match rx.recv_timeout(Duration::from_millis(20)) {
                Ok(PodMsg::List(list)) => {
                    crate::timeline(&format!("podman 容器列表到达（{} 个）", list.len()));
                    crate::applog::log(format!(
                        "容器列表：{} 个（{} · {}）",
                        list.len(),
                        if self.settings.podman.rootful { "root" } else { "rootless" },
                        self.settings.podman.distro
                    ));
                    self.podman_available = true;
                    self.podman_error = None;
                    self.podman_fail = 0;
                    self.podman_containers = list;
                    self.podman_last = now_ms();
                    self.sync_podman_services();
                }
                Ok(PodMsg::Stats(stats)) => {
                    crate::timeline("podman stats 到达");
                    self.podman_stats = stats;
                    done = true;
                    break;
                }
                Ok(PodMsg::Err(err)) => {
                    if self.podman_fail == 0 {
                        crate::applog::log(format!("podman 不可用：{err}"));
                    }
                    self.podman_fail += 1;
                    self.podman_error = Some(err);
                    if self.podman_fail >= 2 {
                        self.podman_available = false;
                    }
                    self.podman_last = now_ms();
                    self.sync_podman_services();
                    done = true;
                    break;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    done = true;
                    break;
                }
            }
        }
        if !done {
            // list 成功了但 stats 一直不回（容器卡住、wsl 卡住、podman 半死）：
            // 旧实现会把这个 rx 一直塞回去，podman_due() 从此恒为 false，容器状态再也不刷新。
            // 超过兜底时间就丢弃这一轮，让下一拍重新发起。
            if self.podman_started_ms > 0
                && now_ms().saturating_sub(self.podman_started_ms) >= PODMAN_STATS_TIMEOUT_MS
            {
                crate::applog::log(format!(
                    "podman 状态刷新超过 {}s 没回齐，丢弃这一轮重新排队",
                    PODMAN_STATS_TIMEOUT_MS / 1000
                ));
                self.podman_started_ms = 0;
                self.podman_last = now_ms();
            } else {
                self.podman_pending = Some(rx);
            }
        } else {
            self.podman_started_ms = 0;
        }
    }

    fn podman_due(&self, visible: bool) -> bool {
        if !self.settings.podman.enabled || self.podman_pending.is_some() {
            return false;
        }
        let base = if self.podman_fail >= 2 {
            PODMAN_BACKOFF_MS
        } else if visible {
            PODMAN_VISIBLE_MS
        } else {
            PODMAN_HIDDEN_MS
        };
        now_ms().saturating_sub(self.podman_last) >= base
    }

    fn alive(&self, pid: u32) -> bool {
        if self.live_pids.is_empty() {
            return proc::pid_alive(pid);
        }
        self.live_pids.contains(&pid)
    }

    pub fn tick(&mut self, visible: bool) {
        let now = now_ms();
        self.last_tick = now;
        if self.boot_at == 0 {
            self.boot_at = now;
        }
        // 首屏只做「把列表画出来」这件事：认领、探活、健康检查、用量采样
        // 这些慢活统一推迟到 900ms 之后，避免第一拍卡住整条 ticker。
        let slow = now.saturating_sub(self.boot_at) >= 900;
        self.live_pids = proc::pid_set();
        if self.port_probe_at == 0 || now_ms().saturating_sub(self.port_probe_at) >= 3_000 {
            self.port_probe_at = now_ms();
            // 只探「活着」的服务：停着的必然没人听，探它纯属浪费
            let ports: Vec<u16> = self
                .services
                .iter()
                .filter(|s| matches!(s.state.as_str(), "running" | "starting" | "stopping" | "blocked"))
                .flat_map(|s| all_ports(&s.def))
                .collect();
            let mut cache = HashMap::new();
            for port in ports {
                let live = proc::probe_port(port);
                cache.insert(port, live);
            }
            let undeclared: Vec<u16> = self.podman_containers.iter().filter_map(|c| first_port(&c.ports)).collect();
            for port in undeclared {
                cache.entry(port).or_insert_with(|| proc::probe_port(port));
            }
            self.port_live = cache;
        }
        if self.podman_due(visible) {
            self.refresh_podman();
        }
        self.drain_podman();
        if slow && now.saturating_sub(self.usage_at) >= 1_000 {
            self.usage_at = now;
            self.sample_usage();
        }
        let mut stale_runtimes: Vec<String> = Vec::new();
        for i in 0..self.services.len() {
            let outcome = self.poll_one(i);
            if outcome.runtime_gone {
                stale_runtimes.push(self.services[i].id.clone());
            }
        }
        for id in stale_runtimes {
            self.runtimes.remove(&id);
        }
        self.pump_log_files();
        if slow {
            if self.need_claim {
                self.need_claim = false;
                self.claim_runtimes();
            }
            self.health_sweep(visible);
        }
        self.handle_restarts();
        if slow {
            self.run_auto_start_once();
        }
    }

    /// 追接入方声明的日志文件（devdeck.json 的 logFiles）。
    /// 这条路对「外部启动、被 DevDeck 认领」的进程同样有效——那种情况拿不到 stdout。
    fn pump_log_files(&mut self) {
        for svc in self.services.iter_mut() {
            if svc.kind != "command" {
                continue;
            }
            if svc.state != "running" && svc.state != "starting" {
                continue;
            }
            let patterns = match &svc.def.log_files {
                Some(p) if !p.is_empty() => p.clone(),
                _ => continue,
            };
            let base = match &svc.project_path {
                Some(p) => PathBuf::from(p),
                None => continue,
            };
            for pat in patterns {
                for path in expand_log_files(&base, &pat) {
                    let key = path.to_string_lossy().to_string();
                    let len = match std::fs::metadata(&path) {
                        Ok(m) => m.len(),
                        Err(_) => continue,
                    };
                    // 第一次见到这个文件：只回看最后 32KB，别把历史一次性灌进来
                    let mut off = match svc.file_tails.get(&key) {
                        Some(v) => *v,
                        None => len.saturating_sub(32 * 1024),
                    };
                    if len < off {
                        off = 0; // 文件被轮转/截断
                    }
                    if len == off {
                        continue;
                    }
                    let mut f = match std::fs::File::open(&path) {
                        Ok(f) => f,
                        Err(_) => continue,
                    };
                    if f.seek(SeekFrom::Start(off)).is_err() {
                        continue;
                    }
                    let mut buf = Vec::new();
                    if f.take(256 * 1024).read_to_end(&mut buf).is_err() {
                        continue;
                    }
                    // 标签只用短名：`[dev_debug_server.log]` 这种长前缀会把
                    // 列表里的预览挤掉一半，还不好认。
                    let tag = path
                        .file_stem()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| "log".to_string());
                    let mut text = crate::logs::decode_bytes(&buf);
                    if off > 0 {
                        // 从文件中间切进去时，首行可能是半个字符/半行，丢掉
                        if let Some(pos) = text.find('\n') {
                            text = text[pos + 1..].to_string();
                        }
                    }
                    if let Ok(mut logs) = svc.logs.lock() {
                        for line in text.split('\n') {
                            if line.trim().is_empty() {
                                continue;
                            }
                            logs.write(&format!("[{tag}] {line}\n"));
                        }
                    }
                    svc.file_tails.insert(key, off + buf.len() as u64);
                }
            }
        }
    }

    /// 定时探活：状态是「运行中」不代表服务还能用（进程可能还在、socket 已经不应答了）。
    fn health_sweep(&mut self, visible: bool) {
        if !self.settings.ui.health_check {
            return;
        }
        let interval = if visible { HEALTH_VISIBLE_MS } else { HEALTH_HIDDEN_MS };
        let now = now_ms();
        // 每拍最多探两个：HTTP 探活是阻塞的，一次探十几个会把 registry 锁按住好几秒，
        // 界面上的点击、切主题就都排在这把锁后面等着。
        let mut budget = 2;
        for i in 0..self.services.len() {
            if budget == 0 {
                break;
            }
            let svc = &self.services[i];
            if svc.kind != "command" || svc.state != "running" {
                continue;
            }
            if now.saturating_sub(svc.last_health_ms) < interval {
                continue;
            }
            let id = svc.id.clone();
            let name = svc.name.clone();
            let url = svc.url.clone().or_else(|| svc.def.url.clone());
            let ports = all_ports(&svc.def);
            budget -= 1;
            let mut ok = match url.as_deref() {
                Some(u) => proc::http_ok(u, 700),
                // portCheck=self 的服务（脚本自己管端口、自己清场）同样要判活：
                // 少了这一条，self 模式的服务健康检查永远是 true，假活永远不会被发现。
                None if !ports.is_empty() => ports_ready(&ports),
                _ => true,
            };
            if !ok {
                // 本地服务偶尔会在半秒里不应答（热重载、GC），一次误判不算数：
                // 等一拍再试；还不行就看声明的端口里有没有别的在应答。
                std::thread::sleep(std::time::Duration::from_millis(120));
                ok = match url.as_deref() {
                    Some(u) => proc::http_ok(u, 700),
                    _ => false,
                };
                if !ok {
                    ok = ports.iter().any(|p| proc::probe_port(*p));
                }
            }
            self.services[i].last_health_ms = now;
            let fails = self.services[i].health_fails;
            let (next_fails, dead) = health_verdict(fails, ok);
            self.services[i].health_fails = next_fails;
            if ok {
                self.services[i].probe.clear();
                if self.services[i].error_line.as_deref() == Some("健康检查失败") {
                    self.services[i].error_line = None;
                }
                continue;
            }
            if !dead {
                let tried = match url.as_deref() {
                    Some(u) => u.to_string(),
                    None => ports
                        .iter()
                        .map(|p| format!(":{p}"))
                        .collect::<Vec<_>>()
                        .join(" "),
                };
                crate::applog::log(format!(
                    "{} 探活没应答（{next_fails}/{HEALTH_FAILS}，试过 {}）",
                    name,
                    if tried.is_empty() { "无端口" } else { &tried }
                ));
                continue;
            }
            let restart = auto_restart_wanted(&self.settings, &id, &self.services[i].def);
            crate::applog::log(format!("{} 连续 {HEALTH_FAILS} 次探活失败，判定为假活", name));
            let pid = self.services[i].pid;
            if restart {
                if let Some(pid) = pid {
                    let _ = proc::kill_tree(pid);
                }
                let svc = &mut self.services[i];
                svc.child = None;
                svc.pid = None;
                svc.health_fails = 0;
                svc.state = "stopped".into();
                svc.pending_restart = true;
                svc.status.clear();
                svc.probe = "无响应，正在重启".into();
                svc.detail = "健康检查连续失败，正在自动重启".into();
                svc.since = now_ms();
            } else {
                let svc = &mut self.services[i];
                svc.state = "error".into();
                svc.error_line = Some("健康检查失败".into());
                svc.status.clear();
                svc.probe = "无响应".into();
                svc.detail = format!("健康检查连续 {HEALTH_FAILS} 次没应答（进程还在）");
                svc.since = now_ms();
            }
        }
    }

    fn poll_one(&mut self, i: usize) -> PollOutcome {
        let mut out = PollOutcome::default();
        let declared = all_ports(&self.services[i].def);
        let _total_ports = declared.first().copied();
        let svc = &mut self.services[i];
        if svc.kind != "command" {
            return out;
        }
        if let Some(child) = svc.child.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                let code = status.code().unwrap_or(-1);
                svc.child = None;
                svc.pid = None;
                out.runtime_gone = true;
                if svc.intent_stop {
                    svc.state = "stopped".into();
                    svc.status.clear();
                    svc.probe.clear();
                    svc.detail.clear();
                    svc.intent_stop = false;
                } else {
                    let restart = auto_restart_wanted(&self.settings, &svc.id, &svc.def);
                    svc.error_line = Some(format!("进程退出，代码 {code}"));
                    if restart {
                        svc.state = "stopped".into();
                        svc.pending_restart = true;
                        svc.status.clear();
                        svc.probe = "挂掉，正在自动重启".into();
                        svc.detail = format!("进程退出（代码 {code}），正在自动重启…");
                    } else {
                        crate::applog::log(format!("{} 进程退出，代码 {code}", svc.name));
                        svc.state = "error".into();
                        svc.detail = format!("进程退出，代码 {code}");
                    }
                }
                svc.since = now_ms();
                return out;
            }
        }
        match svc.state.as_str() {
            "starting" => {
                let ready_by_regex = svc.ready_seen.load(Ordering::SeqCst);
                let ready_by_port = !declared.is_empty() && ports_ready(&declared);
                let ready_by_grace = declared.is_empty()
                    && svc.def.ready_regex.is_none()
                    && now_ms().saturating_sub(svc.started_at) > 3_000;
                // 声明了 url 的服务，只有真的能应答 HTTP 才算起来。
                // 反例：serve_docs.py 先 bind 端口、再跑几十秒文档编译，这期间端口在听但一个字节都不回，
                // 只看端口会让面板显示「运行中」，一点链接却是空页面。
                let ready_by_http = match svc.def.url.as_deref() {
                    Some(url) => proc::http_ok(url, 600),
                    None => false,
                };
                // 给了 url 却一直探不通时，别让服务卡满 60 秒才报「启动超时」：
                // 端口已经在听的话，过了 HTTP 宽限期就按端口判就绪，原因里带上「HTTP 未应答」。
                let http_grace = now_ms().saturating_sub(svc.started_at) > HTTP_GRACE_MS;
                if let Some(why) = readiness(
                    svc.def.url.as_deref(),
                    ready_by_http,
                    ready_by_regex,
                    ready_by_port,
                    ready_by_grace,
                    http_grace,
                ) {
                    crate::applog::log(format!(
                        "{} 就绪（{why}{}）",
                        svc.name,
                        if declared.is_empty() {
                            String::new()
                        } else {
                            format!(
                                "，端口 {}",
                                declared.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(" + ")
                            )
                        }
                    ));
                    svc.state = "running".into();
                    svc.since = now_ms();
                    // 真的跑起来了，重启预算才归零；「起来就崩溃」的服务跑不到这里，
                    // 所以次数会一路累加，最终被 MAX_RESTARTS 拦住。
                    svc.restart_attempts = 0;
                    svc.next_restart_ms = 0;
                    let port_text = declared.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(" + ");
                    svc.detail = match svc.pid {
                        Some(pid) if !port_text.is_empty() => format!("pid {pid} · 端口 {port_text} 监听中"),
                        Some(pid) => format!("pid {pid}"),
                        None if !port_text.is_empty() => format!("端口 {port_text} 监听中"),
                        None => String::new(),
                    };
                    svc.status = if port_text.is_empty() {
                        String::new()
                    } else {
                        format!("端口 {port_text} 监听中")
                    };
                    svc.probe.clear();
                    svc.error_line = None;
                } else if now_ms().saturating_sub(svc.started_at) > START_TIMEOUT_MS {
                    let port = declared.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(" + ");
                    let port = if port.is_empty() { "—".to_string() } else { port };
                    crate::applog::log(format!("{} 启动超时：端口 {port} 未就绪", svc.name));
                    svc.state = "error".into();
                    svc.error_line = Some(format!("启动超时：端口 {port} 未就绪"));
                    svc.detail = svc.error_line.clone().unwrap_or_default();
                }
            }
            "stopping" => {
                let alive = {
                    let pid = svc.pid;
                    let live = &self.live_pids;
                    match pid {
                        Some(p) if !live.is_empty() => live.contains(&p),
                        Some(p) => proc::pid_alive(p),
                        None => false,
                    }
                };
                if !alive {
                    svc.state = "stopped".into();
                    svc.since = now_ms();
                    svc.status.clear();
                    svc.probe.clear();
                    svc.detail = String::new();
                    svc.pid = None;
                    out.runtime_gone = true;
                }
            }
            _ => {}
        }
        out
    }

    fn handle_restarts(&mut self) {
        let now = now_ms();
        let mut to_start: Vec<String> = Vec::new();
        for svc in self.services.iter_mut() {
            if !svc.pending_restart || svc.state != "stopped" {
                continue;
            }
            // 连续失败就指数退避（1s、2s、4s…最多 64s）。旧实现是每拍直接 start，
            // 端口还在 TIME_WAIT 或脚本自己退出时，会变成每 120ms 撞一次的死循环。
            if svc.restart_attempts >= MAX_RESTARTS {
                svc.pending_restart = false;
                svc.state = "error".into();
                svc.error_line = Some("自动重启次数过多".into());
                svc.status.clear();
                svc.probe = "已停止自动重启".into();
                svc.detail = format!(
                    "连续 {MAX_RESTARTS} 次自动重启都没起来，已停止重试；请手动启动或检查端口/脚本"
                );
                svc.since = now;
                crate::applog::log(format!(
                    "{} 连续 {MAX_RESTARTS} 次自动重启失败，不再重试",
                    svc.name
                ));
                continue;
            }
            if now < svc.next_restart_ms {
                continue;
            }
            svc.restart_attempts += 1;
            let delay = 1000u64 << u32::from(svc.restart_attempts.saturating_sub(1).min(6));
            svc.next_restart_ms = now + delay;
            svc.pending_restart = false;
            to_start.push(svc.id.clone());
        }
        for id in to_start {
            crate::applog::log(format!("自动重启：{id}"));
            let _ = self.act(&id, "start");
        }
    }

    fn run_auto_start_once(&mut self) {
        if self.auto_start_done {
            return;
        }
        self.auto_start_done = true;
        if !self.settings.ui.auto_start_on_launch {
            return;
        }
        let mut wanted: Vec<String> = Vec::new();
        for svc in self.services.iter() {
            let on = auto_start_wanted(&self.settings, &svc.id, &svc.def);
            if !on || svc.state != "stopped" {
                continue;
            }
            let actionable = (svc.kind == "command" && svc.def.cmd.is_some())
                || (svc.kind == "podman" && svc.def.container.is_some())
                || svc.kind == "batch";
            if actionable {
                wanted.push(svc.id.clone());
            }
        }
        if !wanted.is_empty() {
            crate::applog::log(format!("自动启动 {} 个服务", wanted.len()));
        }
        for (i, id) in wanted.into_iter().enumerate() {
            if i > 0 {
                std::thread::sleep(Duration::from_millis(400));
            }
            crate::applog::log(format!("自动启动：{id}"));
            let _ = self.act(&id, "start");
        }
    }

    pub fn act(&mut self, id: &str, action: &str) -> ActionResult {
        let Some(&idx) = self.index.get(id) else {
            if let Some(name) = id.strip_prefix("podman:") {
                return match podman::container_action(&self.settings.podman, name, action) {
                    Ok(()) => {
                        self.podman_last = 0;
                        self.refresh_podman();
                        ActionResult::ok()
                    }
                    Err(error) => ActionResult { ok: false, error: Some(error) },
                };
            }
            return ActionResult { ok: false, error: Some(format!("没有这个服务：{id}")) };
        };
        if self.services[idx].kind == "podman" {
            let name = self.services[idx].def.container.clone().unwrap_or_default();
            crate::applog::log(format!("容器 {name}：{action}（podman）"));
            return match podman::container_action(&self.settings.podman, &name, action) {
                Ok(()) => {
                    let svc = &mut self.services[idx];
                    svc.state = if action == "stop" { "stopping".into() } else { "starting".into() };
                    svc.since = now_ms();
                    self.podman_last = 0;
                    self.refresh_podman();
                    ActionResult::ok()
                }
                Err(error) => ActionResult { ok: false, error: Some(error) },
            };
        }
        if self.services[idx].kind == "batch" {
            return self.act_batch(idx, action);
        }
        match action {
            "start" => self.start_command(idx),
            "start-force" => {
                // 强启的语义就一条：把占用者干掉、等端口真的空出来，再启动。
                // 之前这里只是「尽力杀一下」然后照样往下走，端口没释放就又被 vite strictPort 撞回
                // EADDRINUSE，用户看到的还是「强启没用」。
                let ports: Vec<u16> = self.services[idx]
                    .blocked
                    .as_ref()
                    .map(|(port, _)| *port)
                    .into_iter()
                    .chain(self.services[idx].port)
                    .collect();
                let name = self.services[idx].name.clone();
                let ports_desc = ports
                    .iter()
                    .map(|p| p.to_string())
                    .collect::<Vec<_>>()
                    .join("、");
                crate::applog::log(format!("强启 {name}：先清理端口 {ports_desc} 上的占用进程"));
                for port in ports {
                    if !force_free_port_for(port, &format!("强启 {name}")) {
                        crate::applog::log(format!("强启 {name}：端口 {port} 没清干净，放弃启动"));
                        let svc = &mut self.services[idx];
                        svc.state = "blocked".into();
                        svc.detail = format!("端口 {port} 仍被占用");
                        return ActionResult {
                            ok: false,
                            error: Some(format!("端口 {port} 杀掉占用进程后仍在监听，先手动关掉它再强启")),
                        };
                    }
                }
                crate::applog::log(format!("强启 {name}：端口已空，开始启动"));
                self.services[idx].blocked = None;
                if let Some(svc) = self.services.get_mut(idx) {
                    if svc.owner == "external" {
                        svc.owner = "devdeck".into();
                        svc.state = "stopped".into();
                        svc.detail.clear();
                    }
                }
                self.start_command(idx)
            }
            "stop" => self.stop_command(idx),
            "restart" => {
                let stopped = self.stop_command(idx);
                if stopped.ok {
                    if let Some(svc) = self.services.get_mut(idx) {
                        svc.pending_restart = true;
                    }
                }
                stopped
            }
            other => ActionResult { ok: false, error: Some(format!("不认识的动作：{other}")) },
        }
    }

    /// 「全量」这类批量行：不跑自己的进程，只是替用户点成员
    fn act_batch(&mut self, idx: usize, action: &str) -> ActionResult {
        let members = self.effective_members(&self.services[idx]);
        if members.is_empty() {
            return ActionResult { ok: false, error: Some("这个批量服务没配 members".into()) };
        }
        let mut errors: Vec<String> = Vec::new();
        for member in members {
            let Some(mi) = self.member_idx(idx, &member) else {
                errors.push(format!("没有成员 {member}"));
                continue;
            };
            let state = self.services[mi].state.clone();
            let result = match action {
                "start" => {
                    if idle_state(&state) {
                        self.start_command(mi)
                    } else {
                        continue;
                    }
                }
                "stop" => {
                    if matches!(state.as_str(), "running" | "starting" | "stopping") {
                        self.stop_command(mi)
                    } else {
                        continue;
                    }
                }
                "restart" => {
                    let r = self.stop_command(mi);
                    if let Some(svc) = self.services.get_mut(mi) {
                        svc.pending_restart = true;
                    }
                    r
                }
                other => return ActionResult { ok: false, error: Some(format!("不认识的动作：{other}")) },
            };
            if !result.ok {
                if let Some(e) = result.error {
                    errors.push(e);
                }
            }
        }
        self.refresh_batch_state(idx);
        if errors.is_empty() {
            ActionResult::ok()
        } else {
            ActionResult { ok: false, error: Some(errors.join("；")) }
        }
    }

    fn member_idx(&self, batch_idx: usize, member: &str) -> Option<usize> {
        let project_path = self.services[batch_idx].project_path.clone();
        self.services.iter().position(|s| {
            s.def.id == member && s.kind != "batch" && s.project_path == project_path
        })
    }

    /// 批量行状态只有这一处规则：有人正在启停就是 starting；有跑着的就 running（部分运行也叫 running）；
    /// 一个都没跑但有人报错算 error。视图和 refresh_batch_state 都必须走这里，
    /// 否则同一个 batch 在列表和详情里会出现两种状态。
    fn batch_state(running: usize, starting: usize, errors: usize) -> &'static str {
        if starting > 0 {
            "starting"
        } else if running > 0 {
            "running"
        } else if errors > 0 {
            "error"
        } else {
            "stopped"
        }
    }

    fn refresh_batch_state(&mut self, idx: usize) {
        let members = self.effective_members(&self.services[idx]);
        let mut total = 0;
        let mut running = 0;
        let mut starting = 0;
        let mut errors = 0;
        for member in &members {
            let Some(mi) = self.member_idx(idx, member) else { continue };
            total += 1;
            match self.services[mi].state.as_str() {
                "running" => running += 1,
                "starting" | "stopping" => starting += 1,
                "error" => errors += 1,
                _ => {}
            }
        }
        let svc = &mut self.services[idx];
        svc.state = Self::batch_state(running, starting, errors).into();
        svc.since = now_ms();
        svc.detail = format!("{running}/{total} 运行中");
        svc.status = svc.detail.clone();
        svc.probe.clear();
        svc.owner = "devdeck".into();
    }

    fn start_command(&mut self, idx: usize) -> ActionResult {
        if self.services[idx].kind != "command" {
            return ActionResult { ok: false, error: Some("这个服务不支持启动".into()) };
        }
        if self.services[idx].owner == "external" {
            if let Some((port, pids)) = self.services[idx].blocked.clone() {
                let who = if pids.is_empty() {
                    "别的进程".to_string()
                } else {
                    format!(
                        "pid {}",
                        pids.iter().map(|p| p.to_string()).collect::<Vec<_>>().join("、")
                    )
                };
                return ActionResult {
                    ok: false,
                    error: Some(format!("端口 {port} 被{who}占着，要不要结束它再启动？")),
                };
            }
            return ActionResult { ok: false, error: Some("这个进程不是 DevDeck 启动的".into()) };
        }
        if !idle_state(&self.services[idx].state) {
            return ActionResult { ok: false, error: Some("已经在运行了".into()) };
        }
        // 接入方可以自己在脚本里回收端口（portCheck: "self"），那就别管
        let self_managed = self.services[idx].def.port_check.as_deref() == Some("self");
        let port_check = if self_managed {
            Vec::new()
        } else {
            all_ports(&self.services[idx].def)
        };
        for port in port_check {
            if proc::probe_port(port) {
                let pids = proc::port_owner_pids(port);
                let excluded = proc::excluded_port_range(port);
                let svc = &mut self.services[idx];
                svc.owner = "external".into();
                svc.state = "blocked".into();
                svc.blocked = Some((port, pids.clone()));
                // 保留区里的端口不是「被谁占着」——是内核不给用，强启和杀进程都白费。
                // 这个分支必须单独给，否则用户会一直点强启，永远起不来还不知道为什么。
                if let Some((lo, hi)) = excluded {
                    svc.detail = format!("端口 {port} 落在系统保留区 {lo}-{hi} 里，不能使用");
                    let name = svc.name.clone();
                    crate::applog::log(format!(
                        "启动 {name} 被挡住：端口 {port} 在系统保留区 {lo}-{hi} 内"
                    ));
                    return ActionResult {
                        ok: false,
                        error: Some(format!(
                            "端口 {port} 落在系统保留区 {lo}-{hi} 里（Hyper-V/WSL2/Docker 会登记这些段），任何程序都绑不上；请改端口，强启无效"
                        )),
                    };
                }
                let who = if pids.is_empty() {
                    "别的进程".to_string()
                } else {
                    format!(
                        "pid {}",
                        pids.iter().map(|p| p.to_string()).collect::<Vec<_>>().join("、")
                    )
                };
                svc.detail = format!("端口 {port} 被{who}占用");
                let name = svc.name.clone();
                crate::applog::log(format!("启动 {name} 被挡住：端口 {port} 已被{who}占用"));
                return ActionResult {
                    ok: false,
                    error: Some(format!("端口 {port} 被{who}占用，要不要结束它再启动？")),
                };
            }
        }
        self.services[idx].blocked = None;
        let cmd = self.services[idx].def.cmd.clone().unwrap_or_default();
        let cwd = self.services[idx]
            .def
            .cwd
            .clone()
            .map(PathBuf::from)
            .or_else(|| self.services[idx].project_path.clone().map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("."));
        let ready_regex = self.services[idx].def.ready_regex.clone();
        // portCheck: "self" 的服务自己回收端口，DevDeck 不用端口判断就绪
        let def_port = if self.services[idx].def.port_check.as_deref() == Some("self") {
            None
        } else {
            all_ports(&self.services[idx].def).first().copied()
        };
        if !cwd.is_dir() {
            let msg = format!("工作目录不存在：{}", cwd.to_string_lossy());
            let svc = &mut self.services[idx];
            svc.state = "error".into();
            svc.error_line = Some(msg.clone());
            svc.detail = msg.clone();
            return ActionResult { ok: false, error: Some(msg) };
        }

        let shell_kind = self.services[idx].def.shell.clone().unwrap_or_default();
        // Windows：`shell=bash` 会交给 bash_path()；当它退回 PATH 上的裸 "bash" 时
        // 那极可能是 WSL 启动器，`bash -c` 会跑在 Linux 侧（项目路径变 /mnt/e/...、
        // 端口绑进 WSL 网络），Windows 永远探不到，用户只看到 60 秒后「启动超时」。
        // 这里提前说清楚，别让它静默失败。macOS / Linux 没这个问题。
        #[cfg(windows)]
        if shell_kind.eq_ignore_ascii_case("bash") {
            let bp = bash_path();
            if is_wsl_bash(&bp) && !Path::new(&bp).is_file() {
                let msg = "找不到 Git Bash（PATH 上的 bash 是 WSL 的）。请安装 Git for Windows，\
                           或设置环境变量 DEVDECK_BASH 指向 bash.exe"
                    .to_string();
                let svc = &mut self.services[idx];
                svc.state = "error".into();
                svc.error_line = Some(msg.clone());
                svc.detail = msg.clone();
                return ActionResult { ok: false, error: Some(msg) };
            }
        }
        let mut command = proc::build_shell_command(&shell_kind, &cmd);
        command.current_dir(&cwd);
        command.stdin(Stdio::null());
        command.stdout(Stdio::piped());
        command.stderr(Stdio::piped());
        command.env("FORCE_COLOR", "0").env("NO_COLOR", "1");
        // 独立进程组：停止时 killpg 一次带走 shell → npm → vite 整棵树
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(proc::CREATE_NO_WINDOW);
        }

        match command.spawn() {
            Ok(mut child) => {
                let pid = child.id();
                // 「退出时停止服务」开着的话，把子进程挂进 Job：DevDeck 崩了、
                // 被任务管理器结束，正常退出路径不会跑，kill-on-close 会代替它收尾。
                #[cfg(windows)]
                if let Some(job) = self.job.as_ref() {
                    if !job.adopt(pid) {
                        crate::applog::log(format!(
                            "pid {pid} 没能挂进进程收养所（权限不足？），崩溃时它不会自动退出"
                        ));
                    }
                }
                let shell = if shell_kind.is_empty() { proc::login_shell() } else { shell_kind.clone() };
                crate::applog::log(format!(
                    "已拉起 {}：pid {pid}，shell={shell}，cwd={}，命令={cmd}",
                    self.services[idx].name,
                    cwd.to_string_lossy()
                ));
                let ready = Arc::new(AtomicBool::new(false));
                let logs = self.services[idx].logs.clone();
                let log_file = crate::config::log_path(&self.services[idx].id);
                let _ = std::fs::remove_file(&log_file);
                // 先清空上一轮的缓冲，再挂读线程。反过来的话，进程刚吐的头几行会被清掉。
                if let Ok(mut buf) = logs.lock() {
                    buf.clear();
                }
                attach_readers(&mut child, logs, ready.clone(), ready_regex, Some(log_file));
                let svc = &mut self.services[idx];
                svc.child = Some(child);
                svc.pid = Some(pid);
                svc.ready_seen = ready;
                svc.state = "starting".into();
                svc.since = now_ms();
                svc.started_at = now_ms();
                svc.owner = "devdeck".into();
                svc.detail = "正在启动…".into();
                svc.status = String::new();
                svc.probe.clear();
                svc.error_line = None;
                svc.intent_stop = false;
                // 只清退避时间窗，不清尝试次数：次数要等服务真正跑起来
                // （poll_one 里置 running 时）才归零，否则「起来就崩」的服务会无限快重试。
                svc.next_restart_ms = 0;
                self.runtimes.set(&svc.id, RuntimeRecord { pid, started_at: now_ms(), port: def_port });
                ActionResult::ok()
            }
            Err(e) => {
                crate::applog::log(format!("启动 {} 失败：{e}", self.services[idx].name));
                let svc = &mut self.services[idx];
                svc.state = "error".into();
                svc.error_line = Some(format!("启动失败：{e}"));
                svc.detail = format!("启动失败：{e}");
                ActionResult { ok: false, error: Some(format!("启动失败：{e}")) }
            }
        }
    }

    fn stop_command(&mut self, idx: usize) -> ActionResult {
        if self.services[idx].kind != "command" {
            return ActionResult { ok: false, error: Some("这个服务不支持停止".into()) };
        }
        if self.services[idx].owner == "external" {
            return ActionResult { ok: false, error: Some("这个进程不是 DevDeck 启动的，不会去杀它".into()) };
        }
        let id = self.services[idx].id.clone();
        match self.services[idx].pid {
            Some(pid) if self.alive(pid) => {
                {
                    let svc = &mut self.services[idx];
                    svc.intent_stop = true;
                    svc.state = "stopping".into();
                    svc.since = now_ms();
                    svc.detail = format!("正在停止 pid {pid}…");
                    svc.status.clear();
                    svc.probe.clear();
                    // 不要在这里丢掉 Child：Unix 上不 wait 会留下僵尸进程，
                    // ps 里一直有它，状态就永远停在「停止中」。交给 poll_one 的
                    // try_wait 回收，同时把状态落到 stopped。
                }
                proc::kill_tree(pid);
                let name = self.services[idx].name.clone();
                crate::applog::log(format!("停止 {name}：pid {pid} 连同子进程一起结束（{}）", kill_note()));
                let sweep = should_sweep_port(
                    self.services[idx].def.port,
                    self.services[idx].def.port_check.as_deref() == Some("self"),
                );
                if let Some(port) = sweep {
                    if proc::probe_port(port) {
                        crate::applog::log(format!("停止 {name}：进程走了但端口 {port} 还被占着，顺手清掉"));
                        force_free_port_for(port, &format!("停止 {name}"));
                    }
                }
                self.runtimes.remove(&id);
                ActionResult::ok()
            }
            _ => {
                let svc = &mut self.services[idx];
                svc.state = "stopped".into();
                svc.pid = None;
                svc.since = now_ms();
                svc.detail = "本来就没在跑".into();
                // 旧实现漏了这两句：停下后上一轮的「端口 X 监听中」还挂在 status 上，
                // 界面就出现「已停止 · 端口 5173 监听中」这种自相矛盾的行（A1）。
                svc.status.clear();
                svc.probe.clear();
                ActionResult::ok()
            }
        }
    }

    pub fn logs(&self, id: &str, n: usize) -> Vec<String> {
        if let Some(svc) = self.index.get(id).and_then(|i| self.services.get(*i)) {
            if svc.kind == "command" {
                return svc.logs.lock().map(|b| b.snapshot(n)).unwrap_or_default();
            }
        }
        if let Some(name) = id.strip_prefix("podman:") {
            return podman::container_logs(&self.settings.podman, name, n.max(1) as u32)
                .map(|t| t.lines().map(|s| s.to_string()).collect())
                .unwrap_or_default();
        }
        Vec::new()
    }

    /// 退出前收尾：把还挂着的子进程杀掉，清掉 runtimes 记录（否则下次启动会按旧 pid 去「认领」）。
    /// 由 lib.rs 的 RunEvent::Exit 调用——旧实现定义了却没人调用，于是 DevDeck 退出时子进程
    /// 全被带走但系统里留一堆孤儿记录。
    pub fn stop_all_commands(&mut self) {
        let mut killed: Vec<String> = Vec::new();
        for svc in self.services.iter_mut() {
            if svc.kind != "command" {
                continue;
            }
            if matches!(svc.state.as_str(), "running" | "starting") {
                if let Some(pid) = svc.pid {
                    proc::kill_tree(pid);
                }
                // Child 留着给 poll_one 回收（否则 Unix 上会变成僵尸），
                // intent_stop 防止它被当成「意外退出」触发自动重启。
                svc.intent_stop = true;
                svc.pid = None;
                svc.state = "stopped".into();
                svc.detail = "DevDeck 退出时停止".into();
                killed.push(svc.id.clone());
            }
        }
        for id in killed {
            self.runtimes.remove(&id);
        }
    }

    /// 列表最后一列：最近 3 行输出。批量行把成员各自最后一行拼起来，成员行取自己的。
    fn tail_of(&self, svc: &Svc, batch: bool, members: &[String]) -> Vec<String> {
        let clean = |lines: Vec<String>| -> Vec<String> {
            lines
                .into_iter()
                .map(|l| crate::logs::strip_ansi(&l).trim_end().to_string())
                .filter(|l| !l.trim().is_empty())
                .collect()
        };
        if !batch {
            if svc.kind != "command" {
                return Vec::new();
            }
            let lines = svc.logs.lock().map(|b| b.snapshot(3)).unwrap_or_default();
            return clean(lines);
        }
        let mut out: Vec<String> = Vec::new();
        for member in members {
            let Some(mi) = self.member_idx_of(svc, member) else { continue };
            let m = &self.services[mi];
            if m.kind != "command" {
                continue;
            }
            let last = m
                .logs
                .lock()
                .map(|b| b.snapshot(1))
                .unwrap_or_default()
                .into_iter()
                .find(|l| !l.trim().is_empty());
            if let Some(line) = last {
                out.push(format!("{} {}", m.name, line.trim_end()));
            }
        }
        if out.len() > 3 {
            out = out.split_off(out.len() - 3);
        }
        out
    }

    fn view(&self, svc: &Svc) -> ServiceView {
        let batch = svc.kind == "batch";
        let members = self.effective_members(svc);
        // 批量行的状态由成员算出来；成员行记下自己的父行，界面据此缩进
        let mut batch_cpu: Option<f32> = None;
        let mut batch_mem: Option<u64> = None;
        let (state, detail, can_start, can_stop) = if batch {
            let mut total = 0;
            let mut running = 0;
            let mut starting = 0;
            let mut errors = 0;
            for member in &members {
                let Some(mi) = self.member_idx_of(svc, member) else { continue };
                total += 1;
                let m = &self.services[mi];
                if let Some(c) = m.cpu_pct {
                    batch_cpu = Some(batch_cpu.unwrap_or(0.0) + c);
                }
                if let Some(b) = m.mem_bytes {
                    batch_mem = Some(batch_mem.unwrap_or(0) + b);
                }
                match m.state.as_str() {
                    "running" => running += 1,
                    "starting" | "stopping" => starting += 1,
                    "error" => errors += 1,
                    _ => {}
                }
            }
            let state = Self::batch_state(running, starting, errors);
            (
                state.to_string(),
                format!("{running}/{total} 运行中"),
                running < total || starting > 0,
                running > 0 || starting > 0,
            )
        } else {
            (svc.state.clone(), svc.detail.clone(), svc.can_start(), svc.can_stop())
        };
        let tail = self.tail_of(svc, batch, &members);
        // 还在用上次缓存的状态（后台正在核对），界面上标成「旧数据」
        let stale = svc.from_cache;
        // 端口筹码只跟着「活着」的状态走：stop / error 的服务即便 port_live 还缓着上次
        // 的探测结果（每 3s 才刷一次），也不该再亮绿（A4）。
        let show_live = matches!(state.as_str(), "running" | "starting" | "stopping" | "blocked");
        // 一个脚本可能起多个服务：端口全列出来，跑着的时候再带上进程树里的 pid
        let mut ports = all_ports(&svc.def);
        if batch {
            ports.clear();
            for m in &members {
                if let Some(mi) = self.member_idx_of(svc, m) {
                    ports.extend(all_ports(&self.services[mi].def));
                }
            }
            ports.sort_unstable();
            ports.dedup();
        }
        let entries: Vec<ServiceEntry> = if batch {
            Vec::new()
        } else {
            match &svc.def.entries {
                Some(list) if !list.is_empty() => list
                    .iter()
                    .map(|e| ServiceEntry {
                        port: e.port,
                        label: e.label.clone(),
                        url: reachable_url(e.port, e.url.as_deref()),
                        hint: e.hint.clone(),
                        live: show_live && self.port_live.get(&e.port).copied().unwrap_or(false),
                    })
                    .collect(),
                _ => ports
                    .iter()
                    .map(|p| ServiceEntry {
                        port: *p,
                        label: None,
                        url: reachable_url(*p, svc.url.as_deref()),
                        hint: None,
                        live: show_live && self.port_live.get(p).copied().unwrap_or(false),
                    })
                    .collect(),
            }
        };
        let pids: Vec<u32> = if !batch && svc.state == "running" {
            match svc.pid {
                Some(pid) => {
                    let mut list = vec![pid];
                    for d in proc::descendants(pid) {
                        if !list.contains(&d) {
                            list.push(d);
                        }
                    }
                    list
                }
                None => Vec::new(),
            }
        } else {
            Vec::new()
        };
        ServiceView {
            tail,
            stale,
            ports,
            pids,
            entries,
            id: svc.id.clone(),
            kind: svc.kind.clone(),
            name: svc.name.clone(),
            project: svc.project.clone(),
            state,
            owner: svc.owner.clone(),
            port: svc.port,
            url: svc.url.clone(),
            subtitle: svc.subtitle.clone(),
            status: svc.status.clone(),
            probe: svc.probe.clone(),
            logs_path: Some(crate::config::log_path(&svc.id).to_string_lossy().to_string()),
            detail,
            can_start,
            can_stop,
            auto_start: auto_start_wanted(&self.settings, &svc.id, &svc.def),
            since: svc.since,
            error_line: svc.error_line.clone(),
            project_path: svc.project_path.clone(),
            order: svc.order,
            batch,
            members: members.clone(),
            parent: self.parent_of(svc),
            auto_restart: auto_restart_wanted(&self.settings, &svc.id, &svc.def),
            blocked_port: svc.blocked.as_ref().map(|(port, _)| *port),
            blocked_pid: svc.blocked.as_ref().and_then(|(_, pids)| pids.first().copied()),
            blocked_pids: svc.blocked.as_ref().map(|(_, pids)| pids.clone()).unwrap_or_default(),
            cpu_pct: if batch { batch_cpu } else { svc.cpu_pct },
            mem_bytes: if batch { batch_mem } else { svc.mem_bytes },
        }
    }

    /// 批量行的成员：写了 "*" 就是这个项目里所有非批量服务。
    fn effective_members(&self, batch: &Svc) -> Vec<String> {
        let raw = batch.def.members.clone().unwrap_or_default();
        if raw.iter().any(|m| m == "*") {
            return self
                .services
                .iter()
                .filter(|s| s.kind != "batch" && s.project_path == batch.project_path)
                .map(|s| s.def.id.clone())
                .collect();
        }
        raw
    }

    fn member_idx_of(&self, batch: &Svc, member: &str) -> Option<usize> {
        self.services
            .iter()
            .position(|s| s.def.id == member && s.kind != "batch" && s.project_path == batch.project_path)
    }

    fn parent_of(&self, svc: &Svc) -> Option<String> {
        if svc.kind == "batch" {
            return None;
        }
        self.services
            .iter()
            .find(|b| {
                b.kind == "batch"
                    && b.project_path == svc.project_path
                    && self.effective_members(b).iter().any(|x| x == &svc.def.id)
            })
            .map(|b| b.id.clone())
    }

    pub fn snapshot(&self) -> Snapshot {
        let mut views: Vec<ServiceView> = self.services.iter().map(|s| self.view(s)).collect();
        if self.settings.ui.show_undeclared_containers {
            let declared: HashSet<String> = self
                .services
                .iter()
                .filter(|s| s.kind == "podman")
                .map(|s| s.def.container.clone().unwrap_or_default())
                .collect();
            views.extend(
                self.podman_containers
                    .iter()
                    .filter(|c| !declared.contains(&c.name))
                    .map(|c| {
                        let state = podman::map_state(&c.state).to_string();
                        ServiceView {
                            stale: false,
                            probe: String::new(),
                            logs_path: None,
                            id: format!("podman:{}", c.name),
                            kind: "podman".into(),
                            name: c.name.clone(),
                            project: GLOBAL_GROUP.into(),
                            state: state.clone(),
                            owner: "podman".into(),
                            port: first_port(&c.ports),
                            url: None,
                            subtitle: format!("{} · 未注册", c.image),
                            status: c.status.clone(),
                            detail: c.ports.clone(),
                            can_start: state == "stopped",
                            can_stop: state == "running" || state == "starting",
                            auto_start: false,
                            since: 0,
                            error_line: None,
                            project_path: None,
                            order: 0,
                            batch: false,
                            members: Vec::new(),
                            parent: None,
                            auto_restart: false,
                            blocked_port: None,
                            blocked_pid: None,
                            blocked_pids: Vec::new(),
                            ports: Vec::new(),
                            pids: Vec::new(),
                            entries: Vec::new(),
                            cpu_pct: None,
                            mem_bytes: None,
                            tail: Vec::new(),
                        }
                    }),
            );
        }
        let mut order: Vec<String> = Vec::new();
        for v in &views {
            if !order.contains(&v.project) {
                order.push(v.project.clone());
            }
        }
        order.sort_by_key(|name| group_sort_key(name));
        let groups: Vec<GroupView> = order
            .into_iter()
            .map(|name| {
                let mut items: Vec<ServiceView> = views.iter().filter(|v| v.project == name).cloned().collect();
                // 批量行排在本组最前，成员紧跟在它后面
                items.sort_by_key(|v| (if v.parent.is_some() { 1 } else { 0 }, v.order));
                GroupView {
                    path: if name == GLOBAL_GROUP {
                        None
                    } else {
                        self.services
                            .iter()
                            .find(|s| s.project == name)
                            .and_then(|s| s.project_path.clone())
                    },
                    name,
                    services: items,
                }
            })
            .collect();
        Snapshot {
            groups,
            podman: PodmanStatus {
                available: self.podman_available,
                distro: self.settings.podman.distro.clone(),
                error: self.podman_error.clone(),
            },
            running_count: self.services.iter().filter(|s| s.state == "running").count(),
            total_count: self.services.len(),
            last_tick: self.last_tick,
            config_errors: self.config_errors.clone(),
            settings: self.settings.clone(),
        }
    }
}

#[derive(Default)]
struct PollOutcome {
    runtime_gone: bool,
}

/// readyRegex 的真实语义：优先编译成正则；写错了就退回「按 | 拆成多个子串」的笨办法，
/// 免得一个配置笔误让服务永远不就绪（旧实现只做 line.contains，`A|B` 这种写法永远不命中）。
enum ReadyMatch {
    Regex(regex::Regex),
    Alternatives(Vec<String>),
    Off,
}

impl ReadyMatch {
    fn matched(&self, line: &str) -> bool {
        match self {
            ReadyMatch::Regex(re) => re.is_match(line),
            ReadyMatch::Alternatives(alts) => alts.iter().any(|a| line.contains(a.as_str())),
            ReadyMatch::Off => false,
        }
    }
}

fn compile_ready(spec: Option<&str>) -> ReadyMatch {
    let Some(raw) = spec.map(str::trim).filter(|s| !s.is_empty()) else {
        return ReadyMatch::Off;
    };
    if let Ok(re) = regex::Regex::new(raw) {
        return ReadyMatch::Regex(re);
    }
    let alts: Vec<String> = raw
        .split('|')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if alts.is_empty() {
        ReadyMatch::Off
    } else {
        ReadyMatch::Alternatives(alts)
    }
}

/// 按字节读行再解码：`BufRead::lines()` 遇到第一个非 UTF-8 字节就 Err，
/// 而 `map_while(Result::ok)` 会让整条读线程**静默结束**——中文 Windows 上 Python 打的 GBK
/// 日志就正好死在这里（面板永远是「无输出」）。
fn pump_lines<R: std::io::Read>(reader: R, mut on_line: impl FnMut(&str)) {
    use std::io::BufRead;
    let mut reader = std::io::BufReader::new(reader);
    let mut raw: Vec<u8> = Vec::new();
    loop {
        raw.clear();
        match reader.read_until(b'\n', &mut raw) {
            Ok(0) => break,
            Ok(_) => {
                while matches!(raw.last(), Some(b'\n') | Some(b'\r')) {
                    raw.pop();
                }
                let line = crate::logs::decode_bytes(&raw);
                on_line(&line);
            }
            Err(_) => break,
        }
    }
}

fn attach_readers(
    child: &mut Child,
    logs: Arc<Mutex<LogBuffer>>,
    ready: Arc<AtomicBool>,
    regex: Option<String>,
    file: Option<std::path::PathBuf>,
) {
    if let Some(stdout) = child.stdout.take() {
        let logs = logs.clone();
        let ready = ready.clone();
        let file = file.clone();
        let matcher = compile_ready(regex.as_deref());
        std::thread::spawn(move || {
            pump_lines(stdout, |line| {
                if !ready.load(Ordering::SeqCst) && matcher.matched(line) {
                    ready.store(true, Ordering::SeqCst);
                }
                if let Ok(mut buf) = logs.lock() {
                    buf.write(&format!("{line}\n"));
                }
                if let Some(path) = file.as_deref() {
                    crate::logs::append_to_file(path, &format!("{line}\n"));
                }
            });
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let logs = logs.clone();
        let ready = ready.clone();
        let file = file.clone();
        let matcher = compile_ready(regex.as_deref());
        std::thread::spawn(move || {
            pump_lines(stderr, |line| {
                // stderr 也参与就绪判断：Flask / Next 的 "Running on …" 都打在 stderr
                if !ready.load(Ordering::SeqCst) && matcher.matched(line) {
                    ready.store(true, Ordering::SeqCst);
                }
                if let Ok(mut buf) = logs.lock() {
                    buf.write(&format!("{line}\n"));
                }
                if let Some(path) = file.as_deref() {
                    crate::logs::append_to_file(path, &format!("{line}\n"));
                }
            });
        });
    }
}

/// 判断一个 bash.exe 是不是 WSL 的：`C:\Windows\System32\bash.exe` 是 WSL 启动器，
/// 它执行 `bash -c "npm run dev"` 时跑在 Linux 侧，项目路径会变成 `/mnt/e/...`，
/// 端口也绑在 WSL 的网络上，Windows 这边探不到 —— 表现为「启动超时」。
/// macOS / Linux 上传进来的路径不以 `bash.exe` 结尾，这里恒返回 false，无副作用。
fn is_wsl_bash(path: &str) -> bool {
    let low = path.to_ascii_lowercase().replace('/', "\\");
    // 裸写的 "bash" / "bash.exe" 交给 PATH 解析，Windows 上几乎总是 System32 里那个 WSL 启动器
    if low == "bash" || low == "bash.exe" {
        return true;
    }
    if !low.ends_with("bash.exe") {
        return false;
    }
    low.contains("\\windows\\system32\\")
        || low.contains("\\windows\\sysnative\\")
        || low.contains("\\windowsapps\\")
}

/// 问 git 自己装在哪：`git --exec-path` 返回 `<GitRoot>\mingw64\libexec\git-core`，
/// 由此反推 `<GitRoot>\bin\bash.exe`。比写死盘符可靠（Git 常装在 D 盘或用户目录），
/// 也能覆盖便携版 Git。返回的命令行不可用时悄悄失败。
#[cfg(windows)]
fn git_root_from_exec_path() -> Option<PathBuf> {
    let out = proc::silent(Command::new("git"))
        .args(["--exec-path"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        return None;
    }
    // libexec/git-core → 上三级是 Git 根目录
    let core = PathBuf::from(text);
    let root = core.parent()?.parent()?.parent()?;
    Some(root.to_path_buf())
}

/// 问 `where bash` 到底解析到哪个文件：PATH 上的 bash 通常是 WSL 启动器，
/// 但也可能是用户自己加的 Git Bash 目录，不能一律当成 WSL。
#[cfg(windows)]
fn where_bash() -> Option<String> {
    let out = proc::silent(Command::new("where"))
        .arg("bash")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .map(|l| l.to_string())
}

/// `shell: "bash"` 用哪个 bash：可以用 DEVDECK_BASH 覆盖；
/// Windows 找 Git Bash（绝不把 `bash -c` 交给 WSL 启动器），
/// macOS / Linux 找系统 bash（Homebrew 的 bash 更新，优先）。
pub fn bash_path() -> String {
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(p) = std::env::var("DEVDECK_BASH") {
        candidates.push(p);
    }
    #[cfg(windows)]
    {
        if let Some(root) = git_root_from_exec_path() {
            for sub in ["bin\\bash.exe", "usr\\bin\\bash.exe"] {
                candidates.push(root.join(sub).to_string_lossy().to_string());
            }
        }
        for p in [
            r"D:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files (x86)\Git\bin\bash.exe",
        ] {
            candidates.push(p.to_string());
        }
    }
    #[cfg(unix)]
    for p in ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", "/bin/bash"] {
        candidates.push(p.to_string());
    }
    for p in candidates {
        if Path::new(&p).is_file() && !is_wsl_bash(&p) {
            return p;
        }
    }
    #[cfg(windows)]
    {
        // PATH 上的 bash 可能是 Git Bash 也可能是 WSL，交给 where 判一下。
        if let Some(p) = where_bash() {
            if !is_wsl_bash(&p) {
                return p;
            }
        }
        // 所有已知位置都不存在时退回 PATH 上的 "bash"：它可能是 WSL，
        // 所以 start_command 会用 is_wsl_bash 复核并给出明确报错，而不是让服务静默卡到超时。
    }
    "bash".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn def(kind: &str) -> ServiceDef {
        ServiceDef {
            id: "dev".into(),
            kind: kind.into(),
            name: Some("开发".into()),
            ..Default::default()
        }
    }

    #[test]
    fn container_services_land_in_global_group() {
        assert_eq!(group_name("podman", "Demo 示例项目"), "全局");
        assert_eq!(group_name("command", "mtj"), "mtj");
    }

    #[test]
    fn global_group_sorts_before_projects() {
        let mut names = vec!["mtj".to_string(), "全局".to_string(), "are".to_string()];
        names.sort_by_key(|n| group_sort_key(n));
        assert_eq!(names, vec!["全局".to_string(), "are".to_string(), "mtj".to_string()]);
    }

    #[test]
    fn health_check_needs_three_misses_before_calling_it_dead() {
        assert_eq!(health_verdict(0, true), (0, false));
        assert_eq!(health_verdict(0, false), (1, false));
        assert_eq!(health_verdict(1, false), (2, false));
        // 第三次才判定假活
        assert_eq!(health_verdict(2, false), (3, true));
        assert_eq!(health_verdict(3, false), (4, true));
        // 一次应答就清零，不会攒着旧错误
        assert_eq!(health_verdict(2, true), (0, false));
    }

    #[test]
    fn services_with_url_wait_for_http_not_just_open_port() {
        // 声明了 url：端口在听也不算起来，必须 HTTP 应答
        assert_eq!(
            readiness(Some("http://127.0.0.1:8767/"), false, true, true, false, false),
            None
        );
        assert_eq!(
            readiness(Some("http://127.0.0.1:8767/"), true, false, true, false, false),
            Some("HTTP 应答")
        );
        // 没声明 url：维持原来的三路判据
        assert_eq!(readiness(None, false, false, true, false, false), Some("端口就绪"));
        assert_eq!(readiness(None, false, true, false, false, false), Some("日志命中 readyRegex"));
        assert_eq!(readiness(None, false, false, false, true, false), Some("宽限期到"));
        assert_eq!(readiness(None, false, false, false, false, false), None);
    }

    #[test]
    fn url_service_with_live_port_falls_back_after_http_grace() {
        let url = Some("http://127.0.0.1:8767/");
        // 宽限期未到：仍然死等 HTTP
        assert_eq!(readiness(url, false, false, true, false, false), None);
        // 宽限期到了且端口在听：按端口判就绪，但原因里必须写明 HTTP 没应答
        assert_eq!(
            readiness(url, false, false, true, false, true),
            Some("端口就绪（HTTP 未应答）")
        );
        // 日志里命中了 readyRegex 也认，同样标注
        assert_eq!(
            readiness(url, false, true, false, false, true),
            Some("日志命中（HTTP 未应答）")
        );
        // 宽限期到了但端口没听、日志没命中：不能凭空判活
        assert_eq!(readiness(url, false, false, false, false, true), None);
        // 端口在听、日志也命中时优先报端口
        assert_eq!(
            readiness(url, false, true, true, false, true),
            Some("端口就绪（HTTP 未应答）")
        );
        // HTTP 一旦通了，仍然按最可信的判据报
        assert_eq!(readiness(url, true, true, true, false, true), Some("HTTP 应答"));
    }

    #[test]
    fn adoption_needs_http_answer_not_just_open_port() {
        // 进程活着、端口在听、HTTP 也应答 → 认领成运行中
        assert_eq!(adoption(true, true, true), Adoption::Running);
        // 端口在听但不应答（僵尸进程）→ 标成被占用，让用户决定强启
        assert_eq!(adoption(true, true, false), Adoption::Blocked);
        // 进程没了，或端口没在听 → 记录作废
        assert_eq!(adoption(false, true, true), Adoption::Stale);
        assert_eq!(adoption(true, false, true), Adoption::Stale);
    }

    #[test]
    fn auto_restart_prefers_user_override() {
        let mut settings = Settings::default();
        let mut d = def("command");
        d.auto_restart = Some(true);
        assert!(auto_restart_wanted(&settings, "x", &d));
        settings.auto_restart.insert("x".into(), false);
        assert!(!auto_restart_wanted(&settings, "x", &d), "用户关掉时以用户为准");
        assert!(!auto_restart_wanted(&settings, "y", &def("command")), "没配默认不重启");
    }

    #[test]
    fn port_check_self_skips_managed_port() {
        let mut d = def("command");
        d.port = Some(4321);
        assert_eq!(d.port_check, None, "默认由 DevDeck 管端口");
        d.port_check = Some("self".into());
        assert_eq!(d.port_check.as_deref(), Some("self"));
    }

    #[test]
    fn command_ids_embed_project_path() {
        let id = id_for(Path::new(r"E:\projects\demo"), &def("command"));
        assert_eq!(id, r"command:E:\projects\demo:dev");
    }

    #[test]
    fn podman_ids_are_global_by_container() {
        let mut d = def("podman");
        d.container = Some("mysql80".into());
        assert_eq!(id_for(Path::new(r"E:\projects\a"), &d), "podman:mysql80");
        assert_eq!(id_for(Path::new(r"E:\projects\b"), &d), "podman:mysql80");
    }

    #[test]
    fn parses_first_host_port() {
        assert_eq!(first_port("3306->3306/tcp"), Some(3306));
        assert_eq!(first_port("5173->5173/tcp, 8080->8080/tcp"), Some(5173));
        assert_eq!(first_port("无端口映射"), None);
    }

    #[test]
    fn stop_sweeps_only_ports_devdeck_manages() {
        assert_eq!(should_sweep_port(Some(5182), false), Some(5182), "自己管端口的服务，停下后要清残留");
        assert_eq!(should_sweep_port(Some(5182), true), None, "接入方自己管端口时不要越俎代庖");
        assert_eq!(should_sweep_port(None, false), None, "没声明端口的服务没得清");
    }

    #[test]
    fn force_free_port_true_when_port_already_free() {
        let _guard = proc::PORT_TEST_LOCK.lock().unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(force_free_port(port), "端口本来就空着，强启不该卡住");
    }

    #[test]
    fn start_blocks_when_port_listened_on_ipv6_and_reports_owner() {
        let _guard = proc::PORT_TEST_LOCK.lock().unwrap();
        // 回归：vite 只绑 ::1 时，老代码 probe_port(127.0.0.1) 探不到 → 以为端口空着照常启动，
        // 然后 vite 自己 EADDRINUSE 死掉；start-force 又因为 port_owner_pids 拿不到 pid 杀不掉，
        // 用户看到的就是「强启没用」。这条测试锁住：能探到 IPv6 监听，也能报出占用者 pid。
        let Ok(listener) = std::net::TcpListener::bind("[::1]:0") else {
            return;
        };
        let port = listener.local_addr().unwrap().port();
        let mut d = def("command");
        d.port = Some(port);
        d.cmd = Some("true".into());
        let dir = std::env::temp_dir().join("devdeck-test-ipv6-blocked");
        let mut reg = Registry::new(Settings::default(), RuntimesStore::default());
        reg.apply_discovery(&DiscoveryResult {
            projects: vec![DiscoveredProject {
                dir: dir.clone(),
                file: dir.join("devdeck.json"),
                name: "testproj".into(),
                services: vec![d.clone()],
                mtime_ms: 0,
            }],
            errors: vec![],
        });
        let id = id_for(&dir, &d);
        let r = reg.act(&id, "start");
        assert!(!r.ok, "端口已经有人在监听，不该放行启动");
        let snap = reg.snapshot();
        let svc = snap
            .groups
            .iter()
            .flat_map(|g| g.services.iter())
            .find(|s| s.id == id)
            .expect("服务应该出现在快照里");
        assert_eq!(svc.state, "blocked");
        assert_eq!(svc.blocked_port, Some(port));
        assert!(
            svc.blocked_pids.contains(&std::process::id()),
            "占用者 pid 必须能报出来（本机 netstat 看不到这条监听，要走 PowerShell 兜底），实际 {:?}",
            svc.blocked_pids
        );
    }

    #[test]
    fn auto_start_prefers_user_setting_over_file() {
        let mut settings = Settings::default();
        let mut d = def("command");
        d.auto_start = Some(true);
        assert!(auto_start_wanted(&settings, "x", &d));
        settings.auto_start.insert("x".into(), false);
        assert!(!auto_start_wanted(&settings, "x", &d));
    }

    #[test]
    fn bash_path_prefers_env_override() {
        let dir = std::env::temp_dir().join(format!("devdeck-bash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("custom-bash");
        std::fs::write(&fake, b"").unwrap();
        std::env::set_var("DEVDECK_BASH", &fake);
        assert_eq!(bash_path(), fake.to_string_lossy());
        std::env::remove_var("DEVDECK_BASH");
    }

    #[test]
    fn is_wsl_bash_rejects_the_wsl_launcher_only() {
        // 系统自带的 bash.exe 是 WSL 启动器，交给它 `bash -c` 会跑进 Linux 侧
        assert!(is_wsl_bash(r"C:\Windows\System32\bash.exe"));
        assert!(is_wsl_bash(r"c:\windows\system32\bash.exe"));
        assert!(is_wsl_bash(r"C:\Windows\Sysnative\bash.exe"));
        assert!(is_wsl_bash(r"C:\Program Files\WindowsApps\Foo\bash.exe"));
        // PATH 上裸写的 "bash" 解析后多半也是 WSL，按 WSL 处理
        assert!(is_wsl_bash("bash"));
        assert!(is_wsl_bash("bash.exe"));
        // Git Bash 是合法候选
        assert!(!is_wsl_bash(r"D:\Program Files\Git\bin\bash.exe"));
        assert!(!is_wsl_bash(r"C:\Program Files\Git\usr\bin\bash.exe"));
        // 其它 shell 不该被当成 WSL bash
        assert!(!is_wsl_bash(r"C:\Windows\System32\cmd.exe"));
        assert!(!is_wsl_bash(r"C:\Windows\System32\wsl.exe"));
    }

    #[test]
    fn stop_clears_stale_port_status() {
        let dir = std::env::temp_dir().join("devdeck-test-stop-clear");
        let d = def("command");
        let mut reg = Registry::new(Settings::default(), RuntimesStore::default());
        reg.apply_discovery(&DiscoveryResult {
            projects: vec![DiscoveredProject {
                dir: dir.clone(),
                file: dir.join("devdeck.json"),
                name: "testproj".into(),
                services: vec![d.clone()],
                mtime_ms: 0,
            }],
            errors: vec![],
        });
        let id = id_for(&dir, &d);
        {
            let idx = *reg.index.get(&id).unwrap();
            let svc = &mut reg.services[idx];
            svc.state = "running".into();
            svc.status = "端口 5173 监听中".into();
            svc.pid = None;
        }
        assert!(reg.act(&id, "stop").ok);
        let idx = *reg.index.get(&id).unwrap();
        assert_eq!(reg.services[idx].state, "stopped");
        assert!(reg.services[idx].status.is_empty(), "停下后不该再留着端口监听中的旧 status");
        assert!(reg.services[idx].probe.is_empty());
    }
}



/// `*` 通配（够用：只处理文件名里的星号，不跨目录）
/// 通配匹配：`*` 匹配任意长度（含空、含点），`?` 匹配恰好一个字符。
///
/// 旧实现只支持一个 `*` 且要求它落在结尾段（`*.log` 能匹配、`*2024*.log` 不能），
/// 于是 `logs: ["logs/*-*.log"]` 这类常见声明会静默匹配不到任何文件，
/// 用户看到的是「日志一直空着」，而不是报错。这里用经典的双指针回溯实现，
/// 支持任意多个 `*` 与 `?`，不做递归以免长文件名爆栈。
pub fn glob_match(name: &str, pat: &str) -> bool {
    let n: Vec<char> = name.chars().collect();
    let p: Vec<char> = pat.chars().collect();
    let (mut ni, mut pi) = (0usize, 0usize);
    // 记下最近一个 `*` 的位置，回溯时从它后面重新对齐
    let mut star: Option<usize> = None;
    let mut mark = 0usize;
    while ni < n.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == n[ni]) {
            ni += 1;
            pi += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ni;
            pi += 1;
        } else if let Some(s) = star {
            // 上一段没对上：让那个 `*` 多吃一个字符再试
            pi = s + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    // 模式尾部剩下的必须全是 `*`（`*` 可以匹配空串）
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// 把 `scripts/tmp/*.log` 这样的声明展开成真实文件列表（相对 base）
pub fn expand_log_files(base: &Path, pattern: &str) -> Vec<PathBuf> {
    let pat = Path::new(pattern);
    let full = if pat.is_absolute() {
        pat.to_path_buf()
    } else {
        base.join(pat)
    };
    let wildcard = wildcard_part(pattern);
    if wildcard.is_none() {
        return if full.exists() { vec![full] } else { vec![] };
    }
    let dir = full.parent().unwrap_or(Path::new(".")).to_path_buf();
    let file_pat = wildcard.unwrap_or_default();
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if glob_match(&name, &file_pat) && entry.path().is_file() {
                out.push(entry.path());
            }
        }
    }
    out.sort();
    out
}

fn wildcard_part(pattern: &str) -> Option<String> {
    let file = pattern.rsplit(['/', '\\']).next()?.to_string();
    if file.contains('*') || file.contains('?') {
        Some(file)
    } else {
        None
    }
}

#[cfg(test)]
mod logfile_tests {
    use super::*;

    #[test]
    fn glob_matches_star_suffix() {
        assert!(glob_match("server.log", "*.log"));
        assert!(glob_match("admin.log", "*.log"));
        assert!(!glob_match("admin.txt", "*.log"));
        assert!(glob_match("server.log", "server.log"));
        // 轮转出来的 .1 也算同一份日志的延续，通配应当覆盖
        assert!(glob_match("server.log.1", "*.log*"));
        assert!(!glob_match("server.log.1", "*.log"));
    }

    #[test]
    fn glob_supports_multiple_stars_and_question_marks() {
        assert!(glob_match("app-2024-01-02.log", "app-*-*-*.log"));
        assert!(glob_match("a.log", "*.log"));
        assert!(glob_match("abc.log", "a*c*.log"));
        assert!(!glob_match("abc.txt", "a*c*.log"));
        // `?` 恰好一个字符
        assert!(glob_match("a1.log", "a?.log"));
        assert!(!glob_match("a12.log", "a?.log"));
        assert!(glob_match("devdeck-error.log", "devdeck-?????.log"));
        // 连续星号与空匹配
        assert!(glob_match("hello", "hello**"));
        assert!(glob_match("", "*"));
        assert!(glob_match("anything", "*"));
        assert!(!glob_match("hello", "hello?"));
        // 中间段的星号是旧实现的漏洞：以前只有结尾那一段能带 `*`
        assert!(glob_match("server-2024-05.log", "server-*.log"));
    }

    #[test]
    fn expand_finds_files_by_pattern() {
        let dir = std::env::temp_dir().join(format!("devdeck-glob-{}", std::process::id()));
        let _ = std::fs::create_dir_all(dir.join("tmp"));
        std::fs::write(dir.join("tmp/server.log"), "a").unwrap();
        std::fs::write(dir.join("tmp/admin.log"), "b").unwrap();
        std::fs::write(dir.join("tmp/readme.txt"), "c").unwrap();
        let files = expand_log_files(&dir, "tmp/*.log");
        assert_eq!(files.len(), 2, "{files:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn expand_missing_file_is_empty() {
        let dir = std::env::temp_dir();
        assert!(expand_log_files(&dir, "no-such-file-xyz.log").is_empty());
    }

    #[test]
    fn reachable_url_leaves_other_hosts_alone() {
        assert_eq!(
            reachable_url(8080, Some("http://example.com:8080/x")),
            Some("http://example.com:8080/x".to_string())
        );
        assert_eq!(reachable_url(8080, None), None);
    }

    #[test]
    fn reachable_url_keeps_ipv4_when_nothing_listens() {
        assert_eq!(
            reachable_url(59999, Some("http://127.0.0.1:59999/")),
            Some("http://127.0.0.1:59999/".to_string())
        );
    }
}
