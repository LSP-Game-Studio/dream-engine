// 关节体检：把一个局部姿势里的肩、肘、前臂、腕读成解剖学角度，并对照生理范围。
//
// 写动作的人（和求解器）只在关键姿势上做约束；拍与拍之间是局部旋转的插值，
// 中间帧可能拧过头。这里按**采样出来的姿势**逐帧量，测试里对全部代码片段跑一遍（anatomy.test.ts），
// 陈列页和调试脚本也可以直接调。
//
// 角度的定义（度；左右臂同一套读数，右臂按镜像换算）：
//   肘   flex        屈曲。0 = 伸直，正 = 向前折；负 = 反关节
//        offPlane    前臂偏出铰链平面的角度（肘只有一个自由度，应当接近 0）
//   前臂 pronation   手相对上臂铰链系绕前臂轴的总扭转。0 = 中立位（垂臂时掌心朝大腿、拳眼朝前），
//                    正 = 旋前（拳眼转向身体内侧 / 掌心转向后），负 = 旋后
//        wristTwist  其中压在腕关节这一个点上的那部分（其余由前臂关节分担，蒙皮时沿前臂摊开）
//   腕   extension   正 = 背伸（手背方向），负 = 掌屈
//        radial      正 = 桡偏（拇指一侧），负 = 尺偏（小指一侧）
//   肩   elevation   上臂与"垂直向下"的夹角。0 = 垂臂，90 = 平举，180 = 上举
//        behind      上臂在冠状面后方多少度（后伸 / 水平外展过头）。负 = 在身前
//        across      上臂越过矢状面伸向对侧多少度（内收过头）。负 = 在身体同侧
//        internal    肱骨绕自身轴的旋转，零位 = 从垂臂中立位沿最短弧摆到当前方向。正 = 内旋，负 = 外旋
//                    （上臂接近竖直上举时这个零位不稳定，elevation > 150° 时不判）
//   握剑 bladeToForearm  剑身（柄 → 尖）与前臂延长线（肘 → 腕）的夹角。正握、腕在范围内时落在 10°–115° 之间：
//                    再小就是腕尺偏过头把剑"接"在前臂上，再大就是剑身折回肘那一侧——看上去像反握
//        thumbSide   剑身在手的拳眼一侧的分量（−1..1）。正握必须为正

import type { Quat, Vec3 } from '@dream/format';
import { DEG, clamp, cross, dot, normalize, perpendicular, qConj, qFromPairs, qFromTo, qMul, qNormalize, qRotate } from './math';
import type { Pose } from './pose';
import type { HumanoidRig } from './skeleton';

export interface ArmAngles {
  elbow: { flex: number; offPlane: number };
  forearm: { pronation: number; wristTwist: number };
  wrist: { extension: number; radial: number };
  shoulder: { elevation: number; behind: number; across: number; internal: number };
  grip: { bladeToForearm: number; thumbSide: number };
}

/** 生理范围（度）。每一项是 [下限, 上限] */
export interface ArmLimits {
  /** 肘屈曲 */
  elbowFlex: [number, number];
  /** 肘偏出铰链平面（绝对值上限） */
  elbowOffPlane: number;
  /** 前臂总扭转：[−旋后上限, 旋前上限] */
  pronation: [number, number];
  /** 压在腕关节一个点上的扭转（绝对值上限） */
  wristTwist: number;
  /** 腕：[−掌屈上限, 背伸上限] */
  wristExtension: [number, number];
  /** 腕：[−尺偏上限, 桡偏上限] */
  wristRadial: [number, number];
  /** 上臂在冠状面后方的上限 */
  shoulderBehind: number;
  /** 上臂越过矢状面伸向对侧的上限：上臂在身前时 / 在身后时 */
  shoulderAcrossFront: number;
  shoulderAcrossBack: number;
  /** 肱骨轴向旋转：[−外旋上限, 内旋上限] */
  shoulderInternal: [number, number];
  /** 剑身与前臂延长线的夹角（只在握剑时判） */
  bladeToForearm: [number, number];
}

