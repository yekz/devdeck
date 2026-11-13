/**
 * 全量测试入口：先跑清理脚本的 JS 回归用例，再跑 Rust 单元测试。
 *
 * 两个环境事实决定了这一层不能直接 `node --test "tests/*.test.mjs" && cargo test`：
 * 1) `node --test` 的 glob 参数是 Node 22+ 才有的；README 承诺 Node 20+，所以这里
 *    自己 readdir 枚举 *.test.mjs，把显式路径传进去，各版本行为一致。
 * 2) 这台开发机把 Rust 装在 %USERPROFILE%\.cargo\bin 但没加进 PATH，README 里规定
 *    用 scripts\cargo-check.bat（内部先 vcvars64 再调 cargo.exe）；cargo 本就在 PATH
 *    的机器（含 mac/Linux）则直接用裸 cargo。
 *
 * --cleanup-only：只跑 JS 用例（package.json 的 test:cleanup 用）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.error) {
    console.error(`[test] 无法启动 ${cmd}: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// 1) 清理模块回归测试
const testDir = 'tests';
const files = fs
  .readdirSync(testDir)
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()
  .map((f) => path.join(testDir, f));
if (!files.length) {
  console.error(`[test] ${testDir}/ 下没有 *.test.mjs`);
  process.exit(1);
}
run(process.execPath, ['--test', ...files]);

if (process.argv.includes('--cleanup-only')) process.exit(0);

// 2) Rust 测试。Windows 且 PATH 里没有 cargo → 走项目自带的 cargo-check.bat。
const pathHasCargo = (process.env.PATH || '')
  .split(path.delimiter)
  .some((dir) => dir && (fs.existsSync(path.join(dir, 'cargo.exe')) || fs.existsSync(path.join(dir, 'cargo'))));
const bat = 'scripts/cargo-check.bat';
const useBat = process.platform === 'win32' && !pathHasCargo && fs.existsSync(bat);

if (useBat) {
  console.log('[test] cargo 不在 PATH，改用 scripts/cargo-check.bat');
  run('cmd', ['/c', bat.replace(/\//g, '\\'), 'test']);
} else {
  run('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml']);
}
