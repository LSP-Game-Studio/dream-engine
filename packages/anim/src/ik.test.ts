import type { Vec3 } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { aimJoint, lookAt, solveTwoBoneIK, twoBoneMid } from './ik';
import { distance, matRotation, matTransformDir, normalize, qRotate, sub } from './math';
import { computeWorldMatrices, createPose, jointPosition, sampleClip } from './pose';
import { buildFixtureClips } from './moves/fixture';
import { buildHumanoid } from './skeleton';
import { createSpringSim, resetSprings, springNodes, stepSprings } from './spring';

const rig = buildHumanoid();
const skeleton = rig.skeleton;

describe('两骨 IK', () => {
  it('纯几何解：中间关节到两端的距离等于骨长', () => {
    const mid = twoBoneMid([0, 1, 0], [0.3, 0.4, 0.2], 0.43, 0.42, [0, 0, 1]);
    expect(distance(mid, [0, 1, 0])).toBeCloseTo(0.43, 5);
    expect(distance(mid, [0.3, 0.4, 0.2])).toBeCloseTo(0.42, 5);
    expect(mid[2]).toBeGreaterThan(0.1); // 朝极向量一侧弯
  });

  it('脚够到目标，膝盖朝前', () => {
    const chain = { upper: rig.index.thigh_l, lower: rig.index.calf_l, end: rig.index.foot_l };
    const targets: Vec3[] = [
      [0.09, 0.3, 0.2],
      [0.25, 0.2, -0.3],
      [0.0, 0.4, 0.35],
      [0.09, 0.08, 0],
    ];
    for (const target of targets) {
      const pose = createPose(skeleton);
      const world = computeWorldMatrices(skeleton, pose);
      const miss = solveTwoBoneIK(skeleton, pose, world, chain, target, { pole: [0, 0, 1] });
      expect(miss).toBeLessThan(1e-6);
      computeWorldMatrices(skeleton, pose, world);
      const foot = jointPosition(world, rig.index.foot_l);
      expect(distance(foot, target)).toBeLessThan(2e-3);
      // 膝盖在"髋—脚"连线的前方
      const hip = jointPosition(world, rig.index.thigh_l);
      const knee = jointPosition(world, rig.index.calf_l);
      const midLine: Vec3 = [(hip[0] + foot[0]) / 2, (hip[1] + foot[1]) / 2, (hip[2] + foot[2]) / 2];
      expect(knee[2]).toBeGreaterThanOrEqual(midLine[2] - 1e-3);
      // 骨长不变
      expect(distance(hip, knee)).toBeCloseTo(rig.proportions.thighLength, 4);
    }
  });

  it('副手够到剑柄（双手兵器）：从一个动作姿势出发', () => {
    const clips = buildFixtureClips(rig);
    const pose = sampleClip(skeleton, clips.channel, 0.6, createPose(skeleton));
    const world = computeWorldMatrices(skeleton, pose);
    // 目标：右手下方 8 厘米处的柄尾
    const hand = jointPosition(world, rig.index.hand_r);
    const target: Vec3 = [hand[0] + 0.02, hand[1] - 0.08, hand[2] - 0.02];
    const chain = { upper: rig.index.upperarm_l, lower: rig.index.lowerarm_l, end: rig.index.hand_l };
    solveTwoBoneIK(skeleton, pose, world, chain, target);
    computeWorldMatrices(skeleton, pose, world);
    expect(distance(jointPosition(world, rig.index.hand_l), target)).toBeLessThan(3e-3);
  });

  it('够不着时伸直并返回差距；权重 0 不改姿势', () => {
    const chain = { upper: rig.index.thigh_r, lower: rig.index.calf_r, end: rig.index.foot_r };
    const pose = createPose(skeleton);
    const world = computeWorldMatrices(skeleton, pose);
    const before = Array.from(pose.r);
    expect(solveTwoBoneIK(skeleton, pose, world, chain, [0, 0.5, 2], { weight: 0 })).toBe(0);
    expect(Array.from(pose.r)).toEqual(before);
    const miss = solveTwoBoneIK(skeleton, pose, world, chain, [-0.09, 0.9, 2]);
    expect(miss).toBeGreaterThan(1);
    computeWorldMatrices(skeleton, pose, world);
    const hip = jointPosition(world, rig.index.thigh_r);
    const foot = jointPosition(world, rig.index.foot_r);
    const dir = normalize(sub(foot, hip));
    expect(dir[2]).toBeGreaterThan(0.99); // 腿指向目标
    expect(distance(hip, foot)).toBeGreaterThan((rig.proportions.thighLength + rig.proportions.calfLength) * 0.99);
  });

  it('末端朝向：脚掌保持水平', () => {
    const chain = { upper: rig.index.thigh_l, lower: rig.index.calf_l, end: rig.index.foot_l };
    const pose = createPose(skeleton);
    const world = computeWorldMatrices(skeleton, pose);
    solveTwoBoneIK(skeleton, pose, world, chain, [0.09, 0.35, 0.3], { pole: [0, 0, 1], endRotation: [0, 0, 0, 1] });
    computeWorldMatrices(skeleton, pose, world);
    const up = matTransformDir(world, rig.index.foot_l * 16, [0, 1, 0]);
    expect(up[1]).toBeCloseTo(1, 4);
  });
});

