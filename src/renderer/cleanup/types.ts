/** Harness Cleanup 的数据形状，与 scripts/harness-cleanup/cleanup.mjs 的 stdout 契约一一对应。 */

export type CleanupKind = 'log' | 'cache' | 'temp';

export interface CleanupSample {
  path: string;
  bytes: number;
  files: number;
  kind: 'file' | 'dir';
}

export interface CleanupEntry {
  /** 声明路径（~ / %APPDATA% 缩写） */
  path: string;
  mode: string;
  risk: 'safe' | 'confirm';
  /** 会被删掉的体积 / 文件数 / 目录数 */
  bytes: number;
  /** risk=confirm 且用户没勾选「包含需确认项」时，这部分体积只展示、不动 */
  confirmBytes: number;
  pending: boolean;
  files: number;
  dirs: number;
  /** 命中多少个子项（runs 目录那种目录级模式） */
  units: number;
  /** 这条路径下扫到的总体积（含保留部分） */
  scanBytes: number;
  scanFiles: number;
  note: string;
  samples: CleanupSample[];
}

export interface CleanupGroup {
  kind: CleanupKind;
  bytes: number;
  files: number;
  dirs: number;
  reclaim: number;
  entries: CleanupEntry[];
}

export interface CleanupKeep {
  path: string;
  bytes: number;
  why: string;
}

export interface CleanupHarness {
  id: string;
  name: string;
  /** installed = 有东西可清；empty = 装了但没得清；missing = 未安装 */
  status: 'installed' | 'empty' | 'missing';
  probes: { path: string; exists: boolean }[];
  reclaim: number;
  /** 该 harness 下「需确认」的体积（默认不清理） */
  confirmBytes: number;
  files: number;
  dirs: number;
  groups: CleanupGroup[];
  keep: CleanupKeep[];
}

export interface CleanupScan {
  ok: boolean;
  action: 'scan' | 'clean';
  dryRun: boolean;
  trigger: string;
  keepDays: number;
  cutoff: string;
  scannedAt: string;
  includeConfirm: boolean;
  totals: { reclaim: number; files: number; dirs: number; bytes: number; confirm: number; removed?: number };
  items: CleanupHarness[];
  failed: { path: string; error: string }[];
  logPath: string | null;
  runId?: string;
}

export interface CleanupSettings {
  keepDays: number;
  autoEnabled: boolean;
  autoTime: string;
  lastAutoDate: string | null;
}

export interface CleanupLogMeta {
  id: string;
  file: string;
  trigger: string;
  startedAt: string;
  finishedAt: string;
  keepDays: number;
  reclaim: number;
  removed: number;
  failed: number;
}

/** cleanup.mjs 通过 stderr 逐行吐出的进度（Rust 侧转成 devdeck:cleanup-progress 事件）。
 *  扫描与清理都会发；后台自动清理也发，所以前端不能只靠自己的 busy 状态来判断。 */
export interface CleanupProgress {
  type: 'progress';
  phase: 'plan' | 'delete';
  action: 'scan' | 'clean';
  trigger: string;
  /** 当前 harness 名字（阶段展示用） */
  harness: string;
  /** 已完成 / 全部 harness 数 */
  index: number;
  total: number;
  /** 累计已处理字节 / 文件数 */
  bytes: number;
  files: number;
  /** 当前 harness 内已处理字节 / 总量 */
  harnessBytes: number;
  harnessTotal: number;
  /** 正在处理的路径（已压成 {token} 短路径） */
  path: string;
  /** 毫秒 */
  elapsed: number;
  /** 0-100，按 harness 均分 + 当前 harness 内占比 */
  percent: number;
  runId?: string;
}

/** 当前轮的进度快照（来自后端广播，也可能来自后台自动清理）。 */
export interface ProgressView {
  runId: string;
  action: 'scan' | 'clean';
  trigger: string;
  phase: 'plan' | 'delete';
  harness: string;
  percent: number;
  bytes: number;
  files: number;
  elapsed: number;
  path: string;
  /** 最近几条正在处理的路径，做成滚动的「当前动作」流水 */
  recent: string[];
}

/** 一轮 scan / clean 结束（含后台自动清理）后广播，前端据此刷新台账与日志。 */
export interface CleanupDone {
  runId: string;
  action: 'scan' | 'clean';
  trigger: string;
  /** 手动单条清理时有值：结果只含这一个 harness，前端要 merge 而非整表替换 */
  only?: string | null;
  /** 引擎本轮的完整结果（与 stdout 那行 JSON 同构） */
  result: CleanupScan;
}
