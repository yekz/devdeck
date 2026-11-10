//! 进程与端口：探测、存活、杀进程树。全部走 Windows 自带命令，不引第三方库。
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::process::Command;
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

fn http_request(host: &str, port: u16, path: &str, timeout_ms: u64) -> Option<String> {
    let ip: IpAddr = host.parse().ok()?;
    let addr = SocketAddr::new(ip, port);
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(timeout_ms)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(timeout_ms)));
    use std::io::{Read, Write};
    let req = format!("GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = [0u8; 64];
    let n = stream.read(&mut buf).ok()?;
    if n == 0 {
        // 端口在听但一个字节都不回：多半是已经坏掉、只剩 socket 的僵尸进程
        return None;
    }
    Some(String::from_utf8_lossy(&buf[..n]).to_string())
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

pub fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let out = silent(Command::new("tasklist")).args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]).output();
    match out {
        Ok(o) => {
            let text = String::from_utf8_lossy(&o.stdout);
            text.contains(&pid.to_string())
        }
        Err(_) => false,
    }
}

/// 取进程名（不含 `.exe`），用于「强启要杀谁」的展示与系统进程拦截。
pub fn pid_name(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let out = silent(Command::new("tasklist"))
        .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text.lines().next()?.trim();
    let name = first.split(',').next()?.trim().trim_matches('"');
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

pub fn kill_tree(pid: u32) {
    let _ = silent(Command::new("taskkill")).args(["/PID", &pid.to_string(), "/T", "/F"]).output();
    // taskkill 有时对已经退出的 pid 报错，这里忽略结果。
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

/// 兜底：部分机器（装了安全软件 / 沙箱 / netstat 输出被裁剪——本机就是只吐 14 条 LISTENING 行，
/// vite 的 `::1:5181` 完全不在里面）上 netstat 不可信，但 `Get-NetTCPConnection` 仍能拿到 OwningProcess。
/// 按「本地端口匹配 + 远端端口 0」筛出监听方。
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
/// 先走 netstat（零额外开销），拿不到再走 PowerShell 兜底。
pub fn port_owner_pids(port: u16) -> Vec<u32> {
    if let Ok(out) = silent(Command::new("netstat")).args(["-ano"]).output() {
        let pids = parse_netstat_listen_pids(&String::from_utf8_lossy(&out.stdout), port);
        if !pids.is_empty() {
            return pids;
        }
    }
    powershell_owner_pids(port)
}

pub fn port_owner_pid(port: u16) -> Option<u32> {
    port_owner_pids(port).first().copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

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
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(!http_ok(&format!("http://127.0.0.1:{port}/"), 400));
    }

    #[test]
    fn http_ok_is_false_when_port_accepts_but_never_answers() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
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
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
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
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(probe_port(port));
        drop(listener);
    }

    #[test]
    fn probe_port_false_for_closed_port() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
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
        // 这台机器上 netstat 看不到沙箱内进程的 LISTENING 行，必须靠兜底找到占用者
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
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
    fn wait_for_port_times_out() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(!wait_for_port(port, 300, 50));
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

#[cfg(not(windows))]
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
        let u = usage(me).expect("自己的进程至少有内存");
        assert!(u.mem_bytes > 0);
    }
}
