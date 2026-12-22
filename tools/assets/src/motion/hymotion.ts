// HY-Motion 1.0（腾讯混元的文生动作模型，本机 ComfyUI 插件 ComfyUI-HY-Motion1）的 NPZ → 标准骨架的片段。
//
// ── NPZ 里有什么（读插件的 nodes.py 的 _decode / HYMotionSaveNPZ、hymotion/pipeline/body_model.py 确认） ──
//   rot6d       (帧, 22, 6)  SMPL-H 的 22 个身体关节的**局部**旋转（相对父关节；第 0 个是骨盆的全局朝向）。
//                            6D 表示（Zhou 2019）：按 view(3, 2) 排，[r0 r2 r4] 是矩阵第 1 列、[r1 r3 r5] 是第 2 列，
//                            Gram-Schmidt 正交化，第 3 列 = 第 1 列 × 第 2 列。矩阵左乘列向量：世界 = 父 · 局部。
//   transl      (帧, 3)      骨盆的平移，米。加在整副骨架上（模板原点 + transl），已经减过"全片最低顶点"：
//                            骨盆的世界位置 = 模板骨盆 + transl，地面 y = 0。
//   keypoints3d (帧, 52, 3)  用上面的旋转在模板上做 FK 得到的 52 个关节位置（22 身体 + 30 手指，手指的旋转是单位阵），
//                            **不含 transl**，只在 y 上减了同一个"最低顶点"的数。这里只拿它反推骨长（模板的关节偏移）。
//   root_rotations_mat (帧, 3, 3)  rot6d[:, 0] 的矩阵形式；text、duration、seed。
//   帧率固定 30（插件里 output_mesh_fps = 30）。
// 坐标系：Y 向上、单位米、T 字站姿面朝 +Z、角色的左手在 +X，所有关节的静止旋转都是单位阵（SMPL 的惯例）——
// 和标准骨架（packages/anim/src/skeleton.ts）完全一致，所以重定向时关掉自动对齐坐标系（alignFrames: false）。
//
// ── 怎么搬 ──
//   1. 从 keypoints3d 的第 0 帧反推每根骨的静止偏移：offset_j = G_parent⁻¹ · (k_j − k_parent)，
//      再用全部帧做 FK 和 keypoints3d 对一遍（自检误差应在 0.1 毫米量级——对不上就是旋转的约定读错了）；
//   2. 搭一副 SMPL-H 的源骨架（T 字、单位旋转）和源片段（22 个关节的旋转轨 + 骨盆的平移轨）；
//   3. 去掉第 0 帧的朝向偏差（让开头面朝 +Z），可选再转一个角；
//   4. 走 @dream/anim 的 retargetClip（smplhMap，世界空间增量 + 四肢按静止骨方向校正、躯干不校正 + 髋位移按腿长缩放）；
//   5. 手指、拇指的轨道丢掉（HY-Motion 不出手指的动作；握法由游戏里的握持姿势管）；
//   6. 可选：循环（末尾一小段渐变回第 0 帧，或首尾交叉淡化，post.ts）；
//   7. 在目标骨架上贴地：缺省全片最低的接触点（脚跟、脚掌、脚尖、膝盖前沿）落在 y = 0（整段平移一个常数，不逐帧锁脚）；
//      或逐帧贴地（陷进地面的帧把髋抬上来，post.ts 的 liftPerFrame）；
//   8. 可选：开头 / 结尾渐变到参考片段某一刻的姿势（post.ts 的 blendToPose，放在贴地之后，边上那一帧不再被挪动）；裁剪、标记。
import type { ClipData, ClipMarker, JointData, JointTracks, Quat, SkeletonData, Vec3 } from '@dream/format';
import type { JointNameMap } from '@dream/anim';
import {
  computeWorldMatrices,
  createPose,
  matPosition,
  matRotation,
  qConj,
  qDot,
  qFromBasis,
  qFromTo,
  qMul,
  qNormalize,
  qRotate,
  retargetClip,
  sampleClip,
  smplhMap,
} from '@dream/anim';
import { readNpz, type NpyArray } from './npz';
import {
  blendLoop,
  blendToPose,
  contactPoints,
  crossfadeLoop,
  followGround,
  liftPerFrame,
  lowestPoint,
  type BlendReport,
  type LiftReport,
  type PoseRef,
} from './post';

