// 弹簧链模拟（头发、下摆、腰带、袖摆）。基于位置的做法：
// 每条链是一串质点，根质点钉在动画姿势上，其余质点受重力、空气阻力（对模拟空间速度的阻尼）和"回正"力，
// 再做长度约束和胶囊碰撞（主要是不让下摆穿腿）。
//
// 确定性：没有随机数，没有时间源；同样的输入序列（world、dt）得到同样的结果。
// 一帧内部按不超过 1/120 秒的等长子步推进，子步数只取决于 dt。
//
// 用法：每帧 sample → computeWorldMatrices → stepSprings（就地改写弹簧关节的 world 矩阵）→ computeSkinPalette。

import type { Quat, SkeletonData, Vec3 } from '@dream/format';
import {
  composeTRS,
  invertAffine,
  matPosition,
  matRotation,
  matTransformPoint,
  normalize,
  qFromTo,
  qMul,
  qRotate,
  sub,
} from './math';
import type { ColliderDef, SpringChainDef } from './skeleton';

export interface SpringSim {
  chains: SpringChainDef[];
  colliders: ColliderDef[];
  /** 每条链的质点位置（模拟空间），xyz × (关节数 + 1) */
  positions: Float32Array[];
  /** 每条链的质点速度 */
  velocities: Float32Array[];
  /** 每条链各段的长度 */
  lengths: Float32Array[];
  /** 每条链上一帧的动画目标位置（子步之间在上一帧和这一帧的目标之间插值） */
  targets: Float32Array[];
  /**
   * 碰撞体端点上一帧的位置（模拟空间），xyz × 2 × 碰撞体数。子步之间和目标一样从上一帧走到这一帧：
   * 一帧很长（卡顿、暂停单步）时角色走出去半米多，碰撞体要是直接放在这一帧的位置上，
   * 头几个子步里根质点还在原地、碰撞体已经到了前面，会把整条链一把推飞（马尾被甩成一根横着的长条）
   */
  capsules: Float32Array;
  initialized: boolean;
}

export interface SpringStepOptions {
  /**
   * 模型 → 世界的矩阵。给了它，质点就在世界空间里模拟，角色移动、转身时挂件会有惯性；
   * 不给则在模型空间里模拟（只对身体自身的动作有反应）。
   */
  modelMatrix?: ArrayLike<number>;
  /** 重力加速度（模拟空间），缺省 [0, -9.8, 0] */
  gravity?: Vec3;
  /** 附加的恒定加速度（风），缺省无 */
  wind?: Vec3;
}

const MAX_SUBSTEP = 1 / 120;
const TELEPORT_DISTANCE = 1.5;

export function createSpringSim(rig: {
  skeleton: SkeletonData;
  springs: SpringChainDef[];
  colliders: ColliderDef[];
}): SpringSim {
  const positions: Float32Array[] = [];
  const velocities: Float32Array[] = [];
  const lengths: Float32Array[] = [];
  const targets: Float32Array[] = [];
  for (const chain of rig.springs) {
    const n = chain.joints.length;
    targets.push(new Float32Array((n + 1) * 3));
    positions.push(new Float32Array((n + 1) * 3));
    velocities.push(new Float32Array((n + 1) * 3));
    const len = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const next = k < n - 1 ? rig.skeleton.joints[chain.joints[k + 1]!]!.rest.t : chain.tip;
      len[k] = Math.hypot(next[0], next[1], next[2]);
    }
    lengths.push(len);
  }
  return { chains: rig.springs, colliders: rig.colliders, positions, velocities, lengths, targets, capsules: new Float32Array(rig.colliders.length * 6), initialized: false };
}

