//! 落盘：用户数据目录下的 DevDeck\{config.json,runtimes.json,control.json}，全部原子写。
//! - Windows：`%APPDATA%\DevDeck`
//! - macOS：`~/Library/Application Support/DevDeck`
//! - Linux：`$XDG_DATA_HOME/DevDeck`（默认 `~/.local/share/DevDeck`）
use crate::model::Settings;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub fn user_data_dir() -> PathBuf {
    let base = platform_data_dir();
    let dir = base.join("DevDeck");
    let _ = fs::create_dir_all(&dir);
    dir
}

#[cfg(windows)]
fn platform_data_dir() -> PathBuf {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("AppData").join("Roaming")))
        .unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(target_os = "macos")]
fn platform_data_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join("Library").join("Application Support"))
        .unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform_data_dir() -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 老版本（Electron 时期）留在同一个数据目录里的东西。
///
/// 1.0 之前 DevDeck 是 Electron 应用，数据目录也是 `%APPDATA%\DevDeck`（mac 是
/// `~/Library/Application Support/DevDeck`），于是 Chromium 的缓存目录和现在的
/// config.json / logs 混在一起。这些目录白占几十到几百 MB，而且没有任何代码会读它们。
/// 这里只负责**报出来**，不擅自删：用户可能有自己的判断，而且真装了旧版本还在用的话，
/// 删了等于砸它的缓存。
pub const LEGACY_ELECTRON_ENTRIES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GPUPersistentCache",
    "GrShaderCache",
    "ShaderCache",
    "blob_storage",
    "Local Storage",
    "Session Storage",
    "Extension State",
    "Shared Dictionary",
    "Network",
    "Local State",
    "Preferences",
    "DIPS",
    "DIPS-wal",
    "declarative_performance_observer.db",
    "declarative_performance_observer.db-journal",
];

/// 扫描数据目录里残留的旧 Electron 文件，返回 (名字, 占用字节数)。
/// 单次启动只该调一次，节点多的时候纯 IO，别放 tick 里。
pub fn legacy_electron_leftovers() -> Vec<(String, u64)> {
    let dir = user_data_dir();
    let mut out = Vec::new();
    for name in LEGACY_ELECTRON_ENTRIES {
        let p = dir.join(name);
        let Ok(meta) = fs::metadata(&p) else { continue };
        let size = if meta.is_dir() { dir_size(&p) } else { meta.len() };
        // 空壳目录（0 字节）不值得提
        if size > 0 {
            out.push(((*name).to_string(), size));
        }
    }
    out.sort_by(|a, b| b.1.cmp(&a.1));
    out
}

/// 递归求目录体积。只用来给用户看一眼占了多少，出错就当 0，不往外抛。
fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else { return 0 };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            total += dir_size(&entry.path());
        } else {
            total += meta.len();
        }
    }
    total
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn write_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("tmp");
    let text = serde_json::to_string_pretty(value).unwrap_or_default();
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.flush()?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

#[derive(Debug, Clone)]
pub struct ConfigStore {
    path: PathBuf,
    settings: Settings,
}

impl ConfigStore {
    pub fn load() -> Self {
        let path = user_data_dir().join("config.json");
        let settings = match fs::read_to_string(&path) {
            Err(_) => Settings::default(),
            Ok(text) => match serde_json::from_str::<Settings>(&text) {
                Ok(s) => s,
                Err(e) => {
                    // 文件被写坏/半截时，之前是静默回落到默认设置（用户一切设置无声消失）。
                    // 现在先备份原文件、留一条记录，再用默认值起来。
                    let stamp = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let backup = path.with_extension(format!("broken-{stamp}.json"));
                    let _ = fs::rename(&path, &backup);
                    crate::applog::log(format!(
                        "config.json 解析失败（{e}），原文件已备份到 {}，本次使用默认设置",
                        backup.display()
                    ));
                    Settings::default()
                }
            },
        };
        Self { path, settings }
    }

    pub fn get(&self) -> &Settings {
        &self.settings
    }

