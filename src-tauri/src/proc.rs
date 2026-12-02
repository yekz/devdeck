//! 进程与端口：探测、存活、杀进程树。全部走 Windows 自带命令，不引第三方库。
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn silent(mut cmd: Command) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// 本机回环地址。vite / npm 在 Windows 上把 localhost 解析成 ::1，服务只绑 IPv6 回环是常态，
/// 只探 127.0.0.1 会把「明明在跑」误判成「没起来」。
pub const LOOPBACK_HOSTS: [&str; 2] = ["127.0.0.1", "::1"];

pub fn probe_host(host: &str, port: u16) -> bool {
    let Ok(ip) = host.parse::<IpAddr>() else {
        return false;
    };
    TcpStream::connect_timeout(&SocketAddr::new(ip, port), Duration::from_millis(120)).is_ok()
}

/// 端口是否有服务在监听：IPv4 或 IPv6 回环任一可连即算在跑。
pub fn probe_port(port: u16) -> bool {
    LOOPBACK_HOSTS.iter().any(|host| probe_host(host, port))
}

pub fn wait_for_port(port: u16, timeout_ms: u64, interval_ms: u64) -> bool {
    let start = Instant::now();
    loop {
        if probe_port(port) {
            return true;
        }
        if start.elapsed() >= Duration::from_millis(timeout_ms) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(interval_ms));
    }
}

/// 从 URL 里取 (host, port, path)。只认 http://，https 不做（本地服务没有证书需求）。
pub fn parse_http_target(url: &str) -> Option<(String, u16, String)> {
    let rest = url.trim().strip_prefix("http://")?;
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) => (h.to_string(), p.parse::<u16>().ok()?),
        None => (hostport.to_string(), 80),
    };
    if host.is_empty() {
        return None;
    }
    Some((host, port, path.to_string()))
}

/// 把一个 (host, port) 解析成候选连接地址，按优先级排好。
///
/// 三件事在这里一起解决：
/// 1. `localhost` 这类主机名必须先解析——以前直接 `host.parse::<IpAddr>()`，`localhost` 解析失败
///    就等于「永远不就绪」，最后表现为 60s 后报「启动超时：端口 X 未就绪」，而服务其实好好的。
/// 2. 回环地址要补齐另一个协议族。声明写 `127.0.0.1`、服务只绑 `::1`（vite 在 Windows 上就这么干）
///    是常态，只试一个地址会误判。
/// 3. 顺序固定：先用户写的那个地址，再补协议族，避免把一个能用的服务探成死的。
fn resolve_targets(host: &str, port: u16) -> Vec<SocketAddr> {
    let mut out: Vec<SocketAddr> = Vec::new();
    let mut push = |addr: SocketAddr| {
        if !out.contains(&addr) {
            out.push(addr);
        }
    };

    let literal = host.parse::<IpAddr>().ok();
    match literal {
        Some(ip) => push(SocketAddr::new(ip, port)),
        None => {
            if let Ok(list) = (host, port).to_socket_addrs() {
                for addr in list {
                    push(addr);
                }
            }
        }
    }

    let loopback = match literal {
        Some(ip) => ip.is_loopback(),
        None => host.eq_ignore_ascii_case("localhost"),
    };
    if loopback {
        for candidate in LOOPBACK_HOSTS {
            if let Ok(ip) = candidate.parse::<IpAddr>() {
                push(SocketAddr::new(ip, port));
            }
        }
    }
    out
}

fn http_request(host: &str, port: u16, path: &str, timeout_ms: u64) -> Option<String> {
    let targets = resolve_targets(host, port);
    if targets.is_empty() {
        return None;
    }
    // 整个探测（连接 + 读首包）共用一个预算，不随候选地址数量膨胀：
    // 健康检查每拍只给 700ms，四个地址各给 700ms 会把 registry 锁按住三秒。
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(50));
    use std::io::{Read, Write};
    let req = format!("GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
    let total = targets.len();
    for (idx, addr) in targets.iter().enumerate() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        // 按剩下的候选数均分剩余预算。不能把整份预算都给第一个候选：
        // 某些机器/沙箱上「连接被拒」要等 2s 才返回，第一个候选（常见是 localhost 先解析出的 ::1）
        // 会把预算吃干净，后面真正在听的那个地址一次都试不到，于是又变回「永远不就绪」。
        let left = (total - idx) as u32;
        let slice = (remaining / left).max(Duration::from_millis(80));
        let budget = slice.min(remaining);
        let Ok(mut stream) = TcpStream::connect_timeout(addr, budget) else {
            continue;
        };
        let after = deadline.saturating_duration_since(Instant::now());
        if after.is_zero() {
            continue;
        }
        let _ = stream.set_read_timeout(Some(after));
        let _ = stream.set_write_timeout(Some(after));
        if stream.write_all(req.as_bytes()).is_err() {
            continue;
        }
        let mut buf = [0u8; 64];
        match stream.read(&mut buf) {
            // 端口在听但一个字节都不回：多半是已经坏掉、只剩 socket 的僵尸进程。
            // 换下一个候选地址再试，别把一个还在启动中的服务直接判死。
            Ok(0) | Err(_) => continue,
            Ok(n) => return Some(String::from_utf8_lossy(&buf[..n]).to_string()),
        }
    }
    None
}

/// 服务的 HTTP 是否真的能应答。`false` = 没人监听 或 连上了但不应答。
pub fn http_ok(url: &str, timeout_ms: u64) -> bool {
    let Some((host, port, path)) = parse_http_target(url) else {
        return false;
    };
    match http_request(&host, port, &path, timeout_ms) {
        Some(head) => head.starts_with("HTTP/"),
        None => false,
    }
}

/// 从 tasklist 的 CSV 输出里找出 PID 精确等于 `want` 的那一行，返回进程名。
///
/// 以前这里是 `text.contains(&pid.to_string())`——子串匹配，查 pid 1234 时 12345、11234 都会命中，
/// 于是「进程早退出了」被判成「还活着」，界面上就是一个永远停在 starting 的僵尸服务。
#[cfg(windows)]
fn tasklist_row(text: &str, want: u32) -> Option<String> {
    for line in text.lines() {
        let cols: Vec<&str> = line.split(',').collect();
        if cols.len() < 2 {
            continue;
        }
        let pid_cell = cols[1].trim().trim_matches('"');
        if pid_cell.parse::<u32>().ok() != Some(want) {
            continue;
        }
        let name = cols[0].trim().trim_matches('"');
        return Some(name.to_string());
    }
    None
}

