// 布娃娃：人形骨架松了劲之后按受力自己倒下——顺着坡滚、撞墙、挂在矮栏杆上。每具尸体的落法都不一样，不用一条条做动作。
//
// 做法是基于位置的质点（和 spring.ts、cloth.ts 一路）：十几个关节各是一个质点，骨头是定长约束，躯干是互相拉着的一块，
// 关节限位用"最近 / 最远多少"和"膝、肘只往一边弯"表示。不是整套刚体引擎：没有逐面的接触，尸体之间也不互相压。
//
// 确定性：没有随机数，没有时间源；同样的输入序列得到同样的结果。内部固定按 1/120 秒走，零头攒着。
//
// 坐标：全在世界空间（y 向上，米）。用法：
//   const def = humanoidRagdoll(skeleton)          按骨架算一次；不是人形返回 null
//   const doll = createRagdoll(def)
//   startRagdoll(doll, world, prev, dt)            world = 各关节的世界矩阵（16 × 关节数）；prev = dt 秒前的（接上动画的速度），可以是 null
//   pushRagdoll(doll, [vx, vy, vz], [wx, wy, wz])  再给一下：整体的速度、绕身子中心转的角速度
//   每帧 stepRagdoll(doll, dt, env)，然后 ragdollPose(doll, world) 写回各关节的世界矩阵
//   doll.resting = 停稳了，之后不用再算
// 没有对应质点的关节（手指、裙摆、头发、配件）跟着它往上最近的那一段一起动。
import type { Quat, SkeletonData, Vec3 } from '@dream/format';
import { clamp, cross, matPosition, matRotation, normalize, qConj, qFromBasis, qFromTo, qMul, qRotate, qSlerp, sub } from './math';

/** 质点的序号 */
const P = { hips: 0, thighL: 1, thighR: 2, neck: 3, armL: 4, armR: 5, head: 6, elbowL: 7, elbowR: 8, handL: 9, handR: 10, kneeL: 11, kneeR: 12, footL: 13, footR: 14, toeL: 15, toeR: 16 } as const;
const COUNT = 17;
const JOINTS = ['hips', 'thigh_l', 'thigh_r', 'neck', 'upperarm_l', 'upperarm_r', 'head', 'lowerarm_l', 'lowerarm_r', 'hand_l', 'hand_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r', 'toe_l', 'toe_r'];
/** 各质点的粗细（身高 1.75 的人，米）和轻重 */
const RADIUS = [0.12, 0.11, 0.11, 0.08, 0.09, 0.09, 0.11, 0.05, 0.05, 0.045, 0.045, 0.065, 0.065, 0.055, 0.055, 0.035, 0.035];
const MASS = [3, 2.4, 2.4, 1.6, 2.2, 2.2, 1.8, 0.8, 0.8, 0.5, 0.5, 1.3, 1.3, 0.8, 0.8, 0.4, 0.4];

