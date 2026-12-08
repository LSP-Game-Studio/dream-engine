// Kimodo（NVIDIA 的文生动作模型，本机单独装的一份，kimodo_gen 命令行）的 NPZ → 一段源动作，之后走 hymotion.ts 里同一条导入流程。
//
// ── NPZ 里有什么（读 kimodo/exports/motion_io.py 的 save_kimodo_npz、kimodo/skeleton/definitions.py 确认） ──
//   local_rot_mats  (帧, 77, 3, 3)  SOMA 77 关节骨架每个关节的**局部**旋转矩阵（相对父关节；第 0 个 Hips 是全局朝向）。
//                                   矩阵左乘列向量：世界 = 父 · 局部；按行存（m[行][列]）。
//   root_positions  (帧, 3)         Hips 的世界位置，米，地面 y = 0。
//   posed_joints    (帧, 77, 3)     77 个关节的世界位置（含根的位移）。这里拿它反推骨长，并和重算的 FK 对一遍。
//   global_rot_mats、foot_contacts、smooth_root_pos、global_root_heading：这里不用。
//   帧率固定 30（模型配置里 motion_rep.fps = 30）。提示词和种子不在 NPZ 里：在同目录的 meta.json（--save_example_dir 存的）。
// 坐标系：Y 向上、单位米、面朝 +Z、左手在 +X；静止旋转全是单位阵时是 T 字站姿——和标准骨架、和 SMPL 一样。
// 模型本身只出 30 个身体关节，手指是 Kimodo 补上的一个固定的放松手型：导入时照样丢掉手指的轨道。
import type { Quat, Vec3 } from '@dream/format';
import { qConj, qDot, qFromBasis, qRotate, somaMap } from '@dream/anim';
import { fkChain, type HyMotion, type SourceRig } from './hymotion';
import { readNpz, type NpyArray } from './npz';

const FINGERS = ['Thumb1', 'Thumb2', 'Thumb3', 'ThumbEnd'].concat(
  ...['Index', 'Middle', 'Ring', 'Pinky'].map((f) => [1, 2, 3, 4, 'End'].map((k) => `${f}${k}`)),
);

/** 一只手：手腕和 24 个手指关节（每根手指一条链，根在手腕上） */
function hand(side: 'Left' | 'Right'): [string, string][] {
  const out: [string, string][] = [];
  FINGERS.forEach((f, i) => {
    const first = f === 'Thumb1' || f.endsWith('1');
    out.push([`${side}Hand${f}`, first ? `${side}Hand` : `${side}Hand${FINGERS[i - 1]!}`]);
  });
  return out;
}

function arm(side: 'Left' | 'Right'): [string, string][] {
  return [
    [`${side}Shoulder`, 'Chest'],
    [`${side}Arm`, `${side}Shoulder`],
    [`${side}ForeArm`, `${side}Arm`],
    [`${side}Hand`, `${side}ForeArm`],
    ...hand(side),
  ];
}

function leg(side: 'Left' | 'Right'): [string, string][] {
  return [
    [`${side}Leg`, 'Hips'],
    [`${side}Shin`, `${side}Leg`],
    [`${side}Foot`, `${side}Shin`],
    [`${side}ToeBase`, `${side}Foot`],
    [`${side}ToeEnd`, `${side}ToeBase`],
  ];
}

/** SOMA 的 77 个关节和父关节（顺序同 Kimodo 的 SOMASkeleton77.bone_order_names_with_parents） */
const SOMA_BONES: [string, string | null][] = [
  ['Hips', null],
  ['Spine1', 'Hips'],
  ['Spine2', 'Spine1'],
  ['Chest', 'Spine2'],
  ['Neck1', 'Chest'],
  ['Neck2', 'Neck1'],
  ['Head', 'Neck2'],
  ['HeadEnd', 'Head'],
  ['Jaw', 'Head'],
  ['LeftEye', 'Head'],
  ['RightEye', 'Head'],
  ...arm('Left'),
  ...arm('Right'),
  ...leg('Left'),
  ...leg('Right'),
];

export const SOMA_JOINT_NAMES: readonly string[] = SOMA_BONES.map(([n]) => n);
export const SOMA_PARENTS: readonly number[] = SOMA_BONES.map(([, p]) => (p === null ? -1 : SOMA_JOINT_NAMES.indexOf(p)));
export const KIMODO_FPS = 30;

const at = (n: string): number => SOMA_JOINT_NAMES.indexOf(n);

/** Kimodo 的源骨架：SOMA。对照骨架只画身体（躯干、头、四肢），不画手指和脸上的关节 */
export const SOMA_RIG: SourceRig = {
  name: 'soma77',
  jointNames: SOMA_JOINT_NAMES,
  parents: SOMA_PARENTS,
  map: somaMap(),
  leg: [at('LeftLeg'), at('LeftShin'), at('LeftFoot')],
  drawn: SOMA_JOINT_NAMES.map((n, j) => (j === 0 || /Hand.|Jaw|Eye/.test(n) ? -1 : j)).filter((j) => j >= 0),
};

