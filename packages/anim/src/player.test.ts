import { describe, expect, it } from 'vitest';
import { FIXTURE_HURT_JOINTS as HURT_ADDITIVE_JOINTS, buildFixtureClips } from './moves/fixture';
import { RUN_METRES_PER_CYCLE } from './moves/locomotion';
import { ClipPlayer, sampleBladeTrail } from './player';
import { computeWorldMatrices, createPose, jointPosition, sampleClip } from './pose';
import { buildHumanoid } from './skeleton';
import { markerTime, warpActionTime } from './timewarp';

const rig = buildHumanoid();
const clips = buildFixtureClips(rig);

describe('播放器', () => {
  it('update 给出有限的蒙皮矩阵；静止姿势下是单位阵', () => {
    const player = new ClipPlayer(rig);
    expect(player.palette.length).toBe(rig.skeleton.joints.length * 16);
    expect(player.palette[0]).toBe(1);
    player.play(clips.idle_sword, { fade: 0 });
    const palette = player.update(1 / 60);
    expect(palette).toBe(player.palette);
    for (const v of palette) expect(Number.isFinite(v)).toBe(true);
  });

  it('交叉淡入：切换的瞬间姿势连续，淡入结束后等于新片段', () => {
    const player = new ClipPlayer(rig);
    player.springsEnabled = false;
    player.play(clips.run_sword, { fade: 0 });
    for (let i = 0; i < 20; i++) player.update(1 / 60);
    const before = Array.from(player.pose.r);
    player.play(clips.sword_combo_1, { fade: 0.1 });
    player.update(1e-6);
    for (let k = 0; k < before.length; k++) expect(player.pose.r[k]).toBeCloseTo(before[k]!, 3);
    for (let i = 0; i < 12; i++) player.update(1 / 60);
    const want = sampleClip(rig.skeleton, clips.sword_combo_1, player.time, createPose(rig.skeleton));
    for (let k = 0; k < before.length; k++) expect(player.pose.r[k]).toBeCloseTo(want.r[k]!, 5);
    expect(player.finished).toBe(false);
    for (let i = 0; i < 60; i++) player.update(1 / 60);
    expect(player.finished).toBe(true);
  });

  it('片段时间可以由内核时间换算后从外部给', () => {
    const player = new ClipPlayer(rig);
    player.springsEnabled = false;
    const clip = clips.sword_combo_3;
    player.play(clip, { fade: 0 });
    // 内核：前摇 0.3 秒、判定段 0.1 秒、后摇 0.3 秒；0.35 秒时正好是判定时刻
    player.setTime(warpActionTime(clip, { windup: 0.3, active: 0.1, recovery: 0.3 }, 0.35));
    player.update(1 / 60);
    expect(player.time).toBeCloseTo(markerTime(clip, 'hit')!, 6);
    const tip = player.blade();
    expect(tip[5]).toBeGreaterThan(1.7); // 剑尖刺到身前
    const socket = player.socket('weapon_r');
    expect(Math.hypot(socket[12]! - tip[0]!, socket[13]! - tip[1]!, socket[14]! - tip[2]!)).toBeCloseTo(rig.blade.guard, 4);
  });

  it('跑步速率绑定移速；受击脉冲叠在跑步上、播完自动结束', () => {
    const player = new ClipPlayer(rig);
    player.springsEnabled = false;
    const speed = 6; // 米/秒
    player.play(clips.run_sword, { fade: 0, speed: (speed * clips.run_sword.duration) / RUN_METRES_PER_CYCLE });
    player.update(0.1);
    expect(player.time).toBeCloseTo(0.1 * ((speed * 0.6) / 2.6), 6);
    const neckBefore = jointPosition(player.world, rig.index.neck)[2];
    player.pulse(clips.hurt, { joints: HURT_ADDITIVE_JOINTS });
    player.update(0.07);
    // 同一时刻不带脉冲的姿势
    const plain = computeWorldMatrices(rig.skeleton, sampleClip(rig.skeleton, clips.run_sword, player.time, createPose(rig.skeleton)));
    expect(jointPosition(player.world, rig.index.neck)[2]).toBeLessThan(jointPosition(plain, rig.index.neck)[2] - 0.02);
    expect(jointPosition(player.world, rig.index.foot_l)[1]).toBeCloseTo(jointPosition(plain, rig.index.foot_l)[1], 5);
    for (let i = 0; i < 20; i++) player.update(1 / 60);
    const after = computeWorldMatrices(rig.skeleton, sampleClip(rig.skeleton, clips.run_sword, player.time, createPose(rig.skeleton)));
    expect(jointPosition(player.world, rig.index.neck)[2]).toBeCloseTo(jointPosition(after, rig.index.neck)[2], 5);
    expect(Number.isFinite(neckBefore)).toBe(true);
  });

  it('两个播放器喂同样的输入得到逐位相同的结果（含弹簧链）', () => {
    const run = (): number[] => {
      const player = new ClipPlayer(rig);
      player.play(clips.idle_sword, { fade: 0 });
      for (let i = 0; i < 30; i++) player.update(1 / 60);
      player.play(clips.sword_combo_2);
      for (let i = 0; i < 30; i++) player.update(1 / 60);
      return Array.from(player.palette);
    };
    expect(run()).toEqual(run());
  });

  it('拖尾采样：出手段细分出的剑尖轨迹是一条连续的弧', () => {
    const clip = clips.sword_combo_1;
    const t0 = markerTime(clip, 'trail_on')!;
    const t1 = markerTime(clip, 'trail_off')!;
    const n = 24;
    const pts = sampleBladeTrail(rig, clip, t0, t1, n);
    expect(pts.length).toBe(n * 6);
    let length = 0;
    let longest = 0;
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(pts[i * 6 + 3]! - pts[i * 6 - 3]!, pts[i * 6 + 4]! - pts[i * 6 - 2]!, pts[i * 6 + 5]! - pts[i * 6 - 1]!);
      length += d;
      longest = Math.max(longest, d);
    }
    expect(length).toBeGreaterThan(3); // 剑尖划过 3 米以上的弧
    expect(longest).toBeLessThan(0.9); // 相邻采样点之间没有跳变（出手最快的一瞬，6 毫秒里剑尖也只走几十厘米）
    // 每个采样的剑身长度都对
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      expect(Math.hypot(pts[o + 3]! - pts[o]!, pts[o + 4]! - pts[o + 1]!, pts[o + 5]! - pts[o + 2]!)).toBeCloseTo(rig.blade.tip - rig.blade.guard, 4);
    }
  });
});
