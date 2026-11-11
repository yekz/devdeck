import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ActionResult, AppLogLine, DevdeckApi, ImportPreview, ImportResult, LogChunk, McpInfo, Platform, ServiceAction, Settings, Snapshot } from '../shared/types';

let followId: string | null = null;
const logSubs = new Set<(chunk: LogChunk) => void>();
let logTimer: number | undefined;

/** 面板收起时（用户在看别的窗口）没必要每 700ms 拉一次 400 行日志：那是纯烧 IPC 和电。 */
function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

function pumpLogs() {
  if (logTimer !== undefined) return;
  logTimer = window.setInterval(async () => {
    if (!followId || logSubs.size === 0 || !visible()) return;
    const id = followId;
    try {
      const lines = await invoke<string[]>('get_logs', { id, lines: 400 });
      for (const cb of logSubs) cb({ serviceId: id, lines });
    } catch {
      /* 服务消失时就安静地停 */
    }
  }, 900);
}

function detectTheme(): 'dark' | 'light' {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function watchTheme(cb: (theme: 'dark' | 'light') => void): () => void {
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (!mq) return () => undefined;
  const onChange = () => cb(mq.matches ? 'dark' : 'light');
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

// 托盘菜单里的「刷新项目」：以前失败是完全静默的，用户只看到「点了没反应」
void listen('devdeck:refresh', async () => {
  try {
    await invoke('refresh');
  } catch (e) {
    console.error('刷新项目失败', e);
  }
});

export const api: DevdeckApi = {
  snapshot: () => invoke<Snapshot>('get_snapshot'),
  appLog: (lines = 300) => invoke<AppLogLine[]>('get_app_log', { n: lines }),
  clearAppLog: () => invoke<void>('clear_app_log'),
  act: (id: string, action: ServiceAction) => invoke<ActionResult>('act', { id, action }),
  logs: (id: string, lines: number) => invoke<string[]>('get_logs', { id, lines }),
  follow: (id: string | null) => {
    followId = id;
    pumpLogs();
  },
  onLog: (cb: (chunk: LogChunk) => void) => {
    logSubs.add(cb);
    pumpLogs();
    return () => {
      logSubs.delete(cb);
    };
  },
  openUrl: (url: string) => invoke<void>('open_url', { url }),
  openPath: (path: string) => invoke<void>('open_path', { path }),
  openLogFile: (id: string) => invoke<void>('open_log_file', { id }),
  pickDirectory: () => invoke<string | null>('pick_directory'),
  addScanRoot: (dir: string) => invoke<Settings>('add_scan_root', { dir }),
  removeScanRoot: (dir: string) => invoke<Settings>('remove_scan_root', { dir }),
  previewProject: (dir: string) => invoke<ImportPreview>('preview_project_dir', { dir }),
  importProject: (dir: string, services?: string[]) =>
    invoke<ImportResult>('import_project_dir', { dir, services }),
  getSettings: () => invoke<Settings>('get_settings'),
  // 只发改动到的字段：后端做深合并，不再整表覆盖
  setSettings: (patch: Partial<Settings>) => invoke<Settings>('set_settings', { patch }),
  setHotkey: (spec: string) => invoke<Settings>('set_hotkey', { spec }),
  setAutoStart: (serviceId: string, enabled: boolean) => invoke<Settings>('set_auto_start', { serviceId, enabled }),
  setAutoRestart: (serviceId: string, enabled: boolean) =>
    invoke<Settings>('set_auto_restart', { serviceId, enabled }),
  refresh: () => invoke<Snapshot>('refresh'),
  mcpInfo: () => invoke<McpInfo>('get_mcp_info'),
  platform: () => invoke<Platform>('get_platform'),
  theme: () => Promise.resolve(detectTheme()),
  // 以前这里是 `() => () => undefined` 的空实现：主题变了通知不到订阅者
  onTheme: (cb: (theme: 'dark' | 'light') => void) => watchTheme(cb),
  quit: () => invoke<void>('quit_app'),
  hide: () => invoke<void>('hide_panel'),
  panelResize: (wide: boolean) => invoke<void>('set_wide', { wide }),
  cleanupSize: (on: boolean) => invoke<void>('set_cleanup_size', { on }),
  onSnapshot: (cb: (snapshot: Snapshot) => void) => {
    const un = listen<Snapshot>('devdeck:snapshot', (event) => cb(event.payload));
    return () => {
      void un.then((f) => f());
    };
  },
  onView: (cb: (payload: { view: 'panel' | 'settings'; serviceId?: string }) => void) => {
    const un = listen<{ view: 'panel' | 'settings'; id?: string }>('devdeck:view', (event) =>
      cb({ view: event.payload.view, serviceId: event.payload.id }),
    );
    return () => {
      void un.then((f) => f());
    };
  },
};