/** 两点之间最近、最远是初始骨长的几倍（1、1 = 定长），硬度 */
type Link = readonly [number, number, number, number, number];
const LINKS: readonly Link[] = [
  // 骨盆、肩膀各是一块硬的
  [P.thighL, P.thighR, 1, 1, 1], [P.hips, P.thighL, 1, 1, 1], [P.hips, P.thighR, 1, 1, 1],
  [P.armL, P.armR, 0.92, 1, 1], [P.neck, P.armL, 1, 1, 1], [P.neck, P.armR, 1, 1, 1],
  // 腰能弯能拧，弯不过头
  [P.hips, P.neck, 0.9, 1.01, 0.9], [P.thighL, P.armL, 0.8, 1.05, 0.7], [P.thighR, P.armR, 0.8, 1.05, 0.7], [P.thighL, P.armR, 0.8, 1.05, 0.7], [P.thighR, P.armL, 0.8, 1.05, 0.7],
  [P.neck, P.head, 1, 1, 1], [P.head, P.armL, 0.72, 1.18, 0.6], [P.head, P.armR, 0.72, 1.18, 0.6],
  [P.armL, P.elbowL, 1, 1, 1], [P.elbowL, P.handL, 1, 1, 1], [P.armR, P.elbowR, 1, 1, 1], [P.elbowR, P.handR, 1, 1, 1],
  [P.thighL, P.kneeL, 1, 1, 1], [P.kneeL, P.footL, 1, 1, 1], [P.thighR, P.kneeR, 1, 1, 1], [P.kneeR, P.footR, 1, 1, 1],
  [P.footL, P.toeL, 1, 1, 1], [P.footR, P.toeR, 1, 1, 1], [P.kneeL, P.toeL, 0.94, 1.12, 0.5], [P.kneeR, P.toeR, 0.94, 1.12, 0.5],
];
/** 松了劲的身子会慢慢摊开，不会团成一球：近过这么多就轻轻往外撑（米，身高 1.75；硬度很小，压着、卡着的撑不开） */
const LOOSEN: readonly (readonly [number, number, number, number])[] = [
  [P.kneeL, P.neck, 0.72, 0.035], [P.kneeR, P.neck, 0.72, 0.035], [P.footL, P.thighL, 0.66, 0.02], [P.footR, P.thighR, 0.66, 0.02], [P.handL, P.armL, 0.42, 0.015], [P.handR, P.armR, 0.42, 0.015],
];
/** 离得太近就推开（米，身高 1.75）：手肘膝盖不插进身子、两条腿不叠成一条 */
const APART: readonly (readonly [number, number, number])[] = [
  [P.handL, P.hips, 0.2], [P.handR, P.hips, 0.2], [P.handL, P.neck, 0.2], [P.handR, P.neck, 0.2], [P.elbowL, P.hips, 0.2], [P.elbowR, P.hips, 0.2], [P.elbowL, P.armR, 0.24], [P.elbowR, P.armL, 0.24],
  [P.handL, P.armL, 0.2], [P.handR, P.armR, 0.2], [P.footL, P.thighL, 0.3], [P.footR, P.thighR, 0.3], [P.kneeL, P.neck, 0.36], [P.kneeR, P.neck, 0.36], [P.kneeL, P.kneeR, 0.13], [P.footL, P.footR, 0.11], [P.kneeL, P.footR, 0.12], [P.kneeR, P.footL, 0.12],
];
/** 撞地撞墙的点：两个质点之间的几成处、多粗。只看关节的话，矮墙会从大腿中间穿过去 */
const TOUCH: readonly (readonly [number, number, number, number])[] = [
  ...RADIUS.map((r, i) => [i, i, 0, r] as const),
  [P.thighL, P.armL, 0.35, 0.11], [P.thighR, P.armR, 0.35, 0.11], [P.thighL, P.armL, 0.7, 0.11], [P.thighR, P.armR, 0.7, 0.11],
  [P.thighL, P.kneeL, 0.5, 0.075], [P.thighR, P.kneeR, 0.5, 0.075], [P.kneeL, P.footL, 0.5, 0.055], [P.kneeR, P.footR, 0.5, 0.055],
  [P.armL, P.elbowL, 0.5, 0.05], [P.armR, P.elbowR, 0.5, 0.05], [P.elbowL, P.handL, 0.5, 0.045], [P.elbowR, P.handR, 0.5, 0.045],
];
/** 只往一边弯的关节：根、弯的地方、梢、往身前（1）还是身后（-1）、硬度 */
const HINGES: readonly (readonly [number, number, number, number, number])[] = [
  [P.thighL, P.kneeL, P.footL, 1, 0.6], [P.thighR, P.kneeR, P.footR, 1, 0.6],
  [P.armL, P.elbowL, P.handL, -1, 0.25], [P.armR, P.elbowR, P.handR, -1, 0.25],
];

