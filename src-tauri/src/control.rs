//! 本机控制 API：给 MCP / skill / 别的脚本用的 HTTP 接口（127.0.0.1 + token）。
use crate::config::user_data_dir;
use crate::model::*;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::sync::Arc;
use tiny_http::{Header, Method, Request, Response, Server};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone)]
pub struct Handles {
    pub snapshot: Arc<dyn Fn() -> Snapshot + Send + Sync>,
    pub act: Arc<dyn Fn(&str, &str) -> ActionResult + Send + Sync>,
    pub logs: Arc<dyn Fn(&str, usize) -> Vec<String> + Send + Sync>,
    pub settings: Arc<dyn Fn() -> Settings + Send + Sync>,
    pub set_settings: Arc<dyn Fn(Settings) -> Settings + Send + Sync>,
    pub refresh: Arc<dyn Fn() + Send + Sync>,
    pub open: Arc<dyn Fn(Option<String>, Option<String>) + Send + Sync>,
    pub quit: Arc<dyn Fn() + Send + Sync>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlFile {
    pub port: u16,
    pub token: String,
    pub pid: u32,
    pub version: String,
    pub started_at: u64,
}

/// 当前运行中的控制 API 信息（给 UI 显示 MCP 状态用）
static CURRENT: std::sync::OnceLock<ControlFile> = std::sync::OnceLock::new();

pub fn current() -> Option<&'static ControlFile> {
    CURRENT.get()
}

/// MCP / 控制 API 的自描述信息，前端底栏与说明弹窗用
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInfo {
    pub ready: bool,
    pub port: Option<u16>,
    pub control_file: String,
    pub server_path: String,
    pub add_command: String,
    pub json_snippet: String,
    pub tools: Vec<String>,
}

pub fn new_token() -> String {
    let mut rng = rand::thread_rng();
    (0..48).map(|_| format!("{:x}", rng.gen_range(0u8..16))).collect()
}

pub fn split_query(url: &str) -> (String, HashMap<String, String>) {
    let mut params = HashMap::new();
    let (path, query) = match url.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (url.to_string(), String::new()),
    };
    for pair in query.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        params.insert(k.to_string(), percent_decode(v));
    }
    (path, params)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn token_ok(headers: &[Header], query: &HashMap<String, String>, expected: &str) -> bool {
    if let Some(t) = query.get("token") {
        if t == expected {
            return true;
        }
    }
    headers
        .iter()
        .any(|h| h.field.equiv("x-devdeck-token") && h.value.as_str() == expected)
}

fn json_header() -> Header {
    Header::from_bytes(&b"Content-Type"[..], &b"application/json; charset=utf-8"[..]).unwrap()
}

/// 控制 API 的请求体上限：这里所有接口都只收一个小 JSON，1MB 已经非常宽松。
const MAX_BODY_BYTES: usize = 1024 * 1024;

/// 退出时删掉 control.json：只删我们自己的那份（pid 对得上），避免误删另一个实例写的文件。
pub fn shutdown() {
    let path = user_data_dir().join("control.json");
    if let Some(ours) = CURRENT.get() {
        let same_pid = std::fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v.get("pid").and_then(|p| p.as_u64()))
            .map(|pid| pid as u32 == ours.pid)
            .unwrap_or(true);
        if same_pid {
            let _ = std::fs::remove_file(&path);
        }
    }
}

pub fn start(handles: Handles) -> std::io::Result<ControlFile> {
    let server = Server::http("127.0.0.1:0").map_err(|e| std::io::Error::new(std::io::ErrorKind::AddrInUse, e.to_string()))?;
    let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
    let token = new_token();
    let file = ControlFile {
        port,
        token: token.clone(),
        pid: std::process::id(),
        version: VERSION.to_string(),
        started_at: crate::registry::now_ms(),
    };
    let _ = crate::config::write_json(&user_data_dir().join("control.json"), &file);
    let _ = CURRENT.set(ControlFile {
        port: file.port,
        token: file.token.clone(),
        pid: file.pid,
        version: file.version.clone(),
        started_at: file.started_at,
    });

    std::thread::spawn(move || {
        for request in server.incoming_requests() {
            let expected = token.clone();
            let handles = handles.clone();
            std::thread::spawn(move || handle_one(request, expected, handles));
        }
    });
    Ok(file)
}

