/** 生产构建：main / preload / mcp 用 esbuild 打包，renderer 用 vite。 */
import { build as esbuild } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIcons } from './icons.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const nodeCommon = {
  bundle: true,
  sourcemap: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"production"' },
};

export async function buildNodeCode() {
  await Promise.all([
    esbuild({
      ...nodeCommon,
      entryPoints: [path.join(ROOT, 'src/main/index.ts')],
      outfile: path.join(ROOT, 'dist/main/index.cjs'),
    }),
    esbuild({
      ...nodeCommon,
      entryPoints: [path.join(ROOT, 'src/preload/index.ts')],
      outfile: path.join(ROOT, 'dist/preload.cjs'),
    }),
    esbuild({
      ...nodeCommon,
      entryPoints: [path.join(ROOT, 'src/mcp/server.ts')],
      outfile: path.join(ROOT, 'dist/mcp/server.cjs'),
      // 源文件自带 shebang，esbuild banner 会重复注入导致语法错误，这里不加。
    }),
  ]);
}

export async function buildRenderer() {
  const { build: viteBuild } = await import('vite');
  await viteBuild({ configFile: path.join(ROOT, 'vite.config.ts'), mode: 'production' });
}

export async function buildAll() {
  buildIcons();
  await buildNodeCode();
  await buildRenderer();
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('scripts/build.mjs')) {
  const started = Date.now();
  await buildAll();
  console.log(`build done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}
