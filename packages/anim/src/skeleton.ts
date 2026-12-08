// 标准人形骨架。全游戏的人形共用这一副：层级和命名按通用人形惯例，
// 外来片段（CC0 动作库、Mixamo 类绑定、占位包的 Biped）按名字映射后重定向过来。
//
// ── 坐标与局部轴约定（姿势语言依赖这一段） ──────────────────────────────
// 模型空间：右手系，Y 向上，单位米，角色面朝 +Z，所以 **+X 是角色的左手边**。
// 绑定姿势是 T 字站姿，掌心朝下，脚尖朝 +Z。
//
// **所有关节的静止旋转都是单位四元数**（与 VRM 1.0 的归一化骨架相同）：
// T 字站姿下每个关节的局部轴 = 模型轴。因此：
//   - 关节的局部旋转可以直接读成"相对 T 字站姿、在父关节坐标系里的转动"；
//   - 逆绑定矩阵只有平移；
//   - 重定向时，世界空间的转动增量可以直接套上来。
//
// 沿骨方向（从关节指向它的主子关节）：
//   hips → spine → chest → upper_chest → neck → head ：+Y
//   clavicle / upperarm / lowerarm / hand / fingers  ：左 +X，右 −X
//   thumb                                            ：+Z 偏外
//   thigh / calf                                     ：−Y
//   foot → toe                                       ：+Z（略向下）
//   hair_* / skirt_* / sash_* / sleeve_*             ：−Y（自然下垂）
//
// 正转动的含义（右手定则，绕模型轴，T 字站姿为零）：
//   绕 +X：Y 轴倒向 +Z。脊柱/头 = 前俯；大腿 = 向后摆（屈髋是负角）；小腿 = 屈膝（只能为正）；脚 = 脚尖下压。
//   绕 +Y：Z 轴转向 +X。脊柱/头 = 向角色左侧转；左臂 = 向后摆，右臂 = 向前摆；
//          肘的屈曲：左前臂是绕 −Y（向前折），右前臂是绕 +Y。
//   绕 +Z：X 轴转向 +Y。脊柱/头 = 向角色右侧倾；左臂 = 上抬，右臂 = 下压。
// 肘只向"掌心朝下时的前方"折、膝只向后折；姿势语言的求解器按这个铰链方向算，不会出反关节。
//
// 手与兵器：T 字站姿下握拳，拳眼（拇指一侧）朝 +Z，剑身从拳眼一侧伸出。
// 挂点 weapon_r / weapon_l 的局部轴：**+Y = 剑身方向（柄 → 尖）**，+X = 刃口朝向（指节方向，沿手骨向外），
// +Z = 剑面法线。剑身相对手骨不是正 90°，而是向前臂延长线倾 GRIP_TILT_DEG 度（自然握法）。
// 兵器模型按"柄心在原点、剑尖朝 +Y、刃朝 ±X、剑面朝 ±Z"建模即可直接挂上。
//
// 弹簧链（头发、下摆、腰带、袖摆）是普通关节，片段不给它们写轨道，运行时由 spring.ts 模拟。

import type { JointData, Quat, SkeletonData, SocketData, Vec3 } from '@dream/format';
import { DEG, add, cross, distance, normalize, qFromBasis, qFromTo, scale, sub } from './math';

/** 剑身向前臂延长线的倾角（度）。0 = 剑身与手骨垂直 */
export const GRIP_TILT_DEG = 40;

export const HUMANOID_JOINT_NAMES = [
  'root',
  'hips',
  'spine',
  'chest',
  'upper_chest',
  'neck',
  'head',
  'clavicle_l',
  'upperarm_l',
  'lowerarm_l',
  'hand_l',
  'fingers_l',
  'thumb_l',
  'clavicle_r',
  'upperarm_r',
  'lowerarm_r',
  'hand_r',
  'fingers_r',
  'thumb_r',
  'thigh_l',
  'calf_l',
  'foot_l',
  'toe_l',
  'thigh_r',
  'calf_r',
  'foot_r',
  'toe_r',
  // 弹簧链
  'hair_1',
  'hair_2',
  'hair_3',
  'skirt_f_1',
  'skirt_f_2',
  'skirt_b_1',
  'skirt_b_2',
  'skirt_l_1',
  'skirt_l_2',
  'skirt_r_1',
  'skirt_r_2',
  'sash_1',
  'sash_2',
  'sash_3',
  'sleeve_l_1',
  'sleeve_l_2',
  'sleeve_r_1',
  'sleeve_r_2',
] as const;

