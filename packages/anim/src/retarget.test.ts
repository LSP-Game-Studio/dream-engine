import type { ClipData, JointData, JointTracks, Quat, SkeletonData, Vec3 } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { buildFixtureClips } from './moves/fixture';
import {
  add,
  distance,
  matPosition,
  matRotation,
  normalize,
  qAxisAngle,
  qConj,
  qMul,
  qNormalize,
  qRotate,
  scale,
  sub,
} from './math';
import { computeWorldMatrices, createPose, jointPosition, sampleClip } from './pose';
import {
  bipedMap,
  guessJointMap,
  identityMap,
  mixamoMap,
  resolveJointMap,
  retargetClip,
  unrealMap,
} from './retarget';
import type { JointNameMap } from './retarget';
import { buildHumanoid } from './skeleton';

const rig = buildHumanoid();
const std = rig.skeleton;
const clips = buildFixtureClips(rig);
const BODY = rig.index.toe_r + 1; // 身体关节数（不含弹簧链）

/** 伪随机但确定的旋转 */
function someRotation(i: number): Quat {
  const axis = normalize([Math.sin(i * 1.7) + 0.2, Math.cos(i * 2.3), Math.sin(i * 0.9 + 1)]);
  return qAxisAngle(axis, 0.6 + 0.9 * Math.abs(Math.sin(i * 3.1)));
}

interface Foreign {
  skeleton: SkeletonData;
  convert(clip: ClipData): ClipData;
}

/**
 * 造一副"外来骨架"：与标准骨架同样的人，但
 *   - 关节名换成 names 给的名字；
 *   - 每个关节的静止旋转是乱的（局部轴各不相同，像 Mixamo / Biped 那样）；
 *   - 整体转了 G（比如 Z 向上）、放大了 unit 倍（比如厘米）；
 *   - armDrop 不为 0 时静止姿势是 A 字（手臂下垂 armDrop 弧度）。
 * convert 把标准骨架上的片段原样"搬"过去，作为重定向的输入。
 */
