import { describe, expect, it } from 'vitest';

import { SCALE, compose, type Mood } from './music';

describe('背景音乐的谱', () => {
  const moods: Mood[] = ['day', 'night', 'wild', 'festival', 'rain'];
  it('旋律全在五声音阶上，时间往前走，音不断不挤', () => {
    for (const mood of moods) for (let seed = 1; seed < 40; seed++) {
      const { notes, seconds } = compose(mood, seed);
      const tune = notes.filter((n) => n.voice === 'qin' || n.voice === 'pipa' || n.voice === 'xiao');
      const root = { day: 62, night: 57, wild: 60, rain: 55, festival: 62 }[mood];
      for (const n of tune) expect(SCALE).toContain((((n.pitch - root) % 12) + 12) % 12);
      for (const n of notes) {
        expect(n.t).toBeGreaterThanOrEqual(0);
        expect(n.t).toBeLessThan(seconds);
        expect(n.pitch).toBeGreaterThan(24);
        expect(n.pitch).toBeLessThan(100);
      }
      for (let i = 1; i < notes.length; i++) expect(notes[i]!.t).toBeGreaterThanOrEqual(notes[i - 1]!.t);
    }
  });
  it('一段收在宫音上；换个种子不是同一段', () => {
    const end = (seed: number) => compose('day', seed).notes.filter((n) => n.voice === 'qin' && n.vel > 0.5 && n.pitch >= 60).at(-1)!.pitch;
    for (let s = 1; s < 10; s++) expect((end(s) - 62) % 12).toBe(0);
    expect(JSON.stringify(compose('day', 1))).not.toBe(JSON.stringify(compose('day', 2)));
  });
});