/// 查一个 pid 的进程名；进程不存在时返回 None。
#[cfg(windows)]
fn tasklist_lookup(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let out = silent(Command::new("tasklist"))
        .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
        .output()
        .ok()?;
    tasklist_row(&String::from_utf8_lossy(&out.stdout), pid)
}

#[cfg(windows)]
pub fn pid_alive(pid: u32) -> bool {
    tasklist_lookup(pid).is_some()
}

/// 用 `kill(pid, 0)` 探活：0 = 进程存在；EPERM = 存在但不属于当前用户；
/// ESRCH = 已经没了。比 spawn 一个 `ps` 便宜得多。
#[cfg(unix)]
pub fn pid_alive(pid: u32) -> bool {
    if pid == 0 || pid > i32::MAX as u32 {
        return false;
    }
    let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// 取进程名（不含 `.exe`），用于「强启要杀谁」的展示与系统进程拦截。
#[cfg(windows)]
pub fn pid_name(pid: u32) -> Option<String> {
    let name = tasklist_lookup(pid)?;
    if name.is_empty() {
        None
    } else {
        Some(name)
    }
}

/// macOS / Linux 的进程名：`ps -o comm=` 给的是可执行文件路径，取 basename。
#[cfg(unix)]
pub fn pid_name(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let out = silent(Command::new("ps"))
        .args(["-p", &pid.to_string(), "-o", "comm="])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().next()?.trim();
    if line.is_empty() {
        return None;
    }
    Some(line.rsplit('/').next().unwrap_or(line).to_string())
}

#[cfg(windows)]
pub fn kill_tree(pid: u32) {
    let _ = silent(Command::new("taskkill")).args(["/PID", &pid.to_string(), "/T", "/F"]).output();
    // taskkill 有时对已经退出的 pid 报错，这里忽略结果。
}

/// 结束整棵进程树：先 SIGTERM，给 1.2 秒收尾，再 SIGKILL。
///
/// 服务由 DevDeck 拉起时我们把它放进独立进程组（`process_group(0)`），
/// 所以 `pid` 就是组长，`killpg` 一次带走 shell、npm、vite 及它们再 fork 的子进程；
/// 认领来的旧进程不一定仍是组长，那就退化成按 `ps` 里的父子关系逐个发信号。
#[cfg(unix)]
pub fn kill_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    let pgid = unsafe { libc::getpgid(pid as libc::pid_t) };
    let is_group_leader = pgid > 0 && pgid == pid as libc::pid_t;
    signal_tree(pid, is_group_leader, libc::SIGTERM);
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(1200) {
        let gone = if is_group_leader {
            unsafe { libc::killpg(pgid, 0) != 0 }
        } else {
            !pid_alive(pid)
        };
        if gone {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    // 还赖着不走（忽略 TERM 的 dev server 不少）就直接 KILL。
    signal_tree(pid, is_group_leader, libc::SIGKILL);
}

#[cfg(unix)]
fn signal_tree(pid: u32, is_group_leader: bool, sig: libc::c_int) {
    if is_group_leader {
        unsafe {
            libc::killpg(pid as libc::pid_t, sig);
        }
        return;
    }
    let mut pids = descendants(pid);
    pids.reverse();
    for p in pids {
        unsafe {
            libc::kill(p as libc::pid_t, sig);
        }
    }
}

/// 进程收养所（Job Object）：把子进程挂进来，句柄一关整组跟着死。
///
/// 用来堵一个真实的坑：DevDeck 崩了 / 被任务管理器结束，正常退出路径不会跑，
/// `stop_commands_on_quit` 那次 taskkill 也就没了，dev server 全部变成孤儿进程
/// 继续占着端口。用户重新打开面板看到一堆「外部占用」，还得手动去杀。
///
/// **只在用户勾了「退出时停止服务」时才启用**（`stop_commands_on_quit = true`）。
/// 默认是 false，那种配置下「退出后服务继续跑」是明确要的行为，靠 runtimes.json
/// 认领回来；这时挂 Job Object 会让关闭面板顺手杀掉所有服务，属于把功能改坏。
#[cfg(windows)]
pub struct JobGuard {
    handle: isize,
}

#[cfg(windows)]
impl JobGuard {
    /// 建一个 kill-on-close 的 Job。建不出来就返回 None（降级成原来的行为，不影响启动）。
    pub fn new() -> Option<Self> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                let _ = windows_sys::Win32::Foundation::CloseHandle(handle);
                return None;
            }
            Some(Self { handle: handle as isize })
        }
    }

    /// 把已经 spawn 出来的进程挂进 Job。挂失败不算致命——最坏也就是回到旧行为。
    pub fn adopt(&self, pid: u32) -> bool {
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };
        unsafe {
            let proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if proc.is_null() {
                return false;
            }
            let ok = AssignProcessToJobObject(self.handle as *mut core::ffi::c_void, proc);
            let _ = windows_sys::Win32::Foundation::CloseHandle(proc);
            ok != 0
        }
    }

    /// 撤销「关句柄就杀」的语义，把已经挂进来的进程放生。
    ///
    /// 用户把「退出时停止服务」从开改成关时用得上：这时进程已经在 Job 里了，
    /// 直接 drop 会当场把它们杀掉——正好和用户刚选的意图相反。
    /// 先把 LimitFlags 清零（内核支持撤销 kill-on-close），再让 Drop 关句柄，
    /// 句柄关掉后进程就回到普通状态继续跑。
    pub fn release(&self) {
        use windows_sys::Win32::System::JobObjects::{
            JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        };
        unsafe {
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = 0;
            let _ = SetInformationJobObject(
                self.handle as *mut core::ffi::c_void,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
        }
    }
}

#[cfg(windows)]
impl Drop for JobGuard {
    fn drop(&mut self) {
        // 关闭句柄 = 整组进程收到终止。这是 kill-on-close 的全部意义。
        unsafe {
            let _ = windows_sys::Win32::Foundation::CloseHandle(self.handle as *mut core::ffi::c_void);
        }
    }
}

fn push_pid(pids: &mut Vec<u32>, pid: u32) {
    if pid > 0 && !pids.contains(&pid) {
        pids.push(pid);
    }
}