function makeForeign(names: JointNameMap, G: Quat, unit: number, armDrop = 0): Foreign {
  const first = (n: string): string => {
    const e = names[n];
    return e === undefined ? `extra_${n}` : Array.isArray(e) ? e[0]! : e;
  };
  // A 字：手臂各关节绕肩下垂。A[j] 是关节 j 的骨相对 T 字站姿的转动
  const A: Quat[] = [];
  const restPos: Vec3[] = [];
  for (let j = 0; j < BODY; j++) {
    const name = std.joints[j]!.name;
    const side = name.endsWith('_l') ? 1 : name.endsWith('_r') ? -1 : 0;
    const isArm = /^(upperarm|lowerarm|hand|fingers|thumb)_/.test(name);
    // 左臂沿 +X，绕 Z 负转是下垂；右臂相反
    A.push(isArm ? qAxisAngle([0, 0, 1], -side * armDrop) : [0, 0, 0, 1]);
    const parent = std.joints[j]!.parent;
    if (parent < 0) restPos.push([0, 0, 0]);
    else restPos.push(add(restPos[parent]!, qRotate(A[parent]!, std.joints[j]!.rest.t)));
  }
  const restRot: Quat[] = [];
  for (let j = 0; j < BODY; j++) restRot.push(qNormalize(qMul(G, someRotation(j))));
  const world = (p: Vec3): Vec3 => scale(qRotate(G, p), unit);

  const joints: JointData[] = [];
  for (let j = 0; j < BODY; j++) {
    const parent = std.joints[j]!.parent;
    const pr: Quat = parent < 0 ? [0, 0, 0, 1] : restRot[parent]!;
    const pp: Vec3 = parent < 0 ? [0, 0, 0] : world(restPos[parent]!);
    joints.push({
      name: first(std.joints[j]!.name),
      parent,
      rest: {
        t: qRotate(qConj(pr), sub(world(restPos[j]!), pp)),
        r: qNormalize(qMul(qConj(pr), restRot[j]!)),
        s: [1, 1, 1],
      },
    });
  }
  const skeleton: SkeletonData = { name: 'foreign', joints, inverseBind: new Float32Array(BODY * 16), sockets: [] };

  const convert = (clip: ClipData): ClipData => {
    // 沿用原片段的采样时刻：两边逐帧可比
    const times = new Float32Array(clip.tracks[0]!.r!.times);
    const frames = times.length - 1;
    const rot = joints.map(() => new Float32Array((frames + 1) * 4));
    const hipsT = new Float32Array((frames + 1) * 3);
    const pose = createPose(std);
    const hips = rig.index.hips;
    for (let f = 0; f <= frames; f++) {
      sampleClip(std, { ...clip, loop: false }, times[f]!, pose);
      const w = computeWorldMatrices(std, pose);
      const fw: Quat[] = [];
      for (let j = 0; j < BODY; j++) {
        // 标准骨架的世界旋转 W（静止为单位）→ 外来骨架：G·W·A⁻¹·G⁻¹·静止世界旋转
        const W = matRotation(w, j * 16);
        fw.push(qNormalize(qMul(qMul(G, qMul(qMul(W, qConj(A[j]!)), qConj(G))), restRot[j]!)));
        const parent = std.joints[j]!.parent;
        const pr: Quat = parent < 0 ? [0, 0, 0, 1] : fw[parent]!;
        rot[j]!.set(qNormalize(qMul(qConj(pr), fw[j]!)), f * 4);
      }
      // 髋的位置：父关节是 root（没动）
      const p = world(matPosition(w, hips * 16));
      hipsT.set(qRotate(qConj(restRot[0]!), p), f * 3);
    }
    const tracks: JointTracks[] = joints.map((_, j) => {
      const jt: JointTracks = { joint: j, r: { times, values: rot[j]! } };
      if (j === hips) jt.t = { times, values: hipsT };
      return jt;
    });
    return { name: clip.name, duration: clip.duration, loop: clip.loop, tracks, markers: clip.markers };
  };
  return { skeleton, convert };
}

/** 在片段 a 自己的采样时刻上，比较两个片段的关节世界位置，返回最大偏差（米） */
function maxJointError(a: ClipData, b: ClipData): number {
  let worst = 0;
  for (const t of a.tracks[0]!.r!.times) {
    const wa = computeWorldMatrices(std, sampleClip(std, { ...a, loop: false }, t, createPose(std)));
    const wb = computeWorldMatrices(std, sampleClip(std, { ...b, loop: false }, t, createPose(std)));
    for (let j = 0; j < BODY; j++) worst = Math.max(worst, distance(jointPosition(wa, j), jointPosition(wb, j)));
  }
  return worst;
}

