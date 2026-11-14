//! Podman：列表 / 启停 / 日志。
//! - Windows：容器在 WSL 的 rootful 域里，走 `wsl.exe -d <发行版> -u root -e podman ...`；
//! - macOS：走 podman machine，直接调 `podman` CLI（PATH 补上 Homebrew）。
//! 只解析 stdout：wsl.exe 会往 stderr 写噪音，混进来会污染 JSON。
use crate::model::PodmanSettings;
#[cfg(windows)]
use crate::proc::silent;
use serde::Deserialize;
use std::process::Command;
use std::sync::mpsc;
use std::time::Duration;

#[derive(Debug, Clone, Default)]
pub struct Container {
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
}

#[derive(Debug, Clone, Default)]
pub struct ExecOutcome {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

fn decode(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] == 0xfe {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).trim_start_matches('\u{feff}').to_string()
}

pub fn filter_stderr(stderr: &str) -> String {
    stderr
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.to_lowercase().starts_with("wsl:") && !l.starts_with("<3>WSL"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(windows)]
pub fn wsl_args(cfg: &PodmanSettings, podman_args: &[&str]) -> Vec<String> {
    let mut args = vec!["-d".to_string(), cfg.distro.clone()];
    if cfg.rootful {
        args.push("-u".into());
        args.push("root".into());
    }
    args.push("-e".into());
    args.push("podman".into());
    args.extend(podman_args.iter().map(|s| s.to_string()));
    args
}

/// 跑一条 podman 子命令（带超时）。Windows 走 wsl.exe。
#[cfg(windows)]
pub fn run_podman(cfg: &PodmanSettings, podman_args: &[&str], timeout_ms: u64) -> ExecOutcome {
    let args = wsl_args(cfg, podman_args);
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let out = silent(Command::new("wsl.exe")).args(&args).output();
        let _ = tx.send(out);
    });
    match rx.recv_timeout(Duration::from_millis(timeout_ms)) {
        Ok(Ok(out)) => ExecOutcome {
            code: out.status.code().unwrap_or(-1),
            stdout: decode(&out.stdout),
            stderr: filter_stderr(&decode(&out.stderr)),
        },
        Ok(Err(e)) => ExecOutcome { code: -1, stdout: String::new(), stderr: e.to_string() },
        Err(_) => ExecOutcome {
            code: -1,
            stdout: String::new(),
            stderr: format!("wsl 超时（{}ms）", timeout_ms),
        },
    }
}

/// macOS 上 podman machine 没起来时会很快报错，上层按「podman 不可用」显示，
/// 不会卡住界面。
#[cfg(unix)]
pub fn run_podman(_cfg: &PodmanSettings, podman_args: &[&str], timeout_ms: u64) -> ExecOutcome {
    let args: Vec<String> = podman_args.iter().map(|s| s.to_string()).collect();
    let path = crate::proc::shell_path();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut cmd = Command::new("podman");
        cmd.args(&args).env("PATH", path);
        let out = cmd.output();
        let _ = tx.send(out);
    });
    match rx.recv_timeout(Duration::from_millis(timeout_ms)) {
        Ok(Ok(out)) => ExecOutcome {
            code: out.status.code().unwrap_or(-1),
            stdout: decode(&out.stdout),
            stderr: filter_stderr(&decode(&out.stderr)),
        },
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => ExecOutcome {
            code: -1,
            stdout: String::new(),
            stderr: "找不到 podman（macOS 可 brew install podman，再 podman machine start）".into(),
        },
        Ok(Err(e)) => ExecOutcome { code: -1, stdout: String::new(), stderr: e.to_string() },
        Err(_) => ExecOutcome {
            code: -1,
            stdout: String::new(),
            stderr: format!("podman 超时（{}ms）", timeout_ms),
        },
    }
}

#[derive(Deserialize)]
struct RawContainer {
    #[serde(default, alias = "Names", alias = "names", alias = "Name", alias = "name")]
    _names_alias: Option<serde_json::Value>,
}

