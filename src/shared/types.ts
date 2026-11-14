/** DevDeck 共享类型：main 与 renderer 的唯一真相。 */

export type ServiceKind = 'command' | 'port' | 'podman' | 'service' | 'batch';

export type ServiceState =
  | 'running'
  | 'stopped'
  | 'starting'
  | 'stopping'
  | 'error'
  | 'unavailable'
  /** 端口被别的进程占着：没在为我们服务，但可以直接强启。 */
  | 'blocked';

/** start-force：端口被占时，先结束占用进程再启动。 */
export type ServiceAction = 'start' | 'stop' | 'restart' | 'start-force';

/**
 * 谁在跑（与 Rust 侧 registry 写入的字符串一一对应）：
 * managed=刚扫描进来还没动过；devdeck=由本应用启动（可停止）；
 * external=端口被别人的进程占着（只读，可强启）；podman=未在 devdeck.json 里声明的容器。
 * 旧声明写成 'app' | 'none'，这两个值后端从来不会产出，是靠字符串比较硬撑着的假类型。
 */
export type Owner = 'managed' | 'devdeck' | 'external' | 'podman';

export interface ServiceView {
  id: string;
  kind: ServiceKind;
  name: string;
  /** 分组名：容器类服务统一进「全局」，其余按项目名。 */
  project: string;
  state: ServiceState;
  owner: Owner;
  port?: number;
  url?: string;
  /** 第二行：vite · 前端 / mysql:8.0 / 上次退出码 0。 */
  subtitle: string;
  /** 右侧：:5173 / Up 17h / —（稳定标签）。 */
  status: string;
  /** 瞬时探活 / 认领 / 重启提示（区别于稳定的 status 标签）。 */
  probe?: string;
  detail: string;
  canStart: boolean;
  canStop: boolean;
  /** 启动 DevDeck 时是否自动拉起（用户设置优先于项目配置）。 */
  autoStart: boolean;
  /** 挂掉后是否自动重启（用户设置优先于项目配置）。 */
  autoRestart: boolean;
  /** 批量行（type:"batch"）：一次替用户点它 members 里的全部成员。 */
  batch: boolean;
  /** 批量行包含的成员服务 id。 */
  members: string[];
  /** 成员行指向它所属的批量行；界面据此缩进。 */
  parent?: string | null;
  /** 端口被外部进程占用时的端口与 pid（点击启动会提示是否结束它）。 */
  blockedPort?: number;
  blockedPid?: number;
  /** 占用这个端口的全部进程。 */
  blockedPids?: number[];
  /** 实时占用：CPU 百分比（整棵进程树 / 容器）。 */
  cpuPct?: number;
  /** 实时占用：内存字节数。 */
  memBytes?: number;
  /** 最近几行输出（列表最后一列），最多 3 行。 */
  tail?: string[];
  ports?: number[];
  pids?: number[];
  entries?: { port: number; label?: string | null; url?: string | null; hint?: string | null; live: boolean }[];
  since: number;
  errorLine?: string;
  projectPath?: string;
  logsPath?: string;
  /** true = 来自上次缓存、后台还没核对完。 */
  stale?: boolean;
  order: number;
}

export interface GroupView {
  name: string;
  path?: string;
  services: ServiceView[];
}

export interface PodmanStatus {
  available: boolean;
  distro: string;
  error?: string;
}

export interface ConfigError {
  path: string;
  message: string;
}

export interface Snapshot {
  groups: GroupView[];
  podman: PodmanStatus;
  runningCount: number;
  totalCount: number;
  lastTick: number;
  configErrors: ConfigError[];
  settings: Settings;
}

export interface PodmanSettings {
  enabled: boolean;
  distro: string;
  /** rootful：这台机器上容器在 root 的 podman 域里。 */
  rootful: boolean;
}

/** 面板内切换主视图的快捷键，写法与全局快捷键一致（Super=Cmd/Win）。空串=禁用。 */
export interface ViewShortcuts {
  panel: string;
  cleanup: string;
  settings: string;
}

