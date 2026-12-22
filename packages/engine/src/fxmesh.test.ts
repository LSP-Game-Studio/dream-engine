import { describe, expect, it } from 'vitest';
import { FX_MESH_INSTANCE_FLOATS } from './fxshaders';
import { FX_MESH_SHAPES, FX_MESH_VERTEX_FLOATS, FxMeshSystem, buildFxMeshes, sampleCurve } from './fxmesh';

const at = (d: Float32Array, i: number, k: number): number => d[i * FX_MESH_INSTANCE_FLOATS + k]!;

describe('特效网格的形状', () => {
  const m = buildFxMeshes();
  it('每种形状一段索引，首尾相接，都指向存在的顶点', () => {
    expect(m.ranges).toHaveLength(FX_MESH_SHAPES.length);
    let end = 0;
    for (const r of m.ranges) {
      expect(r.start).toBe(end);
      expect(r.count % 3).toBe(0);
      end += r.count;
    }
    expect(end).toBe(m.indices.length);
    expect(Math.max(...m.indices)).toBe(m.vertices.length / FX_MESH_VERTEX_FLOATS - 1);
  });
  it('没有坏数，法线是单位长，uv 在 0–1', () => {
    for (let i = 0; i < m.vertices.length; i += FX_MESH_VERTEX_FLOATS) {
      const v = m.vertices.subarray(i, i + FX_MESH_VERTEX_FLOATS);
      expect(v.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(v[3]!, v[4]!, v[5]!)).toBeCloseTo(1, 4);
      expect(Math.min(v[6]!, v[7]!)).toBeGreaterThanOrEqual(0);
      expect(Math.max(v[6]!, v[7]!)).toBeLessThanOrEqual(1);
    }
  });
  it('月牙朝 +z，两头收尖', () => {
    const r = m.ranges[FX_MESH_SHAPES.indexOf('crescent')]!;
    const verts = [...new Set(m.indices.subarray(r.start, r.start + r.count))].map((i) => m.vertices.subarray(i * FX_MESH_VERTEX_FLOATS, (i + 1) * FX_MESH_VERTEX_FLOATS));
    expect(Math.max(...verts.map((v) => v[2]!))).toBeCloseTo(1, 4);
    const tip = verts.filter((v) => v[6] === 0).map((v) => Math.hypot(v[0]!, v[2]!));
    for (const x of tip) expect(x).toBeCloseTo(1, 4);
  });
});

describe('特效网格的一生', () => {
  it('曲线等间隔插值', () => {
    expect(sampleCurve([0, 1, 0], 0.25)).toBeCloseTo(0.5);
    expect(sampleCurve([0, 1, 0], 0.5)).toBe(1);
    expect(sampleCurve([2], 0.7)).toBe(2);
    expect(sampleCurve([0, 1], 9)).toBe(1);
  });
  it('按形状排成连着的几段', () => {
    const s = new FxMeshSystem();
    for (const mesh of ['ring', 'sphere', 'ring', 'cone'] as const) s.add({ mesh, position: [0, 0, 0], color: [1, 1, 1] });
    const b = s.build();
    expect(b.count).toBe(4);
    expect(b.batches.filter((x) => x.count > 0).map((x) => [FX_MESH_SHAPES[x.shape], x.first, x.count])).toEqual([['sphere', 0, 1], ['cone', 1, 1], ['ring', 2, 2]]);
  });
  it('大小、侵蚀、不透明度随寿命走，到点没了', () => {
    const s = new FxMeshSystem();
    s.add({ mesh: 'ring', position: [1, 2, 3], scale: 1, scaleEnd: 3, ease: 'linear', erode: [0, 1], fadeIn: 0, fadeOut: 0.5, life: 2, color: [1, 0, 0], colorEnd: [0, 0, 1], velocity: [1, 0, 0] });
    s.update(1.5);
    const { data, count } = s.build();
    expect(count).toBe(1);
    expect(at(data, 0, 0)).toBeCloseTo(2.5);
    expect(at(data, 0, 3)).toBeCloseTo(2.5);
    expect(at(data, 0, 12)).toBeCloseTo(0.25);
    expect(at(data, 0, 15)).toBeCloseTo(0.5);
    expect(at(data, 0, 22)).toBeCloseTo(0.75);
    s.update(0.6);
    expect(s.count).toBe(0);
  });
  it('常驻的不会自己没，fadeOut 之后淡掉', () => {
    const s = new FxMeshSystem();
    const m = s.add({ mesh: 'hemisphere', position: [0, 0, 0], color: [1, 1, 1] });
    s.update(100);
    expect(at(s.build().data, 0, 15)).toBe(1);
    m.fadeOut(1);
    s.update(0.5);
    expect(at(s.build().data, 0, 15)).toBeCloseTo(0.5);
    s.update(0.6);
    expect(s.count).toBe(0);
  });
  it('yaw 把前方（+z）转到 atan2(dx, dz)', () => {
    const s = new FxMeshSystem();
    s.add({ mesh: 'crescent', position: [0, 0, 0], yaw: Math.PI / 2, color: [1, 1, 1] });
    const { data } = s.build();
    expect(at(data, 0, 8)).toBeCloseTo(1);
    expect(at(data, 0, 10)).toBeCloseTo(0);
  });
  it('满了先丢一次性的，常驻的留着', () => {
    const s = new FxMeshSystem();
    const keep = s.add({ mesh: 'ring', position: [0, 0, 0], color: [1, 1, 1] });
    for (let i = 0; i < s.max + 5; i++) s.add({ mesh: 'ring', position: [0, 0, 0], color: [1, 1, 1], life: 9 });
    expect(s.count).toBe(s.max);
    keep.remove();
    s.update(0);
    expect(s.count).toBe(s.max - 1);
  });
});
