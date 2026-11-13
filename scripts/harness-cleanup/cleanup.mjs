#!/usr/bin/env node
/**
 * Harness Cleanup 执行体 —— 唯一真正动磁盘的地方。
 *
 * 独立于 DevDeck.exe 存在（resources/harness-cleanup/），改规则改逻辑都不用重打包。
 *
 * 用法：
 *   node cleanup.mjs --scan  --keep-days 3 [--only qodercn]
 *   node cleanup.mjs --clean --keep-days 3 [--only qodercn] [--dry-run] [--trigger manual]
 *
 * 约定：
 *   - stdout 只输出一行 JSON（Rust 侧解析）；诊断信息走 stderr。
 *   - 规则全部来自同目录 harness-rules.json，本文件不含任何路径常量。
 *   - 只按声明路径清理；绝不按后缀在应用数据根目录递归（那会删掉 LevelDB 的 .log）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.join(HERE, 'harness-rules.json');

const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir();

/**
 * 跨平台路径层 —— 规则文件只写 {token}，目录惯例的差异全部收在这里。
 * Windows 与 macOS 把同一件事放在完全不同的地方（Application Support / Caches / Logs），
 * 规则本身不该知道这些；加新平台时只改这一段与 TOKENS 表。
 */
const PLATFORM = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
const IS_WIN = PLATFORM === 'win';
const SEP = IS_WIN ? '\\' : '/';

const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const APP_SUPPORT = IS_WIN ? APPDATA : path.join(HOME, 'Library', 'Application Support');
const APP_SUPPORT_LOCAL = IS_WIN ? LOCALAPPDATA : path.join(HOME, 'Library', 'Application Support');
const CACHES = IS_WIN ? LOCALAPPDATA : path.join(HOME, 'Library', 'Caches');
const LOGS = IS_WIN ? LOCALAPPDATA : path.join(HOME, 'Library', 'Logs');
const TEMP_DIR = IS_WIN
  ? process.env.TEMP || path.join(LOCALAPPDATA, 'Temp')
  : process.env.TMPDIR || '/tmp';
const PROGRAM_DATA = IS_WIN ? process.env.ProgramData || 'C:\\ProgramData' : '/Library/Application Support';

const TOKENS = [
  ['{home}', HOME],
  ['{appdata}', APP_SUPPORT],
  ['{localappdata}', APP_SUPPORT_LOCAL],
  ['{caches}', CACHES],
  ['{logs}', LOGS],
  ['{temp}', TEMP_DIR],
  ['{programdata}', PROGRAM_DATA],
];

/** 日志目录：Windows 与 Rust 侧一致用 %APPDATA%\DevDeck；mac 用 Application Support。--log-dir 可覆盖。 */
let LOG_DIR = path.join(APP_SUPPORT, 'DevDeck', 'cleanup-logs');

const MAX_DEPTH = 14;

// ── 参数 ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { action: 'scan', keepDays: 3, only: null, dryRun: false, trigger: 'manual', includeConfirm: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scan') out.action = 'scan';
    else if (a === '--clean') out.action = 'clean';
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--keep-days') out.keepDays = Number(argv[++i]) || 3;
    else if (a === '--only') out.only = argv[++i] || null;
    else if (a === '--trigger') out.trigger = argv[++i] || 'manual';
    else if (a === '--include-confirm') out.includeConfirm = true;
    else if (a === '--log-dir') out.logDir = argv[++i] || null;
  }
  if (!Number.isFinite(out.keepDays) || out.keepDays < 1) out.keepDays = 3;
  return out;
}

