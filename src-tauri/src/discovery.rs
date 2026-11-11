//! 项目发现：按 scanRoots 往下扫 ≤depth 层，找 devdeck.json 并校验。
use crate::model::{ConfigError, DevdeckFile, ServiceDef};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    ".next",
    "target",
    "build",
    ".turbo",
    ".cache",
    "release",
    ".scratch",
    "vendor",
];

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DiscoveredProject {
    pub dir: PathBuf,
    pub file: PathBuf,
    pub name: String,
    pub services: Vec<ServiceDef>,
    pub mtime_ms: u64,
}

#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct DiscoveryResult {
    pub projects: Vec<DiscoveredProject>,
    pub errors: Vec<ConfigError>,
}

fn mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn validate_file(file: &DevdeckFile) -> Result<(), String> {
    if file.version != Some(1) {
        return Err(format!("version 必须是 1，当前 {:?}", file.version));
    }
    if file.services.is_empty() {
        return Err("services 不能为空".into());
    }
    let mut seen = HashSet::new();
    for svc in &file.services {
        if svc.id.trim().is_empty() {
            return Err("服务缺少 id".into());
        }
        if !svc.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') || svc.id.chars().count() > 40 {
            return Err(format!("id「{}」只能用字母数字下划线连字符，最长 40", svc.id));
        }
        if !seen.insert(svc.id.clone()) {
            return Err(format!("id「{}」在同一项目里重复", svc.id));
        }
        match svc.kind.as_str() {
            "command" => {
                if svc.cmd.as_deref().unwrap_or("").trim().is_empty() {
                    return Err(format!("服务「{}」是 command，必须写 cmd", svc.id));
                }
            }
            "podman" => {
                if svc.container.as_deref().unwrap_or("").trim().is_empty() {
                    return Err(format!("服务「{}」是 podman，必须写 container", svc.id));
                }
            }
            "port" => {
                if svc.port.is_none() {
                    return Err(format!("服务「{}」是 port，必须写 port", svc.id));
                }
            }
            "service" => {}
            "batch" => {
                let ok = svc.members.as_ref().map(|m| !m.is_empty()).unwrap_or(false);
                if !ok {
                    return Err(format!("服务「{}」是 batch，必须写 members 数组", svc.id));
                }
            }
            other => return Err(format!("服务「{}」的 type「{}」不认识", svc.id, other)),
        }
        if let Some(pc) = svc.port_check.as_deref() {
            if pc != "devdeck" && pc != "self" {
                return Err(format!("服务「{}」的 portCheck 只能是 devdeck 或 self", svc.id));
            }
        }
        if let Some(shell) = svc.shell.as_deref() {
            // "cmd" 是历史写法，表示「系统默认 shell」；macOS 上还支持 zsh / sh / fish
            if !matches!(shell, "" | "cmd" | "bash" | "zsh" | "sh" | "fish") {
                return Err(format!(
                    "服务「{}」的 shell 只能是 cmd / bash / zsh / sh / fish",
                    svc.id
                ));
            }
        }
        // url 用的是裸 TCP 探活（proc::http_ok），没有 TLS 实现：写了 https 就会永远不就绪，
        // 而且表现成「启动超时」，很难看出是这个原因，所以直接在配置校验阶段拦掉。
        let mut urls: Vec<&str> = Vec::new();
        if let Some(u) = svc.url.as_deref() {
            urls.push(u);
        }
        if let Some(entries) = svc.entries.as_ref() {
            for e in entries {
                if let Some(u) = e.url.as_deref() {
                    urls.push(u);
                }
            }
        }
        if urls.iter().any(|u| u.trim().starts_with("https://")) {
            return Err(format!(
                "服务「{}」的 url 不能是 https://（DevDeck 只做明文 HTTP 探活，https 会永远显示未就绪）",
                svc.id
            ));
        }
    }
    Ok(())
}

fn parse_project(dir: &Path) -> Result<DiscoveredProject, String> {
    let file = dir.join("devdeck.json");
    let text = fs::read_to_string(&file).map_err(|e| format!("读不了 devdeck.json：{e}"))?;
    let parsed: DevdeckFile = serde_json::from_str(&text).map_err(|e| format!("devdeck.json 格式不对：{e}"))?;
    validate_file(&parsed)?;
    let fallback = dir.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    Ok(DiscoveredProject {
        dir: dir.to_path_buf(),
        file: file.clone(),
        name: parsed.project.clone().filter(|s| !s.trim().is_empty()).unwrap_or(fallback),
        services: parsed.services,
        mtime_ms: mtime_ms(&file),
    })
}

fn walk(dir: &Path, depth_left: u32, out: &mut DiscoveryResult, seen: &mut HashSet<PathBuf>) {
    if !dir.is_dir() {
        return;
    }
    if dir.join("devdeck.json").is_file() {
        match parse_project(dir) {
            Ok(p) => {
                if seen.insert(p.dir.clone()) {
                    out.projects.push(p);
                }
            }
            Err(message) => out.errors.push(ConfigError { path: dir.join("devdeck.json").to_string_lossy().to_string(), message }),
        }
        return; // 项目根：不再往下找子项目
    }
    if depth_left == 0 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut dirs: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if name.starts_with('.') || IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }
        dirs.push(path);
    }
    dirs.sort();
    for sub in dirs {
        walk(&sub, depth_left - 1, out, seen);
    }
}