/**
 * 通用的生理上限：人做得到、但已经到头的位置。出招的极限帧可以顶到这里。
 * 数值取自常见的关节活动度表（肘 0–150、前臂旋前/旋后各 80–90、腕掌屈 80 / 背伸 70 / 桡偏 20 / 尺偏 30–35、
 * 肩后伸 50–60、内旋 90 / 外旋 90）。两处比表上宽：
 *   尺偏放到 40——握剑挂点把剑身固定在手里，真人握剑时剑柄还能在掌心里转一点，这部分只能算在腕上；
 *   上臂后伸放到 65——这里是相对上胸量的，肩胛的活动（锁骨关节的转动）也算在里面。
 */
export const ARM_LIMITS: ArmLimits = {
  elbowFlex: [-5, 150],
  elbowOffPlane: 6,
  pronation: [-90, 90],
  wristTwist: 50,
  wristExtension: [-70, 70],
  wristRadial: [-40, 30],
  shoulderBehind: 65,
  shoulderAcrossFront: 50,
  shoulderAcrossBack: 20,
  shoulderInternal: [-90, 100],
  bladeToForearm: [10, 115],
};

/**
 * 持续循环的片段（待机、跑）用的"舒服"范围：这些姿势一做就是几十秒，不能挂在关节的尽头上。
 * 前臂旋前留得宽（掌心朝下本来就是接近旋前到头的日常姿势，立掌、按掌都要用），腕和肩内外旋收得紧。
 */
export const ARM_LIMITS_RELAXED: ArmLimits = {
  elbowFlex: [3, 140],
  elbowOffPlane: 6,
  pronation: [-75, 85],
  wristTwist: 45,
  wristExtension: [-50, 50],
  wristRadial: [-30, 25],
  shoulderBehind: 60,
  shoulderAcrossFront: 35,
  shoulderAcrossBack: 10,
  shoulderInternal: [-60, 75],
  bladeToForearm: [20, 105],
};

function quatAt(pose: Pose, joint: number): Quat {
  const o = joint * 4;
  return [pose.r[o]!, pose.r[o + 1]!, pose.r[o + 2]!, pose.r[o + 3]!];
}

/** q 绕单位轴 axis 的扭转分量（弧度，−π..π）：q = 摆动 · 扭转 */
function twistAbout(q: Quat, axis: Vec3): number {
  let a = 2 * Math.atan2(q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2], q[3]);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function twistQuat(axis: Vec3, rad: number): Quat {
  const s = Math.sin(rad / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(rad / 2)];
}

const asinDeg = (x: number): number => Math.asin(clamp(x, -1, 1)) / DEG;

/** 一条手臂在静止姿势下的骨方向（各自关节的局部系）和握剑挂点里的剑身方向 */
export interface ArmAxes {
  /** 左 +1，右 −1：右臂的转角按镜像换算成左臂的读数 */
  sx: number;
  /** 上臂骨方向（肩 → 肘） */
  upper: Vec3;
  /** 前臂骨方向（肘 → 腕） */
  fore: Vec3;
  /** 手骨方向（腕 → 指根） */
  hand: Vec3;
  /** 剑身方向（柄 → 尖），腕关节的局部系；骨架没有握剑挂点时为 null */
  blade: Vec3 | null;
}

export function armAxes(rig: HumanoidRig, side: 'l' | 'r'): ArmAxes {
  const rest = (name: 'lowerarm' | 'hand' | 'fingers'): Vec3 => rig.skeleton.joints[rig.index[`${name}_${side}`]]!.rest.t;
  const sx = side === 'l' ? 1 : -1;
  const lat: Vec3 = [sx, 0, 0];
  const socket = rig.skeleton.sockets.find((s) => s.name === `weapon_${side}`);
  return {
    sx,
    upper: normalize(rest('lowerarm'), lat),
    fore: normalize(rest('hand'), lat),
    hand: normalize(rest('fingers'), lat),
    blade: socket ? qRotate(socket.offset.r, [0, 1, 0]) : null,
  };
}

