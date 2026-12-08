// 贴图的块压缩（自己写的编码器，不依赖别的库）：把 RGBA8 的像素编成显卡直接认的 4×4 块格式，显存是原来的四分之一。
//   bc7      桌面（texture-compression-bc）：只用模式 6——一块一条色线，端点 RGBA 各 7 位 + 1 位共用的低位，每个像素 16 档
//   astc4x4  手机（texture-compression-astc）：一个分区、4×4 的权重网格，端点 8 位直存；不透明的 RGB 每个像素 8 档，带透明度的 RGBA 4 档
// 两种都是每块 16 字节（每像素 1 字节）。一块里的颜色落不到一条线上的地方（三种以上的颜色交界）误差会大一些，其余接近无损。
// 这里是纯计算：不碰 DOM / GPU，Node 里能测，Worker 里跑（texworker.ts）。解码器只解这里编得出来的那几种块，给测试和对照用。

export type BlockFormat = 'bc7' | 'astc4x4';

/** 每块的字节数（两种格式都是 16） */
export const BLOCK_BYTES = 16;

/** BC7 模式 6 的 16 档插值权重（÷ 64） */
const BC7_W4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
/** ASTC 的权重：3 位（8 档）和 2 位（4 档）解出来的值（÷ 64）：位复制到 6 位，大于 32 的加 1 */
const ASTC_W3 = [0, 9, 18, 27, 37, 46, 55, 64];
const ASTC_W2 = [0, 21, 43, 64];
/** ASTC 的块模式（11 位）：4×4 的权重网格、单平面；QUANT_8（每个权重 3 位）和 QUANT_4（2 位） */
const ASTC_MODE_W3 = 0x53;
const ASTC_MODE_W2 = 0x42;
/** ASTC 的端点模式：8 = LDR RGB 直存，12 = LDR RGBA 直存 */
const ASTC_CEM_RGB = 8;
const ASTC_CEM_RGBA = 12;

/** 往 buf 的第 off 字节起、第 pos 位（低位在前）写 n 位 */
function putBits(buf: Uint8Array, off: number, pos: number, n: number, value: number): void {
  for (let i = 0; i < n; i++) {
    if ((value >>> i) & 1) buf[off + ((pos + i) >> 3)]! |= 1 << ((pos + i) & 7);
  }
}
function getBits(buf: Uint8Array, off: number, pos: number, n: number): number {
  let v = 0;
  for (let i = 0; i < n; i++) v |= ((buf[off + ((pos + i) >> 3)]! >> ((pos + i) & 7)) & 1) << i;
  return v >>> 0;
}

// ---- 一块的拟合：主轴 → 两个端点 → 量化 → 逐像素选档 → 最小二乘修端点，几轮里留误差最小的 ----

/** 拟合用的草稿（每个编码器一份，块与块之间重用，不分配） */
interface Fit {
  /** 这一块 16 个像素（RGBA，0–255） */
  px: Float64Array;
  /** 量化后的两个端点（RGBA 各 8 位）和每个像素的档 */
  q0: Uint8Array;
  q1: Uint8Array;
  idx: Uint8Array;
  // 草稿
  e0: Float64Array;
  e1: Float64Array;
  t0: Uint8Array;
  t1: Uint8Array;
  ti: Uint8Array;
}
function newFit(): Fit {
  return { px: new Float64Array(64), q0: new Uint8Array(4), q1: new Uint8Array(4), idx: new Uint8Array(16), e0: new Float64Array(4), e1: new Float64Array(4), t0: new Uint8Array(4), t1: new Uint8Array(4), ti: new Uint8Array(16) };
}

/** 端点怎么量化：理想的端点（浮点）→ 这种格式存得下的 8 位值 */
type Quantize = (e: Float64Array, out: Uint8Array) => void;

/**
 * 给 f.px 里的 16 个像素找最好的一条色线。n = 参与拟合的通道数（3 = 不管 alpha，4 = 连 alpha）；weights = 各档的权重（÷ 64）。
 * 结果写在 f.q0 / f.q1 / f.idx，返回误差（平方和）
 */
