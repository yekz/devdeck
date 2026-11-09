/** DevDeck 共享类型：main 与 renderer 的唯一真相。 */

export type ServiceKind = 'command' | 'port' | 'podman' | 'service';

export type ServiceState =
  | 'running'
  | 'stopped'
  | 'starting'
  | 'stopping'
  | 'error'
  | 'unavailable';

export type ServiceAction = 'start' | 'stop' | 'restart';

/** 谁在跑：app=由本应用启动（可停止），external=端口被别的进程占着（只读）。 */
export type Owner = 'app' | 'external' | 'none';

export interface ServiceView {
  id: string;
  kind: ServiceKind;
  name: string;
  /** 分组名：项目目录名 / 项目配置里的 project / Podman（未注册）。 */
  project: string;
  state: ServiceState;
  owner: Owner;
  port?: number;
  url?: string;
  /** 第二行：vite · 前端 / mysql:8.0 / 上次退出码 0。 */
  subtitle: string;
  /** 右侧：:5173 / Up 17h / —。 */
  status: string;
  detail: string;
  canStart: boolean;
  canStop: boolean;
  /** 启动 DevDeck 时是否自动拉起（用户设置优先于项目配置）。 */
  autoStart: boolean;
  since: number;
  errorLine?: string;
  projectPath?: string;
  logsPath?: string;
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

export interface UiSettings {
  launchAtLogin: boolean;
  stopCommandsOnQuit: boolean;
  showUndeclaredContainers: boolean;
  errorIcon: boolean;
  /** 启动 DevDeck 时，是否拉起标记了自动启动的服务（总开关）。 */
  autoStartOnLaunch: boolean;
}

export interface Settings {
  scanRoots: string[];
  scanDepth: number;
  podman: PodmanSettings;
  ui: UiSettings;
  /** 每个服务的自动启动开关（用户在面板里改的，覆盖 devdeck.json 的值）。 */
  autoStart: Record<string, boolean>;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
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
  state: ServiceState;
}

export interface DevdeckApi {
  snapshot(): Promise<Snapshot>;
  onSnapshot(cb: (s: Snapshot) => void): () => void;
  act(serviceId: string, action: ServiceAction): Promise<ActionResult>;
  logs(serviceId: string, lines: number): Promise<string[]>;
  follow(serviceId: string | null): void;
  onLog(cb: (chunk: LogChunk) => void): () => void;
  openUrl(url: string): void;
  openPath(target: string): void;
  addScanRoot(dir: string): Promise<Settings>;
  removeScanRoot(dir: string): Promise<Settings>;
  pickDirectory(): Promise<string | null>;
  importProject(dir: string): Promise<ImportResult>;
  getSettings(): Promise<Settings>;
  setSettings(patch: DeepPartial<Settings>): Promise<Settings>;
  setAutoStart(serviceId: string, enabled: boolean): Promise<Settings>;
  refresh(): Promise<Snapshot>;
  theme(): Promise<'light' | 'dark'>;
  onTheme(cb: (theme: 'light' | 'dark') => void): () => void;
  onView(cb: (payload: { view: 'panel' | 'settings'; serviceId?: string }) => void): () => void;
  hide(): void;
  quit(): void;
  panelResize(wide: boolean): void;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};
