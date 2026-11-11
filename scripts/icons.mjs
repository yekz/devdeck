/** 生成托盘图标与安装图标：不引第三方图形库，直接写 PNG / ICO。 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'dist', 'assets');
const BUILD = path.join(ROOT, 'build');
const TAURI_ICONS = path.join(ROOT, 'src-tauri', 'icons');

const RED = [196, 33, 26];
const RED_ALERT = [232, 64, 47];
const WHITE = [255, 255, 255];

/** 32×32 网格上的色块（x0,y0,x1,y1 左闭右开）。 */
const GRID = 32;

function shapeFor(variant) {
  const marks = [
    [8, 9, 24, 12],
    [8, 15, 24, 18],
    [8, 21, 24, 24],
  ];
  const alert = [
    [14, 8, 18, 19],
    [14, 22, 18, 25],
  ];
  return { plate: variant === 'alert' ? RED_ALERT : RED, marks: variant === 'alert' ? alert : marks };
}

function pixelAt(x, y, variant) {
  const { plate, marks } = shapeFor(variant);
  // 圆角：切掉四个角的 3×3
  const inPlate = x >= 2 && x < 30 && y >= 2 && y < 30;
  const cornerCut =
    (x < 5 && y < 5) || (x >= 27 && y < 5) || (x < 5 && y >= 27) || (x >= 27 && y >= 27);
  if (!inPlate || (cornerCut && (x < 4 || x >= 28) && (y < 4 || y >= 28))) return [0, 0, 0, 0];
  for (const [x0, y0, x1, y1] of marks) {
    if (x >= x0 && x < x1 && y >= y0 && y < y1) return [...WHITE, 255];
  }
  return [...plate, 255];
}

function renderRgba(size, variant) {
  const buffer = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      // 超采样 3×3 做边缘抗锯齿
      const acc = [0, 0, 0, 0];
      for (let sy = 0; sy < 3; sy += 1) {
        for (let sx = 0; sx < 3; sx += 1) {
          const gx = Math.floor(((px + (sx + 0.5) / 3) / size) * GRID);
          const gy = Math.floor(((py + (sy + 0.5) / 3) / size) * GRID);
          const [r, g, b, a] = pixelAt(gx, gy, variant);
          acc[0] += r * a;
          acc[1] += g * a;
          acc[2] += b * a;
          acc[3] += a;
        }
      }
      const alpha = Math.round(acc[3] / 9);
      const idx = (py * size + px) * 4;
      if (alpha === 0) {
        buffer[idx] = 0;
        buffer[idx + 1] = 0;
        buffer[idx + 2] = 0;
        buffer[idx + 3] = 0;
      } else {
        buffer[idx] = Math.round(acc[0] / acc[3]);
        buffer[idx + 1] = Math.round(acc[1] / acc[3]);
        buffer[idx + 2] = Math.round(acc[2] / acc[3]);
        buffer[idx + 3] = alpha;
      }
    }
  }
  return buffer;
}

/** macOS 菜单栏模板图：只用 alpha 定义形状，颜色由系统按明暗渲染。
 *  托盘图标在 macOS 上会被缩到 18pt 高，所以给 64px 让 Retina 也够清楚。 */
function templatePixelAt(x, y, alert) {
  const inOuter = x >= 2 && x < 30 && y >= 2 && y < 30;
  if (!inOuter) return false;
  // 圆角：切掉四角最外面的 2×2
  const nearCorner = (x < 5 || x >= 27) && (y < 5 || y >= 27);
  if (nearCorner && (x < 4 || x >= 28) && (y < 4 || y >= 28)) return false;
  // 2px 边框
  if (x < 4 || x >= 28 || y < 4 || y >= 28) return true;
  const marks = alert
    ? [
        [14, 8, 18, 18],
        [14, 22, 18, 25],
      ]
    : [
        [9, 9, 23, 12],
        [9, 15, 23, 18],
        [9, 21, 23, 24],
      ];
  return marks.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
}

