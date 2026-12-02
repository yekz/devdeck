/**
 * Windows 路径层单测：直接 import cleanup.mjs 的导出函数（不 spawn、不碰磁盘）。
 *
 * 为什么改脚本：入口原来是裸 try 块，import 会立刻跑一次扫描并往 stdout 写 JSON。
 * 现加了 isMainModule() 守卫——Rust 用 `node <script> --scan/--clean` spawn 时仍照常
 * 输出 JSON，而 import 只拿到纯函数。这里同时验证这两条路径都成立。
 *
 *   node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  lp,
  normPath,
  expand,
  display,
  isProtectedPath,
  isDeletableRoot,
  matchTemp,
} from '../scripts/harness-cleanup/cleanup.mjs';

const IS_WIN = process.platform === 'win32';
const SCRIPT = path.resolve('scripts/harness-cleanup/cleanup.mjs');

// ── lp()：长路径前缀 ────────────────────────────────────────────────────────

test('lp：非 Windows 原样返回（平台分支）', () => {
  if (IS_WIN) return; // 本机是 Windows，这一条只能在 mac/Linux 上跑出真值
  assert.equal(lp('/tmp/x'), '/tmp/x');
});

test('lp：Windows 盘符路径加 \\\\?\\ 前缀，且幂等', () => {
  if (!IS_WIN) return;
  const p = 'C:\\Users\\me\\deep\\dir';
  assert.equal(lp(p), '\\\\?\\' + p);
  assert.equal(lp(lp(p)), '\\\\?\\' + p, '已带前缀再调一次不该叠两层');
});

test('lp：UNC 路径转成 \\\\?\\UNC\\ 而不是非法前缀', () => {
  if (!IS_WIN) return;
  assert.equal(lp('\\\\server\\share\\dir'), '\\\\?\\UNC\\server\\share\\dir');
  assert.equal(
    lp('\\\\?\\UNC\\server\\share\\dir'),
    '\\\\?\\UNC\\server\\share\\dir',
    '已带 UNC 长前缀应原样返回（幂等）',
  );
  // 回归：修复前会把 UNC 拼成 \\?\\\server\share 这种非法前缀
  assert.ok(!lp('\\\\server\\share').startsWith('\\\\?\\\\\\'), '不该出现 \\\\?\\\\\\ 三段前缀');
});

// ── normPath()：统一分隔符 / 去长前缀 / Windows 不分大小写 ─────────────────

test('normPath：去掉末尾分隔符、折叠重复分隔符、剥离长路径前缀', () => {
  const drive = IS_WIN ? 'c:/a/b' : 'C:/a/b'; // Windows 不分大小写会转小写
  assert.equal(normPath('C:\\a\\\\b\\'), drive);
  assert.equal(normPath('\\\\?\\C:\\a\\b'), drive);
  assert.equal(normPath('/a//b///'), '/a/b');
});

test('normPath：Windows 不分大小写', () => {
  if (!IS_WIN) return;
  assert.equal(normPath('C:\\Users\\ME'), normPath('c:\\users\\me'));
});

// ── expand() / display()：令牌与缩写往返 ────────────────────────────────────

test('expand：{home} / ~ / %APPDATA% 风格都能展开成绝对路径', () => {
  assert.ok(path.isAbsolute(expand('{home}')));
  assert.ok(path.isAbsolute(expand('~/logs')));
  assert.ok(path.isAbsolute(expand('%APPDATA%/Foo')));
  // 临时目录各系统叫法不同（Windows ...\Temp / Linux /tmp / macOS /var/folders），
  // 只校验它是绝对路径且真实存在，不假设名字里带 "temp"（否则 Linux CI 上 /tmp 会挂）。
  const temp = expand('{temp}');
  assert.ok(path.isAbsolute(temp), `{temp} 应展开成绝对路径，实际=${temp}`);
  assert.ok(fs.existsSync(temp), `{temp} 应指向存在的临时目录，实际=${temp}`);
});

test('display：把 HOME 缩写回平台习惯写法', () => {
  const home = process.env.USERPROFILE || process.env.HOME;
  const short = display(path.join(home, 'logs', 'x.log'));
  assert.ok(!short.includes(home), '显示路径不该带完整家目录');
});

// ── isProtectedPath()：既有安全边界没被改坏 ────────────────────────────────

test('isProtectedPath：状态库后缀 / 受保护文件名 / 受保护目录名', () => {
  assert.equal(isProtectedPath('/x/main.sqlite'), true);
  assert.equal(isProtectedPath('/x/state.vscdb'), true);
  assert.equal(isProtectedPath('/x/Preferences'), true);
  assert.equal(isProtectedPath('/x/Local Storage/leveldb/000003.log'), true);
  assert.equal(isProtectedPath('/x/ordinary.log'), false);
});

test('isDeletableRoot：盘根 / 家目录 / AppData 一律拒', () => {
  assert.equal(isDeletableRoot('C:\\'), false);
  assert.equal(isDeletableRoot(process.env.USERPROFILE || process.env.HOME), false);
  assert.equal(isDeletableRoot('/a'), false, '深度 <3 的路径拒绝');
});

// ── matchTemp()：{GUID} 与通配 ─────────────────────────────────────────────

test('matchTemp：{GUID} 命中、大小写无关、通配符命中', () => {
  assert.equal(matchTemp('{2F1A4B3C-1111-2222-3333-444455556666}', ['{GUID}']), true);
  assert.equal(matchTemp('not-a-guid', ['{GUID}']), false);
  assert.equal(matchTemp('pytest-of-admin0', ['pytest-of-*']), true);
  assert.equal(matchTemp('keep-me', ['pytest-of-*']), false);
});

// ── 入口守卫：import 不输出 / Rust 式 spawn 仍输出 JSON ────────────────────

test('import 本模块不会触发扫描或往 stdout 写 JSON', () => {
  // 这个测试文件本身就 import 了模块；若守卫失效，node --test 会在加载阶段
  // 混入一行 JSON 并让下游解析错乱。这里再显式起一个子进程确认：只 import、不传参。
  const out = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `import ${JSON.stringify(pathToFileURL(SCRIPT).href)}; console.log('IMPORTED')`],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(out, 'IMPORTED', 'import 时不应有额外 stdout（尤其不该有 JSON 扫描结果）');
});

test('Rust 式调用 `node <script> --scan` 仍输出一行 JSON', () => {
  const out = execFileSync(
    process.execPath,
    [SCRIPT, '--scan', '--keep-days', '3', '--log-dir', path.join(process.env.TEMP || '/tmp', 'dd-path-test')],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  ).trim();
  const line = out.slice(out.lastIndexOf('\n') + 1);
  const r = JSON.parse(line);
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.items));
  assert.equal(typeof r.totals.reclaim, 'number');
});
