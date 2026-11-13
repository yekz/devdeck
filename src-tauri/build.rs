//! 构建脚本：在 tauri-build 把自定义 manifest 嵌进 exe 之前先自检。
//!
//! 为什么需要这道守卫：manifest 出问题时 `cargo check` / `cargo build` 全绿，
//! 只有真正启动二进制（`cargo test --bin devdeck`）才暴露，而且报的是
//! `os error 14001`（并行配置不正确）这种完全指不到 manifest 的消息。
//! 之前就踩过两次，见 windows-app-manifest.xml 里的注释。

const MANIFEST: &str = include_str!("windows-app-manifest.xml");

fn main() {
    verify_manifest(MANIFEST);

    // 自定义 Windows manifest：保留 tauri-build 默认的 Common-Controls v6，
    // 额外声明 longPathAware，让进程能吃下超过 MAX_PATH(260) 的项目路径。
    // 只在 Windows 上给，其他平台走默认（tauri-build 那边会忽略）。
    let windows = tauri_build::WindowsAttributes::new().app_manifest(MANIFEST);
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("tauri-build 失败");
}

/// 把「只能靠启动二进制才发现」的 manifest 错误提前成构建失败。
/// 检查项对应两个真实踩过的坑 + 两个刻意的保留项，缺一即 panic。
fn verify_manifest(s: &str) {
    // 1) 非 ASCII：manifest 资源常被按 ANSI 处理，注释里混进中文可能让 XML
    //    解析器整份拒绝，静默丢掉 longPathAware（不报任何错）。
    assert!(
        s.bytes().all(|b| b < 128),
        "windows-app-manifest.xml 必须保持纯 ASCII：非 ASCII 注释可能让 SxS 解析器拒绝整份 manifest"
    );

    // 2) 根级 <assemblyIdentity>：只检查「有没有 assemblyIdentity」不够，因为
    //    <dependency> 里还有一个。得确认根标签之后、<dependency> 之前有它。
    //    少了这一个 → SxS 拒绝整份 manifest → 程序起不来（os error 14001）。
    let head_end = s
        .find("<dependency")
        .or_else(|| s.find("<application"))
        .unwrap_or_else(|| panic!("windows-app-manifest.xml 里既没有 <dependency> 也没有 <application>"));
    let head = &s[..head_end];
    assert!(
        head.contains("<assemblyIdentity") && head.contains("type=\"win32\""),
        "windows-app-manifest.xml 缺少根级 <assemblyIdentity type=\"win32\" .../>：\
         没有它 exe 会以 os error 14001 拒绝启动（tauri-build 默认的 manifest 里有，别照抄漏掉）"
    );

    // 3) 保留 tauri-build 默认的 Common-Controls v6（去掉会让 WebView2 / 原生控件退回 Win95 外观）。
    assert!(
        s.contains("Microsoft.Windows.Common-Controls") && s.contains("6.0.0.0"),
        "windows-app-manifest.xml 丢了 Common-Controls v6 依赖"
    );

    // 4) 这正是我们自定义 manifest 的目的。
    assert!(
        s.contains("<longPathAware") && s.contains(">true</longPathAware>"),
        "windows-app-manifest.xml 丢了 longPathAware=true"
    );

    // 改这个文件要能触发重新构建，否则守卫检查的是上一版内容。
    println!("cargo:rerun-if-changed=windows-app-manifest.xml");
}