function renderTemplateRgba(size, alert) {
  const buffer = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let hits = 0;
      for (let sy = 0; sy < 3; sy += 1) {
        for (let sx = 0; sx < 3; sx += 1) {
          const gx = Math.floor(((px + (sx + 0.5) / 3) / size) * GRID);
          const gy = Math.floor(((py + (sy + 0.5) / 3) / size) * GRID);
          if (templatePixelAt(gx, gy, alert)) hits += 1;
        }
      }
      const idx = (py * size + px) * 4;
      const alpha = Math.round((hits / 9) * 255);
      buffer[idx] = 0;
      buffer[idx + 1] = 0;
      buffer[idx + 2] = 0;
      buffer[idx + 3] = alpha;
    }
  }
  return buffer;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(size, variant, template = false) {
  const rgba = template ? renderTemplateRgba(size, variant === 'alert') : renderRgba(size, variant);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** ICO 里直接放 PNG（Vista 之后都支持）。 */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  const blobs = [];
  entries.forEach((entry, index) => {
    const base = index * 16;
    dir[base] = entry.size >= 256 ? 0 : entry.size;
    dir[base + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(entry.blob.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += entry.blob.length;
    blobs.push(entry.blob);
  });
  return Buffer.concat([header, dir, ...blobs]);
}

/** ICNS：macOS 应用图标。现代 macOS 接受 PNG 负载，一个块一个尺寸。 */
function encodeIcns() {
  const types = [
    [16, 'icp4'],
    [32, 'icp5'],
    [64, 'icp6'],
    [128, 'ic07'],
    [256, 'ic08'],
    [512, 'ic09'],
    [1024, 'ic10'],
  ];
  const blocks = types.map(([size, type]) => {
    const png = encodePng(size, 'normal');
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, 'ascii');
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const body = Buffer.concat(blocks);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 4, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

export function buildIcons() {
  fs.mkdirSync(ASSETS, { recursive: true });
  fs.mkdirSync(BUILD, { recursive: true });
  fs.mkdirSync(TAURI_ICONS, { recursive: true });

  const normal = encodePng(32, 'normal');
  const alert = encodePng(32, 'alert');
  fs.writeFileSync(path.join(ASSETS, 'tray.png'), normal);
  fs.writeFileSync(path.join(ASSETS, 'tray-alert.png'), alert);
  fs.writeFileSync(path.join(BUILD, 'tray.png'), normal);

  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const ico = encodeIco(sizes.map((size) => ({ size, blob: encodePng(size, 'normal') })));
  fs.writeFileSync(path.join(BUILD, 'icon.ico'), ico);
  fs.writeFileSync(path.join(BUILD, 'icon.png'), encodePng(256, 'normal'));

  // Tauri 打包直接读 src-tauri/icons，这里一并写好，避免两套图标各自漂移。
  fs.writeFileSync(path.join(TAURI_ICONS, 'icon.ico'), ico);
  fs.writeFileSync(path.join(TAURI_ICONS, 'icon.png'), encodePng(256, 'normal'));
  fs.writeFileSync(path.join(TAURI_ICONS, '32x32.png'), encodePng(32, 'normal'));
  fs.writeFileSync(path.join(TAURI_ICONS, '128x128.png'), encodePng(128, 'normal'));
  fs.writeFileSync(path.join(TAURI_ICONS, 'tray.png'), normal);
  fs.writeFileSync(path.join(TAURI_ICONS, 'tray-alert.png'), alert);
  fs.writeFileSync(path.join(TAURI_ICONS, 'tray-template.png'), encodePng(64, 'normal', true));
  fs.writeFileSync(path.join(TAURI_ICONS, 'tray-alert-template.png'), encodePng(64, 'alert', true));
  fs.writeFileSync(path.join(TAURI_ICONS, 'icon.icns'), encodeIcns());

  return { assets: ASSETS, build: BUILD, tauri: TAURI_ICONS };
}

if (process.argv[1] && process.argv[1].endsWith('icons.mjs')) {
  const out = buildIcons();
  console.log(`icons → ${out.assets} · ${out.build}`);
}
