# DevDeck 设计文档

- 日期：2026-11-09
- 状态：待批准
- 目标目录：`E:\projects\devdeck`

## 1. 意图与动机

日常开发要在多个终端窗口之间切换：启动项目的 `npm run dev`、确认 MySQL 容器是否活着、进 WSL 敲 `podman ps`。Windows 没有统一的地方能看到"我这台机器上现在哪些开发服务在跑"。

DevDeck 是一个常驻托盘的小面板：点右下角图标弹出，一眼看到所有开发服务的状态（运行中 / 已停止 / 启动中 / 异常），并能就地启停、看日志、打开页面。

**服务注册由项目自己负责**：每个项目在自己的仓库根目录提交一份 `devdeck.json`，DevDeck 扫描配置好的根目录集合自动发现。项目有自己的配置，团队里谁装了 DevDeck 都能直接看到同一组服务。

## 2. 目标

1. 托盘常驻，点击弹出面板，点别处自动收起；面板定位到任务栏右下角图标上方。
2. 展示三类服务的实时状态：项目命令（npm run dev 等长驻进程）、端口（只探测存活）、podman 容器（WSL 内）。
3. 就地管理：启动 / 停止 / 重启 / 查看最近日志 / 打开服务地址 / 打开项目目录。
4. 项目通过 `devdeck.json` 注册，支持热更新（改文件不用重启应用）。
5. 首次使用无痛：能从 package.json 的 scripts 一键生成 `devdeck.json`。
6. 开机自启（默认关闭，设置里开）。

## 3. 非目标（v1 明确不做）

- 服务组 / 依赖顺序启动 / 启动编排（用户明确选择"状态优先"）。
- 远程主机、SSH 服务管理。
- 镜像构建、拉取、卷与网络管理；容器内 shell 执行。
- 保存数据库密码或其他凭据。
- 多语言、自动更新、云同步。

## 4. 反目标（做了就算失败）

- 常驻后拖慢机器：空闲 CPU 必须 < 1%，内存 < 200MB，冷启动面板首屏 < 300ms。
- 后台静默启动服务：所有启动都必须由用户点击触发。
- 把项目配置塞进全局文件：`devdeck.json` 必须留在项目仓库里，全局配置只管扫描根目录和界面偏好。
- 变成一个需要学习成本的系统：注册一个服务只应写 5 行 JSON。

## 5. 已确认的决策

| 决策 | 选择 | 依据 |
|---|---|---|
| 技术栈 | Electron + TypeScript + React + Vite | 机器上只有 Node 24 可用；Rust/cargo 与 dotnet CLI 均不可用/损坏；Electron 的 tray + frameless 窗口最成熟 |
| 首屏诉求 | 状态优先 | 用户原话："状态" |
| MySQL 形态 | WSL 内 podman 容器 | 用户确认；Windows 侧无 mysql 服务，3306 只是转发/监听 |
| Podman 接入 | `wsl -d Ubuntu -u root -e podman …`（rootful） | Windows 侧无 podman 二进制；实测容器 `mysql80` 只在 rootful 下可见，rootless 域为空，且 rootless/rootful socket 都不存在，只能走 CLI |
| 重启后的进程归属 | pid 落盘 + 端口探测，外部进程只读不杀 | 见 §6 进程归属；避免把外部进程误杀，也避免重复起端口 |
| Podman 列什么 | 全部容器，声明的归项目组，未声明的归"未注册"组 | 隐藏未声明容器会让"我机器上到底跑了啥"看不全 |
| 隐藏时轮询 | 30s，空闲降 120s，Podman 退避 120s | 避免 DevDeck 自己成为 WSL VM 无法休眠的原因 |
| 仓库与命名 | 代码仓 `git@gitee.com:yechonghuo/chonghuo_deck.git`；产品显示名 DevDeck | 仓库名用户给定，产品名保持中性可改 |

## 6. 架构

单进程 Electron（main + renderer），main 持有全部状态与子进程，renderer 纯展示。

