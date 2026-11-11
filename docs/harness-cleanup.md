# DevDeck · Harness Cleanup 模块方案

> 状态：设计方向已定（A 清扫台账），此为实施规格。所有数字为本机 2026-11-11 15:39 dry-run 实测。
> 目标：把这台机器上十几个 AI coding harness 的日志 / 缓存 / 临时残留按「保留 N 天」清掉，每次执行留可查日志；清理规则可在 exe 外更新。

## 1. 结论

- 可回收 **≈ 3.47 GB**（默认会清 2.94 GB，另有 541 MB 列为「需确认」），其中 63% 不在「日志」里：Temp 里 dsh-ops 的执行残留 4.7 GB（受 3 天窗口约束后 1006 MB）、夸克浏览器缓存 1.3 GB、Qoder 系 run/session 目录 815 MB。
- 真正的风险不在删多少，而在**白名单边界**：旧脚本按后缀递归删 `.log` 会命中 Chromium `Local Storage/leveldb/*.log`（LevelDB 数据文件），且大小写不匹配导致跳过失效。本模块改为**只按声明路径清理**，绝不按后缀在应用数据根目录递归。
- 因此规则的唯一真相是外部文件 `harness-rules.json`：加一个 harness、改一条路径、调一个缓存目录名都不需要重打包 exe。

## 2. 清理分档与判定规则

| 档 | 对象 | 判定 | 处理 |
|---|---|---|---|
| 日志 | 滚动日志文件、run/session 目录、崩溃报告 | 文件 `mtime` 早于 cutoff | 删文件；空目录一并删；根目录保留 |
| 缓存 | Chromium 缓存目录（Cache / Code Cache / GPUCache / ShaderCache / component_crx_cache / Crashpad/reports …） | 目录内全部文件早于 cutoff | 清空内容、**保留目录本身**（有些 app 启动时要求目录存在） |
| 临时 | `%LOCALAPPDATA%\Temp` 下的匹配项（dsh-ops 执行残留、pytest/tsx 缓存、已知安装包 GUID 目录） | 目录 `mtime` 或内部最大 mtime 早于 cutoff | 整目录删 |

**cutoff 定义**：`今天 00:00 − (N−1) 天`。N=3 即保留今天、昨天、前天三天，删 `mtime < 前天 00:00` 的。

**目录级判定（关键）**：run/session 这类目录按「目录内最新文件 mtime」判定；只要有一个文件在窗口内，整个目录跳过。这样不会把一次跨天的会话日志切碎。