/** 段：一起刚性地动的一组关节。0 骨盆，1 胸，其余是 [根质点, 梢质点, 上一段] */
const LIMBS: readonly (readonly [number, number, number])[] = [
  [P.neck, P.head, 1],
  [P.armL, P.elbowL, 1], [P.armR, P.elbowR, 1], [P.elbowL, P.handL, 3], [P.elbowR, P.handR, 4],
  [P.thighL, P.kneeL, 0], [P.thighR, P.kneeR, 0], [P.kneeL, P.footL, 7], [P.kneeR, P.footR, 8], [P.footL, P.toeL, 9], [P.footR, P.toeR, 10],
];
const SEGMENTS = 2 + LIMBS.length;
/** 关节 → 哪一段 */
const OWNER: Readonly<Record<string, number>> = {
  hips: 0, upper_chest: 1, neck: 2, upperarm_l: 3, upperarm_r: 4, lowerarm_l: 5, lowerarm_r: 6, thigh_l: 7, thigh_r: 8, calf_l: 9, calf_r: 10, foot_l: 11, foot_r: 12,
};
/** 腰上的关节：骨盆和胸之间几成 */
const WAIST: Readonly<Record<string, number>> = { spine: 0.35, chest: 0.75 };

const STEP = 1 / 120;
const PASSES = 6;

export interface RagdollDef {
  skeleton: SkeletonData;
  /** 每个质点是哪个关节 */
  joints: number[];
  /** 每个关节归哪一段；−1 = 腰上的（在骨盆和胸之间，见 waist） */
  owner: Int8Array;
  waist: Float32Array;
}

/** 障碍：竖直的棱柱，水平截面是凸多边形（x、z 交替；顺逆时针都行）。比它的顶高的地方能过去、能趴在上面 */
export interface RagdollSolid {
  points: ArrayLike<number>;
  bottom: number;
  top: number;
}

export interface RagdollEnv {
  /** 地面多高 */
  height(x: number, z: number): number;
  solids?: readonly RagdollSolid[];
  /** 缺省 −9.8 */
  gravity?: number;
  /** 摩擦（0–1，缺省 0.6） */
  friction?: number;
}

export interface Ragdoll {
  readonly def: RagdollDef;
  /** 质点的位置、上一小步的位置（世界，xyz × 17） */
  readonly pos: Float32Array;
  readonly prev: Float32Array;
  /** 身高是 1.75 米的几倍 */
  size: number;
  /** 起步以来多久 */
  time: number;
  /** 停稳了 */
  resting: boolean;
  /** 上一次 stepRagdoll 里躯干砸到东西的最大速度（米/秒），没砸到是 0：放声音、扬尘用 */
  impact: number;
  /** @internal */ readonly rest: Float32Array;
  /** @internal */ readonly spin: Quat[];
  /** @internal */ readonly base: Float32Array;
  /** @internal */ readonly start: Float32Array;
  /** @internal */ readonly frame: [Quat, Quat];
  /** @internal */ left: number;
  /** @internal */ calm: number;
  /** @internal 上身往哪边歪（x、z） */ readonly lean: [number, number];
  /** @internal 直挺挺地架在障碍上多久了 */
  stuck: number;
}

/** 这副骨架能不能当布娃娃（要有人形的那十几个关节） */
export function humanoidRagdoll(skeleton: SkeletonData): RagdollDef | null {
  const at = new Map(skeleton.joints.map((j, i) => [j.name, i]));
  const joints = JOINTS.map((n) => at.get(n) ?? -1);
  if (joints.some((j) => j < 0)) return null;
  const n = skeleton.joints.length;
  const owner = new Int8Array(n);
  const waist = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const { name, parent } = skeleton.joints[j]!;
    const own = OWNER[name];
    if (own !== undefined) owner[j] = own;
    else if (WAIST[name] !== undefined) {
      owner[j] = -1;
      waist[j] = WAIST[name]!;
    } else if (parent >= 0) {
      owner[j] = owner[parent]!;
      waist[j] = waist[parent]!;
    }
  }
  return { skeleton, joints, owner, waist };
}

export function createRagdoll(def: RagdollDef): Ragdoll {
  return {
    def,
    pos: new Float32Array(COUNT * 3),
    prev: new Float32Array(COUNT * 3),
    size: 1,
    time: 0,
    resting: false,
    impact: 0,
    rest: new Float32Array(LINKS.length),
    spin: Array.from({ length: SEGMENTS }, (): Quat => [0, 0, 0, 1]),
    base: new Float32Array(def.owner.length * 16),
    start: new Float32Array(COUNT * 3),
    frame: [[0, 0, 0, 1], [0, 0, 0, 1]],
    left: 0,
    calm: 0,
    lean: [0, 1],
    stuck: 0,
  };
}

