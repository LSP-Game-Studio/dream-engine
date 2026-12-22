import { describe, expect, it } from 'vitest';
import { DISTORT_INSTANCE_FLOATS, DISTORT_MAX, DistortSystem } from './distort';

const F = DISTORT_INSTANCE_FLOATS;

describe('屏幕扭曲（DistortSystem）', () => {
  it('加进来、过时间、出实例数据：位置和半径、环宽占几成、强度、进度、起始半径、贴不贴地', () => {
    const d = new DistortSystem();
    expect(d.active).toBe(false);
    d.add({ x: 1, y: 0, z: 2, radius: 4, ring: 1, strength: 0.2, life: 0.5 });
    d.add({ x: 5, y: 1, z: 6, radius: 2, life: 1, flat: false });
    expect(d.count).toBe(2);
    expect(d.active).toBe(true);
    d.update(0.25);
    const b = d.build();
    expect(b.count).toBe(2);
    expect(Array.from(b.data.subarray(0, F))).toEqual([1, 0, 2, 4, 0.25, expect.closeTo(0.2, 6), 0.5, expect.closeTo(0.15, 6), 1, 0, 0, 0]);
    expect(Array.from(b.data.subarray(F, 2 * F))).toEqual([5, 1, 6, 2, 0, expect.closeTo(0.12, 6), 0.25, expect.closeTo(0.15, 6), 0, 0, 0, 0]);
    d.update(0.3);
    expect(d.count).toBe(1);
    d.update(1);
    expect(d.count).toBe(0);
    expect(d.active).toBe(false);
  });

  it('坏的输入不收；环宽夹在 2% 到 100% 之间；整体强度为 0 就是关', () => {
    const d = new DistortSystem();
    d.add({ x: 0, y: 0, z: 0, radius: 0, life: 1 });
    d.add({ x: 0, y: 0, z: 0, radius: 1, life: 0 });
    d.add({ x: Number.NaN, y: 0, z: 0, radius: 1, life: 1 });
    expect(d.count).toBe(0);
    d.add({ x: 0, y: 0, z: 0, radius: 10, ring: 0.01, strength: 9, life: 1 });
    d.add({ x: 0, y: 0, z: 0, radius: 1, ring: 5, life: 1 });
    const b = d.build();
    expect(b.data[4]).toBeCloseTo(0.02);
    expect(b.data[5]).toBe(1);
    expect(b.data[F + 4]).toBe(1);
    d.scale = 0;
    expect(d.active).toBe(false);
    d.clear();
    expect(d.count).toBe(0);
  });

  it('同时最多 DISTORT_MAX 个：多了挤掉最旧的', () => {
    const d = new DistortSystem();
    for (let i = 0; i < DISTORT_MAX + 3; i++) d.add({ x: i, y: 0, z: 0, radius: 1, life: 1 });
    expect(d.count).toBe(DISTORT_MAX);
    expect(d.build().data[0]).toBe(3);
  });
});

describe('热浪', () => {
  it('常驻：不衰减、往上飘，用返回的对象挪和拿掉；满了先挤一次性的', () => {
    const d = new DistortSystem();
    const h = d.add({ x: 0, y: 1, z: 0, radius: 2, noise: 5, rise: 1, height: 2, life: Infinity })!;
    d.update(4);
    h.x = 3;
    const o = d.build().data;
    expect([o[0], o[4], o[6], o[7], o[8], o[9], o[10]]).toEqual([3, 0, 0, 2, 0, 5, 2]);
    for (let i = 0; i < DISTORT_MAX + 3; i++) d.add({ x: i, y: 0, z: 0, radius: 1, life: 1 });
    expect(d.count).toBe(DISTORT_MAX);
    d.update(2);
    expect(d.count).toBe(1);
    h.remove();
    expect(d.active).toBe(false);
  });
});
