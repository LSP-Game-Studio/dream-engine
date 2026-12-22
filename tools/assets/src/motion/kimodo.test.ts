// Kimodo 的 NPZ 导入：SOMA 关节表、关节名对照、旋转矩阵的读法、一段合成的动作导入后关节朝向、提示词和片段名从哪来。
// 合成动作的模板是手写的近似 SOMA T 字站姿（Y 向上、面朝 +Z、左手 +X，Hips 在原点），不依赖本机装的 Kimodo。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Quat, Vec3 } from '@dream/format';
import { buildHumanoid, qAxisAngle, qMul, qNormalize, qRotate, resolveJointMap, somaMap } from '@dream/anim';
import { importMotion, sourceSkeleton, sourceSkeletonLines, worldRotations } from './hymotion';
import { KIMODO_FPS, SOMA_JOINT_NAMES, SOMA_PARENTS, SOMA_RIG, isKimodoNpz, parseKimodo, rotMatToQuat } from './kimodo';
import { encodeNpz } from './npz';
import { clipNameOf, kimodoMeta } from './run';

const DEG = Math.PI / 180;
const ID: Quat = [0, 0, 0, 1];
const J = SOMA_JOINT_NAMES.length;
/** 模板里最低的关节（脚尖）离 Hips 多远：站着时 Hips 离地这么高 */
const HIPS_HEIGHT = 1.005;

/** 近似的 SOMA 中性模板（米，Hips 在原点） */
function template(): Vec3[] {
  const named: Record<string, Vec3> = {
    Hips: [0, 0, 0],
    Spine1: [0, 0.05, -0.001],
    Spine2: [0, 0.12, -0.005],
    Chest: [0, 0.197, -0.009],
    Neck1: [0, 0.47, 0.02],
    Neck2: [0, 0.53, 0.025],
    Head: [0, 0.598, 0.028],
    HeadEnd: [0, 0.759, 0.01],
    Jaw: [0, 0.6, 0.05],
    LeftEye: [0.03, 0.66, 0.09],
    RightEye: [-0.03, 0.66, 0.09],
  };
  for (const [S, x] of [['Left', 1], ['Right', -1]] as const) {
    named[`${S}Shoulder`] = [x * 0.016, 0.429, 0.042];
    named[`${S}Arm`] = [x * 0.165, 0.429, -0.013];
    named[`${S}ForeArm`] = [x * 0.453, 0.429, -0.013];
    named[`${S}Hand`] = [x * 0.724, 0.429, -0.013];
    named[`${S}Leg`] = [x * 0.1, -0.084, 0.026];
    named[`${S}Shin`] = [x * 0.1, -0.517, 0.018];
    named[`${S}Foot`] = [x * 0.1, -0.938, -0.017];
    named[`${S}ToeBase`] = [x * 0.1, -0.989, 0.115];
    named[`${S}ToeEnd`] = [x * 0.1, -HIPS_HEIGHT, 0.181];
    // 手指：沿手臂往外，四指并排，拇指偏前、略向下
    for (const [f, dz, dy] of [['Thumb', 0.032, -0.014], ['Index', 0.02, 0.003], ['Middle', 0, 0.003], ['Ring', -0.018, 0], ['Pinky', -0.035, -0.004]] as const) {
      ['1', '2', '3', '4', 'End'].forEach((k, i) => {
        named[`${S}Hand${f}${k}`] = [x * (0.724 + 0.03 + 0.025 * i), 0.429 + dy, -0.013 + dz];
      });
    }
  }
  return SOMA_JOINT_NAMES.map((n) => named[n]!);
}

function fkTemplate(local: Quat[], root: Vec3): Vec3[] {
  const tpl = template();
  const rot: Quat[] = [];
  const pos: Vec3[] = [];
  SOMA_PARENTS.forEach((p, j) => {
    const r = local[j] ?? ID;
    if (p < 0) {
      rot.push(r);
      pos.push(root);
      return;
    }
    rot.push(qNormalize(qMul(rot[p]!, r)));
    const d = qRotate(rot[p]!, [tpl[j]![0] - tpl[p]![0], tpl[j]![1] - tpl[p]![1], tpl[j]![2] - tpl[p]![2]]);
    pos.push([pos[p]![0] + d[0], pos[p]![1] + d[1], pos[p]![2] + d[2]]);
  });
  return pos;
}

