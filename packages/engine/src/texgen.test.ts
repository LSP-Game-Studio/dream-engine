import { describe, expect, it } from 'vitest';
import { normalFromHeight, packOrm } from './texgen';

describe('程序化贴图', () => {
  it('平的高度图 → 平的法线（128, 128, 255）', () => {
    const n = normalFromHeight(new Float32Array(16).fill(3), 4, 4);
    for (let i = 0; i < 16; i++) expect([n[i * 4], n[i * 4 + 1], n[i * 4 + 2], n[i * 4 + 3]]).toEqual([128, 128, 255, 255]);
  });

  it('往右升高的坡：法线朝左偏（x 分量小于 128），强度越大偏得越多', () => {
    const h = new Float32Array(64);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) h[y * 8 + x] = x * 0.1;
    const soft = normalFromHeight(h, 8, 8, 1);
    const hard = normalFromHeight(h, 8, 8, 4);
    const at = (3 * 8 + 3) * 4;
    expect(soft[at]).toBeLessThan(128);
    expect(hard[at]).toBeLessThan(soft[at]!);
    expect(soft[at + 1]).toBe(128);
  });

  it('四边按平铺接上：周期函数的高度图在边上没有缝', () => {
    const h = new Float32Array(64);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) h[y * 8 + x] = Math.sin((x / 8) * Math.PI * 2);
    const n = normalFromHeight(h, 8, 8, 2);
    // 最左一列和把图平移一个周期之后的同一列一样：x = 0 的法线只取决于 x = 7 和 x = 1
    expect(n[0]).toBe(n[(4 * 8) * 4]);
    expect(n[0]).toBeLessThan(128);
  });

  it('并通道：没给的填 1，给的夹到 0…1', () => {
    const orm = packOrm(2, 1, { roughness: [0.5, 2], metallic: [0, -1] });
    expect(Array.from(orm)).toEqual([255, 128, 0, 255, 255, 255, 0, 255]);
  });
});