export type HumanoidJointName = (typeof HUMANOID_JOINT_NAMES)[number];

const PARENTS: Record<HumanoidJointName, HumanoidJointName | null> = {
  root: null,
  hips: 'root',
  spine: 'hips',
  chest: 'spine',
  upper_chest: 'chest',
  neck: 'upper_chest',
  head: 'neck',
  clavicle_l: 'upper_chest',
  upperarm_l: 'clavicle_l',
  lowerarm_l: 'upperarm_l',
  hand_l: 'lowerarm_l',
  fingers_l: 'hand_l',
  thumb_l: 'hand_l',
  clavicle_r: 'upper_chest',
  upperarm_r: 'clavicle_r',
  lowerarm_r: 'upperarm_r',
  hand_r: 'lowerarm_r',
  fingers_r: 'hand_r',
  thumb_r: 'hand_r',
  thigh_l: 'hips',
  calf_l: 'thigh_l',
  foot_l: 'calf_l',
  toe_l: 'foot_l',
  thigh_r: 'hips',
  calf_r: 'thigh_r',
  foot_r: 'calf_r',
  toe_r: 'foot_r',
  hair_1: 'head',
  hair_2: 'hair_1',
  hair_3: 'hair_2',
  skirt_f_1: 'hips',
  skirt_f_2: 'skirt_f_1',
  skirt_b_1: 'hips',
  skirt_b_2: 'skirt_b_1',
  skirt_l_1: 'hips',
  skirt_l_2: 'skirt_l_1',
  skirt_r_1: 'hips',
  skirt_r_2: 'skirt_r_1',
  sash_1: 'hips',
  sash_2: 'sash_1',
  sash_3: 'sash_2',
  sleeve_l_1: 'lowerarm_l',
  sleeve_l_2: 'sleeve_l_1',
  sleeve_r_1: 'lowerarm_r',
  sleeve_r_2: 'sleeve_r_1',
};

/** 挂点名 */
export const HUMANOID_SOCKET_NAMES = ['weapon_r', 'weapon_l', 'back', 'hip'] as const;
export type HumanoidSocketName = (typeof HUMANOID_SOCKET_NAMES)[number];

/** 参数化比例。所有长度单位米。 */
export interface HumanoidProportions {
  /** 身高（脚底到头顶） */
  height: number;
  /** 左右大腿根（髋关节）的间距 */
  hipWidth: number;
  thighLength: number;
  calfLength: number;
  /** 踝关节离地高度 */
  ankleHeight: number;
  /** 踝到脚尖的水平长度；趾关节在 60% 处 */
  footLength: number;
  /** 脚跟在踝后方的水平长度 */
  heelLength: number;
  /** hips 关节高出大腿根的高度 */
  pelvisRise: number;
  /** hips 关节到 neck 关节 */
  torsoLength: number;
  neckLength: number;
  /** 左右肩关节（upperarm）的间距 */
  shoulderWidth: number;
  /** 肩关节比 neck 关节低多少 */
  shoulderDrop: number;
  upperArmLength: number;
  lowerArmLength: number;
  /** 腕到指尖 */
  handLength: number;
  /** 躯干前后半厚（下摆、腰带的挂接位置） */
  bodyDepth: number;
  /** 马尾总长 */
  hairLength: number;
  /** 下摆总长（自腰起） */
  skirtLength: number;
  /** 腰带垂下的总长 */
  sashLength: number;
  /** 袖摆垂下的总长 */
  sleeveLength: number;
}

