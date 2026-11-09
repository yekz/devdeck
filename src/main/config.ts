/** 全局配置与运行态文件的读写（都在 userData 下）。 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeSettings, settingsSchema } from '../shared/schema';
import type { DeepPartial, Settings } from '../shared/types';

export function readJson<T = unknown>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function merge<T>(base: T, patch: DeepPartial<T>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) continue;
    const prev = out[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && prev && typeof prev === 'object' && !Array.isArray(prev)) {
      out[key] = merge(prev as Record<string, unknown>, value as DeepPartial<Record<string, unknown>>);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

export class ConfigStore {
  private current: Settings;

  constructor(private readonly file: string) {
    const raw = readJson(this.file);
    this.current = normalizeSettings(raw);
    if (raw == null) this.save();
    else {
      // 老版本配置缺字段时补齐
      const normalized = settingsSchema.parse(this.current);
      if (JSON.stringify(normalized) !== JSON.stringify(raw)) {
        this.current = normalized;
        this.save();
      }
    }
  }

  get(): Settings {
    return this.current;
  }

  set(patch: DeepPartial<Settings>): Settings {
    const next = normalizeSettings(merge(this.current, patch));
    this.current = next;
    this.save();
    return next;
  }

  save(): void {
    writeJson(this.file, this.current);
  }
}

export interface RuntimeRecord {
  pid: number;
  startedAt: number;
  port?: number;
}

/** runtimes.json：记录由本应用启动的命令型服务，重启后据此认领。 */
export class RuntimesStore {
  private map: Record<string, RuntimeRecord> = {};

  constructor(private readonly file: string) {
    const raw = readJson<Record<string, RuntimeRecord>>(this.file);
    if (raw && typeof raw === 'object') this.map = raw;
  }

  get(id: string): RuntimeRecord | undefined {
    return this.map[id];
  }

  all(): Record<string, RuntimeRecord> {
    return { ...this.map };
  }

  set(id: string, record: RuntimeRecord): void {
    this.map[id] = record;
    writeJson(this.file, this.map);
  }

  remove(id: string): void {
    if (!(id in this.map)) return;
    delete this.map[id];
    writeJson(this.file, this.map);
  }

  prune(keep: Set<string>): void {
    let changed = false;
    for (const id of Object.keys(this.map)) {
      if (!keep.has(id)) {
        delete this.map[id];
        changed = true;
      }
    }
    if (changed) writeJson(this.file, this.map);
  }
}
