import { describe, expect, it } from 'vitest';
import { buildHumanoid, defaultProportions, HUMANOID_JOINT_NAMES, type HumanoidJointName, type Landmarks } from '@dream/anim';
import type { Vec3 } from '@dream/format';
import { applySkirtWeights, armMask, fitSkirt, parseCloth, strayArmVertices } from './cloth';

// 合成的人：标准骨架的静止姿势，两条腿是圆柱，外面罩一件到小腿的袍子（圆锥台）
const H = 1.75;
const rig = buildHumanoid(defaultProportions(H));
const L: Landmarks = {};
HUMANOID_JOINT_NAMES.forEach((n, i) => (L[n] = rig.restPositions[i]));
const P = (n: HumanoidJointName): Vec3 => L[n]!;

interface Body {
  positions: Float32Array;
  joints: Uint16Array;
  weights: Float32Array;
  kind: string[];
}

function body(hem: number): Body {
  const pts: Vec3[] = [];
  const jw: number[] = [];
  const kind: string[] = [];
  const push = (p: Vec3, j: HumanoidJointName, k: string): void => {
    pts.push(p);
    jw.push(rig.index[j]);
    kind.push(k);
  };
  // 腿：沿大腿、小腿的轴，半径 6 cm
  for (const s of ['l', 'r'] as const) {
    const top = P(`thigh_${s}`);
    const knee = P(`calf_${s}`);
    const foot = P(`foot_${s}`);
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const [a, b, j] = t < 0.5 ? [top, knee, `thigh_${s}` as const] : [knee, foot, `calf_${s}` as const];
      const u = t < 0.5 ? t * 2 : t * 2 - 1;
      const c: Vec3 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
      for (let q = 0; q < 8; q++) {
        const ang = (q / 8) * Math.PI * 2;
        push([c[0] + Math.sin(ang) * 0.06, c[1], c[2] + Math.cos(ang) * 0.06], j, 'leg');
      }
    }
  }
  // 袍子：从腰往下张开，半径 0.16 → 0.26；绑骨模型把它绑在近的那条腿上
  const waist = P('hips')[1] - 0.02;
  for (let y = waist; y >= hem; y -= 0.02) {
    const r = 0.16 + ((waist - y) / (waist - hem)) * 0.1;
    for (let q = 0; q < 24; q++) {
      const ang = (q / 24) * Math.PI * 2;
      const p: Vec3 = [Math.sin(ang) * r, y, Math.cos(ang) * r];
      push(p, y > P('thigh_l')[1] ? 'hips' : p[0] >= 0 ? (y > P('calf_l')[1] ? 'thigh_l' : 'calf_l') : y > P('calf_r')[1] ? 'thigh_r' : 'calf_r', 'robe');
    }
  }
  const n = pts.length;
  const positions = new Float32Array(n * 3);
  const joints = new Uint16Array(n * 4);
  const weights = new Float32Array(n * 4);
  pts.forEach((p, v) => {
    positions.set(p, v * 3);
    joints[v * 4] = jw[v]!;
    weights[v * 4] = 1;
  });
  return { positions, joints, weights, kind };
}

