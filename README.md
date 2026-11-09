# DevDeck

Windows 右下角托盘常驻的开发服务面板：一个图标，点开就能看见 Podman 容器、MySQL、各个项目的 `npm run dev` / `bash scripts/dev.sh`，随手启停、看日志。每个项目在自己仓库里放一个 `devdeck.json` 就把常用脚本注册进来。

设计稿在 `design/design-demos/dir-4-final.html`，明暗两套配色跟随 Windows 主题，点某一行会在右侧展开 324px 的日志面板。

![面板](docs/screenshot-panel.png)

## 使用

```bash
npm install          # 首次
npm run dev          # 开发（vite + electron，改动自动重启）
npm run build        # 只编译
npm start            # 跑编译产物
npm test             # 单元测试
npm run dist         # 打 Windows 安装包（release/DevDeck-x.y.z-setup.exe）
```

安装后开机自启、常驻托盘。左键点图标开面板，右键出菜单（打开面板 / 刷新 / 设置 / 退出）。

### 键盘

| 键 | 作用 |
| --- | --- |
| ↑ ↓ | 选中上下一个服务 |
| Enter | 启动 / 停止选中服务 |
| R | 重启 |
| A | 切换「启动 DevDeck 时自动拉起」 |
| L | 展开 / 收起右侧日志 |
| Esc | 关面板 |

### 行内四列

名称 · 端口 · 状态 · `自`（自启开关） · 启停按钮。双击名称：有 URL 就用浏览器打开，否则在资源管理器里定位项目。

## 项目注册：`devdeck.json`

放在项目根目录，DevDeck 按设置的扫描根目录（默认 `%USERPROFILE%\projects` 一类，可在设置里加）向下 2 层查找 `devdeck.json`。

```json
{
  "version": 1,
  "project": "我的项目",
  "services": [
    {
      "id": "dev",
      "name": "开发服务器",
      "type": "command",
      "cmd": "npm run dev",
      "port": 5173,
      "url": "http://127.0.0.1:5173",
      "autoStart": true
    },
    {
      "id": "docs",
      "name": "文档站",
      "type": "command",
      "cmd": "bash scripts/serve_docs.sh",
      "shell": "bash",
      "port": 8766,
      "subtitle": "Git Bash 里跑的脚本"
    },
    {
      "id": "mysql",
      "name": "MySQL 8.0",
      "type": "podman",
      "container": "mysql80",
      "port": 3306
    }
  ]
}
```

字段：

| 字段 | 说明 |
| --- | --- |
| `version` | 固定 `1` |
| `project` | 分组名，缺省用目录名 |
| `services[].id` | 服务标识，`[a-zA-Z0-9_-]{1,40}`，同一文件内唯一 |
| `services[].name` | 显示名 |
| `services[].type` | `command` / `port` / `podman` |
| `services[].cmd` | `type=command` 必填；`cmd.exe /d /s /c` 执行 |
| `services[].shell` | `cmd`（默认）或 `bash`（Git Bash，跑 `.sh` 用） |
| `services[].cwd` | 相对项目根的工作目录 |
| `services[].port` | 就绪判定与展示；端口探测通过才算 running |
| `services[].url` | 双击行打开的地址 |
| `services[].readyRegex` | 没有端口时，用日志正则判定就绪，如 `"Listening on"` |
| `services[].container` | `type=podman` 必填，容器名 |
| `services[].subtitle` | 第二行小字 |
| `services[].autoStart` | 启动 DevDeck 时是否自动拉起（面板里可覆盖） |

改完保存即生效（文件监听，300ms 去抖）。也可以点面板底部「新增项目」选一个目录，DevDeck 会读 `package.json` 的 `scripts`（以及 `scripts/dev.sh`、`scripts/serve_docs.py`）自动生成 `devdeck.json`。

## 自动启动

- 总开关：设置 → 启动时自动拉起 → 启用自动启动。
- 单个服务：行里的 `自` 按钮（或键 `A`），也可以在设置页列表里勾。开关写进 `%APPDATA%\DevDeck\config.json` 的 `autoStart`，按服务 id 覆盖项目里的 `autoStart`。
- 只在 DevDeck 启动时执行一次，之后新发现的项目不会自动弹起来。