/// 解析 netstat 输出里「本地端口 = port 且 LISTENING」的行，取 pid。
/// IPv4 与 IPv6 行都要认（`[::1]:5181`）；ESTABLISHED 之类的客户端连接不算占用者。
pub fn parse_netstat_listen_pids(text: &str, port: u16) -> Vec<u32> {
    let want = port.to_string();
    let mut pids: Vec<u32> = Vec::new();
    for line in text.lines() {
        if !line.contains("LISTENING") {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        if cols[1].rsplit(':').next().unwrap_or("") != want {
            continue;
        }
        if let Ok(pid) = cols[4].parse::<u32>() {
            push_pid(&mut pids, pid);
        }
    }
    pids
}

/// PowerShell 逐行输出的 pid 列表（可能有空行/表头噪声）。
pub fn parse_pid_lines(text: &str) -> Vec<u32> {
    let mut pids: Vec<u32> = Vec::new();
    for line in text.lines() {
        if let Ok(pid) = line.trim().parse::<u32>() {
            push_pid(&mut pids, pid);
        }
    }
    pids
}

/// 兜底：部分机器（装了安全软件 / 沙箱 / netstat 输出被裁剪——本机就是只吐 8-14 条 LISTENING 行，
/// 新起的开发服务完全不在里面）上 netstat 不可信。
///
/// 这里用 `GetExtendedTcpTable` 而不是 `Get-NetTCPConnection`：后者每次要起一个 PowerShell 进程，
/// 实测 **2831ms**，而 `start_command` 里是同步调用，用户点「启动」会卡足近三秒；原生调用是微秒级，
/// 还顺带拿到 IPv6 表（vite 的 `::1:5181` 只在 v6 表里）。
///
/// 判据是「本地端口匹配 + 远端端口为 0」，与旧 PowerShell 兜底的 `RemotePort -eq 0` 保持一致。
/// **不能用 `TCP_TABLE_OWNER_PID_LISTENER` 表**：那张表只收已经被内核提升成监听态的 socket，
/// 刚 bind 完、还没 accept 的监听器会短暂缺席（实测同一端口在 ALL 表里 state=0、LISTEN 表里压根没有），
/// 于是「刚启动的服务」永远查不到占用者，反而退化到 2.8s 的 PowerShell。
#[cfg(windows)]
fn native_owner_pids(port: u16) -> Option<Vec<u32>> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCP6TABLE_OWNER_PID, MIB_TCPROW_OWNER_PID,
        MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
    };
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};

    // 端口在两张表里都是网络字节序，存在低 16 位。
    let want = port.to_be() as u32;

    fn query(af: u32, class: i32) -> Option<Vec<u8>> {
        let mut size: u32 = 0;
        // 第一次调用只为拿所需缓冲区大小，固定返回 ERROR_INSUFFICIENT_BUFFER。
        unsafe {
            GetExtendedTcpTable(std::ptr::null_mut(), &mut size, 0, af, class, 0);
        }
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let ret = unsafe { GetExtendedTcpTable(buf.as_mut_ptr().cast(), &mut size, 0, af, class, 0) };
        if ret != 0 {
            return None;
        }
        Some(buf)
    }

    let mut pids: Vec<u32> = Vec::new();

    if let Some(buf) = query(AF_INET as u32, TCP_TABLE_OWNER_PID_ALL as i32) {
        let head = buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID;
        unsafe {
            let count = (*head).dwNumEntries as usize;
            let rows = std::ptr::addr_of!((*head).table) as *const MIB_TCPROW_OWNER_PID;
            for i in 0..count {
                let row = &*rows.add(i);
                if row.dwLocalPort == want && row.dwRemotePort == 0 {
                    push_pid(&mut pids, row.dwOwningPid);
                }
            }
        }
    }

    if let Some(buf) = query(AF_INET6 as u32, TCP_TABLE_OWNER_PID_ALL as i32) {
        let head = buf.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID;
        unsafe {
            let count = (*head).dwNumEntries as usize;
            let rows = std::ptr::addr_of!((*head).table) as *const MIB_TCP6ROW_OWNER_PID;
            for i in 0..count {
                let row = &*rows.add(i);
                if row.dwLocalPort == want && row.dwRemotePort == 0 {
                    push_pid(&mut pids, row.dwOwningPid);
                }
            }
        }
    }

    Some(pids)
}

#[cfg(not(windows))]
fn native_owner_pids(_port: u16) -> Option<Vec<u32>> {
    None
}

/// 最后一道兜底：极老的机器 / 原生表被安全软件挡住时，仍可以问 PowerShell。
/// 慢（实测 2.8s）且本机对部分端口直接报「CIM 找不到匹配对象」，所以只在原生调用失败时才走。
fn powershell_owner_pids(port: u16) -> Vec<u32> {
    let script = format!(
        "Get-NetTCPConnection -LocalPort {port} -ErrorAction SilentlyContinue | \
         Where-Object {{ $_.RemotePort -eq 0 }} | \
         Select-Object -ExpandProperty OwningProcess -Unique"
    );
    let out = silent(Command::new("powershell"))
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output();
    match out {
        Ok(o) => parse_pid_lines(&String::from_utf8_lossy(&o.stdout)),
        Err(_) => Vec::new(),
    }
}

/// 这个端口上所有正在监听的进程（一个端口可能被多个进程同时占着）。
/// 顺序：netstat（最快，但沙箱/裁剪环境会漏）→ 原生 TCP 表（快且全）→ PowerShell（慢，最后兜底）。
#[cfg(windows)]
pub fn port_owner_pids(port: u16) -> Vec<u32> {
    if let Ok(out) = silent(Command::new("netstat")).args(["-ano"]).output() {
        let pids = parse_netstat_listen_pids(&String::from_utf8_lossy(&out.stdout), port);
        if !pids.is_empty() {
            return pids;
        }
    }
    if let Some(pids) = native_owner_pids(port) {
        if !pids.is_empty() {
            return pids;
        }
    }
    powershell_owner_pids(port)
}

/// macOS 没有 netstat 的 pid 列，lsof 是系统自带里最靠谱的。
/// 只能看到自己有权限看的进程；拿不到就返回空，由上层提示「查不到占用者」。
#[cfg(unix)]
pub fn port_owner_pids(port: u16) -> Vec<u32> {
    let spec = format!("-iTCP:{port}");
    let out = silent(Command::new("lsof"))
        .args(["-nP", "-w", "-t", &spec, "-sTCP:LISTEN"])
        .output();
    match out {
        Ok(o) => parse_pid_lines(&String::from_utf8_lossy(&o.stdout)),
        Err(_) => Vec::new(),
    }
}

pub fn port_owner_pid(port: u16) -> Option<u32> {
    port_owner_pids(port).first().copied()
}

