// 逐根发丝的打包：顶点、索引的个数和内容，外观写进 uniform 的位置。
import { describe, expect, it } from 'vitest';
import { STRAND_BONES, STRAND_BONE_OFFSET, STRAND_FLOATS, STRAND_VERTEX_FLOATS, buildStrandMesh, packStrandLook } from './strands';

describe('发丝', () => {
  const set = {
    pointsPerStrand: 3,
    positions: new Float32Array([0, 0, 0, 0, 1, 0, 0, 2, 0, 1, 0, 0, 1, 0, 1, 1, 0, 2]),
    normals: new Float32Array(18).fill(0),
    depth: new Float32Array([0, 0.5, 1, 0, 0, 0]),
    rand: new Float32Array([0.25, 0.75]),
  };
  it('每个点两个顶点、每段两个三角形；切线沿发丝；带上左右、沿发丝的位置、随机数、深度', () => {
    const m = buildStrandMesh(set);
    expect(m.strands).toBe(2);
    expect(m.vertices.length).toBe(2 * 3 * 2 * STRAND_VERTEX_FLOATS);
    expect(m.indices.length).toBe(2 * 2 * 6);
    expect(Math.max(...m.indices)).toBe(2 * 3 * 2 - 1);
    // 第一根中间那个点的左顶点：位置 (0,1,0)，切线 +y，左 = -1，沿发丝 0.5，随机数 0.25，深度 0.5
    const v = Array.from(m.vertices.subarray(2 * STRAND_VERTEX_FLOATS, 3 * STRAND_VERTEX_FLOATS));
    expect(v.slice(0, 6)).toEqual([0, 1, 0, 0, 1, 0]);
    expect(v.slice(9)).toEqual([-1, 0.5, 0.25, 0.5]);
    // 第二根沿 +z
    const w = Array.from(m.vertices.subarray(6 * STRAND_VERTEX_FLOATS, 7 * STRAND_VERTEX_FLOATS));
    expect(w.slice(3, 6)).toEqual([0, 0, 1]);
  });
  it('数组长度对不上就报错', () => {
    expect(() => buildStrandMesh({ ...set, depth: new Float32Array(5) })).toThrow();
  });
  it('外观从第 16 个 float 起写，不碰前面的矩阵；缺省值在', () => {
    const d = new Float32Array(STRAND_FLOATS).fill(7);
    packStrandLook(d, { rootColor: [0.1, 0.2, 0.3], shine: 2 });
    expect(Array.from(d.subarray(0, 16))).toEqual(new Array(16).fill(7));
    expect(d[16]).toBeCloseTo(0.1, 6);
    expect(d[20]).toBeCloseTo(0.1, 6);
    expect(d[24]).toBe(2);
    expect(d[32]).toBe(1);
  });
});

describe('会动的发丝', () => {
  const base = {
    pointsPerStrand: 2,
    positions: new Float32Array([0, 0, 0, 0, 1, 0]),
    normals: new Float32Array(6),
    depth: new Float32Array(2),
    rand: new Float32Array([0.5]),
  };
  it('没给骨头：每个顶点都是 0 号、权重 255', () => {
    const m = buildStrandMesh(base);
    expect(m.skin.length).toBe(1 * 2 * 2 * 8);
    for (let v = 0; v < 4; v++) expect(Array.from(m.skin.subarray(v * 8, v * 8 + 8))).toEqual([0, 0, 0, 0, 255, 0, 0, 0]);
  });
  it('给了骨头：一个点的两个顶点带同一组号和权重；超出上限的号压到最后一根', () => {
    const m = buildStrandMesh({ ...base, skin: { joints: new Uint8Array([0, 1, 0, 0, 3, 200, 0, 0]), weights: new Uint8Array([255, 0, 0, 0, 100, 155, 0, 0]) } });
    expect(Array.from(m.skin.subarray(16, 24))).toEqual([3, STRAND_BONES - 1, 0, 0, 100, 155, 0, 0]);
    expect(Array.from(m.skin.subarray(24, 32))).toEqual([3, STRAND_BONES - 1, 0, 0, 100, 155, 0, 0]);
    expect(() => buildStrandMesh({ ...base, skin: { joints: new Uint8Array(4), weights: new Uint8Array(8) } })).toThrow();
  });
  it('uniform 放得下全部骨头；投影子的粗细和后挪有缺省值', () => {
    expect(STRAND_FLOATS).toBe(STRAND_BONE_OFFSET + STRAND_BONES * 16);
    const d = packStrandLook(new Float32Array(STRAND_FLOATS), {});
    expect(d[33]).toBeCloseTo(0.0015, 6);
    expect(d[34]).toBeCloseTo(0.012, 6);
  });
});