const get = (a: Float32Array, i: number): Vec3 => [a[i * 3]!, a[i * 3 + 1]!, a[i * 3 + 2]!];
const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

/** 骨盆、胸的朝向：左右两点定横轴，髋中到肩中定竖轴 */
function trunk(p: Float32Array, chest: boolean): Quat {
  const l = get(p, chest ? P.armL : P.thighL);
  const r = get(p, chest ? P.armR : P.thighR);
  const up = sub(mid(get(p, P.armL), get(p, P.armR)), mid(get(p, P.thighL), get(p, P.thighR)));
  const x = normalize(sub(l, r), [1, 0, 0]);
  const z = normalize(cross(x, up), [0, 0, 1]);
  return qFromBasis(x, cross(z, x), z);
}

/** 从这一刻的姿势起步。prev 是 dt 秒前的姿势（两个都是世界矩阵），给了就接上动画正在走的速度 */
export function startRagdoll(d: Ragdoll, world: Float32Array, prev: Float32Array | null = null, dt = 0): void {
  const { joints } = d.def;
  for (let i = 0; i < COUNT; i++) {
    const p = matPosition(world, joints[i]! * 16);
    const q = prev && dt > 0 ? matPosition(prev, joints[i]! * 16) : p;
    for (let c = 0; c < 3; c++) {
      d.pos[i * 3 + c] = p[c]!;
      // 动画偶尔一帧跳很远（换片段）：速度封顶
      d.prev[i * 3 + c] = p[c]! - (dt > 0 ? clamp((p[c]! - q[c]!) / dt, -9, 9) * STEP : 0);
    }
  }
  // 头的质点放在颅骨中间，不在颈根上
  const legs = Math.hypot(...sub(get(d.pos, P.thighL), get(d.pos, P.kneeL))) + Math.hypot(...sub(get(d.pos, P.kneeL), get(d.pos, P.footL)));
  d.size = clamp(legs / 0.82, 0.3, 4);
  const up = normalize(sub(get(d.pos, P.head), get(d.pos, P.neck)));
  for (let c = 0; c < 3; c++) {
    d.pos[P.head * 3 + c]! += up[c]! * 0.09 * d.size;
    d.prev[P.head * 3 + c]! += up[c]! * 0.09 * d.size;
  }
  LINKS.forEach(([a, b], k) => (d.rest[k] = Math.hypot(d.pos[a * 3]! - d.pos[b * 3]!, d.pos[a * 3 + 1]! - d.pos[b * 3 + 1]!, d.pos[a * 3 + 2]! - d.pos[b * 3 + 2]!)));
  // 起步时弓着腰、弯着的，"最近 / 最远"要按站直的算，不然一起步就是绷到头的
  const spine = Math.hypot(...sub(get(d.pos, P.hips), get(d.pos, P.neck)));
  const straight = Math.max(spine, 0.5 * d.size);
  LINKS.forEach(([, , lo, hi], k) => {
    if (hi > 1 && k >= 6 && k <= 10) d.rest[k] = Math.max(d.rest[k]!, straight * 0.98);
  });
  d.base.set(world.subarray(0, d.base.length));
  d.start.set(d.pos);
  d.frame[0] = trunk(d.pos, false);
  d.frame[1] = trunk(d.pos, true);
  for (let s = 0; s < SEGMENTS; s++) d.spin[s] = [0, 0, 0, 1];
  d.time = d.left = d.calm = d.impact = d.stuck = 0;
  const back = qRotate(d.frame[0], [0, 0, -1]);
  d.lean[0] = back[0];
  d.lean[1] = back[2];
  d.resting = false;
}

