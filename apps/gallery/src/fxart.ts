// 特效陈列页用的程序化贴图：一张 1024² 两层的单通道图（亮度 = 浓度），全部代码画，不用文件。游戏有自己的素材，这里只为了让引擎能自己出图。
//   smoke   4 × 4 帧，一团烟从紧到散      fire   4 × 4 帧，往上窜的火舌
//   blood0–2 飞溅的血（浓淡 = 厚薄）      scorch 焦痕   crack 放射裂纹   frost 霜花   pool 一摊（中间厚边上薄，洇开用）
//   band    横向拉长的条纹（左右能接上，特效网格的流动纹）   soft 软圆点
import type { FxTextureSet } from '@dream/engine';

const S = 1024;

const hash = (x: number, y: number, s: number): number => {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 974711);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** 值噪声；period > 0 时按这个周期接上 */
export function noise(x: number, y: number, seed: number, period = 0): number {
  const i = Math.floor(x), j = Math.floor(y);
  const f = x - i, g = y - j;
  const u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
  const w = (a: number): number => (period > 0 ? ((a % period) + period) % period : a);
  const a = hash(w(i), w(j), seed), b = hash(w(i + 1), w(j), seed), c = hash(w(i), w(j + 1), seed), d = hash(w(i + 1), w(j + 1), seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x: number, y: number, seed: number, octaves = 4, period = 0): number {
  let s = 0, a = 0.5, k = 1, n = 0;
  for (let i = 0; i < octaves; i++) {
    s += a * noise(x * k, y * k, seed + i * 17, period * k);
    n += a;
    a *= 0.5;
    k *= 2;
  }
  return s / n;
}
const clamp = (v: number): number => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function paint(px: Uint8Array, x0: number, y0: number, w: number, h: number, f: (u: number, v: number) => number): void {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[(y0 + y) * S + x0 + x] = Math.round(clamp(f((x + 0.5) / w, (y + 0.5) / h)) * 255);
}

export function labTextures(): FxTextureSet {
  const A = new Uint8Array(S * S);
  const B = new Uint8Array(S * S);
  // 烟、火：512² 分 4 × 4 帧，一帧 128²
  for (let f = 0; f < 16; f++) {
    const t = f / 15;
    const fx = (f % 4) * 128, fy = Math.floor(f / 4) * 128;
    paint(A, fx, fy, 128, 128, (u, v) => {
      const x = u * 2 - 1, y = v * 2 - 1;
      const r = Math.hypot(x, y);
      const wx = fbm(x * 1.6 + 5, y * 1.6 + t * 1.3, 11) - 0.5, wy = fbm(x * 1.6 + 9, y * 1.6 - t * 1.1, 23) - 0.5;
      const n = fbm(x * 2.4 + wx * 2.2 + 3, y * 2.4 + wy * 2.2 + t, 31, 5);
      const body = 1 - smooth(0.3, 0.97, r + (n - 0.5) * (0.75 + t * 0.5));
      return body * (0.35 + 0.85 * smooth(0.25, 0.75, n)) * (1 - smooth(0.88, 1, r));
    });
    paint(A, 512 + fx, fy, 128, 128, (u, v) => {
      const x = u * 2 - 1, y = 1 - v; // y 0 底 → 1 顶
      const n = fbm(x * 2.2 + 3, y * 2.0 - t * 5, 41, 4);
      const n2 = fbm(x * 5 + 8, y * 3.5 - t * 9, 47, 3);
      const sway = (n - 0.5) * 0.9 * y;
      const wide = 0.52 * Math.pow(1 - y, 0.55) * (0.55 + 0.6 * smooth(0, 0.18, y));
      const d = Math.abs(x + sway) / Math.max(wide, 0.02);
      return (1 - smooth(0.25, 1, d + (n2 - 0.5) * 0.9 * (0.3 + y))) * smooth(0, 0.08, y) * (1 - smooth(0.82, 0.98, y));
    });
  }
  // 三种飞溅：中间一滩、四周甩出去的滴和拖尾
  for (let k = 0; k < 3; k++) {
    const drops: [number, number, number, number, number][] = [];
    const n = 26 + k * 10;
    for (let i = 0; i < n; i++) {
      const a = hash(i, k, 1) * Math.PI * 2 + (k === 1 ? 0 : 0);
      const ang = k === 1 ? (hash(i, k, 1) - 0.5) * 1.5 : a;
      const d = 0.18 + 0.68 * Math.pow(hash(i, k, 2), 0.8);
      const size = (0.012 + 0.06 * Math.pow(hash(i, k, 3), 3)) * (1.25 - d);
      drops.push([Math.cos(ang) * d, Math.sin(ang) * d, size, ang, 1 + 3 * hash(i, k, 4)]);
    }
    paint(A, k * 256, 512, 256, 256, (u, v) => {
      let x = u * 2 - 1, y = v * 2 - 1;
      if (k === 1) x += 0.45;
      const r = Math.hypot(x, y);
      const ang = Math.atan2(y, x);
      const n1 = fbm(Math.cos(ang) * 2.2 + 7, Math.sin(ang) * 2.2 + k * 5, 71 + k, 4);
      let m = 1 - smooth(0.0, 0.16, r - (0.1 + 0.24 * n1 * (k === 2 ? 1.5 : 1)));
      for (const [dx, dy, s, a, stretch] of drops) {
        const px = x - dx, py = y - dy;
        const along = (px * Math.cos(a) + py * Math.sin(a)) / stretch, across = -px * Math.sin(a) + py * Math.cos(a);
        m = Math.max(m, 1 - smooth(s * 0.35, s * 1.25, Math.hypot(along, across)));
      }
      const edge = Math.max(Math.abs(u * 2 - 1), Math.abs(y));
      return m * (0.72 + 0.28 * fbm(x * 9, y * 9, 91, 3)) * (1 - smooth(0.93, 1, edge));
    });
  }
  paint(A, 768, 512, 256, 256, (u, v) => {
    const x = u * 2 - 1, y = v * 2 - 1;
    const r = Math.hypot(x, y);
    const n = fbm(x * 2.5 + 3, y * 2.5, 101, 5);
    return (1 - smooth(0.2, 0.95, r + (n - 0.5) * 0.55)) * (0.5 + 0.5 * fbm(x * 8, y * 8, 103, 3)) * (1 - smooth(0.9, 1, r));
  });
  // 裂纹：几条主缝，弯弯曲曲往外走、分叉、越来越细
  {
    const segs: [number, number, number, number, number, number][] = [];
    let id = 0;
    const grow = (x: number, y: number, a: number, w: number, left: number): void => {
      while (left > 0 && w > 0.0025) {
        const l = 0.05 + 0.05 * hash(id, 1, 7);
        const na = a + (hash(id, 2, 7) - 0.5) * 1.0;
        const nx = x + Math.cos(na) * l, ny = y + Math.sin(na) * l;
        segs.push([x, y, nx, ny, w, w * 0.86]);
        if (hash(id, 3, 7) < 0.3) grow(nx, ny, na + (hash(id, 4, 7) < 0.5 ? 1 : -1) * (0.5 + 0.5 * hash(id, 5, 7)), w * 0.6, left - l - 0.1);
        id++;
        x = nx; y = ny; w *= 0.86; left -= l;
      }
    };
    for (let i = 0; i < 9; i++) grow(0, 0, (i / 9) * Math.PI * 2 + hash(i, 9, 3) * 0.5, 0.034, 0.92);
    paint(A, 0, 768, 256, 256, (u, v) => {
      const x = u * 2 - 1, y = v * 2 - 1;
      let m = 0;
      for (const [ax, ay, bx, by, w0, w1] of segs) {
        const dx = bx - ax, dy = by - ay;
        const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy));
        const d = Math.hypot(x - ax - dx * t, y - ay - dy * t);
        const w = w0 + (w1 - w0) * t;
        m = Math.max(m, 1 - smooth(w * 0.3, w + 0.012, d));
      }
      return m * (1 - smooth(0.9, 1, Math.max(Math.abs(x), Math.abs(y))));
    });
  }
  // 霜：六角的羽枝
  paint(A, 256, 768, 256, 256, (u, v) => {
    const x = u * 2 - 1, y = v * 2 - 1;
    const r = Math.hypot(x, y);
    const n = fbm(x * 3, y * 3, 131, 4);
    const a = Math.atan2(y, x) + (n - 0.5) * 0.7;
    const k = Math.PI / 5.5;
    const da = Math.abs(((a % k) + k * 1.5) % k - k / 2);
    const spine = 1 - smooth(0.0, 0.03 + 0.03 * (1 - r), da * r);
    const barb = 1 - smooth(0.15, 0.5, Math.abs(((r * 13 - da * 16) % 1 + 1) % 1 - 0.5) * 2 - 0.05);
    const veil = fbm(x * 11, y * 11, 137, 3);
    return Math.max(spine, barb * 0.7 * (1 - smooth(0, 0.22, da * r)), veil * 0.55) * (1 - smooth(0.45, 0.98, r + (n - 0.5) * 0.6));
  });
  // 一摊：中间厚、边上薄，边界被噪声咬过
  paint(A, 512, 768, 256, 256, (u, v) => {
    const x = u * 2 - 1, y = v * 2 - 1;
    const r = Math.hypot(x, y);
    const n = fbm(x * 2 + 8, y * 2, 151, 5);
    return clamp(1.15 - (r + (n - 0.5) * 0.55) * 1.2) * (1 - smooth(0.92, 1, r));
  });
  paint(A, 768, 768, 128, 128, (u, v) => {
    const r = Math.hypot(u * 2 - 1, v * 2 - 1);
    return Math.pow(Math.max(0, 1 - r * r), 2);
  });
  // 第二层：整层一条横向拉长的流动纹，左右上下都接得上
  paint(B, 0, 0, 512, 512, (u, v) => {
    const w = fbm(u * 4, v * 4, 161, 3, 4) - 0.5;
    const a = fbm(u * 4 + 0, v * 16 + w * 3, 163, 4, 16);
    return smooth(0.3, 0.78, a);
  });
  return {
    size: S,
    layers: [A, B],
    cells: {
      smoke: { layer: 0, x: 0, y: 0, w: 512, h: 512, cols: 4, rows: 4, frames: 16 },
      fire: { layer: 0, x: 512, y: 0, w: 512, h: 512, cols: 4, rows: 4, frames: 16 },
      blood0: { layer: 0, x: 0, y: 512, w: 256, h: 256 },
      blood1: { layer: 0, x: 256, y: 512, w: 256, h: 256 },
      blood2: { layer: 0, x: 512, y: 512, w: 256, h: 256 },
      scorch: { layer: 0, x: 768, y: 512, w: 256, h: 256 },
      crack: { layer: 0, x: 0, y: 768, w: 256, h: 256 },
      frost: { layer: 0, x: 256, y: 768, w: 256, h: 256 },
      pool: { layer: 0, x: 512, y: 768, w: 256, h: 256 },
      soft: { layer: 0, x: 768, y: 768, w: 128, h: 128 },
      band: { layer: 1, x: 0, y: 0, w: 512, h: 512 },
    },
  };
}
