import { describe, expect, it } from 'vitest';

import { bladeChunk } from './blades';
import { WEATHERS, daylight } from './daylight';
import { MEADOW } from './grass';
import { fbm } from './noise';
import { PLAIN_TREES, farCards, farTree, plainTone } from './trees';
import { tuftPixels } from './tuft';

const ring = { radius: 20, chunk: 4, density: 40, half: 0.01, segments: 2 };
const lum = (c: readonly number[]): number => c[0]! * 0.2126 + c[1]! * 0.7152 + c[2]! * 0.0722;

describe('天光', () => {
  it('正午最亮，日落偏红，夜里主光换成月亮', () => {
    const noon = daylight({ hour: 12, weather: 'clear' }), dusk = daylight({ hour: 17.6, weather: 'clear' }), night = daylight({ hour: 0, weather: 'clear' });
    expect(lum(noon.color)).toBeGreaterThan(lum(dusk.color));
    expect(dusk.color[0] / dusk.color[2]).toBeGreaterThan(noon.color[0] / noon.color[2] + 0.5);
    expect(lum(night.color)).toBeLessThan(0.05 * lum(noon.color));
    expect(night.direction).toEqual(night.moon);
    expect(noon.stars).toBe(0);
    expect(night.stars).toBeGreaterThan(0.9);
  });
  it('二十四小时、五种天气都算得出正常的数，前后十分钟不跳', () => {
    for (const weather of WEATHERS) {
      let last = daylight({ hour: 0, weather });
      for (let h = 0; h <= 24; h += 1 / 6) {
        const d = daylight({ hour: h, weather });
        for (const v of [...d.color, ...d.ambientSky, ...d.ambientGround, ...d.fog.color, d.exposure, d.fog.opacity]) {
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
        }
        expect(Math.hypot(...d.direction)).toBeCloseTo(1, 5);
        expect(Math.abs(d.exposure - last.exposure)).toBeLessThan(0.4);
        last = d;
      }
    }
  });
  it('阴天比晴天暗，雾天看不远，树冠底下天光少', () => {
    expect(lum(daylight({ hour: 12, weather: 'cloudy' }).color)).toBeLessThan(lum(daylight({ hour: 12, weather: 'clear' }).color) * 0.5);
    expect(daylight({ hour: 12, weather: 'fog' }).fog.end).toBeLessThan(1000);
    expect(lum(daylight({ hour: 12, weather: 'clear', canopy: 1 }).ambientSky)).toBeLessThan(lum(daylight({ hour: 12, weather: 'clear' }).ambientSky));
  });
});

describe('草叶', () => {
  const looks = MEADOW.map((k) => k.blade), under = MEADOW.map((k) => k.under);
  const make = (at: (x: number, z: number) => { kind: number; dense: number }, cover = () => true) => bladeChunk(1, 2, ring, looks, under, at, (x, z) => x * 0.1 + z * 0.05, cover);
  it('根落在地面上；同样的地方两次一样', () => {
    const a = make(() => ({ kind: 0, dense: 1 }))!, b = make(() => ({ kind: 0, dense: 1 }))!;
    expect(a.positions.length).toBeGreaterThan(300);
    expect(a.positions).toEqual(b.positions);
    let low = 1e9;
    for (let i = 0; i < a.positions.length; i += 3) low = Math.min(low, a.positions[i + 1]! - (a.positions[i]! * 0.1 + a.positions[i + 2]! * 0.05));
    expect(low).toBeGreaterThan(-0.12);
    expect(low).toBeLessThan(0.05);
  });
  it('不长的地方、盖不住的地方是 null', () => {
    expect(make(() => ({ kind: -1, dense: 0 }))).toBeNull();
    expect(make(() => ({ kind: 0, dense: 1 }), () => false)).toBeNull();
  });
  it('现画的草片：透明和不透明都有，边上不漏白', () => {
    const p = tuftPixels(64);
    let solid = 0;
    for (let i = 0; i < 64 * 64; i++) if (p[i * 4 + 3]! > 0) solid++;
    expect(solid / 4096).toBeGreaterThan(0.1);
    expect(solid / 4096).toBeLessThan(0.8);
    expect(p[0]! + p[1]! + p[2]!).toBeLessThan(600);
  });
});

describe('远景树', () => {
  it('三种形状都在 9 米以内、下标不越界；段落接得上', () => {
    for (const sp of Object.values(PLAIN_TREES)) {
      const m = farTree(sp.far, sp.tint, 7919);
      const n = m.positions.length / 3;
      expect(Math.max(...m.indices)).toBeLessThan(n);
      let top = 0;
      for (let i = 1; i < m.positions.length; i += 3) top = Math.max(top, m.positions[i]!);
      expect(top).toBeGreaterThan(5);
      expect(top).toBeLessThan(10);
      expect(m.submeshes.reduce((a, s) => a + s.count, 0)).toBe(m.indices.length);
    }
  });
  it('烘好的远景：高度按 tall 归一', () => {
    const m = farCards('x', { texture: null as never, views: 4, span: 10, top: 8 }, 4);
    expect(m.positions.length / 3).toBe(16);
    expect(m.bounds.max[1]).toBeCloseTo(5, 5);
  });
  it('个体色按位置定，浮动不离谱', () => {
    expect(plainTone({ x: 3, z: 4 })).toEqual(plainTone({ x: 3, z: 4 }));
    for (let i = 0; i < 50; i++) for (const c of plainTone({ x: i * 7.3, z: -i * 3.1 })) { expect(c).toBeGreaterThan(0.7); expect(c).toBeLessThan(1.35); }
  });
});

it('噪声在 0..1、连续', () => {
  for (let i = 0; i < 200; i++) {
    const v = fbm(i * 0.37 - 20, i * 0.11);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(1);
    expect(Math.abs(fbm(i * 0.37 - 20 + 0.001, i * 0.11) - v)).toBeLessThan(0.02);
  }
});