```
src/
  main/
    index.ts              应用生命周期、单实例锁、崩溃兜底
    tray.ts               托盘图标、左键切换面板、右键菜单、tooltip
    panel.ts              无边框窗口创建、定位、blur 收起、多显示器兜底
    ipc.ts                类型化 IPC 通道
    config/
      global.ts           全局配置读写（userData/config.json）
      project.ts          devdeck.json 的 schema 校验与解析
      discovery.ts        扫描根目录、fs.watch、去抖重扫
      importer.ts         从 package.json 生成 devdeck.json
    engine/
      registry.ts         合并各来源 → Service[]（稳定 id）
      poller.ts           自适应轮询调度，可见/隐藏两档
      procTree.ts         Windows 进程树终止
      logs.ts             每服务环形日志缓冲
      drivers/
        command.ts        长驻子进程
        port.ts           纯端口探测
        podman.ts         WSL podman 列表/启停/日志
        windowsService.ts  Windows 服务（v1 只保留接口，默认不暴露）
  renderer/
    App.tsx  components/{Header,ProjectSection,ServiceRow,LogDrawer,EmptyState,Settings,AddProject}
    styles/tokens.css
  shared/
    types.ts              Service / Snapshot / Action 的单一真相
    schema.ts            zod schema（main 与 importer 共用）
```

渲染进程通过 `contextBridge` 暴露 `window.devdeck`，`contextIsolation: true`、`nodeIntegration: false`。

### IPC 契约

```ts
type Action = 'start' | 'stop' | 'restart'
interface Api {
  snapshot(): Promise<Snapshot>                  // 全量
  onSnapshot(cb: (s: Snapshot) => void): void    // 增量推送（main 每次轮询后推）
  act(serviceId: string, action: Action): Promise<ActionResult>
  logs(serviceId: string, lines: number): Promise<string[]>
  followLogs(serviceId: string, on: boolean): void
  onLog(serviceId: string, cb: (chunk: string) => void): void
  openUrl(url: string): void
  openPath(path: string): void
  addScanRoot(dir: string): Promise<void>
  removeScanRoot(dir: string): Promise<void>
  importProject(dir: string): Promise<{ written: string; services: number }>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
}
```

### 状态模型

```ts
type ServiceState = 'running' | 'stopped' | 'starting' | 'stopping' | 'error' | 'unavailable'
interface ServiceView {
  id: string            // 稳定：`${kind}:${projectPath}:${localId}`
  kind: 'command' | 'port' | 'podman' | 'service'
  name: string
  project: string       // 分组名（项目目录名，podman 为 compose 项目名）
  state: ServiceState
  port?: number
  url?: string
  detail: string        // 如 "pid 12345 · 5173 监听中" / "mysql:8.4 · Up 3h"
  canStart: boolean
  canStop: boolean
  since?: number        // 状态进入时间，用于显示 "已运行 3h"
}
interface Snapshot {
  groups: { name: string; path?: string; services: ServiceView[] }[]
  podman: { available: boolean; distro: string; error?: string }
  lastTick: number
}
```

### 驱动细节

**command**
- `spawn(cmd, { cwd, shell: 'cmd.exe', windowsVerbatimArguments: false })`，实际用 `cmd.exe /d /s /c "<cmd>"`，避免 PowerShell 转义差异。
- 采集 stdout/stderr 进环形缓冲（每服务保留 500 行，ANSI 转义剥离）。
- 就绪判定：`port` 探测成功 **或** `readyRegex` 命中输出；最长等 60s，超时置 `running` 但 detail 标注"端口未确认"。
- 停止：`taskkill /PID <pid> /T /F`（npm 会派生 node 子进程，必须杀树），随后 5s 内复查端口关闭。
- 应用退出时默认**不**杀掉这些进程（与 VS Code 任务一致），设置里可改为退出即停。

**port**
- 只做 TCP connect（500ms 超时）判断存活，不启动任何东西。
- 实测 WSL 内的 3306 经 WSL localhost forwarding 在 Windows 侧可连通（`Test-NetConnection 127.0.0.1:3306` 为真），所以端口探测对 WSL 里的服务同样有效。
- 被非本应用占用时，detail 通过 `netstat -ano` 反查 PID，显示"被 pid 1234 占用"（注意：WSL 转发的监听不在 Windows netstat 里，此时显示"由 WSL 内部监听"）。

