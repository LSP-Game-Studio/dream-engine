// 块压缩的编码器：编了再解回来差多少、码流里那几条硬规定、逐级缩小。码流合不合显卡的规范在陈列页 texcodec 里和真显卡对（Node 里没有显卡）。
import { describe, expect, it } from 'vitest';
import { BLOCK_BYTES, decodeAstc4x4, decodeBc7, encodeAstc4x4, encodeBc7, encodeMipChain, halve, psnr, usesAlpha } from './texcodec';

/** 确定的伪随机 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 平滑的渐变图：颜色沿一个方向（x + 2y）从一头变到另一头——一块里的颜色落在一条线上，编码器该接近无损 */
function gradient(w: number, h: number, alpha = false): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  const span = w - 1 + 2 * (h - 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = (x + 2 * y) / span;
      px[i] = Math.round(20 + t * 220);
      px[i + 1] = Math.round(200 - t * 150);
      px[i + 2] = Math.round(40 + t * 90);
      px[i + 3] = alpha ? Math.round(30 + t * 225) : 255;
    }
  }
  return px;
}

function noise(w: number, h: number, seed: number): Uint8Array {
  const r = lcg(seed);
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = Math.floor(r() * 256);
    px[i + 1] = Math.floor(r() * 256);
    px[i + 2] = Math.floor(r() * 256);
    px[i + 3] = 255;
  }
  return px;
}

/** 两种颜色的硬边（斜着切）：两种颜色在一条线上，应该几乎无损 */
function twoTone(w: number, h: number): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = x + y * 2 < w;
      px[i] = a ? 230 : 30;
      px[i + 1] = a ? 60 : 140;
      px[i + 2] = a ? 40 : 200;
      px[i + 3] = 255;
    }
  }
  return px;
}

const codecs = [
  { name: 'bc7', encode: encodeBc7, decode: (b: Uint8Array, w: number, h: number) => decodeBc7(b, w, h) },
  { name: 'astc4x4', encode: encodeAstc4x4, decode: (b: Uint8Array, w: number, h: number) => decodeAstc4x4(b, w, h, false) },
] as const;

describe.each(codecs)('$name', ({ name, encode, decode }) => {
  it('每块 16 字节，块数按 4 向上取整', () => {
    expect(encode(gradient(32, 16), 32, 16, false).length).toBe(8 * 4 * BLOCK_BYTES);
    expect(encode(gradient(6, 5), 6, 5, false).length).toBe(2 * 2 * BLOCK_BYTES);
  });

  it('纯色的图解回来就是那个颜色（不透明的 alpha 正好 255）', () => {
    const px = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < px.length; i += 4) px.set([201, 37, 119, 255], i);
    const back = decode(encode(px, 8, 8, false), 8, 8);
    for (let i = 0; i < back.length; i += 4) {
      // BC7 不透明的端点落在奇数上：最多差 1
      expect(Math.abs(back[i]! - 201)).toBeLessThanOrEqual(1);
      expect(Math.abs(back[i + 1]! - 37)).toBeLessThanOrEqual(1);
      expect(Math.abs(back[i + 2]! - 119)).toBeLessThanOrEqual(1);
      expect(back[i + 3]).toBe(255);
    }
  });

  it('平滑的渐变、两种颜色的硬边接近无损', () => {
    const g = gradient(64, 64);
    expect(psnr(g, decode(encode(g, 64, 64, false), 64, 64))).toBeGreaterThan(name === 'bc7' ? 48 : 44);
    const t = twoTone(64, 64);
    expect(psnr(t, decode(encode(t, 64, 64, false), 64, 64))).toBeGreaterThan(44);
  });

  it('纯噪声也有个底（一块一条色线拟合不了，但不会乱）', () => {
    const n = noise(32, 32, 7);
    const back = decode(encode(n, 32, 32, false), 32, 32);
    expect(psnr(n, back)).toBeGreaterThan(14);
    for (let i = 3; i < back.length; i += 4) expect(back[i]).toBe(255);
  });

  it('带透明度：alpha 跟着一起拟合；alpha = false 时不管图里的 alpha，解出来全是 255', () => {
    const g = gradient(32, 32, true);
    const withAlpha = decode(encode(g, 32, 32, true), 32, 32);
    expect(psnr(g, withAlpha, 4)).toBeGreaterThan(name === 'bc7' ? 44 : 34);
    const opaque = decode(encode(g, 32, 32, false), 32, 32);
    for (let i = 3; i < opaque.length; i += 4) expect(opaque[i]).toBe(255);
  });

  it('宽高不是 4 的倍数：边上的块用边上的像素补齐，解回来的尺寸和原图一样', () => {
    const g = gradient(10, 7);
    const back = decode(encode(g, 10, 7, false), 10, 7);
    expect(back.length).toBe(10 * 7 * 4);
    // 小图上一块里的变化大（每个像素差十几档）：只要求像样
    expect(psnr(g, back)).toBeGreaterThan(name === 'bc7' ? 36 : 30);
  });

  it('同样的输入编出来逐字节相同', () => {
    const n = noise(16, 16, 3);
    expect(encode(n, 16, 16, false)).toEqual(encode(n, 16, 16, false));
  });
});