/** 四元数 → 按行存的 3 × 3 矩阵（列是三根轴转过之后的样子） */
function quatToRotMat(q: Quat): number[] {
  const x = qRotate(q, [1, 0, 0]), y = qRotate(q, [0, 1, 0]), z = qRotate(q, [0, 0, 1]);
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

interface SynthFrame {
  rot?: Record<string, Quat>;
  /** Hips 相对站立位置的位移 */
  move?: Vec3;
}

/** 按 Kimodo save_kimodo_npz 的格式写一个 NPZ（只写导入用到的三个数组） */
function synthNpz(frames: SynthFrame[], joints = J): Uint8Array {
  const local: number[] = [];
  const root: number[] = [];
  const posed: number[] = [];
  for (const fr of frames) {
    const q = SOMA_JOINT_NAMES.map((n) => fr.rot?.[n] ?? ID);
    for (let j = 0; j < joints; j++) local.push(...quatToRotMat(q[j]!));
    const m = fr.move ?? [0, 0, 0];
    const r: Vec3 = [m[0], HIPS_HEIGHT + m[1], m[2]];
    root.push(...r);
    fkTemplate(q, r).slice(0, joints).forEach((p) => posed.push(...p));
  }
  const n = frames.length;
  return encodeNpz({
    posed_joints: { shape: [n, joints, 3], data: posed },
    local_rot_mats: { shape: [n, joints, 3, 3], data: local },
    root_positions: { shape: [n, 3], data: root },
  });
}

const rig = buildHumanoid();
const std = rig.skeleton;
const idx = (n: string): number => std.joints.findIndex((j) => j.name === n);
const soma = (n: string): number => SOMA_JOINT_NAMES.indexOf(n);

function boneDir(rot: Quat[], joint: string, child: string): Vec3 {
  const a = rig.restPositions[idx(joint)]!, b = rig.restPositions[idx(child)]!;
  const d = qRotate(rot[idx(joint)]!, [b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  const l = Math.hypot(...d);
  return [d[0] / l, d[1] / l, d[2] / l];
}

function srcBone(rot: Record<string, Quat>, a: string, b: string): Vec3 {
  const p = fkTemplate(SOMA_JOINT_NAMES.map((n) => rot[n] ?? ID), [0, 0, 0]);
  const d: Vec3 = [p[soma(b)]![0] - p[soma(a)]![0], p[soma(b)]![1] - p[soma(a)]![1], p[soma(b)]![2] - p[soma(a)]![2]];
  const l = Math.hypot(...d);
  return [d[0] / l, d[1] / l, d[2] / l];
}

const close = (a: Vec3, b: Vec3, tol = 0.05): void => {
  expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(tol);
};

describe('SOMA 关节表', () => {
  it('77 个关节，父关节排在前面；顺序同 Kimodo（几个下标对一下）', () => {
    expect(J).toBe(77);
    expect(new Set(SOMA_JOINT_NAMES).size).toBe(77);
    SOMA_PARENTS.forEach((p, j) => expect(p).toBeLessThan(j));
    expect(SOMA_PARENTS.filter((p) => p < 0)).toHaveLength(1);
    expect([soma('LeftShoulder'), soma('RightShoulder'), soma('LeftLeg'), soma('RightLeg'), soma('RightToeEnd')]).toEqual([11, 39, 67, 72, 76]);
    const parent = (n: string): string => SOMA_JOINT_NAMES[SOMA_PARENTS[soma(n)]!]!;
    expect(parent('LeftHandThumb1')).toBe('LeftHand');
    expect(parent('LeftHandIndex1')).toBe('LeftHand');
    expect(parent('RightHandPinky4')).toBe('RightHandPinky3');
    expect(parent('RightHandMiddleEnd')).toBe('RightHandMiddle4');
    expect(parent('LeftShoulder')).toBe('Chest');
    expect(parent('Jaw')).toBe('Head');
  });

  it('标准骨架的身体关节（除 root 和弹簧链）全部对得上，且一一对应', () => {
    const src = sourceSkeleton(SOMA_RIG, template());
    const r = resolveJointMap(src, std, somaMap());
    const body = std.joints.map((j, i) => i).filter((i) => i > 0 && i <= idx('toe_r'));
    for (const i of body) expect(r[i], std.joints[i]!.name).toBeGreaterThanOrEqual(0);
    const used = body.map((i) => r[i]!);
    expect(new Set(used).size).toBe(used.length);
    expect(SOMA_JOINT_NAMES[r[idx('upper_chest')]!]).toBe('Chest');
    expect(SOMA_JOINT_NAMES[r[idx('thigh_l')]!]).toBe('LeftLeg');
    expect(SOMA_JOINT_NAMES[r[idx('calf_r')]!]).toBe('RightShin');
    expect(SOMA_JOINT_NAMES[r[idx('fingers_l')]!]).toBe('LeftHandMiddle1');
  });
});

describe('旋转矩阵', () => {
  it('按行存：绕 +Z 转 90° 把 +X 转到 +Y', () => {
    const q = rotMatToQuat([0, -1, 0, 1, 0, 0, 0, 0, 1]);
    close(qRotate(q, [1, 0, 0]), [0, 1, 0], 1e-6);
    const r = qAxisAngle([0.3, 0.8, -0.5], 1.1);
    const back = rotMatToQuat(quatToRotMat(qNormalize(r)));
    close(qRotate(back, [0.2, -0.7, 0.4]), qRotate(qNormalize(r), [0.2, -0.7, 0.4]), 1e-6);
  });
});

describe('导入', () => {
  it('认得出是 Kimodo 的；骨长从 posed_joints 反推、FK 自检为零；Hips 的静止高度 = 脚尖贴地', () => {
    const bytes = synthNpz([{}, { rot: { LeftArm: qAxisAngle([0, 0, 1], 40 * DEG) }, move: [0.1, -0.05, 0.2] }]);
    expect(isKimodoNpz(bytes)).toBe(true);
    expect(isKimodoNpz(encodeNpz({ rot6d: { shape: [1, 22, 6], data: new Array(132).fill(0) } }))).toBe(false);
    const m = parseKimodo(bytes, { text: 'A synthetic person.', seed: 3 });
    expect(m.rig).toBe(SOMA_RIG);
    expect([m.frames, m.fps, m.text, m.seed]).toEqual([2, KIMODO_FPS, 'A synthetic person.', 3]);
    expect(m.fkError).toBeLessThan(1e-5);
    expect(m.offsets[0]![1]).toBeCloseTo(HIPS_HEIGHT, 4);
    close(m.pelvis[1]!, [0.1, HIPS_HEIGHT - 0.05, 0.2], 1e-5);
    close(m.offsets[soma('LeftForeArm')]!, [0.288, 0, 0], 1e-4);
    // 没给提示词和种子：空着
    expect([parseKimodo(bytes).text, parseKimodo(bytes).seed]).toEqual(['', 0]);
  });

  it('骨长从第 0 帧反推：第 0 帧不是 T 字也推得对', () => {
    const bent = { rot: { Hips: qAxisAngle([0, 1, 0], 50 * DEG), LeftArm: qAxisAngle([0, 0, 1], -70 * DEG), RightShin: qAxisAngle([1, 0, 0], 60 * DEG) } };
    const m = parseKimodo(synthNpz([bent, {}]));
    expect(m.fkError).toBeLessThan(1e-5);
    close(m.offsets[soma('LeftForeArm')]!, [0.288, 0, 0], 1e-4);
    close(m.offsets[soma('RightFoot')]!, [0, -0.421, -0.035], 1e-4);
  });

  it('别的骨架（G1 机器人、SMPL-X）的 NPZ：报错说只收 SOMA', () => {
    expect(() => parseKimodo(synthNpz([{}, {}], 34))).toThrow(/SOMA/);
  });

  it('T 字站姿原样搬过来：坐标系一致，骨方向同标准骨架，脚底在地上，手指的轨道丢掉', () => {
    const m = parseKimodo(synthNpz([{}, {}, {}]));
    const { clip, report } = importMotion(m, std, { name: 't' });
    const w = worldRotations(std, clip, 0);
    close(boneDir(w, 'upperarm_l', 'lowerarm_l'), [1, 0, 0], 0.02);
    close(boneDir(w, 'upperarm_r', 'lowerarm_r'), [-1, 0, 0], 0.02);
    close(boneDir(w, 'thigh_l', 'calf_l'), srcBone({}, 'LeftLeg', 'LeftShin'), 0.01);
    close(boneDir(w, 'thigh_l', 'calf_l'), [0, -1, 0], 0.1);
    close(boneDir(w, 'foot_l', 'toe_l'), srcBone({}, 'LeftFoot', 'LeftToeBase'), 0.01);
    expect(Math.abs(w[idx('hips')]![3])).toBeGreaterThan(Math.cos(3 * DEG));
    expect(Math.abs(report.groundShift)).toBeLessThan(0.03);
    expect(report.lowestMin).toBeCloseTo(0, 6);
    expect(clip.tracks.some((t) => /^(fingers|thumb)_/.test(std.joints[t.joint]!.name))).toBe(false);
  });

  it('关节的转动搬到对的骨上、转向对的方向（左臂上举、右膝后屈、前俯、低头）', () => {
    const pose: SynthFrame = {
      rot: {
        LeftArm: qAxisAngle([0, 0, 1], 90 * DEG), // 绕 +Z：左臂上抬
        RightShin: qAxisAngle([1, 0, 0], 90 * DEG), // 绕 +X：屈膝，小腿向后
        Spine1: qAxisAngle([1, 0, 0], 30 * DEG), // 绕 +X：前俯
        Neck2: qAxisAngle([1, 0, 0], 40 * DEG), // 没有单独映射的那节脖子：转动要算到头上
      },
    };
    const m = parseKimodo(synthNpz([{}, pose, pose]));
    const { clip } = importMotion(m, std, { name: 'p', ground: false });
    const w = worldRotations(std, clip, clip.duration);
    for (const [a, b, sa, sb] of [
      ['upperarm_l', 'lowerarm_l', 'LeftArm', 'LeftForeArm'],
      ['lowerarm_l', 'hand_l', 'LeftForeArm', 'LeftHand'],
      ['upperarm_r', 'lowerarm_r', 'RightArm', 'RightForeArm'],
      ['calf_r', 'foot_r', 'RightShin', 'RightFoot'],
      ['thigh_r', 'calf_r', 'RightLeg', 'RightShin'],
    ] as const) {
      close(boneDir(w, a, b), srcBone(pose.rot!, sa, sb), 0.01);
    }
    // 躯干不按骨方向校正：标准骨架自己的静止骨方向转过同样的角度
    const stand = worldRotations(std, { ...clip, tracks: [] }, 0);
    close(boneDir(w, 'chest', 'upper_chest'), qRotate(qAxisAngle([1, 0, 0], 30 * DEG), boneDir(stand, 'chest', 'upper_chest')), 0.01);
    const arm = boneDir(w, 'upperarm_l', 'lowerarm_l');
    expect(arm[1]).toBeGreaterThan(0.8);
    expect(arm[2]).toBeGreaterThan(0.4);
    close(boneDir(w, 'calf_r', 'foot_r'), [0, 0, -1], 0.15);
    const s = boneDir(w, 'spine', 'chest');
    expect(s[2]).toBeGreaterThan(0.4);
    // 头的世界旋转 = 前俯 30° + 低头 40°：头顶指向前上方 70°
    const up = qRotate(w[idx('head')]!, [0, 1, 0]);
    close(up, [0, Math.cos(70 * DEG), Math.sin(70 * DEG)], 0.02);
  });

  it('对照骨架只画身体：不画手指、下巴、眼睛', () => {
    const m = parseKimodo(synthNpz([{}, {}]));
    const { clip } = importMotion(m, std, { name: 'l' });
    const lines = sourceSkeletonLines(m, std, clip, 0);
    // 77 − 根 − 48 个手指关节 − 下巴和两只眼睛
    expect(lines).toHaveLength(77 - 1 - 48 - 3);
    expect(SOMA_RIG.drawn).toContain(soma('LeftHand'));
    expect(SOMA_RIG.drawn).not.toContain(soma('LeftHandThumb1'));
  });
});

describe('片段名和提示词', () => {
  it('NPZ 文件名 → km_<名字>；--save_example_dir 的 motion.npz 用目录名', () => {
    expect(clipNameOf('out/Heavy Chop.npz', 'km')).toBe('km_heavy_chop');
    expect(clipNameOf('out/chop_example/motion.npz', 'km')).toBe('km_chop');
    expect(clipNameOf('out/chop_examples/chop_example_02/motion.npz', 'km')).toBe('km_chop');
    expect(clipNameOf('stagger_20261116_191106333_99590275_000.npz')).toBe('hy_stagger');
  });

  it('提示词和种子：同目录的 meta.json，或旁边 <名字>_example/ 里的；没有就空着', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimodo-meta-'));
    try {
      expect(kimodoMeta(join(dir, 'chop.npz'))).toEqual({});
      mkdirSync(join(dir, 'chop_example'));
      writeFileSync(join(dir, 'chop_example', 'meta.json'), JSON.stringify({ text: 'A chop.', duration: 4, seed: 7 }));
      expect(kimodoMeta(join(dir, 'chop.npz'))).toEqual({ text: 'A chop.', seed: 7 });
      expect(kimodoMeta(join(dir, 'chop_example', 'motion.npz'))).toEqual({ text: 'A chop.', seed: 7 });
      // 几段连着的动作：texts
      writeFileSync(join(dir, 'meta.json'), JSON.stringify({ texts: ['Walk.', 'Sit.'], durations: [2, 2] }));
      expect(kimodoMeta(join(dir, 'other.npz'))).toEqual({ text: 'Walk. Sit.' });
      writeFileSync(join(dir, 'meta.json'), '不是 JSON');
      expect(kimodoMeta(join(dir, 'other.npz'))).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