/** 丢掉模拟状态：下一次 stepSprings 从动画姿势重新开始（传送、换场景后调用） */
export function resetSprings(sim: SpringSim): void {
  sim.initialized = false;
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/** 缺省的重力和风（每次调用不再新建数组） */
const GRAVITY: Vec3 = [0, -9.8, 0];
const NO_WIND: Vec3 = [0, 0, 0];
const INV = new Float32Array(16);

/**
 * 推进 dt 秒，并把弹簧关节的矩阵写回 world（模型空间，16 × 关节数）。
 * world 进来时应是 computeWorldMatrices 的结果（弹簧关节处在随父关节刚性运动的位置）。
 */
export function stepSprings(
  sim: SpringSim,
  skeleton: SkeletonData,
  world: Float32Array,
  dt: number,
  options: SpringStepOptions = {},
): void {
  const model = options.modelMatrix ?? IDENTITY;
  const g = options.gravity ?? GRAVITY;
  const wind = options.wind ?? NO_WIND;
  const steps = dt > 0 ? Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-9)) : 0;
  const h = steps > 0 ? dt / steps : 0;
  // 模型矩阵带缩放时（缩小的替身、放大的首领、受击的压扁），模拟空间里的段长和碰撞半径跟着缩放：
  // 段长取的是静止姿势的骨长（模型空间），不乘它的话 0.8 倍的角色头发会长出四分之一
  const scale = options.modelMatrix ? modelScale(model) : 1;

  // 碰撞体端点（模拟空间）：这一帧的位置；上一帧的在 sim.capsules 里，子步之间插值
  const capA: Vec3[] = [];
  const capB: Vec3[] = [];
  for (const c of sim.colliders) {
    capA.push(matTransformPoint(model, 0, matPosition(world, c.a * 16)));
    capB.push(matTransformPoint(model, 0, matPosition(world, c.b * 16)));
  }
  const caps = sim.capsules;
  let capsJumped = !sim.initialized;
  for (let c = 0; c < capA.length && !capsJumped; c++) {
    const a = capA[c]!;
    if (Math.hypot(caps[c * 6]! - a[0], caps[c * 6 + 1]! - a[1], caps[c * 6 + 2]! - a[2]) > TELEPORT_DISTANCE) capsJumped = true;
  }
  if (capsJumped) {
    for (let c = 0; c < capA.length; c++) {
      caps.set(capA[c]!, c * 6);
      caps.set(capB[c]!, c * 6 + 3);
    }
  }

  for (let ci = 0; ci < sim.chains.length; ci++) {
    const chain = sim.chains[ci]!;
    const n = chain.joints.length;
    const pos = sim.positions[ci]!;
    const vel = sim.velocities[ci]!;
    const len = sim.lengths[ci]!;
    const prev = sim.targets[ci]!;

    // 动画给出的目标位置
    const target: Vec3[] = [];
    for (let k = 0; k < n; k++) {
      target.push(matTransformPoint(model, 0, matPosition(world, chain.joints[k]! * 16)));
    }
    const lastJoint = chain.joints[n - 1]!;
    target.push(matTransformPoint(model, 0, matTransformPoint(world, lastJoint * 16, chain.tip)));

    const jumped =
      sim.initialized &&
      Math.hypot(pos[0]! - target[0]![0], pos[1]! - target[0]![1], pos[2]! - target[0]![2]) > TELEPORT_DISTANCE;
    if (!sim.initialized || jumped) {
      for (let k = 0; k <= n; k++) {
        pos[k * 3] = target[k]![0];
        pos[k * 3 + 1] = target[k]![1];
        pos[k * 3 + 2] = target[k]![2];
        prev[k * 3] = target[k]![0];
        prev[k * 3 + 1] = target[k]![1];
        prev[k * 3 + 2] = target[k]![2];
      }
      vel.fill(0);
    }

    const damp = Math.exp(-chain.damping * h);
    const pull = 1 - Math.exp(-chain.stiffness * h);
    for (let s = 0; s < steps; s++) {
      // 子步之间，动画目标从上一帧的位置线性走到这一帧的位置；根质点钉在目标上
      const f = (s + 1) / steps;
      pos[0] = prev[0]! + (target[0]![0] - prev[0]!) * f;
      pos[1] = prev[1]! + (target[0]![1] - prev[1]!) * f;
      pos[2] = prev[2]! + (target[0]![2] - prev[2]!) * f;
      for (let k = 1; k <= n; k++) {
        const o = k * 3;
        const ox = pos[o]!;
        const oy = pos[o + 1]!;
        const oz = pos[o + 2]!;
        let vx = (vel[o]! + (g[0] * chain.gravity + wind[0]) * h) * damp;
        let vy = (vel[o + 1]! + (g[1] * chain.gravity + wind[1]) * h) * damp;
        let vz = (vel[o + 2]! + (g[2] * chain.gravity + wind[2]) * h) * damp;
        let px = ox + vx * h;
        let py = oy + vy * h;
        let pz = oz + vz * h;
        const tg = target[k]!;
        px += (prev[o]! + (tg[0] - prev[o]!) * f - px) * pull;
        py += (prev[o + 1]! + (tg[1] - prev[o + 1]!) * f - py) * pull;
        pz += (prev[o + 2]! + (tg[2] - prev[o + 2]!) * f - pz) * pull;
        // 长度约束 → 碰撞 → 再做一次长度约束
        for (let pass = 0; pass < 2; pass++) {
          const ax = pos[o - 3]!;
          const ay = pos[o - 2]!;
          const az = pos[o - 1]!;
          let dx = px - ax;
          let dy = py - ay;
          let dz = pz - az;
          let dl = Math.hypot(dx, dy, dz);
          if (dl < 1e-9) {
            dx = 0;
            dy = -1;
            dz = 0;
            dl = 1;
          }
          const L = (len[k - 1]! * scale) / dl;
          px = ax + dx * L;
          py = ay + dy * L;
          pz = az + dz * L;
          if (pass === 1) break;
          for (const c of chain.colliders) {
            const a = capA[c]!;
            const b = capB[c]!;
            const r = (sim.colliders[c]!.radius + chain.radius) * scale;
            // 这个子步里碰撞体的位置：上一帧 → 这一帧
            const q = c * 6;
            const a0 = caps[q]! + (a[0] - caps[q]!) * f;
            const a1 = caps[q + 1]! + (a[1] - caps[q + 1]!) * f;
            const a2 = caps[q + 2]! + (a[2] - caps[q + 2]!) * f;
            const abx = caps[q + 3]! + (b[0] - caps[q + 3]!) * f - a0;
            const aby = caps[q + 4]! + (b[1] - caps[q + 4]!) * f - a1;
            const abz = caps[q + 5]! + (b[2] - caps[q + 5]!) * f - a2;
            const ab2 = abx * abx + aby * aby + abz * abz;
            let t = ab2 > 1e-12 ? ((px - a0) * abx + (py - a1) * aby + (pz - a2) * abz) / ab2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const cx = a0 + abx * t;
            const cy = a1 + aby * t;
            const cz = a2 + abz * t;
            const ex = px - cx;
            const ey = py - cy;
            const ez = pz - cz;
            const e = Math.hypot(ex, ey, ez);
            if (e < r && e > 1e-9) {
              const push = r / e;
              px = cx + ex * push;
              py = cy + ey * push;
              pz = cz + ez * push;
            }
          }
        }
        vx = (px - ox) / h;
        vy = (py - oy) / h;
        vz = (pz - oz) / h;
        pos[o] = px;
        pos[o + 1] = py;
        pos[o + 2] = pz;
        vel[o] = vx;
        vel[o + 1] = vy;
        vel[o + 2] = vz;
      }
    }
    if (steps === 0) {
      // 时间没走（顿帧、暂停）而根动了（模型矩阵变了：受击顿挫、插值跳到 tick 末、上一帧传进来的矩阵晚了一帧）：
      // 整条链跟着根平移，不模拟。原先只把根质点钉到新位置、其余质点留在原地，也不做长度约束——
      // 第一段被拉成"根到上一帧位置"那么长，100 毫秒一帧时就是半米长的一根条（薄切片.md §5 的马尾）
      const dx = target[0]![0] - pos[0]!;
      const dy = target[0]![1] - pos[1]!;
      const dz = target[0]![2] - pos[2]!;
      if (dx !== 0 || dy !== 0 || dz !== 0) {
        for (let k = 0; k <= n; k++) {
          pos[k * 3] = pos[k * 3]! + dx;
          pos[k * 3 + 1] = pos[k * 3 + 1]! + dy;
          pos[k * 3 + 2] = pos[k * 3 + 2]! + dz;
        }
      }
    }
    for (let k = 0; k <= n; k++) {
      prev[k * 3] = target[k]![0];
      prev[k * 3 + 1] = target[k]![1];
      prev[k * 3 + 2] = target[k]![2];
    }

    // 质点位置 → 关节矩阵（模型空间）
    if (options.modelMatrix) invertAffine(INV, 0, model, 0);
    const node = (k: number): Vec3 => {
      const p: Vec3 = [pos[k * 3]!, pos[k * 3 + 1]!, pos[k * 3 + 2]!];
      return options.modelMatrix ? matTransformPoint(INV, 0, p) : p;
    };
    const first = chain.joints[0]!;
    const parent = skeleton.joints[first]!.parent;
    let baseRot: Quat = parent < 0 ? [0, 0, 0, 1] : matRotation(world, parent * 16);
    let here = node(0);
    for (let k = 0; k < n; k++) {
      const j = chain.joints[k]!;
      const joint = skeleton.joints[j]!;
      const next = node(k + 1);
      const restChild = k < n - 1 ? skeleton.joints[chain.joints[k + 1]!]!.rest.t : chain.tip;
      const rigid = qMul(baseRot, joint.rest.r);
      const rot = qMul(qFromTo(qRotate(rigid, normalize(restChild)), sub(next, here)), rigid);
      composeTRS(world, j * 16, here[0], here[1], here[2], rot[0], rot[1], rot[2], rot[3], 1, 1, 1);
      baseRot = rot;
      here = next;
    }
  }
  for (let c = 0; c < capA.length; c++) {
    caps.set(capA[c]!, c * 6);
    caps.set(capB[c]!, c * 6 + 3);
  }
  sim.initialized = true;
}

/** 模型矩阵的等效缩放（三根轴长的几何平均：受击压扁是一轴缩、一轴伸，平均下来接近 1） */
function modelScale(m: ArrayLike<number>): number {
  const sx = Math.hypot(m[0]!, m[1]!, m[2]!);
  const sy = Math.hypot(m[4]!, m[5]!, m[6]!);
  const sz = Math.hypot(m[8]!, m[9]!, m[10]!);
  const s = Math.cbrt(sx * sy * sz);
  return s > 1e-6 ? s : 1;
}

/** 某条链的质点位置（模拟空间），调试和画小样图用 */
export function springNodes(sim: SpringSim, chainIndex: number): Vec3[] {
  const pos = sim.positions[chainIndex];
  if (!pos) return [];
  const out: Vec3[] = [];
  for (let k = 0; k < pos.length / 3; k++) out.push([pos[k * 3]!, pos[k * 3 + 1]!, pos[k * 3 + 2]!]);
  return out;
}