**podman**
- 每次调用：`wsl.exe -d Ubuntu -u root -e podman ps -a --format json`，串行排队（单并发），5s 超时。
- **必须是 rootful**：实测 `mysql80` 容器只存在于 root 的 podman 域，`wsl -u root` 无需密码即可执行。
- **stderr 噪声必须隔离**：`wsl.exe` 每次都会往 stderr 写 `wsl: Failed to translate '\\Users\...\Roaming\npm'`（Windows PATH 注入导致）。JSON 只从 stdout 解析，stderr 里匹配 `^wsl: ` 的行丢弃，其余作为错误原因展示。绝不能把 stderr 合并进 stdout。
- 输出按 UTF-8 解码；对 BOM / UTF-16LE 做探测兜底（`wsl -l` 这类输出是 UTF-16）。
- 分组：优先取容器 label `com.docker.compose.project`，退化到 "Podman"。
- 状态映射：`Up` → running，`Exited/Created` → stopped，`Restarting` → starting。
- 操作：`podman start/stop/restart <name>`，stop 带 `--time 10`。
- 日志：`podman logs --tail N`；展开行时切 `-f` 跟随，收起时 kill 该子进程。
- 失败降级：连续 2 次失败 → `podman.available=false`，面板顶部显示"Podman（WSL）不可用：<原因>"，其余服务照常。

**windowsService**
- 保留接口，v1 不出现在 UI（MySQL 已在 podman 里）。

### 进程归属与重启恢复

应用退出后命令进程默认继续跑（§6 command driver），所以重启应用时必须能重新认领，否则会把正在跑的服务显示成"已停止"、点启动还会撞端口。

- `userData/runtimes.json` 记录 `{ [serviceId]: { pid, startedAt, port } }`，子进程启动时写入，正常退出时删除。
- 启动时对每个 command 服务做三态判定：
  1. pid 存活（`tasklist /FI "PID eq <pid>"`）且端口在听 → `running`，`owner=app`，允许停止（`taskkill /T /F`）。
  2. pid 不在但端口在听 → `running`，`owner=external`，`canStop=false`、`canStart=false`，detail 显示"端口 5173 被外部进程占用"。只提供"打开地址"，不提供"接管/强杀"，避免误杀别人的进程。
  3. 都没有 → `stopped`，可启动。
- 端口被占时启动按钮一律禁用（含 running 的停止后残留），防止端口冲突后再起一份。
- 不做"自动接管并杀掉外部进程"，留到后续版本。

### Podman 显示范围

- WSL 内**全部容器**都列出，分两种归属：
  - `devdeck.json` 里 `type:"podman"` 声明过的 → 归入对应项目分组，用声明里的 `name` 显示业务名。
  - 未声明的 → 独立分组"Podman（未注册）"，同样可启停、看日志（这台机器上就只有 `mysql80`，隐藏它反而更迷惑）。
- 声明了但容器不存在 → `unavailable`，detail "容器不存在"，`canStart=false`（不知道 image/run 参数，v1 不负责创建容器）。
- 设置里有开关"显示未注册容器"，默认开。

### 轮询分档

| 档位 | 进入条件 | 命令型/端口探测 | Podman 查询 |
|---|---|---|---|
| 可见 | 面板显示 | 3s | 5s |
| 隐藏 | 面板收起 | 30s | 30s |
| 空闲 | 隐藏且连续 10 分钟无 running 服务 | 60s | 120s |
| 退避 | Podman 连续失败 2 次 | — | 120s，恢复后回到当前档 |

- 面板打开瞬间立即 tick；tooltip 的运行计数用最近一次快照，不额外触发查询。
- 说明：只要 WSL 里有容器在跑，WSL VM 本来就不会退出，这是用户既有环境；但空闲档把 wsl.exe 调用降到 120s，避免应用自己成为 VM 无法休眠的原因。验收里的"应用内存 < 200MB"只计 DevDeck 自身 RSS，不含 WSL VM。

### 状态机

| 状态 | 进入条件 | 离开条件 |
|---|---|---|
| `stopped` | 无子进程且端口不监听；或用户主动停止后进程退出 | 用户点启动 |
| `starting` | 已 spawn，未满足就绪条件，未超时 | 就绪 → `running`；60s 超时 → `error` |
| `running` | 端口探测成功 / `readyRegex` 命中 / 无就绪信号但进程存活超 3s | 进程退出或端口掉线 |
| `stopping` | 已发 `taskkill`，等待退出（≤5s） | 退出 → `stopped`；超时 → `error`（"进程未响应终止"） |
| `error` | 非用户触发的非零退出；启动超时；父进程退出但端口仍被占（孤儿）；配置校验失败 | 下次启动成功；或手动刷新时端口/进程状态正常则回落 `stopped` |
| `unavailable` | podman 查询失败；声明的容器不存在；Windows 服务不存在 | 查询恢复 |