function fitBlock(f: Fit, n: number, weights: readonly number[], quant: Quantize, rounds: number): number {
  const px = f.px;
  const L = weights.length;
  // 均值、协方差
  let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
  for (let i = 0; i < 64; i += 4) {
    m0 += px[i]!;
    m1 += px[i + 1]!;
    m2 += px[i + 2]!;
    m3 += px[i + 3]!;
  }
  m0 /= 16; m1 /= 16; m2 /= 16; m3 /= 16;
  if (n === 3) m3 = 0;
  let c00 = 0, c01 = 0, c02 = 0, c03 = 0, c11 = 0, c12 = 0, c13 = 0, c22 = 0, c23 = 0, c33 = 0;
  for (let i = 0; i < 64; i += 4) {
    const a = px[i]! - m0, b = px[i + 1]! - m1, c = px[i + 2]! - m2, d = n === 4 ? px[i + 3]! - m3 : 0;
    c00 += a * a; c01 += a * b; c02 += a * c; c03 += a * d;
    c11 += b * b; c12 += b * c; c13 += b * d;
    c22 += c * c; c23 += c * d;
    c33 += d * d;
  }
  // 主轴：幂迭代（从亮度方向起）
  let a0 = 0.5, a1 = 0.8, a2 = 0.3, a3 = n === 4 ? 0.4 : 0;
  for (let k = 0; k < 8; k++) {
    const b0 = c00 * a0 + c01 * a1 + c02 * a2 + c03 * a3;
    const b1 = c01 * a0 + c11 * a1 + c12 * a2 + c13 * a3;
    const b2 = c02 * a0 + c12 * a1 + c22 * a2 + c23 * a3;
    const b3 = c03 * a0 + c13 * a1 + c23 * a2 + c33 * a3;
    const l = Math.sqrt(b0 * b0 + b1 * b1 + b2 * b2 + b3 * b3);
    if (l < 1e-9) break;
    a0 = b0 / l; a1 = b1 / l; a2 = b2 / l; a3 = b3 / l;
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 64; i += 4) {
    const t = (px[i]! - m0) * a0 + (px[i + 1]! - m1) * a1 + (px[i + 2]! - m2) * a2 + (n === 4 ? (px[i + 3]! - m3) * a3 : 0);
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  const e0 = f.e0, e1 = f.e1;
  e0[0] = m0 + a0 * lo; e0[1] = m1 + a1 * lo; e0[2] = m2 + a2 * lo; e0[3] = n === 4 ? m3 + a3 * lo : 255;
  e1[0] = m0 + a0 * hi; e1[1] = m1 + a1 * hi; e1[2] = m2 + a2 * hi; e1[3] = n === 4 ? m3 + a3 * hi : 255;

  const t0 = f.t0, t1 = f.t1, ti = f.ti;
  let best = Infinity;
  for (let round = 0; round < rounds; round++) {
    quant(e0, t0);
    quant(e1, t1);
    const d0 = t1[0]! - t0[0]!, d1 = t1[1]! - t0[1]!, d2 = t1[2]! - t0[2]!, d3 = n === 4 ? t1[3]! - t0[3]! : 0;
    const dd = d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3;
    let err = 0;
    // 最小二乘的累加：w = 这个像素取第二个端点的份额
    let s00 = 0, s01 = 0, s11 = 0;
    let r0 = 0, r1 = 0, r2 = 0, r3 = 0, u0 = 0, u1 = 0, u2 = 0, u3 = 0;
    for (let p = 0; p < 16; p++) {
      const i = p * 4;
      const x0 = px[i]!, x1 = px[i + 1]!, x2 = px[i + 2]!, x3 = n === 4 ? px[i + 3]! : 0;
      let k = 0;
      if (dd > 0) {
        const t = ((x0 - t0[0]!) * d0 + (x1 - t0[1]!) * d1 + (x2 - t0[2]!) * d2 + (n === 4 ? (x3 - t0[3]!) * d3 : 0)) / dd;
        k = t <= 0 ? 0 : t >= 1 ? L - 1 : Math.round(t * (L - 1));
      }
      // 权重不是完全均匀的：看左右两档哪个更近
      let bestK = k, bestE = Infinity;
      for (let j = k > 0 ? k - 1 : 0; j <= k + 1 && j < L; j++) {
        const w = weights[j]!;
        const y0 = ((64 - w) * t0[0]! + w * t1[0]! + 32) >> 6;
        const y1 = ((64 - w) * t0[1]! + w * t1[1]! + 32) >> 6;
        const y2 = ((64 - w) * t0[2]! + w * t1[2]! + 32) >> 6;
        let e = (x0 - y0) * (x0 - y0) + (x1 - y1) * (x1 - y1) + (x2 - y2) * (x2 - y2);
        if (n === 4) {
          const y3 = ((64 - w) * t0[3]! + w * t1[3]! + 32) >> 6;
          e += (x3 - y3) * (x3 - y3);
        }
        if (e < bestE) {
          bestE = e;
          bestK = j;
        }
      }
      ti[p] = bestK;
      err += bestE;
      const w = weights[bestK]! / 64;
      const v = 1 - w;
      s00 += v * v; s01 += v * w; s11 += w * w;
      r0 += v * x0; r1 += v * x1; r2 += v * x2; r3 += v * x3;
      u0 += w * x0; u1 += w * x1; u2 += w * x2; u3 += w * x3;
    }
    if (err < best) {
      best = err;
      f.q0.set(t0);
      f.q1.set(t1);
      f.idx.set(ti);
    }
    if (err === 0 || round === rounds - 1) break;
    const det = s00 * s11 - s01 * s01;
    if (Math.abs(det) < 1e-9) break;
    const clamp = (x: number): number => (x < 0 ? 0 : x > 255 ? 255 : x);
    e0[0] = clamp((r0 * s11 - u0 * s01) / det); e1[0] = clamp((u0 * s00 - r0 * s01) / det);
    e0[1] = clamp((r1 * s11 - u1 * s01) / det); e1[1] = clamp((u1 * s00 - r1 * s01) / det);
    e0[2] = clamp((r2 * s11 - u2 * s01) / det); e1[2] = clamp((u2 * s00 - r2 * s01) / det);
    if (n === 4) {
      e0[3] = clamp((r3 * s11 - u3 * s01) / det);
      e1[3] = clamp((u3 * s00 - r3 * s01) / det);
    }
  }
  if (n === 3) {
    f.q0[3] = 255;
    f.q1[3] = 255;
  }
  return best;
}

/** 把 (bx, by) 这一块的像素读进 f.px（出了图的边就取边上的像素）；返回这一块里有没有不是 255 的 alpha */
function loadBlock(f: Fit, rgba: Uint8Array, w: number, h: number, bx: number, by: number): boolean {
  const px = f.px;
  let translucent = false;
  for (let y = 0; y < 4; y++) {
    const sy = Math.min(h - 1, by * 4 + y);
    for (let x = 0; x < 4; x++) {
      const sx = Math.min(w - 1, bx * 4 + x);
      const s = (sy * w + sx) * 4;
      const d = (y * 4 + x) * 4;
      px[d] = rgba[s]!;
      px[d + 1] = rgba[s + 1]!;
      px[d + 2] = rgba[s + 2]!;
      const a = rgba[s + 3]!;
      px[d + 3] = a;
      if (a !== 255) translucent = true;
    }
  }
  return translucent;
}

// ---- BC7（模式 6） ----

/** 不透明：低位固定是 1（alpha 才能正好是 255），RGB 落在奇数上 */
const quantBc7Opaque: Quantize = (e, out) => {
  for (let c = 0; c < 3; c++) {
    const q = Math.round((e[c]! - 1) / 2);
    out[c] = (q < 0 ? 0 : q > 127 ? 127 : q) * 2 + 1;
  }
  out[3] = 255;
};
/** 带透明度：四个通道共用一个低位，两种都试、留误差小的 */
const quantBc7Alpha: Quantize = (e, out) => {
  let bestP = 0, bestE = Infinity;
  for (let p = 0; p < 2; p++) {
    let err = 0;
    for (let c = 0; c < 4; c++) {
      const q = Math.round((e[c]! - p) / 2);
      const v = (q < 0 ? 0 : q > 127 ? 127 : q) * 2 + p;
      err += (v - e[c]!) * (v - e[c]!);
    }
    if (err < bestE) {
      bestE = err;
      bestP = p;
    }
  }
  for (let c = 0; c < 4; c++) {
    const q = Math.round((e[c]! - bestP) / 2);
    out[c] = (q < 0 ? 0 : q > 127 ? 127 : q) * 2 + bestP;
  }
};

/**
 * RGBA8 → BC7。alpha = 这张图用不用透明度（false：alpha 一律当 255，拟合只看 RGB）。返回 ⌈w/4⌉ × ⌈h/4⌉ 块，每块 16 字节
 */
export function encodeBc7(rgba: Uint8Array, w: number, h: number, alpha: boolean): Uint8Array {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const out = new Uint8Array(bw * bh * BLOCK_BYTES);
  const f = newFit();
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const translucent = loadBlock(f, rgba, w, h, bx, by) && alpha;
      fitBlock(f, translucent ? 4 : 3, BC7_W4, translucent ? quantBc7Alpha : quantBc7Opaque, 3);
      const q0 = f.q0, q1 = f.q1, idx = f.idx;
      // 第一个像素的档只存 3 位（最高位当 0）：不满足就把两个端点对调、档反过来
      const swap = idx[0]! >= 8;
      const lo = swap ? q1 : q0, hi = swap ? q0 : q1;
      const o = (by * bw + bx) * BLOCK_BYTES;
      putBits(out, o, 6, 1, 1);
      let pos = 7;
      for (let c = 0; c < 4; c++) {
        putBits(out, o, pos, 7, lo[c]! >> 1);
        putBits(out, o, pos + 7, 7, hi[c]! >> 1);
        pos += 14;
      }
      putBits(out, o, pos, 1, lo[0]! & 1);
      putBits(out, o, pos + 1, 1, hi[0]! & 1);
      pos += 2;
      for (let p = 0; p < 16; p++) {
        const k = swap ? 15 - idx[p]! : idx[p]!;
        const bits = p === 0 ? 3 : 4;
        putBits(out, o, pos, bits, k);
        pos += bits;
      }
    }
  }
  return out;
}