/// 并发场景下临时端口会被复用：所有会 bind 端口的测试共用一把锁，
/// 避免 A 释放的端口被 B 抢到，A 的断言就随机挂了。
/// registry.rs 的端口测试也通过 `proc::PORT_TEST_LOCK` 引用它，所以是 pub(crate)。
#[cfg(test)]
pub(crate) static PORT_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 这个端口是不是落在系统保留区里。Hyper-V / WSL2 / Docker Desktop / 某些 VPN
/// 会把自己的端口段登记进 `netsh int ipv4 show excludedportrange`，落在里面的端口
/// **任何用户进程都 bind 不上**，但也不会有任何进程「占用」它。
/// 这时把「端口被 X 占用」显示给用户是误导：根本没有占用者，是内核不让用。
///
/// 返回命中的保留区间 `(起, 止)`；非 Windows / netsh 不可用时返回 None。
#[cfg(windows)]
pub fn excluded_port_range(port: u16) -> Option<(u16, u16)> {
    let out = silent(Command::new("netsh"))
        .args(["int", "ipv4", "show", "excludedportrange", "protocol=tcp"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    parse_excluded_ranges(&text)
        .into_iter()
        .find(|(lo, hi)| port >= *lo && port <= *hi)
}

#[cfg(not(windows))]
pub fn excluded_port_range(_port: u16) -> Option<(u16, u16)> {
    None
}

/// 解析 `netsh int ipv4 show excludedportrange protocol=tcp` 的输出。形如：
/// ```text
/// 协议 tcp 端口排除范围
///
/// 开始端口    结束端口
/// ----------  --------
///       5357        5357
///       50000       50059     *
/// ```
/// 单独抽出来是为了能喂字符串做单测（不用真跑 netsh）。
pub fn parse_excluded_ranges(text: &str) -> Vec<(u16, u16)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let mut nums = line
            .split_whitespace()
            .filter(|t| t.chars().all(|c| c.is_ascii_digit()) && !t.is_empty())
            .filter_map(|t| t.parse::<u16>().ok());
        // 一行里恰好是「开始 结束」两个数字才算（表头、横线、带 * 的行都靠这个筛掉）
        let (Some(lo), Some(hi)) = (nums.next(), nums.next()) else {
            continue;
        };
        if nums.next().is_some() {
            continue;
        }
        if lo <= hi && lo > 0 {
            out.push((lo, hi));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// 测试里同时 bind 回环端口会偶发 `WSAEADDRINUSE`（并行测试撞临时端口），
    /// 这跟被测逻辑无关，但会让整个套件莫名其妙红一次。重试几轮把它抹平。
    fn bind_loopback() -> TcpListener {
        let mut last = None;
        for _ in 0..20 {
            match TcpListener::bind("127.0.0.1:0") {
                Ok(l) => return l,
                Err(e) => {
                    last = Some(e);
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        }
        panic!("反复 bind 回环端口都失败：{:?}", last);
    }

    #[test]
    fn parse_http_target_splits_host_port_path() {
        assert_eq!(
            parse_http_target("http://127.0.0.1:8767/"),
            Some(("127.0.0.1".into(), 8767, "/".into()))
        );
        assert_eq!(
            parse_http_target("http://localhost:5181/docs/a.md"),
            Some(("localhost".into(), 5181, "/docs/a.md".into()))
        );
        assert_eq!(parse_http_target("http://127.0.0.1"), Some(("127.0.0.1".into(), 80, "/".into())));
        assert_eq!(parse_http_target("https://127.0.0.1:1/"), None);
        assert_eq!(parse_http_target("not a url"), None);
    }

    #[test]
    fn http_ok_is_false_for_dead_port() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(!http_ok(&format!("http://127.0.0.1:{port}/"), 400));
    }

    #[test]
    fn http_ok_is_false_when_port_accepts_but_never_answers() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        // 只 accept 不回应：正是「僵尸进程」的样子
        std::thread::spawn(move || {
            for c in listener.incoming() {
                let _hold = c;
                std::thread::sleep(Duration::from_millis(2000));
            }
        });
        assert!(probe_port(port));
        assert!(!http_ok(&format!("http://127.0.0.1:{port}/"), 600));
    }

    #[test]
    fn http_ok_is_true_when_server_answers() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for c in listener.incoming() {
                if let Ok(mut s) = c {
                    use std::io::{Read, Write};
                    let mut buf = [0u8; 1024];
                    let _ = s.read(&mut buf);
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi");
                }
            }
        });
        assert!(http_ok(&format!("http://127.0.0.1:{port}/"), 1500));
    }

    #[test]
    fn probe_port_detects_listener() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        assert!(probe_port(port));
        drop(listener);
    }

    #[test]
    fn probe_port_false_for_closed_port() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        // 释放后有极短窗口仍可连，重试几次再断言
        for _ in 0..5 {
            if !probe_port(port) {
                return;
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        assert!(!probe_port(port));
    }

    #[test]
    fn probe_port_detects_ipv6_only_listener() {
        let _guard = PORT_TEST_LOCK.lock().unwrap();
        // vite / npm 在 Windows 上把 localhost 解析成 ::1，只绑 IPv6 回环是常态。
        // 绑不了 IPv6 的机器直接跳过这条。
        let Ok(listener) = TcpListener::bind("[::1]:0") else { return };
        let port = listener.local_addr().unwrap().port();
        assert!(probe_host("::1", port), "::1 上自己的监听都探不到");
        assert!(probe_port(port), "只绑 ::1 的监听也必须算「在跑」");
    }

    #[test]
    fn parse_netstat_listen_pids_reads_ipv4_and_ipv6() {
        let text = concat!(
            "  TCP    127.0.0.1:3340         0.0.0.0:0              LISTENING       9884\n",
            "  TCP    [::1]:5181             [::]:0                 LISTENING       15468\n",
        );
        assert_eq!(parse_netstat_listen_pids(text, 3340), vec![9884]);
        assert_eq!(parse_netstat_listen_pids(text, 5181), vec![15468], "IPv6 监听行要能解析出 pid");
    }

    #[test]
    fn parse_netstat_listen_pids_ignores_clients() {
        let text = "  TCP    127.0.0.1:5181         127.0.0.1:58118        ESTABLISHED     4242\n";
        assert!(parse_netstat_listen_pids(text, 5181).is_empty(), "客户端的连接不是占用者");
    }

    #[test]
    fn parse_pid_lines_skips_noise() {
        assert_eq!(parse_pid_lines("15468\n\n  \n15468\n0\nabc\n"), vec![15468]);
        assert!(parse_pid_lines("").is_empty());
    }

    #[test]
    fn port_owner_pids_finds_own_listener() {
        let _guard = PORT_TEST_LOCK.lock().unwrap();
        // 这台机器上 netstat 看不到沙箱内进程的 LISTENING 行，必须靠兜底找到占用者
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        let pids = port_owner_pids(port);
        assert!(pids.contains(&std::process::id()), "应能认出占端口的自己，实际 {pids:?}");
    }

    #[test]
    fn pid_alive_knows_itself() {
        assert!(pid_alive(std::process::id()));
        assert!(!pid_alive(0));
    }

    #[test]
    #[cfg(windows)]
    fn tasklist_row_matches_pid_exactly_not_substring() {
        // 查 1234 时 12345 / 11234 都不能算命中——旧实现用 contains 就是这么误判的。
        let text = "\"node.exe\",\"12345\",\"Console\",\"1\",\"100 K\"\n";
        assert_eq!(tasklist_row(text, 1234), None);
        assert_eq!(tasklist_row(text, 12345), Some("node.exe".into()));

        let other = "\"vite.exe\",\"11234\",\"Console\",\"1\",\"100 K\"\n";
        assert_eq!(tasklist_row(other, 1234), None);

        // 正常命中的两列都在
        assert_eq!(tasklist_row("\"node.exe\",\"1234\",\"Console\",\"1\",\"1 K\"\n", 1234), Some("node.exe".into()));
        assert_eq!(tasklist_row("INFO: No tasks are running which match the specified criteria.\n", 1234), None);
    }

    #[test]
    fn resolve_targets_resolves_localhost_and_pads_loopback() {
        // localhost 必须能解析出地址（旧实现 host.parse::<IpAddr>() 直接失败）
        let got = resolve_targets("localhost", 5181);
        assert!(!got.is_empty(), "localhost 必须解析出至少一个地址");
        assert!(got.iter().any(|a| a.ip().is_loopback()));

        // 写死 127.0.0.1 时也要补上 ::1，否则只绑 v6 的 vite 会被误判
        let v4 = resolve_targets("127.0.0.1", 5181);
        assert_eq!(v4.first().map(|a| a.ip().to_string()), Some("127.0.0.1".into()), "用户写的地址要排第一");
        assert!(v4.iter().any(|a| a.ip().to_string() == "::1"), "回环要补齐另一个协议族");

        // 非回环主机名不该乱补 ::1
        let v6 = resolve_targets("::1", 5181);
        assert_eq!(v6.first().map(|a| a.ip().to_string()), Some("::1".into()));
        assert!(v6.iter().any(|a| a.ip().to_string() == "127.0.0.1"));
    }

    #[test]
    fn http_ok_resolves_localhost() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for c in listener.incoming() {
                if let Ok(mut s) = c {
                    use std::io::{Read, Write};
                    let mut buf = [0u8; 1024];
                    let _ = s.read(&mut buf);
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi");
                }
            }
        });
        // 这正是 README 里推荐的写法，以前它永远探不通
        assert!(http_ok(&format!("http://localhost:{port}/"), 1500), "http://localhost 必须能探通");
    }

    #[test]
    fn http_ok_falls_back_to_ipv6_when_url_says_ipv4() {
        // 声明写 127.0.0.1、服务只绑 ::1：vite 在 Windows 上的常态
        let Ok(listener) = TcpListener::bind("[::1]:0") else { return };
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for c in listener.incoming() {
                if let Ok(mut s) = c {
                    use std::io::{Read, Write};
                    let mut buf = [0u8; 1024];
                    let _ = s.read(&mut buf);
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi");
                }
            }
        });
        assert!(probe_host("::1", port));
        assert!(
            http_ok(&format!("http://127.0.0.1:{port}/"), 1500),
            "url 写 127.0.0.1 但服务只绑 ::1 时，必须回落到 ::1 才算探通"
        );
    }

    #[test]
    fn native_owner_pids_finds_own_listener() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        let Some(first) = native_owner_pids(port) else {
            return; // 非 Windows / 原生表不可用
        };
        // 刚绑定的 socket 进内核表有极短延迟（偶发一次读不到），有界重试而不是直接断言。
        let mut pids = first;
        for _ in 0..10 {
            if pids.contains(&std::process::id()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
            pids = native_owner_pids(port).unwrap_or_default();
        }
        assert!(pids.contains(&std::process::id()), "原生 TCP 表应能认出占端口的自己，实际 {pids:?}");
    }

    #[test]
    fn port_owner_pids_takes_native_fast_path() {
        // 原生表可用时不该再走 2.8s 的 powershell：这里用耗时做粗断言。
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        // 先等内核表登记这个 socket，避免把「登记延迟」算成 powershell 的慢。
        for _ in 0..10 {
            if native_owner_pids(port).is_some_and(|p| !p.is_empty()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let start = Instant::now();
        let pids = port_owner_pids(port);
        let cost = start.elapsed();
        assert!(pids.contains(&std::process::id()), "应能找到占用者，实际 {pids:?}");
        assert!(cost < Duration::from_millis(1500), "找端口占用者花了 {cost:?}，说明退化到了 powershell 兜底");
    }

    #[test]
    fn wait_for_port_times_out() {
        let listener = bind_loopback();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(!wait_for_port(port, 300, 50));
    }

    #[test]
    fn parse_excluded_ranges_reads_real_netsh_output() {
        // 这是本机 `netsh int ipv4 show excludedportrange protocol=tcp` 的真实输出形状
        // （50000-50059 是 Hyper-V/WSL 常见的那一段）。
        let text = "协议 tcp 端口排除范围\n\n开始端口    结束端口\n----------  --------\n      5357        5357\n     13508       13508\n     50000       50059     *\n\n* - 管理的端口排除。\n";
        let ranges = parse_excluded_ranges(text);
        assert_eq!(ranges, vec![(5357, 5357), (13508, 13508), (50000, 50059)]);
    }

    #[test]
    fn parse_excluded_ranges_ignores_noise_and_single_numbers() {
        // 表头的「端口」二字、横线行、只有单个数字的行都不能被当成区间
        let text = "开始端口 结束端口\n---------- --------\n1234\n\n端口 5357\n5555 5556\n";
        let ranges = parse_excluded_ranges(text);
        assert_eq!(ranges, vec![(5555, 5556)], "只有「开始 结束」两个数字成对的行才算区间");
    }

    #[test]
    fn parse_excluded_ranges_handles_empty_and_garbage() {
        assert!(parse_excluded_ranges("").is_empty());
        assert!(parse_excluded_ranges("netsh: 命令失败").is_empty());
        // 反向区间（开始 > 结束）当噪声丢掉，别让 find 命中一个不可能的段
        assert!(parse_excluded_ranges("9000 8000").is_empty());
    }

    #[test]
    fn excluded_port_range_flags_reserved_port() {
        // 真实调用一次 netsh。拿到的区间里挑一个端口验证命中，区间外验证不命中。
        // 机器上可能没有保留区（全新 Windows 常见），那就跳过断言而不是假装失败。
        let ranges = {
            let out = Command::new("netsh")
                .args(["int", "ipv4", "show", "excludedportrange", "protocol=tcp"])
                .output();
            match out {
                Ok(o) if o.status.success() => {
                    parse_excluded_ranges(&String::from_utf8_lossy(&o.stdout).to_string())
                }
                _ => Vec::new(),
            }
        };
        if let Some((lo, hi)) = ranges.first().copied() {
            assert_eq!(excluded_port_range(lo), Some((lo, hi)));
            assert_eq!(excluded_port_range(hi), Some((lo, hi)));
        }
        // 一个绝对不在任何保留区里的端口：本进程自己绑一个再问
        let listener = bind_loopback();
        let free = listener.local_addr().unwrap().port();
        assert_eq!(excluded_port_range(free), None, "自己刚绑上的端口不该被判成保留区");
    }

    #[cfg(windows)]
    #[test]
    fn job_guard_adopts_and_release_lets_process_live() {
        // 起一个活 30 秒的孤儿进程，把它挂进 Job，再 release 后 drop。
        // release 撤销了 kill-on-close，所以 drop 之后它应该还活着——这正是
        // 「用户把退出停止服务关掉后，已跑的服务不能被杀」的语义。
        let mut child = Command::new("cmd")
            .args(["/c", "ping -n 31 127.0.0.1 > nul"])
            .spawn()
            .expect("起测试进程失败");
        let pid = child.id();
        {
            let job = JobGuard::new().expect("建 Job 失败");
            assert!(job.adopt(pid), "把进程挂进 Job 失败（权限不足？）");
            job.release();
        }
        // Job 已 drop，但 kill-on-close 被撤销了：进程必须还在
        std::thread::sleep(Duration::from_millis(300));
        assert!(pid_alive(pid), "release 之后进程不该被杀掉");
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn job_guard_kills_adopted_process_when_dropped_without_release() {
        // 不 release 直接 drop：kill-on-close 生效，进程必须死。
        // 这是「退出时停止服务」在崩溃路径下的兜底。
        let mut child = Command::new("cmd")
            .args(["/c", "ping -n 31 127.0.0.1 > nul"])
            .spawn()
            .expect("起测试进程失败");
        let pid = child.id();
        {
            let job = JobGuard::new().expect("建 Job 失败");
            assert!(job.adopt(pid), "把进程挂进 Job 失败（权限不足？）");
        }
        // 等内核收尾，最多 3 秒
        let mut dead = false;
        for _ in 0..30 {
            if !pid_alive(pid) {
                dead = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.wait();
        assert!(dead, "Job 被 drop 后，挂进去的进程应该被杀掉");
    }
}

/// 一个服务占用的资源快照（整棵进程树累加）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Usage {
    /// 累计 CPU 时间（user + kernel），毫秒
    pub cpu_ms: u64,
    /// 工作集合计（字节）
    pub mem_bytes: u64,
}

#[cfg(windows)]
/// 一次性把全系统的 pid 抓出来（Toolhelp 快照，约 5ms）。
/// tick 里存一份，代替每个服务都去 spawn 一次 tasklist。
pub fn pid_set() -> std::collections::HashSet<u32> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };

    let mut out = std::collections::HashSet::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                out.insert(entry.th32ProcessID);
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    out
}

#[cfg(windows)]
pub fn descendants(root: u32) -> Vec<u32> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };

    let mut pairs: Vec<(u32, u32)> = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap.is_null() || snap == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            return vec![root];
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut entry);
        while ok != 0 {
            pairs.push((entry.th32ProcessID, entry.th32ParentProcessID));
            ok = Process32NextW(snap, &mut entry);
        }
        CloseHandle(snap);
    }

    let mut out = vec![root];
    let mut i = 0;
    while i < out.len() {
        let parent = out[i];
        for (pid, ppid) in &pairs {
            if *ppid == parent && !out.contains(pid) {
                out.push(*pid);
            }
        }
        i += 1;
    }
    out
}

