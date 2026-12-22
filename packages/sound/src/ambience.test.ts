import { describe, expect, it } from 'vitest';

import { type Env, mixOf } from './ambience';

const base: Env = { hour: 11, weather: 'clear', festival: false, town: 1, trees: 0.3, water: 0, people: 20, indoors: 0, height: 1.6 };
const at = (o: Partial<Env>) => mixOf({ ...base, ...o });
describe('环境声：什么时候该有什么', () => {
  it('白天有鸟没虫，夜里有虫没鸟，下雪都没有', () => {
    expect(at({}).birds).toBeGreaterThan(0.1);
    expect(at({}).insects).toBeLessThan(0.01);
    expect(at({ hour: 23, town: 0 }).insects).toBeGreaterThan(0.3);
    expect(at({ hour: 23 }).birds).toBeLessThan(0.01);
    expect(at({ hour: 23, weather: 'snow' }).insects).toBe(0);
  });
  it('人多才有人声，水边才有水声，下雨才有雨声，进了屋雨声小', () => {
    expect(at({ people: 0 }).crowd).toBe(0);
    expect(at({ people: 60 }).crowd).toBeGreaterThan(at({ people: 8 }).crowd);
    expect(at({}).water).toBe(0);
    expect(at({ water: 1 }).water).toBeGreaterThan(0.5);
    expect(at({}).rain).toBe(0);
    expect(at({ weather: 'rain', indoors: 1 }).rain).toBeLessThan(at({ weather: 'rain' }).rain);
  });
  it('飞到高处只剩风', () => {
    const m = at({ height: 200, people: 60, water: 1 });
    expect(m.crowd + m.birds + m.water).toBeLessThan(0.01);
    expect(m.wind).toBeGreaterThan(at({}).wind);
  });
  it('音乐跟着场合换；哪一样都不超过 1', () => {
    expect(at({}).music).toBe('day');
    expect(at({ town: 0 }).music).toBe('wild');
    expect(at({ hour: 21, festival: true }).music).toBe('festival');
    expect(at({ hour: 21 }).music).toBe('night');
    expect(at({ weather: 'rain' }).music).toBe('rain');
    for (let h = 0; h < 24; h++) for (const weather of ['clear', 'rain', 'snow', 'fog']) for (const v of Object.values(at({ hour: h, weather, trees: 1, water: 1, people: 99, height: h * 9 }))) if (typeof v === 'number') {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});
