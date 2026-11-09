/** 本机控制 API：给 MCP server / CLI 用的 loopback HTTP 接口。 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ServiceAction } from '../shared/types';
import type { Registry } from './registry';

export interface ControlInfo {
  port: number;
  token: string;
  pid: number;
  version: string;
  startedAt: number;
}

export interface ControlHooks {
  openPanel?: (serviceId?: string, view?: 'panel' | 'settings') => void;
  refreshDiscovery?: () => Promise<void>;
  setSettings?: (patch: Record<string, unknown>) => Promise<unknown> | unknown;
  /** 把面板截成 PNG（自检 / 提 issue 用）。 */
  capture?: (file: string) => Promise<boolean>;
}

const MAX_BODY = 64 * 1024;

export class ControlServer {
  private server: http.Server | null = null;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private info: ControlInfo | null = null;

  constructor(
    private readonly registry: Registry,
    private readonly file: string,
    private readonly hooks: ControlHooks,
    private readonly version: string,
  ) {}

  async start(): Promise<ControlInfo> {
    if (this.info) return this.info;
    const server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    this.server = server;
    this.info = { port, token: this.token, pid: process.pid, version: this.version, startedAt: Date.now() };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.info, null, 2), { encoding: 'utf8', mode: 0o600 });
    return this.info;
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    try {
      fs.unlinkSync(this.file);
    } catch {
      // 已经不在了
    }
  }

  /** 只用于把端口/令牌告诉运行中的 app（调试用）。 */
  getInfo(): ControlInfo | null {
    return this.info;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, payload: unknown) => {
      const body = JSON.stringify(payload);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body);
    };

    const headerToken = req.headers['x-devdeck-token'];
    const token = typeof headerToken === 'string' ? headerToken : url.searchParams.get('token') ?? '';
    if (!timingSafeEqual(token, this.token)) {
      send(401, { ok: false, error: 'bad token' });
      return;
    }

    try {
      if (req.method === 'GET' && url.pathname === '/v1/health') {
        send(200, { ok: true, pid: process.pid, version: this.version, uptime: process.uptime() });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/status') {
        send(200, { ok: true, snapshot: this.registry.snapshot() });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/logs') {
        const id = url.searchParams.get('id') ?? '';
        const lines = Number(url.searchParams.get('lines') ?? '200') || 200;
        const podman = url.searchParams.get('source') === 'podman';
        const output = podman
          ? await this.registry.fetchPodmanLogs(id, Math.min(2000, lines))
          : this.registry.logsFor(id, Math.min(2000, lines));
        send(200, { ok: true, id, lines: output });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/act') {
        const body = await readBody(req);
        const { id, action } = body as { id?: string; action?: ServiceAction };
        if (!id || !action || !['start', 'stop', 'restart'].includes(action)) {
          send(400, { ok: false, error: '需要 id 与 action(start|stop|restart)' });
          return;
        }
        const result = await this.registry.act(id, action);
        send(result.ok ? 200 : 400, result);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/config') {
        send(200, { ok: true, settings: this.registry.snapshot().settings });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/config') {
        const body = (await readBody(req)) as { patch?: Record<string, unknown> };
        if (!body.patch || typeof body.patch !== 'object') {
          send(400, { ok: false, error: '需要 patch 对象' });
          return;
        }
        if (!this.hooks.setSettings) {
          send(503, { ok: false, error: '设置接口不可用' });
          return;
        }
        const settings = await this.hooks.setSettings(body.patch);
        send(200, { ok: true, settings });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/refresh') {
        await this.hooks.refreshDiscovery?.();
        this.registry.emitSnapshot();
        send(200, { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/shot') {
        const body = (await readBody(req)) as { file?: string };
        if (!this.hooks.capture) {
          send(503, { ok: false, error: '截图接口不可用' });
          return;
        }
        const file =
          body.file ||
          path.join(process.env.APPDATA ?? process.cwd(), 'DevDeck', `panel-${Date.now()}.png`);
        const ok = await this.hooks.capture(file);
        send(ok ? 200 : 500, { ok, file });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/open') {
        const body = await readBody(req);
        const payload = body as { id?: string; view?: 'panel' | 'settings' };
        this.hooks.openPanel?.(payload.id, payload.view);
        send(200, { ok: true });
        return;
      }
      send(404, { ok: false, error: `未知接口 ${req.method} ${url.pathname}` });
    } catch (err) {
      send(500, { ok: false, error: (err as Error).message });
    }
  }
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
