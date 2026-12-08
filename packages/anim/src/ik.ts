// 运行期 IK：两骨 IK（脚贴地、双手兵器的副手）和瞄准（看向目标）。
// 都是"在已有姿势上修正"：读 world（由 computeWorldMatrices 得到），改写 pose 的局部旋转。
// 改完后调用方需要重新 computeWorldMatrices。假设关节链上没有缩放。

import type { Quat, SkeletonData, Vec3 } from '@dream/format';
import {
  addScaled,
  clamp,
  distance,
  matPosition,
  matRotation,
  normalize,
  perpendicular,
  qClampAngle,
  qConj,
  qFromTo,
  qMul,
  qNormalize,
  qRotate,
  qSlerp,
  sub,
} from './math';
import type { Pose } from './pose';

export interface TwoBoneChain {
  /** 上段关节（大腿 / 上臂） */
  upper: number;
  /** 下段关节（小腿 / 前臂） */
  lower: number;
  /** 末端关节（脚 / 手） */
  end: number;
}

export interface TwoBoneOptions {
  /** 肘/膝指向的方向（与 world 同空间）。缺省沿用当前姿势的弯曲方向 */
  pole?: Vec3;
  /** 0..1，缺省 1 */
  weight?: number;
  /** 末端关节在 world 空间里的目标朝向；缺省保持末端的局部旋转不变 */
  endRotation?: Quat;
}

/**
 * 纯几何的两骨解：给定根位置、目标、两段骨长和极向量，返回中间关节（肘/膝）的位置。
 * 目标超出可达范围时夹到几乎伸直。
 */
