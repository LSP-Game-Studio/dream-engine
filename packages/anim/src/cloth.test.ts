import { describe, expect, it } from 'vitest';
import { Cloth, clothMesh } from './cloth';

const I = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const strip = (rows = 10, o: Partial<ConstructorParameters<typeof Cloth>[0]> = {}): Cloth => {
  const rest = new Float32Array(2 * rows * 3);
  for (let r = 0; r < rows; r++) for (let c = 0; c < 2; c++) rest.set([c * 0.1, 2 - r * 0.1, 0], (r * 2 + c) * 3);
  return new Cloth({ cols: 2, rows, rest, joint: (_, r) => (r === 0 ? 0 : -1), ...o });
};
const run = (c: Cloth, seconds: number, wind: [number, number, number] = [0, 0, 0], gust = 0): void => {
  for (let i = 0; i < seconds * 60; i++) c.step(1 / 60, I, wind, gust);
};

describe('布', () => {
  it('没有风：垂着，长度不变', () => {
    const c = strip();
    run(c, 3);
    const p = c.node(18);
    expect(p[1]).toBeGreaterThan(1.06);
    expect(p[1]).toBeLessThan(1.15);
    expect(Math.abs(p[2])).toBeLessThan(0.02);
  });
  it('有风：往下风飘起来，拉不长', () => {
    const c = strip();
    run(c, 4, [0, 0, 9], 0.2);
    const p = c.node(18), top = c.node(0);
    expect(p[2]).toBeGreaterThan(0.5);
    expect(Math.hypot(p[0] - top[0], p[1] - top[1], p[2] - top[2])).toBeLessThan(0.98);
  });
  it('不钻进胶囊里', () => {
    const rows = 10, rest = new Float32Array(2 * rows * 3);
    for (let r = 0; r < rows; r++) for (let c = 0; c < 2; c++) rest.set([c * 0.1, 2 - r * 0.1, 0.3], (r * 2 + c) * 3);
    const c = new Cloth({ cols: 2, rows, rest, joint: (_, r) => (r === 0 ? 0 : -1), capsules: [{ a: 0, b: 0, ra: [-1, 1.4, 0], rb: [1, 1.4, 0], radius: 0.2 }] });
    run(c, 3, [0, 0, -8]);
    for (let m = 2; m < c.count; m++) expect(Math.hypot(c.node(m)[1] - 1.4, c.node(m)[2])).toBeGreaterThan(0.17);
  });
  it('不动的时候矩阵是单位阵；网格的每个顶点权重加起来是 1', () => {
    const c = strip(4), b = c.bones();
    for (let i = 0; i < 16; i++) expect(b[i]!).toBeCloseTo(I[i]!, 5);
    const m = clothMesh(c, { split: 2 });
    for (let v = 0; v < m.positions.length / 3; v++) expect(m.weights![v * 4]! + m.weights![v * 4 + 1]! + m.weights![v * 4 + 2]! + m.weights![v * 4 + 3]!).toBeCloseTo(1, 5);
    expect(m.normals[2]! ** 2).toBeCloseTo(1, 5);
  });
  it('同样的输入同样的结果', () => {
    const a = strip(), b = strip();
    run(a, 2, [3, 0, 5], 0.4);
    run(b, 2, [3, 0, 5], 0.4);
    expect(a.node(15)).toEqual(b.node(15));
  });
});
