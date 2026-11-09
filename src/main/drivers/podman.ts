/** Podman（WSL 内 rootful）驱动：列表 / 启停 / 日志，全部走 wsl.exe + CLI。 */
import { execFile } from 'node:child_process';
import type { PodmanSettings } from '../../shared/types';

export interface PodmanContainer {
  id: string;
  name: string;
  image: string;
  /** running / exited / created / paused / restarting …（podman 的 State 字段，小写） */
  state: string;
  /** "Up 17 hours" / "Exited (0) 2 days ago" */
  status: string;
  ports: string;
  labels: Record<string, string>;
}

export interface ExecOutcome {
  code: number;
  stdout: string;
  stderr: string;
}

function decode(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  const text = buf.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** wsl.exe 每次都会往 stderr 写 `wsl: Failed to translate ...`，这类噪声要丢掉。 */
export function filterStderr(stderr: string): string {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^wsl:/i.test(line) && !/^<3>WSL/i.test(line))
    .join('\n');
}

export function wslArgs(settings: PodmanSettings, podmanArgs: string[]): string[] {
  const args = ['-d', settings.distro];
  if (settings.rootful) args.push('-u', 'root');
  args.push('-e', 'podman', ...podmanArgs);
  return args;
}

export function runWsl(settings: PodmanSettings, podmanArgs: string[], timeout = 5000): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    execFile(
      'wsl.exe',
      wslArgs(settings, podmanArgs),
      { windowsHide: true, timeout, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : 1) : 0;
        resolve({
          code,
          stdout: decode(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ''))),
          stderr: filterStderr(decode(Buffer.isBuffer(stderr) ? stderr : Buffer.from(String(stderr ?? '')))),
        });
      },
    );
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function normaliseLabels(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(asRecord(value))) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function normalisePorts(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  const parts = value.map((entry) => {
    const rec = asRecord(entry);
    const hostPort = rec.host_port ?? rec.HostPort ?? rec.hostPort;
    const containerPort = rec.container_port ?? rec.ContainerPort ?? rec.containerPort;
    const proto = rec.protocol ?? rec.Protocol ?? 'tcp';
    if (containerPort == null) return '';
    return hostPort ? `${hostPort}->${containerPort}/${proto}` : `${containerPort}/${proto}`;
  });
  return parts.filter(Boolean).join(', ');
}

export function parseContainers(raw: string): PodmanContainer[] {
  let text = raw.trim();
  if (!text) return [];
  // wsl.exe 偶尔会往 stdout 掺提示行：只截取最外层的 JSON 数组/对象再解析。
  const arrayStart = text.indexOf('[');
  const objectStart = text.indexOf('{');
  const start = arrayStart === -1 ? objectStart : objectStart === -1 ? arrayStart : Math.min(arrayStart, objectStart);
  if (start > 0) {
    const endArray = text.lastIndexOf(']');
    const endObject = text.lastIndexOf('}');
    const end = Math.max(endArray, endObject);
    text = end > start ? text.slice(start, end + 1) : text.slice(start);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const out: PodmanContainer[] = [];
  for (const entry of list) {
    const rec = asRecord(entry);
    const namesRaw = rec.Names ?? rec.names ?? rec.Name ?? rec.name;
    const names = Array.isArray(namesRaw) ? namesRaw.map(String) : typeof namesRaw === 'string' ? namesRaw.split(',') : [];
    const name = names[0]?.trim();
    if (!name) continue;
    out.push({
      id: String(rec.Id ?? rec.ID ?? rec.id ?? ''),
      name,
      image: String(rec.Image ?? rec.image ?? ''),
      state: String(rec.State ?? rec.state ?? '').toLowerCase(),
      status: String(rec.Status ?? rec.status ?? ''),
      ports: normalisePorts(rec.Ports ?? rec.ports),
      labels: normaliseLabels(rec.Labels ?? rec.labels),
    });
  }
  return out;
}

export type ListResult = { ok: true; containers: PodmanContainer[] } | { ok: false; error: string };

export async function listContainers(settings: PodmanSettings): Promise<ListResult> {
  const run = await runWsl(settings, ['ps', '-a', '--format', 'json']);
  if (run.code !== 0) {
    const reason = run.stderr || run.stdout.trim() || `wsl/podman 退出码 ${run.code}`;
    return { ok: false, error: reason.split(/\r?\n/)[0].slice(0, 200) };
  }
  const containers = parseContainers(run.stdout);
  // 输出为空但有 stderr：多半是 wsl 打不开发行版
  if (!run.stdout.trim() && run.stderr) {
    return { ok: false, error: run.stderr.split(/\r?\n/)[0].slice(0, 200) };
  }
  return { ok: true, containers };
}

export async function containerAction(
  settings: PodmanSettings,
  name: string,
  action: 'start' | 'stop' | 'restart',
): Promise<{ ok: boolean; error?: string }> {
  const args = action === 'stop' ? ['stop', '--time', '10', name] : [action, name];
  const run = await runWsl(settings, args, 30_000);
  if (run.code !== 0) {
    return { ok: false, error: (run.stderr || run.stdout || `退出码 ${run.code}`).slice(0, 300) };
  }
  return { ok: true };
}

export async function containerLogs(
  settings: PodmanSettings,
  name: string,
  tail: number,
  follow = false,
): Promise<{ ok: boolean; text: string; error?: string }> {
  const args = ['logs', '--tail', String(Math.max(1, tail)), ...(follow ? ['-f'] : []), name];
  const run = await runWsl(settings, args, follow ? 1200 : 8000);
  const text = run.stdout || run.stderr;
  if (!follow && run.code !== 0) return { ok: false, text, error: (run.stderr || `退出码 ${run.code}`).slice(0, 300) };
  return { ok: true, text };
}

/** 状态映射：podman State → DevDeck 状态。 */
export function mapContainerState(state: string): 'running' | 'stopped' | 'starting' {
  const s = state.toLowerCase();
  if (s === 'running') return 'running';
  if (s === 'restarting' || s === 'paused') return 'starting';
  return 'stopped';
}