**执行不中断**：单个文件删除失败（占用/权限/长路径）只记录，不中断整轮；`\\?\` 长路径前缀（`.qoder-cn\logs\runs` 有 987 个目录，部分路径超 260 字符）。

## 3. Harness 注册表（16 项，路径已实测）

| # | Harness | 检测路径 | 清理范围 | 实测可清 |
|---|---|---|---|---|
| 1 | WorkBuddy | `~\.workbuddy` | `logs\`、`CrashReport`、缓存白名单 | 73.7 MB |
| 2 | WorkBuddyAI | `~\.workbuddy-ai` | `logs\` | 11.7 MB |
| 3 | dsh | `~\.dsh`、`%APPDATA%\DSH Desk` | `logs\`、`DSH Desk\{Cache,Code Cache,GPUCache…}` | 46 MB |
| 4 | Qoder | `~\.qoder`、`%APPDATA%\com.qoder.app.stable` | `logs\`、`{logs,Cache,CachedData,Code Cache,GPUCache,Crashpad}` | 142.8 MB |
| 5 | QoderCN | `~\.qoder-cn`、`%APPDATA%\com.qodercn.app.stable` | `logs\runs`、`logs\sessions`、`logs\*.log`、缓存白名单 | 680.4 MB |
| 6 | Trae | `~\.trae` | `logs\` | 0 |
| 7 | Trae CN | `~\.trae-cn`、`%APPDATA%\Trae CN` | `logs\`、`{Cache,Code Cache,GPUCache,ShaderCache,…}`（9 个） | 42.8 MB |
| 8 | Doubao | `%LOCALAPPDATA%\Doubao\User Data` | `sdk_storage\log`、`Monitor`、缓存白名单 | 10.2 MB |
| 9 | OpenCode | `%APPDATA%\ai.opencode.desktop` | `logs\`、`{Cache,Code Cache,GPUCache,GrShaderCache,ShaderCache,compile-cache,Crashpad}` | 22 MB |
| 10 | Codex | `~\.codex`、`~\Documents\Codex` | `log\`、`sessions\` | 未安装（无 `.codex`） |
| 11 | Claude | `~\.claude` | `logs\`、`debug\`、`shell-snapshots\` | 0（只有 skills） |
| 12 | 千问 | `%APPDATA%\tongyi`、`%APPDATA%\Qianwen` | `logs\`、`ulog\`、`crashDumps\`、缓存白名单 | ≈0 |
| 13 | ZCode | `~\.zcode`、`%APPDATA%\ZCode` | `cli\log`、`v2\logs`、`cli\plugins\cache`、`v2\cache`、`session\*Cache` | 89.1 MB |
| 14 | PI | `~\.pi` | `agent\logs` | 0（空） |
| 15 | 百度搭子 | `%LOCALAPPDATA%\BaiduDazi`、`%APPDATA%\BaiduDazi`、`~\Documents\BaiduDazi` | `logs\`、缓存白名单 | **未安装** |
| 16 | 夸克 | `%LOCALAPPDATA%\Quark\User Data` | `Default\Cache`、`Default\Code Cache`、`pdf*\pdf-cache`、`Crashpad\reports`、`ulog`、`GrShaderCache`、`component_crx_cache`、`image_cache`、`resource_cache` | **1.29 GB** |

- 未安装 / 无数据的 harness 仍在表里显示，状态标「未安装」或「已安装 · 0 可清理」，并列出**它找了哪些路径**（右栏「检测路径」），便于用户补规则。
- 夸克的 `Default\remote_resource_cache`（541 MB）列为 **需确认**：非标准 Chromium 缓存，默认不勾选。
- 新增 harness 只改 `harness-rules.json`，不需要重打包。

## 4. 永不删除清单

`*.sqlite` / `*.vscdb` / `*.db`（会话与状态库）、`Local Storage\leveldb\*`、`Session Storage\*`、`Preferences`、`Local State`、`Network\Cookies*`、各 harness 的 `skills\`、`projects\`、`file-history\`、`worktrees\`、`binaries\`、`profiles\`。

其中最大的几个：`com.qodercn.app.stable\main.sqlite` 1390 MB、`remote-control.sqlite` 757 MB、`Trae CN\ModularData\ai-agent\database.db` 603 MB。它们是**体积大头但不是垃圾**，模块只报告不清理，并在右栏注明「保留原因」。

## 5. 架构：逻辑在 exe 外

```
DevDeck.exe (Rust)                      resources/harness-cleanup/   ← 随安装包分发，可直接替换升级
  ├ harness_scan()  ──spawn──▶           ├ cleanup.mjs      （唯一执行体，Node）
  ├ harness_clean(name,days) ──▶         ├ harness-rules.json（注册表 + 白名单）
  ├ harness_logs_list()                  └ README.md
  ├ harness_log_read(id)
  └ scheduler (每分钟检查一次 03:00)     日志落盘：%APPDATA%\DevDeck\cleanup-logs\
                                          └ 2026-11-11-0300.log  + index.json