/** SMPL-H 的 52 个关节（顺序同插件 assets/dump_wooden/joint_names.json，也是 SMPL-H 的标准顺序） */
export const SMPLH_JOINT_NAMES = [
  'Pelvis', 'L_Hip', 'R_Hip', 'Spine1', 'L_Knee', 'R_Knee', 'Spine2', 'L_Ankle', 'R_Ankle', 'Spine3', 'L_Foot', 'R_Foot',
  'Neck', 'L_Collar', 'R_Collar', 'Head', 'L_Shoulder', 'R_Shoulder', 'L_Elbow', 'R_Elbow', 'L_Wrist', 'R_Wrist',
  'L_Index1', 'L_Index2', 'L_Index3', 'L_Middle1', 'L_Middle2', 'L_Middle3', 'L_Pinky1', 'L_Pinky2', 'L_Pinky3',
  'L_Ring1', 'L_Ring2', 'L_Ring3', 'L_Thumb1', 'L_Thumb2', 'L_Thumb3',
  'R_Index1', 'R_Index2', 'R_Index3', 'R_Middle1', 'R_Middle2', 'R_Middle3', 'R_Pinky1', 'R_Pinky2', 'R_Pinky3',
  'R_Ring1', 'R_Ring2', 'R_Ring3', 'R_Thumb1', 'R_Thumb2', 'R_Thumb3',
] as const;

/** 父关节（同插件的 kintree.bin） */
export const SMPLH_PARENTS: readonly number[] = [
  -1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19,
  20, 22, 23, 20, 25, 26, 20, 28, 29, 20, 31, 32, 20, 34, 35,
  21, 37, 38, 21, 40, 41, 21, 43, 44, 21, 46, 47, 21, 49, 50,
];

/** HY-Motion 出旋转的身体关节数（其余 30 个手指关节恒为单位旋转） */
export const SMPLH_BODY_JOINTS = 22;
export const HYMOTION_FPS = 30;
/** 插件模板（assets/dump_wooden/j_template.bin）里骨盆关节的 y。transl 是相对模板原点的，要靠它换算骨盆的离地高度 */
export const SMPLH_PELVIS_Y = -0.1908;
/** 同一模板 T 字站姿下最低的顶点（脚底，v_template.bin 的最小 y） */
export const SMPLH_SOLE_Y = -1.161;

/**
 * 源骨架长什么样：哪个模型出的动作就给哪一份（HY-Motion 是 SMPL-H，Kimodo 是 SOMA，见 kimodo.ts）。
 * 都要求：Y 向上、单位米、T 字站姿面朝 +Z、左手在 +X、静止旋转全是单位阵，第 0 个关节是骨盆（根）。
 */
export interface SourceRig {
  name: string;
  jointNames: readonly string[];
  /** 父关节的下标；根是 -1。父关节排在子关节前面 */
  parents: readonly number[];
  /** 标准关节名 → 这副骨架的关节名 */
  map: JointNameMap;
  /** 左腿的髋、膝、踝（分镜里的对照骨架按腿长换比例） */
  leg: readonly [number, number, number];
  /** 对照骨架画哪些关节（每个画一根它到父关节的线；手指不画：画出来一团） */
  drawn: readonly number[];
}

/** 一段源动作（名字是历史原因：最早只有 HY-Motion 一个来源） */
export interface HyMotion {
  rig: SourceRig;
  fps: number;
  frames: number;
  /** [帧][带旋转的关节] 的局部旋转（排在前面的那些关节；没给的恒为单位旋转） */
  rotations: Quat[][];
  /** [帧] 骨盆的世界位置（地面 y = 0） */
  pelvis: Vec3[];
  /** 每个关节的静止偏移（相对父关节；第 0 个是骨盆在 T 字站姿、脚底贴地时的世界位置） */
  offsets: Vec3[];
  /** 源文件里的关节位置和这里重算的 FK 的最大偏差（米）：读对了约定应在 1e-4 以内 */
  fkError: number;
  text: string;
  seed: number;
}

export type SourceMotion = HyMotion;