- 用户点停止时先置 `intent=stop`，此后的退出码不再判为 error。
- `error` 的 detail 带最后一行 stderr 摘要，点开看完整日志。
- 孤立进程判定：cmd.exe 已退出但端口仍监听 → `error`，detail "父进程已退出，端口 5173 仍被占用（pid N）"。

## 7. 配置文件

### 全局配置 `%APPDATA%\DevDeck\config.json`

```json
{
  "scanRoots": ["E:\\projects"],
  "scanDepth": 2,
  "podman": { "enabled": true, "distro": "Ubuntu" },
  "ui": { "launchAtLogin": false, "stopCommandsOnQuit": false, "panelWidth": 400 }
}
```

### 项目配置 `<project>/devdeck.json`

```json
{
  "$schema": "https://devdeck.local/schema/v1.json",
  "version": 1,
  "project": "yeshomedesign",
  "services": [
    {
      "id": "web",
      "name": "前台",
      "type": "command",
      "cmd": "npm run dev",
      "port": 5173,
      "url": "http://localhost:5173",
      "readyRegex": "ready in"
    },
    { "id": "api", "name": "API", "type": "command", "cmd": "node server/index.js", "port": 3001 },
    { "id": "db", "name": "MySQL", "type": "podman", "container": "dev-mysql" }
  ]
}
```

校验规则：`version` 必须为 1；`id` 在文件内唯一、`[a-z0-9-_]`；`type` 必填；`command` 必须有 `cmd`；`podman` 必须有 `container`；`port` 为 1–65535。

校验失败不静默：面板对应分组显示"配置有误"并展开具体字段错误，文件其余服务仍然可用。

### 发现规则

- 遍历 `scanRoots`，深度 ≤ `scanDepth`（默认 2），跳过 `node_modules`、`.git`、`dist`、`.next`、`target` 与 reparse point。
- 命中 `devdeck.json` 即注册；对每个文件 `fs.watch`（去抖 300ms），另外每 60s 兜底重扫一次（watch 在部分文件系统上会漏事件）。
- 项目目录名作为分组名；`project` 字段可覆盖。

### `importProject`

选中目录 → 读 `package.json` → 把 `scripts` 里命中 `dev|start|serve` 的脚本生成 `command` 服务（`dev` 排第一，`port` 从脚本内容里正则抓 `--port (\d+)` 或常见默认端口表 5173/3000/8080）→ 写入 `devdeck.json`（已存在则先备份为 `.bak`）→ 触发重扫。

## 8. 界面

```
┌──────────────────────────────────────┐
│ DevDeck            3 个服务运行中  ⟳ ⚙│
├──────────────────────────────────────┤
│ yeshomedesign            2/3 运行     │
│  ● 前台          5173 监听中    ■ ⧉ ⋯ │
│  ● API           3001 监听中    ■ ⧉ ⋯ │
│  ○ worker        已停止         ▶ ⧉ ⋯ │
│ ── 点 ● 行展开日志（200 行，等宽，自动跟随）──
├──────────────────────────────────────┤
│ Podman (WSL)                          │
│  ● dev-mysql     mysql:8.4  Up 3h  ■ ⋯│
│  ○ dev-redis     redis:7    Exited ▶ ⋯│
├──────────────────────────────────────┤
│ ＋ 添加项目                            │
└──────────────────────────────────────┘
```

- 尺寸：宽 400，最大高 620，超出滚动；圆角 12；无系统边框；`skipTaskbar`、`alwaysOnTop`。
- 状态点：绿=运行中，琥珀（脉冲）=启动中，红=异常，灰=已停止，斜纹=不可用。
- 行高 44，只有一行副标题（端口 / 镜像 / 最近错误摘要）。
- 主操作按钮随状态变化：停止态显示"启动"，运行态显示"停止"，启动中禁用。
- 日志抽屉占 180px，展开时面板自动增高（不超过 620）。
- 空状态：说明 `devdeck.json` 规则 + "添加项目"按钮 + 一行可复制的示例。
- 键盘：Esc 关闭面板，Ctrl/Cmd+R 刷新。
- 设置视图（面板内切换，不另开窗口）：开机自启、退出时停止由本应用启动的命令、扫描根目录列表、Podman WSL 发行版。

