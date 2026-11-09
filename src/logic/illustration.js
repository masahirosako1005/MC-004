'use strict';
// デモ用のイラスト風の写真（PNG）を作る。外部の画像は使わず、Node.js 標準の zlib だけで生成する。
const zlib = require('zlib');

const THEMES = {
  night: { top: [24, 34, 74], bottom: [217, 130, 43], dots: [255, 236, 170], ground: [40, 30, 50] },
  autumn: { top: [250, 214, 150], bottom: [196, 72, 60], dots: [255, 170, 70], ground: [120, 60, 40] },
  sea: { top: [170, 215, 240], bottom: [40, 110, 170], dots: [255, 255, 255], ground: [235, 225, 190] },
  spring: { top: [253, 226, 234], bottom: [255, 244, 224], dots: [244, 150, 180], ground: [150, 200, 130] },
  snow: { top: [200, 220, 245], bottom: [245, 248, 255], dots: [255, 255, 255], ground: [225, 232, 245] },
  flower: { top: [200, 230, 250], bottom: [120, 170, 230], dots: [90, 130, 220], ground: [110, 170, 90] },
  harbor: { top: [255, 214, 196], bottom: [96, 128, 196], dots: [255, 240, 200], ground: [70, 80, 110] },
  hill: { top: [214, 236, 255], bottom: [250, 236, 180], dots: [255, 255, 255], ground: [120, 176, 96] },
  lake: { top: [190, 232, 236], bottom: [60, 150, 170], dots: [230, 255, 255], ground: [60, 110, 90] },
  dusk: { top: [70, 90, 160], bottom: [250, 170, 120], dots: [255, 250, 230], ground: [50, 60, 90] },
  sky: { top: [86, 160, 230], bottom: [206, 234, 252], dots: [255, 255, 255], ground: [92, 150, 110] },
};

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** 固定の乱数 */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * グラデーションの空・丸い光（ぼかし）・なだらかな丘のイラスト
 * @returns PNG の Buffer
 */
function makeIllustration(theme, seed = 1, w = 640, h = 400) {
  const t = THEMES[theme] || THEMES.sea;
  const r = rng(seed);
  const circles = Array.from({ length: 34 }, () => ({ x: r() * w, y: r() * h * 0.75, rad: 6 + r() * 26, a: 0.25 + r() * 0.5 }));
  const hill = Array.from({ length: 3 }, () => ({ amp: 10 + r() * 25, freq: 0.004 + r() * 0.01, ph: r() * 6 }));
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let p = 0;
  for (let y = 0; y < h; y++) {
    raw[p++] = 0; // フィルタなし
    const k = y / (h - 1);
    for (let x = 0; x < w; x++) {
      let R = t.top[0] + (t.bottom[0] - t.top[0]) * k;
      let G = t.top[1] + (t.bottom[1] - t.top[1]) * k;
      let B = t.top[2] + (t.bottom[2] - t.top[2]) * k;
      for (const c of circles) {
        const d = Math.hypot(x - c.x, y - c.y);
        if (d < c.rad) {
          const s = c.a * (1 - d / c.rad) ** 0.6;
          R += (t.dots[0] - R) * s; G += (t.dots[1] - G) * s; B += (t.dots[2] - B) * s;
        }
      }
      const groundY = h * 0.8 + hill.reduce((acc, hh) => acc + hh.amp * Math.sin(x * hh.freq + hh.ph), 0) / 2;
      if (y > groundY) {
        const s = Math.min(1, (y - groundY) / 6);
        R += (t.ground[0] - R) * s; G += (t.ground[1] - G) * s; B += (t.ground[2] - B) * s;
      }
      raw[p++] = Math.max(0, Math.min(255, R | 0));
      raw[p++] = Math.max(0, Math.min(255, G | 0));
      raw[p++] = Math.max(0, Math.min(255, B | 0));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { makeIllustration, THEMES };
