/** 从一个已有项目里生成 devdeck.json：读 package.json 的 scripts，猜端口。 */
import fs from 'node:fs';
import path from 'node:path';
import type { ImportResult } from '../shared/types';
import type { DevdeckFile, ServiceDef } from '../shared/schema';

const SCRIPT_ORDER = ['dev', 'start', 'serve', 'develop', 'debug', 'preview'];

function pickScripts(scripts: Record<string, string>): string[] {
  const keys = Object.keys(scripts);
  const primary = keys.filter((k) => SCRIPT_ORDER.includes(k));
  const ordered = SCRIPT_ORDER.filter((k) => primary.includes(k));
  const combos = keys.filter((k) => /^(dev|start|serve):/.test(k)).slice(0, 3);
  return [...ordered, ...combos];
}

function guessPort(dir: string, scripts: Record<string, string>): number | undefined {
  const pkgPath = path.join(dir, 'package.json');
  let pkg: Record<string, unknown> = {};
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const deps = {
    ...((pkg.dependencies as Record<string, string>) ?? {}),
    ...((pkg.devDependencies as Record<string, string>) ?? {}),
  };
  const allScripts = Object.values(scripts).join(' ');
  if (deps.vite || deps['@vitejs/plugin-react'] || /vite/.test(allScripts)) return 5173;
  if (deps.next) return 3000;
  if (deps['react-scripts']) return 3000;
  if (deps['@angular/cli']) return 4200;
  if (deps.nuxt) return 3000;
  if (/--port\s+(\d+)/.test(allScripts)) {
    const m = allScripts.match(/--port\s+(\d+)/);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/** 顺带认 scripts/ 下的 .sh / .py 脚本：dev.sh 用 bash 跑，serve_docs.py 用 python 跑。 */
function detectShellScripts(dir: string): ServiceDef[] {
  const scriptsDir = path.join(dir, 'scripts');
  if (!fs.existsSync(scriptsDir)) return [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(scriptsDir);
  } catch {
    return [];
  }
  const out: ServiceDef[] = [];
  const seen = new Set<string>();
  const read = (file: string): string => {
    try {
      return fs.readFileSync(path.join(scriptsDir, file), 'utf8').slice(0, 4000);
    } catch {
      return '';
    }
  };
  const guess = (text: string, fallback?: number): number | undefined => {
    const m = text.match(/DEFAULT_PORT\s*=\s*(\d+)/) || text.match(/--port\s+(\d+)/) || text.match(/PORT=([0-9]{2,5})/);
    return m ? Number(m[1]) : fallback;
  };
  for (const name of names.sort()) {
    if (name.startsWith('_') || name.startsWith('.')) continue;
    const lower = name.toLowerCase();
    if (lower.endsWith('.sh') && /^(dev|start|serve|run)/.test(lower) && !seen.has(lower)) {
      seen.add(lower);
      const body = read(name);
      const port = guess(body);
      const def: ServiceDef = {
        id: name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-'),
        name: `${name.replace(/\.sh$/i, '')}（bash）`,
        type: 'command',
        cmd: `bash scripts/${name}`,
        shell: 'bash',
        subtitle: `bash scripts/${name}`,
      };
      if (port) {
        def.port = port;
        def.url = `http://127.0.0.1:${port}`;
      }
      out.push(def);
    } else if (lower.endsWith('.py') && /^(serve|server|docs)/.test(lower) && !seen.has(lower)) {
      seen.add(lower);
      const body = read(name);
      const port = guess(body, 8766);
      const def: ServiceDef = {
        id: name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-'),
        name: `${name.replace(/\.py$/i, '')}（python）`,
        type: 'command',
        cmd: `python scripts/${name}`,
        subtitle: `python scripts/${name}`,
      };
      if (port) {
        def.port = port;
        def.url = `http://127.0.0.1:${port}`;
      }
      out.push(def);
    }
  }
  return out.slice(0, 4);
}

export function buildDevdeckFile(dir: string): { file: DevdeckFile; count: number } | { error: string } {
  const extra = detectShellScripts(dir);
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    if (!extra.length) return { error: '这个目录里没有 package.json，也没有 scripts/ 下的 dev.sh 或 serve_docs.py' };
    return {
      file: { version: 1, project: path.basename(dir), services: extra },
      count: extra.length,
    };
  }
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    return { error: `package.json 解析失败：${(err as Error).message}` };
  }
  const scripts = (pkg.scripts as Record<string, string>) ?? {};
  const picked = pickScripts(scripts);
  if (!picked.length && !extra.length) return { error: 'package.json 里没有 dev / start / serve 之类的脚本' };

  const port = guessPort(dir, scripts);
  const services: ServiceDef[] = picked.map((key, index) => {
    const isServer = /(^|:)(server|api|backend)/.test(key);
    const def: ServiceDef = {
      id: key.replace(/[^a-zA-Z0-9_-]/g, '-'),
      name: key,
      type: 'command',
      cmd: `npm run ${key}`,
      subtitle: scripts[key] ? scripts[key].slice(0, 56) : key,
    };
    if (index === 0 && port && !isServer) {
      def.port = port;
      def.url = `http://127.0.0.1:${port}`;
    }
    return def;
  });

  const all = [...services, ...extra];
  return {
    file: {
      version: 1,
      project: typeof pkg.name === 'string' ? pkg.name : path.basename(dir),
      services: all,
    },
    count: all.length,
  };
}

export function importProject(dir: string): ImportResult {
  const target = path.join(dir, 'devdeck.json');
  const existing = fs.existsSync(target);
  const built = buildDevdeckFile(dir);
  if ('error' in built) return { ok: false, error: built.error };
  if (existing) return { ok: false, error: '这个项目已经有 devdeck.json，不覆盖', written: target };
  try {
    fs.writeFileSync(target, `${JSON.stringify(built.file, null, 2)}\n`, 'utf8');
  } catch (err) {
    return { ok: false, error: `写入失败：${(err as Error).message}` };
  }
  return { ok: true, written: target, services: built.count };
}