```

- 选 Node 的原因：DevDeck 已经用 Node 跑 MCP server（`scripts/build-mcp.mjs`），不引入新运行时。
- exe 只做四件事：调脚本、读脚本的 JSON、把日志列/读出来、到点触发。脚本挂了不影响 Service Deck。
- 脚本契约（stdout 单行 JSON，便于 Rust 解析）：
  ```jsonc
  // cleanup.mjs --scan --keep-days 3
  {"ok":true,"scannedAt":"2026-11-11T15:39:02+08:00","cutoff":"2026-11-09T00:00:00+08:00",
   "total":{"items":14912,"dirs":843,"bytes":3601000000},
   "harness":[{"id":"qodercn","name":"QoderCN","status":"installed",
     "probes":["~/.qoder-cn"],
     "groups":[{"kind":"log","bytes":680400000,"items":3258,
       "entries":[{"path":"~/.qoder-cn/logs/runs","files":987,"bytes":417300000,"reclaim":220000000,"risk":"safe"}]}],
     "keep":[{"path":"main.sqlite","bytes":1390000000,"why":"会话状态库"}]}]}
  ```
  清理时同样输出结构，另加 `{"removed":…,"failed":[{"path":…,"error":…}],"logPath":"…"}`。
- 日志：每轮一个文件，首行 JSON 摘要，其后逐条 `时间 动作 路径 字节`；`index.json` 存 `{id,startedAt,finishedAt,durationMs,reclaimed,failed,trigger:"auto"|"manual"|"harness"}`。UI「全部执行日志」读它，可回看每一轮到底删了哪些路径。

## 6. 定时与扫描策略（用户明确要求）

- **扫描很贵（QoderCN 3258 文件 + Temp 5 万项），只在两个时机跑**：手动点「重新扫描」，或自动清理任务启动前的一瞬间。
- 自动任务：默认每天 03:00 跑一次「全部 harness + 临时」，保留天数读配置（默认 3）。开关、时间、天数都进 DevDeck 设置，持久化到现有 config。
- 打开面板不扫描：显示上次扫描结果与时间戳（`扫描于 11-11 15:39 · dry-run`），过期只标记，不自动重扫。
- 手动「清理」单条 harness 时若从未扫描过，先静默扫一次那一条。

## 7. UI（方向 A 定稿）

- 顶部：可释放大数（红色）、文件/目录数、保留策略、下次自动时间、扫描时间戳。
- 工具条：保留 `3` 天（分段器 1/2/3/5/7/30）、每日自动开关 + 时间、`重新扫描`、`全部清理`。
- 左：台账表（Harness / 日志 / 缓存 / 临时 / 可释放 / 文件 / 操作），未安装行置灰、`操作` 禁用。
- 右：选中 harness 的明细（将被清理的路径 + 文件数 + 体积 + risk）+ 保留项与理由 + 最近一次执行日志。
- 底部：历史次数、累计释放、「全部执行日志」。
- 沿用旧模块变量（`--paper/--ink/--hair/--mut/--red`），红只用于「可释放量」和「危险动作」；表头 mono 11px letterspacing，正文 13px。

## 8. 已落地（实施记录）

| 层 | 文件 | 职责 |
|---|---|---|
| 规则 | `scripts/harness-cleanup/harness-rules.json` | 16 个 harness 的路径/模式/保留项，加 harness 只改这里 |
| 引擎 | `scripts/harness-cleanup/cleanup.mjs` | 扫盘、判定、删除、写日志（唯一动磁盘的地方） |
| 打包 | `scripts/build-harness-cleanup.mjs` → `src-tauri/resources/harness-cleanup/` | prebuild/predev 自动同步 |
| 后端 | `src-tauri/src/harness.rs` | spawn 引擎、解析 JSON、设置、日志索引、03:00 调度线程 |
| 前端 | `src/renderer/cleanup/{CleanupView.tsx,api.ts,types.ts,cleanup.css}` | 台账视图 |
| 接线 | `src-tauri/src/lib.rs`、`src/renderer/App.tsx`、`styles.css` | 命令注册、mast 里「服务/清理/设置」、窗口放大到 1180×780 |

引擎 CLI：

```
node cleanup.mjs --scan  --keep-days 3 [--only qodercn] [--include-confirm]
node cleanup.mjs --clean --keep-days 3 [--only qodercn] [--include-confirm] [--trigger auto|manual]
```

- `--include-confirm`：`risk=confirm` 的条目（目前只有夸克 `remote_resource_cache` 541 MB）默认不动，只在界面标注；勾选后才会清理。
- 每次 `--clean` 落 `%APPDATA%\DevDeck\cleanup-logs\YYYY-MM-DD-HHmm.log` 并往 `index.json` 追加一条；每次 `--scan`（含 dry-run）落 `last-scan.json`，面板重开直接贴上次结果，不重扫。
- Rust 命令：`harness_scan` / `harness_clean` / `harness_settings` / `harness_set_settings` / `harness_last_scan` / `harness_log_index` / `harness_log_read` / `harness_open_log_dir` / `set_cleanup_size`。
- 实测：全量扫描 **5 秒**；默认可清 **2.94 GB（3,145,447,235 字节）** / 6,169 文件 / 1,065 目录，另有 541.3 MB 需确认。

## 9. 仍待确认

- 自动清理时间 03:00 是否合适（机器可能此时休眠，休眠则不跑，醒来不补跑）。
- 夸克 `remote_resource_cache` 是否纳入（541 MB）。
- 是否需要「只清理 XX 天前的缓存」之外的白名单维护入口（例如 UI 里打开 rules.json）。

## 10. 离线视觉验收壳（不进打包）

UI 改样式时不必每次启动 Tauri（更不必反复重打包），用 `vite` 直接把真实组件跑在浏览器里，喂一份真实扫描快照：

```
npx vite --port 5280          # 然后开 http://localhost:5280/cleanup/preview.html
```

- `src/renderer/cleanup/preview.html` + `preview.tsx`：mock `window.__TAURI_INTERNALS__.invoke`，按命令名返回固定数据，再把 `<div class="panel"><CleanupView/></div>` 挂上去。
- `src/renderer/cleanup/__fixture.ts`：真实 `last-scan.json` 的快照（32 KB），换数据就替换这个文件。
- 三个文件都只被 vite 的 dev 入口引用，`npm run build:renderer` 不会打进产物；验收完可以留着，下次改 UI 继续用。
- 注意 mock 的 `harness_settings` 必须是 camelCase（`keepDays`/`autoEnabled`/`autoTime`/`lastAutoDate`），后端 `CleanupSettings` 带 `#[serde(rename_all = "camelCase")]`。

