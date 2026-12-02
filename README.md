# DevDeck

<p>
  <a href="https://github.com/yekz/devdeck/actions/workflows/test.yml"><img src="https://github.com/yekz/devdeck/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/devdeck/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/devdeck" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
</p>

> 一个常驻托盘的开发工作台：把散落在多个项目里的后台服务、端口和日志收进一处；
> 把 WorkBuddy / Trae / Qoder 等 AI 工具不断堆积的日志缓存按规则清理；
> 并通过 MCP 把这些能力交给 Agent——让 AI 直接帮你管理服务，而不是来回点面板。

## 导航

- [解决什么问题](#解决什么问题) · [核心能力](#核心能力) · [MCP：让 Agent 管理服务](#mcp---让-agent-管理服务)
- [截图](#截图) · [下载](#下载) · [让 AI 帮你适配](#让-ai-帮你适配) · [工作原理](#工作原理)
- [开发](#开发) · [贡献](#贡献) · [相关仓库](#相关仓库) · [License](#license)

## 解决什么问题

**开发机的两个现实问题，一个面板一起解决：**

**1. 服务散落，状态不可见。** 前端 dev server、后台 Worker、本地数据库容器……每个项目都有自己的启动命令、端口和日志窗口。切换项目就要翻终端、记端口、找日志。DevDeck 通过每个仓库里的 `devdeck.json`，把这些服务统一注册到一个托盘面板：一眼看到谁在跑、监听哪个端口、日志在刷什么，支持按项目分组、启停、搜索、开机自启和异常自动拉起。

**2. AI 工具在悄悄吃满硬盘。** WorkBuddy、Trae、Qoder、Codex 等 harness 会持续写入会话日志、运行缓存和更新包；几个月就能积累几十 GB。真正难的不是删除，而是判断边界：状态库、浏览器 Local Storage、受保护目录和仍在保留窗口内的文件不能碰。DevDeck 的清理模块按声明路径和白名单扫描，先 dry-run 看清楚再执行，规则在程序外部，改完即生效。

## 核心能力

- **服务总览**：按项目聚合命令、脚本与容器服务；端口、CPU / 内存、运行状态一屏可见。
- **日志双视图**：选中服务的 stdout/stderr 与 DevDeck 自身动作日志分开，毫秒时间戳，可一键清空。
- **端口治理**：占用检测、占用者识别、系统保留端口段识别，提供「强启」处理外部占用。
- **Podman 集成**：Windows 走 WSL rootful，macOS 走 Podman machine，容器当作普通服务启停。
- **自启与自愈**：服务级「开机拉起 / 挂掉重启」开关，进程组管理保证 npm → node → vite 整链干净退出。
- **清理体积地图**：按 harness 排布可释放空间，点一块看明细；保留窗口、确认项、跳过项一目了然。
- **安全边界**：只按声明路径清理，状态库 / LevelDB / 受保护目录整棵保留，`keep` 优先，单文件失败不中断。
- **跨平台**：Windows 任务栏托盘、macOS 菜单栏图标，明暗主题跟随系统；Tauri 2 + Rust / React 19 + Vite。

## MCP - 让 Agent 管理服务

**这是 DevDeck 最实用的能力。** 面板之外，DevDeck 在本机 `127.0.0.1:49280` 提供受 token 保护的控制 API，并附带一个 MCP server 作为瘦客户端。把 Claude Code、Cline 或其它 MCP 客户端接上之后，Agent 可以直接：

- 查看服务总览、启动 / 停止 / 重启服务；
- 读取服务输出和 DevDeck 日志；
- 触发重新扫描、打开面板、读写设置；
- 用自然语言完成「把前端和 MySQL 起起来，看看日志有没有报错」这类编排。

Claude Code 一行接入（macOS 示例）：

```bash
claude mcp add devdeck -- node "/Applications/DevDeck.app/Contents/MacOS/../Resources/resources/mcp/server.cjs"
```

其它 MCP 客户端（JSON）：

```json
{
  "mcpServers": {
    "devdeck": { "command": "node", "args": ["/Applications/DevDeck.app/Contents/MacOS/../Resources/resources/mcp/server.cjs"] }
  }
}
```

Windows 上替换成 `%LOCALAPPDATA%\DevDeck\resources\mcp\server.cjs`。可用的工具：`devdeck_overview`（总览）、`devdeck_start` / `devdeck_stop` / `devdeck_restart`（启停）、`devdeck_logs`（日志）、`devdeck_refresh`（重扫）、`devdeck_open_panel`（面板）、`devdeck_config`（读写设置）。控制文件在 `%APPDATA%\DevDeck\control.json`（macOS 为 `~/Library/Application Support/DevDeck/control.json`），不用 MCP 时也可直接 curl 这个 API。

## 截图

<table>
<tr>
<td><img src="docs/screenshot-panel.png" alt="服务面板" width="520"><br>服务面板：多项目后台服务、端口与状态一屏可见</td>
</tr>
<tr>
<td><img src="docs/screenshot-log.png" alt="日志" width="520"><br>右侧日志：服务输出与 DevDeck 动作日志双页签</td>
</tr>
<tr>
<td><img src="docs/screenshot-settings.png" alt="设置" width="520"><br>设置：主题、快捷键、自启、自愈</td>
</tr>
</table>

## 下载

正式安装包在 [GitHub Releases](https://github.com/yekz/devdeck/releases/latest)：

- **Windows**：`DevDeck_<版本>_x64-setup.exe`（NSIS 中文安装向导）
- **macOS**：`DevDeck_<版本>_aarch64.dmg`（Apple Silicon；Intel 机器请从源码构建）

安装包未做代码签名：Windows 首次运行会过 SmartScreen，macOS 首次打开需右键 → 打开，或在「系统设置 → 隐私与安全性」放行。

## 让 AI 帮你适配

每台机器的项目和软件都不一样。DevDeck 不要求你照文档逐条填写——把规则交给 AI，让它扫描你的机器并生成配置：

1. 把以下材料交给你的 Agent：本 README、`examples/demo/devdeck.json`、[docs/harness-cleanup.md](docs/harness-cleanup.md) 与 `scripts/harness-cleanup/harness-rules.json`。
2. 让 Agent 扫描本机：项目目录里的 `package.json` / `scripts/*.sh` / `*.py`，以及常见 harness 的安装与缓存路径。
3. 让 Agent 生成适合你的各项目 `devdeck.json` 与清理规则增补（含 `probes`、`entries`、`keep`、`risk: confirm`）。
4. 你审核后放进对应仓库与用户脚本目录；回到面板点「刷新项目」与「重新扫描」，确认无误后再清理。

配置是真源：加一个服务、改一条清理路径，都不需要重新打包程序。

## 工作原理

### 服务注册

每个项目仓库里放一个 `devdeck.json`，声明服务 id、类型（`command` / `podman` / `batch`）、命令或容器、工作目录、端口与就绪判据。DevDeck 扫描配置的根目录统一纳管。声明了 `url` 的服务以 HTTP 应答为就绪，需要 Host 头或认证的服务改用 `readyRegex` 或端口判据。批量服务整组启停，成员仍可单独操作。

### 清理规则

规则按 harness 分组，每条声明 `probes`（证明是否安装）、`entries`（清什么、怎么清）与 `keep` / `risk`。`mode` 支持 `entries` / `files` / `cache` / `cache-scan` / `logs-scan` / `updater-scan` / `temp`；路径使用 `{home}/{appdata}/{localappdata}/{caches}/{logs}/{temp}/{programdata}` 令牌，同一份规则跨 Windows 与 macOS 生效。完整规格见 [docs/harness-cleanup.md](docs/harness-cleanup.md)。

## 开发

需要 Node 20+、Rust stable、系统 WebView（Win11 自带 WebView2；macOS 自带 WKWebView）。Windows 还需 VS 2022 BuildTools 的 C++ 工具链；macOS 装 Xcode Command Line Tools。

```bash
npm install
npm run dev        # tauri dev：自动起 vite(:5273) 再编 Rust
npm run build      # Windows → NSIS；macOS → .app + .dmg
npm run typecheck  # 前端 TS 类型检查
npm test           # JS 回归 + Rust 单测
npm run mcp        # 只重建 MCP server
```

**发版**：维护者推送 `v<version>` tag（与 `package.json` 版本一致）触发 GitHub Actions；Windows 与 macOS 在同一次 run 内打包，汇总后上传到同一个 GitHub Release。CI 使用仓库自带的 `GITHUB_TOKEN`，无需配置额外 Secret。

## 贡献

欢迎提 Issue 和 PR。提交前跑一遍 `npm run typecheck && npm test && npm run build:renderer`。新增清理规则请附本机 dry-run 数据与 `keep` 理由，避免误删。

## 相关仓库

- [DSH Pocket](https://github.com/yekz/dsh-pocket-app) — 手机 / 桌面原生会话客户端，本项目的发版流程参考了它。
- [DeepSeek Harness](https://github.com/DeepSeek-AI/DeepSeek-Harness) — 本面板主要服务的 AI coding harness。

## 遇到问题

- 「DevDeck 日志」页签记录了扫描、启停、探活、端口冲突与清理结果，排查先看这里。
- 服务起不来先看端口是否被外部进程占用；面板会显示占用者并提供「强启」。
- 清理后空间没释放？检查是否落在保留窗口内、被 `keep` 保护，或标了 `risk: confirm` 未确认。

## License

GPL-2.0-only，详见 [LICENSE](LICENSE)。

仓库：<https://github.com/yekz/devdeck>