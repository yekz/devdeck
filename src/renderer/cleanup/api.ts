import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  CleanupDone,
  CleanupLogMeta,
  CleanupProgress,
  CleanupScan,
  CleanupSettings,
} from './types';

/** 每轮一个短 id：前端先生成，传给后端，广播事件原样带回来。
 *  这样「我点的这轮」和后台定时器那轮就能分开处理。 */
export function newRunId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** 清理模块的全部后端入口。清理逻辑本身在 scripts/harness-cleanup/cleanup.mjs（exe 外）。 */
export const cleanupApi = {
  /** 扫描要磁盘遍历，只在用户手点「重新扫描」或自动清理前调用 */
  scan: (keepDays: number, only?: string, includeConfirm = false, runId = newRunId()) =>
    invoke<CleanupScan>('harness_scan', { keepDays, only: only ?? null, includeConfirm, runId }),
  clean: (keepDays: number, only?: string, includeConfirm = false, trigger = 'manual', runId = newRunId()) =>
    invoke<CleanupScan>('harness_clean', { keepDays, only: only ?? null, includeConfirm, trigger, runId }),
  /** 上次扫描结果（面板打开时先贴它，不重扫） */
  lastScan: () => invoke<CleanupScan | null>('harness_last_scan'),
  settings: () => invoke<CleanupSettings>('harness_settings'),
  setSettings: (patch: Partial<CleanupSettings>) =>
    invoke<CleanupSettings>('harness_set_settings', { patch }),
  logIndex: () => invoke<CleanupLogMeta[]>('harness_log_index'),
  logRead: (file: string) => invoke<string>('harness_log_read', { file }),
  /** 在资源管理器里打开日志目录 */
  openLogDir: () => invoke<void>('harness_open_log_dir'),
  /** 清理脚本逐行 stderr → Rust 转发的实时进度（扫描 / 清理 / 后台自动清理都会发） */
  onProgress: (cb: (p: CleanupProgress) => void) => {
    const un = listen<CleanupProgress>('devdeck:cleanup-progress', (event) => cb(event.payload));
    return () => void un.then((f) => f());
  },
  /** 一轮跑完（含定时器发起的自动清理）：前端重读台账和日志索引 */
  onDone: (cb: (d: CleanupDone) => void) => {
    const un = listen<CleanupDone>('devdeck:cleanup-done', (event) => cb(event.payload));
    return () => void un.then((f) => f());
  },
};
