import { describe, expect, it } from 'vitest';

import { later } from './later';
import { LOOPS, LOOP_RATE, type Loop, hallWave, loopWave, pluckWave } from './waves';

describe('声音的波形', () => {
  it('循环的环境声：长短对、最响处是 1、首尾接得上、每次一样', () => {
    for (const k of Object.keys(LOOPS) as Loop[]) {
      const d = loopWave(k);
      expect(d.length).toBe(Math.floor(LOOP_RATE * LOOPS[k].seconds));
      let peak = 0, step = 0;
      for (let i = 0; i < d.length; i++) {
        peak = Math.max(peak, Math.abs(d[i]!));
        if (i) step = Math.max(step, Math.abs(d[i]! - d[i - 1]!));
      }
      expect(peak).toBeCloseTo(1, 5);
      expect(Math.abs(d[0]! - d[d.length - 1]!)).toBeLessThanOrEqual(step);
    }
    expect(loopWave('water')).toEqual(loopWave('water'));
  });
  it('拨弦：周期就是那个音高，越往后越轻', () => {
    const rate = 48000, d = pluckWave(rate, 57, 'qin'), period = rate / 220; // A3 = 220 赫兹
    const alike = (lag: number): number => { let s = 0; for (let i = 6000; i < 16000; i++) s += d[i]! * d[i + lag]!; return s; };
    let best = 0;
    for (let lag = Math.floor(period * 0.7); lag < period * 1.4; lag++) if (alike(lag) > alike(best || Math.floor(period * 0.7))) best = lag;
    expect(Math.abs(best - period)).toBeLessThan(1.5);
    const loud = (from: number): number => { let s = 0; for (let i = from; i < from + 4800; i++) s += d[i]! ** 2; return s; };
    expect(loud(180000)).toBeLessThan(loud(2400) / 4);
  });
  it('没有后台线程时当场算，结果和直接算的一样', async () => {
    expect((await later({ what: 'loop', loop: 'rain' }))[0]).toEqual(loopWave('rain'));
    const hall = await later({ what: 'hall', rate: 8000, seconds: 0.5 });
    expect(hall).toEqual([hallWave(8000, 0.5, 0), hallWave(8000, 0.5, 1)]);
  });
});
