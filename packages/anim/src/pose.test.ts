import type { ClipData } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { qAxisAngle } from './math';
import {
  addPose,
  blendPoses,
  bladePoints,
  computeSkinPalette,
  computeWorldMatrices,
  copyPose,
  createPose,
  jointMask,
  jointPosition,
  sampleClip,
  socketMatrix,
  wrapClipTime,
} from './pose';
import { buildHumanoid } from './skeleton';
import { markerTime, warpActionTime, warpByMarkers, warpedDuration } from './timewarp';

const rig = buildHumanoid();
const skeleton = rig.skeleton;

/** 上臂绕 Z 轴 0° → 90° 的 1 秒片段，外加髋的上下位移 */
function testClip(loop: boolean): ClipData {
  const q0 = [0, 0, 0, 1];
  const q1 = qAxisAngle([0, 0, 1], Math.PI / 2);
  const hips = skeleton.joints[rig.index.hips]!.rest.t;
  return {
    name: 'test',
    duration: 1,
    loop,
    markers: [],
    tracks: [
      { joint: rig.index.upperarm_l, r: { times: new Float32Array([0, 1]), values: new Float32Array([...q0, ...q1]) } },
      {
        joint: rig.index.hips,
        t: {
          times: new Float32Array([0, 0.5, 1]),
          values: new Float32Array([...hips, hips[0], hips[1] - 0.2, hips[2], ...hips]),
        },
      },
    ],
  };
}

describe('片段采样', () => {
  it('在关键帧之间插值；没有轨道的关节保持静止姿势', () => {
    const pose = createPose(skeleton);
    sampleClip(skeleton, testClip(false), 0.5, pose);
    const j = rig.index.upperarm_l * 4;
    const half = qAxisAngle([0, 0, 1], Math.PI / 4);
    for (let k = 0; k < 4; k++) expect(pose.r[j + k]).toBeCloseTo(half[k]!, 3);
    expect(pose.t[rig.index.hips * 3 + 1]).toBeCloseTo(skeleton.joints[rig.index.hips]!.rest.t[1] - 0.2, 6);
    expect(pose.r[rig.index.head * 4 + 3]).toBe(1);
    // 手随上臂抬起：T 字站姿下左臂沿 +X，绕 Z 转 45° 后手在肩的右上方
    const world = computeWorldMatrices(skeleton, pose);
    const hand = jointPosition(world, rig.index.hand_l);
    const shoulder = jointPosition(world, rig.index.upperarm_l);
    expect(hand[1] - shoulder[1]).toBeCloseTo(hand[0] - shoulder[0], 4);
  });

  it('非循环片段夹在两端，循环片段折回', () => {
    const once = testClip(false);
    const loop = testClip(true);
    expect(wrapClipTime(once, -1)).toBe(0);
    expect(wrapClipTime(once, 5)).toBe(1);
    expect(wrapClipTime(loop, 1.25)).toBeCloseTo(0.25, 6);
    expect(wrapClipTime(loop, -0.25)).toBeCloseTo(0.75, 6);
    const a = createPose(skeleton);
    const b = createPose(skeleton);
    sampleClip(skeleton, loop, 0.3, a);
    sampleClip(skeleton, loop, 3.3, b);
    for (let k = 0; k < a.r.length; k++) expect(b.r[k]).toBeCloseTo(a.r[k]!, 5);
    sampleClip(skeleton, once, 9, a);
    expect(a.r[rig.index.upperarm_l * 4 + 2]).toBeCloseTo(Math.SQRT1_2, 5);
  });
});

