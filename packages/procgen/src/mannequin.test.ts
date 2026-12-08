import type { JointData, SkeletonData } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { buildMannequin, restPositions } from './mannequin';
import { validateMesh } from './validate';

/** 测试用的骨架：标准人形的关节名、T 字站姿、静止旋转全是单位四元数（procgen 不依赖 @dream/anim，这里手写一副） */
function skeleton(scale = 1): SkeletonData {
  const spots: [string, string | null, [number, number, number]][] = [
    ['root', null, [0, 0, 0]],
    ['hips', 'root', [0, 0.99, 0]],
    ['spine', 'hips', [0, 1.08, 0]],
    ['chest', 'spine', [0, 1.19, 0]],
    ['upper_chest', 'chest', [0, 1.31, 0]],
    ['neck', 'upper_chest', [0, 1.47, 0]],
    ['head', 'neck', [0, 1.56, 0]],
  ];
  for (const [s, sgn] of [['l', 1], ['r', -1]] as const) {
    spots.push(
      [`upperarm_${s}`, 'upper_chest', [sgn * 0.185, 1.43, 0]],
      [`lowerarm_${s}`, `upperarm_${s}`, [sgn * 0.465, 1.43, 0]],
      [`hand_${s}`, `lowerarm_${s}`, [sgn * 0.72, 1.43, 0]],
      [`fingers_${s}`, `hand_${s}`, [sgn * 0.805, 1.43, 0]],
      [`thigh_${s}`, 'hips', [sgn * 0.09, 0.93, 0]],
      [`calf_${s}`, `thigh_${s}`, [sgn * 0.09, 0.5, 0]],
      [`foot_${s}`, `calf_${s}`, [sgn * 0.09, 0.08, 0]],
      [`toe_${s}`, `foot_${s}`, [sgn * 0.09, 0.025, 0.114]],
    );
  }
  const at = new Map(spots.map(([n, , p]) => [n, p] as const));
  const joints: JointData[] = spots.map(([name, parent, p]) => {
    const pp = parent === null ? [0, 0, 0] : at.get(parent)!;
    return { name, parent: parent === null ? -1 : spots.findIndex((s) => s[0] === parent), rest: { t: [(p[0] - pp[0]!) * scale, (p[1] - pp[1]!) * scale, (p[2] - pp[2]!) * scale], r: [0, 0, 0, 1], s: [1, 1, 1] } };
  });
  return { name: 'test', joints, inverseBind: new Float32Array(joints.length * 16), sockets: [] };
}

describe('人台', () => {
  const sk = skeleton();
  const mesh = buildMannequin(sk);
  const n = mesh.positions.length / 3;

  it('静止位置沿父子链累加', () => {
    const rest = restPositions(sk);
    const hand = rest[sk.joints.findIndex((j) => j.name === 'hand_l')]!;
    expect(hand[0]).toBeCloseTo(0.72, 5);
    expect(hand[1]).toBeCloseTo(1.43, 5);
  });

  it('是一个合法的网格：一个材质、数组长度对得上、法线是单位向量', () => {
    expect(validateMesh(mesh)).toEqual([]);
    expect(mesh.submeshes).toHaveLength(1);
    expect(n).toBeGreaterThan(300);
    expect(n).toBeLessThan(4000);
  });

  it('每个顶点的权重加起来是 1，绑的关节都在骨架里', () => {
    expect(mesh.joints).toHaveLength(n * 4);
    expect(mesh.weights).toHaveLength(n * 4);
    const used = new Set<number>();
    for (let v = 0; v < n; v++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        const w = mesh.weights![v * 4 + k]!;
        sum += w;
        if (w > 0) {
          expect(mesh.joints![v * 4 + k]).toBeLessThan(sk.joints.length);
          used.add(mesh.joints![v * 4 + k]!);
        }
      }
      expect(sum).toBeCloseTo(1, 5);
    }
    // 四肢、躯干、头的骨头都有顶点跟着
    for (const name of ['hips', 'spine', 'chest', 'upper_chest', 'neck', 'head', 'upperarm_l', 'lowerarm_r', 'hand_l', 'thigh_r', 'calf_l', 'foot_r']) {
      expect(used.has(sk.joints.findIndex((j) => j.name === name)), `${name} 没有顶点`).toBe(true);
    }
  });

  it('站在地上、左右对称、手臂沿骨头伸出去；关节附近有两根骨头分权重的顶点', () => {
    expect(mesh.bounds.min[1]).toBeGreaterThan(-0.02);
    expect(mesh.bounds.max[1]).toBeGreaterThan(1.7);
    expect(mesh.bounds.max[1]).toBeLessThan(1.85);
    expect(mesh.bounds.max[0]).toBeCloseTo(-mesh.bounds.min[0], 2);
    expect(mesh.bounds.max[0]).toBeGreaterThan(0.8);
    let blended = 0;
    for (let v = 0; v < n; v++) if (mesh.weights![v * 4 + 1]! > 0.05) blended++;
    expect(blended).toBeGreaterThan(20);
    const rigid = buildMannequin(sk, { blend: 0 });
    for (let v = 0; v < rigid.positions.length / 3; v++) expect(rigid.weights![v * 4]).toBe(1);
  });

  it('跟着骨架的大小走；不要背包就没有背包；缺关节报错', () => {
    const big = buildMannequin(skeleton(1.3));
    expect(big.bounds.max[1] / mesh.bounds.max[1]).toBeCloseTo(1.3, 1);
    const bare = buildMannequin(sk, { pack: false });
    expect(bare.positions.length).toBeLessThan(mesh.positions.length);
    expect(bare.bounds.min[2]).toBeGreaterThan(mesh.bounds.min[2]);
    const broken = { ...sk, joints: sk.joints.filter((j) => j.name !== 'calf_l').map((j) => ({ ...j, parent: -1 })) };
    expect(() => buildMannequin(broken)).toThrow(/calf_l/);
  });
});
