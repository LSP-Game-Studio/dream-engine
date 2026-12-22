// 重定向：把别的骨架上的片段搬到标准骨架上。离线工具用（运行时不做重定向）。
//
// 做法（不是照抄局部旋转）：
//   1. 两副骨架各自算静止姿势的世界旋转；
//   2. 对每个映射上的关节，取源骨架"当前世界旋转 × 静止世界旋转⁻¹"——相对静止姿势的世界空间转动增量；
//   3. 两副骨架的整体朝向不同（Z 向上、面朝 −Z 等）时，用髋→头、右肩→左肩两根轴对齐坐标系；
//   4. 两副骨架的静止姿势不同（A 字 vs T 字、手臂下垂角度不同）时，按静止骨方向求一个校正旋转，
//      让"源骨指向哪，目标骨就指向哪"；手另用拇指的方位定住掌心朝向（躯干可以不校正，见 trunkCorrection）；
//   5. 把增量套到目标骨架的静止世界旋转上，再换算回局部旋转。
// 髋的位移按腿长比例缩放。标记、时长、循环标志原样保留。

import type { ClipData, JointTracks, Quat, SkeletonData, Vec3 } from '@dream/format';
import {
  add,
  cross,
  distance,
  length,
  matPosition,
  matRotation,
  normalize,
  perpendicular,
  qConj,
  qFromBasis,
  qFromPairs,
  qFromTo,
  qMul,
  qNormalize,
  qRotate,
  scale,
  sub,
} from './math';
import { computeWorldMatrices, createPose, sampleClip } from './pose';
import { HUMANOID_JOINT_NAMES } from './skeleton';

/** 标准关节名 → 源骨架里的关节名（可以给多个候选，取第一个存在的） */
export type JointNameMap = Record<string, string | string[]>;

/** Mixamo 绑定（'mixamorig:Hips' 之类）。有的导出器会去掉冒号，匹配时不区分 */
export function mixamoMap(prefix = 'mixamorig:'): JointNameMap {
  const p = (n: string): string => prefix + n;
  const map: JointNameMap = {
    hips: p('Hips'),
    spine: p('Spine'),
    chest: p('Spine1'),
    upper_chest: p('Spine2'),
    neck: p('Neck'),
    head: p('Head'),
  };
  for (const [s, S] of [
    ['l', 'Left'],
    ['r', 'Right'],
  ] as const) {
    map[`clavicle_${s}`] = p(`${S}Shoulder`);
    map[`upperarm_${s}`] = p(`${S}Arm`);
    map[`lowerarm_${s}`] = p(`${S}ForeArm`);
    map[`hand_${s}`] = p(`${S}Hand`);
    map[`fingers_${s}`] = [p(`${S}HandMiddle1`), p(`${S}HandIndex1`)];
    map[`thumb_${s}`] = p(`${S}HandThumb1`);
    map[`thigh_${s}`] = p(`${S}UpLeg`);
    map[`calf_${s}`] = p(`${S}Leg`);
    map[`foot_${s}`] = p(`${S}Foot`);
    map[`toe_${s}`] = p(`${S}ToeBase`);
  }
  return map;
}

/** 3ds Max Biped（'Bip01 Pelvis' 之类）。占位包用的就是这套；新版 Max 的前缀是 'Bip001' */
export function bipedMap(prefix = 'Bip01'): JointNameMap {
  const p = (n: string): string => `${prefix} ${n}`;
  const map: JointNameMap = {
    hips: p('Pelvis'),
    spine: p('Spine'),
    chest: p('Spine1'),
    upper_chest: [p('Spine2'), p('Spine3')],
    neck: p('Neck'),
    head: p('Head'),
  };
  for (const [s, S] of [
    ['l', 'L'],
    ['r', 'R'],
  ] as const) {
    map[`clavicle_${s}`] = p(`${S} Clavicle`);
    map[`upperarm_${s}`] = p(`${S} UpperArm`);
    map[`lowerarm_${s}`] = p(`${S} Forearm`);
    map[`hand_${s}`] = p(`${S} Hand`);
    map[`fingers_${s}`] = [p(`${S} Finger1`), p(`${S} Finger2`)];
    map[`thumb_${s}`] = p(`${S} Finger0`);
    map[`thigh_${s}`] = p(`${S} Thigh`);
    map[`calf_${s}`] = p(`${S} Calf`);
    map[`foot_${s}`] = p(`${S} Foot`);
    map[`toe_${s}`] = p(`${S} Toe0`);
  }
  return map;
}