export function twoBoneMid(root: Vec3, target: Vec3, lenA: number, lenB: number, pole: Vec3): Vec3 {
  const w = normalize(sub(target, root), [0, -1, 0]);
  const d = clamp(distance(root, target), Math.abs(lenA - lenB) + 1e-4, (lenA + lenB) * 0.9995);
  const p = perpendicular(pole, w);
  const cosA = clamp((lenA * lenA + d * d - lenB * lenB) / (2 * lenA * d), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  return [
    root[0] + lenA * (cosA * w[0] + sinA * p[0]),
    root[1] + lenA * (cosA * w[1] + sinA * p[1]),
    root[2] + lenA * (cosA * w[2] + sinA * p[2]),
  ];
}

function getQuat(pose: Pose, j: number): Quat {
  return [pose.r[j * 4]!, pose.r[j * 4 + 1]!, pose.r[j * 4 + 2]!, pose.r[j * 4 + 3]!];
}

function setQuat(pose: Pose, j: number, q: Quat): void {
  pose.r[j * 4] = q[0];
  pose.r[j * 4 + 1] = q[1];
  pose.r[j * 4 + 2] = q[2];
  pose.r[j * 4 + 3] = q[3];
}

function parentRotation(skeleton: SkeletonData, world: Float32Array, joint: number): Quat {
  const p = skeleton.joints[joint]!.parent;
  return p < 0 ? [0, 0, 0, 1] : matRotation(world, p * 16);
}

/**
 * 两骨 IK：让 chain.end 到达 target（与 world 同空间）。
 * 返回末端离目标还差多远（够不着时大于 0）。
 */
export function solveTwoBoneIK(
  skeleton: SkeletonData,
  pose: Pose,
  world: Float32Array,
  chain: TwoBoneChain,
  target: Vec3,
  options: TwoBoneOptions = {},
): number {
  const weight = options.weight ?? 1;
  if (weight <= 0) return 0;
  const A = matPosition(world, chain.upper * 16);
  const B = matPosition(world, chain.lower * 16);
  const C = matPosition(world, chain.end * 16);
  const lenA = distance(A, B);
  const lenB = distance(B, C);
  const reach = lenA + lenB;
  // 极向量：没给就沿用当前肘/膝偏离"根→末端连线"的方向
  const line = normalize(sub(C, A), [0, -1, 0]);
  const pole = options.pole ?? perpendicular(sub(B, A), line);
  const mid = twoBoneMid(A, target, lenA, lenB, pole);
  const w = normalize(sub(target, A), [0, -1, 0]);
  const d = Math.min(distance(A, target), reach * 0.9995);
  const end = addScaled(A, w, d);

  const upperRot = matRotation(world, chain.upper * 16);
  const lowerRot = matRotation(world, chain.lower * 16);
  const endRot = matRotation(world, chain.end * 16);
  const d1 = qFromTo(sub(B, A), sub(mid, A));
  const newUpper = qMul(d1, upperRot);
  const lowerDir = qRotate(d1, sub(C, B));
  const d2 = qFromTo(lowerDir, sub(end, mid));
  const newLower = qMul(d2, qMul(d1, lowerRot));
  const newEnd = options.endRotation ?? qMul(d2, qMul(d1, endRot));

  const parentRot = parentRotation(skeleton, world, chain.upper);
  let localUpper = qNormalize(qMul(qConj(parentRot), newUpper));
  let localLower = qNormalize(qMul(qConj(newUpper), newLower));
  let localEnd = qNormalize(qMul(qConj(newLower), newEnd));
  if (weight < 1) {
    localUpper = qSlerp(getQuat(pose, chain.upper), localUpper, weight);
    localLower = qSlerp(getQuat(pose, chain.lower), localLower, weight);
    localEnd = qSlerp(getQuat(pose, chain.end), localEnd, weight);
  }
  setQuat(pose, chain.upper, localUpper);
  setQuat(pose, chain.lower, localLower);
  if (options.endRotation) setQuat(pose, chain.end, localEnd);
  return Math.max(0, distance(A, target) - reach);
}

export interface AimOptions {
  /** 关节局部空间里要对准目标的轴。缺省 +Z（头的正前方） */
  axis?: Vec3;
  /** 0..1，缺省 1 */
  weight?: number;
  /** 最多转多少弧度。缺省 70° */
  maxAngle?: number;
}

/** 瞄准：转动 joint，让它的 axis 指向 target（与 world 同空间）。用于头看向目标 */
export function aimJoint(
  skeleton: SkeletonData,
  pose: Pose,
  world: Float32Array,
  joint: number,
  target: Vec3,
  options: AimOptions = {},
): void {
  const weight = options.weight ?? 1;
  if (weight <= 0) return;
  const rot = matRotation(world, joint * 16);
  const pos = matPosition(world, joint * 16);
  const current = qRotate(rot, options.axis ?? [0, 0, 1]);
  const desired = normalize(sub(target, pos), current);
  let delta = qClampAngle(qFromTo(current, desired), options.maxAngle ?? (70 * Math.PI) / 180);
  if (weight < 1) delta = qSlerp([0, 0, 0, 1], delta, weight);
  const parentRot = parentRotation(skeleton, world, joint);
  setQuat(pose, joint, qNormalize(qMul(qConj(parentRot), qMul(delta, rot))));
}

/**
 * 看向目标：把转动分摊到一串关节上（例如 [neck, head]），最后一个关节的 axis 对准 target。
 * joints 必须是自上而下相连的父子链。weights 是每个关节承担的比例，缺省均分。
 */
export function lookAt(
  skeleton: SkeletonData,
  pose: Pose,
  world: Float32Array,
  joints: number[],
  target: Vec3,
  options: AimOptions & { weights?: number[] } = {},
): void {
  const n = joints.length;
  if (n === 0) return;
  const last = joints[n - 1]!;
  const rot = matRotation(world, last * 16);
  const pos = matPosition(world, last * 16);
  const current = qRotate(rot, options.axis ?? [0, 0, 1]);
  const desired = normalize(sub(target, pos), current);
  let total = qClampAngle(qFromTo(current, desired), options.maxAngle ?? (70 * Math.PI) / 180);
  total = qSlerp([0, 0, 0, 1], total, options.weight ?? 1);
  // 每个关节在世界空间里转 total 的一部分；从根到梢累乘
  let applied: Quat = [0, 0, 0, 1];
  let sum = 0;
  for (let i = 0; i < n; i++) sum += options.weights?.[i] ?? 1 / n;
  let acc = 0;
  let parentRot = parentRotation(skeleton, world, joints[0]!);
  for (let i = 0; i < n; i++) {
    const j = joints[i]!;
    acc += (options.weights?.[i] ?? 1 / n) / (sum || 1);
    const upTo = qSlerp([0, 0, 0, 1], total, Math.min(1, acc));
    const jointRot = matRotation(world, j * 16);
    // 这个关节的新世界旋转 = upTo·旧世界旋转；它的父关节已经转了 applied
    const newWorld = qMul(upTo, jointRot);
    const newParent = qMul(applied, parentRot);
    setQuat(pose, j, qNormalize(qMul(qConj(newParent), newWorld)));
    applied = upTo;
    parentRot = jointRot;
  }
}
