// 姿势描述语言：用"人话"写关键姿势，烘焙成 ClipData。
//
// ── 书写约定 ────────────────────────────────────────────────────────────
// 姿势语言里的向量一律是 **RUF = [右, 上, 前]**（角色自己的右手边、头顶、面朝方向），单位米或方向。
// 角度一律是度，**正值 = 向前 / 向右**：
//   bend  前俯为正（后仰为负）
//   twist 向右转为正（从头顶看顺时针）
//   side  向右侧倾为正
// （骨架的模型空间是 +X = 左，求解器内部做换算；写姿势的人只需要想"右、上、前"。）
//
// "身体空间" = 角色根的坐标系：原点在两脚之间的地面，前就是角色朝向。位移归内核，片段原地播放。
//
// 一个姿势（PoseSpec）由这些部分组成：
//   hips   骨盆的位置偏移（相对静止站姿）和转动。重心移动、下沉、拧腰都写在这里
//   torso  上身在骨盆基础上再加多少弯/拧/侧倾，按 30% / 35% / 35% 分给 spine / chest / upper_chest
//          （前俯和侧倾都按身体空间算：不管腰拧了多少，bend 永远是朝角色正前方俯）
//   look   头看向的方向（身体空间）。缺省看正前方：身体怎么拧，头都盯着目标。null = 关掉，用 neck/head 的角度
//   armL / armR  手臂：肩→腕的方向 + 伸展程度（或直接给手腕位置），肘的朝向；
//                手的朝向用剑身方向（blade）或指尖/掌心方向给出
//   legL / legR  腿：脚在地面上的位置、朝向、离地高度、提踵；膝盖由 IK 解出，只会向后折
//
// 肘的朝向（pole）可以不写：求解器从"向后下外"出发，自动把肘绕"肩→腕"轴摆到整条手臂都不别扭的位置；
// 写了 pole 就尽量按写的来，只在超限时才摆开。"不别扭"按 anatomy.ts 的 ARM_LIMITS 判：
// 前臂旋前/旋后、腕的屈伸和尺桡偏、**肩的内外旋**（肘尖不能转到身前去——那等于整条手臂反着长）、
// 上臂不过度后伸。初版只看前臂扭转和腕的总摆角，持剑跑的右臂就是这样被解成"肩拧 180°、腕尺偏 57°"的。
// 手的朝向只给了一根轴（剑身、或指尖、或掌心）时，绕这根轴取手腕最放松的那个解。
//
// 手臂在"到达这一拍"的时刻按当时的躯干姿势解成各关节的局部旋转，拍与拍之间插值局部旋转——
// 所以手自然走弧线，并且躯干先动、手臂后到（逐组延迟）时会有自然的跟随。
// 腿每一帧按插值后的骨盆和脚位重新解 IK；双手共握一根柄时，副手也逐帧对齐挂点。
//
// 时间线（ClipBuilder）：key(时刻, 姿势, {缓动, 逐组延迟, 抬脚弧高})，marker(名字, 时刻)，build() 出 ClipData。

import type { ClipData, ClipMarker, JointTracks, Quat, Vec3 } from '@dream/format';
import { ARM_LIMITS, armAxes, armStrain, measureArmRotations } from './anatomy';
import type { ArmAngles, ArmLimits } from './anatomy';
import {
  DEG,
  add,
  addScaled,
  clamp,
  cross,
  distance,
  dot,
  length,
  normalize,
  perpendicular,
  qAxisAngle,
  qClampAngle,
  qConj,
  qFromBasis,
  qFromPairs,
  qMul,
  qNormalize,
  qRotate,
  qSlerp,
  sub,
} from './math';
import type { HumanoidJointName, HumanoidRig } from './skeleton';

/** [右, 上, 前] */
export type Ruf = [number, number, number];

export interface AngleSpec {
  /** 前俯为正（度） */
  bend?: number;
  /** 向右转为正（度） */
  twist?: number;
  /** 向右侧倾为正（度） */
  side?: number;
}

export interface HipsSpec extends AngleSpec {
  /** 骨盆相对静止站姿的位移 [右, 上, 前]（米）。下蹲就是上为负 */
  at?: Ruf;
}

export interface ArmSpec {
  /**
   * dir / pole / blade / fingers / palm 这些方向在哪个坐标系里给：
   * 'body'（缺省）= 身体空间，不随躯干转动；'chest' = 跟着上胸转。
   */
  space?: 'body' | 'chest';
  /** 肩 → 腕的方向 */
  dir?: Ruf;
  /** 伸展程度：腕到肩的距离 / 臂长，0.25..1。缺省 0.97（几乎伸直） */
  reach?: number;
  /** 直接给手腕位置（身体空间的绝对坐标；space 为 'chest' 时是相对上胸关节）。给了它就忽略 dir / reach */
  hand?: Ruf;
  /** 肘指向哪边。缺省向后下外 */
  pole?: Ruf;
  /** 剑身方向（柄 → 尖）。给了它，手就按握剑来定向 */
  blade?: Ruf;
  /** 双手持同一根柄时，左手挂点沿右手柄轴的距离（米）。整段每拍都给，正负号不变。 */
  gripAlong?: number;
  /** 刃口朝向的提示。缺省让手腕尽量顺着前臂 */
  edge?: Ruf;
  /** 指尖方向（空手时用） */
  fingers?: Ruf;
  /** 掌心朝向（空手时用） */
  palm?: Ruf;
  /** 握拳程度 0..1。缺省：握剑 1，空手 0.15 */
  fist?: number;
  /** 耸肩（度） */
  shrug?: number;
  /** 肩向前送（度） */
  forward?: number;
}

export interface LegSpec {
  /** 脚踝在地面上的投影位置 [右, 前]（米，身体空间） */
  at?: [number, number];
  /** 整只脚离地的高度（米） */
  lift?: number;
  /** 脚尖朝向：向右转为正（度）。0 = 正前 */
  yaw?: number;
  /** 提踵为正（以前脚掌为轴，脚跟离地）；为负则是勾脚尖（以脚跟为轴）。度 */
  heel?: number;
  /** 脚向右侧翻为正（度） */
  roll?: number;
  /** 膝盖指向。缺省顺着脚尖和骨盆的朝向 */
  knee?: Ruf;
  /** 额外的脚趾弯曲（度，上翘为正） */
  toe?: number;
}

export interface PoseSpec {
  hips?: HipsSpec;
  torso?: AngleSpec;
  /** 头看向的方向（身体空间）。缺省 [0, 0, 1]；null = 不用注视，改用 neck / head 的角度 */
  look?: Ruf | null;
  /** 注视开启时是叠加在注视结果上的修正；关闭时是相对上胸的角度 */
  neck?: AngleSpec;
  head?: AngleSpec;
  armL?: ArmSpec;
  armR?: ArmSpec;
  legL?: LegSpec;
  legR?: LegSpec;
}

