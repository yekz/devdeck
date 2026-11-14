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

**执行不中断**：单个文件删除失败（占用/权限/长路径）只记录，不中断整轮；`\\?\` 长路径前缀（`.qoder-cn\logs\runs` 有 987 个目录，部分路径超 260 字符）。`lp()` 对 UNC 路径另做处理：`\\server\share` 要转成 `\\?\UNC\server\share`，直接拼 `\\?\` 会得到非法前缀。当前规则里没有 UNC 路径，这是给网络盘/映射盘留的边界（单测覆盖）。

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

> 2026-11-13 补：这份「永不删除」以前只是**展示层约定**，`keep` 列表和 `isProtectedPath` 都没接进删除判定，
> 而 `entries` 模式整目录 `recursive` 删时只检查了「目录名是否受保护」，子目录里混一个 `.sqlite` 就会被一起带走
> （数据丢失级）。现已修：① `keep` 展开成路径集合注入 `isProtectedPath`，删除时真正生效；② `entries` 遇到
> 受保护**目录名**整棵跳过，遇到受保护**文件**退化为逐文件清理，绝不整目录删；③ `keep` 是硬性安全边界，
> 例外必须由 rules **显式声明**——在 keep 子树里又写一条更深的 entry（如 `zcode/cli/plugins/cache`，其 keep
> 的 why 明写「只清其中的 cache 目录」）才算作者主动开的口子；`cache-scan` 动态发现出来的缓存目录不算，
> 否则 doubao 的 `sandbox_runtime`（why「删了要重装组件」）会被脚本推断推翻。回归测试见
> `tests/cleanup.test.mjs`；Windows 路径层（`lp()` / `normPath()` / `isProtectedPath()` 等）另见
> `tests/cleanup-path.test.mjs`，两批都经 `scripts/test-all.mjs` 枚举进 `npm test`。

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
| 规则 | `scripts/harness-cleanup/harness-rules.json` | harness 的路径/模式/保留项（v6 共 40 个），加 harness 只改这里 |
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
- `npm test`（经 `scripts/test-all.mjs` 显式枚举 `tests/*.test.mjs`）：**23 条 JS 用例全过** —— `tests/cleanup.test.mjs` 11 条（「entries 不删 .sqlite」「keep 真生效」「carveout 不误伤」「长路径 / 只读文件」「totals.removed」「status 语义」等）+ `tests/cleanup-path.test.mjs` 12 条（UNC/盘符长路径前缀、分隔符与大小写、`isProtectedPath`/`isDeletableRoot`/`matchTemp`、import 不触发扫描、Rust 式 spawn 仍输出 JSON）；再跑 `cargo test`（103 passed）。`npm run test:cleanup` 只跑 JS 那批。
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
| 长路径 | `lp()` 只在 Windows 加 `\\?\` 前缀；UNC 走 `\\?\UNC\` 分支（幂等） |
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

## 12.4 规则 v4（2026-11-12）

v4 是一次「把深度调查的结论落地」的版本：`keep` 真正生效（此前只写进 JSON 给界面看，删除时完全不看，靠 `PROTECTED_EXT` 兜底）、去掉三条重复条目、豆包/DSH Desktop/Codex 的 macOS 路径补齐、体积改用 `st_blocks`、遍历截断不再静默。详见 §18。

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

### v4 落地了什么（2026-11-12）

调查结论不是只写在这里 —— 下面这些已经改进规则/引擎：

| 发现 | 处置 |
| --- | --- |
| `keep` 只写进 JSON、删除时完全不看（**真·数据丢失风险**，例如 QoderCN 的 2.7 GB `main.sqlite` 只靠 `PROTECTED_EXT` 挡着） | 生效：`walk` 跳过保留项、`entries` 模式遇到目录内压着保留项就整项不动、`applyUnits` 再拦一道。语义是「keep 只挡顺带扫到的旁支」——规则显式点名一条落在保留目录里的条目（如 `~/.zcode/cli/plugins/cache`）照样执行 |
| 三条重复条目（Trae CN / OpenCode / 千问的 logs 各登记了「无约束 + mac-only」两份） | 删掉 mac-only 那份（`{appdata}` 在 mac 上本来就指向 Application Support，无约束那条已经覆盖） |
| 豆包 4 条 `{localappdata}/Doubao/User Data/...` 在 mac 上指向不存在的目录 | 标成 `os:["win"]`；mac 补 `cache-scan {appdata}/Doubao`（GPU 缓存）+ `gecko_cache` + `hot_fix`，并把 `Default` / `sandbox_runtime` 加进 keep。mac 上从 0 变成可清 436 MB |
| DSH Desktop 唯一的缓存条目是 win-only，mac 上它自己 57 MB 缓存永远不清 | 补 `cache-scan {appdata}/@deepseek-ai/dsh-desktop`（无 os 限制，两端共用同一层） |
| `{caches}` 令牌零使用 | 接上：installers harness（`updater-scan`）+ Codex 的 `{caches}/Codex` |
| 体积用 `st_size` | 改 `st_blocks * 512`（Windows 仍用 size），和 `du` 对得上；可清总体积从 1.21 GB 变 1.27 GB |
| 遍历超过 40 万文件静默截断 | 不再静默：`totals.truncated` + 每条 entry 的 `truncated` 都会报出来 |

规则版本 3 → 4，harness 仍 23 个；本机可清从 **1.21 GB → 1.79 GB**。

### 刻意没改的三处

- **`entries` 模式的 newest-masking**（目录里只要有一个文件在保留窗口内就整项跳过）：这是模式本身的语义（不切碎跨天的会话），不是 bug。要「清掉活跃目录里的旧文件」就用 `files` 模式，它本来就是逐文件判定。
- **`probes` 不参与清理过滤**：`probes` 只回答「装没装」。反过来用它会坏事 —— 卸载后留下的日志残留正是最该清的，按 probe 过滤等于永远不清。
- **`risk: 'confirm'` 机制闲置**：机制在（`--include-confirm` + 界面「包含需确认项」），但当前没有规则值得让用户二次确认 —— 删的都是 app 自己可再生的缓存。

### 引擎仍存的已知限制

- 共享开发缓存（`~/.npm` 729 MB、`~/Library/Caches/Cypress` 642 MB、`pnpm` 311 MB、`node-gyp` 125 MB）没有纳入：它们不属于任何一个 harness，删了要重新下载，属于「你自己决定」而不是「顺手清掉」。要的话单独加一类 `dev-caches` 并默认需确认。
- `~/Downloads` 里的安装包同理：风险太高，不做自动清理。
- mac 上 `{appdata}` 与 `{localappdata}` 是同一个目录，`display()` 回显时统一写成 `{appdata}`，路径本身没错，只是看不出原本写的是哪个令牌。

## 19. 规则 v5：常见应用全面审计（2026-11-12 第二轮，macOS 实测）

按「这台电脑里常见的应用日志/缓存还有哪些能清」重新扫了一遍 `{appdata}`/`{caches}` 前几大目录，逐个核实结构与活跃度（`find -newermt` 计数），新增 14 个 mac-only harness：

| harness | 清什么 | 实测 |
|---|---|---|
| lark 飞书 | `update`（更新包 1.8G）、`{caches}/LarkShell/aha` 内核缓存、GPU 着色器缓存；keep sdk_storage/sandbox_runtime/PC_Gadget | 2.43 GB |
| wechatdevtools 微信开发者工具 | hash 目录里的 WeappCache/Vendor/ForeignPkgs/Plugin（含 255 MB 的 devtools dmg）；Partitions 为 confirm（含小程序调试会话） | 1.11 GB |
| qianfan 千帆 | `log` 198 MB + Electron 缓存；lightsandbox 为 confirm | 258 MB + 544 MB confirm |
| zspace | cache-scan + `logs` files（main.log 15 MB 这类） | 468 MB |
| bilibili | cache-scan；keep resource/databases | 249 MB |
| gitkraken | `versions` 历史版本（4 份 ×45 MB），符号链接在用的那份自动保护 | 135 MB（3 份） |
| googleupdater | 只点名 `crx_cache`（整目录 entries 会被活跃的 updater.log 屏蔽；files 会误删 prefs.json） | 292 MB |
| homebrew | `{caches}/Homebrew/downloads`（bottle tar.gz + manifest） | 335 MB |
| wetype 微信输入法 | `DictUpdate` 词库更新包；keep userDict | 173 MB |
| adunamis | Adobe 遥测 GUID 队列 | 205 MB |
| xmpclient | pending 里的旧安装包 zip | 164 MB |
| baidunetdisk | cache-scan | 25 MB |
| pcsuite | `log` entries | 28 MB |
| devcaches | 共享开发缓存（uv archive-v0 1.1 GB、npm _cacache 333 MB、node-llama-cpp models 318 MB、chrome-devtools-mcp 213 MB、node-gyp 125 MB、Adobe CCX 151 MB、Squeezer node 141 MB、pnpm、Cypress）——**全部 `risk:"confirm"`**，默认只展示不动手 | 2.4 GiB confirm |

引擎配套改动：
- `protectSymlinkTargets` 修正：链接可能不在被扫目录那一层（GitKraken 的 `gk-insiders` 在父目录），现在连父目录一起扫，并把目标及其各级祖先（到 root 为止）全部入集合。实测 4 个版本只剩 3 个历史版本，在用版本被保护。
- `devcaches` 的 `files` 条目按真实结构定 depth（npm content-v2 是 4 层、uv archive-v0 直接 entries、pnpm v12 6 层）。

刻意不碰的：`Quark`/`Chrome`/`Safari` 浏览器缓存（391 MB，删了丢登录态与离线页）、`~/Downloads`（1.1 GB，用户文件）、`~/Library/Containers`、`clash-verge` 的 geoip 库、`SketchUp` 整目录（同级有 .lic 授权文件，只 WebCache 一个名字没进通用 cacheDirNames，量小 47 MB 放弃）、微信开发者工具 Partitions 默认不删（2.5 GB 但含用户小程序调试数据，走 confirm）。

规则版本 4 → 5，harness 23 → 37；本机 `--scan --keep-days 3`：**reclaim 1.79 GB → 7.72 GB，另有 2.88 GB confirm 项**。

## 20. 规则 v6：Windows 本机审计补全（2026-11-14）

v5 的 37 个 harness 里有 14 个是纯 `os:["mac"]`（飞书 / 微信开发者工具 / 千帆 / zspace / B站 / GitKraken / GoogleUpdater / Homebrew / 微信输入法 / Adobe 遥测 / 百度网盘 / 手机管家 / 共享开发缓存）——`probes` 多用 `{appdata}/X`，在 Windows 上目录也存在，所以界面显示「已安装」，但 `run()` 会跳过全部 mac entry，`reclaim=0`，纯空转。

### 20.1 Windows 令牌陷阱（写规则前必须知道）

`expand()` 在 Windows 上：`{appdata}`=%APPDATA%（Roaming）、`{localappdata}`=`{caches}`=`{logs}`=%LOCALAPPDATA%、`{home}`=%USERPROFILE%、`{temp}`=%TEMP%。所以 mac 规则里的 `{caches}/LarkShell`、`{logs}/WorkBuddy` 若只把 `os` 改成 `["win"]`，会指向 `%LOCALAPPDATA%\LarkShell`（多数不存在），而真实数据在 `%APPDATA%\LarkShell`。**不能批量把 os 改成 win**：`{appdata}/X` 型可直接放开，`{caches}/X`、`{logs}/X` 型必须重写或放弃。

### 20.2 落地清单（只改 harness-rules.json，不动引擎）

| 动作 | harness | 说明 |
|---|---|---|
| 放开 `os:["win","mac"]` | `zspace` | 现有 2 条 `{appdata}/zspace` 路径 Windows 天然正确；补 `Crashpad/reports` 窄 `files`；`keep` 加 `15609008651`（用户配置）与 `db`（账号状态库） |
| 放开 `os:["win","mac"]` | `wechatdevtools` | 主缓存 + `Partitions`（仍 `risk:confirm`）。注意 `Partitions` 不能同时写进 `keep`：同一路径会让 `localKeep` 置空、且 `isKeptGlobal` 把整棵判保护，声明了可确认清理却永不生效 |
| 放开 `os:["win","mac"]` | `lark` | 两个 shader 缓存；另补 `CodeCache`/`ShaderCache` 两条窄 `files`（`cacheDirNames` 里是「Code Cache」带空格，LarkShell 是 `CodeCache` 无空格，cache-scan 命中不了，窄路径比改全局白名单安全） |
| 新增 `files` | `temp` | `{localappdata}/CrashDumps`（WER 转储，单文件按 mtime） |
| 新增 `files` | `dsh` / `workbuddy` | 只点名 `{home}/.dsh/cache`、`{home}/.workbuddy/cache`，**绝不指向根**（根下有 `orchestrator.sqlite` / `sessions` / `projects` / `file-history`） |
| 新增模式 | `tempPatterns` | 加 `dsh-subprocess-*`；绝不放宽成 `*`（`matchTemp` 是子项全名匹配，会把进行中的安装器一起删） |
| 新 harness | `eagle` | `eagle-temp` 是缩略图/预览缓存但重建有成本 → `risk:confirm`；`keep` 保护 `Plugins`/`Storage` |
| 新 harness | `quark` | `{localappdata}/Quark/User Data` 只走 `cache-scan depth:2`；**绝不对该目录用 `mode:files`**（History / Favicons / `quark_leveldb_storage` 不在保护名单，会丢浏览历史） |
| 新 harness | `chromium` | `Chromium/User Data` 与 `Google/Chrome for Testing/User Data` 的 `cache-scan depth:1` + `Safe Browsing` 窄 `files`；不碰主 Chrome 用户数据 |

### 20.3 刻意不碰（诱人但风险高）

`%PROGRAMDATA%\Tencent`（1.1 GB，大量活跃 `.db` 且需管理员）、`.workbuddy` 根（3 GB 会话/项目状态）、`Quark/User Data/Default` 用 files、`ms-playwright` 整棵（已安装浏览器二进制）、`D3DSCache`（全 <3d，零收益）、`{temp}` 整目录或通配符、以及任何「按后缀在应用数据根递归」。

### 20.4 验证

- 规则版本 5 → 6，harness 37 → 40，Windows 生效 entry 63 → 81。
- 用真实引擎导出**完整**计划删除单元（临时放开 `samples` 上限，零逻辑改动）：4526 个单元 / 1.38 GB，扫描状态库 / 会话 / 凭据 / 程序体等危险信号命中 **0 条**。
- 全量 `--scan --keep-days 3`：`reclaim 877 MB → 2.05 GB`，`confirm 331 MB`（Eagle 等），`truncated=false`。增量来自规则覆盖变多，不是护栏放松。
- `npm test`：Rust 116 / 0 failed，JS 23 / 23；`tsc --noEmit` = 0。

规则改动理论上不需重编译 exe（`cleanup.mjs` 每次 `readFileSync(RULES_PATH)`，安装目录下 `resources/harness-cleanup/` 是运行时模板）；v6 随新安装包分发，便于用户直接拿到新规则。