describe('瞄准与注视', () => {
  it('头的 +Z 对准目标（在限角以内）', () => {
    const pose = createPose(skeleton);
    const world = computeWorldMatrices(skeleton, pose);
    const head = jointPosition(world, rig.index.head);
    const target: Vec3 = [head[0] + 1, head[1] + 0.3, head[2] + 2];
    aimJoint(skeleton, pose, world, rig.index.head, target);
    computeWorldMatrices(skeleton, pose, world);
    const fwd = qRotate(matRotation(world, rig.index.head * 16), [0, 0, 1]);
    const want = normalize(sub(target, head));
    expect(fwd[0] * want[0] + fwd[1] * want[1] + fwd[2] * want[2]).toBeGreaterThan(0.999);
  });

  it('目标在身后时只转到限角', () => {
    const pose = createPose(skeleton);
    const world = computeWorldMatrices(skeleton, pose);
    const head = jointPosition(world, rig.index.head);
    aimJoint(skeleton, pose, world, rig.index.head, [head[0] + 1, head[1], head[2] - 3], { maxAngle: Math.PI / 3 });
    computeWorldMatrices(skeleton, pose, world);
    const fwd = qRotate(matRotation(world, rig.index.head * 16), [0, 0, 1]);
    expect(Math.acos(fwd[2])).toBeCloseTo(Math.PI / 3, 3);
  });

  it('注视分摊到颈和头两个关节', () => {
    const pose = createPose(skeleton);
    const world = computeWorldMatrices(skeleton, pose);
    const head = jointPosition(world, rig.index.head);
    const target: Vec3 = [head[0] + 1.5, head[1], head[2] + 1.5];
    lookAt(skeleton, pose, world, [rig.index.neck, rig.index.head], target, { weights: [0.4, 0.6] });
    // 两个关节都转了
    expect(pose.r[rig.index.neck * 4 + 3]).toBeLessThan(0.999);
    expect(pose.r[rig.index.head * 4 + 3]).toBeLessThan(0.999);
    computeWorldMatrices(skeleton, pose, world);
    const fwd = qRotate(matRotation(world, rig.index.head * 16), [0, 0, 1]);
    const want = normalize(sub(target, jointPosition(world, rig.index.head)));
    expect(fwd[0] * want[0] + fwd[1] * want[1] + fwd[2] * want[2]).toBeGreaterThan(0.995);
  });
});

