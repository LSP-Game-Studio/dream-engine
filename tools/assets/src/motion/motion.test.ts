// 文生动作导入：NPZ 读写、6D 旋转、SMPL-H 关节名对照、坐标系换算、一段合成的动作导入后关节朝向。
// 合成动作的模板是手写的近似 SMPL-H T 字站姿（Y 向上、面朝 +Z、左手 +X），不依赖本机的 ComfyUI 插件。
import { describe, expect, it } from 'vitest';
import type { Quat, Vec3 } from '@dream/format';
import { buildHumanoid, qAxisAngle, qMul, qNormalize, qRotate, resolveJointMap, smplhMap } from '@dream/anim';
import {
  SMPLH_JOINT_NAMES,
  SMPLH_PARENTS,
  SMPLH_PELVIS_Y,
  SMPLH_SOLE_Y,
  driftOf,
  faceForward,
  headingOf,
  importMotion,
  parseHyMotion,
  quatToRot6d,
  rot6dToQuat,
  smplhSkeleton,
  trimMotion,
  worldRotations,
} from './hymotion';
import { encodeNpz, readNpz } from './npz';
import { clipFromJson, clipToJson } from './output';
import { clipNameOf, parseMarkers, poseRefFromJson } from './run';

const DEG = Math.PI / 180;
const ID: Quat = [0, 0, 0, 1];

// ───────────────────────── 合成的 SMPL-H 动作 ─────────────────────────

/** 近似的 SMPL-H 中性模板（米，模板坐标：骨盆在 y = SMPLH_PELVIS_Y，脚底在 y = SMPLH_SOLE_Y） */
function template(): Vec3[] {
  const body: Vec3[] = [
    [0, SMPLH_PELVIS_Y, 0.03], // Pelvis
    [0.08, -0.28, 0.025], // L_Hip
    [-0.08, -0.28, 0.025], // R_Hip
    [0, -0.1, 0.03], // Spine1
    [0.1, -0.66, 0.015], // L_Knee
    [-0.1, -0.66, 0.015], // R_Knee
    [0, 0.03, 0.03], // Spine2
    [0.1, -1.055, -0.035], // L_Ankle
    [-0.1, -1.055, -0.035], // R_Ankle
    [0, 0.1, 0.005], // Spine3
    [0.11, -1.125, 0.1], // L_Foot
    [-0.11, -1.125, 0.1], // R_Foot
    [0, 0.3, -0.015], // Neck
    [0.055, 0.225, -0.02], // L_Collar
    [-0.055, 0.225, -0.02], // R_Collar
    [0, 0.4, -0.015], // Head
    [0.165, 0.24, -0.017], // L_Shoulder
    [-0.165, 0.24, -0.017], // R_Shoulder
    [0.43, 0.25, -0.03], // L_Elbow
    [-0.43, 0.25, -0.03], // R_Elbow
    [0.7, 0.253, -0.043], // L_Wrist
    [-0.7, 0.253, -0.043], // R_Wrist
  ];
  // 手指：每根三节，沿手臂往外；拇指偏前、略向下
  const fingers: Vec3[] = [];
  for (const side of [1, -1]) {
    const wrist = body[side > 0 ? 20 : 21]!;
    for (const [dz, dy] of [
      [-0.0, 0], // Index
      [-0.025, 0], // Middle
      [-0.07, 0], // Pinky
      [-0.05, 0], // Ring
      [0.03, -0.015], // Thumb
    ] as const) {
      for (let k = 1; k <= 3; k++) fingers.push([wrist[0] + side * (0.06 + 0.03 * k), wrist[1] + dy, wrist[2] + 0.025 + dz]);
    }
  }
  return [...body, ...fingers];
}

/** 用模板做 SMPL-H 的 FK（模板坐标，不加 transl） */
function fkTemplate(local: Quat[], tpl: Vec3[]): Vec3[] {
  const rot: Quat[] = [];
  const pos: Vec3[] = [];
  SMPLH_PARENTS.forEach((p, j) => {
    const r = local[j] ?? ID;
    if (p < 0) {
      rot.push(r);
      pos.push(tpl[0]!);
      return;
    }
    rot.push(qNormalize(qMul(rot[p]!, r)));
    const off: Vec3 = [tpl[j]![0] - tpl[p]![0], tpl[j]![1] - tpl[p]![1], tpl[j]![2] - tpl[p]![2]];
    const d = qRotate(rot[p]!, off);
    pos.push([pos[p]![0] + d[0], pos[p]![1] + d[1], pos[p]![2] + d[2]]);
  });
  return pos;
}