describe('混合与叠加', () => {
  it('交叉淡入：权重 0 / 1 得到两端，0.5 得到中间', () => {
    const clip = testClip(false);
    const a = sampleClip(skeleton, clip, 0, createPose(skeleton));
    const b = sampleClip(skeleton, clip, 1, createPose(skeleton));
    const out = createPose(skeleton);
    blendPoses(a, b, 0, out);
    expect(Array.from(out.r)).toEqual(Array.from(a.r));
    blendPoses(a, b, 1, out);
    for (let k = 0; k < out.r.length; k++) expect(out.r[k]).toBeCloseTo(b.r[k]!, 6);
    blendPoses(a, b, 0.5, out);
    const mid = sampleClip(skeleton, clip, 0.5, createPose(skeleton));
    for (let k = 0; k < out.r.length; k++) expect(out.r[k]).toBeCloseTo(mid.r[k]!, 3);
    // 遮罩：只混上臂
    const mask = jointMask(skeleton, ['upperarm_l']);
    blendPoses(a, b, 1, out, mask);
    expect(out.t[rig.index.hips * 3 + 1]).toBeCloseTo(a.t[rig.index.hips * 3 + 1]!, 6);
    expect(out.r[rig.index.upperarm_l * 4 + 2]).toBeCloseTo(b.r[rig.index.upperarm_l * 4 + 2]!, 6);
  });

  it('叠加：当前帧等于参考帧时不改变底姿势；增量按权重缩放', () => {
    const clip = testClip(false);
    const base = sampleClip(skeleton, clip, 0.3, createPose(skeleton));
    const ref = sampleClip(skeleton, clip, 0, createPose(skeleton));
    const out = createPose(skeleton);
    addPose(base, ref, ref, 1, out);
    for (let k = 0; k < out.r.length; k++) expect(out.r[k]).toBeCloseTo(base.r[k]!, 6);
    for (let k = 0; k < out.t.length; k++) expect(out.t[k]).toBeCloseTo(base.t[k]!, 6);

    // 底姿势是静止，叠加上"上臂转 90°"的增量，应得到上臂转 90°
    const rest = createPose(skeleton);
    const add = sampleClip(skeleton, clip, 1, createPose(skeleton));
    addPose(rest, add, ref, 1, out);
    expect(out.r[rig.index.upperarm_l * 4 + 2]).toBeCloseTo(Math.SQRT1_2, 5);
    // 就地写回也可以
    const inPlace = copyPose(rest, createPose(skeleton));
    addPose(inPlace, add, ref, 1, inPlace);
    expect(inPlace.r[rig.index.upperarm_l * 4 + 2]).toBeCloseTo(Math.SQRT1_2, 5);
    // 权重 0：原样
    addPose(rest, add, ref, 0, out);
    expect(out.r[rig.index.upperarm_l * 4 + 3]).toBeCloseTo(1, 6);
  });
});

describe('矩阵、挂点、剑身采样点', () => {
  it('蒙皮矩阵 = 世界矩阵 × 逆绑定：把静止位置的点带到当前位置', () => {
    const pose = sampleClip(skeleton, testClip(false), 1, createPose(skeleton));
    const world = computeWorldMatrices(skeleton, pose);
    const palette = computeSkinPalette(skeleton, world);
    expect(palette.length).toBe(skeleton.joints.length * 16);
    // 手关节静止位置的点，经手关节的蒙皮矩阵变换后应落在手关节当前位置
    const j = rig.index.hand_l;
    const p = rig.restPositions[j]!;
    const o = j * 16;
    const x = palette[o]! * p[0] + palette[o + 4]! * p[1] + palette[o + 8]! * p[2] + palette[o + 12]!;
    const y = palette[o + 1]! * p[0] + palette[o + 5]! * p[1] + palette[o + 9]! * p[2] + palette[o + 13]!;
    const now = jointPosition(world, j);
    expect(x).toBeCloseTo(now[0], 5);
    expect(y).toBeCloseTo(now[1], 5);
    // 上臂转了 90°：手应在肩的正上方
    const shoulder = jointPosition(world, rig.index.upperarm_l);
    expect(now[0]).toBeCloseTo(shoulder[0], 5);
    expect(now[1]).toBeGreaterThan(shoulder[1] + 0.4);
  });

  it('根矩阵乘在最前面', () => {
    const pose = createPose(skeleton);
    const root = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, -2, 1]);
    const world = computeWorldMatrices(skeleton, pose, undefined, root);
    const hips = jointPosition(world, rig.index.hips);
    expect(hips[0]).toBeCloseTo(5, 6);
    expect(hips[2]).toBeCloseTo(-2, 6);
  });

  it('挂点矩阵和剑身两点', () => {
    const world = computeWorldMatrices(skeleton, createPose(skeleton));
    const m = socketMatrix(skeleton, world, 'weapon_r');
    const hand = jointPosition(world, rig.index.hand_r);
    expect(Math.hypot(m[12]! - hand[0], m[13]! - hand[1], m[14]! - hand[2])).toBeLessThan(0.12);
    const pts = bladePoints(skeleton, world, 'weapon_r', rig.blade.guard, rig.blade.tip);
    const len = Math.hypot(pts[3]! - pts[0]!, pts[4]! - pts[1]!, pts[5]! - pts[2]!);
    expect(len).toBeCloseTo(rig.blade.tip - rig.blade.guard, 5);
    expect(pts[5]).toBeGreaterThan(pts[2]!); // 剑尖比护手更靠前
    expect(() => socketMatrix(skeleton, world, 'nope')).toThrow();
  });
});