describe('弹簧链', () => {
  const clips = buildFixtureClips(rig);

  function simulate(dts: number[], move = false): { world: Float32Array; nodes: number[] } {
    const sim = createSpringSim(rig);
    const pose = createPose(skeleton);
    const world = new Float32Array(skeleton.joints.length * 16);
    const model = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    let t = 0;
    for (const dt of dts) {
      t += dt;
      sampleClip(skeleton, clips.run_sword, t, pose);
      computeWorldMatrices(skeleton, pose, world);
      if (move) model[14] = t * 4.3;
      stepSprings(sim, skeleton, world, dt, move ? { modelMatrix: model } : {});
    }
    const nodes: number[] = [];
    sim.chains.forEach((_, i) => springNodes(sim, i).forEach((p) => nodes.push(...p)));
    return { world, nodes };
  }

  it('确定性：同样的 dt 序列得到逐位相同的结果', () => {
    const dts = Array.from({ length: 90 }, (_, i) => (i % 3 === 0 ? 1 / 30 : 1 / 60));
    const a = simulate(dts);
    const b = simulate(dts);
    expect(Array.from(a.world)).toEqual(Array.from(b.world));
    expect(a.nodes).toEqual(b.nodes);
    for (const v of a.world) expect(Number.isFinite(v)).toBe(true);
  });

  it('链长保持不变，关节矩阵与质点位置一致', () => {
    const { world } = simulate(Array.from({ length: 60 }, () => 1 / 60), true);
    for (const chain of rig.springs) {
      for (let k = 0; k < chain.joints.length - 1; k++) {
        const a = jointPosition(world, chain.joints[k]!);
        const b = jointPosition(world, chain.joints[k + 1]!);
        const rest = skeleton.joints[chain.joints[k + 1]!]!.rest.t;
        expect(distance(a, b)).toBeCloseTo(Math.hypot(rest[0], rest[1], rest[2]), 4);
      }
    }
  });

  it('带着模型矩阵跑起来时，头发和下摆向后飘', () => {
    const still = simulate(Array.from({ length: 90 }, () => 1 / 60), false);
    const moving = simulate(Array.from({ length: 90 }, () => 1 / 60), true);
    const tipZ = (w: Float32Array): number => jointPosition(w, rig.index.hair_3)[2] - jointPosition(w, rig.index.hair_1)[2];
    expect(tipZ(moving.world)).toBeLessThan(tipZ(still.world) - 0.02);
  });

  it('下摆不穿腿：质点都在腿的胶囊之外', () => {
    const sim = createSpringSim(rig);
    const pose = createPose(skeleton);
    const world = new Float32Array(skeleton.joints.length * 16);
    let deepest = 0;
    for (let f = 1; f <= 120; f++) {
      sampleClip(skeleton, clips.run_sword, f / 60, pose);
      computeWorldMatrices(skeleton, pose, world);
      // 碰撞体端点取模拟前的关节位置
      const caps = rig.colliders.map((c) => ({ a: jointPosition(world, c.a), b: jointPosition(world, c.b), r: c.radius }));
      stepSprings(sim, skeleton, world, 1 / 60);
      sim.chains.forEach((chain, ci) => {
        const nodes = springNodes(sim, ci);
        for (let k = 1; k < nodes.length; k++) {
          for (const c of chain.colliders) {
            const cap = caps[c]!;
            const ab = sub(cap.b, cap.a);
            const ap = sub(nodes[k]!, cap.a);
            const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)));
            const closest: Vec3 = [cap.a[0] + ab[0] * t, cap.a[1] + ab[1] * t, cap.a[2] + ab[2] * t];
            deepest = Math.max(deepest, cap.r + chain.radius - distance(nodes[k]!, closest));
          }
        }
      });
    }
    // 碰撞之后还有一次长度约束，允许少量陷入
    expect(deepest).toBeLessThan(0.03);
  });

  it('静止站立时挂件稳定下垂；reset 后从动画姿势重新开始', () => {
    const sim = createSpringSim(rig);
    const pose = createPose(skeleton);
    const world = new Float32Array(skeleton.joints.length * 16);
    for (let f = 0; f < 120; f++) {
      computeWorldMatrices(skeleton, pose, world);
      stepSprings(sim, skeleton, world, 1 / 60);
    }
    const first = Array.from(world);
    for (let f = 0; f < 30; f++) {
      computeWorldMatrices(skeleton, pose, world);
      stepSprings(sim, skeleton, world, 1 / 60);
    }
    for (let k = 0; k < world.length; k++) expect(world[k]).toBeCloseTo(first[k]!, 3);
    // 马尾梢在根的下方
    expect(jointPosition(world, rig.index.hair_3)[1]).toBeLessThan(jointPosition(world, rig.index.hair_1)[1] - 0.2);
    resetSprings(sim);
    expect(sim.initialized).toBe(false);
    computeWorldMatrices(skeleton, pose, world);
    stepSprings(sim, skeleton, world, 0);
    expect(sim.initialized).toBe(true);
  });
});