## 11. 已跑通的验证

- 扫描（dry-run）：5 秒，16 个 harness，默认可清 2.94 GB（3,145,447,235 字节）/ 6,169 文件 / 1,065 目录，另有 541.3 MB 需确认。
- 单条真实清理（`--clean --only doubao`）：10.7 MB / 68 文件，日志 `2026-11-11-1702.log` 有逐文件 `rm` 行，`index.json` 追加一条（reclaim 11250282 / removed 68 / failed 0）。
- `npx tsc -p tsconfig.json --noEmit` 通过；`npm run build:renderer` 通过（js 275.47 kB）；`cargo check` 通过（9 条既存 warning，无新增）。
## 12. 跨平台（macOS 支持）

先把「哪些是路径」和「路径长什么样」分开，这是加 mac 版唯一要动的地方。

### 12.1 令牌层（规则不再写死 Windows 路径）

规则文件里只写令牌，由 `cleanup.mjs` 顶部的 `TOKENS` 表按当前系统展开：

| 令牌 | Windows | macOS |
|---|---|---|
| `{home}` | `%USERPROFILE%` | `~` |
| `{appdata}` | `%APPDATA%` | `~/Library/Application Support` |
| `{localappdata}` | `%LOCALAPPDATA%` | `~/Library/Application Support` |
| `{caches}` | `%LOCALAPPDATA%` | `~/Library/Caches` |
| `{logs}` | `%LOCALAPPDATA%` | `~/Library/Logs` |
| `{temp}` | `%TEMP%` | `$TMPDIR` |
| `{programdata}` | `%ProgramData%` | `/Library/Application Support` |

