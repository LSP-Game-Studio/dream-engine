import { describe, expect, it } from 'vitest';
import { invertAffine, matPosition, mulAffine, qRotate } from './math';
import { computeSkinPalette, computeWorldMatrices, createPose, socketMatrix } from './pose';
import {
  HUMANOID_JOINT_NAMES,
  HUMANOID_SOCKET_NAMES,
  buildHumanoid,
  defaultProportions,
  findJoint,
  findSocket,
  fitHumanoid,
  fitProportions,
  rigFromSkeleton,
} from './skeleton';
import type { Landmarks } from './skeleton';

describe('标准人形骨架', () => {
  const rig = buildHumanoid();
  const skeleton = rig.skeleton;

  it('关节表完整，父关节排在子关节之前', () => {
    expect(skeleton.joints.map((j) => j.name)).toEqual([...HUMANOID_JOINT_NAMES]);
    skeleton.joints.forEach((j, i) => {
      expect(j.parent).toBeLessThan(i);
      if (i > 0) expect(j.parent).toBeGreaterThanOrEqual(0);
    });
    expect(skeleton.joints[0]!.parent).toBe(-1);
  });

  it('静止旋转全是单位四元数，缩放为 1', () => {
    for (const j of skeleton.joints) {
      expect(j.rest.r).toEqual([0, 0, 0, 1]);
      expect(j.rest.s).toEqual([1, 1, 1]);
    }
  });

  it('逆绑定矩阵是静止世界矩阵的逆：静止姿势的蒙皮矩阵全是单位阵', () => {
    const world = computeWorldMatrices(skeleton, createPose(skeleton));
    const palette = computeSkinPalette(skeleton, world);
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (let j = 0; j < skeleton.joints.length; j++) {
      for (let k = 0; k < 16; k++) expect(palette[j * 16 + k]).toBeCloseTo(identity[k]!, 6);
    }
    // 另一种验法：逆绑定求逆后等于世界矩阵
    const inv = new Float32Array(16);
    for (let j = 0; j < skeleton.joints.length; j++) {
      invertAffine(inv, 0, skeleton.inverseBind, j * 16);
      for (let k = 0; k < 16; k++) expect(inv[k]).toBeCloseTo(world[j * 16 + k]!, 6);
    }
  });

  it('T 字站姿：面朝 +Z，左手在 +X，脚踩在地上，头顶等于身高', () => {
    const P = (n: (typeof HUMANOID_JOINT_NAMES)[number]) => rig.restPositions[rig.index[n]]!;
    expect(P('hand_l')[0]).toBeGreaterThan(0.6);
    expect(P('hand_r')[0]).toBeLessThan(-0.6);
    expect(P('hand_l')[1]).toBeCloseTo(P('upperarm_l')[1], 6);
    expect(P('toe_l')[2]).toBeGreaterThan(0.05);
    expect(P('foot_l')[1]).toBeCloseTo(rig.proportions.ankleHeight, 6);
    expect(P('head')[1]).toBeLessThan(rig.proportions.height);
    expect(P('head')[1]).toBeGreaterThan(rig.proportions.height * 0.85);
    // 左右对称
    for (const n of ['upperarm', 'lowerarm', 'hand', 'thigh', 'calf', 'foot', 'toe'] as const) {
      const l = P(`${n}_l`);
      const r = P(`${n}_r`);
      expect(l[0]).toBeCloseTo(-r[0], 6);
      expect(l[1]).toBeCloseTo(r[1], 6);
      expect(l[2]).toBeCloseTo(r[2], 6);
    }
  });

  it('挂点齐全；握剑挂点的 +Y（剑身）在 T 字站姿下朝前', () => {
    expect(skeleton.sockets.map((s) => s.name)).toEqual([...HUMANOID_SOCKET_NAMES]);
    const world = computeWorldMatrices(skeleton, createPose(skeleton));
    for (const name of ['weapon_r', 'weapon_l'] as const) {
      const m = socketMatrix(skeleton, world, name);
      const blade = [m[4]!, m[5]!, m[6]!];
      expect(blade[2]).toBeGreaterThan(0.7); // 主要朝 +Z
      expect(Math.abs(blade[1]!)).toBeLessThan(1e-6);
      // 向外倾（右手朝 −X，左手朝 +X）
      expect(Math.sign(blade[0]!)).toBe(name === 'weapon_r' ? -1 : 1);
      // 正交
      const len = Math.hypot(m[0]!, m[1]!, m[2]!);
      expect(len).toBeCloseTo(1, 5);
      expect(m[0]! * m[4]! + m[1]! * m[5]! + m[2]! * m[6]!).toBeCloseTo(0, 5);
    }
    expect(findSocket(skeleton, 'back')).toBeGreaterThanOrEqual(0);
    expect(findJoint(skeleton, 'hips')).toBe(rig.index.hips);
    expect(findJoint(skeleton, 'nope')).toBe(-1);
  });

  it('弹簧链的关节是连续的父子链，碰撞体引用有效', () => {
    for (const chain of rig.springs) {
      for (let k = 1; k < chain.joints.length; k++) {
        expect(skeleton.joints[chain.joints[k]!]!.parent).toBe(chain.joints[k - 1]!);
      }
      for (const c of chain.colliders) expect(rig.colliders[c]).toBeDefined();
      expect(Math.hypot(...chain.tip)).toBeGreaterThan(0.01);
    }
  });

  it('比例等比缩放', () => {
    const small = buildHumanoid(defaultProportions(1.4));
    const k = 1.4 / 1.75;
    small.restPositions.forEach((p, i) => {
      const q = rig.restPositions[i]!;
      expect(p[0]).toBeCloseTo(q[0] * k, 5);
      expect(p[1]).toBeCloseTo(q[1] * k, 5);
      expect(p[2]).toBeCloseTo(q[2] * k, 5);
    });
  });

  it('由参考点拟合比例：从标准骨架自己的关节位置能还原出同样的比例', () => {
    const landmarks: Landmarks = { head_top: [0, rig.proportions.height, 0] };
    HUMANOID_JOINT_NAMES.forEach((n, i) => (landmarks[n] = rig.restPositions[i]!));
    const p = fitProportions(landmarks);
    for (const key of [
      'height',
      'hipWidth',
      'thighLength',
      'calfLength',
      'ankleHeight',
      'footLength',
      'pelvisRise',
      'torsoLength',
      'neckLength',
      'shoulderWidth',
      'shoulderDrop',
      'upperArmLength',
      'lowerArmLength',
      'handLength',
    ] as const) {
      expect(p[key]).toBeCloseTo(rig.proportions[key], 5);
    }
  });

  it('把骨架摆进参考点：给了的关节落在参考点上，没给的跟着父关节走', () => {
    // 一个 A 字站姿、矮胖一些的角色：只给躯干和四肢的主要关节
    const landmarks: Landmarks = {
      head_top: [0, 1.6, 0],
      hips: [0, 0.9, 0.01],
      neck: [0, 1.34, 0],
      head: [0, 1.42, 0.01],
      upperarm_l: [0.2, 1.3, 0],
      lowerarm_l: [0.4, 1.12, 0],
      hand_l: [0.58, 0.95, 0.02],
      upperarm_r: [-0.2, 1.3, 0],
      lowerarm_r: [-0.4, 1.12, 0],
      hand_r: [-0.58, 0.95, 0.02],
      thigh_l: [0.1, 0.84, 0],
      calf_l: [0.11, 0.46, 0.01],
      foot_l: [0.12, 0.08, 0],
      thigh_r: [-0.1, 0.84, 0],
      calf_r: [-0.11, 0.46, 0.01],
      foot_r: [-0.12, 0.08, 0],
    };
    const fitted = fitHumanoid(landmarks, { name: 'fit' });
    expect(fitted.skeleton.name).toBe('fit');
    for (const [name, pos] of Object.entries(landmarks)) {
      if (name === 'head_top') continue;
      const p = fitted.restPositions[fitted.index[name as (typeof HUMANOID_JOINT_NAMES)[number]]]!;
      expect(p[0]).toBeCloseTo(pos[0], 6);
      expect(p[1]).toBeCloseTo(pos[1], 6);
      expect(p[2]).toBeCloseTo(pos[2], 6);
    }
    expect(fitted.proportions.height).toBeCloseTo(1.6, 5);
    expect(fitted.proportions.upperArmLength).toBeCloseTo(Math.hypot(0.2, 0.18), 5);
    // 手指跟着手走，仍在手的外侧
    const fingers = fitted.restPositions[fitted.index.fingers_l]!;
    expect(fingers[0]).toBeGreaterThan(0.58);
    // 静止旋转仍是单位四元数，蒙皮矩阵仍是单位阵
    const world = computeWorldMatrices(fitted.skeleton, createPose(fitted.skeleton));
    const palette = computeSkinPalette(fitted.skeleton, world);
    expect(palette[12]).toBeCloseTo(0, 6);
    expect(matPosition(world, fitted.index.hand_l * 16)[0]).toBeCloseTo(0.58, 6);
  });

  it('数学工具自洽：mulAffine 与 qRotate', () => {
    const a = new Float32Array([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
    const inv = new Float32Array(16);
    const out = new Float32Array(16);
    invertAffine(inv, 0, a, 0);
    mulAffine(out, 0, a, 0, inv, 0);
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (let k = 0; k < 16; k++) expect(out[k]).toBeCloseTo(identity[k]!, 6);
    const v = qRotate([0, 0, Math.SQRT1_2, Math.SQRT1_2], [1, 0, 0]);
    expect(v[0]).toBeCloseTo(0, 6);
    expect(v[1]).toBeCloseTo(1, 6);
  });
});

describe('rigFromSkeleton', () => {
  it('由摆好的骨架重建出同样的关节位置，身高和弹簧链按附加信息来', () => {
    const src = fitHumanoid({ head_top: [0, 1.62, 0], hips: [0, 0.9, 0.03], hand_l: [0.6, 1.3, 0.02] }, { name: 'npc' });
    const rig = rigFromSkeleton(src.skeleton, { height: 1.62, springs: [{ name: 'hair', tip: [0, -0.1, -0.02], stiffness: 20 }] });
    expect(rig.skeleton.name).toBe('npc');
    rig.restPositions.forEach((p, i) => {
      for (let k = 0; k < 3; k++) expect(p[k]).toBeCloseTo(src.restPositions[i]![k]!, 6);
    });
    expect(rig.proportions.height).toBeCloseTo(1.62, 6);
    expect(rig.springs.map((c) => c.name)).toEqual(['hair']);
    expect(rig.springs[0]!.tip).toEqual([0, -0.1, -0.02]);
    expect(rig.springs[0]!.stiffness).toBe(20);
  });

  it('缺标准关节时报错', () => {
    const src = buildHumanoid();
    const broken = { ...src.skeleton, joints: src.skeleton.joints.slice(0, 20) };
    expect(() => rigFromSkeleton(broken)).toThrow();
  });
});
