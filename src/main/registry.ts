/** 服务注册表：发现结果 + 运行态 = 面板看到的一切。 */
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ServiceDef } from '../shared/schema';
import type {
  ActionResult,
  ConfigError,
  GroupView,
  LogChunk,
  Owner,
  ServiceAction,
  ServiceState,
  ServiceView,
  Settings,
  Snapshot,
} from '../shared/types';
import { LogBuffer } from './logs';
import { killTree, pidAlive, portOwnerPid, probePort, waitForPort } from './proc';
import {
  containerAction,
  containerLogs,
  listContainers,
  mapContainerState,
  type PodmanContainer,
} from './drivers/podman';
import type { RuntimesStore } from './config';
import type { DiscoveredProject, DiscoveryResult } from './discovery';

export interface RegistryDeps {
  getSettings: () => Settings;
  runtimes: RuntimesStore;
  onSnapshot: (snapshot: Snapshot) => void;
  onLog: (chunk: LogChunk) => void;
  onPodmanState?: (available: boolean, error?: string) => void;
}

interface CmdRuntime {
  pid: number;
  child?: ChildProcess;
  adopted: boolean;
  intentStop: boolean;
  startedAt: number;
  portConfirmed: boolean;
  readyRegexSeen: boolean;
}

interface Svc {
  id: string;
  kind: 'command' | 'port' | 'podman';
  def: ServiceDef;
  project: DiscoveredProject;
  order: number;
  logs: LogBuffer;
  state: ServiceState;
  since: number;
  owner: Owner;
  port?: number;
  detail: string;
  subtitle: string;
  status: string;
  errorLine?: string;
  externalPid?: number | null;
  runtime?: CmdRuntime;
  container?: PodmanContainer | null;
  lastExitCode?: number | null;
}

const RUNNING: ReadonlySet<ServiceState> = new Set(['running', 'starting']);
const PODMAN_VISIBLE_MS = 5_000;
const PODMAN_HIDDEN_MS = 30_000;
const PODMAN_IDLE_MS = 120_000;
const PODMAN_BACKOFF_MS = 120_000;

export class Registry extends EventEmitter {
  private services = new Map<string, Svc>();
  private projectOrder: DiscoveredProject[] = [];
  private configErrors: ConfigError[] = [];
  private podmanStatus = { available: true, distro: 'Ubuntu', error: undefined as string | undefined };
  private podmanContainers: PodmanContainer[] = [];
  private podmanAt = 0;
  private podmanFails = 0;
  private lastTick = 0;
  private lastSnapshotJson = '';
  private subscribed: string | null = null;
  private pendingLog = new Map<string, string[]>();
  private logTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private podmanBusy = false;
  private autoStartDone = false;
  private stopped = false;

  constructor(private readonly deps: RegistryDeps) {
    super();
    this.setMaxListeners(20);
  }

  // ---------------------------------------------------------------- 发现 → 服务

  applyDiscovery(result: DiscoveryResult): void {
    this.projectOrder = result.projects;
    this.configErrors = result.errors;

    const keep = new Set<string>();
    for (const project of result.projects) {
      project.services.forEach((def, index) => {
        const id = idFor(project, def);
        keep.add(id);
        const existing = this.services.get(id);
        if (existing) {
          existing.def = def;
          existing.project = project;
          existing.subtitle = this.subtitleFor(def);
          return;
        }
        this.services.set(id, this.createService(project, def, index));
      });
    }

    for (const [id, svc] of this.services) {
      if (keep.has(id)) continue;
      if (svc.runtime?.child) void killTree(svc.runtime.pid);
      this.services.delete(id);
    }

    void this.reconcilePodman(keep);
    this.emitSnapshot();
  }

  private createService(project: DiscoveredProject, def: ServiceDef, order: number): Svc {
    const kind = def.type === 'command' ? 'command' : def.type === 'port' ? 'port' : 'podman';
    const id = idFor(project, def);
    return {
      id,
      kind,
      def,
      project,
      order,
      logs: new LogBuffer(600),
      state: 'stopped',
      since: Date.now(),
      owner: 'none',
      port: def.port,
      detail: '',
      subtitle: this.subtitleFor(def),
      status: '已停止',
    };
  }