- 老的 `%APPDATA%` / `%LOCALAPPDATA%` / `~` 写法仍然认（向后兼容），新规则一律用令牌。
- `expand()` 里的分隔符归一按平台来（Windows 转 `\`，mac 保持 `/`），`display()` 反向缩写也按平台给本地习惯（mac 显示 `~/Library/Application Support`，Windows 显示 `%APPDATA%`）。
- 每条 entry 可带 `os: ["win"]` / `["mac"]`，只在对应系统生效；整条 harness 也可以带 `os`。

### 12.2 平台差异落在哪几个点（其余代码零改动）

| 关注点 | 处理 |
|---|---|
| 路径惯例 | `TOKENS` 表 + `DISPLAY_ROOTS` |
| 路径分隔符 / 大小写 | `SEP`、`IS_WIN`；`isProtectedPath` 按 `[\\/]` 切分 |
| 长路径 | `lp()` 只在 Windows 加 `\\?\` 前缀 |
| 删除边界 | `isDeletableRoot()` 的平台守卫（盘根 / `/` / HOME / Application Support 一律拒） |
| 日志目录 | Rust 侧用 `--log-dir` 显式传给脚本，两边永远同一个地方（mac 是 `~/Library/Application Support/<identifier>/cleanup-logs`） |
| node 可执行文件 | `harness.rs::node_bin()`：`DEV_DECK_NODE` → mac 的 `/opt/homebrew/bin/node`、`/usr/local/bin/node`、`/usr/bin/node` → Windows 的 nvm/volta/Program Files → 退回 PATH 里的 `node`。从 Finder 启动的 GUI 拿不到 shell PATH，所以必须显式找 |
| 无控制台窗口 | `creation_flags(CREATE_NO_WINDOW)` 已经是 `#[cfg(windows)]` |
| 打包资源 | `tauri.conf.json` 的 `bundle.resources` 与 `script_candidates()` 走的是 Tauri 的 `resource_dir()`，mac 上自动落在 `DevDeck.app/Contents/Resources/` |
| 窗口尺寸 | `set_cleanup_size` 已弃用（切模块不再改窗口），没有平台分支 |

### 12.3 mac 路径现状（诚实标注）

- 不依赖应用目录的 harness（`.workbuddy`、`.qoder-cn`、`.dsh`、`.claude`、`.trae-cn`、`.qwen`、`.zcode`、`.pi` 这些点目录）在 mac 上路径相同，规则直接复用。
- Electron 类 harness 的 mac 路径（`~/Library/Application Support/<App>`、`~/Library/Logs/<App>`）按惯例登记了 `os: ["mac"]` 的 entry，**未经 mac 实机验证**；第一次在 mac 上跑时用 `--scan` 对一遍 `missing`，再把错的删掉、补上真实的。
- 沙箱/签名：脚本由 Rust spawn，不打包成独立可执行文件，mac 上不需要额外签名步骤；但 `node` 必须是用户自己装的（DevDeck 不带 node 运行时）。

### 12.4 如果以后要连 Linux

`PLATFORM` 已有 `linux` 分支：`{appdata}` 回落 `~/AppData/Roaming` 之类并不正确，需要给 Linux 补 `XDG_CONFIG_HOME` / `XDG_CACHE_HOME` / `XDG_STATE_HOME` 三行，规则条目再加一套 `os: ["linux"]`。目前不承诺 Linux。

## 13. 规则 v2（2026-11-11 晚）

用户把功能收窄成「只清 harness 自己一直膨胀的日志类数据」，据此重写 `harness-rules.json`：