/** 6D 旋转 → 四元数（插件 geometry.py 的 rot6d_to_rotation_matrix） */
export function rot6dToQuat(r: ArrayLike<number>, o = 0): Quat {
  const a1: Vec3 = [r[o]!, r[o + 2]!, r[o + 4]!];
  const a2: Vec3 = [r[o + 1]!, r[o + 3]!, r[o + 5]!];
  const b1 = unit(a1);
  const d = b1[0] * a2[0] + b1[1] * a2[1] + b1[2] * a2[2];
  const b2 = unit([a2[0] - d * b1[0], a2[1] - d * b1[1], a2[2] - d * b1[2]]);
  const b3: Vec3 = [b1[1] * b2[2] - b1[2] * b2[1], b1[2] * b2[0] - b1[0] * b2[2], b1[0] * b2[1] - b1[1] * b2[0]];
  return qFromBasis(b1, b2, b3);
}

/** 四元数 → 6D（测试和合成夹具用） */
export function quatToRot6d(q: Quat): number[] {
  const c1 = qRotate(q, [1, 0, 0]);
  const c2 = qRotate(q, [0, 1, 0]);
  return [c1[0], c2[0], c1[1], c2[1], c1[2], c2[2]];
}

function unit(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function need(arrays: Map<string, NpyArray>, name: string, shape: (number | undefined)[]): Float64Array {
  const a = arrays.get(name);
  if (!a) throw new Error(`NPZ 里没有 ${name}（有：${[...arrays.keys()].join('、')}）`);
  if (!(a.data instanceof Float64Array)) throw new Error(`${name} 不是数值数组（${a.dtype}）`);
  if (a.shape.length !== shape.length || shape.some((s, i) => s !== undefined && a.shape[i] !== s))
    throw new Error(`${name} 的形状是 (${a.shape.join(', ')})，要 (${shape.map((s) => s ?? 'N').join(', ')})`);
  return a.data;
}

/** 关节的世界旋转和位置（局部旋转没给的关节用单位旋转） */
export function fkChain(parents: readonly number[], local: Quat[], root: Vec3, offsets: Vec3[]): { rot: Quat[]; pos: Vec3[] } {
  const rot: Quat[] = [];
  const pos: Vec3[] = [];
  for (let j = 0; j < parents.length; j++) {
    const p = parents[j]!;
    const r = local[j] ?? [0, 0, 0, 1];
    if (p < 0) {
      rot.push(r);
      pos.push(root);
    } else {
      rot.push(qNormalize(qMul(rot[p]!, r)));
      const d = qRotate(rot[p]!, offsets[j]!);
      pos.push([pos[p]![0] + d[0], pos[p]![1] + d[1], pos[p]![2] + d[2]]);
    }
  }
  return { rot, pos };
}

const fk = (local: Quat[], root: Vec3, offsets: Vec3[]): { rot: Quat[]; pos: Vec3[] } => fkChain(SMPLH_PARENTS, local, root, offsets);

/** HY-Motion 的源骨架：SMPL-H */
export const SMPLH_RIG: SourceRig = {
  name: 'smplh',
  jointNames: SMPLH_JOINT_NAMES,
  parents: SMPLH_PARENTS,
  map: smplhMap(),
  leg: [1, 4, 7],
  drawn: Array.from({ length: SMPLH_BODY_JOINTS - 1 }, (_, i) => i + 1),
};

/** 解析插件 HYMotionSaveNPZ 存的 .npz */
export function parseHyMotion(bytes: Uint8Array): HyMotion {
  const arrays = readNpz(bytes);
  const rot6d = need(arrays, 'rot6d', [undefined, SMPLH_BODY_JOINTS, 6]);
  const frames = arrays.get('rot6d')!.shape[0]!;
  const transl = need(arrays, 'transl', [frames, 3]);
  const kp = need(arrays, 'keypoints3d', [frames, SMPLH_JOINT_NAMES.length, 3]);
  const text = arrays.get('text')?.data;
  const seed = arrays.get('seed')?.data;
  if (frames < 2) throw new Error('NPZ 里不到两帧');

  const rotations: Quat[][] = [];
  for (let f = 0; f < frames; f++) {
    const row: Quat[] = [];
    for (let j = 0; j < SMPLH_BODY_JOINTS; j++) row.push(rot6dToQuat(rot6d, (f * SMPLH_BODY_JOINTS + j) * 6));
    // 相邻帧取同一半球，插值不绕远路
    if (f > 0) row.forEach((q, j) => {
      if (qDot(q, rotations[f - 1]![j]!) < 0) row[j] = [-q[0], -q[1], -q[2], -q[3]];
    });
    rotations.push(row);
  }
  const key = (f: number, j: number): Vec3 => {
    const o = (f * SMPLH_JOINT_NAMES.length + j) * 3;
    return [kp[o]!, kp[o + 1]!, kp[o + 2]!];
  };

  // 骨长：第 0 帧反推
  const world0 = fk(rotations[0]!, [0, 0, 0], SMPLH_JOINT_NAMES.map(() => [0, 0, 0]));
  const offsets: Vec3[] = [];
  const k00 = key(0, 0);
  offsets.push([k00[0], SMPLH_PELVIS_Y - SMPLH_SOLE_Y, k00[2]]);
  for (let j = 1; j < SMPLH_JOINT_NAMES.length; j++) {
    const p = SMPLH_PARENTS[j]!;
    const a = key(0, j), b = key(0, p);
    offsets.push(qRotate(qConj(world0.rot[p]!), [a[0] - b[0], a[1] - b[1], a[2] - b[2]]));
  }
  // 自检：每一帧用反推的骨长做 FK，和 keypoints3d 比（keypoints 不含 transl，以骨盆为基准比相对位置）
  let fkError = 0;
  for (let f = 0; f < frames; f++) {
    const w = fk(rotations[f]!, key(f, 0), offsets);
    for (let j = 0; j < SMPLH_JOINT_NAMES.length; j++) {
      const k = key(f, j);
      fkError = Math.max(fkError, Math.hypot(w.pos[j]![0] - k[0], w.pos[j]![1] - k[1], w.pos[j]![2] - k[2]));
    }
  }

  const pelvis: Vec3[] = [];
  for (let f = 0; f < frames; f++) {
    // 骨盆的世界位置 = 模板骨盆 + transl；keypoints 的骨盆 x、z 就是模板骨盆的 x、z（只在 y 上挪过）
    const k0 = key(f, 0);
    pelvis.push([k0[0] + transl[f * 3]!, SMPLH_PELVIS_Y + transl[f * 3 + 1]!, k0[2] + transl[f * 3 + 2]!]);
  }
  return {
    rig: SMPLH_RIG,
    fps: HYMOTION_FPS,
    frames,
    rotations,
    pelvis,
    offsets,
    fkError,
    text: Array.isArray(text) ? (text[0] ?? '') : '',
    seed: seed instanceof Float64Array ? seed[0]! : 0,
  };
}

/** 截取 [from, to] 秒（含两端的帧） */
export function trimMotion(m: HyMotion, from: number, to: number): HyMotion {
  const a = Math.max(0, Math.round(from * m.fps));
  const b = Math.min(m.frames - 1, Math.round(to * m.fps));
  if (b - a < 1) throw new Error(`裁剪 ${from}:${to} 秒之后不到两帧（片段共 ${((m.frames - 1) / m.fps).toFixed(2)} 秒）`);
  return { ...m, frames: b - a + 1, rotations: m.rotations.slice(a, b + 1), pelvis: m.pelvis.slice(a, b + 1) };
}

/** 骨盆左右轴在地面上的朝向角（弧度）：0 = 骨盆的 +X 指向世界 +X（面朝 +Z） */
export function headingOf(root: Quat): number {
  const x = qRotate(root, [1, 0, 0]);
  return Math.atan2(-x[2], x[0]);
}

/** 整段绕 Y 轴转 yaw（弧度），以第 0 帧骨盆的水平位置为轴心 */
export function rotateMotion(m: HyMotion, yaw: number): HyMotion {
  const q: Quat = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
  const pivot = m.pelvis[0]!;
  return {
    ...m,
    rotations: m.rotations.map((row) => row.map((r, j) => (j === 0 ? qNormalize(qMul(q, r)) : r))),
    pelvis: m.pelvis.map((p) => {
      const d = qRotate(q, [p[0] - pivot[0], 0, p[2] - pivot[2]]);
      return [pivot[0] + d[0], p[1], pivot[2] + d[2]];
    }),
  };
}

/**
 * 估"上"的方向（视频里采的动作用：镜头带俯仰、歪了的时候，估出来的人整个跟着歪几度，走动时还会顺着斜面爬高）。
 * 依据：踩实了的脚都在同一个平面（地面）上。取每只脚"不怎么动、也没有比另一只脚高出一截"的那些帧的脚踝位置，
 * 最小二乘拟合 y = a·x + b·z + c，法线 (−a, 1, −b) 就是"上"。人只在一个方向上走动时另一个方向的斜率定不出来：
 * 给 a、b 加一点往 0 拉的力（相当于每个方向上至少要有十几厘米的散布才算数），定不出来的那个方向就当它是平的。
 * （试过用脚底的朝向估：单目估计的脚总是往下勾十来度，估出来的"歪"大了一倍，不能用。）
 * 踩实的帧太少（不到 6 个）返回 null。tilt 是它和 +Y 的夹角（度）
 */
export function estimateUp(m: HyMotion): { up: Vec3; tilt: number; frames: number } | null {
  const names = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
  const feet = (['foot_l', 'foot_r'] as const).map((k) => names(m.rig.map[k]).map((n) => m.rig.jointNames.indexOf(n)).find((j) => j >= 0) ?? -1);
  if (feet.some((j) => j < 0)) return null;
  const world = m.rotations.map((row, f) => fkChain(m.rig.parents, row, m.pelvis[f]!, m.offsets));
  const pts: Vec3[] = [];
  for (const [k, j] of feet.entries()) {
    const other = feet[1 - k]!;
    for (let f = 0; f < m.frames; f++) {
      const f0 = Math.max(0, f - 1), f1 = Math.min(m.frames - 1, f + 1);
      const a = world[f0]!.pos[j]!, b = world[f1]!.pos[j]!;
      const speed = (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * m.fps) / (f1 - f0 || 1);
      const p = world[f]!.pos[j]!;
      if (speed < 0.2 && p[1] < world[f]!.pos[other]![1] + 0.08) pts.push(p);
    }
  }
  if (pts.length < 6) return null;
  // 去掉均值之后解 2 × 2 的正规方程（带岭回归项）
  const mean = [0, 1, 2].map((k) => pts.reduce((s2, p) => s2 + p[k]!, 0) / pts.length);
  let sxx = 0, szz = 0, sxz = 0, sxy = 0, szy = 0;
  for (const p of pts) {
    const x = p[0] - mean[0]!, y = p[1] - mean[1]!, z = p[2] - mean[2]!;
    sxx += x * x;
    szz += z * z;
    sxz += x * z;
    sxy += x * y;
    szy += z * y;
  }
  const ridge = pts.length * 0.12 * 0.12;
  const A = sxx + ridge, B = sxz, C = szz + ridge;
  const det = A * C - B * B;
  const a = (sxy * C - szy * B) / det, b = (szy * A - sxy * B) / det;
  const l = Math.hypot(a, 1, b);
  const up: Vec3 = [-a / l, 1 / l, -b / l];
  return { up, tilt: (Math.acos(Math.max(-1, Math.min(1, up[1]))) * 180) / Math.PI, frames: pts.length };
}

/** 整段转一下，让 up 这个方向变成 +Y（以第 0 帧的骨盆为轴心） */
export function levelMotion(m: HyMotion, up: Vec3): HyMotion {
  const q = qFromTo(up, [0, 1, 0]);
  const pivot = m.pelvis[0]!;
  return {
    ...m,
    rotations: m.rotations.map((row) => row.map((r, j) => (j === 0 ? qNormalize(qMul(q, r)) : r))),
    pelvis: m.pelvis.map((p) => {
      const d = qRotate(q, [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]]);
      return [pivot[0] + d[0], pivot[1] + d[1], pivot[2] + d[2]];
    }),
  };
}