/** 在 base 上按部位覆盖：每个部位里没写的字段沿用 base 的 */
export function pose(base: PoseSpec, ...patches: PoseSpec[]): PoseSpec {
  let out: PoseSpec = { ...base };
  for (const patch of patches) {
    const next: PoseSpec = { ...out };
    if (patch.hips) next.hips = { ...out.hips, ...patch.hips };
    if (patch.torso) next.torso = { ...out.torso, ...patch.torso };
    if (patch.look !== undefined) next.look = patch.look;
    if (patch.neck) next.neck = { ...out.neck, ...patch.neck };
    if (patch.head) next.head = { ...out.head, ...patch.head };
    if (patch.armL) next.armL = mergeArm(out.armL, patch.armL);
    if (patch.armR) next.armR = mergeArm(out.armR, patch.armR);
    if (patch.legL) next.legL = { ...out.legL, ...patch.legL };
    if (patch.legR) next.legR = { ...out.legR, ...patch.legR };
    out = next;
  }
  return out;
}

function mergeArm(base: ArmSpec | undefined, patch: ArmSpec): ArmSpec {
  // 重新摆了手臂（给了 dir 或 hand）就是一条全新的手臂：手的朝向、肘向都不沿用旧的，
  // 否则旧姿势里按身体空间写的"指尖朝前"会被带到一条甩向身后的手臂上
  if (patch.dir || patch.hand) return { ...patch };
  const out: ArmSpec = { ...base, ...patch };
  // 手的定向：blade 与 fingers/palm 互斥
  if (patch.blade && !patch.fingers && !patch.palm) {
    delete out.fingers;
    delete out.palm;
  }
  if ((patch.fingers || patch.palm) && !patch.blade) delete out.blade;
  return out;
}

function mirrorRuf<T extends Ruf | undefined>(v: T): T {
  return (v ? [-v[0], v[1], v[2]] : v) as T;
}

function mirrorAngles<T extends AngleSpec | undefined>(a: T): T {
  if (!a) return a;
  const out = { ...a };
  if (a.twist !== undefined) out.twist = -a.twist;
  if (a.side !== undefined) out.side = -a.side;
  return out;
}

function mirrorArm(a: ArmSpec | undefined): ArmSpec | undefined {
  if (!a) return a;
  const out: ArmSpec = { ...a };
  for (const k of ['dir', 'hand', 'pole', 'blade', 'edge', 'fingers', 'palm'] as const) {
    if (a[k]) out[k] = mirrorRuf(a[k]);
  }
  return out;
}

function mirrorLeg(l: LegSpec | undefined): LegSpec | undefined {
  if (!l) return l;
  const out: LegSpec = { ...l };
  if (l.at) out.at = [-l.at[0], l.at[1]];
  if (l.yaw !== undefined) out.yaw = -l.yaw;
  if (l.roll !== undefined) out.roll = -l.roll;
  if (l.knee) out.knee = mirrorRuf(l.knee);
  return out;
}

/** 左右镜像一个姿势（左手的事换到右手做） */
export function mirrorPose(p: PoseSpec): PoseSpec {
  const out: PoseSpec = {};
  if (p.hips) {
    out.hips = mirrorAngles(p.hips);
    if (p.hips.at) out.hips = { ...out.hips, at: mirrorRuf(p.hips.at) };
  }
  if (p.torso) out.torso = mirrorAngles(p.torso);
  if (p.look !== undefined) out.look = p.look === null ? null : mirrorRuf(p.look);
  if (p.neck) out.neck = mirrorAngles(p.neck);
  if (p.head) out.head = mirrorAngles(p.head);
  const armL = mirrorArm(p.armR);
  const armR = mirrorArm(p.armL);
  const legL = mirrorLeg(p.legR);
  const legR = mirrorLeg(p.legL);
  if (armL) out.armL = armL;
  if (armR) out.armR = armR;
  if (legL) out.legL = legL;
  if (legR) out.legR = legR;
  return out;
}

// ───────────────────────── 缓动 ─────────────────────────

export type EaseName =
  | 'linear'
  | 'in'
  | 'out'
  | 'inOut'
  | 'inCubic'
  | 'outCubic'
  | 'inQuart'
  | 'outQuart'
  | 'inOutSine'
  | 'inBack'
  | 'outBack'
  | 'spline';

/** 缓动函数：s ∈ [0,1] → [0,1]（outBack / inBack 会越界，那是过冲和预备） */
export function ease(name: EaseName, s: number): number {
  switch (name) {
    case 'linear':
    case 'spline':
      return s;
    case 'in':
      return s * s;
    case 'out':
      return 1 - (1 - s) * (1 - s);
    case 'inOut':
      return s < 0.5 ? 4 * s * s * s : 1 - Math.pow(-2 * s + 2, 3) / 2;
    case 'inCubic':
      return s * s * s;
    case 'outCubic':
      return 1 - Math.pow(1 - s, 3);
    case 'inQuart':
      return s * s * s * s;
    case 'outQuart':
      return 1 - Math.pow(1 - s, 4);
    case 'inOutSine':
      return -(Math.cos(Math.PI * s) - 1) / 2;
    case 'inBack':
      return 2.70158 * s * s * s - 1.70158 * s * s;
    case 'outBack':
      return 1 + 2.70158 * Math.pow(s - 1, 3) + 1.70158 * Math.pow(s - 1, 2);
  }
}

// ───────────────────────── 求解：姿势 → 关节量 ─────────────────────────

/** 可以单独设缓动和延迟的部位 */
export type PoseGroup = 'hips' | 'torso' | 'head' | 'armL' | 'armR' | 'handL' | 'handR' | 'legL' | 'legR';

/** 时间线直接插值局部旋转的关节（腿由 IK 逐帧解，不在此列） */
const FK_JOINTS: { name: HumanoidJointName; group: PoseGroup }[] = [
  { name: 'hips', group: 'hips' },
  { name: 'spine', group: 'torso' },
  { name: 'chest', group: 'torso' },
  { name: 'upper_chest', group: 'torso' },
  { name: 'neck', group: 'head' },
  { name: 'head', group: 'head' },
  { name: 'clavicle_l', group: 'armL' },
  { name: 'upperarm_l', group: 'armL' },
  { name: 'lowerarm_l', group: 'armL' },
  { name: 'hand_l', group: 'handL' },
  { name: 'fingers_l', group: 'handL' },
  { name: 'thumb_l', group: 'handL' },
  { name: 'clavicle_r', group: 'armR' },
  { name: 'upperarm_r', group: 'armR' },
  { name: 'lowerarm_r', group: 'armR' },
  { name: 'hand_r', group: 'handR' },
  { name: 'fingers_r', group: 'handR' },
  { name: 'thumb_r', group: 'handR' },
];