/** BC7 → RGBA8（只解模式 6 的块；别的模式抛错）。和显卡的解码逐位相同 */
export function decodeBc7(blocks: Uint8Array, w: number, h: number): Uint8Array {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const out = new Uint8Array(w * h * 4);
  const e0 = [0, 0, 0, 0], e1 = [0, 0, 0, 0];
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * BLOCK_BYTES;
      if ((blocks[o]! & 0x7f) !== 0x40) throw new Error('decodeBc7 只解模式 6');
      let pos = 7;
      for (let c = 0; c < 4; c++) {
        e0[c] = getBits(blocks, o, pos, 7) << 1;
        e1[c] = getBits(blocks, o, pos + 7, 7) << 1;
        pos += 14;
      }
      const p0 = getBits(blocks, o, pos, 1), p1 = getBits(blocks, o, pos + 1, 1);
      pos += 2;
      for (let c = 0; c < 4; c++) {
        e0[c]! |= p0;
        e1[c]! |= p1;
      }
      for (let p = 0; p < 16; p++) {
        const bits = p === 0 ? 3 : 4;
        const wgt = BC7_W4[getBits(blocks, o, pos, bits)]!;
        pos += bits;
        const x = bx * 4 + (p & 3), y = by * 4 + (p >> 2);
        if (x >= w || y >= h) continue;
        const d = (y * w + x) * 4;
        for (let c = 0; c < 4; c++) out[d + c] = ((64 - wgt) * e0[c]! + wgt * e1[c]! + 32) >> 6;
      }
    }
  }
  return out;
}