describe('重定向', () => {
  it('标准骨架重定向到自己是恒等变换', () => {
    for (const name of ['run_sword', 'sword_combo_1', 'death'] as const) {
      const clip = clips[name];
      const out = retargetClip(std, clip, std, { map: identityMap(), rootMotion: 'keep' });
      expect(out.duration).toBe(clip.duration);
      expect(out.loop).toBe(clip.loop);
      expect(out.markers).toEqual(clip.markers);
      expect(maxJointError(clip, out)).toBeLessThan(1e-4);
      // 逐关节比较局部旋转（任取一些时刻，包括两帧之间）
      const a = createPose(std);
      const b = createPose(std);
      for (let f = 0; f <= 40; f++) {
        const t = (f / 40) * clip.duration;
        sampleClip(std, { ...clip, loop: false }, t, a);
        sampleClip(std, { ...out, loop: false }, t, b);
        for (let k = 0; k < a.r.length; k += 4) {
          const d = a.r[k]! * b.r[k]! + a.r[k + 1]! * b.r[k + 1]! + a.r[k + 2]! * b.r[k + 2]! + a.r[k + 3]! * b.r[k + 3]!;
          expect(Math.abs(d)).toBeGreaterThan(1 - 1e-6);
        }
      }
    }
  });

  it('局部轴全乱、Z 向上、单位厘米的 Mixamo 式骨架：世界空间的动作原样搬回来', () => {
    const zUp = qAxisAngle([1, 0, 0], Math.PI / 2);
    const foreign = makeForeign(mixamoMap(), zUp, 100);
    expect(foreign.skeleton.joints[rig.index.upperarm_l]!.name).toBe('mixamorig:LeftArm');
    for (const name of ['run_sword', 'sword_combo_3'] as const) {
      const src = foreign.convert(clips[name]);
      const out = retargetClip(foreign.skeleton, src, std, { rootMotion: 'keep' });
      expect(maxJointError(clips[name], out)).toBeLessThan(2e-3);
    }
  });

  it('面朝 −Z、Biped 命名的骨架同样还原', () => {
    const turned = qAxisAngle([0, 1, 0], Math.PI);
    const foreign = makeForeign(bipedMap(), turned, 39.37);
    expect(foreign.skeleton.joints[rig.index.calf_r]!.name).toBe('Bip01 R Calf');
    const src = foreign.convert(clips.sword_combo_2);
    const out = retargetClip(foreign.skeleton, src, std, { map: bipedMap(), rootMotion: 'keep' });
    expect(maxJointError(clips.sword_combo_2, out)).toBeLessThan(2e-3);
  });

  it('静止姿势是 A 字的骨架：按骨方向校正后手臂指向与原动作一致', () => {
    const foreign = makeForeign(unrealMap(), [0, 0, 0, 1], 1, (40 * Math.PI) / 180);
    const src = foreign.convert(clips.sword_combo_1);
    const fixed = retargetClip(foreign.skeleton, src, std, { rootMotion: 'keep' });
    expect(maxJointError(clips.sword_combo_1, fixed)).toBeLessThan(2e-3);
    // 关掉校正：手臂整体偏了 40°，误差很大
    const raw = retargetClip(foreign.skeleton, src, std, { rootMotion: 'keep', restCorrection: false });
    expect(maxJointError(clips.sword_combo_1, raw)).toBeGreaterThan(0.1);
  });

  it('髋位移：去趋势 / 清零 / 保留', () => {
    // 造一个带根位移的片段：跑步循环加上向前 2 米的匀速位移
    const base = clips.run_unarmed;
    const hips = rig.index.hips;
    const moving: ClipData = {
      ...base,
      tracks: base.tracks.map((t) => {
        if (t.joint !== hips || !t.t) return t;
        const values = new Float32Array(t.t.values);
        for (let i = 0; i < t.t.times.length; i++) values[i * 3 + 2] = values[i * 3 + 2]! + (t.t.times[i]! / base.duration) * 2;
        return { ...t, t: { times: t.t.times, values } };
      }),
    };
    const z = (clip: ClipData, time: number): number =>
      jointPosition(computeWorldMatrices(std, sampleClip(std, { ...clip, loop: false }, time, createPose(std))), hips)[2];
    const keep = retargetClip(std, moving, std, { map: identityMap(), rootMotion: 'keep' });
    expect(z(keep, base.duration)).toBeCloseTo(z(base, base.duration) + 2, 3);
    const detrend = retargetClip(std, moving, std, { map: identityMap() });
    expect(z(detrend, base.duration)).toBeCloseTo(z(base, base.duration), 3);
    expect(z(detrend, base.duration / 2)).toBeCloseTo(z(base, base.duration / 2), 3);
    const strip = retargetClip(std, moving, std, { map: identityMap(), fps: 30, rootMotion: 'strip' });
    expect(z(strip, 0.2)).toBeCloseTo(rig.restPositions[hips]![2], 5);
  });

  it('名字映射：忽略大小写和标点；能猜出命名方式；认不出时报错', () => {
    const foreign = makeForeign(bipedMap(), [0, 0, 0, 1], 1);
    // 导出器把空格换成了下划线
    const renamed: SkeletonData = {
      ...foreign.skeleton,
      joints: foreign.skeleton.joints.map((j) => ({ ...j, name: j.name.replace(/ /g, '_') })),
    };
    const resolved = resolveJointMap(renamed, std, bipedMap());
    expect(resolved[rig.index.hips]).toBe(rig.index.hips);
    expect(resolved[rig.index.hand_r]).toBe(rig.index.hand_r);
    expect(resolved[rig.index.hair_1]).toBe(-1);
    expect(guessJointMap(renamed, std)).toEqual(bipedMap('Bip01'));
    expect(guessJointMap(makeForeign(mixamoMap(), [0, 0, 0, 1], 1).skeleton, std)).toEqual(mixamoMap());
    const junk: SkeletonData = { ...renamed, joints: renamed.joints.map((j, i) => ({ ...j, name: `bone${i}` })) };
    expect(guessJointMap(junk, std)).toBeUndefined();
    expect(() => retargetClip(junk, clips.hurt, std)).toThrow();
  });
});