/** 给一下：整体加速度 v，再绕身子中心转 w（弧度/秒）。upper 给了就只有上半身多挨多少（0–1），人是被打仰过去的 */
export function pushRagdoll(d: Ragdoll, v: Vec3, w: Vec3 = [0, 0, 0], upper = 0): void {
  const c = mid(get(d.pos, P.hips), get(d.pos, P.neck));
  for (let i = 0; i < COUNT; i++) {
    const o = sub(get(d.pos, i), c);
    const t = cross(w, o);
    const k = 1 - upper * (i === P.neck || i === P.head || i === P.armL || i === P.armR ? 0 : i >= P.kneeL ? 0.9 : 0.5);
    for (let a = 0; a < 3; a++) d.prev[i * 3 + a]! -= (v[a]! * k + t[a]!) * STEP;
  }
  d.resting = false;
  d.calm = 0;
}

/** 身子中心（髋）在哪 */
export function ragdollCenter(d: Ragdoll): Vec3 {
  return get(d.pos, P.hips);
}

const hit: Vec3 = [0, 0, 0];
/** 把一个半径 r 的点推出地面和障碍：返回推了没有，推多少写进 hit */
function pushOut(env: RagdollEnv, x: number, y: number, z: number, r: number): boolean {
  let dx = 0;
  let dy = 0;
  let dz = 0;
  for (const s of env.solids ?? []) {
    const q = s.points;
    const n = q.length;
    if (y + dy - r >= s.top || y + dy + r <= s.bottom) continue;
    // 凸多边形：离哪条边最近（顺逆时针由面积的符号定）
    let area = 0;
    for (let i = 0; i < n; i += 2) {
      const j = (i + 2) % n;
      area += q[i]! * q[j + 1]! - q[j]! * q[i + 1]!;
    }
    const sign = area > 0 ? 1 : -1;
    let best = -Infinity;
    let nx = 0;
    let nz = 0;
    for (let i = 0; i < n && best < r; i += 2) {
      const j = (i + 2) % n;
      const ex = q[j]! - q[i]!;
      const ez = q[j + 1]! - q[i + 1]!;
      const l = Math.hypot(ex, ez) || 1;
      const ox = (ez / l) * sign;
      const oz = (-ex / l) * sign;
      const out = (x + dx - q[i]!) * ox + (z + dz - q[i + 1]!) * oz;
      if (out > best) {
        best = out;
        nx = ox;
        nz = oz;
      }
    }
    if (best >= r) continue;
    const side = r - best;
    const over = s.top + r - (y + dy);
    // 离顶近就托到上面去（趴在矮墙、栏杆上），不然往旁边推
    if (over < side || over < r * 1.2) dy += over;
    else {
      dx += nx * side;
      dz += nz * side;
    }
  }
  const ground = env.height(x + dx, z + dz);
  const g = ground + r - (y + dy);
  if (g > 0) {
    // 沿着地面的法线推，不是竖直往上：坡才有往下滑的劲
    const e = 0.12;
    const sx = clamp((env.height(x + dx + e, z + dz) - ground) / e, -2, 2);
    const sz = clamp((env.height(x + dx, z + dz + e) - ground) / e, -2, 2);
    const k = g / (1 + sx * sx + sz * sz);
    dx -= sx * k;
    dy += k;
    dz -= sz * k;
  }
  hit[0] = dx;
  hit[1] = dy;
  hit[2] = dz;
  return dx !== 0 || dy !== 0 || dz !== 0;
}

/** 走 dt 秒。停稳了（resting）什么都不做 */
export function stepRagdoll(d: Ragdoll, dt: number, env: RagdollEnv): void {
  d.impact = 0;
  if (d.resting || dt <= 0) return;
  // 卡了一下的长帧不硬追
  d.left += Math.min(dt, 0.1);
  while (d.left >= STEP - 1e-9 && !d.resting) {
    d.left -= STEP;
    substep(d, env);
  }
}