/** 以哪一刻的朝向为"正前方"：开头、结尾、全片平均，或某一秒（例如出招的那一刻） */
export type FaceMode = 'start' | 'end' | 'mean' | number;

/** 每一帧骨盆的朝向角（弧度，已展开成连续的，不在 ±π 处跳） */
export function headings(m: HyMotion): number[] {
  const out: number[] = [];
  for (const row of m.rotations) {
    let h = headingOf(row[0]!);
    if (out.length) {
      const prev = out[out.length - 1]!;
      while (h - prev > Math.PI) h -= 2 * Math.PI;
      while (h - prev < -Math.PI) h += 2 * Math.PI;
    }
    out.push(h);
  }
  return out;
}

/** 转正：让 face 指定那一刻的骨盆面朝 +Z；extraYaw（弧度）再额外转一个角 */
export function faceForward(m: HyMotion, extraYaw = 0, face: FaceMode = 'start'): HyMotion {
  const h = headings(m);
  let ref: number;
  if (face === 'start') ref = h[0]!;
  else if (face === 'end') ref = h[h.length - 1]!;
  else if (face === 'mean') ref = Math.atan2(h.reduce((s, a) => s + Math.sin(a), 0), h.reduce((s, a) => s + Math.cos(a), 0));
  else ref = h[Math.max(0, Math.min(m.frames - 1, Math.round(face * m.fps)))]!;
  return rotateMotion(m, -ref + extraYaw);
}

