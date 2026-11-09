/** preload：只把 window.devdeck 这一层稳定 API 交给渲染层。 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CH } from '../shared/ipc';
import type { DeepPartial, DevdeckApi, LogChunk, ServiceAction, Settings, Snapshot } from '../shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: DevdeckApi = {
  snapshot: () => ipcRenderer.invoke(CH.snapshot) as Promise<Snapshot>,
  onSnapshot: (cb) => subscribe<Snapshot>(CH.snapshotPush, cb),
  act: (serviceId: string, action: ServiceAction) => ipcRenderer.invoke(CH.act, serviceId, action),
  logs: (serviceId: string, lines: number) => ipcRenderer.invoke(CH.logs, serviceId, lines) as Promise<string[]>,
  follow: (serviceId) => ipcRenderer.send(CH.follow, serviceId),
  onLog: (cb) => subscribe<LogChunk>(CH.logPush, cb),
  openUrl: (url: string) => ipcRenderer.invoke(CH.openUrl, url),
  openPath: (target: string) => ipcRenderer.invoke(CH.openPath, target),
  addScanRoot: (dir: string) => ipcRenderer.invoke(CH.addScanRoot, dir) as Promise<Settings>,
  removeScanRoot: (dir: string) => ipcRenderer.invoke(CH.removeScanRoot, dir) as Promise<Settings>,
  pickDirectory: () => ipcRenderer.invoke(CH.pickDirectory) as Promise<string | null>,
  importProject: (dir: string) => ipcRenderer.invoke(CH.importProject, dir),
  getSettings: () => ipcRenderer.invoke(CH.getSettings) as Promise<Settings>,
  setSettings: (patch: DeepPartial<Settings>) => ipcRenderer.invoke(CH.setSettings, patch) as Promise<Settings>,
  setAutoStart: (serviceId: string, enabled: boolean) =>
    ipcRenderer.invoke(CH.setAutoStart, serviceId, enabled) as Promise<Settings>,
  refresh: () => ipcRenderer.invoke(CH.refresh) as Promise<Snapshot>,
  theme: () => ipcRenderer.invoke(CH.theme) as Promise<'light' | 'dark'>,
  onTheme: (cb) => subscribe<'light' | 'dark'>(CH.themePush, cb),
  onView: (cb) => subscribe<{ view: 'panel' | 'settings'; serviceId?: string }>(CH.view, cb),
  hide: () => ipcRenderer.send(CH.hide),
  quit: () => ipcRenderer.send(CH.quit),
  panelResize: (wide: boolean) => ipcRenderer.send(CH.panelResize, wide),
};

contextBridge.exposeInMainWorld('devdeck', api);