    pub fn set(&mut self, next: Settings) -> &Settings {
        self.settings = next;
        if let Err(e) = write_json(&self.path, &self.settings) {
            crate::applog::log(format!("设置写盘失败：{e}（这次改动只在内存里生效）"));
        }
        &self.settings
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeRecord {
    pub pid: u32,
    pub started_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Default)]
pub struct RuntimesStore {
    path: PathBuf,
    map: HashMap<String, RuntimeRecord>,
}

impl RuntimesStore {
    pub fn load() -> Self {
        let path = user_data_dir().join("runtimes.json");
        let map: HashMap<String, RuntimeRecord> = read_json(&path).unwrap_or_default();
        Self { path, map }
    }

    pub fn get(&self, id: &str) -> Option<RuntimeRecord> {
        self.map.get(id).cloned()
    }

    pub fn set(&mut self, id: &str, rec: RuntimeRecord) {
        self.map.insert(id.to_string(), rec);
        let _ = write_json(&self.path, &self.map);
    }

    pub fn remove(&mut self, id: &str) {
        if self.map.remove(id).is_some() {
            let _ = write_json(&self.path, &self.map);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("devdeck-{tag}-{n}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn json_roundtrip() {
        let dir = temp_dir("json");
        let file = dir.join("sub").join("config.json");
        let mut settings = Settings::default();
        settings.scan_depth = 3;
        write_json(&file, &settings).unwrap();
        let back: Settings = read_json(&file).unwrap();
        assert_eq!(back.scan_depth, 3);
        #[cfg(windows)]
        assert_eq!(back.podman.distro, "Ubuntu");
        assert!(!file.with_extension("tmp").exists());
    }

    #[test]
    fn missing_file_reads_none() {
        let dir = temp_dir("missing");
        let got: Option<Settings> = read_json(&dir.join("nope.json"));
        assert!(got.is_none());
    }

    #[test]
    fn runtime_record_uses_camel_case() {
        let rec = RuntimeRecord { pid: 42, started_at: 7, port: Some(5173) };
        let text = serde_json::to_string(&rec).unwrap();
        assert!(text.contains("\"startedAt\":7"), "{text}");
        assert!(text.contains("\"port\":5173"), "{text}");
        let back: RuntimeRecord = serde_json::from_str(&text).unwrap();
        assert_eq!(back.pid, 42);
    }

    #[test]
    fn defaults_are_sane() {
        let s = Settings::default();
        assert_eq!(s.scan_depth, 2);
        assert_eq!(s.podman.enabled, !cfg!(target_os = "macos"), "macOS 默认不启用 Podman");
        #[cfg(windows)]
        assert!(s.podman.rootful);
        assert!(s.ui.auto_start_on_launch);
        assert!(!s.ui.launch_at_login);
    }
}

/// 每个服务的输出落在 `%APPDATA%\DevDeck\logs\<id>.log`。
/// 进程被 DevDeck 收编（认领）之后拿不到它的 stdout，但历史还在，面板不至于一片「无输出」。
pub fn logs_dir() -> PathBuf {
    let dir = user_data_dir().join("logs");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// 服务 id 里带反斜杠和冒号（`command:E:\projects\x:dev`），不能直接当文件名。
/// 截断时必须补一段 id 的短哈希：否则两个项目共享 90 字符前缀时，日志会写进同一个文件。
pub fn log_path(id: &str) -> PathBuf {
    let mut safe: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.len() > 80 {
        safe.truncate(80);
        let mut hash: u32 = 0x811c_9dc5;
        for b in id.as_bytes() {
            hash ^= *b as u32;
            hash = hash.wrapping_mul(0x0100_0193);
        }
        safe.push_str(&format!("-{hash:08x}"));
    }
    logs_dir().join(format!("{safe}.log"))
}

#[cfg(test)]
mod logpath_tests {
    use super::*;

    #[test]
    fn log_path_is_filesystem_safe() {
        let p = log_path("command:E:\\projects\\x:dev");
        let name = p.file_name().unwrap().to_string_lossy().to_string();
        assert!(!name.contains(':') && !name.contains('\\'), "{name}");
        assert!(name.ends_with(".log"));
    }
}
