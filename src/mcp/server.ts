#!/usr/bin/env node
/**
 * DevDeck MCP server（stdio）。
 *
 * 瘦客户端：真正的状态在托盘应用里，这里通过 127.0.0.1 的控制 API 读写。
 * 接入方式（任一）：
 *   node "<安装目录>/resources/mcp/server.cjs"（macOS 在 DevDeck.app/Contents/Resources 下）
 *   如果托盘应用没在跑，会尝试把它拉起来（--hidden）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface ControlInfo {
  port: number;
  token: string;
  pid: number;
  version?: string;
}

interface ServiceView {
  id: string;
  name: string;
  project: string;
  state: string;
  kind: string;
  port?: number;
  subtitle?: string;
  status?: string;
  detail?: string;
  canStart?: boolean;
  canStop?: boolean;
  url?: string;
  owner?: string;
  projectPath?: string;
}

interface Snapshot {
  groups: { name: string; path?: string; services: ServiceView[] }[];
  podman: { available: boolean; distro: string; error?: string };
  runningCount: number;
  totalCount: number;
  configErrors: { path: string; message: string }[];
}

const SERVER_INFO = { name: 'devdeck', version: '0.1.0' };
const PROTOCOL_FALLBACK = '2024-11-05';

// ------------------------------------------------------------------ 控制 API

function controlFile(): string {
  if (process.env.DEVDECK_CONTROL) return process.env.DEVDECK_CONTROL;
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'DevDeck', 'control.json');
  }
  if (process.platform !== 'win32') {
    const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
    return path.join(base, 'DevDeck', 'control.json');
  }
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(base, 'DevDeck', 'control.json');
}

function readControl(): ControlInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(controlFile(), 'utf8')) as ControlInfo;
    if (!raw || typeof raw.port !== 'number' || typeof raw.token !== 'string') return null;
    return raw;
  } catch {
    return null;
  }
}

async function healthy(info: ControlInfo): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/v1/health?token=${encodeURIComponent(info.token)}`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function candidateExes(): string[] {
  const list: string[] = [];
  if (process.env.DEVDECK_EXE) list.push(process.env.DEVDECK_EXE);
  if (process.platform === 'darwin') {
    for (const base of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      list.push(path.join(base, 'DevDeck.app', 'Contents', 'MacOS', 'devdeck'));
    }
    return list;
  }
  if (/DevDeck\.exe$/i.test(process.execPath)) list.push(process.execPath);
  const local = process.env.LOCALAPPDATA;
  if (local) {
    list.push(path.join(local, 'Programs', 'DevDeck', 'DevDeck.exe'));
    list.push(path.join(local, 'DevDeck', 'DevDeck.exe'));
  }
  const programFiles = process.env.ProgramFiles;
  if (programFiles) list.push(path.join(programFiles, 'DevDeck', 'DevDeck.exe'));
  return list;
}

async function waitForApp(timeoutMs: number): Promise<ControlInfo | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = readControl();
    if (info && (await healthy(info))) return info;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

let cachedInfo: ControlInfo | null = null;

async function ensureApp(): Promise<ControlInfo> {
  if (cachedInfo && (await healthy(cachedInfo))) return cachedInfo;
  cachedInfo = null;
  const existing = readControl();
  if (existing && (await healthy(existing))) {
    cachedInfo = existing;
    return existing;
  }
  for (const exe of candidateExes()) {
    if (!fs.existsSync(exe)) continue;
    try {
      const child = spawn(exe, ['--hidden'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      const info = await waitForApp(9000);
      if (info) {
        cachedInfo = info;
        return info;
      }
    } catch {
      // 换下一个候选
    }
  }
  throw new Error('DevDeck 没在运行，而且没能自动启动它。请先手动打开 DevDeck 托盘应用。');
}

async function api<T>(method: 'GET' | 'POST', urlPath: string, body?: unknown): Promise<T> {
  const info = await ensureApp();
  const res = await fetch(`http://127.0.0.1:${info.port}${urlPath}`, {
    method,
    headers: {
      'x-devdeck-token': info.token,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`控制接口返回了非 JSON：${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const message = (data as { error?: string }).error ?? `HTTP ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

// ------------------------------------------------------------------ 工具

function stateMark(state: string): string {
  switch (state) {
    case 'running':
      return '● running ';
    case 'starting':
      return '◐ starting';
    case 'stopping':
      return '◑ stop... ';
    case 'error':
      return '✕ error   ';
    case 'unavailable':
      return '? missing ';
    default:
      return '○ stopped ';
  }
}

function formatSnapshot(snapshot: Snapshot): string {
  const lines: string[] = [];
  lines.push(`${snapshot.runningCount}/${snapshot.totalCount} running · podman ${snapshot.podman.available ? `ok (${snapshot.podman.distro})` : `unavailable${snapshot.podman.error ? `: ${snapshot.podman.error}` : ''}`}`);
  for (const group of snapshot.groups) {
    lines.push('');
    lines.push(`▌${group.name}${group.path ? `  ${group.path}` : ''}`);
    for (const svc of group.services) {
      const port = svc.port ? `:${svc.port}` : '';
      const detail = (svc.subtitle ?? '').slice(0, 46);
      lines.push(`  ${stateMark(svc.state)} ${svc.name.padEnd(18).slice(0, 18)} ${(port || '—').padEnd(7)} ${detail}  [${svc.id}]`);
    }
  }
  if (snapshot.configErrors.length) {
    lines.push('');
    lines.push('配置错误：');
    for (const err of snapshot.configErrors) lines.push(`  ${err.path}: ${err.message}`);
  }
  return lines.join('\n');
}

function findService(snapshot: Snapshot, ref: string): ServiceView | undefined {
  const all = snapshot.groups.flatMap((g) => g.services);
  const exact = all.find((s) => s.id === ref);
  if (exact) return exact;
  const byName = all.filter((s) => s.name === ref);
  if (byName.length === 1) return byName[0];
  const byLoose = all.filter((s) => s.id.toLowerCase().includes(ref.toLowerCase()) || s.name.toLowerCase().includes(ref.toLowerCase()));
  return byLoose.length === 1 ? byLoose[0] : undefined;
}

const TOOLS = [
  {
    name: 'devdeck_overview',
    description: 'DevDeck 的总览：所有项目、服务、状态、端口和 id。先调这个再操作。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'devdeck_start',
    description: '启动一个服务（项目脚本命令或 podman 容器）。id 从 devdeck_overview 里拿。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '服务 id（例如 command:E:\\projects\\x:dev）也可以是唯一的名字' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'devdeck_stop',
    description: '停止一个由 DevDeck 启动的服务。外部进程不会被杀。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'devdeck_restart',
    description: '重启服务（先停后起）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'devdeck_logs',
    description: '读取服务最近的标准输出/容器日志。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        lines: { type: 'number', description: '默认 200，最多 2000' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'devdeck_refresh',
    description: '重新扫描所有扫描根目录下的 devdeck.json，并刷新状态。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'devdeck_open_panel',
    description: '把面板弹到屏幕上（可以带上要聚焦的服务 id），方便用户看到。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'devdeck_config',
    description: '读取或修改全局设置（扫描根目录、是否停服务等）。只传要改的字段即可。',
    inputSchema: {
      type: 'object',
      properties: {
        patch: {
          type: 'object',
          description: '例如 {"scanRoots":["E:\\\\projects"]} 或 {"ui":{"stopCommandsOnQuit":true}}',
          additionalProperties: true,
        },
      },
      additionalProperties: false,
    },
  },
];

interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

async function runTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const text = (value: string, isError = false): ToolResult => ({
    content: [{ type: 'text', text: value }],
    ...(isError ? { isError: true } : {}),
  });

  switch (name) {
    case 'devdeck_overview': {
      const { snapshot } = await api<{ snapshot: Snapshot }>('GET', '/v1/status');
      return text(formatSnapshot(snapshot));
    }
    case 'devdeck_start':
    case 'devdeck_stop':
    case 'devdeck_restart': {
      const ref = String(args.id ?? '').trim();
      if (!ref) return text('缺少 id', true);
      const { snapshot } = await api<{ snapshot: Snapshot }>('GET', '/v1/status');
      const svc = findService(snapshot, ref);
      if (!svc) return text(`没找到服务 "${ref}"。先用 devdeck_overview 看看有哪些 id。`, true);
      const action = name.replace('devdeck_', '') as 'start' | 'stop' | 'restart';
      try {
        await api('POST', '/v1/act', { id: svc.id, action });
      } catch (err) {
        return text(`${action} ${svc.name} 失败：${(err as Error).message}`, true);
      }
      await new Promise((r) => setTimeout(r, action === 'stop' ? 800 : 1200));
      const after = await api<{ snapshot: Snapshot }>('GET', '/v1/status');
      const now = after.snapshot.groups.flatMap((g) => g.services).find((s) => s.id === svc.id);
      return text(`${action} ${svc.name} → ${now?.state ?? '未知'}${now?.detail ? ` · ${now.detail}` : ''}`);
    }
    case 'devdeck_logs': {
      const ref = String(args.id ?? '').trim();
      if (!ref) return text('缺少 id', true);
      const { snapshot } = await api<{ snapshot: Snapshot }>('GET', '/v1/status');
      const svc = findService(snapshot, ref);
      if (!svc) return text(`没找到服务 "${ref}"`, true);
      const lines = Math.min(2000, Math.max(1, Number(args.lines ?? 200) || 200));
      const result = await api<{ lines: string[] }>('GET', `/v1/logs?id=${encodeURIComponent(svc.id)}&lines=${lines}`);
      const body = result.lines.length ? result.lines.join('\n') : '（还没有输出）';
      return text(`# ${svc.name} [${svc.state}] 最近 ${lines} 行\n${body}`);
    }
    case 'devdeck_refresh': {
      await api('POST', '/v1/refresh', {});
      await new Promise((r) => setTimeout(r, 600));
      const { snapshot } = await api<{ snapshot: Snapshot }>('GET', '/v1/status');
      return text(`已重新扫描。\n${formatSnapshot(snapshot)}`);
    }
    case 'devdeck_open_panel': {
      await api('POST', '/v1/open', args.id ? { id: String(args.id) } : {});
      return text('面板已弹出。');
    }
    case 'devdeck_config': {
      const patch = args.patch as Record<string, unknown> | undefined;
      if (!patch) {
        const current = await api<{ settings: unknown }>('GET', '/v1/config');
        return text(JSON.stringify(current.settings, null, 2));
      }
      const result = await api('POST', '/v1/config', { patch });
      return text(`已更新：\n${JSON.stringify(result, null, 2)}`);
    }
    default:
      return text(`未知工具 ${name}`, true);
  }
}

// ------------------------------------------------------------------ MCP 传输

function write(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id: unknown, result: unknown): void {
  write({ jsonrpc: '2.0', id, result });
}

function fail(id: unknown, code: number, message: string): void {
  write({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMessage(message: Record<string, unknown>): Promise<void> {
  const id = message.id;
  const method = String(message.method ?? '');
  const params = (message.params ?? {}) as Record<string, unknown>;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize': {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_FALLBACK;
      reply(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: 'DevDeck 是用户桌面上的开发服务面板。用 devdeck_overview 看现状，再 start/stop/restart/logs。',
      });
      return;
    }
    case 'notifications/initialized':
    case 'initialized':
      return;
    case 'ping':
      reply(id, {});
      return;
    case 'tools/list':
      reply(id, { tools: TOOLS });
      return;
    case 'tools/call': {
      const name = String(params.name ?? '');
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await runTool(name, args);
        reply(id, result);
      } catch (err) {
        const messageText = (err as Error).message;
        reply(id, { content: [{ type: 'text', text: `出错了：${messageText}` }], isError: true });
      }
      return;
    }
    case 'resources/list':
      reply(id, { resources: [] });
      return;
    case 'prompts/list':
      reply(id, { prompts: [] });
      return;
    default:
      if (isNotification) return;
      fail(id, -32601, `未知方法 ${method}`);
  }
}

let buffer = '';
process.stdin.on('data', (chunk: Buffer) => {
  buffer += chunk.toString('utf8');
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) void dispatch(line);
    index = buffer.indexOf('\n');
  }
});

async function dispatch(line: string): Promise<void> {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(line) as Record<string, unknown>;
  } catch {
    fail(null, -32700, 'JSON 解析失败');
    return;
  }
  await handleMessage(message);
}

process.stdin.on('end', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
