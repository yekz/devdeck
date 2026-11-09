/** DevDeck 主进程：托盘、面板窗口、发现、轮询、控制 API 全在这里串起来。 */
import { app, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { CH } from '../shared/ipc';
import type { ServiceAction, Settings } from '../shared/types';
import { ConfigStore, RuntimesStore } from './config';
import { ControlServer } from './control';
import { Discovery } from './discovery';
import { importProject } from './importer';
import { Registry } from './registry';
import { Panel } from './window';

const DEV_URL = process.env.DEVDECK_DEV_URL;

let panel: Panel | null = null;
let tray: Tray | null = null;
let registry: Registry | null = null;
let discovery: Discovery | null = null;
let config: ConfigStore | null = null;
let control: ControlServer | null = null;
let nextTickAt = 0;
let tickTimer: NodeJS.Timeout | null = null;

/** DEVDECK_DEBUG=1 时把启动过程打到 stderr，方便排查“启动就退出”这类问题。 */
function dbg(...args: unknown[]): void {
  if (process.env.DEVDECK_DEBUG) console.error('[devdeck]', ...args);
}

process.on('unhandledRejection', (reason) => {
  dbg('unhandledRejection', reason);
});
process.on('exit', (code) => dbg('exit', code));

const gotLock = app.requestSingleInstanceLock();
dbg('singleInstanceLock', gotLock);
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    panel?.show(tray?.getBounds());
  });
  void bootstrap().catch((err) => dbg('bootstrap failed', err));
}

async function bootstrap(): Promise<void> {
  dbg('bootstrap enter');
  app.setName('DevDeck');
  app.setAppUserModelId('com.chonghuo.devdeck');
  app.on('ready', () => dbg('ready event'));
  app.on('will-quit', () => dbg('will-quit'));
  app.on('before-quit', () => dbg('before-quit'));
  dbg('awaiting ready');
  await app.whenReady();
  dbg('ready');

  const userData = app.getPath('userData');
  dbg('userData', userData);
  config = new ConfigStore(path.join(userData, 'config.json'));
  const settings = config.get();

  panel = new Panel({
    preload: path.join(__dirname, '../preload.cjs'),
    htmlFile: path.join(__dirname, '../renderer/index.html'),
    devUrl: DEV_URL,
  });
  await panel.create();
  dbg('panel created');
  hardenWebContents();

  const runtimes = new RuntimesStore(path.join(userData, 'runtimes.json'));
  registry = new Registry({
    getSettings: () => config!.get(),
    runtimes,
    onSnapshot: (snapshot) => {
      panel?.send(CH.snapshotPush, snapshot);
      updateTray(snapshot);
    },
    onLog: (chunk) => panel?.send(CH.logPush, chunk),
    onPodmanState: () => undefined,
  });

  discovery = new Discovery(
    () => ({ roots: config!.get().scanRoots, depth: config!.get().scanDepth }),
    (result) => {
      registry?.applyDiscovery(result);
      panel?.send(CH.snapshotPush, registry!.snapshot());
    },
  );
  discovery.start();
  dbg('discovery started');

  registerIpc();
  createTray();
  dbg('tray created');
  applyLoginItem();

  control = new ControlServer(
    registry,
    path.join(userData, 'control.json'),
    {
      capture: (file) => panel?.capture(file) ?? Promise.resolve(false),
      openPanel: (serviceId, view) => {
        panel?.show(tray?.getBounds());
        panel?.send(CH.view, { view: view ?? 'panel', serviceId });
      },
      refreshDiscovery: async () => {
        await discovery?.refresh();
      },
      setSettings: async (patch) => {
        const next = config!.set(patch);
        applyLoginItem();
        await discovery?.refresh();
        registry?.emitSnapshot();
        return next;
      },
    },
    app.getVersion(),
  );
  await control.start().then(
    (info) => dbg('control listening', info),
    (err) => dbg('control failed', err),
  );

  nativeTheme.on('updated', () => {
    panel?.send(CH.themePush, currentTheme());
    registry?.emitSnapshot();
  });

  await registry.tick(false);
  dbg('first tick done');
  nextTickAt = Date.now() + 3000;
  tickTimer = setInterval(() => void heartbeat(), 1000);
  tickTimer.unref?.();

  const startHidden = process.argv.includes('--hidden');
  const marker = path.join(userData, 'installed.marker');
  const firstRun = !fs.existsSync(marker);
  if (!fs.existsSync(marker)) {
    try {
      fs.writeFileSync(marker, new Date().toISOString(), 'utf8');
    } catch {
      // 无所谓
    }
  }
  if (DEV_URL || (firstRun && !startHidden)) panel.show(tray?.getBounds());

  app.on('before-quit', () => {
    if (settings.ui.stopCommandsOnQuit) {
      try {
        void registry?.stopAllCommands();
      } catch {
        // 关不掉也不能卡住退出
      }
    }
  });

  app.on('will-quit', () => {
    if (tickTimer) clearInterval(tickTimer);
    control?.stop();
    discovery?.stop();
    registry?.dispose();
  });

  app.on('window-all-closed', () => {
    // 托盘常驻：面板关掉不等于退出
  });
}