/// podman 的 JSON 输出字段大小写不稳定，手动按对象取。
pub fn parse_containers(raw: &str) -> Vec<Container> {
    let text = raw.trim();
    if text.is_empty() {
        return Vec::new();
    }
    let start = match (text.find('['), text.find('{')) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => return Vec::new(),
    };
    let end = text.rfind(']').unwrap_or(text.len().saturating_sub(1));
    let end = end.max(text.rfind('}').unwrap_or(0));
    let slice = &text[start..=end.min(text.len() - 1)];
    let parsed: serde_json::Value = match serde_json::from_str(slice) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let list: Vec<&serde_json::Value> = match &parsed {
        serde_json::Value::Array(a) => a.iter().collect(),
        other => vec![other],
    };
    let _ = std::mem::size_of::<RawContainer>();
    let mut out = Vec::new();
    for item in list {
        let name = pick_str(item, &["Names", "names", "Name", "name"])
            .map(|s| s.split(',').next().unwrap_or("").trim().to_string())
            .unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        out.push(Container {
            name,
            image: pick_str(item, &["Image", "image"]).unwrap_or_default(),
            state: pick_str(item, &["State", "state"]).unwrap_or_default().to_lowercase(),
            status: pick_str(item, &["Status", "status"]).unwrap_or_default(),
            ports: normalise_ports(item),
        });
    }
    out
}

fn pick_str(item: &serde_json::Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        match item.get(*k) {
            Some(serde_json::Value::String(s)) => return Some(s.clone()),
            Some(serde_json::Value::Array(a)) => {
                if let Some(serde_json::Value::String(s)) = a.first() {
                    return Some(s.clone());
                }
            }
            // podman 的端口是数字（3306），不是字符串，别漏掉
            Some(serde_json::Value::Number(n)) => return Some(n.to_string()),
            Some(serde_json::Value::Bool(b)) => return Some(b.to_string()),
            _ => {}
        }
    }
    None
}

fn normalise_ports(item: &serde_json::Value) -> String {
    let raw = item.get("Ports").or_else(|| item.get("ports"));
    match raw {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(a)) => {
            let mut parts = Vec::new();
            for entry in a {
                let host = pick_str(entry, &["host_port", "HostPort", "hostPort"]);
                let cont = pick_str(entry, &["container_port", "ContainerPort", "containerPort"]);
                let proto = pick_str(entry, &["protocol", "Protocol"]).unwrap_or_else(|| "tcp".into());
                if let Some(c) = cont {
                    match host {
                        Some(h) => parts.push(format!("{h}->{c}/{proto}")),
                        None => parts.push(format!("{c}/{proto}")),
                    }
                }
            }
            parts.join(", ")
        }
        _ => String::new(),
    }
}

pub fn map_state(state: &str) -> &'static str {
    match state {
        "running" => "running",
        "restarting" | "paused" => "starting",
        _ => "stopped",
    }
}

pub fn list_containers(cfg: &PodmanSettings) -> Result<Vec<Container>, String> {
    let run = run_podman(cfg, &["ps", "-a", "--format", "json"], 6000);
    if run.code != 0 {
        let reason = if !run.stderr.is_empty() { run.stderr } else { run.stdout.trim().to_string() };
        let reason = if reason.is_empty() { format!("podman 退出码 {}", run.code) } else { reason };
        return Err(reason.lines().next().unwrap_or("podman 不可用").chars().take(200).collect());
    }
    if run.stdout.trim().is_empty() && !run.stderr.is_empty() {
        return Err(run.stderr.lines().next().unwrap_or("podman 不可用").chars().take(200).collect());
    }
    Ok(parse_containers(&run.stdout))
}

pub fn container_action(cfg: &PodmanSettings, name: &str, action: &str) -> Result<(), String> {
    let args = if action == "stop" {
        vec!["stop".to_string(), "--time".into(), "10".into(), name.to_string()]
    } else {
        vec![action.to_string(), name.to_string()]
    };
    let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let run = run_podman(cfg, &refs, 30_000);
    if run.code != 0 {
        let msg = if !run.stderr.is_empty() { run.stderr } else { run.stdout };
        let msg = if msg.trim().is_empty() { format!("退出码 {}", run.code) } else { msg };
        return Err(msg.chars().take(300).collect());
    }
    Ok(())
}