/** 默认比例：1.75 m 的成年人，约 7.5 头身；传入身高则等比缩放 */
export function defaultProportions(height = 1.75): HumanoidProportions {
  const k = height / 1.75;
  return {
    height,
    hipWidth: 0.18 * k,
    thighLength: 0.43 * k,
    calfLength: 0.42 * k,
    ankleHeight: 0.08 * k,
    footLength: 0.19 * k,
    heelLength: 0.06 * k,
    pelvisRise: 0.06 * k,
    torsoLength: 0.48 * k,
    neckLength: 0.09 * k,
    shoulderWidth: 0.37 * k,
    shoulderDrop: 0.04 * k,
    upperArmLength: 0.28 * k,
    lowerArmLength: 0.255 * k,
    handLength: 0.17 * k,
    bodyDepth: 0.1 * k,
    hairLength: 0.48 * k,
    skirtLength: 0.62 * k,
    sashLength: 0.54 * k,
    sleeveLength: 0.3 * k,
  };
}

/** 一条弹簧链：joints 自根到梢，根关节的位置由动画决定，其余被模拟 */
export interface SpringChainDef {
  name: string;
  joints: number[];
  /** 最后一节的末端，在最后一个关节的局部空间 */
  tip: Vec3;
  /** 质点的碰撞半径 */
  radius: number;
  /** 回正强度（1/秒）：越大越贴着动画姿势 */
  stiffness: number;
  /** 速度阻尼（1/秒），相当于空气阻力：越大，角色移动时挂件越往后飘、落得越慢 */
  damping: number;
  /** 重力系数，1 = 9.8 m/s² */
  gravity: number;
  /** 参与碰撞的胶囊（HumanoidRig.colliders 的下标） */
  colliders: number[];
}

/** 关节 a 到关节 b 的胶囊；a === b 时是球 */
export interface ColliderDef {
  name: string;
  a: number;
  b: number;
  radius: number;
}

export interface HumanoidRig {
  skeleton: SkeletonData;
  proportions: HumanoidProportions;
  /** 关节名 → 下标 */
  index: Record<HumanoidJointName, number>;
  /** 各关节在模型空间的静止位置 */
  restPositions: Vec3[];
  springs: SpringChainDef[];
  colliders: ColliderDef[];
  /** 佩剑的参考尺寸：护手到挂点的距离、剑尖到挂点的距离（拖尾和小样图用） */
  blade: { guard: number; tip: number };
}

/** 可以提供的参考点：任意标准关节名，外加头顶 */
export type LandmarkName = HumanoidJointName | 'head_top';
export type Landmarks = Partial<Record<LandmarkName, Vec3>>;

function jointIndexMap(): Record<HumanoidJointName, number> {
  const m = {} as Record<HumanoidJointName, number>;
  HUMANOID_JOINT_NAMES.forEach((n, i) => (m[n] = i));
  return m;
}

