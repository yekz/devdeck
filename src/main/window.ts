/** 托盘面板窗口：无边框、贴托盘弹出、可切宽（右侧日志）。 */
import { BrowserWindow, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export const PANEL_NARROW = { width: 400, height: 620 };
export const PANEL_WIDE = { width: 724, height: 620 };

export interface PanelInit {
  preload: string;
  /** 开发时用 vite 地址；打包后为本地 index.html */
  devUrl?: string;
  htmlFile: string;
}

export class Panel {
  private win: BrowserWindow | null = null;
  private wide = false;
  private hideTimer: NodeJS.Timeout | null = null;

  constructor(private readonly init: PanelInit) {}

  /** 把当前面板截成 PNG：自检用，也可以拿来做问题反馈。 */
  async capture(file: string): Promise<boolean> {
    const win = this.win;
    if (!win || win.isDestroyed()) return false;
    try {
      const image = await win.webContents.capturePage();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, image.toPNG());
      return true;
    } catch {
      return false;
    }
  }

  async create(): Promise<BrowserWindow> {
    const win = new BrowserWindow({
      width: PANEL_NARROW.width,
      height: PANEL_NARROW.height,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.init.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
        devTools: !process.env.DEVDECK_NO_DEVTOOLS,
      },
    });
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.setMenuBarVisibility(false);
    this.win = win;

    win.on('blur', () => {
      if (this.hideTimer) clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(() => {
        if (!win.isFocused() && !win.webContents.isDevToolsOpened()) this.hide();
      }, 140);
    });
    win.on('show', () => win.setOpacity(1));
    win.on('closed', () => {
      this.win = null;
    });

    if (this.init.devUrl) {
      await this.loadWithRetry(this.init.devUrl);
      win.webContents.on('before-input-event', (_event, input) => {
        if (input.key === 'F12') win.webContents.toggleDevTools();
      });
    } else {
      await win.loadFile(this.init.htmlFile);
    }
    return win;
  }

  private async loadWithRetry(url: string, attempts = 30): Promise<void> {
    const win = this.win;
    if (!win) return;
    for (let i = 0; i < attempts; i += 1) {
      try {
        await win.loadURL(url);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    await win.loadFile(this.init.htmlFile).catch(() => undefined);
  }

  get browserWindow(): BrowserWindow | null {
    return this.win;
  }

  isVisible(): boolean {
    return !!this.win && this.win.isVisible();
  }

  send(channel: string, payload: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  setWide(wide: boolean): void {
    if (!this.win || this.wide === wide) return;
    this.wide = wide;
    const size = wide ? PANEL_WIDE : PANEL_NARROW;
    const bounds = this.win.getBounds();
    this.win.setBounds({ x: bounds.x - Math.round((size.width - bounds.width) / 2), y: bounds.y, width: size.width, height: size.height });
    if (this.win.isVisible()) this.placeNearTray();
  }

  show(anchor?: Electron.Rectangle): void {
    if (!this.win) return;
    this.placeNearTray(anchor);
    this.win.show();
    this.win.focus();
  }

  hide(): void {
    this.win?.hide();
  }

  toggle(anchor?: Electron.Rectangle): void {
    if (this.isVisible()) this.hide();
    else this.show(anchor);
  }

  /** 贴到托盘图标上方；没有 anchor 就用鼠标位置，最后回落到右下角。 */
  placeNearTray(anchor?: Electron.Rectangle): void {
    if (!this.win) return;
    const size = this.wide ? PANEL_WIDE : PANEL_NARROW;
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(anchor ? { x: anchor.x, y: anchor.y } : cursor);
    const area = display.workArea;
    const anchorRect = anchor ?? { x: cursor.x, y: area.y + area.height, width: 0, height: 0 };
    let x = Math.round(anchorRect.x + anchorRect.width / 2 - size.width / 2);
    let y = Math.round(anchorRect.y - size.height - 8);
    if (y < area.y + 4) y = area.y + 4;
    x = Math.min(Math.max(x, area.x + 4), area.x + area.width - size.width - 4);
    this.win.setBounds({ x, y, width: size.width, height: size.height });
  }
}

export function resolveAssets(dirname: string, ...parts: string[]): string {
  return path.join(dirname, ...parts);
}