pub fn container_logs(cfg: &PodmanSettings, name: &str, tail: u32) -> Result<String, String> {
    let args = vec!["logs".to_string(), "--tail".into(), tail.max(1).to_string(), name.to_string()];
    let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let run = run_podman(cfg, &refs, 8000);
    let text = if run.stdout.is_empty() { run.stderr } else { run.stdout };
    if run.code != 0 && text.trim().is_empty() {
        return Err(format!("退出码 {}", run.code));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"[
      {"Names":["mysql80"],"Image":"docker.io/library/mysql:8.0","State":"running","Status":"Up 18 hours",
       "Ports":[{"host_port":3306,"container_port":3306,"protocol":"tcp","range":1}]},
      {"Name":"redis7","Image":"docker.io/library/redis:7","State":"exited","Status":"Exited (0) 2 days ago","Ports":[]}
    ]"#;

    #[test]
    fn parses_podman_json() {
        let list = parse_containers(SAMPLE);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "mysql80");
        assert_eq!(list[0].image, "docker.io/library/mysql:8.0");
        assert_eq!(list[0].state, "running");
        assert_eq!(list[0].status, "Up 18 hours");
        assert_eq!(list[0].ports, "3306->3306/tcp");
        assert_eq!(list[1].name, "redis7");
        assert_eq!(list[1].ports, "");
    }

    #[test]
    fn parses_json_with_wsl_noise_prefix() {
        let noisy = format!("wsl: Failed to translate x\n{SAMPLE}\n");
        assert_eq!(parse_containers(&noisy).len(), 2);
    }

    #[test]
    fn empty_and_bad_inputs_are_empty() {
        assert!(parse_containers("").is_empty());
        assert!(parse_containers("[]").is_empty());
        assert!(parse_containers("not json at all").is_empty());
        assert!(parse_containers("[{broken").is_empty());
    }

    #[test]
    fn maps_container_states() {
        assert_eq!(map_state("running"), "running");
        assert_eq!(map_state("restarting"), "starting");
        assert_eq!(map_state("paused"), "starting");
        assert_eq!(map_state("exited"), "stopped");
        assert_eq!(map_state("created"), "stopped");
    }

    #[test]
    fn filters_wsl_stderr_noise() {
        let s = "wsl: Failed to translate '\\\\Users\\Administrator\\AppData\\Roaming\\npm'\nError: no such container\n\n<3>WSL (12) ERROR: UtilBindVsockAnyPort\n";
        assert_eq!(filter_stderr(s), "Error: no such container");
    }

    #[cfg(windows)]
    #[test]
    fn builds_wsl_arguments() {
        let mut cfg = PodmanSettings::default();
        cfg.distro = "Ubuntu".into();
        cfg.rootful = true;
        assert_eq!(wsl_args(&cfg, &["ps", "-a"]), vec!["-d", "Ubuntu", "-u", "root", "-e", "podman", "ps", "-a"]);
        cfg.rootful = false;
        assert_eq!(wsl_args(&cfg, &["ps"]), vec!["-d", "Ubuntu", "-e", "podman", "ps"]);
    }
}

/// 容器的实时占用（来自 `podman stats --no-stream --format json`）。
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ContainerStat {
    pub cpu_pct: f32,
    pub mem_bytes: u64,
}