#[cfg(windows)]
fn usage_of(pid: u32) -> (u64, u64) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
    };

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
        if handle.is_null() {
            return (0, 0);
        }
        let mut created = std::mem::zeroed();
        let mut exited = std::mem::zeroed();
        let mut kernel = std::mem::zeroed();
        let mut user = std::mem::zeroed();
        let mut cpu_ms = 0;
        if GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) != 0 {
            let k = ((kernel.dwHighDateTime as u64) << 32) | kernel.dwLowDateTime as u64;
            let u = ((user.dwHighDateTime as u64) << 32) | user.dwLowDateTime as u64;
            cpu_ms = (k + u) / 10_000; // 100ns → ms
        }
        let mut counters: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let mut mem = 0;
        if K32GetProcessMemoryInfo(handle, &mut counters, counters.cb) != 0 {
            mem = counters.WorkingSetSize as u64;
        }
        CloseHandle(handle);
        (cpu_ms, mem)
    }
}

/// 累加 pid 及其所有子进程的 CPU 时间与内存。
#[cfg(windows)]
pub fn usage(pid: u32) -> Option<Usage> {
    if pid == 0 {
        return None;
    }
    let mut acc = Usage::default();
    let mut any = false;
    for p in descendants(pid) {
        let (cpu, mem) = usage_of(p);
        if cpu == 0 && mem == 0 {
            continue;
        }
        any = true;
        acc.cpu_ms += cpu;
        acc.mem_bytes += mem;
    }
    if any {
        Some(acc)
    } else {
        None
    }
}