// ---- ASTC 4×4 ----

const quantByte: Quantize = (e, out) => {
  for (let c = 0; c < 4; c++) {
    const q = Math.round(e[c]!);
    out[c] = q < 0 ? 0 : q > 255 ? 255 : q;
  }
};

/**
 * RGBA8 → ASTC 4×4。alpha 同 encodeBc7。不透明的块：RGB 直存 + 每像素 8 档；有透明度的块：RGBA 直存 + 每像素 4 档
 */
export function encodeAstc4x4(rgba: Uint8Array, w: number, h: number, alpha: boolean): Uint8Array {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const out = new Uint8Array(bw * bh * BLOCK_BYTES);
  const f = newFit();
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const translucent = loadBlock(f, rgba, w, h, bx, by) && alpha;
      const weights = translucent ? ASTC_W2 : ASTC_W3;
      const wbits = translucent ? 2 : 3;
      fitBlock(f, translucent ? 4 : 3, weights, quantByte, 3);
      const q0 = f.q0, q1 = f.q1, idx = f.idx;
      // 端点的次序有含义：第二个端点的 RGB 之和不能比第一个小（小了解码器会当成"蓝色收缩"的另一种编码）
      const swap = q1[0]! + q1[1]! + q1[2]! < q0[0]! + q0[1]! + q0[2]!;
      const lo = swap ? q1 : q0, hi = swap ? q0 : q1;
      const o = (by * bw + bx) * BLOCK_BYTES;
      putBits(out, o, 0, 11, translucent ? ASTC_MODE_W2 : ASTC_MODE_W3);
      // 11–12：分区数 − 1 = 0；13–16：端点模式
      putBits(out, o, 13, 4, translucent ? ASTC_CEM_RGBA : ASTC_CEM_RGB);
      let pos = 17;
      for (let c = 0; c < (translucent ? 4 : 3); c++) {
        putBits(out, o, pos, 8, lo[c]!);
        putBits(out, o, pos + 8, 8, hi[c]!);
        pos += 16;
      }
      // 权重从块的最高位往下放，位序是反的：第 j 位在 127 − j
      const top = weights.length - 1;
      for (let p = 0; p < 16; p++) {
        const k = swap ? top - idx[p]! : idx[p]!;
        for (let b = 0; b < wbits; b++) {
          if ((k >> b) & 1) {
            const bit = 127 - (p * wbits + b);
            out[o + (bit >> 3)]! |= 1 << (bit & 7);
          }
        }
      }
    }
  }
  return out;
}