/** 按比例算出 T 字站姿下每个关节的模型空间位置 */
function restPositionsFromProportions(p: HumanoidProportions): Record<HumanoidJointName, Vec3> {
  const k = p.height / 1.75;
  const hipY = p.ankleHeight + p.calfLength + p.thighLength;
  const hipsY = hipY + p.pelvisRise;
  const neckY = hipsY + p.torsoLength;
  const headY = neckY + p.neckLength;
  const headH = Math.max(0.05, p.height - headY);
  const shoulderY = neckY - p.shoulderDrop;
  const sx = p.shoulderWidth / 2;
  const hx = p.hipWidth / 2;
  const out = {} as Record<HumanoidJointName, Vec3>;
  out.root = [0, 0, 0];
  out.hips = [0, hipsY, 0];
  out.spine = [0, hipsY + p.torsoLength * 0.19, 0];
  out.chest = [0, hipsY + p.torsoLength * 0.42, 0];
  out.upper_chest = [0, hipsY + p.torsoLength * 0.67, 0];
  out.neck = [0, neckY, 0];
  out.head = [0, headY, 0];
  for (const side of ['l', 'r'] as const) {
    const s = side === 'l' ? 1 : -1;
    out[`clavicle_${side}`] = [s * 0.03 * k, shoulderY - 0.01 * k, 0];
    out[`upperarm_${side}`] = [s * sx, shoulderY, 0];
    out[`lowerarm_${side}`] = [s * (sx + p.upperArmLength), shoulderY, 0];
    const wrist = sx + p.upperArmLength + p.lowerArmLength;
    out[`hand_${side}`] = [s * wrist, shoulderY, 0];
    out[`fingers_${side}`] = [s * (wrist + p.handLength * 0.5), shoulderY, 0];
    out[`thumb_${side}`] = [s * (wrist + p.handLength * 0.2), shoulderY - 0.005 * k, p.handLength * 0.2];
    out[`thigh_${side}`] = [s * hx, hipY, 0];
    out[`calf_${side}`] = [s * hx, hipY - p.thighLength, 0];
    out[`foot_${side}`] = [s * hx, p.ankleHeight, 0];
    out[`toe_${side}`] = [s * hx, Math.min(0.025 * k, p.ankleHeight * 0.5), p.footLength * 0.6];
    const sleeveX = sx + p.upperArmLength + p.lowerArmLength * 0.55;
    out[`sleeve_${side}_1`] = [s * sleeveX, shoulderY - 0.035 * k, 0];
    out[`sleeve_${side}_2`] = [s * sleeveX, shoulderY - 0.035 * k - p.sleeveLength / 2, 0];
    out[`skirt_${side}_1`] = [s * (hx + 0.045 * k), hipsY - 0.02 * k, 0];
    out[`skirt_${side}_2`] = [s * (hx + 0.07 * k), hipsY - 0.02 * k - p.skirtLength / 2, 0];
  }
  // 马尾：从后脑勺上方起，贴着背垂下
  const hairRoot: Vec3 = [0, headY + headH * 0.62, -headH * 0.42];
  const hairDir = normalize([0, -1, -0.12]);
  const hairSeg = p.hairLength / 3;
  out.hair_1 = hairRoot;
  out.hair_2 = add(hairRoot, scale(hairDir, hairSeg));
  out.hair_3 = add(hairRoot, scale(hairDir, hairSeg * 2));
  out.skirt_f_1 = [0, hipsY - 0.02 * k, p.bodyDepth];
  out.skirt_f_2 = [0, hipsY - 0.02 * k - p.skirtLength / 2, p.bodyDepth + 0.025 * k];
  out.skirt_b_1 = [0, hipsY - 0.02 * k, -p.bodyDepth];
  out.skirt_b_2 = [0, hipsY - 0.02 * k - p.skirtLength / 2, -p.bodyDepth - 0.025 * k];
  // 腰带：腰前偏左垂下（立绘里红腰带垂在角色左前）
  const sashRoot: Vec3 = [0.04 * k, hipsY + 0.03 * k, p.bodyDepth + 0.012 * k];
  const sashSeg = p.sashLength / 3;
  out.sash_1 = sashRoot;
  out.sash_2 = [sashRoot[0], sashRoot[1] - sashSeg, sashRoot[2] + 0.01 * k];
  out.sash_3 = [sashRoot[0], sashRoot[1] - sashSeg * 2, sashRoot[2] + 0.02 * k];
  return out;
}

/** 握剑挂点的旋转：+Y → 剑身方向，+X → 刃口（沿手骨向外） */
function gripRotation(side: 'l' | 'r'): Quat {
  const e: Vec3 = side === 'l' ? [1, 0, 0] : [-1, 0, 0];
  const tilt = GRIP_TILT_DEG * DEG;
  const blade: Vec3 = normalize([e[0] * Math.sin(tilt), 0, Math.cos(tilt)]);
  // 刃口方向：在手骨—剑身平面内、垂直于剑身、朝外
  const edge: Vec3 = normalize([e[0] * Math.cos(tilt), 0, -Math.sin(tilt)]);
  const flat = cross(edge, blade);
  return qFromBasis(edge, blade, flat);
}

export interface BuildHumanoidOptions {
  name?: string;
  /**
   * 参考点（模型空间）。给了的关节直接放在该位置；没给的关节保持相对父关节的默认偏移，跟着父关节走。
   * 用来把骨架摆进一个生成出来的网格里。静止旋转仍然全是单位四元数。
   */
  landmarks?: Landmarks;
}