#[cfg(unix)]
#[derive(Clone, Copy)]
struct PsRow {
    pid: u32,
    ppid: u32,
    cpu_ms: u64,
    rss_kb: u64,
}

/// 一次 `ps` 抓全系统进程，500ms 内复用：tick 里的 pid_set、用量采样、
/// 进程树都共用这一份，不用为每个服务各 spawn 一次。
#[cfg(unix)]
fn ps_snapshot() -> std::sync::Arc<Vec<PsRow>> {
    use std::sync::{Arc, Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<Option<(Instant, Arc<Vec<PsRow>>)>>> = OnceLock::new();
    let cell = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cell.lock() {
        if let Some((at, rows)) = guard.as_ref() {
            if at.elapsed() < Duration::from_millis(500) {
                return rows.clone();
            }
        }
    }
    let rows = std::sync::Arc::new(read_ps_table());
    if let Ok(mut guard) = cell.lock() {
        *guard = Some((Instant::now(), rows.clone()));
    }
    rows
}

#[cfg(unix)]
fn read_ps_table() -> Vec<PsRow> {
    // `-A` 全系统，`=` 去掉表头；time 是累计 CPU 时间，rss 是常驻内存（KB）。
    let out = silent(Command::new("ps")).args(["-Ao", "pid=,ppid=,time=,rss="]).output();
    let Ok(out) = out else { return Vec::new() };
    parse_ps_table(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(unix)]
fn parse_ps_table(text: &str) -> Vec<PsRow> {
    let mut rows = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let (Ok(pid), Ok(ppid)) = (cols[0].parse::<u32>(), cols[1].parse::<u32>()) else {
            continue;
        };
        rows.push(PsRow {
            pid,
            ppid,
            cpu_ms: parse_ps_time(cols[2]),
            rss_kb: cols[3].parse::<u64>().unwrap_or(0),
        });
    }
    rows
}

/// `MM:SS.ss` / `HH:MM:SS` / `D-HH:MM:SS` → 毫秒。
#[cfg(unix)]
fn parse_ps_time(text: &str) -> u64 {
    let (days, rest) = match text.split_once('-') {
        Some((d, rest)) => (d.parse::<u64>().unwrap_or(0), rest),
        None => (0, text),
    };
    let parts: Vec<&str> = rest.split(':').collect();
    let secs = match parts.as_slice() {
        [h, m, s] => {
            h.parse::<f64>().unwrap_or(0.0) * 3600.0
                + m.parse::<f64>().unwrap_or(0.0) * 60.0
                + s.parse::<f64>().unwrap_or(0.0)
        }
        [m, s] => m.parse::<f64>().unwrap_or(0.0) * 60.0 + s.parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    };
    ((days * 86_400) as f64 * 1000.0 + secs * 1000.0).round() as u64
}

#[cfg(unix)]
pub fn pid_set() -> std::collections::HashSet<u32> {
    ps_snapshot().iter().map(|r| r.pid).collect()
}

#[cfg(unix)]
pub fn descendants(root: u32) -> Vec<u32> {
    let rows = ps_snapshot();
    descendants_in(&rows, root)
}

#[cfg(unix)]
fn descendants_in(rows: &[PsRow], root: u32) -> Vec<u32> {
    let mut out = vec![root];
    let mut i = 0;
    while i < out.len() {
        let parent = out[i];
        for row in rows {
            if row.ppid == parent && !out.contains(&row.pid) {
                out.push(row.pid);
            }
        }
        i += 1;
    }
    out
}

/// 累加 pid 及其所有子进程的 CPU 时间与内存（macOS / Linux：解析 ps）。
#[cfg(unix)]
pub fn usage(pid: u32) -> Option<Usage> {
    if pid == 0 {
        return None;
    }
    let rows = ps_snapshot();
    let mut acc = Usage::default();
    let mut any = false;
    for p in descendants_in(&rows, pid) {
        let Some(row) = rows.iter().find(|r| r.pid == p) else { continue };
        if row.cpu_ms == 0 && row.rss_kb == 0 {
            continue;
        }
        any = true;
        acc.cpu_ms += row.cpu_ms;
        acc.mem_bytes += row.rss_kb * 1024;
    }
    if any {
        Some(acc)
    } else {
        None
    }
}

#[cfg(not(any(windows, unix)))]
pub fn usage(_pid: u32) -> Option<Usage> {
    None
}

/// CPU 使用率百分数：两次采样之间的 CPU 时间增量 / 墙钟增量 / 核数。
pub fn cpu_percent(prev: Option<(u64, u64)>, cur: (u64, u64), cores: f32) -> f32 {
    let Some((pc, pt)) = prev else {
        return 0.0;
    };
    let (cc, ct) = cur;
    if ct <= pt || cores <= 0.0 {
        return 0.0;
    }
    let dcpu = cc.saturating_sub(pc) as f64;
    let dwall = (ct - pt) as f64;
    ((dcpu / dwall) * 100.0 / cores as f64) as f32
}

#[cfg(test)]
mod usage_tests {
    use super::*;

    #[test]
    fn cpu_percent_needs_two_samples() {
        assert_eq!(cpu_percent(None, (100, 1000), 8.0), 0.0);
        assert_eq!(cpu_percent(Some((100, 1000)), (100, 1000), 8.0), 0.0);
    }

    #[test]
    fn cpu_percent_is_share_of_one_core() {
        // 1000ms 墙钟里烧了 1000ms CPU，8 核机器上相当于 12.5%
        let pct = cpu_percent(Some((0, 0)), (1000, 1000), 8.0);
        assert!((pct - 12.5).abs() < 0.01, "{pct}");
    }

    #[test]
    fn usage_reports_own_process() {
        let me = std::process::id();
        // 沙箱里可能禁止执行 ps（此时拿不到进程表，界面只是不显示用量），
        // 正常桌面环境下必须能读到自己进程的内存。
        let Some(u) = usage(me) else {
            eprintln!("ps 不可用（沙箱环境），跳过内存断言");
            return;
        };
        assert!(u.mem_bytes > 0);
    }
}

/// 系统默认 shell：Windows 是 cmd.exe；macOS / Linux 用 `$SHELL`（Finder 启动的
/// 应用也能拿到用户登录 shell），拿不到就退回 zsh。
#[cfg(windows)]
pub fn login_shell() -> String {
    "cmd.exe".into()
}

#[cfg(unix)]
pub fn login_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/zsh".into())
}

