import { describe, expect, it } from 'vitest';
import { dilateRgba, islandMask } from './dilate';

describe('贴图的岛外扩边', () => {
  it('islandMask：UV 三角形盖住的像素算岛内（v = 0 是上沿），没盖住的不算', () => {
    // 8×8 的图，左上角一个直角三角形 (0,0) (0.5,0) (0,0.5)
    const uvs = new Float32Array([0, 0, 0.5, 0, 0, 0.5]);
    const mask = islandMask(uvs, new Uint32Array([0, 1, 2]), 8, 8);
    expect(mask[0]).toBe(1);
    expect(mask[1 * 8 + 1]).toBe(1);
    expect(mask[7 * 8 + 7]).toBe(0);
    expect(mask[0 * 8 + 7]).toBe(0);
    // 斜边外面一格多的不算
    expect(mask[4 * 8 + 4]).toBe(0);
  });

  it('dilateRgba：岛外的像素一圈一圈地取相邻岛内像素的平均色，扩 pad 圈为止；岛内不动', () => {
    // 5×1 的一行：只有最左边一格在岛内（红），扩两圈
    const data = new Uint8Array(5 * 4);
    data.set([200, 10, 10, 255], 0);
    for (let i = 1; i < 5; i++) data.set([0, 0, 0, 255], i * 4);
    const mask = new Uint8Array([1, 0, 0, 0, 0]);
    const filled = dilateRgba(data, mask, 5, 1, 2);
    expect(filled).toBe(2);
    expect([...data.slice(4, 8)]).toEqual([200, 10, 10, 255]);
    expect([...data.slice(8, 12)]).toEqual([200, 10, 10, 255]);
    expect([...data.slice(12, 16)]).toEqual([0, 0, 0, 255]);
    expect([...data.slice(0, 4)]).toEqual([200, 10, 10, 255]);
  });
});