/** 由比例对象构建标准人形骨架 */
export function buildHumanoid(
  proportions: HumanoidProportions = defaultProportions(),
  options: BuildHumanoidOptions = {},
): HumanoidRig {
  const p = proportions;
  const k = p.height / 1.75;
  const index = jointIndexMap();
  const base = restPositionsFromProportions(p);
  const landmarks = options.landmarks ?? {};

  const positions: Vec3[] = [];
  const joints: JointData[] = [];
  HUMANOID_JOINT_NAMES.forEach((name, i) => {
    const parentName = PARENTS[name];
    const parent = parentName === null ? -1 : index[parentName];
    let pos: Vec3;
    const mark = landmarks[name];
    if (mark) {
      pos = [mark[0], mark[1], mark[2]];
    } else if (parentName === null) {
      pos = base[name];
    } else {
      pos = add(positions[parent]!, sub(base[name], base[parentName]));
    }
    positions[i] = pos;
    const local = parent < 0 ? pos : sub(pos, positions[parent]!);
    joints.push({ name, parent, rest: { t: local, r: [0, 0, 0, 1], s: [1, 1, 1] } });
  });

  const inverseBind = new Float32Array(16 * joints.length);
  positions.forEach((pos, i) => {
    const o = i * 16;
    inverseBind[o] = 1;
    inverseBind[o + 5] = 1;
    inverseBind[o + 10] = 1;
    inverseBind[o + 15] = 1;
    inverseBind[o + 12] = -pos[0];
    inverseBind[o + 13] = -pos[1];
    inverseBind[o + 14] = -pos[2];
  });

  const palm = p.handLength * 0.42;
  const sockets: SocketData[] = [
    {
      name: 'weapon_r',
      joint: index.hand_r,
      offset: { t: [-palm, -0.02 * k, 0], r: gripRotation('r'), s: [1, 1, 1] },
    },
    {
      name: 'weapon_l',
      joint: index.hand_l,
      offset: { t: [palm, -0.02 * k, 0], r: gripRotation('l'), s: [1, 1, 1] },
    },
    {
      // 背剑：柄在右肩上方，剑尖斜向左下
      name: 'back',
      joint: index.upper_chest,
      offset: {
        t: [-0.1 * k, 0.16 * k, -p.bodyDepth - 0.03 * k],
        r: qFromTo([0, 1, 0], normalize([0.5, -1, 0])),
        s: [1, 1, 1],
      },
    },
    {
      // 腰间佩剑：挂在左胯，剑尖斜向后下
      name: 'hip',
      joint: index.hips,
      offset: {
        t: [p.hipWidth / 2 + 0.05 * k, 0.02 * k, 0.03 * k],
        r: qFromTo([0, 1, 0], normalize([0.1, -0.75, -0.65])),
        s: [1, 1, 1],
      },
    },
  ];

  const J = (n: HumanoidJointName): number => index[n];
  const colliders: ColliderDef[] = [
    { name: 'thigh_l', a: J('thigh_l'), b: J('calf_l'), radius: 0.078 * k },
    { name: 'calf_l', a: J('calf_l'), b: J('foot_l'), radius: 0.056 * k },
    { name: 'thigh_r', a: J('thigh_r'), b: J('calf_r'), radius: 0.078 * k },
    { name: 'calf_r', a: J('calf_r'), b: J('foot_r'), radius: 0.056 * k },
    { name: 'torso', a: J('hips'), b: J('upper_chest'), radius: p.bodyDepth * 0.95 },
  ];
  const LEGS = [0, 1, 2, 3];
  const TORSO = [4];
  const skirtTip: Vec3 = [0, -p.skirtLength / 2, 0];
  const chain = (
    name: string,
    names: HumanoidJointName[],
    tip: Vec3,
    radius: number,
    stiffness: number,
    damping: number,
    gravity: number,
    cols: number[],
  ): SpringChainDef => ({
    name,
    joints: names.map(J),
    tip,
    radius: radius * k,
    stiffness,
    damping,
    gravity,
    colliders: cols,
  });
  const springs: SpringChainDef[] = [
    chain('hair', ['hair_1', 'hair_2', 'hair_3'], scale(normalize([0, -1, -0.12]), p.hairLength / 3), 0.03, 3.5, 12, 1, TORSO),
    chain('skirt_f', ['skirt_f_1', 'skirt_f_2'], skirtTip, 0.03, 6, 10, 1, LEGS),
    chain('skirt_b', ['skirt_b_1', 'skirt_b_2'], skirtTip, 0.03, 6, 10, 1, LEGS),
    chain('skirt_l', ['skirt_l_1', 'skirt_l_2'], skirtTip, 0.03, 6, 10, 1, LEGS),
    chain('skirt_r', ['skirt_r_1', 'skirt_r_2'], skirtTip, 0.03, 6, 10, 1, LEGS),
    chain('sash', ['sash_1', 'sash_2', 'sash_3'], [0, -p.sashLength / 3, 0], 0.02, 3, 12, 1, LEGS),
    chain('sleeve_l', ['sleeve_l_1', 'sleeve_l_2'], [0, -p.sleeveLength / 2, 0], 0.02, 5, 10, 1, []),
    chain('sleeve_r', ['sleeve_r_1', 'sleeve_r_2'], [0, -p.sleeveLength / 2, 0], 0.02, 5, 10, 1, []),
  ];

  return {
    skeleton: { name: options.name ?? 'humanoid', joints, inverseBind, sockets },
    proportions: p,
    index,
    restPositions: positions,
    springs,
    colliders,
    blade: { guard: 0.1 * k, tip: 0.92 * k },
  };
}