/** 这段动作原地转了多少（相对开头的最大朝向偏差，度）、骨盆水平走了多远（首尾直线距离和全程最远，米） */
export function driftOf(m: HyMotion): { turn: number; net: number; reach: number } {
  const h = headings(m);
  const turn = Math.max(...h.map((a) => Math.abs(a - h[0]!))) * (180 / Math.PI);
  const p0 = m.pelvis[0]!;
  const d = m.pelvis.map((p) => Math.hypot(p[0] - p0[0], p[2] - p0[2]));
  return { turn, net: d[d.length - 1]!, reach: Math.max(...d) };
}

/** 源骨架：T 字站姿、单位旋转、骨长取自这段动作；骨盆放在脚底贴地时的高度 */
export function sourceSkeleton(rig: SourceRig, offsets: readonly Vec3[]): SkeletonData {
  const joints: JointData[] = rig.jointNames.map((name, j) => ({
    name,
    parent: rig.parents[j]!,
    rest: { t: [...offsets[j]!] as Vec3, r: [0, 0, 0, 1], s: [1, 1, 1] },
  }));
  return { name: rig.name, joints, inverseBind: new Float32Array(joints.length * 16), sockets: [] };
}

export const smplhSkeleton = (offsets: readonly Vec3[]): SkeletonData => sourceSkeleton(SMPLH_RIG, offsets);