/**
 * 由四个关节的局部旋转量一条手臂。求解器挑肘向时也调它，所以不依赖 Pose。
 * qClav / qUpper / qLower / qHand = 锁骨、上臂、前臂、手相对各自父关节的旋转。
 */
export function measureArmRotations(axes: ArmAxes, qClav: Quat, qUpper: Quat, qLower: Quat, qHand: Quat): ArmAngles {
  const { sx, upper: axisA, fore: axisB, hand: axisH } = axes;
  const lat: Vec3 = [sx, 0, 0];

  // ── 肘 ──
  // 铰链轴与求解器一致：T 字站姿下"掌心朝下时的前方"是 +Z，肘向前折
  const hinge = normalize(cross([0, 0, -1], axisA));
  const front = cross(hinge, axisA);
  const fore = qRotate(qLower, axisB);
  const flex = Math.atan2(dot(fore, front), dot(fore, axisA)) / DEG;
  const offPlane = asinDeg(dot(fore, hinge));

  // ── 前臂扭转 ──
  const twistLower = twistAbout(qLower, axisB);
  const twistHand = twistAbout(qHand, axisB);
  let total = twistLower + twistHand;
  if (total > Math.PI) total -= 2 * Math.PI;
  if (total < -Math.PI) total += 2 * Math.PI;
  const pronation = (sx * total) / DEG;
  const wristTwist = (sx * twistHand) / DEG;

  // ── 腕 ──
  // 去掉扭转后剩下的摆动：手骨在"拧到位的前臂末端"坐标系里的方向
  const swing = qMul(qConj(twistQuat(axisB, twistHand)), qHand);
  const hand = qRotate(swing, axisH);
  const dorsal = normalize(perpendicular([0, 1, 0], axisB));
  const thumb = normalize(perpendicular([0, 0, 1], axisB));
  const extension = asinDeg(dot(hand, dorsal)) - asinDeg(dot(axisH, dorsal));
  const radial = asinDeg(dot(hand, thumb)) - asinDeg(dot(axisH, thumb));

  // ── 肩（相对上胸：锁骨的耸肩 / 前送算在肩的活动里） ──
  const rArm = qNormalize(qMul(qClav, qUpper));
  const u = qRotate(rArm, axisA);
  const elevation = Math.acos(clamp(-u[1], -1, 1)) / DEG;
  const behind = asinDeg(-u[2]);
  const across = asinDeg(-sx * u[0]);
  // 垂臂中立位：骨朝下，铰链系保持"向前折"
  const neutral = qFromPairs(lat, [0, 0, 1], [0, -1, 0], [0, 0, 1]);
  const reference = qMul(qFromTo(qRotate(neutral, axisA), u), neutral);
  const internal = (sx * twistAbout(qNormalize(qMul(qConj(reference), rArm)), axisA)) / DEG;

  // ── 握剑 ──
  let bladeToForearm = 0;
  let thumbSide = 0;
  if (axes.blade) {
    thumbSide = dot(axes.blade, normalize(perpendicular([0, 0, 1], axisH)));
    bladeToForearm = Math.acos(clamp(dot(qRotate(qHand, axes.blade), axisB), -1, 1)) / DEG;
  }

  return {
    elbow: { flex, offPlane },
    forearm: { pronation, wristTwist },
    wrist: { extension, radial },
    shoulder: { elevation, behind, across, internal },
    grip: { bladeToForearm, thumbSide },
  };
}

/** 量一条手臂。pose 是局部姿势（sampleClip 的结果） */
export function measureArm(rig: HumanoidRig, pose: Pose, side: 'l' | 'r'): ArmAngles {
  return measureArmRotations(
    armAxes(rig, side),
    quatAt(pose, rig.index[`clavicle_${side}`]),
    quatAt(pose, rig.index[`upperarm_${side}`]),
    quatAt(pose, rig.index[`lowerarm_${side}`]),
    quatAt(pose, rig.index[`hand_${side}`]),
  );
}