  private subtitleFor(def: ServiceDef): string {
    if (def.subtitle) return def.subtitle;
    if (def.type === 'command') return def.cmd ?? '';
    if (def.type === 'podman') return def.container ?? '';
    return def.port ? `端口 ${def.port}` : '';
  }

  // ---------------------------------------------------------------- Podman

  private async reconcilePodman(declaredIds: Set<string>): Promise<void> {
    const settings = this.deps.getSettings();
    if (!settings.podman.enabled) {
      this.podmanStatus = { available: true, distro: settings.podman.distro, error: undefined };
      this.podmanContainers = [];
      return;
    }
    // 只保留声明中的 podman 服务；未声明的容器在快照阶段动态生成
    for (const [id, svc] of this.services) {
      if (svc.kind === 'podman' && !declaredIds.has(id) && !svc.def.container) this.services.delete(id);
    }
    this.podmanStatus.distro = settings.podman.distro;
  }

  private markContainer(svc: Svc, container: PodmanContainer | undefined): void {
    if (!container) {
      svc.container = null;
      svc.state = 'unavailable';
      svc.detail = '容器不存在';
      svc.status = '无此容器';
      svc.since = svc.since || Date.now();
      return;
    }
    const previous = svc.state;
    svc.container = container;
    svc.state = mapContainerState(container.state);
    if (previous !== svc.state) svc.since = Date.now();
    svc.subtitle = container.image || svc.subtitle;
    svc.status = container.status ? container.status.toUpperCase() : svc.state;
    svc.detail = container.ports ? `${container.image} · ${container.ports}` : container.image;
  }

  private syncPodmanServices(): void {
    if (!this.deps.getSettings().podman.enabled) return;
    const byName = new Map(this.podmanContainers.map((c) => [c.name, c]));
    for (const svc of this.services.values()) {
      if (svc.kind !== 'podman') continue;
      const name = svc.def.container ?? '';
      this.markContainer(svc, byName.get(name));
    }
  }

  private async refreshPodman(visible: boolean): Promise<void> {
    const settings = this.deps.getSettings();
    if (!settings.podman.enabled) {
      this.podmanStatus = { available: true, distro: settings.podman.distro, error: undefined };
      return;
    }
    const now = Date.now();
    const running = [...this.services.values()].some((s) => RUNNING.has(s.state));
    const idle = !visible && !running;
    const interval = this.podmanFails >= 2 ? PODMAN_BACKOFF_MS : visible ? PODMAN_VISIBLE_MS : idle ? PODMAN_IDLE_MS : PODMAN_HIDDEN_MS;
    if (now - this.podmanAt < interval || this.podmanBusy) return;
    this.podmanAt = now;
    this.podmanBusy = true;
    try {
      const result = await listContainers(settings.podman);
      if (result.ok) {
        this.podmanContainers = result.containers;
        this.podmanFails = 0;
        if (!this.podmanStatus.available || this.podmanStatus.error) {
          this.podmanStatus = { available: true, distro: settings.podman.distro, error: undefined };
          this.deps.onPodmanState?.(true);
        }
      } else {
        this.podmanFails += 1;
        this.podmanStatus = { available: this.podmanFails < 2, distro: settings.podman.distro, error: result.error };
        this.deps.onPodmanState?.(this.podmanStatus.available, result.error);
      }
    } finally {
      this.podmanBusy = false;
      this.syncPodmanServices();
    }
  }

  // ---------------------------------------------------------------- 轮询

