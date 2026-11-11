import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ActionResult, AppLogLine, DevdeckApi, ImportResult, LogChunk, McpInfo, Platform, ServiceAction, Settings, Snapshot } from '../shared/types';

let followId: string | null = null;
const logSubs = new Set<(chunk: LogChunk) => void>();
let logTimer: number | undefined;

function pumpLogs() {
  if (logTimer !== undefined) return;
  logTimer = window.setInterval(async () => {
    if (!followId || logSubs.size === 0) return;
    const id = followId;
    try {
      const lines = await invoke<string[]>('get_logs', { id, lines: 400 });
      for (const cb of logSubs) cb({ serviceId: id, lines });
    } catch {
      /* 服务消失时就安静地停 */
    }
  }, 700);
}

function detectTheme(): 'dark' | 'light' {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// 托盘菜单里的「刷新项目」
void listen('devdeck:refresh', () => {
  void invoke('refresh');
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
  pickDirectory: () => invoke<string | null>('pick_directory'),
  addScanRoot: (dir: string) => invoke<Settings>('add_scan_root', { dir }),
  removeScanRoot: (dir: string) => invoke<Settings>('remove_scan_root', { dir }),
  importProject: (dir: string) => invoke<ImportResult>('import_project_dir', { dir }),
  getSettings: () => invoke<Settings>('get_settings'),
  setSettings: (settings: Settings) => invoke<Settings>('set_settings', { settings }),
  setHotkey: (spec: string) => invoke<Settings>('set_hotkey', { spec }),
  setAutoStart: (serviceId: string, enabled: boolean) => invoke<Settings>('set_auto_start', { serviceId, enabled }),
  setAutoRestart: (serviceId: string, enabled: boolean) =>
    invoke<Settings>('set_auto_restart', { serviceId, enabled }),
  refresh: () => invoke<Snapshot>('refresh'),
  mcpInfo: () => invoke<McpInfo>('get_mcp_info'),
  platform: () => invoke<Platform>('get_platform'),
  theme: () => Promise.resolve(detectTheme()),
  onTheme: () => () => undefined,
  quit: () => invoke<void>('quit_app'),
  hide: () => invoke<void>('hide_panel'),
  panelResize: (wide: boolean) => invoke<void>('set_wide', { wide }),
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
