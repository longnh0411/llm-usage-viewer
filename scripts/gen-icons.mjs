/**
 * Sinh icon PWA cho app (không cần sharp/canvas — PNG encoder thuần node):
 *   public/icons/icon-192.png / icon-512.png / icon-512-maskable.png
 *   public/icons/apple-touch-icon.png (180)
 *   app/icon.png (favicon 48 = Next auto icon route)
 *
 * Logo: nền tối, 3 cột "usage chart" (xanh/amber/xanh dương) — gợi token usage.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ------------ PNG encoder (bit depth 8, color type 6 RGBA) ------------ */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------ canvas thuần (fillRect + roundRect) ------------ */
function makeCanvas(size) {
  const buf = Buffer.alloc(size * size * 4);
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
  };
  const fillRect = (x, y, w, h, [r, g, b], a = 255) => {
    for (let yy = Math.round(y); yy < Math.min(size, y + h); yy++)
      for (let xx = Math.round(x); xx < Math.min(size, x + w); xx++) set(xx, yy, r, g, b, a);
  };
  const roundRect = (x, y, w, h, rad, color, a = 255) => {
    w = Math.round(w); h = Math.round(h); rad = Math.min(rad, w / 2, h / 2);
    fillRect(x + rad, y, w - 2 * rad, h, color, a);
    fillRect(x, y + rad, w, h - 2 * rad, color, a);
    const sq = (cx, cy, dx, dy) => {
      for (let yy = 0; yy <= rad; yy++)
        for (let xx = 0; xx <= rad; xx++) {
          if (xx * xx + yy * yy > rad * rad) continue;
          set(cx + dx * xx, cy + dy * yy, color[0], color[1], color[2], a);
        }
    };
    sq(x + rad - 1, y + rad - 1, 1, -1); sq(x + w - rad, y + rad - 1, -1, -1);
    sq(x + rad - 1, y + h - rad, 1, 1); sq(x + w - rad, y + h - rad, -1, 1);
  };
  const circle = (cx, cy, r, color, a = 255) => {
    for (let yy = -r; yy <= r; yy++)
      for (let xx = -r; xx <= r; xx++)
        if (xx * xx + yy * yy <= r * r) set(Math.round(cx + xx), Math.round(cy + yy), color[0], color[1], color[2], a);
  };
  return { buf, set, fillRect, roundRect, circle, size };
}

/* ------------ vẽ logo ------------ */
const BG = [24, 24, 27];       // zinc-900
const EMERALD = [16, 185, 129];
const AMBER = [245, 158, 11];
const SKY = [14, 165, 233];

function drawIcon(size, { maskable = false } = {}) {
  const c = makeCanvas(size);
  const u = size / 512; // unit scale từ thiết kế 512
  c.fillRect(0, 0, size, size, BG);
  // 3 cột usage — cùng baseline, cao dần kiểu biểu đồ
  const pad = maskable ? 96 * u : 96 * u;   // maskable giữ content trong 80%
  const baseline = size - pad;
  const widths = 64 * u, gap = 44 * u;
  const heights = [140 * u, 230 * u, 185 * u];
  const colors = [EMERALD, AMBER, SKY];
  const total = 3 * widths + 2 * gap;
  let x = (size - total) / 2;
  for (let i = 0; i < 3; i++) {
    const h = maskable ? heights[i] * 0.82 : heights[i];
    c.roundRect(x, baseline - h, widths, h, 14 * u, colors[i]);
    x += widths + gap;
  }
  // bóng nho nhỏ cho baseline
  c.roundRect((size - total - 40 * u) / 2, baseline + 18 * u, total + 40 * u, 6 * u, 3 * u, [63, 63, 70]);
  return encodePng(size, size, c.buf);
}

const out = (rel) => path.join(root, rel);
fs.mkdirSync(out('public/icons'), { recursive: true });
fs.writeFileSync(out('public/icons/icon-192.png'), drawIcon(192));
fs.writeFileSync(out('public/icons/icon-512.png'), drawIcon(512));
fs.writeFileSync(out('public/icons/icon-512-maskable.png'), drawIcon(512, { maskable: true }));
fs.writeFileSync(out('public/icons/apple-touch-icon.png'), drawIcon(180));
fs.writeFileSync(out('app/icon.png'), drawIcon(48));
console.log('✓ icons generated:', fs.readdirSync(out('public/icons')), '+ app/icon.png');