function substep(d: Ragdoll, env: RagdollEnv): void {
  const { pos, prev, rest, size } = d;
  const g = (env.gravity ?? -9.8) * STEP * STEP;
  d.time += STEP;

  // 整体的速度：四肢相对它的那一份多扣一些（肉和筋的阻尼），不然像一串链子乱甩
  let mx = 0;
  let my = 0;
  let mz = 0;
  let total = 0;
  for (let i = 0; i < COUNT; i++) {
    const m = MASS[i]!;
    mx += (pos[i * 3]! - prev[i * 3]!) * m;
    my += (pos[i * 3 + 1]! - prev[i * 3 + 1]!) * m;
    mz += (pos[i * 3 + 2]! - prev[i * 3 + 2]!) * m;
    total += m;
  }
  mx /= total;
  my /= total;
  mz /= total;
  const own = Math.exp(-2.6 * STEP);
  const air = Math.exp(-0.25 * STEP);
  for (let i = 0; i < COUNT; i++) {
    const o = i * 3;
    const vx = mx * air + (pos[o]! - prev[o]! - mx) * own;
    const vy = my * air + (pos[o + 1]! - prev[o + 1]! - my) * own;
    const vz = mz * air + (pos[o + 2]! - prev[o + 2]! - mz) * own;
    prev[o] = pos[o]!;
    prev[o + 1] = pos[o + 1]!;
    prev[o + 2] = pos[o + 2]!;
    pos[o]! += vx;
    pos[o + 1]! += vy + g;
    pos[o + 2]! += vz;
  }

  // 坐着、跪着正好撑住不倒的：没有劲的身子坐不住，顺着歪的方向再带一把
  const ux = pos[P.neck * 3]! - pos[P.hips * 3]!;
  const uy = pos[P.neck * 3 + 1]! - pos[P.hips * 3 + 1]!;
  const uz = pos[P.neck * 3 + 2]! - pos[P.hips * 3 + 2]!;
  const upright = uy / (Math.hypot(ux, uy, uz) || 1);
  // 架在树桩、矮墙上直挺挺的（背靠着东西坐在地上的不算，那是对的）：朝一个方向推不倒就慢慢换方向，手脚也抓不住
  const hung = upright > 0.45 && pos[P.hips * 3 + 1]! - env.height(pos[P.hips * 3]!, pos[P.hips * 3 + 2]!) > 0.22 * size;
  d.stuck = hung && d.time > 0.7 ? d.stuck + STEP : Math.max(0, d.stuck - STEP * 0.5);
  const grip = (env.friction ?? 0.6) / (1 + d.stuck * 3);
  if (upright > 0.35 && d.time < 6) {
    // 腿伸在前面坐着的往腿的反方向倒：往前折会被自己的腿挡住
    const kx = pos[P.hips * 3]! - (pos[P.kneeL * 3]! + pos[P.kneeR * 3]!) / 2;
    const kz = pos[P.hips * 3 + 2]! - (pos[P.kneeL * 3 + 2]! + pos[P.kneeR * 3 + 2]!) / 2;
    const sat = Math.hypot(kx, kz) > 0.22 * size;
    const lx = sat ? kx : ux;
    const lz = sat ? kz : uz;
    const flat = Math.hypot(lx, lz);
    if (flat > 0.02 * size) {
      d.lean[0] = lx / flat;
      d.lean[1] = lz / flat;
    }
    const k = 11 * upright * (1 + d.stuck) * STEP * STEP;
    const turn = d.stuck * 2.2;
    const wx = (d.lean[0] * Math.cos(turn) - d.lean[1] * Math.sin(turn)) * k;
    const wz = (d.lean[0] * Math.sin(turn) + d.lean[1] * Math.cos(turn)) * k;
    for (const i of [P.neck, P.head, P.armL, P.armR]) {
      pos[i * 3]! += wx;
      pos[i * 3 + 2]! += wz;
    }
  }

  for (let pass = 0; pass < PASSES; pass++) {
    for (let k = 0; k < LINKS.length; k++) {
      const [a, b, lo, hi, stiff] = LINKS[k]!;
      reach(pos, a, b, rest[k]! * lo, rest[k]! * hi, stiff);
    }
    for (const [a, b, far] of APART) reach(pos, a, b, far * size, Infinity, 0.5);
    if (d.time < 2.5) for (const [a, b, far, stiff] of LOOSEN) reach(pos, a, b, far * size, Infinity, stiff);
    if (pass % 2 === 0) hinges(d);
    contacts(d, env, grip, pass === 0);
  }

  // 停稳：最快的那个点也几乎不动，持续一会儿；拖太久也算停（卡在缝里抖）
  let fast = 0;
  for (let i = 0; i < COUNT * 3; i += 3) fast = Math.max(fast, Math.hypot(pos[i]! - prev[i]!, pos[i + 1]! - prev[i + 1]!, pos[i + 2]! - prev[i + 2]!));
  d.calm = fast < 0.14 * STEP * Math.max(1, size) && !(hung && d.time < 6) ? d.calm + STEP : 0;
  if (d.calm > 0.3 || d.time > 7) d.resting = true;
}

