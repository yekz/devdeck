import { invoke } from '@tauri-apps/api/core';
import type { CleanupLogMeta, CleanupScan, CleanupSettings } from './types';

/** 清理模块的全部后端入口。清理逻辑本身在 scripts/harness-cleanup/cleanup.mjs（exe 外）。 */
export const cleanupApi = {
  /** 扫描要磁盘遍历，只在用户手点「重新扫描」或自动清理前调用 */
  scan: (keepDays: number, only?: string, includeConfirm = false) =>
    invoke<CleanupScan>('harness_scan', { keepDays, only: only ?? null, includeConfirm }),
  clean: (keepDays: number, only?: string, includeConfirm = false, trigger = 'manual') =>
    invoke<CleanupScan>('harness_clean', { keepDays, only: only ?? null, includeConfirm, trigger }),
  /** 上次扫描结果（面板打开时先贴它，不重扫） */
  lastScan: () => invoke<CleanupScan | null>('harness_last_scan'),
  settings: () => invoke<CleanupSettings>('harness_settings'),
  setSettings: (patch: Partial<CleanupSettings>) =>
    invoke<CleanupSettings>('harness_set_settings', { patch }),
  logIndex: () => invoke<CleanupLogMeta[]>('harness_log_index'),
  logRead: (file: string) => invoke<string>('harness_log_read', { file }),
  /** 在资源管理器里打开日志目录 */
  openLogDir: () => invoke<void>('harness_open_log_dir'),
};