/** 源片段：带旋转的关节的旋转轨 + 骨盆的平移轨 */
export function sourceClip(m: HyMotion, name: string): ClipData {
  const times = new Float32Array(m.frames).map((_, f) => f / m.fps);
  const tracks: JointTracks[] = [];
  const animated = m.rotations[0]?.length ?? 0;
  for (let j = 0; j < animated; j++) {
    const values = new Float32Array(m.frames * 4);
    m.rotations.forEach((row, f) => values.set(row[j]!, f * 4));
    const jt: JointTracks = { joint: j, r: { times, values } };
    if (j === 0) {
      const tv = new Float32Array(m.frames * 3);
      m.pelvis.forEach((p, f) => tv.set(p, f * 3));
      jt.t = { times, values: tv };
    }
    tracks.push(jt);
  }
  return { name, duration: (m.frames - 1) / m.fps, loop: false, tracks, markers: [] };
}

export interface ImportOptions {
  name: string;
  /** 输出采样率，缺省 30（= 源） */
  fps?: number;
  /** 髋的水平位移：'detrend'（缺省，去掉首尾之间的匀速位移）/ 'strip'（原地）/ 'keep' */
  root?: 'detrend' | 'strip' | 'keep';
  /**
   * 贴地：true（缺省）= 整段按全片最低的脚 / 膝平移一个常数；false = 不贴；
   * 'per-frame' = 逐帧贴地（陷进地面的帧把髋抬上来，只抬不压、前后抹平，见 post.ts 的 liftPerFrame）；
   * 'follow' = 跟着地面走（视频里采的动作：先按前后半秒里踩地的高度把慢慢的飘、沉挪回去，再逐帧贴地；见 post.ts 的 followGround）
   */
  ground?: boolean | 'per-frame' | 'follow';
  /** 标成循环片段：loopMode 'blend'（缺省）末尾 loopBlend 秒渐变回第 0 帧；'crossfade' 首尾各取 loopBlend 秒交叉淡化（片段短这么多） */
  loop?: boolean;
  loopBlend?: number;
  loopMode?: 'blend' | 'crossfade';
  /** 开头 / 结尾若干秒渐变成参考片段某一刻的姿势（第一帧 / 最后一帧就是那个姿势） */
  blendIn?: PoseRef;
  blendOut?: PoseRef;
  markers?: ClipMarker[];
  /** 留下手指、拇指的轨道（缺省丢掉：源里手指恒为平伸） */
  fingers?: boolean;
}

