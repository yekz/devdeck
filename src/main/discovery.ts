/** 扫描根目录，找项目里的 devdeck.json；对找到的文件做 watch + 60s 兜底重扫。 */
import fs from 'node:fs';
import path from 'node:path';
import { parseDevdeckFile, type ServiceDef } from '../shared/schema';
import type { ConfigError } from '../shared/types';

export const DEVDECK_FILE = 'devdeck.json';

export const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.output',
  'target',
  'coverage',
  '.cache',
  '.turbo',
  '.vite',
  'release',
  'out',
  'vendor',
]);

export interface DiscoveredProject {
  dir: string;
  file: string;
  name: string;
  services: ServiceDef[];
  mtimeMs: number;
}

export interface DiscoveryResult {
  projects: DiscoveredProject[];
  errors: ConfigError[];
}

function readProject(file: string): { project?: DiscoveredProject; error?: ConfigError } {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { error: { path: file, message: `不是合法的 JSON：${(err as Error).message}` } };
  }
  const parsed = parseDevdeckFile(raw);
  if (!parsed.ok) {
    return { error: { path: file, message: parsed.errors.join('；') } };
  }
  const dir = path.dirname(file);
  const stat = fs.statSync(file);
  return {
    project: {
      dir,
      file,
      name: parsed.data.project ?? path.basename(dir),
      services: parsed.data.services,
      mtimeMs: stat.mtimeMs,
    },
  };
}

interface WalkState {
  projects: DiscoveredProject[];
  errors: ConfigError[];
  seen: Set<string>;
}

function walk(dir: string, depthLeft: number, state: WalkState): void {
  const real = path.resolve(dir);
  if (state.seen.has(real)) return;
  state.seen.add(real);

  const candidate = path.join(real, DEVDECK_FILE);
  if (fs.existsSync(candidate)) {
    const { project, error } = readProject(candidate);
    if (project) state.projects.push(project);
    if (error) state.errors.push(error);
    // 命中项目就不再往里钻，避免嵌套项目重复注册
    return;
  }
  if (depthLeft <= 0) return;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(real, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    if (IGNORED_DIRS.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    walk(path.join(real, entry.name), depthLeft - 1, state);
  }
}

export async function scanForProjects(roots: string[], depth = 2): Promise<DiscoveryResult> {
  const state: WalkState = { projects: [], errors: [], seen: new Set() };
  const unique = [...new Set(roots.map((r) => path.resolve(r)))];
  for (const root of unique) {
    if (!fs.existsSync(root)) {
      state.errors.push({ path: root, message: '扫描根目录不存在' });
      continue;
    }
    walk(root, Math.max(0, depth), state);
  }
  state.projects.sort((a, b) => a.name.localeCompare(b.name));
  return { projects: state.projects, errors: state.errors };
}

export interface DiscoveryOptions {
  roots: string[];
  depth: number;
}

/** 发现器：watch 每个 devdeck.json（去抖 300ms），外加 60s 兜底重扫。 */
export class Discovery {
  private watchers = new Map<string, fs.FSWatcher>();
  private debounce: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private busy = false;
  private stopped = true;
  last: DiscoveryResult = { projects: [], errors: [] };

  constructor(
    private readonly getOptions: () => DiscoveryOptions,
    private readonly onChange: (result: DiscoveryResult) => void,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.refresh();
    this.interval = setInterval(() => void this.refresh(), 60_000);
    this.interval.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.interval) clearInterval(this.interval);
    if (this.debounce) clearTimeout(this.debounce);
    this.interval = null;
    this.debounce = null;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  async refresh(): Promise<DiscoveryResult> {
    if (this.busy) return this.last;
    this.busy = true;
    try {
      const { roots, depth } = this.getOptions();
      const result = await scanForProjects(roots, depth);
      this.last = result;
      this.syncWatchers(result);
      this.onChange(result);
      return result;
    } finally {
      this.busy = false;
    }
  }

  private scheduleRefresh(): void {
    if (this.stopped) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.refresh();
    }, 300);
    this.debounce.unref?.();
  }

  private syncWatchers(result: DiscoveryResult): void {
    const wanted = new Set(result.projects.map((p) => p.file));
    for (const [file, watcher] of this.watchers) {
      if (!wanted.has(file)) {
        watcher.close();
        this.watchers.delete(file);
      }
    }
    for (const file of wanted) {
      if (this.watchers.has(file)) continue;
      try {
        const watcher = fs.watch(file, { persistent: false }, () => this.scheduleRefresh());
        watcher.on('error', () => {
          watcher.close();
          this.watchers.delete(file);
        });
        this.watchers.set(file, watcher);
      } catch {
        // 文件被删/无权限：交给 60s 兜底
      }
    }
  }
}