/** 肱骨轴向旋转的零位在上举过顶时不稳定，那时不判 */
function internalIsDefined(a: ArmAngles): boolean {
  return a.shoulder.elevation <= 150;
}

/**
 * 这条手臂离范围的边有多近：各项读数除以各自的上限，取最大的。≤ 1 = 全部在范围内。
 * 只算随肘向变化的那几项（腕、前臂扭转、肩），肘的屈曲由手的位置决定，不在此列。
 */
export function armStrain(a: ArmAngles, limits: ArmLimits): number {
  const ratio = (v: number, [lo, hi]: [number, number]): number => (v >= 0 ? v / hi : v / lo);
  let s = Math.max(
    ratio(a.forearm.pronation, limits.pronation),
    Math.abs(a.forearm.wristTwist) / limits.wristTwist,
    // 腕的屈伸和尺桡偏合起来看：两样都顶到头是做不到的（活动范围近似一个椭圆）
    Math.hypot(ratio(a.wrist.extension, limits.wristExtension), ratio(a.wrist.radial, limits.wristRadial)),
    a.shoulder.behind / limits.shoulderBehind,
    a.shoulder.across / (a.shoulder.behind > 0 ? limits.shoulderAcrossBack : limits.shoulderAcrossFront),
  );
  if (internalIsDefined(a)) s = Math.max(s, ratio(a.shoulder.internal, limits.shoulderInternal));
  return s;
}

export interface LimitViolation {
  /** 哪一项，例如 'wrist.extension' */
  what: string;
  value: number;
  /** 越过的那条界 */
  limit: number;
}

/** 对照范围，返回越界的项（空数组 = 全部在范围内）。armed = 这只手握着剑 */
export function checkArm(a: ArmAngles, limits: ArmLimits, armed: boolean): LimitViolation[] {
  const out: LimitViolation[] = [];
  const range = (what: string, value: number, [lo, hi]: [number, number]): void => {
    if (value < lo) out.push({ what, value, limit: lo });
    else if (value > hi) out.push({ what, value, limit: hi });
  };
  const max = (what: string, value: number, hi: number): void => {
    if (value > hi) out.push({ what, value, limit: hi });
  };
  range('elbow.flex', a.elbow.flex, limits.elbowFlex);
  max('elbow.offPlane', Math.abs(a.elbow.offPlane), limits.elbowOffPlane);
  range('forearm.pronation', a.forearm.pronation, limits.pronation);
  max('forearm.wristTwist', Math.abs(a.forearm.wristTwist), limits.wristTwist);
  range('wrist.extension', a.wrist.extension, limits.wristExtension);
  range('wrist.radial', a.wrist.radial, limits.wristRadial);
  max('shoulder.behind', a.shoulder.behind, limits.shoulderBehind);
  max('shoulder.across', a.shoulder.across, a.shoulder.behind > 0 ? limits.shoulderAcrossBack : limits.shoulderAcrossFront);
  if (internalIsDefined(a)) range('shoulder.internal', a.shoulder.internal, limits.shoulderInternal);
  if (armed) {
    range('grip.bladeToForearm', a.grip.bladeToForearm, limits.bladeToForearm);
    if (a.grip.thumbSide <= 0) out.push({ what: 'grip.thumbSide', value: a.grip.thumbSide, limit: 0 });
  }
  return out;
}

// ───────────────────────── 剑与身体的间隙 ─────────────────────────

