/** 开发模式：vite dev server（renderer HMR）+ esbuild 打包主进程 + 自动重启 electron。 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNodeCode } from './build.mjs';
import { buildIcons } from './icons.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5273;

let electron = null;
let restarting = false;
let stopping = false;

/**
 * 把 dist 复制到一个独立小目录再起 Electron。
 * 直接以仓库根目录当 app 目录时 Chromium 会在 ready 阶段 CHECK 崩溃（0x80000003），
 * 换目录就正常，所以开发态也走这个 staging 目录。
 */
function stageRuntime() {
  const stage = path.join(ROOT, '.scratch', 'dev-run');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  fs.cpSync(path.join(ROOT, 'dist'), stage, { recursive: true });
  fs.writeFileSync(
    path.join(stage, 'package.json'),
    JSON.stringify({ name: 'chonghuo-deck', productName: 'DevDeck', version: '0.1.0', main: 'main/index.cjs' }, null, 2),
  );
  return stage;
}

function startElectron(url) {
  const electronPath = process.env.ELECTRON_BIN ?? null;
  const bin = electronPath ?? path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(bin)) {
    console.error(`找不到 electron：${bin}`);
    process.exit(1);
  }
  const stage = stageRuntime();
  // harness / CI 里常带着 ELECTRON_RUN_AS_NODE=1，会让 Electron 以 node 身份跑；必须剔掉。
  const env = { ...process.env, DEVDECK_DEV_URL: url };
  delete env.ELECTRON_RUN_AS_NODE;
  electron = spawn(bin, ['.', '--dev'], {
    cwd: stage,
    stdio: 'inherit',
    env,
  });
  electron.on('exit', (code) => {
    electron = null;
    if (!restarting && !stopping) {
      console.log(`electron 退出（${code}），开发服务一并结束`);
      process.exit(code ?? 0);
    }
  });
}

async function restartElectron(url) {
  if (restarting) return;
  restarting = true;
  if (electron) {
    electron.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
  await new Promise((r) => setTimeout(r, 300));
  startElectron(url);
  restarting = false;
}

async function main() {
  buildIcons();
  await buildNodeCode();

  const { createServer } = await import('vite');
  const server = await createServer({ configFile: path.join(ROOT, 'vite.config.ts'), mode: 'development' });
  await server.listen();
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`renderer dev server → ${url}`);

  startElectron(url);

  let timer = null;
  const onChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        await buildNodeCode();
        console.log('main 已重建，重启 electron…');
        await restartElectron(url);
      } catch (err) {
        console.error('重建失败：', err.message);
      }
    }, 250);
  };
  for (const dir of ['src/main', 'src/preload', 'src/mcp', 'src/shared']) {
    try {
      fs.watch(path.join(ROOT, dir), { recursive: true }, onChange);
    } catch {
      // 某些目录不存在就算了
    }
  }

  const shutdown = async () => {
    stopping = true;
    if (electron) electron.kill();
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.resume();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