function currentTheme(): 'light' | 'dark' {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function hardenWebContents(): void {
  const win = panel?.browserWindow;
  if (!win) return;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const dev = DEV_URL && url.startsWith(DEV_URL);
    if (!dev && !url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
}

/** 每秒醒一次；可见 3s、隐藏 30s 真正探测一轮。 */
async function heartbeat(): Promise<void> {
  if (!registry || !config) return;
  const now = Date.now();
  const visible = panel?.isVisible() ?? false;
  const interval = visible ? 3000 : 30_000;
  if (now < nextTickAt) return;
  nextTickAt = now + interval;
  await registry.tick(visible);
}

function createTray(): void {
  const icon = loadTrayImage('tray.png');
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('DevDeck · 开发服务面板');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开面板', click: () => panel?.show(tray?.getBounds()) },
      { label: '刷新', click: () => void refreshAll() },
      { type: 'separator' },
      { label: '设置…', click: () => openSettings() },
      { label: '退出', click: () => app.quit() },
    ]),
  );
  tray.on('click', () => panel?.toggle(tray?.getBounds()));
  tray.on('double-click', () => panel?.show(tray?.getBounds()));
}

function loadTrayImage(name: string): Electron.NativeImage {
  const candidates = [
    path.join(__dirname, '../assets', name),
    path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), '../assets', name),
  ];
  for (const file of candidates) {
    try {
      const image = nativeImage.createFromPath(file);
      if (!image.isEmpty()) return image;
    } catch {
      // 继续试下一个位置
    }
  }
  return nativeImage.createEmpty();
}

function updateTray(snapshot: ReturnType<Registry['snapshot']>): void {
  if (!tray) return;
  const hasError = snapshot.groups.some((g) => g.services.some((s) => s.state === 'error'));
  const showError = hasError && (config?.get().ui.errorIcon ?? true);
  const icon = loadTrayImage(showError ? 'tray-alert.png' : 'tray.png');
  if (!icon.isEmpty()) tray.setImage(icon);
  tray.setToolTip(`DevDeck · ${snapshot.runningCount}/${snapshot.totalCount} 运行中`);
}

function openSettings(): void {
  panel?.show(tray?.getBounds());
  panel?.send(CH.view, { view: 'settings' });
}

async function refreshAll(): Promise<void> {
  await discovery?.refresh();
  await registry?.tick(true);
  registry?.emitSnapshot();
}

function applyLoginItem(): void {
  const settings = config?.get();
  if (!settings) return;
  try {
    app.setLoginItemSettings({ openAtLogin: settings.ui.launchAtLogin, args: ['--hidden'] });
  } catch {
    // 某些受管环境不让写注册表
  }
}

function registerIpc(): void {
  ipcMain.handle(CH.snapshot, () => registry!.snapshot());
  ipcMain.handle(CH.act, async (_event, id: string, action: ServiceAction) => registry!.act(id, action));
  ipcMain.handle(CH.logs, async (_event, id: string, lines: number) => registry!.logs(id, lines));
  ipcMain.on(CH.follow, (_event, id: string | null) => registry!.follow(id));
  ipcMain.handle(CH.openUrl, async (_event, url: string) => {
    if (!/^https?:\/\//i.test(url)) return;
    await shell.openExternal(url);
  });
  ipcMain.handle(CH.openPath, async (_event, target: string) => {
    await shell.openPath(target);
  });
  ipcMain.handle(CH.pickDirectory, async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: '选择项目目录' });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle(CH.addScanRoot, async (_event, dir: string) => {
    const current = config!.get();
    const roots = [...new Set([...current.scanRoots, dir])];
    const next = config!.set({ scanRoots: roots });
    await discovery?.refresh();
    return next;
  });
  ipcMain.handle(CH.removeScanRoot, async (_event, dir: string) => {
    const next = config!.set({ scanRoots: config!.get().scanRoots.filter((root) => root !== dir) });
    await discovery?.refresh();
    return next;
  });
  ipcMain.handle(CH.importProject, async (_event, dir: string) => {
    const result = importProject(dir);
    if (result.ok) await discovery?.refresh();
    return result;
  });
  ipcMain.handle(CH.getSettings, () => config!.get());
  ipcMain.handle(CH.setSettings, async (_event, patch: Partial<Settings>) => {
    const next = config!.set(patch);
    applyLoginItem();
    await discovery?.refresh();
    registry?.emitSnapshot();
    return next;
  });
  ipcMain.handle(CH.setAutoStart, async (_event, serviceId: string, enabled: boolean) => {
    const current = config!.get();
    const next = config!.set({ autoStart: { ...current.autoStart, [serviceId]: enabled } });
    registry?.emitSnapshot();
    return next;
  });
  ipcMain.handle(CH.refresh, async () => {
    await refreshAll();
    return registry!.snapshot();
  });
  ipcMain.handle(CH.theme, () => currentTheme());
  ipcMain.on(CH.quit, () => app.quit());
  ipcMain.on(CH.hide, () => panel?.hide());
  ipcMain.on(CH.panelResize, (_event, wide: boolean) => panel?.setWide(wide));
}

process.on('uncaughtException', (err) => {
  try {
    const logFile = path.join(app.getPath('userData'), 'errors.log');
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${err.stack ?? err.message}\n`);
  } catch {
    // 日志写不进去就算了
  }
});
