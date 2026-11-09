/** 端口与进程探测：只读、无副作用。 */
import net from 'node:net';
import { execFile } from 'node:child_process';

export function probePort(port: number, host = '127.0.0.1', timeout = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

/** 轮询等待端口就绪，用于 command 服务的 readiness。 */
export async function waitForPort(port: number, opts: WaitOptions = {}): Promise<boolean> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const intervalMs = opts.intervalMs ?? 400;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probePort(port)) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return probePort(port);
}

function run(file: string, args: string[], timeout = 4000): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, encoding: 'utf8' }, (err, stdout) => {
      if (err && !stdout) return resolve('');
      resolve(stdout ?? '');
    });
  });
}

/** tasklist 判断 pid 是否还活着（Windows）。 */
export async function pidAlive(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const out = await run('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV']);
  return out.includes(`"${pid}"`);
}

/** netstat 反查监听某端口的 pid；WSL 转发的监听不在 Windows netstat 里，返回 null。 */
export async function portOwnerPid(port: number): Promise<number | null> {
  const out = await run('netstat', ['-ano', '-p', 'TCP']);
  const needle = `:${port}`;
  for (const line of out.split(/\r?\n/)) {
    if (!line.includes('LISTENING')) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const local = cols[1] ?? '';
    if (!local.endsWith(needle)) continue;
    const pid = Number(cols[4]);
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}

/** 杀掉整棵进程树：npm 会派生 node 子进程，必须 /T。 */
export async function killTree(pid: number, timeout = 8000): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const out = await run('taskkill', ['/PID', String(pid), '/T', '/F'], timeout);
  return /SUCCESS|成功/i.test(out);
}