pub fn scan_for_projects(roots: &[PathBuf], depth: u32) -> DiscoveryResult {
    let mut out = DiscoveryResult::default();
    let mut seen = HashSet::new();
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        // 根本身也可能是项目
        walk(root, depth, &mut out, &mut seen);
    }
    out.projects.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(tag: &str) -> PathBuf {
        let n = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("devdeck-disc-{tag}-{n}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_project(root: &Path, rel: &str, json: &str) {
        let dir = root.join(rel);
        fs::create_dir_all(&dir).unwrap();
        let mut f = fs::File::create(dir.join("devdeck.json")).unwrap();
        f.write_all(json.as_bytes()).unwrap();
    }

    const OK: &str = r#"{"version":1,"project":"甲项目","services":[{"id":"dev","type":"command","name":"开发","cmd":"npm run dev","port":5173}]}"#;

    #[test]
    fn finds_projects_within_depth() {
        let root = tmp("depth");
        write_project(&root, "a", OK);
        write_project(&root, "b/c", OK);
        write_project(&root, "d/e/f", OK);
        let found = scan_for_projects(&[root.clone()], 2);
        let names: Vec<String> = found.projects.iter().map(|p| p.name.clone()).collect();
        assert_eq!(names, vec!["甲项目".to_string(), "甲项目".to_string()]);
        let dirs: Vec<String> = found.projects.iter().map(|p| p.dir.file_name().unwrap().to_string_lossy().to_string()).collect();
        assert!(dirs.contains(&"a".to_string()));
        assert!(dirs.contains(&"c".to_string()));
        assert!(!dirs.contains(&"f".to_string()));
        assert!(found.errors.is_empty());
    }

    #[test]
    fn skips_ignored_directories() {
        let root = tmp("ignored");
        write_project(&root, "node_modules/dep", OK);
        write_project(&root, ".git/hooks", OK);
        write_project(&root, "ok", OK);
        let found = scan_for_projects(&[root], 2);
        assert_eq!(found.projects.len(), 1);
        assert_eq!(found.projects[0].name, "甲项目");
    }

    #[test]
    fn bad_json_is_reported_not_fatal() {
        let root = tmp("bad");
        write_project(&root, "broken", "{ not json");
        write_project(&root, "fine", OK);
        let found = scan_for_projects(&[root], 2);
        assert_eq!(found.projects.len(), 1);
        assert_eq!(found.errors.len(), 1);
        assert!(found.errors[0].message.contains("格式不对"), "{}", found.errors[0].message);
    }

    #[test]
    fn validation_rejects_common_mistakes() {
        let base = |svcs: &str| format!(r#"{{"version":1,"services":{svcs}}}"#);
        let parse = |json: &str| serde_json::from_str::<DevdeckFile>(json).unwrap();

        assert!(validate_file(&parse(&base(r#"[{"id":"a","type":"command","name":"A","cmd":"echo"}]"#))).is_ok());
        let dup = base(r#"[{"id":"a","type":"command","name":"A","cmd":"echo"},{"id":"a","type":"command","name":"B","cmd":"echo"}]"#);
        assert!(validate_file(&parse(&dup)).unwrap_err().contains("重复"));
        let no_cmd = base(r#"[{"id":"a","type":"command","name":"A"}]"#);
        assert!(validate_file(&parse(&no_cmd)).unwrap_err().contains("必须写 cmd"));
        let bad_ver = r#"{"version":2,"services":[{"id":"a","type":"port","name":"A","port":1}]}"#;
        assert!(validate_file(&parse(bad_ver)).unwrap_err().contains("version"));
        let bad_id = base(r#"[{"id":"a b","type":"command","name":"A","cmd":"x"}]"#);
        assert!(validate_file(&parse(&bad_id)).unwrap_err().contains("id"));
        let bad_shell = base(r#"[{"id":"a","type":"command","name":"A","cmd":"x","shell":"nushell"}]"#);
        assert!(validate_file(&parse(&bad_shell)).unwrap_err().contains("shell"));
        let empty = r#"{"version":1,"services":[]}"#;
        assert!(validate_file(&parse(empty)).unwrap_err().contains("不能为空"));
    }

    #[test]
    fn batch_services_need_members() {
        let base = |svcs: &str| format!(r#"{{"version":1,"services":{svcs}}}"#);
        let parse = |json: &str| serde_json::from_str::<DevdeckFile>(json).unwrap();
        let ok = base(r#"[{"id":"all","type":"batch","name":"全量","members":["dev","api"]},{"id":"dev","type":"command","name":"D","cmd":"x"}]"#);
        assert!(validate_file(&parse(&ok)).is_ok());
        let bad = base(r#"[{"id":"all","type":"batch","name":"全量"}]"#);
        assert!(validate_file(&parse(&bad)).unwrap_err().contains("members"));
    }

    #[test]
    fn port_check_is_declared_by_integrator() {
        let base = |svcs: &str| format!(r#"{{"version":1,"services":{svcs}}}"#);
        let parse = |json: &str| serde_json::from_str::<DevdeckFile>(json).unwrap();
        let ok = base(r#"[{"id":"a","type":"command","name":"A","cmd":"x","portCheck":"self"}]"#);
        assert!(validate_file(&parse(&ok)).is_ok());
        let bad = base(r#"[{"id":"a","type":"command","name":"A","cmd":"x","portCheck":"maybe"}]"#);
        assert!(validate_file(&parse(&bad)).unwrap_err().contains("portCheck"));
    }

    #[test]
    fn missing_roots_are_ignored() {
        let found = scan_for_projects(&[PathBuf::from("Z:\\definitely\\not\\here")], 2);
        assert!(found.projects.is_empty());
        assert!(found.errors.is_empty());
    }
}
