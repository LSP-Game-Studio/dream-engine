import { describe, expect, it } from 'vitest';
import { decodeShapes, encodeShapes, type MeshData, type ShapeSet, type SkeletonData } from '@dream/format';
import { applyShapes, hideParts, shapeSliders, shapeWeights, tintParts } from './shapes';

// 两个三角形、两件；骨架是竖着的两节
const mesh = (): MeshData => ({
  name: 'm',
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 2, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
  submeshes: [{ start: 0, count: 6, material: 0 }],
  bounds: { min: [0, 0, 0], max: [1, 2, 0] },
});
const skeleton = (): SkeletonData => ({
  name: 's',
  joints: [
    { name: 'a', parent: -1, rest: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } },
    { name: 'b', parent: 0, rest: { t: [0, 0.5, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } },
  ],
  inverseBind: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1.5, 0, 1]),
  sockets: [],
});
const set = (): ShapeSet => ({
  name: 't',
  vertexCount: 6,
  jointCount: 2,
  parts: ['lower', 'upper'],
  part: new Uint8Array([0, 0, 0, 1, 1, 1]),
  shapes: [
    // 顶上那个点往上 0.5 米，第二个关节跟着上去 0.25
    { name: 'tall+', indices: new Uint32Array([5]), positions: new Int16Array([0, 1000, 0]), scale: 0.0005, normals: new Int8Array([64, 0, 0]), joints: new Float32Array([0, 0, 0, 0, 0.25, 0]) },
    // 最低的两个点往下 0.2 米
    { name: 'tall-', indices: new Uint32Array([0, 1]), positions: new Int16Array([0, -1000, 0, 0, -1000, 0]), scale: 0.0002, normals: new Int8Array(6) },
    { name: 'wide+', indices: new Uint32Array([1]), positions: new Int16Array([1000, 0, 0]), scale: 0.001, normals: new Int8Array(3) },
  ],
});

describe('形变', () => {
  it('滑杆：两头配成一个，只有一头的只能往那头走', () => {
    expect(shapeSliders(set())).toEqual([
      { name: 'tall', neg: 1, pos: 0 },
      { name: 'wide', neg: -1, pos: 2 },
    ]);
    const w = shapeWeights(set(), { tall: -0.5, wide: -1, nope: 1 });
    expect(w.map((x) => [x.shape.name, x.weight])).toEqual([['tall-', 0.5]]);
    expect(shapeWeights(set(), { tall: 3 })[0]!.weight).toBe(1);
  });

  it('没有值时原样返回', () => {
    const m = mesh();
    const s = skeleton();
    const out = applyShapes(m, s, set(), {});
    expect(out.mesh).toBe(m);
    expect(out.skeleton).toBe(s);
    expect(out.height).toBe(2);
  });

  it('位移、法线、关节按权重叠加，不改输入', () => {
    const m = mesh();
    const s = skeleton();
    const out = applyShapes(m, s, set(), { tall: 0.5, wide: 1 });
    expect(m.positions[16]).toBe(2);
    expect(out.mesh.positions[16]).toBeCloseTo(2.25);
    expect(out.mesh.positions[3]).toBeCloseTo(2);
    expect(out.height).toBeCloseTo(2.25);
    expect(out.mesh.bounds.max).toEqual([2, expect.closeTo(2.25), 0]);
    // 法线加了 0.5 × (1, 0, 0) 再归一
    expect(Math.hypot(out.mesh.normals[15]!, out.mesh.normals[16]!, out.mesh.normals[17]!)).toBeCloseTo(1);
    expect(out.mesh.normals[15]).toBeCloseTo(0.5 / Math.hypot(0.5, 1));
    // 第二个关节上去 0.125：相对父关节的平移和逆绑定矩阵都跟着
    expect(out.skeleton.joints[1]!.rest.t[1]).toBeCloseTo(0.625);
    expect(out.skeleton.inverseBind[16 + 13]).toBeCloseTo(-1.625);
    expect(s.joints[1]!.rest.t[1]).toBe(0.5);
  });

  it('脚往下长了，整个人放回地面，关节一起抬', () => {
    const out = applyShapes(mesh(), skeleton(), set(), { tall: -1 });
    expect(out.mesh.bounds.min[1]).toBeCloseTo(0);
    expect(out.mesh.positions[1]).toBeCloseTo(0);
    expect(out.mesh.positions[7]).toBeCloseTo(1.2);
    expect(out.height).toBeCloseTo(2.2);
    expect(out.skeleton.joints[0]!.rest.t[1]).toBeCloseTo(1.2);
    expect(out.skeleton.joints[1]!.rest.t[1]).toBeCloseTo(0.5);
    expect(out.lift).toBeCloseTo(0.2);
    expect(applyShapes(mesh(), skeleton(), set(), { tall: -1 }, { ground: false }).mesh.positions[1]).toBeCloseTo(-0.2);
    // 别的件跟着身体抬：给了 lift 就不自己量
    const worn = applyShapes(mesh(), skeleton(), set(), { tall: 1 }, { lift: 0.2 });
    expect(worn.mesh.positions[1]).toBeCloseTo(0.2);
    expect(worn.lift).toBeCloseTo(0.2);
  });

  it('文件不配套就报错', () => {
    expect(() => applyShapes(mesh(), skeleton(), { ...set(), vertexCount: 7 }, { tall: 1 })).toThrow(/不配套/);
    expect(() => applyShapes(mesh(), skeleton(), { ...set(), jointCount: 3 }, { tall: 1 })).toThrow(/不配套/);
  });

  it('按件藏、按件染色', () => {
    const m = mesh();
    expect(hideParts(m, set(), ['nope'])).toBe(m);
    const h = hideParts(m, set(), ['upper']);
    expect([...h.indices]).toEqual([0, 1, 2]);
    expect(h.submeshes).toEqual([{ start: 0, count: 3, material: 0 }]);
    expect(h.positions).toBe(m.positions);
    const t = tintParts(m, set(), { lower: [0.5, 0.25, 1] });
    expect([...t.colors!.subarray(0, 4)]).toEqual([0.5, 0.25, 1, 1]);
    expect([...t.colors!.subarray(12, 16)]).toEqual([1, 1, 1, 1]);
  });

  it('容器：带符号的整数数组读写一致', () => {
    const back = decodeShapes(encodeShapes(set()));
    expect(back.shapes[0]!.positions).toBeInstanceOf(Int16Array);
    expect(back.shapes[1]!.positions[1]).toBe(-1000);
    expect(back.shapes[0]!.normals).toBeInstanceOf(Int8Array);
    expect(back.shapes[0]!.joints![4]).toBeCloseTo(0.25);
    expect(back.part).toBeInstanceOf(Uint8Array);
    expect(() => decodeShapes(encodeShapes({ name: 'x' } as unknown as ShapeSet))).toThrow(/形变文件/);
  });
});