function need(arrays: Map<string, NpyArray>, name: string, shape: (number | undefined)[]): Float64Array {
  const a = arrays.get(name);
  if (!a) throw new Error(`NPZ 里没有 ${name}（有：${[...arrays.keys()].join('、')}）`);
  if (!(a.data instanceof Float64Array)) throw new Error(`${name} 不是数值数组（${a.dtype}）`);
  if (a.shape.length !== shape.length || shape.some((s, i) => s !== undefined && a.shape[i] !== s))
    throw new Error(`${name} 的形状是 (${a.shape.join(', ')})，要 (${shape.map((s) => s ?? 'N').join(', ')})`);
  return a.data;
}

/** 是不是 Kimodo 存的 NPZ（看有没有 local_rot_mats） */
export function isKimodoNpz(bytes: Uint8Array): boolean {
  return readNpz(bytes).has('local_rot_mats');
}

/** 按行存的 3 × 3 旋转矩阵 → 四元数 */
export function rotMatToQuat(m: ArrayLike<number>, o = 0): Quat {
  return qFromBasis([m[o]!, m[o + 3]!, m[o + 6]!], [m[o + 1]!, m[o + 4]!, m[o + 7]!], [m[o + 2]!, m[o + 5]!, m[o + 8]!]);
}

/** 解析 kimodo_gen 存的 .npz（SOMA 骨架的模型；G1 机器人、SMPL-X 的那两种不收）。提示词和种子由调用方给（NPZ 里没有） */
export function parseKimodo(bytes: Uint8Array, meta: { text?: string; seed?: number } = {}): HyMotion {
  const arrays = readNpz(bytes);
  const J = SOMA_JOINT_NAMES.length;
  const jointCount = arrays.get('local_rot_mats')?.shape[1];
  if (jointCount !== undefined && jointCount !== J)
    throw new Error(`这个 NPZ 是 ${jointCount} 个关节的骨架：只收 SOMA 的 ${J} 关节（Kimodo-SOMA-* 模型）`);
  const rot = need(arrays, 'local_rot_mats', [undefined, J, 3, 3]);
  const frames = arrays.get('local_rot_mats')!.shape[0]!;
  const rootPos = need(arrays, 'root_positions', [frames, 3]);
  const posed = need(arrays, 'posed_joints', [frames, J, 3]);
  if (frames < 2) throw new Error('NPZ 里不到两帧');

  const rotations: Quat[][] = [];
  for (let f = 0; f < frames; f++) {
    const row: Quat[] = [];
    for (let j = 0; j < J; j++) row.push(rotMatToQuat(rot, (f * J + j) * 9));
    // 相邻帧取同一半球，插值不绕远路
    if (f > 0) row.forEach((q, j) => {
      if (qDot(q, rotations[f - 1]![j]!) < 0) row[j] = [-q[0], -q[1], -q[2], -q[3]];
    });
    rotations.push(row);
  }
  const joint = (f: number, j: number): Vec3 => {
    const o = (f * J + j) * 3;
    return [posed[o]!, posed[o + 1]!, posed[o + 2]!];
  };
  const pelvis: Vec3[] = [];
  for (let f = 0; f < frames; f++) pelvis.push([rootPos[f * 3]!, rootPos[f * 3 + 1]!, rootPos[f * 3 + 2]!]);

  // 骨长：第 0 帧反推（offset_j = 父的世界旋转⁻¹ · (p_j − p_父)）
  const zero: Vec3[] = SOMA_JOINT_NAMES.map(() => [0, 0, 0]);
  const world0 = fkChain(SOMA_PARENTS, rotations[0]!, [0, 0, 0], zero);
  const offsets: Vec3[] = [[0, 0, 0]];
  for (let j = 1; j < J; j++) {
    const p = SOMA_PARENTS[j]!;
    const a = joint(0, j), b = joint(0, p);
    offsets.push(qRotate(qConj(world0.rot[p]!), [a[0] - b[0], a[1] - b[1], a[2] - b[2]]));
  }
  // 骨盆的静止高度：T 字站姿下最低的关节（脚尖）落在地面上
  const rest = fkChain(SOMA_PARENTS, [], [0, 0, 0], offsets);
  offsets[0] = [0, -Math.min(...rest.pos.map((p) => p[1])), 0];
  // 自检：每一帧重算 FK，和 posed_joints 比
  let fkError = 0;
  for (let f = 0; f < frames; f++) {
    const w = fkChain(SOMA_PARENTS, rotations[f]!, pelvis[f]!, offsets);
    for (let j = 0; j < J; j++) {
      const k = joint(f, j);
      fkError = Math.max(fkError, Math.hypot(w.pos[j]![0] - k[0], w.pos[j]![1] - k[1], w.pos[j]![2] - k[2]));
    }
  }
  return { rig: SOMA_RIG, fps: KIMODO_FPS, frames, rotations, pelvis, offsets, fkError, text: meta.text ?? '', seed: meta.seed ?? 0 };
}