describe('重定向：已知同一套轴时不自动对齐坐标系', () => {
  it('源骨架静止时脊柱后仰几度（SMPL 那样）：alignFrames: false 时髋的转动原样搬过来，缺省会被带歪', () => {
    // 同标准骨架，只是头往后挪了 6 厘米：髋 → 头这根"上"轴后仰约 6°
    const leaning: SkeletonData = {
      ...std,
      joints: std.joints.map((j) => (j.name === 'head' ? { ...j, rest: { ...j.rest, t: [j.rest.t[0], j.rest.t[1], j.rest.t[2] - 0.06] } } : j)),
    };
    const turn = qAxisAngle([0, 1, 0], Math.PI / 2);
    const times = new Float32Array([0, 1]);
    const clip: ClipData = {
      name: 'turn',
      duration: 1,
      loop: false,
      tracks: [{ joint: rig.index.hips, r: { times, values: new Float32Array([...turn, ...turn]) } }],
      markers: [],
    };
    const hipsWorld = (c: ClipData): Quat =>
      matRotation(computeWorldMatrices(std, sampleClip(std, c, 0.5, createPose(std))), rig.index.hips * 16);
    const angleTo = (q: Quat): number => {
      const d = qMul(qConj(q), turn);
      return 2 * Math.acos(Math.min(1, Math.abs(d[3])));
    };
    const exact = retargetClip(leaning, clip, std, { map: identityMap(), alignFrames: false });
    expect(angleTo(hipsWorld(exact))).toBeLessThan(1e-3);
    const aligned = retargetClip(leaning, clip, std, { map: identityMap() });
    expect(angleTo(hipsWorld(aligned))).toBeGreaterThan(0.05);
  });

  it('trunkCorrection: false：脊柱根长在骨盆后面的源骨架，骨盆不跟着往后翻', () => {
    // 脊柱根往后、往下挪：骨盆 → 脊柱根的方向和标准骨架差几十度，但人站着一样是直的
    const back: SkeletonData = {
      ...std,
      joints: std.joints.map((j) => (j.name === 'spine' ? { ...j, rest: { ...j.rest, t: [j.rest.t[0], 0.04, j.rest.t[2] - 0.08] } } : j)),
    };
    const clip: ClipData = {
      name: 'stand',
      duration: 1,
      loop: false,
      tracks: [{ joint: rig.index.hips, r: { times: new Float32Array([0, 1]), values: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]) } }],
      markers: [],
    };
    const tilt = (c: ClipData): number => {
      const q = matRotation(computeWorldMatrices(std, sampleClip(std, c, 0.5, createPose(std))), rig.index.hips * 16);
      return 2 * Math.acos(Math.min(1, Math.abs(q[3])));
    };
    const options = { map: identityMap(), alignFrames: false };
    expect(tilt(retargetClip(back, clip, std, { ...options, trunkCorrection: false }))).toBeLessThan(1e-3);
    expect(tilt(retargetClip(back, clip, std, options))).toBeGreaterThan(0.5);
  });
});
