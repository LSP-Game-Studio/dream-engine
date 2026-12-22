// 动作回归：支撑脚在世界空间不滑，双手握点逐帧共轴，收招减速到戒备。
import type { Vec3 } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { measureArm } from '../anatomy';
import { cross, dot, length, matPosition, sub } from '../math';
import { computeWorldMatrices, createPose, sampleClip, socketMatrix } from '../pose';
import { buildHumanoid, defaultProportions } from '../skeleton';
import { fistCombo1, fistCombo2, fistCombo3 } from './fist';
import { heavyChop, heavySweep, idleHeavy, runHeavy } from './heavy';
import { run, RUN_METRES_PER_CYCLE } from './locomotion';
import { palmStrike } from './misc';
import { idleStaff, staffCombo1, staffCombo2, staffCombo3, staffWhirl } from './staff';
import { charge, swordCombo1, swordCombo2, swordCombo3 } from './sword';

describe.each([1.5, 1.75, 1.95])('身高 %s 米', (height) => {
  const rig = buildHumanoid(defaultProportions(height));
  const pose = createPose(rig.skeleton);

  it('跑步按固定步长推进，提踵时前脚掌留在原地', () => {
    const builder = run(rig, 'run', false);
    const clip = builder.build();
    expect(clip.duration).toBe(0.6);
    expect(clip.markers).toEqual([{ name: 'foot_r', time: 0 }, { name: 'foot_l', time: 0.3 }]);
    expect(builder.report.maxLegOver).toBeLessThan(0.001);
    for (const side of ['r', 'l'] as const) {
      const z = [];
      // 脚尖已经放平，到最短的支撑段结束前。
      for (let i = 6; i <= 13; i++) {
        const phase = i / 72 + (side === 'r' ? 0 : 0.5);
        sampleClip(rig.skeleton, clip, phase * clip.duration, pose);
        const world = computeWorldMatrices(rig.skeleton, pose);
        const toe = matPosition(world, rig.index[`toe_${side}`] * 16);
        z.push(toe[2] + phase * RUN_METRES_PER_CYCLE);
      }
      expect(Math.max(...z) - Math.min(...z)).toBeLessThan(0.002);
    }
  });

  it('双手握柄时挂点共轴，两手保持顺序，肘不侧折', () => {
    for (const build of [idleStaff, staffCombo1, staffCombo2, staffCombo3, staffWhirl, idleHeavy, runHeavy, heavyChop, heavySweep]) {
      const clip = build(rig).build();
      let order = 0;
      for (const t of clip.tracks[0]!.r!.times) {
        sampleClip(rig.skeleton, clip, t, pose);
        const world = computeWorldMatrices(rig.skeleton, pose);
        const l = socketMatrix(rig.skeleton, world, 'weapon_l');
        const r = socketMatrix(rig.skeleton, world, 'weapon_r');
        const axis: Vec3 = [r[4]!, r[5]!, r[6]!];
        const gap = sub(matPosition(l, 0), matPosition(r, 0));
        const label = `${clip.name} @ ${t}`;
        order ||= Math.sign(dot(gap, axis));
        expect(dot(gap, axis) * order, label).toBeGreaterThan(0.1);
        expect(length(cross(gap, axis)), label).toBeLessThan(0.001);
        expect(dot([l[4]!, l[5]!, l[6]!], axis), label).toBeGreaterThan(0.999);
        expect(Math.abs(measureArm(rig, pose, 'l').elbow.offPlane), label).toBeLessThan(6);
      }
    }
  });
});

it('蓄力保持段首尾姿势一致，命中时间不变', () => {
  const rig = buildHumanoid();
  for (const [build, hit] of [[charge, 0.98], [heavySweep, 1.04]] as const) {
    const clip = build(rig).build();
    const time = (name: string) => clip.markers.find((m) => m.name === name)!.time;
    expect(time('hit')).toBeCloseTo(hit, 6);
    const at = (name: string) => sampleClip(rig.skeleton, clip, time(name), createPose(rig.skeleton));
    const start = at('hold_start');
    const end = at('hold_end');
    for (const field of ['t', 'r'] as const) {
      const delta = start[field].map((v, i) => Math.abs(v - end[field][i]!));
      expect(Math.max(...delta), clip.name).toBeLessThan(1e-5);
    }
  }
});

it('拳掌和剑招回到戒备时，最后一帧肘腕都已减速', () => {
  const rig = buildHumanoid();
  const pose = createPose(rig.skeleton);
  for (const build of [swordCombo1, swordCombo2, swordCombo3, fistCombo1, fistCombo2, fistCombo3, palmStrike]) {
    const clip = build(rig).build();
    for (const joint of ['lowerarm_l', 'lowerarm_r', 'hand_l', 'hand_r'] as const) {
      const at = (frames: number) => {
        sampleClip(rig.skeleton, clip, clip.duration - frames / 60, pose);
        return matPosition(computeWorldMatrices(rig.skeleton, pose), rig.index[joint] * 16);
      };
      const end = at(0);
      const prev = at(1);
      expect(length(sub(end, prev)), `${clip.name} ${joint}`).toBeLessThan(length(sub(prev, at(2))));
    }
  }
});