export interface ImportReport {
  frames: number;
  duration: number;
  /** 贴地时整段在 y 上挪了多少（米） */
  groundShift: number;
  /** 每一帧最低接触点的高度：全片最小（贴地后是 0）和最大（大于几厘米说明有腾空或有一段脚没着地） */
  lowestMin: number;
  lowestMax: number;
  /** 最低接触点是膝盖的帧数（跪姿） */
  kneeFrames: number;
  /** 逐帧贴地抬了多少（只在 ground = 'per-frame' / 'follow' 时有） */
  lift?: LiftReport;
  /** 跟着地面走时挪得最多的那一帧挪了多少（米；只在 ground = 'follow' 时有） */
  follow?: number;
  blendIn?: BlendReport;
  blendOut?: BlendReport;
}

/** 片段在每个采样时刻的最低接触点（脚底和膝盖前沿，整段贴地按它） */
function lowestContacts(target: SkeletonData, clip: ClipData, times: ArrayLike<number>): { y: number; knee: boolean }[] {
  const pts = contactPoints(target);
  const pose = createPose(target);
  const world = new Float32Array(target.joints.length * 16);
  const out: { y: number; knee: boolean }[] = [];
  for (let f = 0; f < times.length; f++) {
    sampleClip(target, clip, times[f]!, pose);
    computeWorldMatrices(target, pose, world);
    out.push(lowestPoint(world, pts));
  }
  return out;
}

/** 把一段源动作搬到 target（标准骨架，或生成角色的那副同名骨架）上 */
export function importMotion(m: HyMotion, target: SkeletonData, options: ImportOptions): { clip: ClipData; report: ImportReport } {
  const source = sourceSkeleton(m.rig, m.offsets);
  const fps = options.fps ?? m.fps;
  let clip = retargetClip(source, sourceClip(m, options.name), target, {
    map: m.rig.map,
    fps,
    name: options.name,
    rootMotion: options.root ?? 'detrend',
    alignFrames: false,
    // 三种来源的静止姿势躯干都是直立的：躯干照抄相对静止姿势的转动，不按骨方向校正（脊柱根的深浅各家不一样，校正会让人佝偻）
    trunkCorrection: false,
  });
  if (!options.fingers) {
    const drop = new Set(target.joints.map((j, i) => (/^(fingers|thumb)_[lr]$/.test(j.name) ? i : -1)).filter((i) => i >= 0));
    clip = { ...clip, tracks: clip.tracks.filter((t) => !drop.has(t.joint)) };
  }

  if (options.loop) {
    // blend：末尾一段渐变回第 0 帧（平滑步）；crossfade：首尾各取一段交叉淡化
    clip = options.loopMode === 'crossfade' ? crossfadeLoop(clip, options.loopBlend ?? 0.25, fps) : blendLoop(clip, options.loopBlend ?? 0.25, fps);
  }
  const hips = target.joints.findIndex((j) => j.name === 'hips');
  const hipsTrack = clip.tracks.find((t) => t.joint === hips)?.t;
  const times = clip.tracks[0]?.r?.times ?? new Float32Array([0]);

  let groundShift = 0;
  let lows = lowestContacts(target, clip, times);
  let lift: LiftReport | undefined;
  let follow: number | undefined;
  if (options.ground === 'follow') {
    const fr = followGround(target, clip);
    follow = fr.follow.max;
    const r = liftPerFrame(target, fr.clip);
    clip = r.clip;
    lift = r.lift;
  } else if (options.ground === 'per-frame') {
    const r = liftPerFrame(target, clip);
    clip = r.clip;
    lift = r.lift;
  } else if (options.ground !== false && hipsTrack) {
    groundShift = -Math.min(...lows.map((l) => l.y));
    for (let f = 0; f < hipsTrack.times.length; f++) hipsTrack.values[f * 3 + 1] = hipsTrack.values[f * 3 + 1]! + groundShift;
    lows = lows.map((l) => ({ ...l, y: l.y + groundShift }));
  }

  // 渐变到参考姿势放在贴地之后：第一帧 / 最后一帧要和参考姿势逐值相同，不能再被贴地挪动
  let blendIn: BlendReport | undefined, blendOut: BlendReport | undefined;
  if (options.blendIn && options.blendOut && options.blendIn.duration + options.blendOut.duration > clip.duration + 1e-6)
    throw new Error(`开头渐变 ${options.blendIn.duration} 秒 + 结尾渐变 ${options.blendOut.duration} 秒比片段（${clip.duration.toFixed(2)} 秒）还长`);
  if (options.blendIn) ({ clip, report: blendIn } = blendToPose(target, clip, options.blendIn, 'in'));
  if (options.blendOut) ({ clip, report: blendOut } = blendToPose(target, clip, options.blendOut, 'out'));
  if (lift || blendIn || blendOut) lows = lowestContacts(target, clip, times);

  const duration = clip.duration;
  const markers = (options.markers ?? []).map((mk) => {
    if (!(mk.time >= 0 && mk.time <= duration + 1e-6)) throw new Error(`标记 ${mk.name}@${mk.time} 超出片段时长 ${duration.toFixed(2)} 秒`);
    return { ...mk };
  });
  markers.sort((a, b) => a.time - b.time);
  clip = { ...clip, markers };
  return {
    clip,
    report: {
      frames: times.length,
      duration,
      groundShift,
      lowestMin: Math.min(...lows.map((l) => l.y)),
      lowestMax: Math.max(...lows.map((l) => l.y)),
      kneeFrames: lows.filter((l) => l.knee).length,
      ...(lift ? { lift } : {}),
      ...(follow !== undefined ? { follow } : {}),
      ...(blendIn ? { blendIn } : {}),
      ...(blendOut ? { blendOut } : {}),
    },
  };
}