const TORSO_SPLIT = [0.3, 0.35, 0.35];
/** 手的旋前/旋后有多少交给前臂关节（其余留在腕关节） */
const FOREARM_TWIST_SHARE = 0.5;
/** 写了肘向时的范围：生理上限，前臂旋前/旋后收到 ±85° */
const LIMITS_POLE: ArmLimits = { ...ARM_LIMITS, pronation: [-85, 85] };
/** 没指定肘向时，自动把前臂扭转收到 ±50° 以内 */
const LIMITS_AUTO: ArmLimits = { ...ARM_LIMITS, pronation: [-50, 50] };

function toModel(v: Ruf): Vec3 {
  return [-v[0], v[1], v[2]];
}

/**
 * 姿势语言的角度 → 四元数：R = Rx(bend)·Rz(side)·Ry(−twist)。
 * 即先绕自身长轴拧（twist），再在父空间里前俯 / 侧倾——所以"前俯"永远朝父空间的正前方，不随 twist 偏向。
 */
function anglesToQuat(a: AngleSpec | undefined): Quat {
  if (!a) return [0, 0, 0, 1];
  const lean = qMul(qAxisAngle([1, 0, 0], (a.bend ?? 0) * DEG), qAxisAngle([0, 0, 1], (a.side ?? 0) * DEG));
  return qMul(lean, qAxisAngle([0, 1, 0], -(a.twist ?? 0) * DEG));
}

/** 让 +Z 指向 dir、+Y 尽量朝上的旋转 */
function lookRotation(dir: Vec3): Quat {
  const z = normalize(dir, [0, 0, 1]);
  const x = normalize(cross([0, 1, 0], z), [1, 0, 0]);
  const y = cross(z, x);
  return qFromBasis(x, y, z);
}

interface LimbSolution {
  rotA: Quat;
  rotB: Quat;
  mid: Vec3;
  /** 目标超出可达范围多少米 */
  over: number;
}

/**
 * 两骨肢体的解析解。所有量在同一个空间（身体空间）里。
 * restDirA / restDirB：两段骨在静止姿势下的方向；restPole：静止姿势下肘/膝指向的方向
 * （手臂是 −Z，腿是 +Z）。铰链轴 = pole × 肢体方向，所以肘只向前折、膝只向后折。
 */