describe('长袍的下摆', () => {
  it('找到下沿，下摆关节在腰和下沿之间、贴着袍子的外沿', () => {
    const b = body(0.3);
    const fit = fitSkirt(b.positions, armMask(b.joints, b.weights, rig.index), L, H);
    expect(fit.hem).toBeGreaterThan(0.24);
    expect(fit.hem).toBeLessThan(0.34);
    const f2 = fit.landmarks.skirt_f_2!;
    expect(f2[1]).toBeCloseTo((fit.waist + fit.hem) / 2, 5);
    expect(f2[2]).toBeGreaterThan(0.15);
    expect(fit.landmarks.skirt_l_1![0]).toBeGreaterThan(0.12);
    expect(fit.landmarks.skirt_r_1![0]).toBeLessThan(-0.12);
    // 末端落在下沿
    expect(f2[1] + fit.tips.skirt_f[1]).toBeCloseTo(fit.hem, 5);
  });

  it('两腿之间的袍子交给下摆，腿照旧跟腿走', () => {
    const b = body(0.3);
    const skip = armMask(b.joints, b.weights, rig.index);
    const fit = fitSkirt(b.positions, skip, L, H);
    const moved = applySkirtWeights(b.positions, b.joints, b.weights, skip, L, fit, rig.index, H);
    expect(moved).toBeGreaterThan(60);
    const skirtJoints = new Set(['skirt_f', 'skirt_b', 'skirt_l', 'skirt_r'].flatMap((c) => [rig.index[`${c}_1` as HumanoidJointName], rig.index[`${c}_2` as HumanoidJointName]]));
    const skirtShare = (v: number): number => {
      let w = 0;
      for (let c = 0; c < 4; c++) if (skirtJoints.has(b.joints[v * 4 + c]!)) w += b.weights[v * 4 + c]!;
      return w;
    };
    const n = b.kind.length;
    for (let v = 0; v < n; v++) {
      const sum = b.weights[v * 4]! + b.weights[v * 4 + 1]! + b.weights[v * 4 + 2]! + b.weights[v * 4 + 3]!;
      expect(sum).toBeCloseTo(1, 5);
      if (b.kind[v] === 'leg') expect(skirtShare(v)).toBe(0);
    }
    // 正前方、膝盖高度的袍子：主要跟前片走
    let front = -1;
    for (let v = 0; v < n; v++) {
      if (b.kind[v] !== 'robe') continue;
      const x = b.positions[v * 3]!, y = b.positions[v * 3 + 1]!, z = b.positions[v * 3 + 2]!;
      if (Math.abs(x) < 1e-3 && z > 0 && Math.abs(y - P('calf_l')[1]) < 0.02) front = v;
    }
    expect(front).toBeGreaterThanOrEqual(0);
    expect(skirtShare(front)).toBeGreaterThan(0.9);
    expect([b.joints[front * 4], b.joints[front * 4 + 1]]).toContain(rig.index.skirt_f_2);
  });

  it('不是长袍（只有腿）就报错', () => {
    const b = body(10); // 袍子一层也没有
    expect(() => fitSkirt(b.positions, armMask(b.joints, b.weights, rig.index), L, H)).toThrow(/下摆太短/);
  });
});

describe('胳膊上的离群顶点', () => {
  it('离胳膊远的顶点报出来；fix 时改绑到最近的躯干、腿上', () => {
    const hand = P('hand_l');
    // 一个在手边（不算），一个垂在腰前、离手很远（算）
    const positions = new Float32Array([hand[0], hand[1] - 0.03, hand[2], 0.02, P('hips')[1] - 0.1, 0.15]);
    const joints = new Uint16Array([rig.index.hand_l, 0, 0, 0, rig.index.hand_l, rig.index.hips, 0, 0]);
    const weights = new Float32Array([1, 0, 0, 0, 0.8, 0.2, 0, 0]);
    const report = strayArmVertices(positions, joints, weights, L, rig.index, H, false);
    expect(report.count).toBe(1);
    expect(joints[4]).toBe(rig.index.hand_l);
    const fixed = strayArmVertices(positions, joints, weights, L, rig.index, H, true);
    expect(fixed.count).toBe(1);
    expect(joints[0]).toBe(rig.index.hand_l);
    expect([rig.index.hips, rig.index.thigh_l, rig.index.thigh_r]).toContain(joints[4]);
    expect(weights[4]! + weights[5]!).toBeCloseTo(1, 5);
    expect(strayArmVertices(positions, joints, weights, L, rig.index, H, false).count).toBe(0);
  });
});

describe('meta.json 的 cloth', () => {
  it('认得写法，写错了说清楚', () => {
    expect(parseCloth(undefined)).toBeUndefined();
    expect(parseCloth({ skirt: true })).toEqual({ skirt: true });
    expect(parseCloth({ skirt: { hem: 0.2 }, strayArms: 'fix' })).toEqual({ skirt: { hem: 0.2 }, strayArms: 'fix' });
    expect(() => parseCloth({ skrit: true })).toThrow(/skrit/);
    expect(() => parseCloth({ strayArms: 'yes' })).toThrow(/strayArms/);
  });
});