describe('按标记分段变速', () => {
  const attack: ClipData = {
    name: 'attack',
    duration: 0.5,
    loop: false,
    tracks: [],
    markers: [
      { name: 'windup_end', time: 0.1 },
      { name: 'hit', time: 0.2 },
      { name: 'recover_end', time: 0.4 },
    ],
  };

  it('内核的三段时长对上片段的三个标记', () => {
    const timing = { windup: 0.3, active: 0.1, recovery: 0.2 };
    expect(warpActionTime(attack, timing, 0)).toBe(0);
    expect(warpActionTime(attack, timing, 0.15)).toBeCloseTo(0.05, 6); // 前摇被拉长 3 倍
    expect(warpActionTime(attack, timing, 0.3)).toBeCloseTo(0.1, 6);
    expect(warpActionTime(attack, timing, 0.35)).toBeCloseTo(0.2, 6); // 判定时刻缺省在判定段中点
    expect(warpActionTime(attack, timing, 0.6)).toBeCloseTo(0.4, 6);
    expect(warpActionTime(attack, timing, 0.65)).toBeCloseTo(0.45, 6); // 尾巴 1 倍速
    expect(warpActionTime(attack, timing, 9)).toBe(0.5);
    expect(warpedDuration(attack, timing)).toBeCloseTo(0.7, 6);
    // 映射单调不减
    let last = -1;
    for (let t = 0; t <= 0.8; t += 0.01) {
      const c = warpActionTime(attack, timing, t);
      expect(c).toBeGreaterThanOrEqual(last);
      last = c;
    }
  });

  it('判定时刻可以显式指定；时长为 0 的段直接跳过', () => {
    expect(warpActionTime(attack, { windup: 0.3, active: 0.1, recovery: 0.2, hitAt: 0.3 }, 0.3)).toBeCloseTo(0.2, 6);
    const instant = { windup: 0, active: 0, recovery: 0.2 };
    expect(warpActionTime(attack, instant, 0)).toBeCloseTo(0.2, 6);
    expect(warpActionTime(attack, instant, 0.1)).toBeCloseTo(0.3, 6);
  });

  it('没有标记的片段 1 倍速', () => {
    const plain: ClipData = { name: 'p', duration: 1, loop: false, tracks: [], markers: [] };
    expect(warpActionTime(plain, { windup: 0.2, active: 0.1, recovery: 0.3 }, 0.37)).toBeCloseTo(0.37, 6);
    expect(markerTime(plain, 'hit')).toBeUndefined();
  });

  it('保持段：按住时循环，松开后接着往下走', () => {
    const charge: ClipData = {
      name: 'charge',
      duration: 1.5,
      loop: false,
      tracks: [],
      markers: [
        { name: 'windup_end', time: 0.25 },
        { name: 'hold_start', time: 0.25 },
        { name: 'hold_end', time: 0.85 },
        { name: 'hit', time: 0.95 },
        { name: 'recover_end', time: 1.3 },
      ],
    };
    const holding = { windup: 0.5, active: 0.2, recovery: 0.35 };
    // 进入段被拉长 2 倍
    expect(warpActionTime(charge, holding, 0.25)).toBeCloseTo(0.125, 6);
    // 一直按着：在 [0.25, 0.85) 里循环
    for (const t of [0.5, 0.8, 1.1, 1.7, 5.3]) {
      const c = warpActionTime(charge, holding, t);
      expect(c).toBeGreaterThanOrEqual(0.25);
      expect(c).toBeLessThan(0.85);
    }
    expect(warpActionTime(charge, holding, 0.5 + 0.6 + 0.1)).toBeCloseTo(0.35, 6);
    expect(warpedDuration(charge, holding)).toBe(Infinity);
    // 按了 2 秒后松开：从 hold_end 接着走，判定在松手后 active/2
    const released = { ...holding, hold: 2 };
    expect(warpActionTime(charge, released, 2.4)).toBeGreaterThanOrEqual(0.25);
    expect(warpActionTime(charge, released, 2.5)).toBeCloseTo(0.85, 6);
    expect(warpActionTime(charge, released, 2.6)).toBeCloseTo(0.95, 6);
    expect(warpActionTime(charge, released, 2.5 + 0.2 + 0.35)).toBeCloseTo(1.3, 6);
    expect(warpedDuration(charge, released)).toBeCloseTo(0.5 + 2 + 0.2 + 0.35 + 0.2, 6);
    // 点按（没按住）：直接跳过保持段
    expect(warpActionTime(charge, { ...holding, hold: 0 }, 0.55)).toBeCloseTo(0.9, 6);
  });

  it('通用版：任意标记 → 目标时刻', () => {
    expect(warpByMarkers(attack, { hit: 1 }, 0.5)).toBeCloseTo(0.1, 6);
    expect(warpByMarkers(attack, { hit: 1, nope: 3 }, 1.1)).toBeCloseTo(0.3, 6);
  });
});