/** 两点的距离收进 lo–hi */
function reach(p: Float32Array, a: number, b: number, lo: number, hi: number, stiff: number): void {
  const i = a * 3;
  const j = b * 3;
  const dx = p[j]! - p[i]!;
  const dy = p[j + 1]! - p[i + 1]!;
  const dz = p[j + 2]! - p[i + 2]!;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
  const want = l < lo ? lo : l > hi ? hi : l;
  if (want === l) return;
  const wa = 1 / MASS[a]!;
  const wb = 1 / MASS[b]!;
  const k = ((l - want) / l) * stiff;
  const ka = (k * wa) / (wa + wb);
  const kb = (k * wb) / (wa + wb);
  p[i]! += dx * ka;
  p[i + 1]! += dy * ka;
  p[i + 2]! += dz * ka;
  p[j]! -= dx * kb;
  p[j + 1]! -= dy * kb;
  p[j + 2]! -= dz * kb;
}

/** 膝只往前弯、肘只往后弯："前"是躯干的前方，跟着那条胳膊腿一起抬 */
function hinges(d: Ragdoll): void {
  const p = d.pos;
  for (const [a, b, c, dir, stiff] of HINGES) {
    const q = trunk(p, dir < 0);
    const A = get(p, a);
    const B = get(p, b);
    const C = get(p, c);
    const along = normalize(sub(C, A), [0, -1, 0]);
    const f = qRotate(qFromTo(qRotate(q, [0, -1, 0]), along), qRotate(q, [0, 0, dir]));
    const m = mid(A, C);
    const bend = (B[0] - m[0]) * f[0] + (B[1] - m[1]) * f[1] + (B[2] - m[2]) * f[2];
    if (bend >= 0) continue;
    const k = -bend * stiff;
    for (let i = 0; i < 3; i++) {
      p[b * 3 + i]! += f[i]! * k * 0.5;
      p[a * 3 + i]! -= f[i]! * k * 0.25;
      p[c * 3 + i]! -= f[i]! * k * 0.25;
    }
  }
}

function contacts(d: Ragdoll, env: RagdollEnv, grip: number, first: boolean): void {
  const { pos, prev, size } = d;
  for (let t = 0; t < TOUCH.length; t++) {
    const [a, b, w, r] = TOUCH[t]!;
    const i = a * 3;
    const j = b * 3;
    const v = 1 - w;
    if (!pushOut(env, pos[i]! * v + pos[j]! * w, pos[i + 1]! * v + pos[j + 1]! * w, pos[i + 2]! * v + pos[j + 2]! * w, r * size)) continue;
    const deep = Math.hypot(hit[0], hit[1], hit[2]);
    const nx = hit[0] / deep;
    const ny = hit[1] / deep;
    const nz = hit[2] / deep;
    const vx = (pos[i]! - prev[i]!) * v + (pos[j]! - prev[j]!) * w;
    const vy = (pos[i + 1]! - prev[i + 1]!) * v + (pos[j + 1]! - prev[j + 1]!) * w;
    const vz = (pos[i + 2]! - prev[i + 2]!) * v + (pos[j + 2]! - prev[j + 2]!) * w;
    const into = -(vx * nx + vy * ny + vz * nz);
    if (first && into > 0 && (a <= P.head || t >= COUNT) && t < COUNT + 4) d.impact = Math.max(d.impact, into / STEP);
    // 摩擦：贴着面滑的那一份收掉，最多收"压进去多少 × 摩擦"，再加一点拖
    const sx = vx + into * nx;
    const sy = vy + into * ny;
    const sz = vz + into * nz;
    const slide = Math.hypot(sx, sy, sz);
    const f = slide > 1e-7 ? Math.min(1, (deep * grip) / slide + (first ? 0.012 : 0)) : 0;
    const px = hit[0] - sx * f;
    const py = hit[1] - sy * f;
    const pz = hit[2] - sz * f;
    // 推的是两点之间的一处：按离谁近分给两头，保证那一处正好推到位
    const share = 1 / (v * v + w * w);
    if (a === b) {
      pos[i]! += px;
      pos[i + 1]! += py;
      pos[i + 2]! += pz;
      continue;
    }
    pos[i]! += px * v * share;
    pos[i + 1]! += py * v * share;
    pos[i + 2]! += pz * v * share;
    pos[j]! += px * w * share;
    pos[j + 1]! += py * w * share;
    pos[j + 2]! += pz * w * share;
  }
}