fn respond(request: Request, code: u16, body: Value) {
    let text = body.to_string();
    let _ = request.respond(Response::from_string(text).with_status_code(code).with_header(json_header()));
}

fn handle_one(mut request: Request, token: String, handles: Handles) {
    let url = request.url().to_string();
    let (path, params) = split_query(&url);
    // 浏览器页面发起的请求一定带 Origin。控制 API 只给本机脚本用，所以带 Origin 的一律拒绝：
    // 挡住「任意网页猜到端口就能操作你的服务」这种攻击面（token 以前是唯一防线）。
    if request.headers().iter().any(|h| h.field.equiv("Origin")) {
        respond(request, 403, json!({"ok": false, "error": "不接受来自浏览器的请求"}));
        return;
    }
    if let Some(len) = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Content-Length"))
        .and_then(|h| h.value.to_string().parse::<usize>().ok())
    {
        if len > MAX_BODY_BYTES {
            respond(request, 413, json!({"ok": false, "error": "请求体太大"}));
            return;
        }
    }
    if !token_ok(request.headers(), &params, &token) {
        respond(request, 401, json!({"ok": false, "error": "token 不对"}));
        return;
    }
    let method = request.method().clone();
    let mut body = String::new();
    if method == Method::Post {
        // 以 Content-Length 声明之外的方式（chunked）也会被这里截断到上限
        let mut reader: &mut dyn std::io::Read = request.as_reader();
        let mut limited = std::io::Read::take(&mut reader, MAX_BODY_BYTES as u64);
        let _ = limited.read_to_string(&mut body);
    }
    let result: Result<Value, String> = match (method.as_str(), path.as_str()) {
        ("GET", "/v1/health") => Ok(json!({"ok": true, "version": VERSION, "pid": std::process::id()})),
        ("GET", "/v1/status") => Ok(json!({"ok": true, "snapshot": (handles.snapshot)()})),
        ("GET", "/v1/logs") => {
            let id = params.get("id").cloned().unwrap_or_default();
            let lines = params.get("lines").and_then(|v| v.parse::<usize>().ok()).unwrap_or(200);
            Ok(json!({"ok": true, "id": id, "lines": (handles.logs)(&id, lines)}))
        }
        ("GET", "/v1/config") => Ok(json!({"ok": true, "settings": (handles.settings)()})),
        ("POST", "/v1/config") => match serde_json::from_str::<Value>(&body) {
            Ok(v) => {
                let patch = v.get("patch").cloned().unwrap_or(Value::Null);
                if patch.is_null() {
                    Err("需要 patch 对象".into())
                } else {
                    let current = serde_json::to_value((handles.settings)()).unwrap_or(Value::Null);
                    let merged = merge(current, patch);
                    match serde_json::from_value::<Settings>(merged) {
                        Ok(next) => Ok(json!({"ok": true, "settings": (handles.set_settings)(next)})),
                        Err(e) => Err(format!("配置不合法：{e}")),
                    }
                }
            }
            Err(e) => Err(format!("请求体不是 JSON：{e}")),
        },
        ("POST", "/v1/act") => match serde_json::from_str::<Value>(&body) {
            Ok(v) => {
                let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let action = v.get("action").and_then(|x| x.as_str()).unwrap_or("").to_string();
                crate::applog::log(format!("控制 API：{action} {id}"));
                let out = (handles.act)(&id, &action);
                Ok(json!({"ok": out.ok, "error": out.error}))
            }
            Err(e) => Err(format!("请求体不是 JSON：{e}")),
        },
        ("POST", "/v1/refresh") => {
            crate::applog::log("控制 API：刷新项目");
            (handles.refresh)();
            Ok(json!({"ok": true}))
        }
        ("POST", "/v1/open") => {
            let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let id = v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string());
            let view = v.get("view").and_then(|x| x.as_str()).map(|s| s.to_string());
            crate::applog::log(match &id {
                Some(one) => format!("控制 API：打开面板 {one}"),
                None => "控制 API：打开面板".to_string(),
            });
            (handles.open)(id, view);
            Ok(json!({"ok": true}))
        }
        ("POST", "/v1/quit") => {
            (handles.quit)();
            Ok(json!({"ok": true}))
        }
        _ => Err(format!("没有这个接口：{} {}", method, path)),
    };
    match result {
        Ok(value) => respond(request, 200, value),
        Err(message) => respond(request, 400, json!({"ok": false, "error": message})),
    }
}