/// 交互式登录 shell 的 PATH。GUI 应用从 launchd 拿到的 PATH 只有
/// `/usr/bin:/bin:/usr/sbin:/sbin`，而 node / pnpm / nvm 往往写在 `.zshrc` / `.zprofile` 里，
/// 不补这一下，面板里点启动就是 `npm: command not found`。
#[cfg(unix)]
fn login_path() -> Option<String> {
    let shell = login_shell();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let out = Command::new(&shell)
            .args(["-ilc", "env"])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output();
        let path = out.ok().and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter_map(|l| l.strip_prefix("PATH="))
                .last()
                .map(|s| s.trim().to_string())
        });
        let _ = tx.send(path);
    });
    // 有些人的 rc 会做很重的事（conda init、版本管理器自动切换），别让它拖死启动。
    rx.recv_timeout(Duration::from_millis(2500)).ok().flatten()
}

#[cfg(unix)]
fn common_bin_dirs() -> Vec<String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut dirs: Vec<String> = vec![
        "/opt/homebrew/bin".into(),
        "/opt/homebrew/sbin".into(),
        "/usr/local/bin".into(),
        "/usr/local/sbin".into(),
    ];
    if !home.is_empty() {
        for rel in [
            ".local/bin",
            "bin",
            ".bun/bin",
            "Library/pnpm",
            ".volta/bin",
            ".asdf/shims",
            ".cargo/bin",
        ] {
            dirs.push(format!("{home}/{rel}"));
        }
        // nvm 的 node 不在 PATH 里时，挑版本号最大的那个
        if let Some(bin) = latest_nvm_bin(&home) {
            dirs.push(bin);
        }
    }
    dirs.into_iter().filter(|d| std::path::Path::new(d).is_dir()).collect()
}