// ── 路径工具 ────────────────────────────────────────────────────────────────
/** 展开 {token} / ~ / 老的 %APPDATA% 写法，统一成当前系统的绝对路径 */
function expand(p) {
  let s = String(p);
  for (const [token, value] of TOKENS) {
    if (s.includes(token)) s = s.split(token).join(value);
    const upper = token.toUpperCase();
    if (s.includes(upper)) s = s.split(upper).join(value);
  }
  s = s
    .replace(/%APPDATA%/gi, APPDATA)
    .replace(/%LOCALAPPDATA%/gi, LOCALAPPDATA)
    .replace(/%USERPROFILE%/gi, HOME)
    .replace(/%TEMP%/gi, TEMP_DIR)
    .replace(/%PROGRAMDATA%/gi, PROGRAM_DATA);
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = HOME + s.slice(1);
  s = IS_WIN ? s.replace(/\//g, '\\') : s.replace(/\\/g, '/');
  return path.resolve(s);
}

/** 反过来：给界面看的短路径（按平台给本地习惯的写法） */
const DISPLAY_ROOTS = IS_WIN
  ? [
      [LOCALAPPDATA, '%LOCALAPPDATA%'],
      [APPDATA, '%APPDATA%'],
      [HOME, '~'],
    ]
  : [
      [path.join(HOME, 'Library', 'Application Support'), '{appdata}'],
      [path.join(HOME, 'Library', 'Caches'), '{caches}'],
      [path.join(HOME, 'Library', 'Logs'), '{logs}'],
      [HOME, '~'],
    ];

function display(abs) {
  for (const [root, label] of DISPLAY_ROOTS) {
    const a = IS_WIN ? abs.toLowerCase() : abs;
    const r = IS_WIN ? root.toLowerCase() : root;
    if (a === r) return label;
    if (a.startsWith(r + SEP)) return label + abs.slice(root.length);
  }
  return abs;
}

/**
 * Windows 长路径前缀：.qoder-cn\logs\runs 里有超过 260 字符的目录。
 * UNC 路径不能简单拼前缀：`\\server\share` + `\\?\` 是非法的，正确写法是把
 * 前导 `\\` 换成 `\\?\UNC\`。当前规则里没有 UNC 路径，但网络盘 / 映射盘
 * 上的项目迟早会碰到，这里先把边界补对。
 */
function lp(p) {
  if (!IS_WIN) return p;
  if (p.startsWith('\\\\?\\')) return p; // 已带前缀（含 \\?\UNC\）原样返回，保证幂等
  if (p.startsWith('\\\\')) return '\\\\?\\UNC\\' + p.slice(2); // UNC: \\server\share → \\?\UNC\server\share
  return '\\\\?\\' + p;
}

function statSafe(p) {
  try {
    return fs.lstatSync(lp(p));
  } catch {
    return null;
  }
}

// ── 安全边界 ────────────────────────────────────────────────────────────────
const PROTECTED_EXT = new Set(['.sqlite', '.sqlite3', '.vscdb', '.db', '.db-wal', '.db-shm']);
const PROTECTED_DIRS = new Set(['local storage', 'session storage', 'network', 'indexeddb']);
const PROTECTED_FILES = new Set(['preferences', 'local state', 'cookies', 'cookies-journal', 'login data', 'web data']);

/**
 * harness-rules.json 里每个 harness 的 keep 是「绝对不能删的路径」。旧实现只把它渲染
 * 到界面上，删除时压根没看——一旦某条 entries / cache-scan 路径覆盖到它就会误删。
 * 这里在 run() 开头把当前平台的 keep 展开成规范路径集合，注入 isProtectedPath。
 */
let KEEP_ROOTS = [];
let CARVEOUT_ROOTS = [];

/** 统一成分隔符为 / 的比较串；Windows 不分大小写，并去掉长路径前缀。 */
function normPath(p) {
  let s = String(p);
  if (s.startsWith('\\\\?\\')) s = s.slice(4);
  s = s.replace(/[\\/]+/g, '/').replace(/\/+$/, '');
  return IS_WIN ? s.toLowerCase() : s;
}

/** 这条路径是否落在 keep 声明的保护范围里。 */
function isKept(p) {
  if (!KEEP_ROOTS.length) return false;
  const n = normPath(p);
  for (const k of KEEP_ROOTS) {
    // 目录单元包含 keep：递归删会连它一起删，一律保护，不能开口子。
    if (k.startsWith(n + '/')) return true;
    if (n !== k && !n.startsWith(k + '/')) continue;
    // n 落在 k 的子树里：更深的显式 entry 是用户主动开的口子（例：zcode 的 plugins/cache）
    if (CARVEOUT_ROOTS.some((c) => c.startsWith(k + '/') && (n === c || n.startsWith(c + '/')))) continue;
    return true;
  }
  return false;
}

/** 这个路径（文件或目录）里有没有不该删的东西 */
function isProtectedPath(p) {
  const base = path.basename(p).toLowerCase();
  if (PROTECTED_FILES.has(base)) return true;
  const ext = path.extname(base);
  if (PROTECTED_EXT.has(ext)) return true;
  const parts = p.toLowerCase().split(/[\\/]+/);
  for (const part of parts) if (PROTECTED_DIRS.has(part)) return true;
  if (isKept(p)) return true;
  return false;
}

/** 拒绝删根目录、用户主目录、AppData 这类东西 */
function isDeletableRoot(p) {
  const trimmed = p.replace(/[\\/]+$/, '');
  const norm = (IS_WIN ? trimmed : trimmed || '/').toLowerCase();
  const guards = [HOME, APPDATA, LOCALAPPDATA, APP_SUPPORT, CACHES, LOGS, TEMP_DIR, path.dirname(HOME)]
    .filter(Boolean)
    .map((g) => g.toLowerCase().replace(/[\\/]+$/, ''));
  if (guards.includes(norm)) return false;
  if (IS_WIN && /^[a-z]:$/i.test(norm)) return false;
  const depth = norm.split(/[\\/]+/).filter(Boolean).length;
  return depth >= 3;
}

// ── 目录遍历 ────────────────────────────────────────────────────────────────
/**
 * 统计一棵树的体积/文件数/最新 mtime，顺带按 cutoff 分出「要删的旧文件」。
 * 不跟随符号链接与 junction（防止一个 junction 把删除带出边界）。
 */
function walk(root, cutoff, maxDepth) {
  const res = { files: 0, bytes: 0, newest: 0, oldFiles: [], oldBytes: 0, hasProtected: false, oldHasProtected: false };
  // 深度必须跟着队列里每个目录走，不能用一个全局计数器（那样兄弟目录会互相吃掉额度）
  const dirs = [{ dir: root, level: 0 }];
  let guard = 0;
  while (dirs.length) {
    const { dir, level } = dirs.pop();
    if (++guard > 400000) break;
    let entries;
    try {
      entries = fs.readdirSync(lp(dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (isProtectedPath(full)) res.hasProtected = true;
        if (maxDepth === undefined || level < maxDepth) dirs.push({ dir: full, level: level + 1 });
        continue;
      }
      if (!e.isFile()) continue;
      const st = statSafe(full);
      if (!st) continue;
      res.files++;
      res.bytes += st.size;
      if (st.mtimeMs > res.newest) res.newest = st.mtimeMs;
      if (st.mtimeMs < cutoff) {
        if (isProtectedPath(full)) {
          res.oldHasProtected = true;
        } else {
          res.oldFiles.push(full);
          res.oldBytes += st.size;
        }
      }
    }
  }
  return res;
}

/** 只看深度优先的目录列表（cache-scan 用） */
function scanCacheDirs(root, names, depth, skip) {
  const found = [];
  const queue = [{ dir: root, level: 0, rel: '' }];
  while (queue.length) {
    const { dir, level, rel } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(lp(dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const childRel = rel ? rel + '/' + e.name : e.name;
      if (skip.some((s) => s.toLowerCase() === childRel.toLowerCase())) continue;
      const full = path.join(dir, e.name);
      if (names.has(e.name.toLowerCase())) {
        found.push(full);
        continue; // 命中后不再往里钻，避免重复统计
      }
      if (level + 1 < depth) queue.push({ dir: full, level: level + 1, rel: childRel });
    }
  }
  return found;
}

// ── 单个 entry 的判定 ───────────────────────────────────────────────────────
const LOG_DIR_NAMES = new Set(['logs', 'log']);

const GUID_RE = /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i;

function matchTemp(name, patterns) {
  for (const pat of patterns) {
    if (pat === '{GUID}') {
      if (GUID_RE.test(name)) return true;
      continue;
    }
    const rx = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
    if (rx.test(name)) return true;
  }
  return false;
}

/**
 * 把一个 entry 展开成「可清理单元」列表。
 * 返回 { units: [{path, files, bytes, kind:'file'|'dir'}], scan: {files, bytes, dirs}, skipped }
 */
function planEntry(entry, cutoff, rules) {
  const root = expand(entry.path);
  const mode = entry.mode || 'files';
  const scan = { files: 0, bytes: 0, dirs: 0 };
  const units = [];
  const st = statSafe(root);
  if (!st || !st.isDirectory()) return { units, scan, missing: true };

  // logs-scan：根目录下面套了几层（每个版本一个 hash、每个产品一个目录），
  // 真正的日志在更深的 logs/ 里。先按名字找到所有 logs 目录，再对它们的子项逐个按 mtime 判定。
  if (mode === 'logs-scan') {
    const found = scanCacheDirs(root, LOG_DIR_NAMES, entry.depth || 3, entry.skip || []);
    for (const dir of found) {
      const sub = planEntry({ ...entry, mode: 'entries', path: dir }, cutoff, rules);
      if (sub.missing) continue;
      units.push(...sub.units);
      scan.files += sub.scan.files;
      scan.bytes += sub.scan.bytes;
      scan.dirs += sub.scan.dirs;
    }
    return { units, scan, missing: false };
  }

  if (mode === 'entries' || mode === 'temp') {
    let children;
    try {
      children = fs.readdirSync(lp(root), { withFileTypes: true });
    } catch {
      return { units, scan, missing: false };
    }
    for (const e of children) {
      if (e.isSymbolicLink()) continue;
      if (mode === 'temp' && !matchTemp(e.name, entry.patterns && entry.patterns !== 'inherit' ? entry.patterns : rules.tempPatterns)) continue;
      const full = path.join(root, e.name);
      // 直接落在保护范围内的子项（keep 声明的目录、受保护目录名、受保护文件）整项不碰，
      // 也不计入「可释放」估算，避免界面把它显示成待删项。
      if (isProtectedPath(full)) continue;
      const w = e.isDirectory()
        ? walk(full, cutoff, undefined)
        : (() => {
            const s = statSafe(full);
            if (!s) return null;
            return { files: 1, bytes: s.size, newest: s.mtimeMs, oldFiles: [], oldBytes: 0, hasProtected: false, oldHasProtected: false };
          })();
      if (!w) continue;
      scan.files += w.files;
      scan.bytes += w.bytes;
      if (e.isDirectory()) scan.dirs++;
      // 只要有任一文件在窗口内，整项跳过（不切碎跨天的会话）
      if (w.newest >= cutoff) continue;
      // 目录名本身受保护（Local Storage / Network / keep 声明的目录）：整体不删。
      // 注意 walk 会继续下钻这类目录，它的文件也在 oldFiles 里，所以不能在这里
      // 退化成逐文件，否则等于把「整体保留」拆成了「删空内容」。
      if (e.isDirectory() && w.hasProtected) continue;
      if (e.isDirectory() && w.oldHasProtected) {
        // 目录里有受保护的「文件」（状态库 / keep 文件）：绝不能整目录 recursive
        // 删，那会把状态库一起带走。改成逐文件：只列「过期且未受保护」的文件
        // 为可删单元，其余原样保留。
        for (const f of w.oldFiles) {
          if (isProtectedPath(f)) continue;
          const s = statSafe(f);
          units.push({ path: f, files: 1, bytes: s ? s.size : 0, kind: 'file' });
        }
        continue;
      }
      units.push({ path: full, files: w.files, bytes: w.bytes, kind: e.isDirectory() ? 'dir' : 'file' });
    }
    return { units, scan, missing: false };
  }

  if (mode === 'cache' || mode === 'files' || mode === 'cache-scan') {
    const targets =
      mode === 'cache-scan'
        ? scanCacheDirs(root, new Set(rules.cacheDirNames.map((n) => n.toLowerCase())), entry.depth || 1, entry.skip || [])
        : [root];
    for (const target of targets) {
      // cache-scan 找到的就是缓存目录本身，里面再深也要全算；depth 只管「找目录」的深度
      const w = walk(target, cutoff, mode === 'cache-scan' ? undefined : entry.depth);
      scan.files += w.files;
      scan.bytes += w.bytes;
      for (const f of w.oldFiles) units.push({ path: f, files: 1, bytes: statSafe(f)?.size || 0, kind: 'file' });
    }
    return { units, scan, missing: false };
  }

  return { units, scan, missing: true };
}

// ── 扫描 / 清理 ─────────────────────────────────────────────────────────────
function applyUnits(units, apply) {
  let removed = 0;
  let reclaim = 0;
  const failed = [];
  for (const u of units) {
    if (!isDeletableRoot(u.path) || isProtectedPath(u.path)) {
      failed.push({ path: display(u.path), error: '受保护路径，已跳过' });
      continue;
    }
    if (!apply) {
      removed++;
      reclaim += u.bytes;
      continue;
    }
    try {
      fs.rmSync(lp(u.path), { recursive: true, force: true, maxRetries: 2 });
      removed++;
      reclaim += u.bytes;
    } catch (err) {
      failed.push({ path: display(u.path), error: String(err && err.message ? err.message : err) });
    }
  }
  return { removed, reclaim, failed };
}

function run(opts) {
  const rules = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'));
  const keepDays = opts.keepDays;
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const cutoffMs = startOfToday - (keepDays - 1) * 86400000;
  const apply = opts.action === 'clean' && !opts.dryRun;

  // keep 不是装饰：把当前平台生效的 keep 路径注入 isProtectedPath，删除时真正生效。
  // 口子只认「显式声明」：作者在 keep 子树里又写了一条更深的 entry（例：zcode 的
  // plugins/cache，keep 的 why 明写「只清其中的 cache 目录」），说明是有意放行。
  // cache-scan 动态发现的缓存目录不算显式声明——doubao 把整个 sandbox_runtime 写进
  // keep 并注明「删了要重装组件」，那种整棵保留的意图必须尊重，不能由脚本推断推翻。
  const active = rules.harnesses.filter((h) => !Array.isArray(h.os) || h.os.includes(PLATFORM));
  KEEP_ROOTS = active.flatMap((h) => h.keep || []).map((k) => normPath(expand(k.path)));
  const activeEntries = active.flatMap((h) =>
    (h.entries || []).filter((e) => !Array.isArray(e.os) || e.os.includes(PLATFORM)),
  );
  CARVEOUT_ROOTS = activeEntries
    .map((e) => normPath(expand(e.path)))
    .filter((e) => KEEP_ROOTS.some((k) => e.startsWith(k + '/')));

  const items = [];
  const totals = { bytes: 0, files: 0, dirs: 0, reclaim: 0, removed: 0 };
  const allFailed = [];
  const logLines = [];

  for (const h of rules.harnesses) {
    if (opts.only && h.id !== opts.only) continue;
    // 只在对应系统上才会出现的 harness（比如 mac 的 ~/Library/Logs 项）
    if (Array.isArray(h.os) && !h.os.includes(PLATFORM)) continue;
    const probes = (h.probes || []).map((p) => ({ path: display(expand(p)), exists: !!statSafe(expand(p)) }));
    const installed = probes.some((p) => p.exists);
    const groups = [];
    const keepList = (h.keep || []).map((k) => {
      const s = statSafe(expand(k.path));
      return { path: display(expand(k.path)), bytes: s && s.isFile() ? s.size : 0, why: k.why || '保留' };
    });

    let harnessReclaim = 0;
    let harnessRemoved = 0;
    let harnessFiles = 0;
    let harnessDirs = 0;
    let harnessConfirm = 0;

    for (const entry of h.entries || []) {
      if (Array.isArray(entry.os) && !entry.os.includes(PLATFORM)) continue;
      const kind = entry.kind || 'log';
      const risk = entry.risk || 'safe';
      const { units, scan, missing } = planEntry(entry, cutoffMs, rules);
      const allBytes = units.reduce((a, u) => a + u.bytes, 0);
      const allFiles = units.reduce((a, u) => a + u.files, 0);
      const dirs = units.filter((u) => u.kind === 'dir').length;

      if (missing) continue;

      // risk=confirm 的条目（比如夸克的 remote_resource_cache）默认不碰，
      // 只在界面上标出来，等用户明确勾了「包含需确认项」再清。
      const skipped = risk === 'confirm' && !opts.includeConfirm;
      const effective = skipped ? [] : units;
      const bytes = skipped ? 0 : allBytes;
      const files = skipped ? 0 : allFiles;

      const res = applyUnits(effective, apply);
      if (apply) {
        for (const f of res.failed) allFailed.push(f);
        for (const u of effective) {
          logLines.push(`${fmtClock(new Date())}\trm\t${u.files}\t${u.bytes}\t${display(u.path)}`);
        }
      }
      harnessConfirm += skipped ? allBytes : 0;
      harnessReclaim += res.reclaim;
      harnessRemoved += res.removed;
      harnessFiles += files;
      harnessDirs += dirs;

      let g = groups.find((x) => x.kind === kind);
      if (!g) {
        g = { kind, bytes: 0, files: 0, dirs: 0, reclaim: 0, entries: [] };
        groups.push(g);
      }
      g.bytes += scan.bytes;
      g.files += scan.files;
      g.dirs += dirs;
      g.reclaim += bytes;
      // 目录级模式（entries/temp/cache-scan）命中很多子项时，摘出最大的几条给界面看
      const samples = units
        .slice()
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 6)
        .map((u) => ({ path: display(u.path), bytes: u.bytes, files: u.files, kind: u.kind }));

      g.entries.push({
        path: display(expand(entry.path)),
        mode: entry.mode,
        risk,
        files,
        dirs,
        bytes,
        confirmBytes: skipped ? allBytes : 0,
        pending: skipped,
        units: units.length,
        scanBytes: scan.bytes,
        scanFiles: scan.files,
        note: entry.note || '',
        samples: units.length > 1 ? samples : [],
      });
    }

    totals.reclaim += harnessReclaim;
    totals.removed += harnessRemoved;
    totals.files += harnessFiles;
    totals.dirs += harnessDirs;
    for (const g of groups) totals.bytes += g.bytes;

    items.push({
      id: h.id,
      name: h.name,
      // installed = 有东西可清；empty = 装了但没得清（含「扫到几十 MB、都还没过期」，
      // 见界面文案「暂无过期文件」）；missing = 未安装。前端排序/默认选中依赖这个语义。
      status: !installed ? 'missing' : harnessReclaim > 0 ? 'installed' : 'empty',
      probes,
      reclaim: harnessReclaim,
      confirmBytes: harnessConfirm,
      files: harnessFiles,
      dirs: harnessDirs,
      groups: groups.sort((a, b) => b.reclaim - a.reclaim),
      keep: keepList.filter((k) => k.bytes > 0 || k.why),
    });
  }

  const confirm = items.reduce((a, i) => a + (i.confirmBytes || 0), 0);
  const result = {
    ok: true,
    action: opts.action,
    dryRun: !apply,
    trigger: opts.trigger,
    keepDays,
    cutoff: new Date(cutoffMs).toISOString(),
    scannedAt: new Date().toISOString(),
    includeConfirm: opts.includeConfirm,
    // totals 只写一次（旧代码写了两次同名键，后者静默覆盖前者）。
    totals: { ...totals, confirm },
    items,
    failed: allFailed,
    logPath: null,
  };

  if (apply) {
    const stamp = fmtStamp(now);
    const id = `${stamp}-${Math.random().toString(16).slice(2, 6)}`;
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const file = path.join(LOG_DIR, `${stamp}.log`);
    const head = [
      `== DevDeck Harness Cleanup ==`,
      `id: ${id}`,
      `trigger: ${opts.trigger}`,
      `keepDays: ${keepDays}`,
      `cutoff: ${new Date(cutoffMs).toLocaleString('zh-CN')}`,
      `started: ${new Date().toLocaleString('zh-CN')}`,
      `reclaim: ${mb(totals.reclaim)} (${totals.reclaim} bytes)`,
      `removed: ${totals.files} files / ${totals.dirs} dirs`,
      `failed: ${allFailed.length}`,
      ``,
    ];
    for (const it of items) {
      if (!it.groups.length) continue;
      head.push(`-- ${it.name} (${mb(it.reclaim)}) --`);
      for (const g of it.groups) {
        for (const e of g.entries) {
          if (e.bytes <= 0) continue;
          head.push(`  ${g.kind}\t${mb(e.bytes)}\t${e.files} files\t${e.path}`);
        }
      }
    }
    if (allFailed.length) {
      head.push('', '-- 失败 --');
      for (const f of allFailed) head.push(`  ${f.path}\t${f.error}`);
    }
    fs.writeFileSync(file, head.join('\n') + '\n' + logLines.join('\n') + '\n', 'utf8');
    result.logPath = file;
    result.runId = id;
    appendIndex({
      id,
      file,
      trigger: opts.trigger,
      startedAt: now.toISOString(),
      finishedAt: new Date().toISOString(),
      keepDays,
      reclaim: totals.reclaim,
      removed: totals.files,
      failed: allFailed.length,
    });
  }

  // 记住上一次扫描：面板重新打开时先贴这份，不重新扫盘（扫一遍要 5 秒）
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOG_DIR, 'last-scan.json'), JSON.stringify(result), 'utf8');
  } catch {
    /* 存不下就算了，不影响本次结果 */
  }

  return result;
}