## 9. 托盘

- 左键单击：切换面板（已显示则隐藏）。
- 右键：打开面板 / 立即刷新 / 开机自启（勾选）/ 退出。
- Tooltip：`DevDeck · 5 个服务运行中`。
- 图标：`build/icon.ico`（16/24/32 多尺寸），单色线条风格，用 Pillow 从同一张 1024px 源图批量导出，避免引入原生图形依赖。
- 图标在任一服务异常时可切换为带红点的版本（设置可关）。

## 10. 风险与对策

| 风险 | 对策 |
|---|---|
| 点击托盘 → 窗口 blur → 立刻隐藏，导致闪烁 | 记录 `lastShownAt`，忽略 200ms 内的 blur；tray click 先判断当前可见性 |
| `wsl.exe` 冷启动 200–800ms，串行队列可能堆积 | 单并发 + 5s 超时 + 结果缓存到下一 tick；失败不阻塞其他服务 |
| wsl 输出编码混用（UTF-16/UTF-8） | 按 BOM 嗅探解码，非法字符替换而不是抛错 |
| `npm run dev` 派生子进程，普通 kill 留孤儿 | 一律 `taskkill /T /F` 杀树，并对端口做二次确认 |
| 多显示器 / 任务栏在侧边 | `tray.getBounds()` + `screen.getDisplayNearestPoint()` 计算，越界回退到工作区右下角 |
| 打包后 electron-builder 拉二进制被墙 | 走 npmmirror 镜像 + 本地缓存；构建脚本固化 `ELECTRON_MIRROR` |
| 端口探测把"别人占用的端口"误判为"我的服务在跑" | 命令型服务以自己子进程存活为准，端口只是辅助显示；端口型服务明示"被 pid N 占用" |

## 11. 测试与验收

单元（vitest）：
- `devdeck.json` 校验：合法、必填缺失、id 重复、端口越界、版本不符。
- 发现逻辑：临时目录树、深度限制、忽略目录、watch 去抖。
- 环形日志：行数上限、ANSI 剥离、超长行截断。
- podman JSON 解析与状态映射（含异常字段）。
- 端口探测：本地起临时 TCP server 验证 true/false/超时。

集成：
- 用伪造的 `wsl`/`podman` 可执行脚本（node 脚本输出固定 JSON）驱动 podman driver 的状态机与错误降级。

手工冒烟（必须逐条过）：
1. 安装后右下角出现图标，单击弹出，点别处收起，再点上方的应用图标不误开。
2. 在示例项目写 `devdeck.json`，2s 内出现在面板；改文件后自动更新。
3. 启动 `npm run dev` → 状态转绿、端口显示、点击打开浏览器；停止后端口释放、无孤儿 node 进程。
4. WSL 里启停一个 podman 容器，日志能跟随；杀掉 wsl 后显示"Podman 不可用"且面板其余部分可用。
5. 空闲 5 分钟：CPU < 1%，内存 < 200MB。
6. 重启机器后自启生效（开启时）。

## 12. 里程碑

- M1 骨架：Electron + Vite + TS 跑通、托盘、面板定位/收起、空状态。
- M2 配置与命令型服务：schema、发现、watch、command driver、端口探测、列表渲染。
- M3 Podman：wsl 桥、容器列表/启停/日志、降级。
- M4 打磨：导入项目、设置视图、开机自启、日志抽屉、图标与托盘菜单。
- M5 打包：electron-builder NSIS + portable，安装冒烟，README 写清 `devdeck.json` 规则。

## 13. 留给构建者的自由

- 具体 CSS 数值、动效、图标造型。
- 是否引入 zod 之外的轻量依赖（不引入 UI 组件库）。
- 轮询参数微调、日志缓冲行数。
- 是否需要 `devdeck init` CLI（v1 以面板内"添加项目"为准，CLI 可作为附加）。
