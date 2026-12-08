// 持枪动作的自检：每个片段都烘得出来、手脚够得着、手臂没有拧到人做不到的角度；举枪时枪管（挂点 +X）朝前、握把（挂点 +Y）朝上。
import { describe, expect, it } from 'vitest';
import { computeWorldMatrices, createPose, sampleClip, socketMatrix } from '../pose';
import { buildHumanoid } from '../skeleton';
import { RUN_CYCLE_SECONDS } from './locomotion';
import { FIREARM_RUN_SECONDS, firearmAim, firearmFire, firearmReload, firearmRun } from './firearm';
import type { FirearmKind } from './firearm';

const rig = buildHumanoid();
const KINDS: FirearmKind[] = ['pistol', 'long'];

/** 片段第 t 秒时右手挂点的三根轴和位置（模型空间：+X 左、+Y 上、+Z 前） */
function socketAt(clip: ReturnType<ReturnType<typeof firearmAim>['build']>, t: number): { x: number[]; y: number[]; p: number[] } {
  const pose = sampleClip(rig.skeleton, clip, t, createPose(rig.skeleton));
  const world = computeWorldMatrices(rig.skeleton, pose);
  const m = socketMatrix(rig.skeleton, world, 'weapon_r');
  return { x: [m[0]!, m[1]!, m[2]!], y: [m[4]!, m[5]!, m[6]!], p: [m[12]!, m[13]!, m[14]!] };
}

describe.each(KINDS)('持枪动作：%s', (kind) => {
  const builders = { aim: firearmAim(rig, kind), fire: firearmFire(rig, kind), reload: firearmReload(rig, kind), run: firearmRun(rig, kind) };
  const clips = { aim: builders.aim.build(), fire: builders.fire.build(), reload: builders.reload.build(), run: builders.run.build() };

  it('四个片段都烘得出来：手脚够得着，手臂在生理范围里', () => {
    for (const [name, b] of Object.entries(builders)) {
      expect(b.report.frames, name).toBeGreaterThan(2);
      expect(b.report.maxLegOver, `${name} 腿够不着`).toBeLessThan(0.02);
      expect(b.report.maxArmOver, `${name} 手够不着`).toBeLessThan(0.02);
      expect(b.report.maxArmStrain, `${name} 手臂别着了\n${b.report.keys.join('\n')}`).toBeLessThan(1.05);
    }
  });

  it('举枪：枪管朝前、握把朝上，枪在胸口以上、身体前面', () => {
    for (const t of [0, 0.6, 1.2]) {
      const s = socketAt(clips.aim, t);
      expect(s.x[2], '枪管（挂点 +X）要朝前（模型 +Z）').toBeGreaterThan(0.9);
      expect(s.y[1], '握把（挂点 +Y）要朝上').toBeGreaterThan(0.85);
      expect(s.p[1]).toBeGreaterThan(1.15);
      expect(s.p[2]).toBeGreaterThan(0.15);
    }
  });

  it('举枪和跑是循环片段；跑的周期和空手跑一样长，枪口一直朝前', () => {
    expect(clips.aim.loop).toBe(true);
    expect(clips.run.loop).toBe(true);
    expect(clips.run.duration).toBeCloseTo(RUN_CYCLE_SECONDS, 5);
    expect(FIREARM_RUN_SECONDS).toBe(RUN_CYCLE_SECONDS);
    for (let i = 0; i < 6; i++) expect(socketAt(clips.run, (i / 6) * clips.run.duration).x[2]).toBeGreaterThan(0.85);
  });

  it('后坐：从举枪开始、回到举枪，中间枪口上跳、手往回顶', () => {
    const a = socketAt(clips.fire, 0);
    const mid = socketAt(clips.fire, 0.035);
    const end = socketAt(clips.fire, clips.fire.duration);
    expect(mid.p[2]).toBeLessThan(a.p[2]! - 0.02);
    expect(mid.x[1]).toBeGreaterThan(a.x[1]! + 0.03);
    for (let k = 0; k < 3; k++) expect(end.p[k]).toBeCloseTo(a.p[k]!, 2);
    expect(clips.fire.duration).toBeLessThan(0.25);
  });

  it('换弹：有退匣和上匣两个标记，最后回到举枪', () => {
    expect(clips.reload.markers.map((m) => m.name)).toEqual(['mag_out', 'mag_in']);
    const a = socketAt(clips.aim, 0);
    const end = socketAt(clips.reload, clips.reload.duration);
    for (let k = 0; k < 3; k++) expect(end.p[k]).toBeCloseTo(a.p[k]!, 2);
  });
});