- **移除夸克**：它的 1.29 GB 全是浏览器缓存（remote_resource_cache / Code Cache / pdf-cache），不属于 harness 日志；`ulog` 与 `Crashpad` 只有 79 MB 且会随浏览器版本更新自愈。整个 harness 从表里删掉。
- **新增 6 个 harness**：QoderWake（`.qoderwake-cn`，91.6 MB）、WorkBuddy 扩展（`%LOCALAPPDATA%\WorkBuddyExtension\Logs`，137.4 MB / 35 文件，最新 2026-07-17）、CodeBuddy（CrashReport dmp 38.5 MB + `.codebuddy/logs`）、ima.copilot（bugly 59 文件）、Coze（monitor）、DSH Desktop（`%APPDATA%\@deepseek-ai\dsh-desktop\logs`）。
- **补全 Trae CN 的日志点**：`logs`、`Crashpad`、`monitor`（原来只登记了 `logs`，且当天文件都在保留窗口内，所以显示 0）。
- **新判定模式 `logs-scan`**：QoderWake 的日志在 `data/native-cli/<hash>/logs/runs/*.log` 里，深度不固定，先在 root 下按名字找 `logs`/`log` 目录（`depth` 默认 3），再对每个 logs 目录的子项按 mtime 判定。
- **豆包不按后缀递归**：`User Data` 根下有 `Tea\tea.db\000626.log`、`Local Extension Settings\...\000003.log` 这类 LevelDB WAL，它们不是日志而是数据库的一部分，删了会丢数据。规则里只写三个明确目录（`sdk_storage/log`、`Monitor`、`Crashpad`），并在 harness 上写了 note。
- 结果：22 个 harness，默认可清 **2.92 GB / 6,106 文件 / 1,087 目录**，需确认项 0（夸克删掉后不再有 `risk: confirm` 的条目）。

## 14. 加新 harness 的步骤

1. 在 `scripts/harness-cleanup/harness-rules.json` 的 `harnesses` 里加一条：`{id, name, probes[], entries[], keep[]}`。
2. `probes` 写 1-3 个能证明「装了没有」的路径（用令牌）；`entries` 写日志/缓存目录，选 `mode`：`entries`（按子项 mtime 整项删）、`files`（删目录里的旧文件）、`cache`（清空内容留目录）、`cache-scan`（按 `cacheDirNames` 找缓存目录，`depth` 控制层数）、`logs-scan`（先找 `logs` 目录再按子项判定）、`updater-scan`（只挑更新包缓存子目录，见 §17）、`temp`（按 `tempPatterns` 白名单）。
3. 拿不准就先跑 `node scripts/harness-cleanup/cleanup.mjs --scan --keep-days 3 --only <id>`，看它统计出来的路径和体积对不对，再决定要不要删。
4. `keep` 里写清哪些是状态库（`.sqlite` / `.vscdb` / LevelDB 目录），界面上会显示「保留项与理由」。

## 15. 用户可改的脚本目录（2026-11-11 第二批）

装好的 exe 里那份 `resources/harness-cleanup/` 只当**模板**：启动时 `harness::ensure_user_scripts()` 把 `cleanup.mjs`、`harness-rules.json`、`README.md` 铺到用户可写目录，之后 `script_candidates()` 的第一顺位就是这一份。