#[cfg(unix)]
fn latest_nvm_bin(home: &str) -> Option<String> {
    let root = std::path::Path::new(home).join(".nvm/versions/node");
    let mut best: Option<(Vec<u64>, String)> = None;
    for entry in std::fs::read_dir(root).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let version: Vec<u64> = name
            .trim_start_matches('v')
            .split('.')
            .map(|p| p.parse::<u64>().unwrap_or(0))
            .collect();
        let bin = entry.path().join("bin");
        if bin.is_dir() && best.as_ref().map(|(v, _)| version > *v).unwrap_or(true) {
            best = Some((version, bin.to_string_lossy().to_string()));
        }
    }
    best.map(|(_, bin)| bin)
}

#[cfg(unix)]
fn push_unique(parts: &mut Vec<String>, value: &str) {
    for piece in value.split(':') {
        let piece = piece.trim();
        if piece.is_empty() || parts.iter().any(|p| p == piece) {
            continue;
        }
        parts.push(piece.to_string());
    }
}

/// 子进程用的 PATH：登录 shell 的 PATH + 常见包管理器目录 + 当前进程继承的 PATH。
#[cfg(unix)]
pub fn shell_path() -> String {
    use std::sync::OnceLock;
    static CACHE: OnceLock<String> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let mut parts: Vec<String> = Vec::new();
            if let Some(login) = login_path() {
                push_unique(&mut parts, &login);
            }
            for dir in common_bin_dirs() {
                push_unique(&mut parts, &dir);
            }
            if let Ok(inherited) = std::env::var("PATH") {
                push_unique(&mut parts, &inherited);
            }
            if parts.is_empty() {
                "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin".to_string()
            } else {
                parts.join(":")
            }
        })
        .clone()
}

#[cfg(windows)]
pub fn shell_path() -> String {
    std::env::var("PATH").unwrap_or_default()
}

/// 拼一条「让 shell 跑这条命令」的 Command，平台差异都收在这里。
/// - Windows：`shell=bash` 走 Git Bash，其余一律 `cmd.exe /d /s /c`；
/// - macOS / Linux：`bash` / `zsh` / `sh` / `fish` 按名字找，其余走用户登录 shell。
#[cfg(windows)]
pub fn build_shell_command(shell: &str, cmd: &str) -> Command {
    if shell.eq_ignore_ascii_case("bash") {
        let mut c = Command::new(crate::registry::bash_path());
        c.args(["-c", cmd]);
        c
    } else {
        let mut c = Command::new("cmd.exe");
        c.args(["/d", "/s", "/c", cmd]);
        c
    }
}

#[cfg(unix)]
pub fn build_shell_command(shell: &str, cmd: &str) -> Command {
    let key = shell.trim().to_ascii_lowercase();
    let (program, flags): (String, &[&str]) = match key.as_str() {
        "bash" => (crate::registry::bash_path(), &["-lc"]),
        "zsh" => ("/bin/zsh".to_string(), &["-lc"]),
        "sh" => ("/bin/sh".to_string(), &["-c"]),
        "fish" => ("fish".to_string(), &["-c"]),
        // 老配置里写的 "cmd" 在 macOS 上就是「系统默认 shell」
        _ => (login_shell(), &["-lc"]),
    };
    let mut c = Command::new(program);
    c.args(flags).arg(cmd);
    c.env("PATH", shell_path());
    c
}

/// 用系统文件管理器打开路径（macOS：Finder；Windows：资源管理器；Linux：xdg-open）。
///
/// 不走 tauri-plugin-opener：它在 `with=None` 时先 `metadata()`，路径不存在就直接失败，
/// 而调用方过去用 `let _ =` 吞掉错误 —— 用户看到的就是「点了没反应」。
pub fn open_path(path: &std::path::Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("路径不存在：{}", path.display()));
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg("--");
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("explorer");
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c
    };
    cmd.arg(path);
    match cmd.status() {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("系统打开命令失败（退出码 {:?}）", status.code())),
        Err(e) => Err(format!("系统打开命令失败：{e}")),
    }
}

#[cfg(test)]
mod shell_tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn parses_ps_time_columns() {
        assert_eq!(parse_ps_time("00:00"), 0);
        assert_eq!(parse_ps_time("00:01.50"), 1500);
        assert_eq!(parse_ps_time("01:02:03"), 3_723_000);
        assert_eq!(parse_ps_time("2-01:00:00"), 176_400_000);
    }

    #[cfg(unix)]
    #[test]
    fn parses_ps_table_and_finds_descendants() {
        let text = "    1     0 00:00.10   900\n  100     1 00:01.00  2048\n  101   100 00:02.00  1024\n";
        let rows = parse_ps_table(text);
        assert_eq!(rows.len(), 3);
        let tree = descendants_in(&rows, 1);
        assert_eq!(tree, vec![1, 100, 101], "子进程要按层展开");
    }

    #[test]
    fn shell_path_is_not_empty() {
        let path = shell_path();
        assert!(!path.is_empty());
        #[cfg(unix)]
        assert!(path.split(':').any(|p| p == "/usr/bin"), "PATH 里至少要能找到系统命令：{path}");
    }
}
