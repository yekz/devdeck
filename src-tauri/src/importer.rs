//! 把普通项目「一键接入」：扫 package.json 的 scripts 与 scripts/*.sh、*.py，猜端口生成 devdeck.json。
use crate::model::{DevdeckFile, ServiceDef};
use serde_json::Value;
use std::fs;
use std::path::Path;

const SCRIPT_PRIORITY: &[&str] = &["dev", "start", "serve", "develop", "debug", "preview"];

pub fn guess_port(script: &str) -> Option<u16> {
    let lower = script.to_lowercase();
    // 显式 --port N / -p N / PORT=N
    for marker in ["--port", "-p ", "port="] {
        if let Some(pos) = lower.find(marker) {
            let rest: String = lower[pos + marker.len()..].trim_start_matches([' ', '=']).chars().take(6).collect();
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(p) = digits.parse::<u16>() {
                return Some(p);
            }
        }
    }
    if lower.contains("vite") {
        return Some(5173);
    }
    if lower.contains("next") || lower.contains("react-scripts") || lower.contains("nuxt") {
        return Some(3000);
    }
    if lower.contains("ng serve") || lower.contains("angular") {
        return Some(4200);
    }
    None
}

fn npm_entries(dir: &Path) -> Vec<ServiceDef> {
    let path = dir.join("package.json");
    let Ok(text) = fs::read_to_string(&path) else { return Vec::new() };
    let Ok(json) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    let Some(scripts) = json.get("scripts").and_then(|s| s.as_object()) else { return Vec::new() };
    let mut out = Vec::new();
    for name in SCRIPT_PRIORITY {
        if let Some(cmd) = scripts.get(*name).and_then(|v| v.as_str()) {
            out.push(ServiceDef {
                id: name.to_string(),
                kind: "command".into(),
                name: Some(name.to_string()),
                cmd: Some(format!("npm run {name}")),
                port: guess_port(cmd),
                ready_regex: None,
                ..Default::default()
            });
        }
    }
    if out.is_empty() {
        if let Some(cmd) = scripts.get("dev").and_then(|v| v.as_str()) {
            out.push(ServiceDef {
                id: "dev".into(),
                kind: "command".into(),
                name: Some("dev".into()),
                cmd: Some("npm run dev".into()),
                port: guess_port(cmd),
                ready_regex: None,
                ..Default::default()
            });
        }
    }
    out
}

fn shell_entries(dir: &Path) -> Vec<ServiceDef> {
    let scripts_dir = dir.join("scripts");
    if !scripts_dir.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(&scripts_dir) else { return Vec::new() };
    let mut names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    names.sort();
    for file in names {
        let lower = file.to_lowercase();
        let stem = lower.split('.').next().unwrap_or("").to_string();
        let looks_dev = ["dev", "start", "serve", "run"].iter().any(|p| stem.starts_with(p));
        if !looks_dev {
            continue;
        }
        if lower.ends_with(".sh") {
            let port = fs::read_to_string(scripts_dir.join(&file))
                .ok()
                .and_then(|text| guess_port(&text).or_else(|| first_port_literal(&text)));
            out.push(ServiceDef {
                id: format!("sh-{stem}"),
                kind: "command".into(),
                name: Some(stem.clone()),
                cmd: Some(format!("bash scripts/{file}")),
                port,
                shell: Some("bash".into()),
                ready_regex: None,
                ..Default::default()
            });
        } else if lower.ends_with(".py") {
            let port = fs::read_to_string(scripts_dir.join(&file)).ok().and_then(|text| first_port_literal(&text)).or(Some(8766));
            out.push(ServiceDef {
                id: format!("py-{stem}"),
                kind: "command".into(),
                name: Some(format!("{stem}（python）")),
                cmd: Some(format!("python scripts/{file}")),
                port,
                shell: Some("cmd".into()),
                ready_regex: Some("Serving|http://127.0.0.1".into()),
                ..Default::default()
            });
        }
    }
    out
}

