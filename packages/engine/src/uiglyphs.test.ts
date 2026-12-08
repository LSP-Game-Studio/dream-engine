import { describe, expect, it } from 'vitest';
import { buildSdf, uiGlyphLayout } from './uiglyphs';

describe('界面字形的距离场', () => {
  it('一块方形：里面高、边上约 128、外面按距离往下掉到 0；沿一行单调', () => {
    const W = 40;
    const H = 40;
    const c = new Uint8Array(W * H);
    for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) c[y * W + x] = 255;
    const spread = 6;
    const d = buildSdf(c, W, H, spread);
    const at = (x: number, y: number): number => d[y * W + x]!;
    // 中心：离边 10 像素，超过半径 → 饱和
    expect(at(20, 20)).toBe(255);
    // 全覆盖 / 全空的像素按像素中心量：边界两侧各离对面的像素中心 1 像素 → 0.5 ∓ 1/12，128 落在两者之间
    expect(at(9, 20) / 255).toBeCloseTo(0.5 - 1 / 12, 2);
    expect(at(10, 20) / 255).toBeCloseTo(0.5 + 1 / 12, 2);
    // 外面第 4 个像素：0.5 − 4/12
    expect(at(6, 20) / 255).toBeCloseTo(0.5 - 4 / 12, 2);
    expect(at(0, 20)).toBe(0);
    for (let x = 1; x <= 20; x++) expect(at(x, 20)).toBeGreaterThanOrEqual(at(x - 1, 20));
  });

  it('半覆盖的像素给亚像素的初值：边往外挪了半个像素', () => {
    const W = 20;
    const c = new Uint8Array(W * 5);
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 10; x++) c[y * W + x] = 255;
      c[y * W + 10] = 128;
    }
    const d = buildSdf(c, W, 5, 4);
    // 第 10 列覆盖一半：正好在边上
    expect(Math.abs(d[2 * W + 10]! - 128)).toBeLessThanOrEqual(2);
  });

  it('图集大小：字体数 × 字数格，一行 columns 格', () => {
    const l = uiGlyphLayout({ version: 1, faces: [{ family: 'a', weight: 400 }, { family: 'a', weight: 700 }], chars: Array.from('0123456789'), em: 48, pad: 8, cellW: 64, cellH: 72, baseline: 52, columns: 16, spread: 6 });
    expect([l.columns, l.rows, l.width, l.height]).toEqual([16, 2, 1024, 144]);
  });
});