  async tick(visible: boolean): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      await this.refreshPodman(visible);
      await Promise.all([...this.services.values()].map((svc) => this.probeService(svc)));
      this.syncPodmanServices();
      this.lastTick = Date.now();
      this.emitSnapshot();
    } finally {
      this.ticking = false;
    }
    void this.runAutoStartOnce();
  }

  /** 启动 DevDeck 后按设置自动拉起服务，只跑一次（新发现的项目不触发，避免反复弹起）。 */
  private async runAutoStartOnce(): Promise<void> {
    if (this.autoStartDone) return;
    const settings = this.deps.getSettings();
    if (!settings.ui.autoStartOnLaunch) {
      this.autoStartDone = true;
      return;
    }
    if (!this.services.size) return;
    this.autoStartDone = true;
    const wanted = [...this.services.values()].filter((svc) => {
      if (svc.state !== 'stopped') return false;
      const runnable =
        (svc.kind === 'command' && !!svc.def.cmd) || (svc.kind === 'podman' && !!svc.def.container);
      if (!runnable) return false;
      return settings.autoStart[svc.id] ?? svc.def.autoStart ?? false;
    });
    for (const svc of wanted) {
      await this.act(svc.id, 'start');
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    if (wanted.length) this.emitSnapshot();
  }

  private async probeService(svc: Svc): Promise<void> {
    if (svc.kind === 'podman') return;
    const port = svc.def.port;

    if (svc.runtime) {
      // 已认领或本进程启动的：以进程存活为准
      const alive = svc.runtime.child ? svc.runtime.child.exitCode === null : await pidAlive(svc.runtime.pid);
      if (!alive) {
        if (svc.state === 'running' || svc.state === 'starting') {
          this.markExited(svc, svc.lastExitCode ?? null);
        }
        return;
      }
      const listening = port ? await probePort(port) : false;
      if (svc.state === 'starting') {
        if (listening || svc.runtime.readyRegexSeen) this.setState(svc, 'running');
        else if (Date.now() - svc.runtime.startedAt > 4000 && !port) this.setState(svc, 'running');
      } else if (svc.state === 'running') {
        if (port && !listening && svc.runtime.portConfirmed) {
          // 端口掉线：可能还在重启，给一个 tick 的宽限
          svc.runtime.portConfirmed = false;
          svc.detail = `端口 ${port} 暂无监听`;
        } else if (listening) {
          svc.runtime.portConfirmed = true;
          svc.detail = `pid ${svc.runtime.pid} · 端口 ${port} 监听中`;
        }
      }
      this.refreshComputedFields(svc);
      return;
    }

    // 没有运行态：看端口是否被占（外部进程）
    if (port) {
      const listening = await probePort(port);
      if (listening) {
        const ownerPid = await portOwnerPid(port);
        svc.externalPid = ownerPid;
        if (svc.state !== 'running' || svc.owner !== 'external') svc.since = Date.now();
        svc.state = 'running';
        svc.owner = 'external';
        svc.detail =
          svc.kind === 'port'
            ? `端口 ${port} 在监听${ownerPid ? `（pid ${ownerPid}）` : '（WSL 内部监听）'}`
            : ownerPid
              ? `端口 ${port} 被外部进程占用（pid ${ownerPid}）`
              : `端口 ${port} 被 WSL 内部进程占用`;
        this.refreshComputedFields(svc);
        return;
      }
      if (svc.owner === 'external') {
        svc.owner = 'none';
        svc.externalPid = null;
        this.setState(svc, 'stopped');
      }
    }
    // 尝试认领上次由本应用启动、现在还在跑的进程
    if (svc.kind === 'command' && svc.state !== 'error') {
      const record = this.deps.runtimes.get(svc.id);
      if (record && (await pidAlive(record.pid))) {
        svc.runtime = {
          pid: record.pid,
          adopted: true,
          intentStop: false,
          startedAt: record.startedAt,
          portConfirmed: true,
          readyRegexSeen: true,
        };
        svc.owner = 'app';
        if (svc.state !== 'running') this.setState(svc, 'running');
        svc.detail = `pid ${record.pid} · 由本应用启动`;
        this.refreshComputedFields(svc);
        return;
      }
      if (record) this.deps.runtimes.remove(svc.id);
    }
    this.refreshComputedFields(svc);
  }

  private refreshComputedFields(svc: Svc): void {
    if (svc.kind === 'command') {
      svc.subtitle = svc.def.subtitle ?? svc.def.cmd ?? '';
      if (svc.state === 'running') svc.status = '运行中';
      else if (svc.state === 'starting') svc.status = '启动中';
      else if (svc.state === 'stopping') svc.status = '停止中';
      else if (svc.state === 'error') svc.status = '错误';
      else svc.status = '已停止';
      if (svc.state === 'running' && !svc.detail) {
        svc.detail = svc.def.port ? `端口 ${svc.def.port} 监听中` : '进程在运行';
      }
    } else if (svc.kind === 'port') {
      svc.status = svc.state === 'running' ? '运行中' : '未运行';
      svc.subtitle = svc.def.subtitle ?? `端口 ${svc.def.port}`;
    }
  }

  private markExited(svc: Svc, code: number | null): void {
    const runtime = svc.runtime;
    svc.runtime = undefined;
    svc.lastExitCode = code;
    if (runtime) this.deps.runtimes.remove(svc.id);
    svc.owner = 'none';
    if (runtime?.intentStop) {
      svc.detail = '已停止';
      this.setState(svc, 'stopped');
    } else if (code === 0) {
      svc.detail = '已退出（0）';
      this.setState(svc, 'stopped');
    } else {
      svc.errorLine = svc.logs.snapshot(60).filter((l) => l.trim()).slice(-1)[0];
      svc.detail = maybeDetail(`进程退出（${code ?? '信號'}）`, svc.errorLine);
      this.setState(svc, 'error');
    }
  }

  private setState(svc: Svc, state: ServiceState): void {
    if (svc.state === state) return;
    svc.state = state;
    svc.since = Date.now();
  }

  /** 供 command driver 的就绪正则调用。 */
  noteLogLine(svcId: string, line: string): void {
    const svc = this.services.get(svcId);
    if (!svc) return;
    if (svc.runtime && svc.def.readyRegex) {
      try {
        if (new RegExp(svc.def.readyRegex, 'i').test(line)) {
          svc.runtime.readyRegexSeen = true;
          if (svc.state === 'starting') this.setState(svc, 'running');
        }
      } catch {
        // 用户写的正则不合法：忽略，靠端口判定
      }
    }
  }

  // ---------------------------------------------------------------- 动作

  async act(id: string, action: ServiceAction): Promise<ActionResult> {
    const svc = this.services.get(id);
    if (!svc) {
      // 未声明的容器没有常驻 Svc（快照时动态生成），直接按 podman:<name> 调容器
      if (id.startsWith('podman:') && id.length > 'podman:'.length) {
        return this.actContainerByName(id.slice('podman:'.length), action);
      }
      return { ok: false, error: '服务不存在' };
    }
    if (svc.kind === 'podman') return this.actPodman(svc, action);
    if (svc.kind === 'port') return { ok: false, error: '端口型服务只能观察，不能启停' };
    if (svc.owner === 'external') return { ok: false, error: '端口被外部进程占用，DevDeck 不会杀别的进程' };

    if (action === 'stop') return this.stopCommand(svc);
    if (action === 'restart') {
      const stop = await this.stopCommand(svc);
      if (!stop.ok) return stop;
    }
    return this.startCommand(svc);
  }

  private async actContainerByName(name: string, action: ServiceAction): Promise<ActionResult> {
    if (action === 'start' || action === 'stop' || action === 'restart') {
      const result = await containerAction(this.deps.getSettings().podman, name, action);
      if (result.ok) await this.refreshPodman(true);
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    return { ok: false, error: `不支持的操作：${action}` };
  }

  private async actPodman(svc: Svc, action: ServiceAction): Promise<ActionResult> {
    const name = svc.def.container;
    if (!name) return { ok: false, error: '这个 podman 服务没有声明 container' };
    const settings = this.deps.getSettings();
    const mapped: 'start' | 'stop' | 'restart' = action;
    const result = await containerAction(settings.podman, name, mapped);
    if (!result.ok) return { ok: false, error: result.error };
    setTimeout(() => void this.refreshPodman(true), 400);
    return { ok: true };
  }

  private async startCommand(svc: Svc): Promise<ActionResult> {
    if (svc.state === 'starting' || svc.state === 'stopping') return { ok: false, error: '正在切换状态，稍等' };
    if (svc.def.type !== 'command' || !svc.def.cmd) return { ok: false, error: '配置缺少 cmd' };
    if (svc.def.port) {
      if (await probePort(svc.def.port)) {
        return { ok: false, error: `端口 ${svc.def.port} 已被占用，先处理占用再启动` };
      }
    }

    const cwd = svc.def.cwd ? path.resolve(svc.project.dir, svc.def.cwd) : svc.project.dir;
    const cmd = svc.def.cmd;
    svc.logs.write(`\n$ ${cmd}\n`);
    const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } as NodeJS.ProcessEnv;
    const child =
      svc.def.shell === 'bash'
        ? spawnBash(cmd, cwd, env)
        : spawn('cmd.exe', ['/d', '/s', '/c', cmd], {
            cwd,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env,
          });

    const runtime: CmdRuntime = {
      pid: child.pid ?? 0,
      child,
      adopted: false,
      intentStop: false,
      startedAt: Date.now(),
      portConfirmed: false,
      readyRegexSeen: false,
    };
    svc.runtime = runtime;
    svc.owner = 'app';
    svc.errorLine = undefined;
    this.setState(svc, 'starting');
    svc.detail = '启动中…';
    if (runtime.pid) {
      this.deps.runtimes.set(svc.id, { pid: runtime.pid, startedAt: runtime.startedAt, port: svc.def.port });
    }
    this.emitSnapshot();

    const pipe = (stream: NodeJS.ReadableStream | null) => {
      stream?.on('data', (buf: Buffer) => {
        const lines = svc.logs.write(buf.toString('utf8'));
        for (const line of lines) this.noteLogLine(svc.id, line);
        this.pushLog(svc.id, lines, svc.state);
      });
    };
    pipe(child.stdout);
    pipe(child.stderr);

    child.on('error', (err) => {
      svc.errorLine = err.message;
      svc.detail = `启动失败：${err.message}`;
      svc.runtime = undefined;
      this.deps.runtimes.remove(svc.id);
      this.setState(svc, 'error');
      this.emitSnapshot();
    });

    child.on('exit', (code) => {
      svc.lastExitCode = code;
      if (svc.runtime === runtime) this.markExited(svc, code);
      this.emitSnapshot();
    });

    if (svc.def.port) {
      void waitForPort(svc.def.port, { timeoutMs: 60_000 }).then((ok) => {
        if (svc.runtime !== runtime) return;
        if (ok) {
          runtime.portConfirmed = true;
          this.setState(svc, 'running');
          svc.detail = `pid ${runtime.pid} · 端口 ${svc.def.port} 监听中`;
        } else if (runtime.child?.exitCode === null) {
          this.setState(svc, 'error');
          svc.detail = `启动超时：端口 ${svc.def.port} 未就绪`;
        }
        this.emitSnapshot();
      });
    } else if (svc.def.readyRegex) {
      setTimeout(() => {
        if (svc.runtime === runtime && svc.state === 'starting' && runtime.readyRegexSeen) {
          this.setState(svc, 'running');
          this.emitSnapshot();
        }
      }, 800);
      setTimeout(() => {
        if (svc.runtime === runtime && svc.state === 'starting' && runtime.child?.exitCode === null) {
          this.setState(svc, 'running');
          svc.detail = '进程在运行（端口未声明）';
          this.emitSnapshot();
        }
      }, 4000);
    } else {
      setTimeout(() => {
        if (svc.runtime === runtime && svc.state === 'starting' && runtime.child?.exitCode === null) {
          this.setState(svc, 'running');
          this.emitSnapshot();
        }
      }, 3000);
    }
    return { ok: true };
  }

  private async stopCommand(svc: Svc): Promise<ActionResult> {
    const runtime = svc.runtime;
    if (!runtime) {
      if (svc.owner === 'external') return { ok: false, error: '这是外部进程，DevDeck 不殺' };
      return { ok: false, error: '没有在运行的进程' };
    }
    runtime.intentStop = true;
    this.setState(svc, 'stopping');
    svc.detail = '正在停止…';
    this.emitSnapshot();

    await killTree(runtime.pid);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const alive = await pidAlive(runtime.pid);
      if (!alive) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const stillAlive = await pidAlive(runtime.pid);
    if (stillAlive) {
      svc.detail = `进程 ${runtime.pid} 未响应终止`;
      this.setState(svc, 'error');
      this.emitSnapshot();
      return { ok: false, error: '进程未响应终止' };
    }
    if (svc.def.port) {
      const deadline2 = Date.now() + 3000;
      while (Date.now() < deadline2 && (await probePort(svc.def.port))) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    this.markExited(svc, 0);
    this.setState(svc, 'stopped');
    svc.detail = '已停止';
    this.emitSnapshot();
    return { ok: true };
  }

  async stopAllCommands(): Promise<void> {
    for (const svc of this.services.values()) {
      if (svc.kind === 'command' && svc.runtime) await this.stopCommand(svc);
    }
  }

  dispose(): void {
    this.stopped = true;
    if (this.logTimer) clearTimeout(this.logTimer);
  }

  // ---------------------------------------------------------------- 日志

  logsFor(id: string, lines = 200): string[] {
    const svc = this.services.get(id);
    if (!svc) return [];
    if (svc.kind === 'podman' && svc.def.container) return svc.logs.snapshot(lines);
    return svc.logs.snapshot(lines);
  }

  /** 统一出口：容器拉 podman logs，命令用内存缓冲。 */
  async logs(id: string, lines = 200): Promise<string[]> {
    const svc = this.services.get(id);
    if (!svc) return [];
    if (svc.kind === 'podman' && svc.def.container) return this.fetchPodmanLogs(id, lines);
    return svc.logs.snapshot(lines);
  }

  async fetchPodmanLogs(id: string, lines = 200): Promise<string[]> {
    const svc = this.services.get(id);
    if (!svc || svc.kind !== 'podman' || !svc.def.container) return [];
    const settings = this.deps.getSettings();
    const result = await containerLogs(settings.podman, svc.def.container, lines, false);
    const buffer = new LogBuffer(600);
    buffer.write(result.text);
    for (const line of buffer.snapshot(lines)) svc.logs.write(`${line}\n`);
    return svc.logs.snapshot(lines);
  }

  follow(id: string | null): void {
    this.subscribed = id;
  }

  private pushLog(id: string, lines: string[], state: ServiceState): void {
    if (!lines.length || this.subscribed !== id) return;
    const bucket = this.pendingLog.get(id) ?? [];
    bucket.push(...lines);
    this.pendingLog.set(id, bucket.slice(-200));
    if (this.logTimer) return;
    this.logTimer = setTimeout(() => {
      this.logTimer = null;
      for (const [serviceId, pending] of this.pendingLog) {
        if (this.subscribed !== serviceId) continue;
        this.deps.onLog({ serviceId, lines: pending, state: this.services.get(serviceId)?.state ?? 'stopped' });
      }
      this.pendingLog.clear();
    }, 80);
  }

  // ---------------------------------------------------------------- 快照

  snapshot(): Snapshot {
    const settings = this.deps.getSettings();
    this.syncPodmanServices();
    const groups: GroupView[] = [];
    for (const project of this.projectOrder) {
      const list = [...this.services.values()]
        .filter((s) => s.kind !== 'podman' && s.project.dir === project.dir)
        .sort((a, b) => a.order - b.order)
        .map((s) => this.toView(s));
      const podmanServices = [...this.services.values()]
        .filter((s) => s.kind === 'podman' && s.def.container && s.project.dir === project.dir)
        .map((s) => this.toView(s));
      const all = [...list, ...podmanServices];
      if (all.length) groups.push({ name: project.name, path: project.dir, services: all });
    }

    const declared = new Set(
      [...this.services.values()].filter((s) => s.kind === 'podman' && s.def.container).map((s) => s.def.container as string),
    );
    const unregistered: ServiceView[] = [];
    if (settings.podman.enabled && settings.ui.showUndeclaredContainers) {
      this.podmanContainers
        .filter((c) => !declared.has(c.name))
        .forEach((container, index) => {
          const state = mapContainerState(container.state);
          const idle = !(state === 'running' || state === 'starting');
          unregistered.push({
            id: `podman:${container.name}`,
            kind: 'podman',
            name: container.name,
            project: 'Podman（未注册）',
            state,
            owner: 'external',
            subtitle: container.image,
            status: container.status ? container.status.toUpperCase() : container.state,
            detail: container.ports || container.image,
            canStart: idle,
            canStop: !idle,
            autoStart: false,
            since: this.lastTick,
            port: parsePortFromStatus(container.ports),
            order: index,
          });
        });
      if (unregistered.length) groups.push({ name: 'Podman（未注册）', services: unregistered });
    }

    const all = groups.flatMap((g) => g.services);
    return {
      groups,
      podman: { ...this.podmanStatus },
      runningCount: all.filter((s) => s.state === 'running').length,
      totalCount: all.length,
      lastTick: this.lastTick,
      configErrors: this.configErrors,
      settings,
    };
  }

  private toView(svc: Svc): ServiceView {
    const external = svc.owner === 'external';
    const settings = this.deps.getSettings();
    const autoStart = settings.autoStart[svc.id] ?? svc.def.autoStart ?? false;
    const idleState = svc.state === 'stopped' || svc.state === 'error';
    const canStart =
      svc.kind === 'podman'
        ? idleState && !!svc.def.container
        : svc.kind === 'command' && !svc.runtime && !external && idleState;
    const canStop =
      svc.kind === 'podman'
        ? (svc.state === 'running' || svc.state === 'starting') && !!svc.def.container
        : svc.kind === 'command' && !!svc.runtime && svc.owner === 'app';
    return {
      id: svc.id,
      kind: svc.kind,
      name: svc.def.name,
      project: svc.project.name,
      state: svc.state,
      owner: svc.owner,
      port: svc.def.port,
      url: svc.def.url,
      subtitle: svc.subtitle,
      status: svc.status,
      detail: svc.detail,
      canStart,
      canStop,
      autoStart,
      since: svc.since,
      errorLine: svc.errorLine,
      projectPath: svc.project.dir,
      order: svc.order,
    };
  }

  emitSnapshot(): void {
    const snapshot = this.snapshot();
    const json = JSON.stringify(snapshot);
    if (json === this.lastSnapshotJson) return;
    this.lastSnapshotJson = json;
    this.deps.onSnapshot(snapshot);
  }
}

/** 服务 id：podman 容器全机唯一，命令/端口按项目隔离。 */
function idFor(project: DiscoveredProject, def: ServiceDef): string {
  if (def.type === 'podman') return `podman:${def.container ?? def.id}`;
  return `${def.type}:${project.dir}:${def.id}`;
}

function maybeDetail(base: string, line?: string): string {  return line ? `${base} · ${line.slice(0, 120)}` : base;
}

function parsePortFromStatus(ports: string): number | undefined {
  const match = ports.match(/(\d+)->\d+/);
  return match ? Number(match[1]) : undefined;
}

/** Git Bash 路径：优先 Git for Windows 自带的 bash，其次 PATH 里的 bash。 */
function bashPath(): string {
  const candidates = [
    process.env.DEVDECK_BASH,
    'D:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return 'bash';
}

/** 用 bash 跑脚本：-c 直接执行命令串，工作目录保持项目目录。 */
function spawnBash(cmd: string, cwd: string, env: NodeJS.ProcessEnv) {
  return spawn(bashPath(), ['-c', cmd], {
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
}