interface SynthFrame {
  /** 关节名 → 局部旋转（其余单位） */
  rot?: Record<string, Quat>;
  /** 骨盆相对站立位置的位移 */
  move?: Vec3;
}

/** 按插件 HYMotionSaveNPZ 的格式写一个 NPZ：rot6d、transl（减过最低点）、keypoints3d（不含 transl，同样减过最低点） */
function synthNpz(frames: SynthFrame[]): Uint8Array {
  const tpl = template();
  const minY = SMPLH_SOLE_Y; // 站着时最低的顶点就是脚底
  const rot6d: number[] = [];
  const transl: number[] = [];
  const kp: number[] = [];
  for (const fr of frames) {
    const local = SMPLH_JOINT_NAMES.map((n) => fr.rot?.[n] ?? ID);
    for (let j = 0; j < 22; j++) rot6d.push(...quatToRot6d(local[j]!));
    const m = fr.move ?? [0, 0, 0];
    transl.push(m[0], m[1] - minY, m[2]);
    for (const p of fkTemplate(local, tpl)) kp.push(p[0], p[1] - minY, p[2]);
  }
  const n = frames.length;
  return encodeNpz({
    keypoints3d: { shape: [n, 52, 3], data: kp },
    rot6d: { shape: [n, 22, 6], data: rot6d },
    transl: { shape: [n, 3], data: transl },
    text: { shape: [], data: ['A synthetic person.'] },
    duration: { shape: [], data: [n / 30], f8: true },
    seed: { shape: [], data: [7], f8: true },
  });
}

const rig = buildHumanoid();
const std = rig.skeleton;
const idx = (n: string): number => std.joints.findIndex((j) => j.name === n);