function avg(values: (number | undefined)[]): number | undefined {
  const v = values.filter((x): x is number => x !== undefined && Number.isFinite(x));
  if (v.length === 0) return undefined;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

/**
 * 由一组参考点（模型空间，脚底在 y = 0 附近）估出左右对称的比例。
 * 缺的量用按身高缩放的默认值补。参考点不必是 T 字站姿——只用到骨长和间距。
 */
export function fitProportions(landmarks: Landmarks): HumanoidProportions {
  const L = landmarks;
  const d = (a?: Vec3, b?: Vec3): number | undefined => (a && b ? distance(a, b) : undefined);
  const footY = avg([L.foot_l?.[1], L.foot_r?.[1]]);
  const toeY = avg([L.toe_l?.[1], L.toe_r?.[1]]);
  const ground = Math.min(0, toeY ?? 0);

  let height = L.head_top ? L.head_top[1] - ground : undefined;
  if (height === undefined && L.head) height = (L.head[1] - ground) / 0.891; // 头关节约在身高的 89%
  if (height === undefined && L.hips) height = (L.hips[1] - ground) / 0.566;
  const p = defaultProportions(height ?? 1.75);

  const set = <K extends keyof HumanoidProportions>(key: K, v: number | undefined): void => {
    if (v !== undefined && Number.isFinite(v) && v > 1e-4) p[key] = v;
  };
  set('thighLength', avg([d(L.thigh_l, L.calf_l), d(L.thigh_r, L.calf_r)]));
  set('calfLength', avg([d(L.calf_l, L.foot_l), d(L.calf_r, L.foot_r)]));
  set('ankleHeight', footY !== undefined ? footY - ground : undefined);
  set('hipWidth', L.thigh_l && L.thigh_r ? Math.abs(L.thigh_l[0] - L.thigh_r[0]) : undefined);
  set('shoulderWidth', L.upperarm_l && L.upperarm_r ? Math.abs(L.upperarm_l[0] - L.upperarm_r[0]) : undefined);
  set('upperArmLength', avg([d(L.upperarm_l, L.lowerarm_l), d(L.upperarm_r, L.lowerarm_r)]));
  set('lowerArmLength', avg([d(L.lowerarm_l, L.hand_l), d(L.lowerarm_r, L.hand_r)]));
  const fingerHalf = avg([d(L.hand_l, L.fingers_l), d(L.hand_r, L.fingers_r)]);
  set('handLength', fingerHalf !== undefined ? fingerHalf * 2 : undefined);
  const toeLen = avg([
    L.foot_l && L.toe_l ? Math.hypot(L.toe_l[0] - L.foot_l[0], L.toe_l[2] - L.foot_l[2]) : undefined,
    L.foot_r && L.toe_r ? Math.hypot(L.toe_r[0] - L.foot_r[0], L.toe_r[2] - L.foot_r[2]) : undefined,
  ]);
  set('footLength', toeLen !== undefined ? toeLen / 0.6 : undefined);

  const thighY = avg([L.thigh_l?.[1], L.thigh_r?.[1]]);
  if (L.hips && thighY !== undefined) set('pelvisRise', L.hips[1] - thighY);
  if (L.hips && L.neck) set('torsoLength', L.neck[1] - L.hips[1]);
  if (L.neck && L.head) set('neckLength', L.head[1] - L.neck[1]);
  const shoulderY = avg([L.upperarm_l?.[1], L.upperarm_r?.[1]]);
  if (L.neck && shoulderY !== undefined) p.shoulderDrop = L.neck[1] - shoulderY;
  return p;
}

/**
 * 把标准骨架摆进一组参考点：先估比例，再把给了参考点的关节放到参考点上。
 * 返回的骨架静止旋转仍是单位四元数；若网格不是严格的 T 字站姿，
 * 片段要针对这副骨架重新烘焙（姿势语言的求解器按实际静止骨方向算）。
 */
export function fitHumanoid(landmarks: Landmarks, options: { name?: string } = {}): HumanoidRig {
  return buildHumanoid(fitProportions(landmarks), { ...options, landmarks });
}

/** 按名字找关节下标；找不到返回 -1 */
export function findJoint(skeleton: SkeletonData, name: string): number {
  for (let i = 0; i < skeleton.joints.length; i++) if (skeleton.joints[i]!.name === name) return i;
  return -1;
}

/** 按名字找挂点下标；找不到返回 -1 */
export function findSocket(skeleton: SkeletonData, name: string): number {
  for (let i = 0; i < skeleton.sockets.length; i++) if (skeleton.sockets[i]!.name === name) return i;
  return -1;
}

/** rigFromSkeleton 的附加信息：不在 SkeletonData 里、但播放器和求解器要用的东西 */
export interface RigExtras {
  /** 身高（脚底到头顶，米）。缺省按头关节高度估 */
  height?: number;
  /** 要模拟的弹簧链：名字（'hair'、'sash'、'skirt_f'…）、末端偏移和手感参数。给了它，没列出的链不模拟 */
  springs?: { name: string; tip?: Vec3; stiffness?: number; damping?: number; gravity?: number }[];
}

/**
 * 由一副已经摆好的标准骨架（例如 .wxm 里读出来的）重建 HumanoidRig：
 * 关节位置原样采用，比例从关节位置反推。用于在浏览器里给绑好的角色现烘片段、建播放器。
 */
export function rigFromSkeleton(skeleton: SkeletonData, extras: RigExtras = {}): HumanoidRig {
  const positions: Vec3[] = [];
  const landmarks: Landmarks = {};
  skeleton.joints.forEach((j, i) => {
    const p: Vec3 = j.parent < 0 ? [j.rest.t[0], j.rest.t[1], j.rest.t[2]] : add(positions[j.parent]!, j.rest.t);
    positions.push(p);
    if ((HUMANOID_JOINT_NAMES as readonly string[]).includes(j.name)) landmarks[j.name as HumanoidJointName] = p;
  });
  for (const name of HUMANOID_JOINT_NAMES) {
    if (!landmarks[name]) throw new Error(`骨架 ${skeleton.name} 缺少标准关节 ${name}`);
  }
  if (extras.height !== undefined) {
    const head = landmarks.head!;
    landmarks.head_top = [head[0], extras.height, head[2]];
  }
  const rig = fitHumanoid(landmarks, { name: skeleton.name });
  if (extras.springs) {
    const wanted = new Map(extras.springs.map((s) => [s.name, s]));
    rig.springs = rig.springs.filter((c) => wanted.has(c.name));
    for (const chain of rig.springs) {
      const w = wanted.get(chain.name)!;
      if (w.tip) chain.tip = [w.tip[0], w.tip[1], w.tip[2]];
      if (w.stiffness !== undefined) chain.stiffness = w.stiffness;
      if (w.damping !== undefined) chain.damping = w.damping;
      if (w.gravity !== undefined) chain.gravity = w.gravity;
    }
  }
  return rig;
}