/**
 * ASTC 4×4 → RGBA8（只解这里编得出来的两种块）。srgb：按 sRGB 格式的解法（端点展开成 16 位时低字节补 0x80，结果取高 8 位）；
 * 否则按线性格式（低字节复制高字节，结果当 16 位归一化数再换成 8 位）
 */
export function decodeAstc4x4(blocks: Uint8Array, w: number, h: number, srgb: boolean): Uint8Array {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const out = new Uint8Array(w * h * 4);
  const e0 = [0, 0, 0, 255], e1 = [0, 0, 0, 255];
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * BLOCK_BYTES;
      const mode = getBits(blocks, o, 0, 11);
      const cem = getBits(blocks, o, 13, 4);
      const rgbaBlock = mode === ASTC_MODE_W2 && cem === ASTC_CEM_RGBA;
      if (!rgbaBlock && !(mode === ASTC_MODE_W3 && cem === ASTC_CEM_RGB)) throw new Error('decodeAstc4x4 只解这里编得出来的块');
      const weights = rgbaBlock ? ASTC_W2 : ASTC_W3;
      const wbits = rgbaBlock ? 2 : 3;
      let pos = 17;
      e0[3] = 255;
      e1[3] = 255;
      for (let c = 0; c < (rgbaBlock ? 4 : 3); c++) {
        e0[c] = getBits(blocks, o, pos, 8);
        e1[c] = getBits(blocks, o, pos + 8, 8);
        pos += 16;
      }
      for (let p = 0; p < 16; p++) {
        let k = 0;
        for (let b = 0; b < wbits; b++) {
          const bit = 127 - (p * wbits + b);
          k |= ((blocks[o + (bit >> 3)]! >> (bit & 7)) & 1) << b;
        }
        const wgt = weights[k]!;
        const x = bx * 4 + (p & 3), y = by * 4 + (p >> 2);
        if (x >= w || y >= h) continue;
        const d = (y * w + x) * 4;
        for (let c = 0; c < 4; c++) {
          // alpha 永远按线性的展开
          const lin = !srgb || c === 3;
          const c0 = lin ? (e0[c]! << 8) | e0[c]! : (e0[c]! << 8) | 0x80;
          const c1 = lin ? (e1[c]! << 8) | e1[c]! : (e1[c]! << 8) | 0x80;
          const v = (c0 * (64 - wgt) + c1 * wgt + 32) >> 6;
          out[d + c] = lin ? Math.round((v * 255) / 65535) : v >> 8;
        }
      }
    }
  }
  return out;
}