/** 目标骨架上某根骨（关节 → 子关节）在某时刻的世界方向 */
function boneDir(rot: Quat[], joint: string, child: string): Vec3 {
  const a = rig.restPositions[idx(joint)]!, b = rig.restPositions[idx(child)]!;
  const d = qRotate(rot[idx(joint)]!, [b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  const l = Math.hypot(...d);
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** 源骨架（模板 FK）上一根骨的方向：重定向之后目标骨应指向这里 */
function srcBone(rot: Record<string, Quat>, a: string, b: string): Vec3 {
  const p = fkTemplate(SMPLH_JOINT_NAMES.map((n) => rot[n] ?? ID), template());
  const i = SMPLH_JOINT_NAMES.indexOf(a as (typeof SMPLH_JOINT_NAMES)[number]);
  const k = SMPLH_JOINT_NAMES.indexOf(b as (typeof SMPLH_JOINT_NAMES)[number]);
  const d: Vec3 = [p[k]![0] - p[i]![0], p[k]![1] - p[i]![1], p[k]![2] - p[i]![2]];
  const l = Math.hypot(...d);
  return [d[0] / l, d[1] / l, d[2] / l];
}

const close = (a: Vec3, b: Vec3, tol = 0.05): void => {
  expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(tol);
};

// ───────────────────────── 测试 ─────────────────────────

describe('NPZ', () => {
  it('写出再读回：数值数组、标量、字符串', () => {
    const bytes = encodeNpz({
      a: { shape: [2, 3], data: [1, 2, 3, 4, 5, 6.5] },
      s: { shape: [], data: [3.25], f8: true },
      t: { shape: [], data: ['挥刀 swing'] },
    });
    const m = readNpz(bytes);
    expect(m.get('a')!.shape).toEqual([2, 3]);
    expect(Array.from(m.get('a')!.data as Float64Array)).toEqual([1, 2, 3, 4, 5, 6.5]);
    expect(m.get('s')!.shape).toEqual([]);
    expect((m.get('s')!.data as Float64Array)[0]).toBe(3.25);
    expect(m.get('t')!.data).toEqual(['挥刀 swing']);
  });
});

describe('6D 旋转', () => {
  it('四元数 → 6D → 四元数还原（同一旋转）', () => {
    for (let i = 0; i < 20; i++) {
      const axis: Vec3 = [Math.sin(i * 1.3), Math.cos(i * 0.7), Math.sin(i * 2.1 + 1)];
      const q = qAxisAngle(axis.map((v) => v / Math.hypot(...axis)) as Vec3, 0.3 + i * 0.15);
      const back = rot6dToQuat(quatToRot6d(q));
      const v: Vec3 = [0.3, -0.5, 0.8];
      close(qRotate(back, v), qRotate(q, v), 1e-6);
    }
  });
  it('排法同插件：[r0 r2 r4] 是第 1 列，[r1 r3 r5] 是第 2 列', () => {
    // 绕 +Z 转 90°：X 轴 → +Y，Y 轴 → −X
    const q = rot6dToQuat([0, -1, 1, 0, 0, 0]);
    close(qRotate(q, [1, 0, 0]), [0, 1, 0], 1e-9);
    close(qRotate(q, [0, 1, 0]), [-1, 0, 0], 1e-9);
  });
});

describe('SMPL-H 关节名对照', () => {
  it('标准骨架的身体关节（除 root 和弹簧链）全部对得上，且一一对应', () => {
    const src = smplhSkeleton(template().map(() => [0, 0, 0]));
    const r = resolveJointMap(src, std, smplhMap());
    const body = std.joints.map((j, i) => i).filter((i) => i > 0 && i <= idx('toe_r'));
    for (const i of body) expect(r[i], std.joints[i]!.name).toBeGreaterThanOrEqual(0);
    const used = body.map((i) => r[i]!);
    expect(new Set(used).size).toBe(used.length);
    expect(SMPLH_JOINT_NAMES[r[idx('chest')]!]).toBe('Spine2');
    expect(SMPLH_JOINT_NAMES[r[idx('toe_l')]!]).toBe('L_Foot');
    expect(SMPLH_JOINT_NAMES[r[idx('upperarm_r')]!]).toBe('R_Shoulder');
  });
});

describe('导入', () => {
  it('骨长从 keypoints3d 反推、FK 自检为零；骨盆按模板换算到脚底贴地的高度', () => {
    const m = parseHyMotion(synthNpz([{}, {}]));
    expect(m.frames).toBe(2);
    expect(m.fkError).toBeLessThan(1e-5);
    expect(m.text).toBe('A synthetic person.');
    expect(m.seed).toBe(7);
    // 站着：骨盆离地 = 模板骨盆 − 模板脚底
    expect(m.pelvis[0]![1]).toBeCloseTo(SMPLH_PELVIS_Y - SMPLH_SOLE_Y, 4);
    close(m.offsets[16]!, [0.11, 0.015, 0.003], 1e-4); // L_Collar → L_Shoulder
  });

  it('T 字站姿原样搬过来：坐标系一致，骨方向同标准骨架，脚底在地上', () => {
    const m = parseHyMotion(synthNpz([{}, {}, {}]));
    const { clip, report } = importMotion(m, std, { name: 't' });
    const w = worldRotations(std, clip, 0);
    // 骨方向跟源骨架（模板的手臂本来就微微下斜几度）；整体上仍是 T 字
    close(boneDir(w, 'upperarm_l', 'lowerarm_l'), srcBone({}, 'L_Shoulder', 'L_Elbow'), 0.01);
    close(boneDir(w, 'upperarm_l', 'lowerarm_l'), [1, 0, 0], 0.1);
    close(boneDir(w, 'upperarm_r', 'lowerarm_r'), [-1, 0, 0], 0.1);
    close(boneDir(w, 'thigh_l', 'calf_l'), [0, -1, 0], 0.1);
    close(boneDir(w, 'spine', 'chest'), [0, 1, 0], 0.02);
    close(boneDir(w, 'foot_l', 'toe_l'), srcBone({}, 'L_Ankle', 'L_Foot'), 0.01);
    // 骨架的整体没有被"自动对齐坐标系"带歪：髋的世界旋转接近单位
    expect(Math.abs(w[idx('hips')]![3])).toBeGreaterThan(Math.cos(3 * DEG));
    expect(Math.abs(report.groundShift)).toBeLessThan(0.03);
    expect(report.lowestMin).toBeCloseTo(0, 6);
    // 手指、拇指的轨道丢掉
    expect(clip.tracks.some((t) => std.joints[t.joint]!.name.startsWith('fingers'))).toBe(false);
  });

  it('关节的转动搬到对的骨上、转向对的方向（左臂上举、右膝后屈、前俯）', () => {
    const pose: SynthFrame = {
      rot: {
        L_Shoulder: qAxisAngle([0, 0, 1], 90 * DEG), // 绕 +Z：左臂上抬
        R_Knee: qAxisAngle([1, 0, 0], 90 * DEG), // 绕 +X：屈膝，小腿向后
        Spine1: qAxisAngle([1, 0, 0], 30 * DEG), // 绕 +X：前俯
      },
    };
    const m = parseHyMotion(synthNpz([{}, pose, pose]));
    const { clip } = importMotion(m, std, { name: 'p', ground: false });
    const w = worldRotations(std, clip, clip.duration);
    // 每根骨都指向源骨架上对应的那根骨
    for (const [a, b, sa, sb] of [
      ['upperarm_l', 'lowerarm_l', 'L_Shoulder', 'L_Elbow'],
      ['lowerarm_l', 'hand_l', 'L_Elbow', 'L_Wrist'],
      ['upperarm_r', 'lowerarm_r', 'R_Shoulder', 'R_Elbow'],
      ['calf_r', 'foot_r', 'R_Knee', 'R_Ankle'],
      ['thigh_r', 'calf_r', 'R_Hip', 'R_Knee'],
    ] as const) {
      close(boneDir(w, a, b), srcBone(pose.rot!, sa, sb), 0.01);
    }
    // 躯干不按骨方向校正：标准骨架自己的静止骨方向转过同样的角度
    const stand = worldRotations(std, { ...clip, tracks: [] }, 0);
    close(boneDir(w, 'chest', 'upper_chest'), qRotate(qAxisAngle([1, 0, 0], 30 * DEG), boneDir(stand, 'chest', 'upper_chest')), 0.01);
    // 语义：左臂上举（上身前俯 30° 带着它往前倒）、右小腿向后、上身前俯
    const arm = boneDir(w, 'upperarm_l', 'lowerarm_l');
    expect(arm[1]).toBeGreaterThan(0.8);
    expect(arm[2]).toBeGreaterThan(0.4);
    close(boneDir(w, 'calf_r', 'foot_r'), [0, 0, -1], 0.15);
    close(boneDir(w, 'thigh_r', 'calf_r'), [0, -1, 0], 0.1);
    const s = boneDir(w, 'spine', 'chest');
    expect(s[2]).toBeGreaterThan(0.4); // 上身倒向 +Z（前方）
    expect(s[1]).toBeGreaterThan(0.75);
  });

  it('转正：开头朝向偏了 30° 的动作转成面朝 +Z；--face end 以结尾为准', () => {
    const yaw = (a: number): SynthFrame => ({ rot: { Pelvis: qAxisAngle([0, 1, 0], a * DEG) } });
    const m = parseHyMotion(synthNpz([yaw(30), yaw(30), yaw(60)]));
    expect(headingOf(m.rotations[0]![0]!) / DEG).toBeCloseTo(30, 3);
    expect(driftOf(m).turn).toBeCloseTo(30, 3);
    expect(headingOf(faceForward(m).rotations[0]![0]!) / DEG).toBeCloseTo(0, 3);
    expect(headingOf(faceForward(m, 0, 'end').rotations[2]![0]!) / DEG).toBeCloseTo(0, 3);
    const { clip } = importMotion(faceForward(m), std, { name: 'f' });
    // 髋的 +X（左）仍指向 +X
    close(qRotate(worldRotations(std, clip, 0)[idx('hips')]!, [1, 0, 0]), [1, 0, 0], 0.02);
  });

  it('髋位移：按腿长缩放；去趋势 / 原地 / 保留；跳起时贴地以落地的帧为准', () => {
    const frames: SynthFrame[] = [{}, { move: [0, 0.2, 0.5] }, { move: [0, 0, 1] }];
    const m = parseHyMotion(synthNpz(frames));
    const hipsT = (clip: ReturnType<typeof importMotion>['clip'], f: number): Vec3 => {
      const t = clip.tracks.find((k) => k.joint === idx('hips'))!.t!;
      return [t.values[f * 3]!, t.values[f * 3 + 1]!, t.values[f * 3 + 2]!];
    };
    const keep = importMotion(m, std, { name: 'k', root: 'keep' });
    const scale = hipsT(keep.clip, 2)[2] / 1;
    expect(scale).toBeGreaterThan(1); // 标准骨架的腿比模板长
    expect(scale).toBeLessThan(1.25);
    expect(hipsT(keep.clip, 1)[1] - hipsT(keep.clip, 0)[1]).toBeCloseTo(0.2 * scale, 3);
    expect(keep.report.lowestMax).toBeCloseTo(0.2 * scale, 2);
    const detrend = importMotion(m, std, { name: 'd' });
    expect(hipsT(detrend.clip, 2)[2]).toBeCloseTo(hipsT(detrend.clip, 0)[2], 5);
    const strip = importMotion(m, std, { name: 's', root: 'strip' });
    expect(hipsT(strip.clip, 1)[2]).toBeCloseTo(hipsT(strip.clip, 0)[2], 5);
  });

  it('裁剪、循环、标记', () => {
    const frames: SynthFrame[] = Array.from({ length: 31 }, (_, f) => ({ rot: { L_Elbow: qAxisAngle([0, 1, 0], -f * 2 * DEG) } }));
    const m = trimMotion(parseHyMotion(synthNpz(frames)), 0.2, 0.8);
    expect(m.frames).toBe(19);
    const { clip } = importMotion(m, std, { name: 'l', loop: true, markers: parseMarkers('hit=0.3,windup_end=0.1') });
    expect(clip.loop).toBe(true);
    expect(clip.markers.map((k) => k.name)).toEqual(['windup_end', 'hit']);
    const r = clip.tracks.find((k) => k.joint === idx('lowerarm_l'))!.r!;
    const n = r.times.length - 1;
    for (let c = 0; c < 4; c++) expect(r.values[n * 4 + c]).toBeCloseTo(r.values[c]!, 5);
    expect(() => importMotion(m, std, { name: 'x', markers: [{ name: 'hit', time: 5 }] })).toThrow(/超出/);
  });
});

describe('导入：逐帧贴地、交叉淡化循环、渐变到参考姿势', () => {
  const hipsY = (clip: ReturnType<typeof importMotion>['clip'], f: number): number => clip.tracks.find((k) => k.joint === idx('hips'))!.t!.values[f * 3 + 1]!;

  it('--ground per-frame：沉下去的那几帧抬上来，站着的开头不动（整段贴地会把开头抬起来）', () => {
    // 1.5 秒：0.5–1.0 秒骨盆往下沉 10 厘米（像跪地时膝盖陷进地面）
    const frames: SynthFrame[] = Array.from({ length: 46 }, (_, f) => ({ move: [0, f >= 15 && f <= 30 ? -0.1 * Math.sin(((f - 15) / 15) * Math.PI) : 0, 0] as Vec3 }));
    const m = parseHyMotion(synthNpz(frames));
    const none = importMotion(m, std, { name: 'n', ground: false });
    const whole = importMotion(m, std, { name: 'w' });
    const per = importMotion(m, std, { name: 'p', ground: 'per-frame' });
    expect(none.report.lowestMin).toBeLessThan(-0.08);
    // 整段贴地：开头站着的那一帧被抬了 10 厘米上下（悬空）
    expect(hipsY(whole.clip, 0) - hipsY(none.clip, 0)).toBeGreaterThan(0.08);
    // 逐帧：开头、结尾不动，沉下去的那几帧不进地面
    expect(hipsY(per.clip, 0)).toBe(hipsY(none.clip, 0));
    expect(hipsY(per.clip, 45)).toBe(hipsY(none.clip, 45));
    expect(per.report.lowestMin).toBeGreaterThan(-1e-4);
    expect(per.report.groundShift).toBe(0);
    expect(per.report.lift!.max).toBeGreaterThan(0.08);
  });

  it('--loop-mode crossfade：短一个窗口，首尾逐值相同', () => {
    const frames: SynthFrame[] = Array.from({ length: 61 }, (_, f) => ({ rot: { Spine1: qAxisAngle([1, 0, 0], 20 * Math.sin(f / 4) * DEG) } }));
    const m = parseHyMotion(synthNpz(frames));
    const { clip, report } = importMotion(m, std, { name: 'c', loop: true, loopMode: 'crossfade', loopBlend: 0.3 });
    expect(clip.loop).toBe(true);
    expect(report.duration).toBeCloseTo(2 - 0.3, 5);
    expect(report.frames).toBe(52);
    for (const t of clip.tracks) {
      const r = t.r!;
      for (let c = 0; c < 4; c++) expect(r.values[51 * 4 + c]).toBe(r.values[c]);
    }
  });

  it('--blend-in / --blend-out：参考片段（.json）的姿势；第一帧 / 最后一帧逐值相同，贴地挪不动它们', () => {
    // 参考：一段蹲着、头歪着的片段（别的 NPZ 导出来、存成 JSON 再读回）
    const crouch: SynthFrame = { rot: { L_Knee: qAxisAngle([1, 0, 0], 70 * DEG), R_Knee: qAxisAngle([1, 0, 0], 70 * DEG), Head: qAxisAngle([0, 1, 0], 25 * DEG) }, move: [0, -0.2, 0] };
    const refImport = importMotion(parseHyMotion(synthNpz([crouch, crouch, crouch])), std, { name: 'stance' });
    const json = JSON.parse(JSON.stringify(clipToJson(refImport.clip, std, undefined, 'test-clip')));
    const blendIn = poseRefFromJson(json, std, 0, 0.3);
    const blendOut = poseRefFromJson(json, std, 'end', 0.3);
    const frames: SynthFrame[] = Array.from({ length: 31 }, (_, f) => ({ rot: { L_Shoulder: qAxisAngle([0, 0, 1], f * 2 * DEG) } }));
    const m = parseHyMotion(synthNpz(frames));
    for (const ground of [true, 'per-frame', false] as const) {
      const { clip, report } = importMotion(m, std, { name: 'b', ground, blendIn, blendOut });
      expect(report.blendIn!.frames).toBe(9);
      expect(report.blendOut!.frames).toBe(9);
      const ref = blendIn.clip;
      for (const t of ref.tracks) {
        const mine = clip.tracks.find((k) => k.joint === t.joint)!;
        const n = mine.r!.times.length - 1;
        for (let c = 0; c < 4; c++) {
          expect(Math.abs(Math.abs(mine.r!.values[c]!) - Math.abs(t.r!.values[c]!))).toBeLessThan(1e-6);
          expect(Math.abs(Math.abs(mine.r!.values[n * 4 + c]!) - Math.abs(t.r!.values[(t.r!.times.length - 1) * 4 + c]!))).toBeLessThan(1e-6);
        }
        if (t.t) for (let c = 0; c < 3; c++) expect(mine.t!.values[c]).toBeCloseTo(t.t.values[c]!, 6);
      }
    }
    expect(() => importMotion(m, std, { name: 'x', blendIn: { ...blendIn, duration: 0.6 }, blendOut: { ...blendOut, duration: 0.6 } })).toThrow(/比片段/);
  });
});

describe('落盘', () => {
  it('JSON 按关节名存，读回来逐值相同（到存的精度）', () => {
    const m = parseHyMotion(synthNpz([{}, { rot: { Head: qAxisAngle([0, 1, 0], 0.4) } }]));
    const { clip } = importMotion(m, std, { name: 'j', markers: [{ name: 'hit', time: 0.02 }] });
    // kind 显式给：引擎单独检出时没有宿主配置
    const json = JSON.parse(JSON.stringify(clipToJson(clip, std, { text: m.text, seed: m.seed, source: 'x.npz', generator: 'test' }, 'test-clip')));
    expect(json.kind).toBe('test-clip');
    expect(() => clipFromJson(json, std, 'other-clip')).toThrow(/kind 不是 other-clip/);
    const back = clipFromJson(json, std, 'test-clip');
    expect(back.name).toBe('j');
    expect(back.markers).toEqual([{ name: 'hit', time: 0.02 }]);
    expect(back.tracks.length).toBe(clip.tracks.length);
    back.tracks.forEach((t, i) => {
      expect(t.joint).toBe(clip.tracks[i]!.joint);
      const a = t.r!.values, b = clip.tracks[i]!.r!.values;
      for (let k = 0; k < a.length; k++) expect(Math.abs(a[k]! - b[k]!)).toBeLessThan(1e-5);
    });
  });
  it('NPZ 文件名 → 片段名', () => {
    expect(clipNameOf('E:/x/stagger_20261116_191106333_99590275_000.npz')).toBe('hy_stagger');
    expect(clipNameOf('chop_3.npz')).toBe('hy_chop_3');
  });
});
