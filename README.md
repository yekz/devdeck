# DevDeck

<p>
  <a href="https://github.com/yekz/devdeck/actions/workflows/test.yml"><img src="https://github.com/yekz/devdeck/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/devdeck/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/devdeck" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
</p>

常驻托盘的开发服务面板：一个图标，点开就能看见 Podman 容器、MySQL、各个项目的 `npm run dev` / `bash scripts/dev.sh`，随手启停、看日志。每个项目在自己仓库里放一个 `devdeck.json` 就把常用脚本注册进来。

- **Windows**：任务栏右下角的托盘图标；
- **macOS**：菜单栏图标，不占 Dock、不进 Cmd-Tab。

外壳是 **Tauri 2 + Rust**（Windows 用系统自带的 WebView2，macOS 用 WKWebView），界面是 React 19 + Vite。前端在 `src/renderer/`，后端全在 Rust：扫描、状态机、进程树管理、Podman（Windows 走 WSL，macOS 走 Podman machine）、日志缓冲、控制 API。

面板是一扇普通桌面窗口：无边框、拖标题条移动、拉边角缩放，最小 720×480（宽低于 820 时选中服务会自动加宽到 860），默认 880×640；位置和大小记在 `window.json` 里，下次开在原处。明暗跟随系统。macOS 上面板默认贴在菜单栏图标下方，多显示器时按所在屏幕的坐标摆。

![面板](docs/screenshot-panel.png)

## 下载

