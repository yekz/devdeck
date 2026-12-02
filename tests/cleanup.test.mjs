/**
 * Harness Cleanup 回归测试（node --test，零依赖）。
 *
 * 清理脚本是仓库里唯一真正删文件的代码，但此前没有任何自动化覆盖：
 * 「entries 模式整目录删除会带走子目录里的 .sqlite 状态库」这个数据丢失级缺陷
 * 就是靠手工造 fixture 才发现的。这里把那批 fixture 固化成可重复运行的断言。
 *
 * 做法：把 cleanup.mjs 复制到一个临时工作目录，旁边放一份自定义 harness-rules.json
 * （脚本按自身所在目录读规则），在 %TEMP% 下造目录树，然后真跑 --clean / --scan，
 * 断言「该删的删了、该留的留了」。全程不碰用户真实数据。
 *
 *   node --test tests/cleanup.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const SCRIPT = path.resolve('scripts/harness-cleanup/cleanup.mjs');
const OLD = new Date(Date.now() - 10 * 86400000); // 10 天前，远超 keepDays=3

/** 造一个临时工作区：cleanup.mjs + 自定义规则 + 独立日志目录。 */
/**
 * 临时根统一挂在 <tmp>/dd-cleanup-tests/ 下面再 mkdtemp。
 * 原因：isDeletableRoot 要求路径深度 >= 3 才允许删除（防止误删根目录）。
 * Linux 的 os.tmpdir() 就是 /tmp，直接 mkdtemp 出来的 /tmp/xxx 只有 2 段，
 * 会被判定为「不可删根」，让本该删掉的 fixture 全被跳过、断言失败。
 * 加一层固定父目录后，任何平台都能稳定得到 >= 3 的深度。
 */
function deepTmpDir(prefix) {
  const base = path.join(os.tmpdir(), 'dd-cleanup-tests');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

function makeRun(t, harnesses) {
  const work = deepTmpDir('dd-cleanup-run-');
  t.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }));
  fs.copyFileSync(SCRIPT, path.join(work, 'cleanup.mjs'));
  fs.writeFileSync(
    path.join(work, 'harness-rules.json'),
    JSON.stringify({
      version: 2,
      platforms: ['win', 'mac', 'linux'],
      comment: 'test fixture',
      defaults: { keepDays: 3, autoEnabled: true, autoTime: '03:00' },
      cacheDirNames: ['Cache'],
      tempPatterns: ['{GUID}'],
      harnesses,
    }),
    'utf8',
  );
  return work;
}

/** 造 fixture 根与文件；old=false 表示「新文件，不该被动」。 */
function makeTree(t, spec) {
  const root = deepTmpDir('dd-cleanup-fx-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  for (const [rel, opts] of Object.entries(spec)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, opts.content ?? 'x'.repeat(64));
    if (opts.old !== false) fs.utimesSync(full, OLD, OLD);
  }
  return root;
}

function harness(root, entries, keep = []) {
  return [{ id: 'fx', name: 'Fixture', probes: [root], entries, keep }];
}

/** 跑一次清理，返回解析后的 JSON。 */
function runCleanup(work, args = []) {
  const out = execFileSync(
    process.execPath,
    [path.join(work, 'cleanup.mjs'), ...args, '--log-dir', path.join(work, 'cleanup-logs')],
    { encoding: 'utf8' },
  );
  const trimmed = out.trim();
  // stdout 契约：只输出一行 JSON
  const line = trimmed.slice(trimmed.lastIndexOf('\n') + 1);
  return JSON.parse(line);
}

const exists = (p) => fs.existsSync(p);

// ── 缺陷 1：entries 整目录删除不能带走受保护文件 ────────────────────────────

test('entries 模式：子目录里的 .sqlite 状态库必须保留，同目录的过期日志照删', (t) => {
  const root = makeTree(t, {
    'logs/State/main.sqlite': { content: 'x'.repeat(4096) },
    'logs/State/trace.log': { content: 'y'.repeat(512) },
    'logs/old-app.log': { content: 'z'.repeat(1024) },
    'logs/new-app.log': { content: 'n', old: false },
  });
  const work = makeRun(t, harness(root, [{ path: path.join(root, 'logs'), mode: 'entries', kind: 'log', risk: 'safe' }]));
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(path.join(root, 'logs/State/main.sqlite')), true, '状态库被误删');
  assert.equal(exists(path.join(root, 'logs/State/trace.log')), false, '同目录的过期日志没删掉');
  assert.equal(exists(path.join(root, 'logs/old-app.log')), false, '普通过期日志没删掉');
  assert.equal(exists(path.join(root, 'logs/new-app.log')), true, '未过期的新日志被删了');
  assert.ok(r.totals.reclaim > 0, '应当释放了体积');
});

