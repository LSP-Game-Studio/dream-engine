import { describe, expect, it } from 'vitest';
import { AfterImageSystem, packFlat, packFxColor, unpackFlat, unpackFxColor, type AfterImageHost } from './flat';
import { FLAT_COLOR_RANGE, FX_COLOR_RANGE } from './shaders';

describe('packFxColor', () => {
  it('16 位装得下，null 是 0，全黑也不当成没有', () => {
    expect(packFxColor(null)).toBe(0);
    expect(unpackFxColor(0)).toBeNull();
    expect(unpackFxColor(packFxColor([0, 0, 0]))).toEqual([0, 0, 0]);
    expect(packFxColor([99, 99, 99])).toBe(0xffff);
    const c = unpackFxColor(packFxColor([4, 0.6, 0.1]))!;
    for (const [i, v] of [4, 0.6, 0.1].entries()) expect(Math.abs(c[i]! - v)).toBeLessThan((2 * Math.sqrt(v * FX_COLOR_RANGE)) / 31);
  });
});

describe('packFlat', () => {
  it('颜色和不透明度打包成一个 u32，解回来误差在一档以内', () => {
    for (const [c, a] of [
      [[0.5, 0.02, 0.02], 0.5],
      [[0, 0, 0], 1],
      [[1, 1, 1], 0.25],
      [[2.4, 1.7, 0.6], 0.8],
    ] as [[number, number, number], number][]) {
      const packed = packFlat(c, a);
      expect(Number.isInteger(packed)).toBe(true);
      expect(packed).toBeGreaterThanOrEqual(0);
      expect(packed).toBeLessThanOrEqual(0xffffffff);
      const u = unpackFlat(packed);
      for (let i = 0; i < 3; i++) {
        // 开方编码：一档的宽度是 2·√(v·量程) / 255 上下
        const step = (2 * Math.sqrt(Math.max(c[i]!, 0.01) * FLAT_COLOR_RANGE)) / 255 + 1e-3;
        expect(Math.abs(u[i]! - c[i]!)).toBeLessThan(step);
      }
      expect(u[3]).toBeCloseTo(a, 2);
    }
  });

  it('颜色超过量程就截断；负数当 0', () => {
    const u = unpackFlat(packFlat([9, -1, FLAT_COLOR_RANGE], 1));
    expect(u[0]).toBeCloseTo(FLAT_COLOR_RANGE, 5);
    expect(u[1]).toBe(0);
    expect(u[2]).toBeCloseTo(FLAT_COLOR_RANGE, 5);
  });

  it('不透明度 0 或负数 = 0（取消）；很小的正数不会被量化成 0；超过 1 截断', () => {
    expect(packFlat([1, 1, 1], 0) >>> 24).toBe(0);
    expect(packFlat([1, 1, 1], -1) >>> 24).toBe(0);
    expect(packFlat([1, 1, 1], 0.001) >>> 24).toBe(1);
    expect(packFlat([1, 1, 1], 5) >>> 24).toBe(255);
  });
});

interface FakeGhost {
  id: number;
  source: string;
  color: [number, number, number];
  opacity: number;
  released: boolean;
}

function fakeHost(): { host: AfterImageHost<string, FakeGhost>; made: FakeGhost[] } {
  const made: FakeGhost[] = [];
  const host: AfterImageHost<string, FakeGhost> = {
    clone(source) {
      if (source === 'gone') return null;
      const g: FakeGhost = { id: made.length, source, color: [0, 0, 0], opacity: -1, released: false };
      made.push(g);
      return g;
    },
    paint(ghost, color, opacity) {
      ghost.color = [color[0], color[1], color[2]];
      ghost.opacity = opacity;
    },
    release(ghost) {
      ghost.released = true;
    },
  };
  return { host, made };
}

describe('AfterImageSystem', () => {
  it('定格一份、涂上颜色，按寿命线性淡出，到寿命自己消失', () => {
    const { host, made } = fakeHost();
    const sys = new AfterImageSystem(host, 8);
    sys.spawn('hero', { color: [0.9, 0.95, 1], opacity: 0.6, life: 0.4 });
    expect(sys.count).toBe(1);
    expect(made[0]!.opacity).toBeCloseTo(0.6, 6);
    expect(made[0]!.color).toEqual([0.9, 0.95, 1]);
    sys.update(0.1);
    expect(made[0]!.opacity).toBeCloseTo(0.45, 6);
    sys.update(0.2);
    expect(made[0]!.opacity).toBeCloseTo(0.15, 6);
    expect(made[0]!.released).toBe(false);
    sys.update(0.11);
    expect(made[0]!.released).toBe(true);
    expect(sys.count).toBe(0);
  });

  it('超过上限丢最旧的', () => {
    const { host, made } = fakeHost();
    const sys = new AfterImageSystem(host, 3);
    for (let i = 0; i < 5; i++) sys.spawn(`s${i}`, { color: [1, 1, 1], opacity: 0.5, life: 1 });
    expect(sys.count).toBe(3);
    expect(made.map((g) => g.released)).toEqual([true, true, false, false, false]);
  });

  it('源实例已经没了、不透明度或寿命不是正数：不建', () => {
    const { host, made } = fakeHost();
    const sys = new AfterImageSystem(host, 3);
    sys.spawn('gone', { color: [1, 1, 1], opacity: 0.5, life: 1 });
    sys.spawn('a', { color: [1, 1, 1], opacity: 0, life: 1 });
    sys.spawn('a', { color: [1, 1, 1], opacity: 0.5, life: 0 });
    expect(sys.count).toBe(0);
    expect(made.length).toBe(0);
  });

  it('时间不走（暂停、冻结）时不淡出；clear 全部放掉', () => {
    const { host, made } = fakeHost();
    const sys = new AfterImageSystem(host, 4);
    sys.spawn('a', { color: [1, 1, 1], opacity: 0.8, life: 0.2 });
    sys.spawn('b', { color: [1, 1, 1], opacity: 0.8, life: 0.2 });
    sys.update(0);
    expect(made[0]!.opacity).toBeCloseTo(0.8, 6);
    sys.clear();
    expect(sys.count).toBe(0);
    expect(made.every((g) => g.released)).toBe(true);
  });

  it('上限缺省不少于 24', () => {
    expect(new AfterImageSystem(fakeHost().host).max).toBeGreaterThanOrEqual(24);
  });

  it('调用方之后改了传进来的颜色数组，不影响已经定格的残影', () => {
    const { host, made } = fakeHost();
    const sys = new AfterImageSystem(host, 4);
    const color: [number, number, number] = [1, 0, 0];
    sys.spawn('a', { color, opacity: 0.8, life: 1 });
    color[0] = 0;
    sys.update(0.1);
    expect(made[0]!.color).toEqual([1, 0, 0]);
  });
});
