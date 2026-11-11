// 把清理脚本 + 规则表放进 src-tauri/resources/harness-cleanup，供打包时带上。
// 这些文件是「可以直接改的东西」：装好的 DevDeck 里改 resources/harness-cleanup/harness-rules.json
// 就能增删要清理的目录，不用重新打包 exe。
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'scripts', 'harness-cleanup');
const dst = join(root, 'src-tauri', 'resources', 'harness-cleanup');

mkdirSync(dst, { recursive: true });

let n = 0;
for (const name of readdirSync(src)) {
  if (!/\.(mjs|json|md)$/.test(name)) continue;
  copyFileSync(join(src, name), join(dst, name));
  n++;
}
console.log(`[build-harness-cleanup] ${n} 个文件 → src-tauri/resources/harness-cleanup/`);