/** 现在的姿势写成各关节的世界矩阵（16 × 关节数）。每帧画之前调一次 */
export function ragdollPose(d: Ragdoll, out: Float32Array): void {
  const { pos, start, spin, base } = d;
  const { owner, waist } = d.def;
  // 各段相对起步那一刻转了多少
  spin[0] = qMul(trunk(pos, false), qConj(d.frame[0]));
  spin[1] = qMul(trunk(pos, true), qConj(d.frame[1]));
  LIMBS.forEach(([a, b, up], k) => {
    const s = k + 2;
    const d0 = sub(get(start, b), get(start, a));
    const now = normalize(sub(get(pos, b), get(pos, a)));
    // 从自己上一次的转法接着转：不会在正反两面之间跳；再慢慢往"跟着上一段"的转法靠，免得越拧越多
    const own = qMul(qFromTo(normalize(qRotate(spin[s]!, d0)), now), spin[s]!);
    const lead = qMul(qFromTo(normalize(qRotate(spin[up]!, d0)), now), spin[up]!);
    spin[s] = qSlerp(own, lead, 0.12);
  });
  const waistQ = new Map<number, Quat>();
  const n = owner.length;
  for (let j = 0; j < n; j++) {
    const s = owner[j]!;
    const o = j * 16;
    const at = matPosition(base, o);
    let q: Quat;
    let p: Vec3;
    if (s < 0) {
      const w = waist[j]!;
      q = waistQ.get(w) ?? qSlerp(spin[0]!, spin[1]!, w);
      waistQ.set(w, q);
      const a = carry(d, 0, at);
      const b = carry(d, 1, at);
      p = [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
    } else {
      q = spin[s]!;
      p = carry(d, s, at);
    }
    // 只转朝向那三列：原来的缩放留着
    for (let c = 0; c < 3; c++) {
      const v = qRotate(q, [base[o + c * 4]!, base[o + c * 4 + 1]!, base[o + c * 4 + 2]!]);
      out[o + c * 4] = v[0];
      out[o + c * 4 + 1] = v[1];
      out[o + c * 4 + 2] = v[2];
      out[o + c * 4 + 3] = 0;
    }
    out[o + 12] = p[0];
    out[o + 13] = p[1];
    out[o + 14] = p[2];
    out[o + 15] = 1;
  }
}

/** 起步时在 at 的点，跟着第 s 段走到现在在哪 */
function carry(d: Ragdoll, s: number, at: Vec3): Vec3 {
  const root = s === 0 ? P.hips : s === 1 ? P.neck : LIMBS[s - 2]![0];
  const v = qRotate(d.spin[s]!, sub(at, get(d.start, root)));
  return [d.pos[root * 3]! + v[0], d.pos[root * 3 + 1]! + v[1], d.pos[root * 3 + 2]! + v[2]];
}

/** 一段的朝向（测试、调试用） */
export function ragdollRotation(world: Float32Array, joint: number): Quat {
  return matRotation(world, joint * 16);
}