// ---- 逐级缩小 ----

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
/** 线性 0–1（量化成 4096 档）→ sRGB 0–255 */
const LINEAR_TO_SRGB = new Uint8Array(4097);
for (let i = 0; i <= 4096; i++) {
  const c = i / 4096;
  LINEAR_TO_SRGB[i] = Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255);
}

/**
 * 缩到一半（2 × 2 取平均；奇数的边多出来的那一列 / 行和旁边的合并）。srgb：颜色在线性空间里平均（不然细的亮线会变暗），alpha 照旧直接平均
 */
export function halve(rgba: Uint8Array, w: number, h: number, srgb: boolean): { pixels: Uint8Array; width: number; height: number } {
  const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.min(h - 1, y * 2), y1 = Math.min(h - 1, y * 2 + 1);
    for (let x = 0; x < nw; x++) {
      const x0 = Math.min(w - 1, x * 2), x1 = Math.min(w - 1, x * 2 + 1);
      const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, e = (y1 * w + x1) * 4;
      const d = (y * nw + x) * 4;
      for (let ch = 0; ch < 4; ch++) {
        if (srgb && ch < 3) {
          const lin = (SRGB_TO_LINEAR[rgba[a + ch]!]! + SRGB_TO_LINEAR[rgba[b + ch]!]! + SRGB_TO_LINEAR[rgba[c + ch]!]! + SRGB_TO_LINEAR[rgba[e + ch]!]!) / 4;
          out[d + ch] = LINEAR_TO_SRGB[Math.round(lin * 4096)]!;
        } else {
          out[d + ch] = (rgba[a + ch]! + rgba[b + ch]! + rgba[c + ch]! + rgba[e + ch]! + 2) >> 2;
        }
      }
    }
  }
  return { pixels: out, width: nw, height: nh };
}

/** 这张图里有没有不是 255 的 alpha */
export function usesAlpha(rgba: Uint8Array): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
  return false;
}

export interface EncodedLevel {
  width: number;
  height: number;
  /** ⌈宽/4⌉ × ⌈高/4⌉ 块 */
  blocks: Uint8Array;
}

/**
 * 一张 RGBA8 的图 → 整条 mip 链（一直缩到 1 × 1），每一级都压好。mips = false 只出第 0 级。
 * alpha 不给就自己看图里有没有透明的像素
 */
export function encodeMipChain(rgba: Uint8Array, width: number, height: number, format: BlockFormat, o: { srgb: boolean; mips?: boolean; alpha?: boolean }): EncodedLevel[] {
  const alpha = o.alpha ?? usesAlpha(rgba);
  const encode = format === 'bc7' ? encodeBc7 : encodeAstc4x4;
  const levels: EncodedLevel[] = [];
  let pixels = rgba, w = width, h = height;
  for (;;) {
    levels.push({ width: w, height: h, blocks: encode(pixels, w, h, alpha) });
    if (o.mips === false || (w === 1 && h === 1)) break;
    const next = halve(pixels, w, h, o.srgb);
    pixels = next.pixels;
    w = next.width;
    h = next.height;
  }
  return levels;
}

/** 两张 RGBA8 的图差多少：峰值信噪比（分贝，只算 RGB；越大越接近，完全一样是 Infinity） */
export function psnr(a: Uint8Array, b: Uint8Array, channels = 3): number {
  let se = 0, n = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < channels; c++) {
      const d = a[i + c]! - b[i + c]!;
      se += d * d;
      n++;
    }
  }
  return se === 0 ? Infinity : 10 * Math.log10((255 * 255) / (se / n));
}