- Windows：`%APPDATA%\DevDeck\harness-cleanup\`
- macOS：`~/Library/Application Support/DevDeck/harness-cleanup/`

所以改规则、改脚本不用重新打包安装：改完下一次扫描/清理就生效。安装目录那份保持只读，升级安装时会被覆盖。

**v3 起用户目录那份也会随版本更新**：以前是「文件存在就整个跳过」，结果发版新增的规则永远到不了老用户（用户目录那份在 `script_candidates()` 里排第一，会把打包的新版挡住）。现在分两种：

- `cleanup.mjs`（引擎）每次启动都以打包版本为准覆盖 —— 引擎必须和规则配套，否则新规则可能落到不认识的 `mode` 上；
- `harness-rules.json` 只在打包版本的 `version` 更大时覆盖（`copy_if_changed` 先比内容，一样就不写盘）。用户手改过规则的，把 `version` 往上加就不会被覆盖。

## 17. 规则 v3：安装包与旧版本（2026-11-12）

深度调查（见 §18）发现两件事：**`{caches}` 一个 entry 都没用上**（`~/Library/Caches` 在这台机器 7.7 GB，100 % 漏扫），以及**下载完的更新安装包从来没被清过**（18 个 `.dmg`/`.pkg`/`.zip` 合计 4.74 GiB）。

据此加了一个 harness `installers`（「安装包与旧版本」）和一个新判定模式：

- **`updater-scan`**：扫根目录的子目录，只把「明显是更新缓存」的挑出来整项当单元 —— 名字以 `-updater` / `.ShipIt` 结尾，或根下躺着 `update.zip` / `update-info.json` / `current.blockmap` 的（Trae CN 就是这种，名字没规律）。整项如果最近还有文件在保留窗口内就**不碰**，避免删掉正在下载/正在装的升级。
- 登记了三条：`{caches}`（mac）、`{appdata}/Caches`（mac）、`{localappdata}`（win）；外加 Qoder 两个 `updates/vN` 目录（`entries` 模式）。
- 实测这台机器上立即可清 **1.21 GiB**（qoder-cn-updater 657 MB、tradingview 210 MB、tongyi 187 MB、cron-web 126 MB、notion 100 MB、canva 12 MB），`@deepseek-aidsh-desktop-updater` 692 MB 和 `Trae CN` 1.2 GB 因为当天刚下过被保留窗口挡住 —— 这是预期行为，过几天就进可清列表。

刻意**没有**加进去的（属 §18 的 RISKY 档）：`~/Downloads` 里的安装包、`~/Library/Caches` 整体、`~/Library/Logs` 整体、`~/Library/Containers`、CrashReporter、Chrome/Safari 缓存。它们不是某个 app 的可再生缓存，清错了没法凭规则恢复。

## 18. 深度调查结论（2026-11-12，macOS 27.3 arm64 实测）

覆盖缺口（每条都 100 % 未扫）：

| 位置 | 实测体积 | 说明 |
| --- | --- | --- |
| `~/Library/Caches` | 7.7 GiB | `{caches}` 令牌定义了但零 entry 使用 → v3 已接 |
| electron-updater `*-updater` / `*/Caches/*-updater` | ~2.4 GiB | 下载完的更新包 → v3 已接 |
| Squirrel `*.ShipIt` | 6.7 MB～1.5 GB | 解包出来的新 .app → v3 已接 |
| `~/Downloads` 的 .dmg/.pkg/.zip | 1.1 GiB | RISKY，不做自动清理 |
| `~/.npm`、`~/Library/Caches/Cypress`、`pnpm`、`node-gyp` | ~1.8 GiB | 共享开发缓存，删了要重下，不做 |

引擎已知缺陷（读码确认，未在运行时验证 `--clean` 行为）：

- `keep` 只填进 JSON、不参与 `applyUnits`，实际不生效；`probes` 只驱动 status、不过滤清理。
- `entries` 模式「最新文件在窗口内就整项跳过」（newest-masking），会让一个刚写过的日志目录整个免疫。
- 体积用 `lstat.size` 而非 `st_blocks * 512`，对稀疏文件略偏小。
- `risk: 'confirm'` 机制在（`--include-confirm` + 界面「包含需确认项」），但 v2 起没有任何规则用它。
- 单次遍历 guard 40 万文件，超了静默截断。

## 16. 界面第二批（同一天）

- **体积地图**（方向 B 定稿）：台账上方一排块，面积 ∝ 可释放体积，按体积降序；最大块红色、中块 ink、占比 < 3% 的并成「其余 N 项」。点一块就在右栏看明细。
- **行内对比条**：台账「可释放」列下加一道横条，以最大那一行为满格，纯 ink，悬停给出「占最大项百分比 + 日志/缓存/临时构成」。
- **设置分三个二级 tab**：服务（扫描根目录/深度/Podman/探活/自启动/自愈）、清理（保留天数/每日自动/时间/上次执行/日志目录/脚本目录）、通用（外观/快捷键/应用）。清理 tab 与清理面板共用同一份 `cleanup-settings.json`。
- 清理面板：单条清理后按 id 合并回整张表（不再塌成一行）；台账行不再显示目录，明细里的路径整行可点（先按 `homeDir/dataDir/localDataDir/tempDir` 展开 `~`、`%APPDATA%` 再交给 `open_path`，因为后者不展开环境变量）；左右两栏可拖拽（260–560，宽度记在 localStorage）；切换模块不再改窗口尺寸。
