// 弹簧链：段长守恒。薄切片.md §5 的"马尾在低帧率下被拉成一根长条"的复现和回归。
//
// 根因（M3a 定位）：两件事叠在一起——
//   1 角色层每帧先 player.update(dt, { modelMatrix }) 再算这一帧的世界矩阵，传进来的是**上一帧**的矩阵；
//   2 stepSprings 在 dt = 0（顿帧、暂停单步之后的静止帧）时只把根质点钉到新位置，其余质点不动、也不做长度约束。
// 帧时间 100 毫秒、角色在跑时，第 1 条让模拟空间里的身体比画出来的落后 0.4–0.6 米；接着来一个 dt = 0 的帧（这时矩阵追上了），
// 第 2 条把根一把拉到新位置，第一段就被拉成半米长。60 帧时同样的事只差 7 厘米，所以"只在低帧率下"看得见。
// 修法：dt = 0 时整条链跟着根平移（spring.ts）；角色层改成先算世界矩阵再推进弹簧（packages/game/src/actors/actor.ts）。
import { describe, expect, it } from 'vitest';
import { computeWorldMatrices, createPose, jointPosition } from './pose';
import { buildHumanoid } from './skeleton';
import { createSpringSim, stepSprings } from './spring';

const rig = buildHumanoid();
const skeleton = rig.skeleton;

/** 平移 + 等比缩放的模型矩阵 */
function modelAt(x: number, z: number, scale = 1): Float32Array {
  const m = new Float32Array(16);
  m[0] = scale;
  m[5] = scale;
  m[10] = scale;
  m[12] = x;
  m[14] = z;
  m[15] = 1;
  return m;
}

/** 每条链各段此刻的长度 ÷ 静止长度（模型空间），取离 1 最远的那个 */
function worstStretch(world: Float32Array): number {
  let worst = 1;
  for (const chain of rig.springs) {
    for (let k = 0; k + 1 < chain.joints.length; k++) {
      const a = jointPosition(world, chain.joints[k]!);
      const b = jointPosition(world, chain.joints[k + 1]!);
      const rest = skeleton.joints[chain.joints[k + 1]!]!.rest.t;
      const ratio = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / Math.hypot(rest[0], rest[1], rest[2]);
      if (Math.abs(ratio - 1) > Math.abs(worst - 1)) worst = ratio;
    }
  }
  return worst;
}

function freshWorld(): Float32Array {
  return computeWorldMatrices(skeleton, createPose(skeleton), new Float32Array(skeleton.joints.length * 16));
}

describe('弹簧链的段长', () => {
  it('标准骨架带至少一条两段以上的链（否则下面几条量不到东西）', () => {
    expect(rig.springs.some((c) => c.joints.length >= 2)).toBe(true);
  });

  it('正常推进：100 毫秒一帧、每秒 5 米地跑，段长不变', () => {
    const sim = createSpringSim(rig);
    let x = 0;
    for (let f = 0; f < 20; f++) {
      x += 0.5;
      const world = freshWorld();
      stepSprings(sim, skeleton, world, 0.1, { modelMatrix: modelAt(x, 0) });
      expect(worstStretch(world)).toBeCloseTo(1, 3);
    }
  });

  it('复现：矩阵晚一帧 + dt = 0 的帧（顿帧、暂停单步之后的静止帧）——整条链跟着根走，不被拉长', () => {
    const sim = createSpringSim(rig);
    // 角色层原来的调用顺序：这一帧推进弹簧时用的是上一帧的模型矩阵
    let x = 0;
    let lagged = modelAt(0, 0);
    for (let f = 0; f < 10; f++) {
      const world = freshWorld();
      stepSprings(sim, skeleton, world, 0.1, { modelMatrix: lagged });
      x += 0.5;
      lagged = modelAt(x, 0);
    }
    // 时间停住，矩阵追上来了（往前跳了 0.5 米）
    const world = freshWorld();
    stepSprings(sim, skeleton, world, 0, { modelMatrix: lagged });
    // 修之前：第一段被拉到 0.5 米长，是静止长度的好几倍
    expect(worstStretch(world)).toBeCloseTo(1, 3);
    // 再停一帧、位置不动：结果不变
    const again = freshWorld();
    stepSprings(sim, skeleton, again, 0, { modelMatrix: lagged });
    expect(worstStretch(again)).toBeCloseTo(1, 3);
  });

  it('dt = 0 而模型在动（受击顿挫改了矩阵）：连着十帧都不拉长', () => {
    const sim = createSpringSim(rig);
    const first = freshWorld();
    stepSprings(sim, skeleton, first, 1 / 60, { modelMatrix: modelAt(0, 0) });
    for (let f = 1; f <= 10; f++) {
      const world = freshWorld();
      stepSprings(sim, skeleton, world, 0, { modelMatrix: modelAt(0.03 * f, -0.02 * f) });
      expect(worstStretch(world)).toBeCloseTo(1, 3);
    }
  });

  it('模型带缩放（0.8 倍的替身、1.3 倍的首领）：模型空间里的段长仍是静止长度', () => {
    for (const scale of [0.8, 1.3]) {
      const sim = createSpringSim(rig);
      let x = 0;
      for (let f = 0; f < 30; f++) {
        x += 0.07;
        const world = freshWorld();
        stepSprings(sim, skeleton, world, 1 / 60, { modelMatrix: modelAt(x, 0, scale) });
        // 修之前：模拟空间按没缩放的骨长约束，换回模型空间是 1 ÷ scale 倍
        expect(worstStretch(world), `scale ${scale}`).toBeCloseTo(1, 3);
      }
    }
  });

  it('确定性：同样的输入序列两次结果逐位相同', () => {
    const run = (): Float32Array => {
      const sim = createSpringSim(rig);
      let world = freshWorld();
      for (let f = 0; f < 12; f++) {
        world = freshWorld();
        stepSprings(sim, skeleton, world, f % 3 === 0 ? 0 : 0.05, { modelMatrix: modelAt(f * 0.2, f * 0.1) });
      }
      return world;
    };
    expect(Array.from(run())).toEqual(Array.from(run()));
  });
});
