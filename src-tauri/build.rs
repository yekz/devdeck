fn main() {
    // 自定义 Windows manifest：保留 tauri-build 默认的 Common-Controls v6，
    // 额外声明 longPathAware，让进程能吃下超过 MAX_PATH(260) 的项目路径。
    // 只在 Windows 上给，其他平台走默认（tauri-build 那边会忽略）。
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("windows-app-manifest.xml"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("tauri-build 失败");
}
