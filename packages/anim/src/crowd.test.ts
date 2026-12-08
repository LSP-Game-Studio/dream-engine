import { describe, expect, it } from 'vitest';
import { PhaseBank } from './crowd';
import { run } from './moves/locomotion';
import { ClipPlayer } from './player';
import { buildHumanoid } from './skeleton';

const rig = buildHumanoid();
const clip = run(rig, 'run', false).build();

describe('人群的共享姿势', () => {
  it('每一档等于单个播放器在"时间 + 档的超前量"上的蒙皮矩阵', () => {
    const bank = new PhaseBank(rig.skeleton, clip, 8);
    expect(bank.data.length).toBe(8 * rig.skeleton.joints.length * 16);
    bank.update(1.234);
    for (const i of [0, 3, 7]) {
      const player = new ClipPlayer(rig);
      player.springsEnabled = false;
      player.play(clip, { fade: 0, time: 1.234 + bank.offsetOf(i) });
      const want = player.update(0);
      const got = bank.palette(i);
      for (let k = 0; k < want.length; k++) expect(got[k]).toBeCloseTo(want[k]!, 5);
    }
  });

  it('档与档的姿势不同；视图跟着 update 变', () => {
    const bank = new PhaseBank(rig.skeleton, clip, 4);
    const a = bank.palette(0);
    bank.update(0.1);
    const before = Array.from(a);
    bank.update(0.2);
    expect(Array.from(bank.palette(0))).not.toEqual(before);
    expect(Array.from(bank.palette(1))).not.toEqual(Array.from(bank.palette(0)));
  });

  it('相位落到最近的档，按周期折回', () => {
    const bank = new PhaseBank(rig.skeleton, clip, 16);
    const d = clip.duration;
    expect(bank.bucketOf(0)).toBe(0);
    expect(bank.bucketOf(bank.offsetOf(5))).toBe(5);
    expect(bank.bucketOf(bank.offsetOf(5) + 0.2 * (d / 16))).toBe(5);
    expect(bank.bucketOf(-bank.offsetOf(1))).toBe(15);
    expect(bank.bucketOf(d * 3 + bank.offsetOf(2))).toBe(2);
    expect(bank.bucketOf(d * 0.999)).toBe(0);
  });

  it('档数不合法时报错', () => {
    expect(() => new PhaseBank(rig.skeleton, clip, 0)).toThrow();
  });
});