test('entries 模式：受保护的目录名（Local Storage）整棵保留，不能拆成逐文件删空', (t) => {
  const root = makeTree(t, {
    'logs/Local Storage/leveldb/000003.log': { content: 'l'.repeat(2048) },
    'logs/old-app.log': { content: 'z'.repeat(1024) },
  });
  const work = makeRun(t, harness(root, [{ path: path.join(root, 'logs'), mode: 'entries', kind: 'log', risk: 'safe' }]));
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(path.join(root, 'logs/Local Storage/leveldb/000003.log')), true, 'LevelDB 日志被删了');
  assert.equal(exists(path.join(root, 'logs/old-app.log')), false, '普通过期日志没删掉');
  assert.ok(r.totals.reclaim > 0);
});

// ── 缺陷 2：keep 必须真正参与删除判定，而不只是界面展示 ─────────────────────

test('keep 声明的普通文件（非受保护后缀）在 entries 路径下不会被删', (t) => {
  const notes = path.join('logs', 'session.jsonl');
  const root = makeTree(t, {
    [notes]: { content: 's'.repeat(512) },
    'logs/ancient.log': { content: 'a'.repeat(1024) },
  });
  const work = makeRun(
    t,
    harness(
      root,
      [{ path: path.join(root, 'logs'), mode: 'entries', kind: 'log', risk: 'safe' }],
      [{ path: path.join(root, notes), why: '会话记录，删了没法 --resume' }],
    ),
  );
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(path.join(root, notes)), true, 'keep 声明的会话记录被删了');
  assert.equal(exists(path.join(root, 'logs/ancient.log')), false, '普通过期日志没删掉');
});

test('keep 声明的目录整棵保留（files 模式下也不会被逐文件删空）', (t) => {
  const root = makeTree(t, {
    'State/main.sqlite': { content: 'm'.repeat(2048) },
    'State/session.jsonl': { content: 's'.repeat(512) },
    'logs/old-app.log': { content: 'z'.repeat(1024) },
  });
  const work = makeRun(
    t,
    harness(
      root,
      [
        { path: path.join(root, 'logs'), mode: 'entries', kind: 'log', risk: 'safe' },
        { path: path.join(root, 'State'), mode: 'files', kind: 'cache', risk: 'safe' },
      ],
      [{ path: path.join(root, 'State'), why: '状态目录，整体保留' }],
    ),
  );
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(path.join(root, 'State/main.sqlite')), true, 'keep 目录里的状态库被删了');
  assert.equal(exists(path.join(root, 'State/session.jsonl')), true, 'keep 目录里的普通文件被删了');
  assert.equal(exists(path.join(root, 'logs/old-app.log')), false, '普通过期日志没删掉');
});

// ── 不能矫枉过正：keep 子树里更深的显式 entry 是作者主动开的口子 ─────────────

test('keep 优先：cache-scan 动态发现的缓存目录若落在 keep 子树里也整棵保留', (t) => {
  // 设计取舍：keep 是硬性安全边界，例外必须由 rules 显式声明，不能由脚本推断。
  // doubao 把整个 Default 写进 keep（why：LevelDB 状态），而 cache-scan 会自动发现
  // Default/Cache —— 这里选择尊重 keep 意图（也尊重 sandbox_runtime「删了要重装组件」），
  // 不把动态发现当成口子。想清这类缓存，作者应像 zcode 那样收窄 keep + 显式写一条 entry。
  const root = makeTree(t, {
    'app/Default/Cache/old.bin': { content: 'c'.repeat(1024) },
    'app/Default/session.jsonl': { content: 's'.repeat(512) },
  });
  const work = makeRun(
    t,
    harness(
      root,
      [{ path: path.join(root, 'app'), mode: 'cache-scan', kind: 'cache', risk: 'safe', depth: 2 }],
      [{ path: path.join(root, 'app/Default'), why: 'LevelDB 状态，整体保留' }],
    ),
  );
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(path.join(root, 'app/Default/Cache/old.bin')), true, 'keep 子树里的缓存不该被动态发现绕开');
  assert.equal(exists(path.join(root, 'app/Default/session.jsonl')), true);
  assert.equal(r.totals.reclaim, 0, '受保护内容不该被算进可释放体积');
});

test('carveout：keep 目录下更深的显式 entry 仍可清理（zcode plugins/cache 模式）', (t) => {
  const root = makeTree(t, {
    'plugins/cache/junk.log': { content: 'j'.repeat(1024) },
    'plugins/precious.jsonl': { content: 'p'.repeat(512) },
  });
  const work = makeRun(
    t,
    harness(
      root,
      [{ path: path.join(root, 'plugins/cache'), mode: 'files', kind: 'cache', risk: 'safe' }],
      [{ path: path.join(root, 'plugins'), why: '已安装插件本体，只清其中的 cache 目录' }],
    ),
  );
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(path.join(root, 'plugins/cache/junk.log')), false, '显式声明的 cache 该删却没删（keep 误伤）');
  assert.equal(exists(path.join(root, 'plugins/precious.jsonl')), true, 'keep 目录里未声明的文件被误删');
  assert.ok(r.totals.reclaim > 0);
});