/** UE 小白人式命名（Quaternius Universal Animation Library 等 CC0 库常用） */
export function unrealMap(): JointNameMap {
  const map: JointNameMap = {
    hips: ['pelvis', 'Hips'],
    spine: ['spine_01', 'Spine'],
    chest: ['spine_02', 'Chest'],
    upper_chest: ['spine_03', 'UpperChest'],
    neck: ['neck_01', 'Neck'],
    head: ['Head', 'head'],
  };
  for (const s of ['l', 'r'] as const) {
    map[`clavicle_${s}`] = `clavicle_${s}`;
    map[`upperarm_${s}`] = `upperarm_${s}`;
    map[`lowerarm_${s}`] = `lowerarm_${s}`;
    map[`hand_${s}`] = `hand_${s}`;
    map[`fingers_${s}`] = [`middle_01_${s}`, `index_01_${s}`];
    map[`thumb_${s}`] = `thumb_01_${s}`;
    map[`thigh_${s}`] = `thigh_${s}`;
    map[`calf_${s}`] = `calf_${s}`;
    map[`foot_${s}`] = `foot_${s}`;
    map[`toe_${s}`] = `ball_${s}`;
  }
  return map;
}

/**
 * SMPL / SMPL-H 的关节名（'Pelvis'、'L_Hip'、'Spine1' 之类；HY-Motion 等文生动作模型的输出就是这副骨架）。
 * SMPL 的脊柱三节 Spine1/2/3 一一对上 spine / chest / upper_chest；'L_Foot' 是趾根（不是踝），对 toe。
 * 手指只取中指、拇指的第一节——标准骨架的手只有 fingers / thumb 两根，这两根也是定手骨朝向和掌心滚转用的。
 */
export function smplhMap(): JointNameMap {
  const map: JointNameMap = {
    hips: 'Pelvis',
    spine: 'Spine1',
    chest: 'Spine2',
    upper_chest: 'Spine3',
    neck: 'Neck',
    head: 'Head',
  };
  for (const [s, S] of [
    ['l', 'L'],
    ['r', 'R'],
  ] as const) {
    map[`clavicle_${s}`] = `${S}_Collar`;
    map[`upperarm_${s}`] = `${S}_Shoulder`;
    map[`lowerarm_${s}`] = `${S}_Elbow`;
    map[`hand_${s}`] = `${S}_Wrist`;
    map[`fingers_${s}`] = [`${S}_Middle1`, `${S}_Index1`];
    map[`thumb_${s}`] = `${S}_Thumb1`;
    map[`thigh_${s}`] = `${S}_Hip`;
    map[`calf_${s}`] = `${S}_Knee`;
    map[`foot_${s}`] = `${S}_Ankle`;
    map[`toe_${s}`] = `${S}_Foot`;
  }
  return map;
}

/**
 * SOMA 的 77 关节骨架（'Hips'、'LeftArm'、'LeftShin' 之类；NVIDIA Kimodo 的输出就是这副骨架）。
 * 脊柱是 Hips → Spine1 → Spine2 → Chest → Neck1 → Neck2 → Head：Neck2 不单独映射（它的转动算在头的世界旋转里）。
 */