describe('码流里的硬规定', () => {
  it('BC7：每块都是模式 6（第 7 位是 1、前 6 位是 0），第一个像素的档最高位是 0', () => {
    const b = encodeBc7(noise(32, 32, 11), 32, 32, false);
    for (let o = 0; o < b.length; o += BLOCK_BYTES) {
      expect(b[o]! & 0x7f).toBe(0x40);
      // 7 位模式 + 56 位端点 + 2 位低位 = 65：第一个档占 65–67 三位，解码器把它的最高位当 0——能解回来就说明没越界
    }
    expect(() => decodeBc7(b, 32, 32)).not.toThrow();
  });

  it('ASTC：不透明的块第二个端点的 RGB 之和不小于第一个（小了解码器按另一种编码解）', () => {
    const b = encodeAstc4x4(noise(32, 32, 5), 32, 32, false);
    for (let o = 0; o < b.length; o += BLOCK_BYTES) {
      // 端点从第 17 位起：R0 R1 G0 G1 B0 B1 各 8 位
      const v: number[] = [];
      for (let k = 0; k < 6; k++) {
        let x = 0;
        for (let i = 0; i < 8; i++) {
          const bit = 17 + k * 8 + i;
          x |= ((b[o + (bit >> 3)]! >> (bit & 7)) & 1) << i;
        }
        v.push(x);
      }
      expect(v[1]! + v[3]! + v[5]!).toBeGreaterThanOrEqual(v[0]! + v[2]! + v[4]!);
    }
  });

  it('解码器遇到不是自己编的块会报错（不会悄悄解出错的颜色）', () => {
    expect(() => decodeBc7(new Uint8Array(16), 4, 4)).toThrow();
    expect(() => decodeAstc4x4(new Uint8Array(16), 4, 4, false)).toThrow();
  });
});

describe('逐级缩小', () => {
  it('halve：2 × 2 取平均；1 像素宽的不再缩那一边', () => {
    const px = new Uint8Array([10, 20, 30, 255, 30, 40, 50, 255, 50, 60, 70, 255, 70, 80, 90, 255]);
    const h = halve(px, 2, 2, false);
    expect([h.width, h.height]).toEqual([1, 1]);
    expect([...h.pixels]).toEqual([40, 50, 60, 255]);
    const row = halve(new Uint8Array([0, 0, 0, 255, 100, 100, 100, 255, 200, 200, 200, 255, 100, 100, 100, 255]), 4, 1, false);
    expect([row.width, row.height]).toEqual([2, 1]);
    expect([...row.pixels]).toEqual([50, 50, 50, 255, 150, 150, 150, 255]);
  });

  it('sRGB 的颜色在线性空间里平均：黑白相间缩出来比直接平均亮', () => {
    const px = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
    expect(halve(px, 2, 2, false).pixels[0]).toBe(128);
    // 线性的一半亮度 = sRGB 的 188
    expect(halve(px, 2, 2, true).pixels[0]).toBe(188);
  });

  it('encodeMipChain：一直缩到 1 × 1，每级的块数对得上；mips = false 只出一级', () => {
    const levels = encodeMipChain(gradient(64, 32), 64, 32, 'bc7', { srgb: true });
    expect(levels.map((l) => [l.width, l.height])).toEqual([[64, 32], [32, 16], [16, 8], [8, 4], [4, 2], [2, 1], [1, 1]]);
    for (const l of levels) expect(l.blocks.length).toBe(Math.ceil(l.width / 4) * Math.ceil(l.height / 4) * BLOCK_BYTES);
    expect(encodeMipChain(gradient(64, 32), 64, 32, 'astc4x4', { srgb: false, mips: false })).toHaveLength(1);
  });

  it('usesAlpha', () => {
    expect(usesAlpha(gradient(8, 8))).toBe(false);
    expect(usesAlpha(gradient(8, 8, true))).toBe(true);
  });
});
