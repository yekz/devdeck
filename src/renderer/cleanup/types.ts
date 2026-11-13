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
