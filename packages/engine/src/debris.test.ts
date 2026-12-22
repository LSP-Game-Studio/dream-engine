import type { Vec3 } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { DEBRIS_KINDS, DEBRIS_VARIANTS, DebrisSystem, debrisMesh } from './debris';
import type { Mesh } from './mesh';

const mesh = { bounds: { min: [-0.5, -0.05, -0.1], max: [0.5, 0.05, 0.1] }, parts: [{}] } as unknown as Mesh;
function world(ground = (_x: number, _z: number): number => 0) {
  const live = new Set<{ m: Float32Array; writes: number }>();
  const sys = new DebrisSystem({
    builtin: () => [mesh],
    ground,
    spawn: () => {
      const e = { m: new Float32Array(16), writes: 0 };
      live.add(e);
      return { setMatrix: (m) => { e.m.set(m); e.writes++; }, remove: () => void live.delete(e) };
    },
  });
  return { sys, live };
}
const run = (s: DebrisSystem, seconds: number, each?: () => void): void => {
  for (let i = 0; i < seconds * 60; i++) { s.update(1 / 60); each?.(); }
};

describe('网格碎块', () => {
  it('自带的网格：封得住、法线单位长、长边一米', () => {
    for (const kind of DEBRIS_KINDS) for (let v = 0; v < DEBRIS_VARIANTS; v++) {
      const m = debrisMesh(kind, v);
      expect(m.positions.every(Number.isFinite)).toBe(true);
      expect(m.colors!.length / 4).toBe(m.positions.length / 3);
      for (let i = 0; i < m.normals.length; i += 3) expect(Math.hypot(m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!)).toBeCloseTo(1, 3);
      expect(Math.max(m.bounds.max[0], m.bounds.max[1], m.bounds.max[2])).toBeCloseTo(0.5, 4);
      expect(m.positions.length / 9).toBeLessThan(200);
    }
  });
  it('不穿地；停稳后躺平、贴着地；之后沉下去没掉', () => {
    const { sys, live } = world();
    sys.burst({ mesh, position: [0, 1, 0], count: 40, rest: 9, sink: 0.5 });
    run(sys, 2.5, () => { for (const e of live) expect(e.m[13]!).toBeGreaterThan(-0.01); });
    run(sys, 1);
    const e = [...live][0]!;
    // 最薄的 y 轴朝上，中心离地约半个厚度
    expect(Math.abs(e.m[5]!)).toBeCloseTo(1, 2);
    expect(e.m[13]!).toBeGreaterThan(0.02);
    expect(e.m[13]!).toBeLessThan(0.06);
    run(sys, 14);
    expect(sys.count).toBe(0);
    expect(live.size).toBe(0);
  });
  it('停着的时候不再写矩阵', () => {
    const { sys, live } = world();
    sys.burst({ mesh, position: [0, 0.3, 0], speed: [0.5, 1], rest: 50 });
    run(sys, 3);
    const e = [...live][0]!;
    const before = e.writes;
    run(sys, 1);
    expect(e.writes).toBe(before);
  });
  it('满 512 拿掉最旧的，实例不漏', () => {
    const { sys, live } = world();
    sys.burst({ mesh, position: [0, 1, 0], count: 500 });
    sys.burst({ mesh, position: [0, 1, 0], count: 100 });
    expect(sys.count).toBe(512);
    expect(live.size).toBe(512);
    sys.clear();
    expect(live.size).toBe(0);
  });
  it('ground 函数盖过缺省的地面；高出一截的地方当墙', () => {
    const { sys, live } = world(() => -100);
    sys.ground = (x) => (x > 1 ? 5 : 0.5);
    sys.burst({ mesh, position: [0, 1.5, 0], direction: [1, 0.2, 0], spread: 0, speed: [6, 6], count: 10, rest: 50 });
    run(sys, 4);
    for (const e of live) {
      expect(e.m[12]!).toBeLessThan(1.01);
      expect(e.m[13]!).toBeGreaterThan(0.5);
    }
  });
  it('着地回调带着速度；同一个种子结果一样；一大步拆开走不穿地', () => {
    const go = (): number[] => {
      const { sys, live } = world();
      const hits: [Vec3, number][] = [];
      sys.seed(5);
      sys.burst({ mesh, position: [0, 2, 0], onLand: (p, v) => void hits.push([p, v]) });
      for (let i = 0; i < 20; i++) sys.update(0.1);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]![1]).toBeGreaterThan(3);
      return [...[...live][0]!.m];
    };
    const a = go();
    expect(go()).toEqual(a);
    expect(a[13]!).toBeGreaterThan(0);
  });
});
