// 把 MCP server（TS）打成单文件 CJS，并放进 src-tauri/resources/mcp 供打包时带上。
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'mcp', 'server.cjs');
const resDir = join(root, 'src-tauri', 'resources', 'mcp');

mkdirSync(dirname(out), { recursive: true });
mkdirSync(resDir, { recursive: true });

await build({
  entryPoints: [join(root, 'src/mcp/server.ts')],
  outfile: out,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: false,
  logLevel: 'info',
});

copyFileSync(out, join(resDir, 'server.cjs'));
console.log('[build-mcp] dist/mcp/server.cjs → src-tauri/resources/mcp/server.cjs');
