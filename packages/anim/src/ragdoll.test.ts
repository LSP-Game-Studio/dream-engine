import type { Vec3 } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { matPosition } from './math';
import { computeWorldMatrices, createPose } from './pose';
import { createRagdoll, humanoidRagdoll, pushRagdoll, ragdollCenter, ragdollPose, startRagdoll, stepRagdoll } from './ragdoll';
import type { Ragdoll, RagdollEnv } from './ragdoll';
import { buildHumanoid, findJoint } from './skeleton';

const rig = buildHumanoid();
const sk = rig.skeleton;
const def = humanoidRagdoll(sk)!;
const flat: RagdollEnv = { height: () => 0 };

/** 站在 (x, z)、地面高 y 的静止姿势，放大 scale 倍 */
function stand(x = 0, y = 0, z = 0, scale = 1): Float32Array {
  const w = new Float32Array(sk.joints.length * 16);
  computeWorldMatrices(sk, createPose(sk), w);
  for (let i = 0; i < w.length; i += 16) {
    for (let k = 0; k < 15; k++) if (k % 4 !== 3) w[i + k]! *= scale;
    w[i + 12]! += x;
    w[i + 13]! += y;
    w[i + 14]! += z;
  }
  return w;
}

function drop(push: Vec3, spin: Vec3, env: RagdollEnv = flat, at = stand(), seconds = 8, dt = 1 / 60): { doll: Ragdoll; world: Float32Array } {
  const doll = createRagdoll(def);
  startRagdoll(doll, at);
  pushRagdoll(doll, push, spin);
  for (let t = 0; t < seconds; t += dt) stepRagdoll(doll, dt, env);
  const world = new Float32Array(at.length);
  ragdollPose(doll, world);
  return { doll, world };
}
const at = (w: Float32Array, name: string): Vec3 => matPosition(w, findJoint(sk, name) * 16);
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const BONES = [['upperarm_l', 'lowerarm_l'], ['lowerarm_r', 'hand_r'], ['thigh_l', 'calf_l'], ['calf_r', 'foot_r'], ['thigh_l', 'thigh_r']] as const;