// ── 回归：files 模式本来就是对的，别改坏 ────────────────────────────────────

test('files 模式：逐文件过滤，状态库保留、过期日志删除', (t) => {
  const root = makeTree(t, {
    'logs/State/main.sqlite': { content: 'm'.repeat(4096) },
    'logs/old-app.log': { content: 'z'.repeat(1024) },
    'logs/new-app.log': { content: 'n', old: false },
  });
  const work = makeRun(t, harness(root, [{ path: path.join(root, 'logs'), mode: 'files', kind: 'log', risk: 'safe' }]));
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(path.join(root, 'logs/State/main.sqlite')), true);
  assert.equal(exists(path.join(root, 'logs/old-app.log')), false);
  assert.equal(exists(path.join(root, 'logs/new-app.log')), true);
});

// ── 统计一致性 ──────────────────────────────────────────────────────────────

test('totals.removed 真的累加，且 result 只有一个 totals', (t) => {
  const root = makeTree(t, {
    'logs/a.log': { content: 'a'.repeat(1024) },
    'logs/b.log': { content: 'b'.repeat(1024) },
  });
  const work = makeRun(t, harness(root, [{ path: path.join(root, 'logs'), mode: 'entries', kind: 'log', risk: 'safe' }]));

  const cleaned = runCleanup(work, ['--clean', '--keep-days', '3']);
  assert.equal(cleaned.ok, true);
  assert.equal(cleaned.totals.removed, 2, 'removed 应该等于实际删除的单元数');
  assert.ok(cleaned.totals.reclaim >= 2048, 'reclaim 应该等于被删字节数');
  assert.equal(typeof cleaned.totals.confirm, 'number', '确认项体积字段应保留');
});

test('status：装了、扫到数据但都未过期 → empty（界面文案已改成「暂无过期文件」）', (t) => {
  // 全部文件都是「新」的，没有任何可清理项，但目录里确实有体积。
  // 保持 empty 语义：前端排序 / 默认选中依赖「installed = 有东西可清」。
  const root = makeTree(t, {
    'logs/fresh.log': { content: 'f'.repeat(4096), old: false },
  });
  const work = makeRun(t, harness(root, [{ path: path.join(root, 'logs'), mode: 'entries', kind: 'log', risk: 'safe' }]));
  const r = runCleanup(work, ['--scan', '--keep-days', '3']);

  const item = r.items.find((i) => i.id === 'fx');
  assert.equal(item.status, 'empty');
  assert.equal(item.reclaim, 0, '没有过期项，reclaim 应为 0');
  // 界面要能区分「确实空」和「有数据但没过期」：groups 里有 scanBytes
  const g = item.groups.find((x) => x.kind === 'log');
  assert.ok(g && g.bytes > 0, '应保留扫到的体积，供界面显示「暂无过期文件」而非「空」');
});

test('status：确实没装（probes 全不存在）才是 missing', (t) => {
  const work = makeRun(t, harness(path.join(os.tmpdir(), 'dd-cleanup-does-not-exist-xyz'), [
    { path: path.join(os.tmpdir(), 'dd-cleanup-does-not-exist-xyz', 'logs'), mode: 'entries', kind: 'log', risk: 'safe' },
  ]));
  const r = runCleanup(work, ['--scan', '--keep-days', '3']);
  const item = r.items.find((i) => i.id === 'fx');
  assert.equal(item.status, 'missing');
});

// ── 平台回归：长路径 / 只读文件（此前手工验证过，固化下来） ─────────────────

test('entries 模式：超长路径与只读文件都能删掉', (t) => {
  const root = makeTree(t, { 'logs/keep.log': { content: 'k', old: false } });
  // 造 >260 字符的深层目录 + 只读文件
  let deep = root;
  for (let i = 0; i < 20; i++) deep = path.join(deep, 'segment-number-' + i);
  fs.mkdirSync(deep, { recursive: true });
  const longFile = path.join(deep, 'deep.log');
  fs.writeFileSync(longFile, 'd'.repeat(128));
  fs.utimesSync(longFile, OLD, OLD);
  const ro = path.join(root, 'readonly.log');
  fs.writeFileSync(ro, 'r'.repeat(128));
  fs.utimesSync(ro, OLD, OLD);
  fs.chmodSync(ro, 0o444);

  const work = makeRun(t, harness(root, [{ path: root, mode: 'entries', kind: 'log', risk: 'safe' }]));
  const r = runCleanup(work, ['--clean', '--keep-days', '3']);

  assert.equal(r.ok, true);
  assert.equal(exists(longFile), false, '长路径文件没删掉');
  assert.equal(exists(ro), false, '只读文件没删掉');
  assert.equal(exists(path.join(root, 'logs/keep.log')), true, '未过期文件被删了');
});