export interface UiSettings {
  launchAtLogin: boolean;
  stopCommandsOnQuit: boolean;
  showUndeclaredContainers: boolean;
  errorIcon: boolean;
  /** 启动 DevDeck 时，是否拉起标记了自动启动的服务（总开关）。 */
  autoStartOnLaunch: boolean;
  /** 定时探活：已启动服务定期确认还在应答 */
  healthCheck: boolean;
  /** 打开/收起面板的全局快捷键，如 "Alt+Shift+D"；空字符串表示不启用。 */
  hotkey: string;
  /** auto = 跟随系统；light / dark 固定主题 */
  theme: 'auto' | 'light' | 'dark';
  /** 面板内 Cmd/Ctrl + 1/2/3 切换 服务/清理/设置（可改） */
  viewShortcuts: ViewShortcuts;
}

export interface Settings {
  scanRoots: string[];
  scanDepth: number;
  podman: PodmanSettings;
  ui: UiSettings;
  /** 每个服务的自动启动开关（用户在面板里改的，覆盖 devdeck.json 的值）。 */
  autoStart: Record<string, boolean>;
  /** 每个服务的挂掉自动重启开关（用户改的，覆盖 devdeck.json 的值）。 */
  autoRestart: Record<string, boolean>;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/** 「新增项目」预览：只扫描、不落盘，用户勾选后再写 devdeck.json。 */
export interface ImportService {
  id: string;
  type: string;
  name?: string;
  cmd?: string;
  port?: number;
  shell?: string;
}

export interface ImportPreview {
  project: string;
  services: ImportService[];
}

export interface ImportResult {
  ok: boolean;
  written?: string;
  services?: number;
  error?: string;
}

export interface LogChunk {
  serviceId: string;
  lines: string[];
  state?: ServiceState;
}

export interface AppLogLine {
  at: number;
  text: string;
}

/** MCP / 控制 API 的自描述信息：底栏状态与「MCP 接入」弹窗用 */
export interface McpInfo {
  ready: boolean;
  port: number | null;
  controlFile: string;
  serverPath: string;
  addCommand: string;
  jsonSnippet: string;
  tools: string[];
}

export type Platform = 'windows' | 'macos' | 'linux';

export interface DevdeckApi {
  appLog(lines?: number): Promise<AppLogLine[]>;
  clearAppLog(): Promise<void>;
  snapshot(): Promise<Snapshot>;
  onSnapshot(cb: (s: Snapshot) => void): () => void;
  act(serviceId: string, action: ServiceAction): Promise<ActionResult>;
  logs(serviceId: string, lines: number): Promise<string[]>;
  follow(serviceId: string | null): void;
  onLog(cb: (chunk: LogChunk) => void): () => void;
  openUrl(url: string): void;
  openPath(target: string): void;
  openLogFile(serviceId: string): void;
  addScanRoot(dir: string): Promise<Settings>;
  removeScanRoot(dir: string): Promise<Settings>;
  pickDirectory(): Promise<string | null>;
  previewProject(dir: string): Promise<ImportPreview>;
  importProject(dir: string, services?: string[]): Promise<ImportResult>;
  getSettings(): Promise<Settings>;
  setSettings(patch: DeepPartial<Settings>): Promise<Settings>;
  setAutoStart(serviceId: string, enabled: boolean): Promise<Settings>;
  /** 录入的快捷键交给主进程校验并注册；失败时抛错（组合被占用等） */
  setHotkey(spec: string): Promise<Settings>;
  setAutoRestart(serviceId: string, enabled: boolean): Promise<Settings>;
  refresh(): Promise<Snapshot>;
  /** MCP server 的接入信息（端口可能晚于首屏就绪） */
  mcpInfo(): Promise<McpInfo>;
  /** 当前平台：设置页据此隐藏 WSL 专属项 */
  platform(): Promise<Platform>;
  theme(): Promise<'light' | 'dark'>;
  onTheme(cb: (theme: 'light' | 'dark') => void): () => void;
  onView(cb: (payload: { view: 'panel' | 'settings'; serviceId?: string }) => void): () => void;
  hide(): void;
  quit(): void;
  panelResize(wide: boolean): void;
  cleanupSize(on: boolean): void;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};