正式安装包在 [GitHub Releases](https://github.com/yekz/devdeck/releases/latest)：

- **Windows**：`DevDeck_<版本>_x64-setup.exe`（NSIS 中文安装向导）
- **macOS**：`DevDeck_<版本>_aarch64.dmg`（Apple Silicon；Intel 机器请从源码构建）

安装包未做代码签名：Windows 首次运行会过 SmartScreen（更多信息 → 仍要运行），macOS 首次打开需右键 → 打开，或在「系统设置 → 隐私与安全性」里放行。

## 安装 / 运行

### Windows

**正式版（1.0.0）**：`DevDeck_1.0.0_x64-setup.exe`，双击安装（中文向导，装到 `%LOCALAPPDATA%\DevDeck\`，不需要管理员），装完自动出现在托盘，也可以从开始菜单「DevDeck」启动。卸载走 `uninstall.exe` 或「应用和功能」。

装完的目录：
- 主程序 `%LOCALAPPDATA%\DevDeck\devdeck.exe`
- MCP server `%LOCALAPPDATA%\DevDeck\resources\mcp\server.cjs`

设置里可以勾「开机自启」；窗口大小、位置、折叠状态、快捷键都记在 `%APPDATA%\DevDeck\`。

### macOS

`npm run build` 产出 `src-tauri/target/release/bundle/dmg/DevDeck_1.0.0_aarch64.dmg`（Intel 机器是 `x64`）。打开 dmg，把 `DevDeck.app` 拖进「应用程序」。

没有开发者签名，第一次打开会被 Gatekeeper 拦一下：到「系统设置 → 隐私与安全性」点「仍要打开」，或者右键 App → 打开。

装完的位置：
- App：`/Applications/DevDeck.app`（可执行文件 `Contents/MacOS/devdeck`）
- MCP server：`Contents/Resources/resources/mcp/server.cjs`

面板不占 Dock：图标常驻菜单栏，左键开合，右键出菜单。退出走托盘菜单「退出 DevDeck」（Accessory 应用没有 Cmd+Q）。数据在 `~/Library/Application Support/DevDeck/`。

### 从源码跑（Windows / macOS 通用）

需要 Node 20+、Rust stable、系统 WebView（Win11 自带 WebView2；macOS 自带 WKWebView）。Windows 还要 VS 2022 BuildTools 的 C++ 工具链；macOS 装 Xcode Command Line Tools（`xcode-select --install`）。

```bash
npm install
npm run dev        # tauri dev：beforeDevCommand 自动起 vite(:5273)，再编 Rust
npm run build      # 出安装包：Windows → NSIS，macOS → .app + .dmg
npm run typecheck  # 前端 TS 类型检查
npm test           # 23 条 JS 回归用例（清理逻辑 + Windows 路径层）+ Rust 单测（cargo 不在 PATH 时自动走 cargo-check.bat）
npm run test:cleanup  # 只跑 JS 那批
npm run mcp        # 只重建 MCP server（predev/prebuild 也会自动跑）
```

产物：
- Windows：`src-tauri\target\release\bundle\nsis\`
- macOS：`src-tauri/target/release/bundle/macos/` 与 `bundle/dmg/`

## 面板怎么用

托盘图标（Windows 右下角 / macOS 菜单栏）**左键**开合面板，**右键**是菜单：打开面板 / 刷新项目 / 设置 / 退出 DevDeck。窗口抬头右侧的 `✕` 只是收起（等同 `Esc`），进程还在托盘里。

界面是左右两栏：左栏固定 424px 的服务列表，右边是日志栏。日志栏有两个页签：**服务输出**（选中服务的 stdout/stderr，跟着最新一行滚）和 **DevDeck 日志**（DevDeck 自己干了什么：扫描结果、启动/停止的 pid 与命令、就绪与超时、异常退出与自动重启、端口冲突、podman 报错、控制 API 请求、快捷键注册结果；带毫秒时间戳，可一键清空）。没选中服务时默认停在 DevDeck 日志。行内依次是名字（有 URL 的挂一条可点的链接）、端口和 CPU/内存、`自`（启动 DevDeck 时自动拉起）、`重`（挂掉自动重启）、启停按钮；列表底部有图例「自 自启 · 重 自愈」。双击行：有 URL 就在浏览器打开，否则在资源管理器里定位项目。

列表顶上有个搜索框（`/` 聚焦，按服务名、项目名、端口过滤，`Esc` 清空）；点左上角的大数字可以切成「只看正在运行」；分组抬头可点击折叠，右侧是 `－` / `＋`，计数不含「全量」批量行。

「全量」这种批量行按钮是 `▶ 全部` / `■ 全部`，它的成员缩进挂在下面，**成员仍然可以单独启停**。端口被外部进程占着时，按钮会变成 `▶ 强启`。

### 快捷键

| 键 | 作用 |
| --- | --- |
| `↑` `↓` | 选中上一个 / 下一个服务（到头发回） |
| `Enter` | 启动 / 停止选中服务 |
| `R` | 重启（`command` / `podman`；批量行不单独重启） |
| `A` | 切「启动 DevDeck 时自动拉起」 |
| `Z` | 切「挂掉自动重启」 |
| `L` | 展开 / 收起右侧日志（取消选中服务） |
| `J` | 在「服务输出」和「DevDeck 日志」之间切换 |
| `/` | 跳到搜索框 |
| `Esc` | 逐层退：设置 → 面板 → 清搜索词 → 取消选中 → 收起窗口 |
| `Alt+Shift+D` | 全局开合面板（macOS 上 Alt 就是 Option；设置 → 全局快捷键：点一下方框，直接按下想要的组合键；`Esc` 取消，只按修饰键不算） |
| `Cmd+1` / `Cmd+2` / `Cmd+3` | 切到 服务 / 清理 / 设置（Windows 上是 `Ctrl+1/2/3`；设置 → 通用 → 视图切换快捷键可以改成任意组合，三个不能撞；这些是面板内的键，面板没开时不生效） |

## 定时探活

状态是「运行中」不代表服务还能用：进程可能还活着，socket 已经不应答了（`serve_docs.py` 就是先绑端口再编译文档的典型）。开着「设置 → 定时探活」时：

- 面板可见每 **5 秒**、收起后每 **20 秒**探一次已启动的服务；
- 有 `url` 的真的发一次 `GET`，读到 `HTTP/` 才算健康；只有 `port` 的探端口；`portCheck: "self"` 的只判进程；
- 连续 **3 次**没应答才算「假活」：行标红显示「无响应（进程还在）」；开了「挂掉自动重启」的直接杀掉重来。一次应答就清零，不会攒着旧错误。

## 项目注册：`devdeck.json`

放在项目根目录。DevDeck 按设置里的扫描根（默认 `%USERPROFILE%\projects`，以及存在的 `E:\projects` / `D:\projects` / `C:\projects`）向下 `scanDepth`（默认 2）层去找 `devdeck.json`。保存即生效，文件有监听。

```json
{
  "version": 1,
  "project": "我的项目",
  "services": [
    { "id": "all", "name": "全量", "type": "batch", "members": ["*"], "subtitle": "本项目的全部服务" },
    { "id": "web", "name": "前端", "type": "command", "cmd": "npm run dev", "port": 5173,
      "url": "http://127.0.0.1:5173", "autoStart": true, "autoRestart": true },
    { "id": "api", "name": "后端", "type": "command", "cmd": "node server/index.js", "port": 3001,
      "readyRegex": "listening on" },
    { "id": "docs", "name": "文档站", "type": "command", "cmd": "bash scripts/serve_docs.sh",
      "shell": "bash", "port": 8766, "subtitle": "Git Bash 里跑的脚本" },
    { "id": "legacy", "name": "旧脚本（自己管端口）", "type": "command", "cmd": "python tools/legacy.py",
      "port": 9000, "portCheck": "self" },
    { "id": "mysql", "name": "MySQL 8.0", "type": "podman", "container": "mysql80", "port": 3306 }
  ]
}
```

### 一个脚本带多个端口：`entries`

`scripts/dev.sh` 这类脚本一次拉起好几个进程（server 3340 + admin-web 5181），日志也只有一份。
**这时候别拆成两条服务**——拆了日志就没法分、重启行为也跟脚本自己的 `kill_stale` 打架。注册成一条，把端口列成筹码：

```json
{
  "id": "dev", "name": "dev.sh", "type": "command",
  "cmd": "bash scripts/dev.sh", "shell": "bash",
  "portCheck": "self",
  "entries": [
    { "port": 3340, "label": "server", "url": "http://127.0.0.1:3340" },
    { "port": 5181, "label": "admin",  "url": "http://localhost:5181" }
  ],
  "logFiles": ["scripts/tmp/*.log"]
}
```

界面上就是一张卡：标题行显示名称与 pid 列表，下面一排端口筹码（点哪个开哪个，绿点=该端口在听），
再下面三行滚动日志（脚本自己的 stdout + `logFiles` 里跟到的文件内容）。启动/停止只对这一条脚本生效。

- `entries[].url` 会按实际监听自动纠正：只有 `::1` 活着时，`127.0.0.1` 会被换成 `localhost`，避免点开是空页面。
- `ports`（数组）是 `entries` 的简写版，只要端口不要标签。

### 字段

| 字段 | 说明 |
| --- | --- |
| `version` | 必须 `1` |
| `project` | 分组名，缺省用目录名 |
| `id` | `[A-Za-z0-9_-]`，最长 40，同一文件内唯一 |
| `type` | `command` / `podman` / `port` / `service` / `batch` |
| `name` | 显示名，缺省用 `id` |
| `cmd` | `type=command` 必填；默认走系统 shell（Windows `cmd.exe /d /s /c`，macOS 登录 shell `$SHELL -lc`），`shell=bash` 时走 bash |
| `cwd` | 工作目录，相对项目根 |
| `shell` | 不写 = 系统默认；`bash` 跑 `.sh`；macOS 还认 `zsh` / `sh` / `fish` |
| `port` | 就绪判定与展示；端口被占时进 `blocked` |
| `url` | 双击行 / 点链接打开的地址 |
| `readyRegex` | 没有端口时，用日志正则判就绪，如 `"Listening on"` |
| `container` | `type=podman` 必填，容器名 |
| `subtitle` | 第二行小字 |
| `autoStart` | 启动 DevDeck 时自动拉起（面板里可覆盖） |
| `autoRestart` | 进程意外挂掉后自动重启 |
| `portCheck` | `devdeck`（默认）或 `self`，见下节 |
| `members` | `type=batch` 必填，成员 id 数组；写 `["*"]` 表示本项目全部非批量服务 |
| `entries` | `[{port,label,url}]`，一个脚本内的多个端口（见上一节） |
| `ports` | 端口数组简写，等价于只给 `entries` 的 `port` |
| `logFiles` | 需要跟随的文件，相对项目根，支持 `*`（如 `scripts/tmp/*.log`） |

`port` 和 `service` 是两种「只登记、不起进程」的保留类型（`service` 用来占位标注外部已在跑的东西），它们没有启停按钮、状态停在 `stopped`，当前版本不做探测。

**就绪判定**：`port` 能连通，或 `readyRegex` 命中输出；两个都没写的话，进程起来 3 秒后算 `running`。最长等 60 秒，还没就绪就置 `error`，detail 写「启动超时」。

改完保存即生效。也可以点面板底部「新增项目」选一个目录，DevDeck 会读 `package.json` 的 `scripts`（`dev`/`start`/`serve`/`develop`/`debug`/`preview`）和 `scripts/*.sh`、`scripts/*.py` 自动生成 `devdeck.json`（已有则拒绝覆盖）。

## 端口冲突与强启

`portCheck` 决定 DevDeck 管不管端口：

- `devdeck`（默认）：启动前先探端口。已经被占 → 状态置 `blocked`，detail 写「端口 5173 被 pid 1234 占用」，按钮变 `▶ 强启`。
- `self`：接入方脚本自己在退出时回收端口。DevDeck **不检查端口、不杀占用进程、也不拿端口判就绪**（只能靠 `readyRegex` 或起后 3 秒的宽限）。

点启动时如果端口被占，会弹一个窗，列出占着这个端口的**全部 pid**，确认「杀掉并重试启动」后走 `action = start-force`：把这些 pid 的整棵进程树杀掉，等端口释放（最多 3 秒），再正常启动。

不想让 DevDeck 动别人的进程，就给 `portCheck: "self"`；反过来，端口必须独占、又想让 DevDeck 帮着清场的，留默认值。

### 端口落在「系统保留区」里

Windows 上有一段端口会被系统**预先排除**，典型的来源是 Hyper-V、WSL2、Docker Desktop：

```powershell
netsh int ipv4 show excludedportrange protocol=tcp
```

落在这些区间里的端口，**任何程序 bind 都会失败**，报的是 `WSAEACCES(10013)` 而不是「已被占用」。这时候面板不会说「被 pid X 占用」，而是直接告诉你区间：

> 端口 50000 落在系统保留区 50000-50059 里（Hyper-V/WSL2/Docker 常见），这个段里的端口任何程序都绑不上，请换一个端口

这种情况**强启无效**——没有进程可杀。要么换端口，要么调整系统的动态端口范围后重启 WSL/Hyper-V。

### 声明了 url 但 HTTP 探不通

服务跑起来了、端口在听，但 `url` 一直探不到 `HTTP/` 应答（要 Host 头路由、要认证、或者只在自己解析得到的地址上应答），以前会一直等到 60 秒报「启动超时」。

现在有个 **12 秒宽限**：过了宽限期只要端口在听，就按「端口就绪（HTTP 未应答）」判定启动成功，同时在 `probe` 里注明 HTTP 没应答。这样既不静默假装健康，也不让用户干等一分钟。

## Podman（Windows：WSL rootful / macOS：Podman machine）

- **Windows**：容器在 WSL 里也一样管，DevDeck 调 `wsl.exe -d <发行版> -u root -e podman ...`，**只解析 stdout**（`wsl.exe` 会往 stderr 写 `Failed to translate` 之类的噪音，混进来会污染 JSON）。
- **macOS**：直接调用本机 `podman` CLI（`podman ps` / `start` / `stop` / `logs` / `stats`），PATH 自动补上 Homebrew。Podman 面板在 macOS 上**默认关闭**（它要先装二进制、再起一台虚拟机，不是人人都要）；设置 →「启用容器面板」打勾后，没装 podman 或虚拟机没起来才会提示「podman 不可用」，先跑一次 `podman machine start` 即可。

- 设置里可改 WSL 发行版、是否 rootful（这两项只在 Windows 显示）、是否启用 Podman、是否显示未注册的容器。
- 容器是「哪台机器都能用」的东西，所以**所有容器类服务都归最上面的「全局」分组**，不管写在哪个项目的 `devdeck.json` 里。没声明过的容器也进「全局」，标「未注册」，一样能启停。
- 轮询节奏：面板可见时 5 秒一次，收起后 30 秒一次；单并发、5 秒超时；连续失败 2 次退避 120 秒，并在面板顶部挂一条 `PODMAN` banner。

## 自动启动 / 自动重启

- **自动启动**：设置 →「启动 DevDeck 时自动拉起」是总开关；单个服务用行内 `自` 按钮（或键 `A`）。只在 DevDeck 启动时执行一次，之后新发现的项目不会自己弹起来。
- **自动重启**：行内 `重`（或键 `Z`）。进程意外退出时状态先回 `stopped`、detail 写「挂掉，正在自动重启」，下一拍再拉起来；手动停止不会触发。
- 两个开关在面板/设置里的覆盖值都按服务 id 写进 `config.json` 的 `autoStart` / `autoRestart`，优先级高于 `devdeck.json` 里的同名字段。

## MCP 接入

DevDeck 运行时开一个只监听 `127.0.0.1` 的控制 API（随机端口 + token，落在 `%APPDATA%\DevDeck\control.json`，macOS 在 `~/Library/Application Support/DevDeck/control.json`），安装包里带一个 stdio MCP server：Windows `resources\mcp\server.cjs`，macOS `DevDeck.app/Contents/Resources/resources/mcp/server.cjs`。

```bash
# Windows
claude mcp add devdeck -- node "%LOCALAPPDATA%\DevDeck\resources\mcp\server.cjs"
# macOS
claude mcp add devdeck -- node "/Applications/DevDeck.app/Contents/Resources/resources/mcp/server.cjs"
```

> 安装路径以 `control.json` 旁边那份为准：面板「设置 → MCP」里会显示实际路径，直接复制即可。早期版本装到 `%LOCALAPPDATA%\Programs\DevDeck\`，升级后旧目录可能残留，别照抄老文档。

通用 JSON 配置（Cursor / Codex / 别的客户端）：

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

开发态直接 `node dist/mcp/server.cjs`（先 `npm run mcp`）。MCP server 发现 DevDeck 没在跑，会自己 `--hidden` 拉起 GUI 并最多等 9 秒；找不到 exe 时可以用环境变量 `DEVDECK_EXE` 指路。

### 工具

| 工具 | 参数 | 作用 |
| --- | --- | --- |
| `devdeck_overview` | — | 所有项目、服务、状态、端口、id，先调这个 |
| `devdeck_start` | `id` | 启动（id 也可以是唯一的 name） |
| `devdeck_stop` | `id` | 停止（只有 DevDeck 起的才会被杀） |
| `devdeck_restart` | `id` | 先停后起 |
| `devdeck_logs` | `id`、`lines`（默认 200） | 读最近输出；进程内只缓冲 500 行 |
| `devdeck_refresh` | — | 重扫 `devdeck.json` |
| `devdeck_open_panel` | `id`（可选） | 把面板弹出来，可聚焦某个服务 |
| `devdeck_config` | `patch` | 读写设置，如 `{"scanRoots":["E:\\projects"]}` |

### 控制 API（脚本直接用）

token 走请求头 `x-devdeck-token`（也接受 `?token=`），路由：

| 方法 / 路径 | 说明 |
| --- | --- |
| `GET /v1/health` | 版本、pid，用来探活 |
| `GET /v1/status` | 整个 snapshot（分组、服务、设置、podman 状态） |
| `GET /v1/logs?id=&lines=` | 某服务的日志 |
| `GET\|POST /v1/config` | 读设置；写必须 `{"patch":{...}}`（嵌套合并，数组整体替换） |
| `POST /v1/act` | `{"id":"...","action":"start\|stop\|restart\|start-force"}` |
| `POST /v1/refresh` | 重扫项目 |
| `POST /v1/open` | `{"view":"panel"\|"settings","id":"可选"}` |
| `POST /v1/quit` | 退出 DevDeck |

## 数据落在哪

Windows 在 `%APPDATA%\DevDeck`，macOS 在 `~/Library/Application Support/DevDeck`，全部原子写（写 `.tmp` 再 rename）。

| 文件 | 内容 |
| --- | --- |
| `config.json` | 扫描根与深度、Podman、界面、全局快捷键、`autoStart` / `autoRestart` 覆盖值 |
| `runtimes.json` | 各服务上次启动的 pid / 端口，重启后用来认领自己的进程 |
| `control.json` | 控制 API 的 `port` / `token` / `pid` / `version` / `startedAt` |
| `window.json` | 上次窗口的位置和大小（`x` / `y` / `width` / `height`，物理像素） |

## 开发备忘

- **Windows：Rust 不在 PATH 里**：`%USERPROFILE%\.cargo\bin` 没进 PATH，而且链接需要 MSVC 环境。用 `scripts\cargo-check.bat <cargo 参数>`（会先 `call vcvars64.bat`），或 `scripts\tauri.bat build`（把 `.cargo\bin` 塞进 PATH 再 `npx tauri`）。直接 `npm run dev` / `npm run build` 走的是 `npx tauri`，报找不到 cargo 时就用 `tauri.bat`。
- **macOS**：用 [rustup](https://rustup.rs) 装 stable 工具链（默认在 `~/.cargo/bin`），确保 `cargo --version` 能跑；`npm run build` 会依次做 MCP 打包 → Vite → Rust release → ad-hoc 签名 → dmg。
- **devUrl 是 `http://localhost:5273`**（`vite.config.ts` 里 `strictPort`）。debug 构建会去连这个地址，所以要脱机验证，得 `tauri build --debug --no-bundle`，那样才会把 `dist/renderer` 打进二进制。
- **历史迁移**：外壳原本是 Electron，已整体迁到 Tauri 2 并删掉 Electron 代码（旧版安装包的主进程在部分机器上起来就静默退出，只有 `--single-process` 能跑，这是迁移的直接原因）。
- MCP server 是独立的 Node 进程（`src/mcp/server.ts` → `dist/mcp/server.cjs` → 复制到 `src-tauri/resources/mcp/server.cjs`），由 `scripts/build-mcp.mjs` 完成打包与复制。GUI 退出后它会因为 `control.json` 失效而报错，这是预期行为。
- 前端图表/样式都在 `src/renderer/styles.css`，设计稿在 `docs/superpowers/specs/2026-11-09-devdeck-design.md`（那份文档写于旧外壳时期，数据结构部分仍可参考，外壳相关段落已过时）。
- **自定义 Windows manifest 有构建期守卫**：`src-tauri/build.rs` 在 `tauri_build` 嵌入 `windows-app-manifest.xml` 之前，先检查纯 ASCII、根级 `<assemblyIdentity type="win32">`、Common-Controls v6、`longPathAware=true` 四项，缺一即 `cargo check` 直接失败。因为这类错误 `cargo check`/`build` 本身不会报，只有真正启动 exe 才以 `os error 14001` 暴露，改 manifest 时务必保留这四项。
- **清理脚本可被 import**：`scripts/harness-cleanup/cleanup.mjs` 的入口有主模块守卫，正常 `node cleanup.mjs --scan/--clean`（Rust 也是这么 spawn 的）照常输出 JSON，而 `import` 它只拿到 `lp`/`normPath`/`isProtectedPath` 等纯函数、不触发任何扫描。别拆成多文件——`harness.rs::ensure_user_scripts` 只复制 `cleanup.mjs`/`harness-rules.json`/`README.md` 三个文件。改完源文件记得跑 `node scripts/build-harness-cleanup.mjs` 同步 `src-tauri/resources/harness-cleanup/` 副本。

## 已知限制（Windows）

这些不是 bug，是实现上明确的取舍。看到对应现象时不用怀疑自己配置错了。

- **没有交互式终端（ConPTY）**。命令服务的 `stdin` 接的是 `Stdio::null()`，所以任何等键盘输入的程序都会卡住直到超时。需要交互的（`npm create`、提示选模板的生成器、`read -p` 的脚本）请先在终端里跑完，再把成品命令登记进 `devdeck.json`。
- **起不来时的报错来自端口/日志，不来自退出码**。服务启动判据是「端口就绪 / `readyRegex` 命中 / HTTP 应答」，不看进程退出码——这样才容得下会 fork 子进程的脚本。代价是：进程秒退但端口恰好被别人的服务占着时，面板会有一小段误判窗口。
- **探活默认只认 HTTP 应答**。声明了 `url` 的服务，如果它需要 Host 头路由、需要认证、或只在自己解析得到的地址上应答，裸 TCP 的 `GET /` 拿不到 `HTTP/`。这种情况有 12 秒宽限（见上文），但 `probe` 会一直标着「HTTP 未应答」。真想让它彻底绿，把 `url` 去掉、改用 `readyRegex` 或端口判据。
- **强启依赖 `taskkill /T /F`**。以管理员权限跑起来的进程、或者被反作弊/安全软件保护的进程，DevDeck 杀不掉；这种情况会一路走到「找不到占用者」，提示可能需要管理员权限。
- **不接管别人的端口分配**。DevDeck 不修改系统动态端口范围，也不清 Hyper-V 的保留段。端口落在保留区时只能换端口（见「端口冲突与强启」）。
- **数据目录与旧版共用** `%APPDATA%\DevDeck`。1.0 之前的 Electron 版把 Chromium 缓存留在同一个目录，现在还在占地方且没有代码读它；启动时会往诊断日志里报一次清单，可以手动删。
- **安装包没有签名**。首次运行 SmartScreen 会拦（「更多信息 → 仍要运行」）。

## 目录结构

```
src-tauri/
  src/
    lib.rs        托盘、单实例、窗口定位与记忆、invoke 命令、1s ticker、事件推送
    registry.rs   状态机：启动/停止/端口就绪/readyRegex/日志/自启/自动重启/Podman 同步
    discovery.rs  扫描根下找 devdeck.json 并校验
    control.rs    127.0.0.1 控制 API（token + /v1/*，给 MCP 用）
    podman.rs     WSL 里的 podman CLI 封装（只读 stdout）
    importer.rs   「新增项目」自动识别 npm scripts / scripts/*.sh / *.py
    proc.rs       端口探测、pid 存活、进程树杀、CPU/内存采样、登录 shell/PATH（Windows / macOS 两套实现）
    logs.rs       ANSI 清理 + 环形日志缓冲（500 行）
    config.rs     用户数据目录下的 config/runtimes 读写（%APPDATA% / Application Support）
    model.rs      与前端共享的数据结构（camelCase）
  Cargo.toml
  tauri.conf.json
  tauri.macos.conf.json   macOS 打包配置（.app + .dmg、icns、最低系统版本）
  icons/                  应用图标、托盘图标、macOS 模板图标与 icon.icns
src/
  renderer/   React 面板（明暗双主题、右侧日志、设置页）
  shared/     前端类型
  mcp/        stdio MCP server（瘦客户端，转发给控制 API）
scripts/      build-mcp.mjs / icons.mjs / cargo-check.bat / tauri.bat
examples/demo 示例项目（devdeck.json + 两个长跑脚本）
docs/         截图与设计文档
```

## macOS 适配要点

- **托盘**：菜单栏 App 用 `ActivationPolicy::Accessory` 隐藏 Dock 图标；托盘用 18pt 模板图（alpha 形状），系统按明暗自动反色，出错时换成「!」模板图。
- **起服务**：macOS 的 GUI 进程 PATH 很短，`npm` / `pnpm` 往往只在 `.zshrc` 里。启动服务前会跑一次 `$SHELL -ilc env` 拿登录 PATH，再补 Homebrew、nvm、pnpm、volta 等常见目录。
- **停服务**：服务放进独立进程组（`process_group(0)`），先 SIGTERM 给 1.2s，再 SIGKILL 整个进程组，`npm → node → vite` 不会漏。
- **进程/端口**：进程表走 `ps -Ao pid=,ppid=,time=,rss=`（500ms 缓存，一次 tick 只抓一次），端口占用走 `lsof -t -iTCP:<port> -sTCP:LISTEN`，探活用 `kill(pid, 0)`。
- **窗口**：贴菜单栏图标下方弹出；多显示器按屏幕原点（可能为负）夹边界；首次显示后记住位置。
- **Podman**：走本机 `podman` CLI / Podman machine，设置页自动隐藏 WSL 专属项。
- **快捷键**：录制时不依赖按钮焦点（WKWebView 点按钮不会聚焦），在 window 捕获按键；组合内部存 `Super`，macOS 设置页显示成 `Cmd`。视图切换（`Cmd+1/2/3`）是面板内监听，不走系统全局快捷键（`Win+数字` 在 Windows 上是任务栏切换，注册不上）。

## 参与贡献

欢迎提 Issue 和 PR。本地开发见上文「从源码跑」；提交前请过一遍：

```bash
npm run typecheck
npm test            # JS 回归 + Rust 单测
npm run build:renderer
```

发版由维护者推送 `v<version>` tag 触发 GitHub Actions：两个平台打包后统一上传到同一个 Release。tag 必须与 `package.json` 的版本号一致。

## 相关仓库

- [DSH Pocket](https://github.com/yekz/dsh-pocket-app) — 手机 / 桌面原生会话客户端
- [DeepSeek Harness](https://github.com/DeepSeek-AI/DeepSeek-Harness) — 本面板主要服务的 AI coding harness

## 许可

GPL-2.0-only，详见 [LICENSE](LICENSE)。

仓库：<https://github.com/yekz/devdeck>