/** 源骨架（身体的那些关节）在某一时刻的世界位置，按 target 的比例换到目标的髋上（分镜里画对照骨架用） */
export function sourceSkeletonLines(m: HyMotion, target: SkeletonData, clip: ClipData, time: number): { a: Vec3; b: Vec3 }[] {
  const source = sourceSkeleton(m.rig, m.offsets);
  const src = sourceClip(m, 'src');
  const sp = sampleClip(source, src, time, createPose(source));
  const sw = computeWorldMatrices(source, sp);
  const tp = sampleClip(target, clip, time, createPose(target));
  const tw = computeWorldMatrices(target, tp);
  const hips = target.joints.findIndex((j) => j.name === 'hips');
  const th = matPosition(tw, hips * 16);
  const sh = matPosition(sw, 0);
  // 比例：两副骨架的腿长（髋 → 膝 → 踝）
  const restS = computeWorldMatrices(source, createPose(source));
  const restT = computeWorldMatrices(target, createPose(target));
  const legS = chain(restS, [...m.rig.leg]);
  const idx = (n: string): number => target.joints.findIndex((j) => j.name === n);
  const legT = chain(restT, [idx('thigh_l'), idx('calf_l'), idx('foot_l')]);
  const k = legT / legS;
  const at = (j: number): Vec3 => {
    const p = matPosition(sw, j * 16);
    return [th[0] + (p[0] - sh[0]) * k, th[1] + (p[1] - sh[1]) * k, th[2] + (p[2] - sh[2]) * k];
  };
  const lines: { a: Vec3; b: Vec3 }[] = [];
  for (const j of m.rig.drawn) lines.push({ a: at(m.rig.parents[j]!), b: at(j) });
  return lines;
}

function chain(world: Float32Array, joints: number[]): number {
  let sum = 0;
  for (let i = 1; i < joints.length; i++) {
    const a = matPosition(world, joints[i - 1]! * 16), b = matPosition(world, joints[i]! * 16);
    sum += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  return sum;
}

/** 世界旋转（测试用：看目标骨架上某根骨在某时刻指向哪） */
export function worldRotations(target: SkeletonData, clip: ClipData, time: number): Quat[] {
  const w = computeWorldMatrices(target, sampleClip(target, clip, time, createPose(target)));
  return target.joints.map((_, i) => matRotation(w, i * 16));
}