fn first_port_literal(text: &str) -> Option<u16> {
    for line in text.lines() {
        if let Some(idx) = line.find("DEFAULT_PORT") {
            let digits: String = line[idx..].chars().filter(|c| c.is_ascii_digit()).take(5).collect();
            if let Ok(p) = digits.parse::<u16>() {
                return Some(p);
            }
        }
    }
    let lower = text.to_lowercase();
    for marker in ["--port", "-p ", "port="] {
        if let Some(pos) = lower.find(marker) {
            let digits: String = lower[pos + marker.len()..].trim_start_matches([' ', '=']).chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(p) = digits.parse::<u16>() {
                return Some(p);
            }
        }
    }
    None
}

pub fn build_devdeck_file(dir: &Path) -> Result<DevdeckFile, String> {
    if dir.join("devdeck.json").is_file() {
        return Err("这个项目已经有 devdeck.json，不覆盖".into());
    }
    let mut services = npm_entries(dir);
    services.extend(shell_entries(dir));
    if services.is_empty() {
        return Err("没找到可注册的脚本（package.json 里没有 dev/start/serve，scripts/ 下也没有 .sh/.py）".into());
    }
    let name = dir.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "项目".into());
    let project = fs::read_to_string(dir.join("package.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
        .unwrap_or(name);
    Ok(DevdeckFile { version: Some(1), project: Some(project), services })
}

/// 只扫描、不写盘：「新增项目」先让用户看清单、勾选要注册的服务。
pub fn preview_project(dir: &Path) -> Result<crate::model::ImportPreview, String> {
    let file = build_devdeck_file(dir)?;
    let project = file.project.unwrap_or_else(|| {
        dir.file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "项目".into())
    });
    Ok(crate::model::ImportPreview { project, services: file.services })
}

/// 写 devdeck.json；`ids` 为空表示全收（老行为），否则只收勾选的服务。
pub fn import_project_with(dir: &Path, ids: &[String]) -> crate::model::ImportResult {
    match build_devdeck_file(dir) {
        Ok(mut file) => {
            if !ids.is_empty() {
                file.services.retain(|svc| ids.iter().any(|id| id == &svc.id));
            }
            if file.services.is_empty() {
                return crate::model::ImportResult {
                    ok: false,
                    written: None,
                    services: None,
                    error: Some("至少要选一个服务".into()),
                };
            }
            let target = dir.join("devdeck.json");
            match crate::config::write_json(&target, &file) {
                Ok(()) => crate::model::ImportResult {
                    ok: true,
                    written: Some(target.to_string_lossy().to_string()),
                    services: Some(file.services.len()),
                    error: None,
                },
                Err(e) => crate::model::ImportResult { ok: false, written: None, services: None, error: Some(e.to_string()) },
            }
        }
        Err(error) => crate::model::ImportResult { ok: false, written: None, services: None, error: Some(error) },
    }
}

