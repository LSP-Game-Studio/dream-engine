import { describe, expect, it } from 'vitest';
import { packPbr } from './mesh';
import { MATERIAL_FLOATS } from './shaders';

describe('packPbr：发流和 roundNormals 共用一格', () => {
  it('roundNormals 写 2，关掉写 0；没给就不动原来的值', () => {
    const d = new Float32Array(32);
    packPbr(d, { hairFlow: 'uv' });
    expect(d[24]).toBe(1);
    packPbr(d, { roughness: 0.5 });
    expect(d[24]).toBe(1);
    packPbr(d, { roundNormals: true });
    expect(d[24]).toBe(2);
    packPbr(d, { roundNormals: false });
    expect(d[24]).toBe(0);
  });
});

describe('packPbr：灯罩', () => {
  it('当中亮的量、乘几成顶点色各夹在 0..1', () => {
    const d = new Float32Array(MATERIAL_FLOATS);
    packPbr(d, { glowCore: 0.5, glowTint: 3 });
    expect([d[32], d[33]]).toEqual([0.5, 1]);
  });
  it('一片亮一片暗：量夹在 0..1，大小存成倒数；不给就是匀的', () => {
    const d = new Float32Array(MATERIAL_FLOATS);
    packPbr(d, { glowCore: 0.5 });
    expect([d[34], d[35]]).toEqual([0, 0]);
    packPbr(d, { glowPatch: 2, glowPatchSize: 4 });
    expect([d[34], d[35]]).toEqual([1, 0.25]);
  });
});

describe('packPbr：近层、青苔、水渍（params7、params8）', () => {
  it('没给就不碰那八个数', () => {
    const d = new Float32Array(MATERIAL_FLOATS);
    packPbr(d, { roughness: 0.5, detailScale: 0.1, sway: 1 });
    expect(Array.from(d.subarray(32))).toEqual(Array(MATERIAL_FLOATS - 32).fill(0));
  });
  it('各进各的格子', () => {
    const d = new Float32Array(MATERIAL_FLOATS);
    packPbr(d, { nearScale: 4, nearStrength: 0.5, moss: 0.25, streaks: 2, mossColor: [0.5, 0.25, 0.125], mossScale: 1.5, relief: 0.25, reliefScale: 5, dampPools: 2, wholeWalls: true });
    expect(Array.from(d.subarray(32))).toEqual([4, 0.5, 0.25, 1, 0.5, 0.25, 0.125, 1.5, 0.25, 5, 1, 1]);
  });
});
