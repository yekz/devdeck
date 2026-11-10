//! 上一次的扫描结果 + 每个服务的最后状态。
//!
//! 目的只有一个：下一次打开 DevDeck 时不用等扫描和探活，先把上次的画面
//! 贴出来（标成「旧的」），后台再去核对真实状态。文件小、写失败无所谓。
use crate::config;
use crate::discovery::DiscoveryResult;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedState {
    pub state: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub probe: String,
    #[serde(default)]
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheFile {
    pub saved_at: u64,
    #[serde(default)]
    pub discovery: DiscoveryResult,
    #[serde(default)]
    pub states: HashMap<String, CachedState>,
}

pub fn cache_path() -> PathBuf {
    config::user_data_dir().join("cache.json")
}

pub fn load() -> Option<CacheFile> {
    let path = cache_path();
    let raw = std::fs::read_to_string(&path).ok()?;
    serde_json::from_str::<CacheFile>(&raw).ok()
}

pub fn save(cache: &CacheFile) {
    let path = cache_path();
    if let Ok(raw) = serde_json::to_string(cache) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, raw).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}