function solveLimb(
  root: Vec3,
  target: Vec3,
  lenA: number,
  lenB: number,
  pole: Vec3,
  restDirA: Vec3,
  restDirB: Vec3,
  restPole: Vec3,
): LimbSolution {
  const raw = distance(root, target);
  const w = normalize(sub(target, root), restDirA);
  const d = clamp(raw, Math.abs(lenA - lenB) + 1e-3, (lenA + lenB) * 0.998);
  const p = perpendicular(pole, w);
  const cosA = clamp((lenA * lenA + d * d - lenB * lenB) / (2 * lenA * d), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  const u: Vec3 = [cosA * w[0] + sinA * p[0], cosA * w[1] + sinA * p[1], cosA * w[2] + sinA * p[2]];
  const mid = addScaled(root, u, lenA);
  const f = normalize(sub(addScaled(root, w, d), mid), w);
  const hinge = normalize(cross(p, w));
  const restHingeA = normalize(cross(restPole, restDirA));
  const restHingeB = normalize(cross(restPole, restDirB));
  return {
    rotA: qFromPairs(restDirA, restHingeA, u, hinge),
    rotB: qFromPairs(restDirB, restHingeB, f, hinge),
    mid,
    over: Math.max(0, raw - (lenA + lenB)),
  };
}

/**
 * 绕 axis 旋转 start，使结果相对 reference 的转角最小。
 * 手只约束了一根轴（剑身、指尖或掌心）时，用它挑出手腕最放松的那个朝向。
 */
function relaxAbout(axis: Vec3, start: Quat, reference: Quat): Quat {
  const p = qConj(reference);
  const c = qMul(p, start)[3];
  const s = qMul(p, qMul([axis[0], axis[1], axis[2], 0], start))[3];
  const half = Math.atan2(s, c);
  return qNormalize(qMul([axis[0] * Math.sin(half), axis[1] * Math.sin(half), axis[2] * Math.sin(half), Math.cos(half)], start));
}

/** 手绕前臂转的角度，归到 ±π，便于把扭转分给前臂和手腕。 */
function forearmTwist(lower: Quat, hand: Quat, axis: Vec3): number {
  const rel = qNormalize(qMul(qConj(lower), hand));
  const proj = rel[0] * axis[0] + rel[1] * axis[1] + rel[2] * axis[2];
  let twist = 2 * Math.atan2(proj, rel[3]);
  if (twist > Math.PI) twist -= 2 * Math.PI;
  if (twist < -Math.PI) twist += 2 * Math.PI;
  return twist;
}

/** 一条腿的目标，模型空间，数值数组（便于插值）：x, z, lift, yaw, heel, roll, poleX, poleY, poleZ, toe */
type LegGoal = number[];

interface SolvedKey {
  gripAlong: number;
  hipsPos: Vec3;
  /** 与 FK_JOINTS 同序的局部旋转 */
  quats: Quat[];
  legs: [LegGoal, LegGoal];
  /** 这一拍里手相对前臂的扭转角（旋前/旋后，度），自检用。超过 ~100° 人做不到 */
  wristDeg: number;
  /** 为了不超出前臂扭转上限，肘被自动摆开了多少度，自检用 */
  swivelDeg: number;
  /** 两臂的关节读数和摆开角度，文字，自检用 */
  detail: string;
  /** 这一拍里手臂够不着目标的最大距离（米），自检用 */
  armOver: number;
  /** 这一拍里两臂的负荷（anatomy.ts 的 armStrain，按生理上限算）取大者。> 1 = 这个姿势人做不到 */
  armStrain: number;
}

class Solver {
  readonly rig: HumanoidRig;
  /** 姿势里的长度按 1.75 米身高写；别的身高等比缩放 */
  readonly k: number;
  private readonly t: (name: HumanoidJointName) => Vec3;

  constructor(rig: HumanoidRig) {
    this.rig = rig;
    this.k = rig.proportions.height / 1.75;
    this.t = (name) => rig.skeleton.joints[rig.index[name]]!.rest.t;
  }

  solveKey(spec: PoseSpec): SolvedKey {
    const rig = this.rig;
    const t = this.t;
    const quat = new Map<HumanoidJointName, Quat>();

    // 骨盆与躯干
    const hipsAt = spec.hips?.at ?? [0, 0, 0];
    const k = this.k;
    const hipsPos = addScaled(rig.restPositions[rig.index.hips]!, toModel(hipsAt), k);
    const qHips = anglesToQuat(spec.hips);
    quat.set('hips', qHips);
    // 躯干的角度是"在骨盆基础上再加多少"，前俯 / 侧倾同样按身体空间算
    const total = anglesToQuat({
      bend: (spec.hips?.bend ?? 0) + (spec.torso?.bend ?? 0),
      side: (spec.hips?.side ?? 0) + (spec.torso?.side ?? 0),
      twist: (spec.hips?.twist ?? 0) + (spec.torso?.twist ?? 0),
    });
    let rel = qNormalize(qMul(qConj(qHips), total));
    if (rel[3] < 0) rel = [-rel[0], -rel[1], -rel[2], -rel[3]];
    const qSpine = qSlerp([0, 0, 0, 1], rel, TORSO_SPLIT[0]!);
    const qChest = qSlerp([0, 0, 0, 1], rel, TORSO_SPLIT[1]!);
    const qUpper = qSlerp([0, 0, 0, 1], rel, TORSO_SPLIT[2]!);
    quat.set('spine', qSpine);
    quat.set('chest', qChest);
    quat.set('upper_chest', qUpper);
    const rSpine = qMul(qHips, qSpine);
    const rChest = qMul(rSpine, qChest);
    const rUpper = qNormalize(qMul(rChest, qUpper));
    const pSpine = add(hipsPos, qRotate(qHips, t('spine')));
    const pChest = add(pSpine, qRotate(rSpine, t('chest')));
    const pUpper = add(pChest, qRotate(rChest, t('upper_chest')));

    // 头：注视
    const neckExtra = anglesToQuat(spec.neck);
    const headExtra = anglesToQuat(spec.head);
    if (spec.look === null) {
      quat.set('neck', neckExtra);
      quat.set('head', headExtra);
    } else {
      const want = lookRotation(toModel(spec.look ?? [0, 0, 1]));
      const rel = qClampAngle(qNormalize(qMul(qConj(rUpper), want)), 75 * DEG);
      const qNeck = qSlerp([0, 0, 0, 1], rel, 0.4);
      const qHead = qMul(qConj(qNeck), rel);
      quat.set('neck', qNormalize(qMul(qNeck, neckExtra)));
      quat.set('head', qNormalize(qMul(qHead, headExtra)));
    }

    // 手臂
    let wristDeg = 0;
    let swivelDeg = 0;
    const detail: string[] = [];
    let armOver = 0;
    let armStrainMax = 0;
    for (const side of ['l', 'r'] as const) {
      const spec1 = (side === 'l' ? spec.armL : spec.armR) ?? {};
      const right = side === 'r' ? 1 : -1; // RUF 的"右"分量符号
      const sx = side === 'l' ? 1 : -1; // 模型 X 的符号
      const toBody = (v: Ruf): Vec3 => (spec1.space === 'chest' ? qRotate(rUpper, toModel(v)) : toModel(v));

      // 锁骨：耸肩绕 Z，前送绕 Y
      const qClav = qMul(
        qAxisAngle([0, 0, 1], sx * (spec1.shrug ?? 0) * DEG),
        qAxisAngle([0, 1, 0], -sx * (spec1.forward ?? 0) * DEG),
      );
      quat.set(`clavicle_${side}`, qClav);
      const rClav = qMul(rUpper, qClav);
      const pClav = add(pUpper, qRotate(rUpper, t(`clavicle_${side}`)));
      const shoulder = add(pClav, qRotate(rClav, t(`upperarm_${side}`)));
      const offA = t(`lowerarm_${side}`);
      const offB = t(`hand_${side}`);
      const lenA = length(offA);
      const lenB = length(offB);

      let target: Vec3;
      if (spec1.hand) {
        const hand = toModel([spec1.hand[0] * k, spec1.hand[1] * k, spec1.hand[2] * k]);
        target = spec1.space === 'chest' ? add(pUpper, qRotate(rUpper, hand)) : hand;
      } else {
        const dir = normalize(toBody(spec1.dir ?? [right * 0.12, -1, 0.05]), [0, -1, 0]);
        target = addScaled(shoulder, dir, clamp(spec1.reach ?? 0.97, 0.2, 1) * (lenA + lenB));
      }
      const poleBody = spec1.pole
        ? toBody(spec1.pole)
        : qRotate(rUpper, toModel([right * 0.5, -0.6, -0.6]));
      const axisB = normalize(offB);
      const axes = armAxes(rig, side);
      const handAxis = normalize(t(`fingers_${side}`), [sx, 0, 0]);
      const armAxis = normalize(sub(target, shoulder), [0, -1, 0]);

      // 给定肘的朝向，解出手臂和手；twist = 手相对前臂绕前臂轴的扭转（旋前/旋后）
      // roll = 手只约束了一根轴时，在"最放松"的解上再绕这根轴多转多少（弧度）
      const attempt = (pole: Vec3, roll = 0): { limb: LimbSolution; twist: number; local: [Quat, Quat, Quat]; angles: ArmAngles } => {
        const limb = solveLimb(shoulder, target, lenA, lenB, pole, normalize(offA), axisB, [0, 0, -1]);
        const fore = normalize(sub(target, limb.mid), [sx, 0, 0]);
        let rHand = limb.rotB;
        let free: Vec3 | null = null;
        if (spec1.blade) {
          const socket = rig.skeleton.sockets.find((s) => s.name === `weapon_${side}`)!;
          const bladeLocal = qRotate(socket.offset.r, [0, 1, 0]);
          const blade = normalize(toBody(spec1.blade));
          if (spec1.edge) {
            rHand = qFromPairs(bladeLocal, handAxis, blade, toBody(spec1.edge));
          } else {
            // 没指定刃口朝向：绕剑身轴选一个让手腕最放松的握法
            let hint = fore;
            if (length(cross(hint, blade)) < 0.05) hint = qRotate(rUpper, [0, 1, 0]);
            rHand = relaxAbout(blade, qFromPairs(bladeLocal, handAxis, blade, hint), limb.rotB);
            free = blade;
          }
        } else if (spec1.fingers && spec1.palm) {
          rHand = qFromPairs(handAxis, [0, -1, 0], normalize(toBody(spec1.fingers)), toBody(spec1.palm));
        } else if (spec1.fingers) {
          const fingers = normalize(toBody(spec1.fingers));
          rHand = relaxAbout(fingers, qFromPairs(handAxis, [0, -1, 0], fingers, qRotate(limb.rotB, [0, -1, 0])), limb.rotB);
          free = fingers;
        } else if (spec1.palm) {
          const palm = normalize(toBody(spec1.palm));
          rHand = relaxAbout(palm, qFromPairs([0, -1, 0], handAxis, palm, fore), limb.rotB);
          free = palm;
        }
        if (free && roll !== 0) rHand = qNormalize(qMul(qAxisAngle(free, roll), rHand));
        const twist = forearmTwist(limb.rotB, rHand, axisB);
        // 扭转一半交给前臂关节、一半留在腕上：蒙皮时分摊在肘和腕两处，不至于在一处拧成麻花
        const rLower = qNormalize(qMul(limb.rotB, qAxisAngle(axisB, twist * FOREARM_TWIST_SHARE)));
        const local: [Quat, Quat, Quat] = [
          qNormalize(qMul(qConj(rClav), limb.rotA)),
          qNormalize(qMul(qConj(limb.rotA), rLower)),
          qNormalize(qMul(qConj(rLower), rHand)),
        ];
        const angles = measureArmRotations(axes, qClav, local[0], local[1], local[2]);
        return { limb, twist, local, angles };
      };
      const strain = (c: { angles: ArmAngles }, limits: ArmLimits): number => armStrain(c.angles, limits);

      // 手臂的哪一处超出了范围（前臂扭转、腕、肩的内外旋、上臂后伸），就在两个自由度上找一个更顺的解：
      //   · 肘绕"肩→腕"轴摆开——动画师摆手臂时本来也是这么做的；
      //   · 手只约束了一根轴（剑身 / 指尖 / 掌心）时，绕这根轴再转一点，
      //     把腕上的摆角在屈伸和尺桡偏之间重新分配（尺偏的余量比屈伸小得多）。
      // 两样都尽量少动：代价 = 超限的程度 + 偏离作者写的肘向和"最放松"握法的角度。
      // 宁可留一点超限，也不把肘甩到作者没想要的另一侧去（那会改掉整条手臂的走向）。
      // 作者没指定肘向时，把前臂扭转收紧到"舒服"的范围，摆肘也更便宜。
      const limit = spec1.pole ? LIMITS_POLE : LIMITS_AUTO;
      const swivelCost = (spec1.pole ? 1 / 720 : 1 / 1440) / DEG;
      const rollCost = 1 / 720 / DEG;
      let best = attempt(poleBody);
      let swivel = 0;
      if (strain(best, limit) > 1) {
        let bestCost = strain(best, limit) - 1;
        for (let step = 0; step <= 30; step++) {
          for (const sign of step === 0 || step === 30 ? [1] : [1, -1]) {
            const phi = sign * step * 6 * DEG;
            const pole = qRotate(qAxisAngle(armAxis, phi), poleBody);
            for (let roll = -45; roll <= 45; roll += 5) {
              if (step === 0 && roll === 0) continue;
              const base = Math.abs(phi) * swivelCost + Math.abs(roll) * DEG * rollCost;
              if (base >= bestCost) continue;
              const cand = attempt(pole, roll * DEG);
              const cost = Math.max(0, strain(cand, limit) - 1) + base;
              if (cost < bestCost - 1e-9) {
                best = cand;
                bestCost = cost;
                swivel = phi;
              }
            }
          }
        }
      }
      const { limb, twist, local } = best;
      armOver = Math.max(armOver, limb.over);
      swivelDeg = Math.max(swivelDeg, Math.abs(swivel) / DEG);
      const g = best.angles;
      armStrainMax = Math.max(armStrainMax, strain(best, LIMITS_POLE));
      detail.push(
        `${side.toUpperCase()} 旋前 ${g.forearm.pronation.toFixed(0)} 腕伸 ${g.wrist.extension.toFixed(0)} 桡偏 ${g.wrist.radial.toFixed(0)} ` +
          `肩内旋 ${g.shoulder.internal.toFixed(0)} 后伸 ${g.shoulder.behind.toFixed(0)} 肘摆开 ${(swivel / DEG).toFixed(0)} 负荷 ${strain(best, LIMITS_POLE).toFixed(2)}`,
      );
      wristDeg = Math.max(wristDeg, Math.abs(twist) / DEG);
      quat.set(`upperarm_${side}`, local[0]);
      quat.set(`lowerarm_${side}`, local[1]);
      quat.set(`hand_${side}`, local[2]);
      const fist = clamp(spec1.fist ?? (spec1.blade ? 1 : 0.15), 0, 1);
      quat.set(`fingers_${side}`, qAxisAngle([0, 0, 1], -sx * fist * 85 * DEG));
      quat.set(`thumb_${side}`, qAxisAngle([1, 0, 0], fist * 50 * DEG));
    }

    // 腿：只记目标，逐帧再解
    const hipsFwd = qRotate(qHips, [0, 0, 1]);
    const legs = (['l', 'r'] as const).map((side): LegGoal => {
      const spec1 = (side === 'l' ? spec.legL : spec.legR) ?? {};
      const rest = rig.restPositions[rig.index[`foot_${side}`]]!;
      const x = spec1.at ? -spec1.at[0] * k : rest[0];
      const z = spec1.at ? spec1.at[1] * k : rest[2];
      const yaw = -(spec1.yaw ?? 0) * DEG;
      let poleDir: Vec3;
      if (spec1.knee) {
        poleDir = normalize(toModel(spec1.knee));
      } else {
        poleDir = normalize([
          Math.sin(yaw) + hipsFwd[0] * 0.5,
          0.15,
          Math.cos(yaw) + hipsFwd[2] * 0.5,
        ]);
      }
      return [
        x,
        z,
        (spec1.lift ?? 0) * k,
        yaw,
        (spec1.heel ?? 0) * DEG,
        (spec1.roll ?? 0) * DEG,
        poleDir[0],
        poleDir[1],
        poleDir[2],
        (spec1.toe ?? 0) * DEG,
      ];
    }) as [LegGoal, LegGoal];

    return {
      gripAlong: (spec.armL?.gripAlong ?? 0) * k,
      hipsPos,
      quats: FK_JOINTS.map((j) => quat.get(j.name)!),
      legs,
      wristDeg,
      swivelDeg,
      armOver,
      armStrain: armStrainMax,
      detail: detail.join('  '),
    };
  }

  /** 双手共握一柄。在上胸空间用右手挂点定轴，沿用左肘的弯曲方向，解腕到握点之间一个掌长的偏移。 */
  solveGrip(q: Map<HumanoidJointName, Quat>, along: number): number {
    const t = this.t;
    const sockets = this.rig.skeleton.sockets;
    const right = sockets.find((s) => s.name === 'weapon_r')!.offset;
    const left = sockets.find((s) => s.name === 'weapon_l')!.offset;
    const shoulder = (side: 'l' | 'r') =>
      add(t(`clavicle_${side}`), qRotate(q.get(`clavicle_${side}`)!, t(`upperarm_${side}`)));
    const upper = qMul(q.get('clavicle_r')!, q.get('upperarm_r')!);
    const lower = qMul(upper, q.get('lowerarm_r')!);
    const hand = qMul(lower, q.get('hand_r')!);
    const elbow = add(shoulder('r'), qRotate(upper, t('lowerarm_r')));
    const wrist = add(elbow, qRotate(lower, t('hand_r')));
    const blade = qRotate(qMul(hand, right.r), [0, 1, 0]);
    const grip = addScaled(add(wrist, qRotate(hand, right.t)), blade, along);

    const root = shoulder('l');
    const clav = q.get('clavicle_l')!;
    const arm = qMul(clav, q.get('upperarm_l')!);
    const forearm = qMul(arm, q.get('lowerarm_l')!);
    const a = t('lowerarm_l');
    const b = t('hand_l');
    const pole = qRotate(arm, a);
    const axis = qRotate(left.r, [0, 1, 0]);
    // 指根尽量顺着前臂，同时给绕柄的旋转留出余地，避免转腕到极限。
    const aligned = qFromPairs(axis, t('fingers_l'), blade, sub(grip, add(root, pole)));
    const rotation = qSlerp(aligned, relaxAbout(blade, aligned, forearm), 0.65);
    const target = sub(grip, qRotate(rotation, left.t));
    const dir = add(pole, qRotate(forearm, b));
    const axisB = normalize(b);
    const limb = solveLimb(root, target, length(a), length(b), perpendicular(pole, normalize(dir)), normalize(a), axisB, [0, 0, -1]);
    const twist = forearmTwist(limb.rotB, rotation, axisB);
    const lowerL = qMul(limb.rotB, qAxisAngle(axisB, twist * FOREARM_TWIST_SHARE));
    q.set('upperarm_l', qMul(qConj(clav), limb.rotA));
    q.set('lowerarm_l', qMul(qConj(limb.rotA), lowerL));
    q.set('hand_l', qMul(qConj(lowerL), rotation));
    return limb.over;
  }

  /** 逐帧解一条腿：返回 thigh / calf / foot / toe 的局部旋转，以及够不着的距离 */
  solveLeg(side: 'l' | 'r', hipsPos: Vec3, hipsRot: Quat, goal: LegGoal): { q: [Quat, Quat, Quat, Quat]; over: number } {
    const rig = this.rig;
    const t = this.t;
    const p = rig.proportions;
    const [x, z, lift, yaw, heel, roll, px, py, pz, toe] = goal as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const qYaw = qAxisAngle([0, 1, 0], yaw);
    const qFoot = qNormalize(qMul(qYaw, qMul(qAxisAngle([1, 0, 0], heel), qAxisAngle([0, 0, 1], roll))));
    const toeOff = t(`toe_${side}`);
    const heelOff: Vec3 = [0, -p.ankleHeight, -p.heelLength];
    const flat: Vec3 = [x, p.ankleHeight + lift, z];
    // 提踵绕前脚掌转，勾脚尖绕脚跟转
    const pivotOff = heel >= 0 ? toeOff : heelOff;
    const pivot = add(flat, qRotate(qYaw, pivotOff));
    const ankle = sub(pivot, qRotate(qFoot, pivotOff));

    const thighPos = add(hipsPos, qRotate(hipsRot, t(`thigh_${side}`)));
    const offA = t(`calf_${side}`);
    const offB = t(`foot_${side}`);
    const limb = solveLimb(
      thighPos,
      ankle,
      length(offA),
      length(offB),
      [px, py, pz],
      normalize(offA),
      normalize(offB),
      [0, 0, 1],
    );
    const qThigh = qNormalize(qMul(qConj(hipsRot), limb.rotA));
    const qCalf = qNormalize(qMul(qConj(limb.rotA), limb.rotB));
    const qFootLocal = qNormalize(qMul(qConj(limb.rotB), qFoot));
    // 脚在地上提踵时，脚趾反折贴地
    const contact = clamp(1 - lift / (0.05 * this.k), 0, 1);
    const qToe = qAxisAngle([1, 0, 0], -Math.max(0, heel) * contact - toe);
    return { q: [qThigh, qCalf, qFootLocal, qToe], over: limb.over };
  }
}

// ───────────────────────── 时间线 ─────────────────────────

export interface KeyOptions {
  /** 到达这一拍所用的缓动。缺省 'inOut'。'spline' = 平滑穿过（不在这一拍停顿） */
  ease?: EaseName;
  /** 个别部位用别的缓动 */
  easeFor?: Partial<Record<PoseGroup, EaseName>>;
  /** 个别部位晚到（正）或早到（负）多少秒——跟随与重叠动作 */
  delay?: Partial<Record<PoseGroup, number>>;
  /** 这一段里脚离地迈步的弧高（米） */
  step?: { legL?: number; legR?: number };
}

interface Key {
  time: number;
  spec: PoseSpec;
  options: KeyOptions;
}

interface ChannelKey {
  time: number;
  value: number[];
  ease: EaseName;
  /** 仅腿用：抬脚弧高 */
  arc: number;
}

interface Channel {
  kind: 'vec' | 'quat';
  keys: ChannelKey[];
}

export interface BakeReport {
  /** 腿够不着目标的最大距离（米）。大于 0 说明脚会离开指定位置 */
  maxLegOver: number;
  /** 手臂够不着指定手位的最大距离（米） */
  maxArmOver: number;
  /** 关键姿势里手相对前臂的最大扭转角（度）。超过 ~100° 说明肘的朝向和手的朝向拧着了 */
  maxWristDeg: number;
  /** 关键姿势里肘被自动摆开的最大角度（度）。大说明作者给的肘向与手的朝向矛盾 */
  maxSwivelDeg: number;
  /**
   * 关键姿势里手臂负荷的最大值（各关节读数除以生理上限，取最大的一项）。
   * > 1 = 有关键姿势超出了人做得到的范围，求解器已经尽量摆开但没摆平：改手位、剑身方向或肘向
   */
  maxArmStrain: number;
  /** 烘焙出的帧数 */
  frames: number;
  /** 每个关键姿势的手臂自检文字（时刻 + 各关节读数 + 肘摆开角度 + 负荷，负荷 > 1 = 超出生理范围） */
  keys: string[];
}

function hermite(p0: number, m0: number, p1: number, m1: number, dt: number, s: number): number {
  const s2 = s * s;
  const s3 = s2 * s;
  return (
    (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * dt * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * dt * m1
  );
}

function evalChannel(ch: Channel, time: number, loop: boolean, duration: number): { value: number[]; arc: number } {
  const keys = ch.keys;
  const n = keys.length;
  const first = keys[0]!;
  const last = keys[n - 1]!;
  if (n === 1 || time <= first.time) return { value: first.value, arc: 0 };
  if (time >= last.time) return { value: last.value, arc: 0 };
  let i = 0;
  while (i < n - 2 && keys[i + 1]!.time <= time) i++;
  const a = keys[i]!;
  const b = keys[i + 1]!;
  const dt = b.time - a.time;
  const s = dt > 1e-9 ? (time - a.time) / dt : 1;
  const dim = a.value.length;
  const out = new Array<number>(dim);

  if (b.ease === 'spline') {
    // Catmull-Rom 切线；相邻段是直线时沿用那一段的斜率，循环片段首尾相接
    const neighbor = (k: number): { time: number; value: number[] } | undefined => {
      if (k >= 0 && k < n) return keys[k];
      if (!loop || n < 3) return undefined;
      // 首尾两拍姿势相同：越界时绕到另一端
      if (k < 0) {
        const src = keys[n - 1 + k]!;
        return { time: src.time - duration, value: src.value };
      }
      const src = keys[k - (n - 1)]!;
      return { time: src.time + duration, value: src.value };
    };
    /** 到达第 k 拍的那一段用的缓动（循环片段的第 0 拍看最后一拍） */
    const arriving = (k: number): EaseName | undefined => {
      if (k === 0) return loop ? keys[n - 1]!.ease : undefined;
      if (k >= n) return loop ? keys[k - (n - 1)]!.ease : undefined;
      return keys[k]!.ease;
    };
    const tangent = (k: number, c: number): number => {
      const here = keys[k]!;
      const prev = neighbor(k - 1);
      const next = neighbor(k + 1);
      // 直线段优先：保证落地/着力段的速度连续
      if (k === i && arriving(k) === 'linear' && prev) {
        return (here.value[c]! - prev.value[c]!) / (here.time - prev.time);
      }
      if (k === i + 1 && next && arriving(k + 1) === 'linear') {
        return (next.value[c]! - here.value[c]!) / (next.time - here.time);
      }
      // 收招穿过中间拍，在片段端点停稳。接在减速到静止的段后也从零速起步，
      // 否则上一段的切线会把刚停下的肘和腕再往外甩一下。
      if (!prev || !next) return 0;
      const incoming = arriving(k);
      if (k === i && incoming && ['out', 'outCubic', 'outQuart', 'outBack', 'inOut', 'inOutSine'].includes(incoming)) return 0;
      return (next.value[c]! - prev.value[c]!) / (next.time - prev.time);
    };
    for (let c = 0; c < dim; c++) {
      out[c] = hermite(a.value[c]!, tangent(i, c), b.value[c]!, tangent(i + 1, c), dt, s);
    }
    if (ch.kind === 'quat') {
      const q = qNormalize(out as Quat);
      return { value: q, arc: b.arc * 4 * s * (1 - s) };
    }
    return { value: out, arc: b.arc * 4 * s * (1 - s) };
  }

  const u = ease(b.ease, s);
  if (ch.kind === 'quat') {
    // 过冲（u 越界）时用线性外推再归一化
    if (u >= 0 && u <= 1) return { value: qSlerp(a.value as Quat, b.value as Quat, u), arc: 0 };
    for (let c = 0; c < dim; c++) out[c] = a.value[c]! + (b.value[c]! - a.value[c]!) * u;
    return { value: qNormalize(out as Quat), arc: 0 };
  }
  for (let c = 0; c < dim; c++) out[c] = a.value[c]! + (b.value[c]! - a.value[c]!) * u;
  const uc = clamp(u, 0, 1);
  return { value: out, arc: b.arc * 4 * uc * (1 - uc) };
}

export interface ClipBuilderOptions {
  loop?: boolean;
  /** 烘焙采样率，缺省 60 */
  fps?: number;
}

/**
 * 时间线：按时刻摆关键姿势，烘焙成 ClipData。
 * 每一拍都是完整姿势（用 pose(base, 改动) 从上一拍派生），拍与拍之间按缓动过渡。
 */
export class ClipBuilder {
  readonly rig: HumanoidRig;
  readonly name: string;
  readonly loop: boolean;
  readonly fps: number;
  /** 最近一次 build() 的自检结果 */
  report: BakeReport = { maxLegOver: 0, maxArmOver: 0, maxWristDeg: 0, maxSwivelDeg: 0, maxArmStrain: 0, frames: 0, keys: [] };
  private readonly keys: Key[] = [];
  private readonly markers: ClipMarker[] = [];
  private end = 0;

  constructor(rig: HumanoidRig, name: string, options: ClipBuilderOptions = {}) {
    this.rig = rig;
    this.name = name;
    this.loop = options.loop ?? false;
    this.fps = options.fps ?? 60;
  }

  /** 在 time 秒摆一个关键姿势 */
  key(time: number, spec: PoseSpec, options: KeyOptions = {}): this {
    this.keys.push({ time, spec, options });
    this.end = Math.max(this.end, time);
    return this;
  }

  /** 标记：'windup_end' / 'hit' / 'recover_end' / 'hold_start' / 'hold_end'，或任意表现事件名 */
  marker(name: string, time: number): this {
    this.markers.push({ name, time });
    return this;
  }

  build(): ClipData {
    const rig = this.rig;
    const solver = new Solver(rig);
    const keys = [...this.keys].sort((a, b) => a.time - b.time);
    if (keys.length === 0) throw new Error(`片段 ${this.name} 没有关键姿势`);
    const duration = this.end;
    const solved = keys.map((k) => solver.solveKey(k.spec));

    // 逐通道建关键帧（带延迟）
    const makeChannel = (
      kind: 'vec' | 'quat',
      group: PoseGroup,
      fallbackGroup: PoseGroup | null,
      value: (s: SolvedKey) => number[],
      arcOf?: (k: Key) => number,
    ): Channel => {
      const out: ChannelKey[] = [];
      keys.forEach((k, idx) => {
        const delay =
          k.options.delay?.[group] ?? (fallbackGroup ? k.options.delay?.[fallbackGroup] : undefined) ?? 0;
        const easeName =
          k.options.easeFor?.[group] ??
          (fallbackGroup ? k.options.easeFor?.[fallbackGroup] : undefined) ??
          k.options.ease ??
          'inOut';
        // 首尾两拍不延迟：片段的起止姿势必须准时
        let time = idx === 0 || idx === keys.length - 1 ? k.time : clamp(k.time + delay, 0, duration);
        const prev = out[out.length - 1];
        if (prev && time < prev.time + 1e-4) time = prev.time + 1e-4;
        let v = value(solved[idx]!);
        if (kind === 'quat' && prev) {
          // 保持在同一半球，样条插值才连续
          const d = v[0]! * prev.value[0]! + v[1]! * prev.value[1]! + v[2]! * prev.value[2]! + v[3]! * prev.value[3]!;
          if (d < 0) v = [-v[0]!, -v[1]!, -v[2]!, -v[3]!];
        }
        out.push({ time, value: v, ease: easeName, arc: arcOf ? arcOf(k) : 0 });
      });
      return { kind, keys: out };
    };

    const hipsPosCh = makeChannel('vec', 'hips', null, (s) => s.hipsPos);
    const fkCh = FK_JOINTS.map((j, idx) =>
      makeChannel(
        'quat',
        j.group,
        j.group === 'handL' ? 'armL' : j.group === 'handR' ? 'armR' : null,
        (s) => s.quats[idx]!,
      ),
    );
    const legCh = [
      makeChannel('vec', 'legL', null, (s) => s.legs[0], (k) => k.options.step?.legL ?? 0),
      makeChannel('vec', 'legR', null, (s) => s.legs[1], (k) => k.options.step?.legR ?? 0),
    ];
    // 只在全程握柄且前后手顺序固定的片段启用。中途松手或换握时仍按原来的手臂曲线走。
    const firstGrip = keys[0]!.spec.armL?.gripAlong ?? 0;
    const gripCh = keys.every((k) => (k.spec.armL?.gripAlong ?? 0) * firstGrip > 0)
      ? makeChannel('vec', 'armL', null, (s) => [s.gripAlong])
      : null;

    // 采样
    // 采样时刻 = 均匀网格 ∪ 关键拍 ∪ 标记：关键姿势和标记处的姿势因此是精确的，
    // 不会被相邻两帧之间的线性插值抹平（命中帧、保持段两端尤其要准）
    const grid = Math.max(1, Math.round(duration * this.fps));
    const unique: number[] = [0, duration];
    const addStamp = (t: number): void => {
      // 与已有时刻相差不到 1 毫秒的不再加（先加关键拍和标记，所以保留下来的是精确时刻）
      if (unique.every((u) => Math.abs(u - t) > 1e-3)) unique.push(t);
    };
    for (const k of keys) addStamp(k.time);
    for (const m of this.markers) addStamp(clamp(m.time, 0, duration));
    for (let f = 1; f < grid; f++) addStamp((f / grid) * duration);
    unique.sort((x, y) => x - y);
    const frames = unique.length - 1;
    const times = new Float32Array(unique);

    const legNames: HumanoidJointName[] = [
      'thigh_l',
      'calf_l',
      'foot_l',
      'toe_l',
      'thigh_r',
      'calf_r',
      'foot_r',
      'toe_r',
    ];
    const hipsT = new Float32Array((frames + 1) * 3);
    const fkR = FK_JOINTS.map(() => new Float32Array((frames + 1) * 4));
    const legR = legNames.map(() => new Float32Array((frames + 1) * 4));
    let maxLegOver = 0;
    let gripOver = 0;
    const gripPose = new Map<HumanoidJointName, Quat>();
    const hipsIdx = FK_JOINTS.findIndex((j) => j.name === 'hips');

    for (let f = 0; f <= frames; f++) {
      const time = times[f]!;
      const hp = evalChannel(hipsPosCh, time, this.loop, duration).value as Vec3;
      hipsT.set(hp, f * 3);
      let hipsRot: Quat = [0, 0, 0, 1];
      fkCh.forEach((ch, idx) => {
        const q = evalChannel(ch, time, this.loop, duration).value as Quat;
        if (gripCh) gripPose.set(FK_JOINTS[idx]!.name, q);
        else fkR[idx]!.set(q, f * 4);
        if (idx === hipsIdx) hipsRot = q;
      });
      if (gripCh) {
        const along = evalChannel(gripCh, time, this.loop, duration).value[0]!;
        gripOver = Math.max(gripOver, solver.solveGrip(gripPose, along));
        FK_JOINTS.forEach(({ name }, idx) => fkR[idx]!.set(gripPose.get(name)!, f * 4));
      }
      (['l', 'r'] as const).forEach((side, li) => {
        const ev = evalChannel(legCh[li]!, time, this.loop, duration);
        const goal = ev.value.slice();
        goal[2] = goal[2]! + ev.arc * solver.k;
        const pole = normalize([goal[6]!, goal[7]!, goal[8]!], [0, 0, 1]);
        goal[6] = pole[0];
        goal[7] = pole[1];
        goal[8] = pole[2];
        const leg = solver.solveLeg(side, hp, hipsRot, goal);
        maxLegOver = Math.max(maxLegOver, leg.over);
        for (let k = 0; k < 4; k++) legR[li * 4 + k]!.set(leg.q[k]!, f * 4);
      });
    }

    // 相邻帧保持同一半球，运行期线性插值才不会绕远路
    const fixHemisphere = (v: Float32Array): void => {
      for (let f = 1; f <= frames; f++) {
        const a = (f - 1) * 4;
        const b = f * 4;
        if (v[a]! * v[b]! + v[a + 1]! * v[b + 1]! + v[a + 2]! * v[b + 2]! + v[a + 3]! * v[b + 3]! < 0) {
          v[b] = -v[b]!;
          v[b + 1] = -v[b + 1]!;
          v[b + 2] = -v[b + 2]!;
          v[b + 3] = -v[b + 3]!;
        }
      }
    };

    const tracks: JointTracks[] = [];
    FK_JOINTS.forEach((j, idx) => {
      fixHemisphere(fkR[idx]!);
      const jt: JointTracks = { joint: rig.index[j.name], r: { times, values: fkR[idx]! } };
      if (j.name === 'hips') jt.t = { times, values: hipsT };
      tracks.push(jt);
    });
    legNames.forEach((name, idx) => {
      fixHemisphere(legR[idx]!);
      tracks.push({ joint: rig.index[name], r: { times, values: legR[idx]! } });
    });

    this.report = {
      maxLegOver,
      maxArmOver: Math.max(gripOver, ...solved.map((s) => s.armOver)),
      maxWristDeg: Math.max(...solved.map((s) => s.wristDeg)),
      maxSwivelDeg: Math.max(...solved.map((s) => s.swivelDeg)),
      maxArmStrain: Math.max(...solved.map((s) => s.armStrain)),
      frames: frames + 1,
      keys: keys.map((k, i) => `${k.time.toFixed(2)}s  ${solved[i]!.detail}`),
    };
    const markers = [...this.markers]
      .map((m) => ({ name: m.name, time: clamp(m.time, 0, duration) }))
      .sort((a, b) => a.time - b.time);
    return { name: this.name, duration, loop: this.loop, tracks, markers };
  }
}

/** 写方向时读起来顺一点：dir(右, 上, 前) */
export function dir(right: number, up: number, forward: number): Ruf {
  return [right, up, forward];
}