/// 只把 patch 里出现的字段合进当前设置（数组整体替换）。
pub fn merge(base: Value, patch: Value) -> Value {
    match (base, patch) {
        (Value::Object(mut b), Value::Object(p)) => {
            for (k, v) in p {
                let current = b.remove(&k).unwrap_or(Value::Null);
                b.insert(k, merge(current, v));
            }
            Value::Object(b)
        }
        (_, other) => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_path_and_query() {
        let (p, q) = split_query("/v1/logs?id=abc&lines=50");
        assert_eq!(p, "/v1/logs");
        assert_eq!(q.get("id").unwrap(), "abc");
        assert_eq!(q.get("lines").unwrap(), "50");
    }

    #[test]
    fn decodes_percent_escapes() {
        let (_, q) = split_query("/v1/logs?id=command%3AE%3A%5Cprojects%5Cdemo%3Adev");
        assert_eq!(q.get("id").unwrap(), r"command:E:\projects\demo:dev");
    }

    #[test]
    fn accepts_token_from_header_or_query() {
        let header = Header::from_bytes(&b"x-devdeck-token"[..], &b"abc"[..]).unwrap();
        let mut q = HashMap::new();
        assert!(token_ok(&[header], &q, "abc"));
        q.insert("token".into(), "abc".into());
        assert!(token_ok(&[], &q, "abc"));
        assert!(!token_ok(&[], &q, "other"));
        q.insert("token".into(), "other".into());
        assert!(!token_ok(&[], &q, "abc"));
    }

    #[test]
    fn merges_nested_patches() {
        let base = json!({"scanDepth": 2, "ui": {"launchAtLogin": false, "errorIcon": true}, "scanRoots": ["a"]});
        let merged = merge(base, json!({"ui": {"launchAtLogin": true}, "scanRoots": ["b", "c"]}));
        assert_eq!(merged["ui"]["launchAtLogin"], true);
        assert_eq!(merged["ui"]["errorIcon"], true);
        assert_eq!(merged["scanDepth"], 2);
        assert_eq!(merged["scanRoots"], json!(["b", "c"]));
    }
}

/// 给前端用的 MCP 信息。server_path 是打包后的 resources/mcp/server.cjs，
/// 开发态回退到仓库里的 dist/mcp/server.cjs。
pub fn mcp_info() -> McpInfo {
    let server_path = mcp_server_path();
    let control_file = user_data_dir().join("control.json").display().to_string();
    let add_command = format!("claude mcp add devdeck -- node \"{server_path}\"");
    let json_snippet = format!(
        "{{\n  \"mcpServers\": {{\n    \"devdeck\": {{ \"command\": \"node\", \"args\": [\"{server_path}\"] }}\n  }}\n}}"
    );
    let tools = vec![
        "devdeck_overview".to_string(),
        "devdeck_start".to_string(),
        "devdeck_stop".to_string(),
        "devdeck_restart".to_string(),
        "devdeck_logs".to_string(),
        "devdeck_refresh".to_string(),
        "devdeck_open_panel".to_string(),
        "devdeck_config".to_string(),
    ];
    McpInfo {
        ready: CURRENT.get().is_some(),
        port: CURRENT.get().map(|c| c.port),
        control_file,
        server_path,
        add_command,
        json_snippet,
        tools,
    }
}

fn mcp_server_path() -> String {
    let exe = std::env::current_exe().unwrap_or_default();
    let dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    // 安装态：
    // - Windows / Linux：<安装目录>/resources/mcp/server.cjs
    // - macOS：DevDeck.app/Contents/Resources/resources/mcp/server.cjs
    //   （可执行文件在 Contents/MacOS/ 下，资源在 Contents/Resources/ 下）
    let candidates = [
        dir.join("resources").join("mcp").join("server.cjs"),
        dir.join("..").join("Resources").join("resources").join("mcp").join("server.cjs"),
        dir.join("..").join("Resources").join("mcp").join("server.cjs"),
    ];
    if let Some(found) = candidates.iter().find(|p| p.exists()) {
        return found.display().to_string();
    }
    // 开发态：仓库 dist/mcp/server.cjs
    let dev = dir
        .ancestors()
        .map(|p| p.join("dist").join("mcp").join("server.cjs"))
        .find(|p| p.exists());
    dev.map(|p| p.display().to_string())
        .unwrap_or_else(|| candidates[0].display().to_string())
}