function mb(n) {
  return n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : (n / 1048576).toFixed(1) + ' MB';
}

function fmtStamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function fmtClock(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function appendIndex(entry) {
  const idxPath = path.join(LOG_DIR, 'index.json');
  let list = [];
  try {
    list = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    if (!Array.isArray(list)) list = [];
  } catch {
    list = [];
  }
  list.unshift(entry);
  fs.writeFileSync(idxPath, JSON.stringify(list.slice(0, 200), null, 2), 'utf8');
}

// ── 导出（给回归测试用；不拆模块，Rust 侧只复制这一个文件） ──────────────────
// 这些是纯路径/判定函数，import 本文件时不应触发任何扫描或写盘。
export { lp, normPath, expand, display, isProtectedPath, isKept, isDeletableRoot, matchTemp };

/**
 * 是否作为主模块运行。Rust 用 `node <script> --scan/--clean` 启动它，
 * 所以这里必须把那条路径识别出来，否则会静默不输出 JSON。
 * realpathSync.native 用来消掉 junction / 符号链接（Windows 的 AppData 可能被重定向），
 * 并做大小写无关比较；取不到时退回 file:// URL 比较。
 */
function isMainModule() {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    const a = fs.realpathSync.native(path.resolve(arg));
    const b = fs.realpathSync.native(fileURLToPath(import.meta.url));
    return IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    try {
      return pathToFileURL(path.resolve(arg)).href === import.meta.url;
    } catch {
      return false;
    }
  }
}

// ── 入口 ────────────────────────────────────────────────────────────────────
if (isMainModule() || process.argv.slice(2).some((a) => a === '--scan' || a === '--clean')) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.logDir) LOG_DIR = path.resolve(expand(opts.logDir));
    const result = run(opts);
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (err) {
    process.stdout.write(
      JSON.stringify({ ok: false, error: String(err && err.stack ? err.stack : err) }) + '\n',
    );
    process.exitCode = 1;
  }
}