/// "12.34MB" / "1.2GB" / "512kB" → 字节。单位按 1000 进制（podman 的显示口径）。
pub fn parse_size(text: &str) -> Option<u64> {
    let s = text.trim();
    if s.is_empty() {
        return None;
    }
    let split = s.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(s.len());
    let (num, unit) = s.split_at(split);
    let value: f64 = num.trim().trim_end_matches(',').parse().ok()?;
    let mult: f64 = match unit.trim().to_ascii_lowercase().as_str() {
        "" | "b" => 1.0,
        "kb" | "k" => 1_000.0,
        "kib" => 1024.0,
        "mb" | "m" => 1_000_000.0,
        "mib" => 1024.0 * 1024.0,
        "gb" | "g" => 1_000_000_000.0,
        "gib" => 1024.0 * 1024.0 * 1024.0,
        "tb" | "t" => 1_000_000_000_000.0,
        _ => return None,
    };
    Some((value * mult).round() as u64)
}

/// "0.12%" → 0.12
pub fn parse_pct(text: &str) -> Option<f32> {
    text.trim().trim_end_matches('%').trim().parse().ok()
}

/// 解析 stats 的 JSON 数组；坏数据跳过，不整体失败。
pub fn parse_stats(raw: &str) -> std::collections::HashMap<String, ContainerStat> {
    use std::collections::HashMap;
    let mut out: HashMap<String, ContainerStat> = HashMap::new();
    let start = raw.find('[').unwrap_or(usize::MAX);
    if start == usize::MAX {
        return out;
    }
    let end = raw.rfind(']').map(|i| i + 1).unwrap_or(raw.len());
    let slice = &raw[start..end.min(raw.len())];
    let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(slice) else {
        return out;
    };
    for item in items {
        let Some(name) = pick_str(&item, &["Name", "name", "Names", "names"]) else {
            continue;
        };
        let cpu = item
            .get("CPUPerc")
            .or_else(|| item.get("cpu_percent"))
            .and_then(|v| v.as_str())
            .and_then(parse_pct)
            .unwrap_or(0.0);
        let mem = item
            .get("MemUsage")
            .or_else(|| item.get("mem_usage"))
            .and_then(|v| v.as_str())
            .and_then(|s| s.split('/').next())
            .and_then(parse_size)
            .unwrap_or(0);
        out.insert(name, ContainerStat { cpu_pct: cpu, mem_bytes: mem });
    }
    out
}

pub fn container_stats(
    cfg: &PodmanSettings,
) -> Result<std::collections::HashMap<String, ContainerStat>, String> {
    let run = run_podman(cfg, &["stats", "--no-stream", "--format", "json"], 10_000);
    if run.code == 0 && !run.stdout.trim().is_empty() {
        return Ok(parse_stats(&run.stdout));
    }
    let msg = filter_stderr(&run.stderr);
    Err(if msg.trim().is_empty() { "取不到容器用量".to_string() } else { msg })
}

#[cfg(test)]
mod stats_tests {
    use super::*;

    #[test]
    fn size_suffixes() {
        assert_eq!(parse_size("512B"), Some(512));
        assert_eq!(parse_size("1.5kB"), Some(1500));
        assert_eq!(parse_size("12.3MB"), Some(12_300_000));
        assert_eq!(parse_size("2GB"), Some(2_000_000_000));
        assert_eq!(parse_size("1.5MiB"), Some(1_572_864));
        assert_eq!(parse_size("nope"), None);
    }

    #[test]
    fn stats_json_is_parsed() {
        let raw = r#"<3>WSL (12) ERROR: 噪音
[{"Name":"mysql80","CPUPerc":"0.42%","MemUsage":"412.5MB / 7.6GB"},{"name":"redis7","CPUPerc":"1.20%","MemUsage":"9MB / 7.6GB"}]"#;
        let map = parse_stats(raw);
        assert_eq!(map.len(), 2);
        let mysql = map.get("mysql80").unwrap();
        assert!((mysql.cpu_pct - 0.42).abs() < 0.001);
        assert_eq!(mysql.mem_bytes, 412_500_000);
        assert!((map.get("redis7").unwrap().cpu_pct - 1.2).abs() < 0.001);
    }

    #[test]
    fn broken_stats_do_not_panic() {
        assert!(parse_stats("").is_empty());
        assert!(parse_stats("not json").is_empty());
        assert!(parse_stats("[{]").is_empty());
    }
}
