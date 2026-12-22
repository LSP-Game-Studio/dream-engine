import type { Vec3 } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { PointLightSystem } from './lights';
import { POINT_FACES, pointDepth, pointFaceMatrix } from './pointshadow';

const all = (): boolean => true;
const apply = (m: Float32Array, p: Vec3): number[] => [0, 1, 2, 3].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!);

describe('点光投影的取景', () => {
  it('六个面都不镜像（右 × 上 = 背对镜头的方向），朝哪面的点落在那面正中', () => {
    for (let i = 0; i < 6; i++) {
      const { f, r, u } = POINT_FACES[i]!;
      const cross = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]];
      expect(cross.map((v) => v + 0)).toEqual(f.map((v) => -v + 0));
      const m = pointFaceMatrix(new Float32Array(16), [1, 2, 3], i, 0.3, 8, 1);
      const c = apply(m, [1 + f[0] * 2, 2 + f[1] * 2, 3 + f[2] * 2]);
      expect(c[0]! / c[3]!).toBeCloseTo(0);
      expect(c[1]! / c[3]!).toBeCloseTo(0);
      const [a, b] = pointDepth(0.3, 8);
      expect(c[2]! / c[3]!).toBeCloseTo(a + b / 2, 5);
      expect(c[3]).toBeCloseTo(2);
    }
  });
  it('深度 near 处 0，far 处 1', () => {
    const [a, b] = pointDepth(0.3, 8);
    expect(a + b / 0.3).toBeCloseTo(0);
    expect(a + b / 8).toBeCloseTo(1);
  });
});

describe('挑哪几盏投影', () => {
  const lamp = (x: number, intensity = 1, o = {}) => ({ position: [x, 1, 0] as Vec3, color: [1, 1, 1] as Vec3, intensity, radius: 6, ...o });
  const slotsOf = (s: PointLightSystem) => s.slots.map((e) => e.light?.x ?? null);

  it('缺省不投影；包里的第八个数是名额 + 1', () => {
    const s = new PointLightSystem();
    s.add(lamp(0));
    expect(s.selectShadows([0, 0, 0], all)).toBe(0);
    const out = new Float32Array(16);
    s.pack([0, 0, 0], out, 0);
    expect(out[7]).toBe(0);
    s.shadows.count = 1;
    expect(s.selectShadows([0, 0, 0], all)).toBe(1);
    s.pack([0, 0, 0], out, 0);
    expect(out[7]).toBe(1);
  });
  it('近的亮的先；头一帧直接有影子；shadow: false 和镜头外的不要', () => {
    const s = new PointLightSystem();
    s.shadows.count = 2;
    s.add(lamp(20));
    s.add(lamp(1));
    s.add(lamp(2));
    s.add(lamp(0, 9, { shadow: false }));
    expect(s.selectShadows([0, 0, 0], all)).toBe(2);
    expect(slotsOf(s)).toEqual([1, 2, null, null]);
    expect(s.slots[0]!.weight).toBe(1);
    s.update(1);
    s.selectShadows([0, 0, 0], (x) => x !== 1);
    s.update(1);
    s.selectShadows([0, 0, 0], (x) => x !== 1);
    expect(slotsOf(s)).toContain(20);
    expect(slotsOf(s)).not.toContain(1);
  });
  it('差不多的两盏不来回换；真要换时旧的先淡出，新的再淡入', () => {
    const s = new PointLightSystem();
    s.shadows.count = 1;
    s.add(lamp(0));
    s.add(lamp(4));
    s.update(1);
    s.selectShadows([1.9, 1, 0], all);
    expect(slotsOf(s)[0]).toBe(0);
    s.selectShadows([2.1, 1, 0], all);
    expect(slotsOf(s)[0]).toBe(0);
    s.update(0.1);
    s.selectShadows([4, 1, 0], all);
    expect(slotsOf(s)[0]).toBe(0);
    expect(s.slots[0]!.weight).toBeCloseTo(0.5);
    s.update(0.11);
    s.selectShadows([4, 1, 0], all);
    expect(slotsOf(s)[0]).toBe(4);
    expect(s.slots[0]!.weight).toBeLessThan(1);
    s.update(0.3);
    s.selectShadows([4, 1, 0], all);
    expect(s.slots[0]!.weight).toBe(1);
  });
  it('刚亮的闪光有空名额就直接有影子；灭了让出来；关掉全清', () => {
    const s = new PointLightSystem();
    s.shadows.count = 2;
    s.add(lamp(0));
    s.selectShadows([0, 0, 0], all);
    s.update(1);
    s.flash({ ...lamp(1, 5), life: 0.2 });
    s.selectShadows([0, 0, 0], all);
    expect(slotsOf(s)).toEqual([0, 1, null, null]);
    expect(s.slots[1]!.weight).toBe(1);
    s.update(0.3);
    expect(s.selectShadows([0, 0, 0], all)).toBe(1);
    s.shadows.count = 0;
    expect(s.selectShadows([0, 0, 0], all)).toBe(0);
    expect(slotsOf(s)).toEqual([null, null, null, null]);
  });
});