## Podman

容器在 WSL 里也没关系：DevDeck 用 `wsl.exe -d <发行版> -u root -e podman ...` 调 CLI，只解析 stdout（`wsl.exe` 会往 stderr 写 “Failed to translate” 噪音）。

- 设置里可改 WSL 发行版、是否 rootful。
- 在 `devdeck.json` 里声明过的容器归到项目分组；没声明的进「Podman（未注册）」，一样能启停。
- 5 秒超时、单并发；连续失败 2 次后退避 120 秒。

## MCP / 给 AI 用

DevDeck 运行时会开一个只监听 `127.0.0.1` 的控制 API（随机端口 + token，写在 `%APPDATA%\DevDeck\control.json`），并把一个 stdio MCP server 放在安装目录的 `resources/mcp/server.cjs`。接入后可以直接让 AI 查状态、启停服务、读日志。

### Claude Code / 任何支持 MCP 的客户端

```bash
# 安装目录（默认）
node "%LOCALAPPDATA%\Programs\DevDeck\resources\mcp\server.cjs"
```

Claude Code：

```bash
claude mcp add devdeck -- node "%LOCALAPPDATA%\Programs\DevDeck\resources\mcp\server.cjs"
```

通用 JSON 配置：

```json
{
  "mcpServers": {
    "devdeck": {
      "command": "node",
      "args": ["C:/Users/你/AppData/Local/Programs/DevDeck/resources/mcp/server.cjs"]
    }
  }
}
```

开发态可以直接跑 `node dist/mcp/server.cjs`。MCP server 发现 DevDeck 没在跑会自己把 GUI 拉起来（`--hidden`），最多等 9 秒。

### 工具

| 工具 | 作用 |
| --- | --- |
| `devdeck_overview` | 所有项目、服务、状态、端口、Podman 概况 |
| `devdeck_start` / `devdeck_stop` / `devdeck_restart` | 按 id 或名字启停某个服务 |
| `devdeck_logs` | 读某个服务最近 N 行日志 |
| `devdeck_refresh` | 重新扫描项目 |
| `devdeck_open_panel` | 把面板弹出来给人看 |
| `devdeck_config` | 读写设置（扫描根、Podman、自动启动开关） |

## 数据落在哪

| 文件 | 内容 |
| --- | --- |
| `%APPDATA%\DevDeck\config.json` | 扫描根、扫描深度、Podman、界面、自动启动开关 |
| `%APPDATA%\DevDeck\runtimes.json` | 各服务上次启动的 pid / 端口，重启后用来认领自己的进程 |
| `%APPDATA%\DevDeck\control.json` | 控制 API 的端口与 token（退出时删除） |

## 状态与边界

- 状态：`stopped` / `starting` / `running` / `stopping` / `error` / `unavailable`。
- 自己起的进程能被停止（`taskkill /T /F` 杀整棵树）；**外部进程只读**：端口被别人占用时显示 `—`，不去杀。
- 退出 DevDeck 默认不杀服务（设置里可改「退出时停止所有命令」）。
- 端口被外部占用时启动按钮禁用，避免撞端口。

## 开发备忘

- `npm run dev` 会先把 `dist` 复制到 `.scratch/dev-run/` 再起 Electron。原因：直接拿仓库根目录当 app 目录时，Chromium 会在 `app.whenReady()` 阶段静默崩溃（退出码 `-2147483645`，`0x80000003`），换目录即正常。
- 环境里若预设了 `ELECTRON_RUN_AS_NODE=1`，Electron 会以 node 身份启动并报 `requestSingleInstanceLock` 不存在；dev 脚本已自动剔除该变量。
- 目录结构：

```
src/
  main/       主进程：registry（状态机）/ drivers/podman / discovery / control / window / tray / importer
  preload/    contextBridge 暴露 window.devdeck
  renderer/   React 面板（明暗双主题、右侧日志）
  shared/     types / zod schema / IPC 通道
  mcp/        stdio MCP server（瘦客户端，转发给控制 API）
scripts/      build.mjs / dev.mjs / icons.mjs
examples/demo 示例项目（devdeck.json + 两个长跑脚本）
docs/superpowers/specs 设计文档
```

## License

MIT