export function somaMap(): JointNameMap {
  const map: JointNameMap = {
    hips: 'Hips',
    spine: 'Spine1',
    chest: 'Spine2',
    upper_chest: 'Chest',
    neck: 'Neck1',
    head: 'Head',
  };
  for (const [s, S] of [
    ['l', 'Left'],
    ['r', 'Right'],
  ] as const) {
    map[`clavicle_${s}`] = `${S}Shoulder`;
    map[`upperarm_${s}`] = `${S}Arm`;
    map[`lowerarm_${s}`] = `${S}ForeArm`;
    map[`hand_${s}`] = `${S}Hand`;
    map[`fingers_${s}`] = [`${S}HandMiddle1`, `${S}HandIndex1`];
    map[`thumb_${s}`] = `${S}HandThumb1`;
    map[`thigh_${s}`] = `${S}Leg`;
    map[`calf_${s}`] = `${S}Shin`;
    map[`foot_${s}`] = `${S}Foot`;
    map[`toe_${s}`] = `${S}ToeBase`;
  }
  return map;
}

/** 标准骨架映射到自身（测试用，也用于"标准骨架 A → 比例不同的标准骨架 B"） */
export function identityMap(): JointNameMap {
  const map: JointNameMap = {};
  for (const n of HUMANOID_JOINT_NAMES) map[n] = n;
  return map;
}