function closestOnSegments(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  // 两条线段之间的最短距离（Ericson, Real-Time Collision Detection 5.1.9）
  const d1: Vec3 = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]];
  const d2: Vec3 = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]];
  const r: Vec3 = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;
  if (a <= 1e-12 && e <= 1e-12) return Math.hypot(r[0], r[1], r[2]);
  if (a <= 1e-12) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-12) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > 1e-12 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  return Math.hypot(r[0] + d1[0] * s - d2[0] * t, r[1] + d1[1] * s - d2[1] * t, r[2] + d1[2] * s - d2[2] * t);
}

export interface SwordClearance {
  /** 剑（含剑柄）离身体最近处的间隙（米）。负 = 穿进去了 */
  clearance: number;
  /** 离得最近的是哪一块：'torso' / 'pelvis' / 'head' / 'thigh_l' / 'calf_r' …… */
  part: string;
  /** 剑上最低点的高度（米）。负 = 戳进地里 */
  lowest: number;
}

/**
 * 剑（从柄尾到剑尖的线段）与自己身体的间隙。world = computeWorldMatrices 的结果（模型空间）。
 * from / to 是沿挂点 +Y（剑身方向）的距离：柄尾是负的，剑尖是正的。
 * 身体用胶囊近似：躯干、骨盆、头、两条大腿和小腿（握剑的手臂不算——手本来就贴着剑）。
 */
export function swordClearance(
  rig: HumanoidRig,
  world: Float32Array,
  side: 'l' | 'r',
  from: number,
  to: number,
): SwordClearance {
  const k = rig.proportions.height / 1.75;
  const socket = rig.skeleton.sockets.find((s) => s.name === `weapon_${side}`);
  if (!socket) throw new Error(`骨架没有挂点 weapon_${side}`);
  const jo = socket.joint * 16;
  const at = (v: Vec3): Vec3 => [
    world[jo]! * v[0] + world[jo + 4]! * v[1] + world[jo + 8]! * v[2] + world[jo + 12]!,
    world[jo + 1]! * v[0] + world[jo + 5]! * v[1] + world[jo + 9]! * v[2] + world[jo + 13]!,
    world[jo + 2]! * v[0] + world[jo + 6]! * v[1] + world[jo + 10]! * v[2] + world[jo + 14]!,
  ];
  const axis = qRotate(socket.offset.r, [0, 1, 0]);
  const o = socket.offset.t;
  const p0 = at([o[0] + axis[0] * from, o[1] + axis[1] * from, o[2] + axis[2] * from]);
  const p1 = at([o[0] + axis[0] * to, o[1] + axis[1] * to, o[2] + axis[2] * to]);
  const J = (name: keyof HumanoidRig['index']): Vec3 => {
    const j = rig.index[name] * 16;
    return [world[j + 12]!, world[j + 13]!, world[j + 14]!];
  };
  const head = J('head');
  const neck = J('neck');
  const up = normalize([head[0] - neck[0], head[1] - neck[1], head[2] - neck[2]]);
  const capsules: [string, Vec3, Vec3, number][] = [
    ['torso', J('hips'), J('upper_chest'), rig.proportions.bodyDepth],
    ['pelvis', J('thigh_l'), J('thigh_r'), 0.09 * k],
    ['shoulders', J('upperarm_l'), J('upperarm_r'), 0.07 * k],
    ['head', head, [head[0] + up[0] * 0.1 * k, head[1] + up[1] * 0.1 * k, head[2] + up[2] * 0.1 * k], 0.1 * k],
    ['thigh_l', J('thigh_l'), J('calf_l'), 0.078 * k],
    ['calf_l', J('calf_l'), J('foot_l'), 0.056 * k],
    ['thigh_r', J('thigh_r'), J('calf_r'), 0.078 * k],
    ['calf_r', J('calf_r'), J('foot_r'), 0.056 * k],
  ];
  let clearance = Infinity;
  let part = '';
  for (const [name, a, b, radius] of capsules) {
    const d = closestOnSegments(p0, p1, a, b) - radius;
    if (d < clearance) {
      clearance = d;
      part = name;
    }
  }
  return { clearance, part, lowest: Math.min(p0[1], p1[1]) };
}