describe('布娃娃', () => {
  it('刚起步、一步没走：姿势和给的一样', () => {
    const w = stand(3, 0, -2);
    const doll = createRagdoll(def);
    startRagdoll(doll, w);
    const out = new Float32Array(w.length);
    ragdollPose(doll, out);
    for (let i = 0; i < w.length; i++) expect(out[i]).toBeCloseTo(w[i]!, 4);
  });

  it('推倒：躺下、停稳、骨头不变长、不陷进地里', () => {
    for (const push of [[0, 0, -2], [2, 0, 0.5], [-1, 3, 3], [0.3, 0, 0]] as Vec3[]) {
      const w0 = stand();
      const { doll, world } = drop(push, [push[2] * 1.5, 0, -push[0] * 1.5]);
      expect(doll.resting).toBe(true);
      expect(at(world, 'hips')[1]).toBeLessThan(0.5);
      expect(at(world, 'head')[1]).toBeLessThan(0.65);
      for (const [a, b] of BONES) expect(dist(at(world, a), at(world, b)) / dist(at(w0, a), at(w0, b)), `${a}-${b}`).toBeCloseTo(1, 1);
      for (const j of def.joints) expect(matPosition(world, j * 16)[1]).toBeGreaterThan(-0.03);
      for (const v of world) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('往哪推就往哪倒，推得重飞得远', () => {
    const light = drop([0, 1, 2], [0, 0, 0]).doll;
    const heavy = drop([0, 3, 6], [3, 0, 0]).doll;
    expect(ragdollCenter(light)[2]).toBeGreaterThan(0.2);
    expect(ragdollCenter(heavy)[2]).toBeGreaterThan(ragdollCenter(light)[2] + 1);
  });

  it('坡上往下滚，墙挡得住，矮墙上趴得住', () => {
    const slope: RagdollEnv = { height: (x) => -0.7 * x, friction: 0.3 };
    expect(ragdollCenter(drop([1, 0, 0], [0, 0, -3], slope).doll)[0]).toBeGreaterThan(1.5);
    const wall: RagdollEnv = { height: () => 0, solids: [{ points: [-3, 1, 3, 1, 3, 1.4, -3, 1.4], bottom: -1, top: 4 }] };
    const w = drop([0, 3, 7], [4, 0, 0], wall).world;
    for (const j of def.joints) expect(matPosition(w, j * 16)[2]).toBeLessThan(1.02);
    // 反着绕的多边形一样挡
    const back: RagdollEnv = { height: () => 0, solids: [{ points: [-3, 1.4, 3, 1.4, 3, 1, -3, 1], bottom: -1, top: 4 }] };
    expect(ragdollCenter(drop([0, 3, 7], [4, 0, 0], back).doll)[2]).toBeLessThan(1);
    const rail: RagdollEnv = { height: () => 0, solids: [{ points: [-3, -0.2, 3, -0.2, 3, 0.2, -3, 0.2], bottom: -1, top: 0.6 }] };
    const over = drop([0, 0, 0], [0, 0, 0], rail, stand(0, 0.75, 0)).world;
    expect(Math.max(...def.joints.map((j) => matPosition(over, j * 16)[1]))).toBeGreaterThan(0.6);
  });

  it('膝盖不往后折', () => {
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const { world } = drop([Math.sin(a) * 3, 2, Math.cos(a) * 3], [Math.cos(a) * 5, k - 3, -Math.sin(a) * 5]);
      for (const s of ['l', 'r']) {
        const hip = at(world, `thigh_${s}`);
        const knee = at(world, `calf_${s}`);
        const foot = at(world, `foot_${s}`);
        const len = dist(hip, knee) + dist(knee, foot);
        expect(dist(hip, foot) / len).toBeGreaterThan(0.3);
      }
    }
  });

  it('确定；帧长不同差不多；放大两倍的也站得住脚', () => {
    const a = drop([1, 2, 3], [2, 1, 0]).world;
    const b = drop([1, 2, 3], [2, 1, 0]).world;
    expect(Array.from(a)).toEqual(Array.from(b));
    const slow = drop([1, 2, 3], [2, 1, 0], flat, stand(), 8, 1 / 24).doll;
    expect(dist(ragdollCenter(slow), at(a, 'hips'))).toBeLessThan(0.1);
    const big = drop([0, 0, 2], [2, 0, 0], flat, stand(0, 0, 0, 2));
    expect(big.doll.size).toBeGreaterThan(1.7);
    expect(big.doll.resting).toBe(true);
    expect(at(big.world, 'hips')[1]).toBeLessThan(0.9);
  });

  it('接得上动画正在走的速度', () => {
    const doll = createRagdoll(def);
    startRagdoll(doll, stand(0, 1, 0), stand(-0.05, 1, 0), 1 / 60);
    for (let i = 0; i < 6; i++) stepRagdoll(doll, 1 / 60, flat);
    expect(ragdollCenter(doll)[0]).toBeGreaterThan(0.2);
  });

  it('不是人形：不能用', () => {
    expect(humanoidRagdoll({ ...sk, joints: sk.joints.slice(0, 5) })).toBeNull();
  });

  it('摔到树桩、大石头上：滑下来或横搭着，不会直挺挺架在上面', () => {
    const rand = (n: number): number => Math.abs(Math.sin(n * 127.1) * 43758.5453) % 1;
    for (const [r, top] of [[0.5, 0.87], [0.6, 1.3]] as const) {
      const points = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4) * r, Math.sin((i * Math.PI) / 4) * r]).flat();
      for (let i = 0; i < 30; i++) {
        const a = rand(i * 13 + 1) * 6.283;
        const far = 0.7 + rand(i * 13 + 2) * 1.4;
        const v = 1.5 + rand(i * 13 + 3) * 4;
        const turn = 2.4 + 4 * rand(i * 13 + 5);
        const x = Math.cos(a);
        const z = Math.sin(a);
        const { world } = drop([-x * v, rand(i * 13 + 4) * 4, -z * v], [z * turn, 0, x * turn], { height: () => 0, gravity: -14, friction: 0.55, solids: [{ points, bottom: -0.3, top }] }, stand(x * far, 0, z * far));
        const hips = at(world, 'hips');
        const neck = at(world, 'neck');
        // 背靠着它坐在地上（髋贴地）是对的
        if (hips[1] > 0.25) expect((neck[1] - hips[1]) / dist(neck, hips), `${top} 第 ${i} 次`).toBeLessThan(0.6);
      }
    }
  });
});