function norm(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** 把名字映射解析成下标：结果[i] = 目标关节 i 对应的源关节下标，没有则 -1。名字比较忽略大小写和标点 */
export function resolveJointMap(source: SkeletonData, target: SkeletonData, map: JointNameMap): Int32Array {
  const byName = new Map<string, number>();
  source.joints.forEach((j, i) => {
    if (!byName.has(j.name)) byName.set(j.name, i);
  });
  const byNorm = new Map<string, number>();
  source.joints.forEach((j, i) => {
    const k = norm(j.name);
    if (!byNorm.has(k)) byNorm.set(k, i);
  });
  const out = new Int32Array(target.joints.length).fill(-1);
  target.joints.forEach((j, i) => {
    const entry = map[j.name];
    if (entry === undefined) return;
    for (const candidate of Array.isArray(entry) ? entry : [entry]) {
      const hit = byName.get(candidate) ?? byNorm.get(norm(candidate));
      if (hit !== undefined) {
        out[i] = hit;
        return;
      }
    }
  });
  return out;
}

/** 在几套已知命名里挑一套匹配关节最多的；一个都对不上返回 undefined */
export function guessJointMap(source: SkeletonData, target: SkeletonData): JointNameMap | undefined {
  const candidates = [mixamoMap(), mixamoMap(''), bipedMap('Bip01'), bipedMap('Bip001'), unrealMap(), identityMap()];
  let best: JointNameMap | undefined;
  let bestCount = 0;
  for (const c of candidates) {
    const r = resolveJointMap(source, target, c);
    let count = 0;
    for (const v of r) if (v >= 0) count++;
    if (count > bestCount) {
      bestCount = count;
      best = c;
    }
  }
  return bestCount >= 8 ? best : undefined;
}

export interface RetargetOptions {
  /** 标准关节名 → 源关节名。缺省用 guessJointMap 猜 */
  map?: JointNameMap;
  /** 输出采样率。缺省不重采样：沿用源片段各轨道关键帧时刻的并集 */
  fps?: number;
  /** 输出片段名，缺省沿用源片段名 */
  name?: string;
  /**
   * 髋部水平位移怎么处理（片段必须原地播放，位移归内核）：
   *   'detrend'（缺省）= 减去首尾之间的匀速位移，保留原地的重心晃动；
   *   'strip' = 水平位移全部清零；'keep' = 原样保留。
   */
  rootMotion?: 'detrend' | 'strip' | 'keep';
  /** 是否按静止骨方向校正两副骨架静止姿势的差异。缺省 true */
  restCorrection?: boolean;
  /**
   * 躯干（hips / spine / chest / upper_chest / neck）要不要也做上面的校正。缺省 true。
   * 已知两副骨架静止时躯干都是直立的就给 false：躯干的骨方向取决于关节放在身体的哪个深度，不是姿势。
   * 例如 MHR 的脊柱根长在骨盆后面，"骨盆 → 脊柱根"的方向和标准骨架差 58°，照着校正的话骨盆每一帧都往后翻 58°，
   * 上胸再折回来，人是佝偻的。
   */
  trunkCorrection?: boolean;
  /**
   * 是否用"髋→头、右肩→左肩"自动对齐两副骨架的坐标系。缺省 true。
   * 已知源骨架和目标同一套轴（Y 向上、面朝 +Z、左手 +X，例如 SMPL）时给 false：
   * 源骨架的脊柱在静止姿势里本来就前后倾几度，自动对齐会把这几度当成坐标系差异，让整段动作跟着歪。
   */
  alignFrames?: boolean;
}

/** 标准骨架里每个关节用来定"骨方向"的子关节链（取第一个映射得上的） */
const DIRECTION_CHILDREN: Record<string, string[]> = {
  hips: ['spine', 'chest', 'upper_chest', 'neck'],
  spine: ['chest', 'upper_chest', 'neck'],
  chest: ['upper_chest', 'neck'],
  upper_chest: ['neck', 'head'],
  neck: ['head'],
};
for (const s of ['l', 'r']) {
  DIRECTION_CHILDREN[`clavicle_${s}`] = [`upperarm_${s}`];
  DIRECTION_CHILDREN[`upperarm_${s}`] = [`lowerarm_${s}`];
  DIRECTION_CHILDREN[`lowerarm_${s}`] = [`hand_${s}`];
  DIRECTION_CHILDREN[`hand_${s}`] = [`fingers_${s}`];
  DIRECTION_CHILDREN[`thigh_${s}`] = [`calf_${s}`];
  DIRECTION_CHILDREN[`calf_${s}`] = [`foot_${s}`];
  DIRECTION_CHILDREN[`foot_${s}`] = [`toe_${s}`];
}

/** 躯干的关节（见 RetargetOptions.trunkCorrection） */
const TRUNK = new Set(['hips', 'spine', 'chest', 'upper_chest', 'neck']);

/** 需要第二根轴来定滚转的关节：手用拇指 */
const SECOND_AXIS_CHILD: Record<string, string> = { hand_l: 'thumb_l', hand_r: 'thumb_r' };

interface Frame {
  up: Vec3;
  left: Vec3;
  forward: Vec3;
}

/** 由静止姿势估出骨架自己的"上 / 左 / 前"三根轴 */
function bodyFrame(positions: (Vec3 | undefined)[], index: (name: string) => number): Frame | undefined {
  const hips = positions[index('hips')];
  const top = positions[index('head')] ?? positions[index('neck')];
  const sl = positions[index('upperarm_l')] ?? positions[index('thigh_l')];
  const sr = positions[index('upperarm_r')] ?? positions[index('thigh_r')];
  if (!hips || !top || !sl || !sr) return undefined;
  const up = normalize(sub(top, hips));
  const left = perpendicular(sub(sl, sr), up);
  return { up, left, forward: cross(left, up) };
}

/**
 * 把 source 骨架上的 clip 重定向到 target（标准骨架）上。
 * 源和目标都要求静止姿势大致是站立、手臂展开或下垂的中立姿势。
 */
export function retargetClip(
  source: SkeletonData,
  clip: ClipData,
  target: SkeletonData,
  options: RetargetOptions = {},
): ClipData {
  const map = options.map ?? guessJointMap(source, target);
  if (!map) throw new Error(`认不出源骨架 ${source.name} 的命名方式，请显式给出 map`);
  const srcOf = resolveJointMap(source, target, map);
  const nT = target.joints.length;
  const tIndex = (name: string): number => target.joints.findIndex((j) => j.name === name);

  // 静止姿势
  const srcPose = createPose(source);
  const srcWorld = computeWorldMatrices(source, srcPose);
  const tgtPose = createPose(target);
  const tgtWorld = computeWorldMatrices(target, tgtPose);
  const srcRestRot: Quat[] = source.joints.map((_, i) => matRotation(srcWorld, i * 16));
  const srcRestPos: Vec3[] = source.joints.map((_, i) => matPosition(srcWorld, i * 16));
  const tgtRestRot: Quat[] = target.joints.map((_, i) => matRotation(tgtWorld, i * 16));
  const tgtRestPos: Vec3[] = target.joints.map((_, i) => matPosition(tgtWorld, i * 16));

  // 坐标系对齐：F 把源骨架的模型轴转到目标的模型轴
  const srcMapped: (Vec3 | undefined)[] = [];
  for (let i = 0; i < nT; i++) srcMapped.push(srcOf[i]! >= 0 ? srcRestPos[srcOf[i]!] : undefined);
  const fs = bodyFrame(srcMapped, tIndex);
  const ft = bodyFrame(tgtRestPos, tIndex);
  let F: Quat = [0, 0, 0, 1];
  if (fs && ft && options.alignFrames !== false) {
    F = qNormalize(
      qMul(qFromBasis(ft.left, ft.up, ft.forward), qConj(qFromBasis(fs.left, fs.up, fs.forward))),
    );
  }
  const Fc = qConj(F);

  // 腿长比例 → 髋位移缩放
  const legLength = (pos: (Vec3 | undefined)[]): number | undefined => {
    let sum = 0;
    let count = 0;
    for (const s of ['l', 'r']) {
      const a = pos[tIndex(`thigh_${s}`)];
      const b = pos[tIndex(`calf_${s}`)];
      const c = pos[tIndex(`foot_${s}`)];
      if (a && b && c) {
        sum += distance(a, b) + distance(b, c);
        count++;
      }
    }
    return count ? sum / count : undefined;
  };
  const ls = legLength(srcMapped);
  const lt = legLength(tgtRestPos);
  const posScale = ls && lt && ls > 1e-6 ? lt / ls : 1;

  // 静止姿势校正：C[i] 把源骨的静止方向转到目标骨的静止方向
  const correction: Quat[] = [];
  for (let i = 0; i < nT; i++) {
    let c: Quat = [0, 0, 0, 1];
    const children = DIRECTION_CHILDREN[target.joints[i]!.name];
    const trunk = TRUNK.has(target.joints[i]!.name);
    if (options.restCorrection !== false && !(trunk && options.trunkCorrection === false) && srcOf[i]! >= 0 && children) {
      for (const childName of children) {
        const ci = tIndex(childName);
        if (ci < 0 || srcOf[ci]! < 0) continue;
        const ds = qRotate(F, sub(srcRestPos[srcOf[ci]!]!, srcRestPos[srcOf[i]!]!));
        const dt = sub(tgtRestPos[ci]!, tgtRestPos[i]!);
        if (Math.hypot(ds[0], ds[1], ds[2]) > 1e-6 && Math.hypot(dt[0], dt[1], dt[2]) > 1e-6) {
          c = qFromTo(ds, dt);
          // 手：再用拇指的方位定住绕手骨的滚转，否则掌心朝向（也就是剑身方向）对不上
          const second = SECOND_AXIS_CHILD[target.joints[i]!.name];
          const si = second ? tIndex(second) : -1;
          if (si >= 0 && srcOf[si]! >= 0) {
            const ds2 = qRotate(F, sub(srcRestPos[srcOf[si]!]!, srcRestPos[srcOf[i]!]!));
            const dt2 = sub(tgtRestPos[si]!, tgtRestPos[i]!);
            if (length(cross(ds, ds2)) > 1e-6 && length(cross(dt, dt2)) > 1e-6) c = qFromPairs(ds, ds2, dt, dt2);
          }
        }
        break;
      }
    }
    correction.push(c);
  }

  const unlooped: ClipData = { ...clip, loop: false };
  const hipsT = tIndex('hips');
  const hipsS = hipsT >= 0 ? srcOf[hipsT]! : -1;

  let stamps: number[];
  if (options.fps !== undefined) {
    const n = Math.max(1, Math.round(clip.duration * options.fps));
    stamps = Array.from({ length: n + 1 }, (_, f) => (f / n) * clip.duration);
  } else {
    const set = new Set<number>([0, clip.duration]);
    for (const track of clip.tracks) {
      for (const tr of [track.t, track.r, track.s]) {
        if (tr) for (const t of tr.times) if (t > 0 && t < clip.duration) set.add(t);
      }
    }
    stamps = [...set].sort((a, b) => a - b);
  }
  const frames = stamps.length - 1;
  const times = new Float32Array(stamps);
  const rot: Float32Array[] = [];
  for (let i = 0; i < nT; i++) rot.push(new Float32Array((frames + 1) * 4));
  const hipsDelta: Vec3[] = [];
  const worldRot: Quat[] = new Array<Quat>(nT);

  for (let f = 0; f <= frames; f++) {
    // 按非循环采样：最后一帧取片段末尾，不折回 0
    sampleClip(source, unlooped, times[f]!, srcPose);
    computeWorldMatrices(source, srcPose, srcWorld);
    for (let i = 0; i < nT; i++) {
      const joint = target.joints[i]!;
      const parentRot: Quat = joint.parent < 0 ? [0, 0, 0, 1] : worldRot[joint.parent]!;
      const s = srcOf[i]!;
      let w: Quat;
      if (s >= 0) {
        const delta = qMul(F, qMul(qMul(matRotation(srcWorld, s * 16), qConj(srcRestRot[s]!)), Fc));
        w = qNormalize(qMul(delta, qMul(qConj(correction[i]!), tgtRestRot[i]!)));
      } else {
        w = qNormalize(qMul(parentRot, joint.rest.r));
      }
      worldRot[i] = w;
      const local = qNormalize(qMul(qConj(parentRot), w));
      rot[i]!.set(local, f * 4);
    }
    if (hipsS >= 0) {
      const d = sub(matPosition(srcWorld, hipsS * 16), srcRestPos[hipsS]!);
      hipsDelta.push(scale(qRotate(F, d), posScale));
    }
  }

  // 髋位移：按选项去掉水平方向的整体位移
  const mode = options.rootMotion ?? 'detrend';
  if (hipsDelta.length > 0 && mode !== 'keep') {
    const first = hipsDelta[0]!;
    const last = hipsDelta[hipsDelta.length - 1]!;
    hipsDelta.forEach((d, f) => {
      if (mode === 'strip') {
        d[0] = 0;
        d[2] = 0;
      } else {
        const k = clip.duration > 0 ? times[f]! / clip.duration : 0;
        d[0] -= (last[0] - first[0]) * k;
        d[2] -= (last[2] - first[2]) * k;
      }
    });
  }

  const tracks: JointTracks[] = [];
  for (let i = 0; i < nT; i++) {
    if (srcOf[i]! < 0) continue;
    const values = rot[i]!;
    for (let f = 1; f <= frames; f++) {
      const a = (f - 1) * 4;
      const b = f * 4;
      if (
        values[a]! * values[b]! + values[a + 1]! * values[b + 1]! + values[a + 2]! * values[b + 2]! + values[a + 3]! * values[b + 3]! <
        0
      ) {
        for (let c = 0; c < 4; c++) values[b + c] = -values[b + c]!;
      }
    }
    const jt: JointTracks = { joint: i, r: { times, values } };
    if (i === hipsT && hipsDelta.length > 0) {
      const tv = new Float32Array((frames + 1) * 3);
      const joint = target.joints[i]!;
      // 髋的父关节（root）没有映射，世界旋转就是它的静止旋转
      const parentRot: Quat = joint.parent < 0 ? [0, 0, 0, 1] : tgtRestRot[joint.parent]!;
      hipsDelta.forEach((d, f) => {
        tv.set(add(joint.rest.t, qRotate(qConj(parentRot), d)), f * 3);
      });
      jt.t = { times, values: tv };
    }
    tracks.push(jt);
  }

  return {
    name: options.name ?? clip.name,
    duration: clip.duration,
    loop: clip.loop,
    tracks,
    markers: clip.markers.map((m) => ({ ...m })),
  };
}