pub fn import_project(dir: &Path) -> crate::model::ImportResult {
    import_project_with(dir, &[])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(tag: &str) -> std::path::PathBuf {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("devdeck-import-{tag}-{n}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn guesses_ports_from_commands() {
        assert_eq!(guess_port("vite --host"), Some(5173));
        assert_eq!(guess_port("next dev"), Some(3000));
        assert_eq!(guess_port("vite --port 5174"), Some(5174));
        assert_eq!(guess_port("PORT=4000 node server.js"), Some(4000));
        assert_eq!(guess_port("echo hi"), None);
    }

    #[test]
    fn builds_from_package_scripts() {
        let dir = tmp("npm");
        let mut f = fs::File::create(dir.join("package.json")).unwrap();
        f.write_all(br#"{"name":"demo-app","scripts":{"build":"tsc","dev":"vite","start":"node server.js"}}"#).unwrap();
        let file = build_devdeck_file(&dir).unwrap();
        assert_eq!(file.version, Some(1));
        assert_eq!(file.project.as_deref(), Some("demo-app"));
        let ids: Vec<&str> = file.services.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["dev", "start"]);
        assert_eq!(file.services[0].port, Some(5173));
        assert_eq!(file.services[0].kind, "command");
    }

    #[test]
    fn detects_shell_and_python_scripts() {
        let dir = tmp("scripts");
        fs::create_dir_all(dir.join("scripts")).unwrap();
        let mut sh = fs::File::create(dir.join("scripts/dev.sh")).unwrap();
        sh.write_all(b"#!/bin/bash\nPORT=3340\necho start\n").unwrap();
        let mut py = fs::File::create(dir.join("scripts/serve_docs.py")).unwrap();
        py.write_all(b"DEFAULT_PORT = 8766\nprint('Serving')\n").unwrap();
        let file = build_devdeck_file(&dir).unwrap();
        let sh_svc = file.services.iter().find(|s| s.id == "sh-dev").expect("sh service");
        assert_eq!(sh_svc.shell.as_deref(), Some("bash"));
        assert_eq!(sh_svc.cmd.as_deref(), Some("bash scripts/dev.sh"));
        let py_svc = file.services.iter().find(|s| s.id == "py-serve_docs").expect("py service");
        assert_eq!(py_svc.port, Some(8766));
        assert_eq!(py_svc.shell.as_deref(), Some("cmd"));
    }

    #[test]
    fn previews_without_writing() {
        let dir = tmp("preview");
        fs::write(dir.join("package.json"), r#"{"name":"p","scripts":{"dev":"vite","start":"node x.js"}}"#).unwrap();
        let preview = preview_project(&dir).unwrap();
        assert_eq!(preview.project, "p");
        assert_eq!(preview.services.len(), 2);
        assert!(!dir.join("devdeck.json").exists(), "预览不能落盘");
    }

    #[test]
    fn imports_only_selected_services() {
        let dir = tmp("pick");
        fs::write(dir.join("package.json"), r#"{"name":"pick","scripts":{"dev":"vite","start":"node server.js"}}"#).unwrap();
        let res = import_project_with(&dir, &["dev".to_string()]);
        assert!(res.ok);
        assert_eq!(res.services, Some(1));
        let text = fs::read_to_string(dir.join("devdeck.json")).unwrap();
        assert!(text.contains("\"id\": \"dev\""));
        assert!(!text.contains("\"start\""));
        let other = tmp("pick-empty");
        fs::write(other.join("package.json"), r#"{"name":"pick","scripts":{"dev":"vite"}}"#).unwrap();
        let empty = import_project_with(&other, &["nope".to_string()]);
        assert!(!empty.ok);
        assert!(empty.error.unwrap().contains("至少要选一个"));
        assert!(!other.join("devdeck.json").exists(), "一个都没选就不能写文件");
    }

    #[test]
    fn refuses_to_overwrite() {
        let dir = tmp("exists");
        fs::write(dir.join("devdeck.json"), "{}").unwrap();
        assert!(build_devdeck_file(&dir).unwrap_err().contains("已经有 devdeck.json"));
    }

    #[test]
    fn reports_when_nothing_to_register() {
        let dir = tmp("empty");
        assert!(build_devdeck_file(&dir).unwrap_err().contains("没找到可注册的脚本"));
    }

    #[test]
    fn imports_and_writes_file() {
        let dir = tmp("write");
        fs::write(dir.join("package.json"), r#"{"name":"x","scripts":{"dev":"vite"}}"#).unwrap();
        let res = import_project(&dir);
        assert!(res.ok);
        assert_eq!(res.services, Some(1));
        let written = std::path::PathBuf::from(res.written.unwrap());
        assert!(written.is_file());
        let text = fs::read_to_string(&written).unwrap();
        assert!(text.contains("\"dev\""));
    }
}
