// 网格碎块：打碎的木桶、崩开的石头、飞起来的骨头和铁片。每块是一个普通的静态实例（同网格同材质自动合批，受 PBR 光照，可投影），
// 这里只管它怎么飞：抛物线、落地弹跳、自转、停稳后躺平、过一阵沉进地里没掉。
//
// 不碰 GPU：建实例、写矩阵走 DebrisHost（渲染器给）。时间走特效时钟，随机数自带种子（seed），可在 Node 里测试。
// 地面高度：debris.ground = (x, z) => 高；不给就用 renderer.setTerrain 的高度图，再没有当 0。高度跳得比块还高的地方（台阶、墙）当成墙弹回来。
import type { MeshData, Vec3 } from '@dream/format';
import type { Instance, InstanceOptions } from './instance';
import type { Material, Mesh } from './mesh';

/** 引擎自带的几种碎块（各三个样子）：石、木、铁、骨。形状是算出来的，材质是素的 PBR，用 material 换成自己的 */
export const DEBRIS_KINDS = ['stone', 'wood', 'metal', 'bone'] as const;
export type DebrisKind = (typeof DEBRIS_KINDS)[number];
/** 每种几个样子 */
export const DEBRIS_VARIANTS = 3;

export interface DebrisOptions {
  /** 用什么网格：自带的一种，或者自己的（给几个就随机挑）。自己的网格按米建，size 是倍数 */
  mesh: DebrisKind | Mesh | readonly Mesh[];
  /** 换掉网格自带的材质 */
  material?: Material;
  position: Vec3;
  /** 几块。缺省 1 */
  count?: number;
  /** 从多大的一团里冒出来（米）。缺省 0.2 */
  radius?: number;
  /** 往哪飞（不用单位长）；缺省朝上 */
  direction?: Vec3;
  /** 偏开方向多少（0 = 笔直，1 = 半个球面，2 = 四面八方）。缺省 0.9 */
  spread?: number;
  /** 初速（米/秒）[最小, 最大]。缺省 [3, 7] */
  speed?: [number, number];
  /** 大小 [最小, 最大]：自带的是长边的米数（缺省 [0.12, 0.35]），自己的网格是倍数（缺省 [1, 1]） */
  size?: [number, number];
  /** 自转（弧度/秒，最大）。缺省 14 */
  spin?: number;
  /** 米/秒²。缺省 18（比真实的重一点，落得干脆） */
  gravity?: number;
  /** 弹起来还剩几成速度。缺省 0.32 */
  bounce?: number;
  /** 每次着地沿地面的速度留几成。缺省 0.62 */
  friction?: number;
  /** 停稳后躺多久（秒，± 三成）。缺省 6 */
  rest?: number;
  /** 沉进地里要多久（秒）。缺省 1.5 */
  sink?: number;
  /** 染色（相乘） */
  tint?: Vec3;
  /** 投不投影。缺省 false */
  castShadow?: boolean;
  /** 着地的回调（响声、扬尘）：每块前几下都叫，speed 是撞上去的速度（米/秒） */
  onLand?: (position: Vec3, speed: number) => void;
}

export interface DebrisHost {
  /** 自带的那几种的网格（第一次用到才建） */
  builtin(kind: DebrisKind): readonly Mesh[];
  spawn(mesh: Mesh, o: InstanceOptions): Pick<Instance, 'setMatrix' | 'remove'>;
  /** 没给 debris.ground 时的地面高度 */
  ground(x: number, z: number): number;
}

interface Piece {
  inst: Pick<Instance, 'setMatrix' | 'remove'>;
  o: DebrisOptions;
  scale: number;
  /** 网格包围盒的中心和半边长（没乘大小） */
  center: Vec3;
  half: Vec3;
  /** 盒子的中心 */
  p: Vec3;
  v: Vec3;
  /** 四元数 xyzw */
  q: [number, number, number, number];
  /** 角速度（世界轴，弧度/秒） */
  w: Vec3;
  /** 0 在飞，1 在躺平，2 停着，3 在沉 */
  state: 0 | 1 | 2 | 3;
  t: number;
  hits: number;
  rest: number;
  /** 停稳时的位置和朝向：从 q0 / y0 转到 q1 / y1 */
  q0: [number, number, number, number];
  q1: [number, number, number, number];
  y0: number;
  y1: number;
}

/** 一步最长多少秒：掉帧时拆开走，不会穿地 */
const STEP = 1 / 60;
const LIE_SECONDS = 0.12;

export class DebrisSystem {
  /** 同时最多几块：超了拿掉最旧的 */
  readonly max = 512;
  /** 地面高度；null = 高度图 / 0 */
  ground: ((x: number, z: number) => number) | null = null;
  private readonly live: Piece[] = [];
  private state = 0x2f6e2b1;
  private readonly m = new Float32Array(16);

  constructor(private readonly host: DebrisHost) {}

  /** 随机数的种子（截图、回放要每次一样时设） */
  seed(v: number): void {
    this.state = v >>> 0 || 1;
  }
  private rnd(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 4294967296;
  }

  /** 场上几块（含躺着的） */
  get count(): number {
    return this.live.length;
  }

  clear(): void {
    for (const p of this.live) p.inst.remove();
    this.live.length = 0;
  }

  /** 崩出一把 */
  burst(o: DebrisOptions): void {
    const builtin = typeof o.mesh === 'string';
    const meshes: readonly Mesh[] = typeof o.mesh === 'string' ? this.host.builtin(o.mesh) : Array.isArray(o.mesh) ? (o.mesh as readonly Mesh[]) : [o.mesh as Mesh];
    if (meshes.length === 0) return;
    const dir = o.direction ?? [0, 1, 0];
    const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    const spread = o.spread ?? 0.9;
    const speed = o.speed ?? [3, 7];
    const size = o.size ?? (builtin ? [0.12, 0.35] : [1, 1]);
    const radius = o.radius ?? 0.2;
    const n = Math.min(o.count ?? 1, this.max);
    while (this.live.length + n > this.max) this.live.shift()!.inst.remove();
    for (let i = 0; i < n; i++) {
      const mesh = meshes[Math.floor(this.rnd() * meshes.length)]!;
      const b = mesh.bounds;
      const s = size[0] + (size[1] - size[0]) * this.rnd() ** 2;
      const tint = o.tint ?? [1, 1, 1];
      const shade = 0.75 + this.rnd() * 0.4;
      const r = this.ball();
      const jitter = this.ball();
      let vx = dir[0] / dl + jitter[0] * spread, vy = dir[1] / dl + jitter[1] * spread, vz = dir[2] / dl + jitter[2] * spread;
      const vl = Math.hypot(vx, vy, vz) || 1;
      const k = (speed[0] + (speed[1] - speed[0]) * this.rnd()) / vl;
      vx *= k; vy *= k; vz *= k;
      const spin = o.spin ?? 14;
      const w = this.ball();
      const q = quat(this.ball(), this.rnd() * 6.283);
      this.live.push({
        inst: this.host.spawn(mesh, { tint: [tint[0] * shade, tint[1] * shade, tint[2] * shade], castShadow: o.castShadow ?? false, decals: false, outline: 'edge', edgeDetail: 'outline', occluder: false, ...(o.material ? { materials: mesh.parts.map(() => o.material!) } : {}) }),
        o,
        scale: s,
        center: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2],
        half: [(b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2],
        p: [o.position[0] + r[0] * radius, o.position[1] + r[1] * radius, o.position[2] + r[2] * radius],
        v: [vx, vy, vz],
        q,
        w: [w[0] * spin, w[1] * spin, w[2] * spin],
        state: 0, t: 0, hits: 0,
        rest: (o.rest ?? 6) * (0.7 + this.rnd() * 0.6),
        q0: [0, 0, 0, 1], q1: [0, 0, 0, 1], y0: 0, y1: 0,
      });
      this.write(this.live[this.live.length - 1]!);
    }
  }

  update(dt: number): void {
    if (this.live.length === 0 || dt <= 0) return;
    const steps = Math.min(Math.ceil(dt / STEP - 1e-6), 12);
    let w = 0;
    for (const p of this.live) {
      const was = p.state;
      let alive = true;
      for (let i = 0; i < steps && alive; i++) alive = this.step(p, dt / steps);
      if (!alive) {
        p.inst.remove();
        continue;
      }
      // 停着的不用每帧写
      if (was !== 2 || p.state !== 2) this.write(p);
      this.live[w++] = p;
    }
    this.live.length = w;
  }

  private heightAt(x: number, z: number): number {
    return this.ground !== null ? this.ground(x, z) : this.host.ground(x, z);
  }

  private step(p: Piece, dt: number): boolean {
    p.t += dt;
    if (p.state === 2) {
      if (p.t >= p.rest) {
        p.state = 3;
        p.t = 0;
      }
      return true;
    }
    if (p.state === 3) {
      const sink = Math.max(p.o.sink ?? 1.5, 1e-3);
      const k = Math.min(1, p.t / sink);
      p.p[1] = p.y1 - k * k * Math.hypot(p.half[0], p.half[1], p.half[2]) * p.scale * 2;
      return p.t < sink;
    }
    if (p.state === 1) {
      const k = Math.min(1, p.t / LIE_SECONDS);
      nlerp(p.q, p.q0, p.q1, k);
      p.p[1] = p.y0 + (p.y1 - p.y0) * k;
      if (k >= 1) {
        p.state = 2;
        p.t = 0;
      }
      return true;
    }
    const { p: at, v, w: spin } = p;
    v[1] -= (p.o.gravity ?? 18) * dt;
    const size = Math.max(p.half[0], p.half[1], p.half[2]) * p.scale;
    // 前面的地高出一截（台阶、墙）：当成墙，水平速度弹回来
    const nx = at[0] + v[0] * dt, nz = at[2] + v[2] * dt;
    if (this.heightAt(nx, nz) > at[1] + size) {
      const bx = this.heightAt(nx, at[2]) > at[1] + size, bz = this.heightAt(at[0], nz) > at[1] + size;
      if (bx || !bz) v[0] *= -0.35;
      if (bz || !bx) v[2] *= -0.35;
    } else {
      at[0] = nx;
      at[2] = nz;
    }
    at[1] += v[1] * dt;
    spinBy(p.q, spin, dt);
    const h = this.heightAt(at[0], at[2]);
    const n = this.normalAt(at[0], at[2], h);
    // 盒子在法线方向上伸出多远（碎块是圆的多，打八五折）
    const reach = support(p.q, p.half, n) * p.scale * 0.85;
    const gap = (at[1] - h) * n[1] - reach;
    if (gap >= 0) return true;
    at[1] -= gap / Math.max(n[1], 0.3);
    const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    if (vn >= 0) return true;
    p.hits++;
    if (p.hits <= 3 && -vn > 0.8) p.o.onLand?.([at[0], h, at[2]], -vn);
    const e = p.o.bounce ?? 0.32;
    const f = p.o.friction ?? 0.62;
    // 弹起来的方向歪一点：棱角着地不会直上直下
    const kick = -vn * e * 0.35;
    for (let i = 0; i < 3; i++) {
      const tangent = v[i]! - n[i]! * vn;
      v[i] = tangent * f - n[i]! * vn * e;
    }
    v[0] += (this.rnd() - 0.5) * kick;
    v[2] += (this.rnd() - 0.5) * kick;
    const flat = Math.hypot(v[0], v[2]);
    if (p.hits > 12 || (-vn * e < 0.9 && flat < 1.1)) {
      this.settle(p, n, h);
      return true;
    }
    // 着地之后跟着滚：角速度往 n × v / 半径 靠
    const rr = Math.max(reach, 0.03);
    const roll: Vec3 = [(n[1] * v[2] - n[2] * v[1]) / rr, (n[2] * v[0] - n[0] * v[2]) / rr, (n[0] * v[1] - n[1] * v[0]) / rr];
    for (let i = 0; i < 3; i++) spin[i] = Math.max(-25, Math.min(25, spin[i]! * 0.45 + roll[i]! * 0.5));
    return true;
  }

  private normalAt(x: number, z: number, h: number): Vec3 {
    const e = 0.12;
    const dx = h - this.heightAt(x + e, z), dz = h - this.heightAt(x, z + e);
    // 陡得不像坡的（台阶边）当平地
    if (Math.abs(dx) > e * 1.5 || Math.abs(dz) > e * 1.5) return [0, 1, 0];
    const l = Math.hypot(dx, e, dz);
    return [dx / l, e / l, dz / l];
  }

  /** 停下：最薄的那根轴转到地面的法线上，躺平 */
  private settle(p: Piece, n: Vec3, h: number): void {
    const { half } = p;
    const axis = half[0] <= half[1] && half[0] <= half[2] ? 0 : half[1] <= half[2] ? 1 : 2;
    const a = rotate(p.q, [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0]);
    const s = a[0] * n[0] + a[1] * n[1] + a[2] * n[2] < 0 ? -1 : 1;
    p.q0 = [...p.q];
    p.q1 = mul(between([a[0] * s, a[1] * s, a[2] * s], n), p.q);
    p.y0 = p.p[1];
    p.y1 = h + (support(p.q1, half, n) * p.scale * 0.8) / Math.max(n[1], 0.3);
    p.state = 1;
    p.t = 0;
  }

  private write(p: Piece): void {
    const m = this.m;
    const [x, y, z, w] = p.q;
    const s = p.scale;
    m[0] = (1 - 2 * (y * y + z * z)) * s; m[1] = 2 * (x * y + z * w) * s; m[2] = 2 * (x * z - y * w) * s;
    m[4] = 2 * (x * y - z * w) * s; m[5] = (1 - 2 * (x * x + z * z)) * s; m[6] = 2 * (y * z + x * w) * s;
    m[8] = 2 * (x * z + y * w) * s; m[9] = 2 * (y * z - x * w) * s; m[10] = (1 - 2 * (x * x + y * y)) * s;
    const c = p.center;
    m[12] = p.p[0] - (m[0]! * c[0] + m[4]! * c[1] + m[8]! * c[2]);
    m[13] = p.p[1] - (m[1]! * c[0] + m[5]! * c[1] + m[9]! * c[2]);
    m[14] = p.p[2] - (m[2]! * c[0] + m[6]! * c[1] + m[10]! * c[2]);
    m[15] = 1;
    p.inst.setMatrix(m);
  }

  /** 单位球里均匀的一点 */
  private ball(): Vec3 {
    for (;;) {
      const a = this.rnd() * 2 - 1, b = this.rnd() * 2 - 1, c = this.rnd() * 2 - 1;
      if (a * a + b * b + c * c <= 1) return [a, b, c];
    }
  }
}

type Quat = [number, number, number, number];
function quat(axis: Vec3, angle: number): Quat {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const s = Math.sin(angle / 2) / l;
  const q: Quat = [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
  normalize(q);
  return q;
}
function normalize(q: Quat): void {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  for (let i = 0; i < 4; i++) q[i] = q[i]! / l;
}
function mul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
}
/** 把 a 转到 b（都是单位长）的最短旋转 */
function between(a: Vec3, b: Vec3): Quat {
  const q: Quat = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0], 1 + a[0] * b[0] + a[1] * b[1] + a[2] * b[2]];
  normalize(q);
  return q;
}
function nlerp(out: Quat, a: Quat, b: Quat, t: number): void {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  for (let i = 0; i < 4; i++) out[i] = a[i]! + (b[i]! * s - a[i]!) * t;
  normalize(out);
}
function spinBy(q: Quat, w: Vec3, dt: number): void {
  const l = Math.hypot(w[0], w[1], w[2]);
  if (l < 1e-5) return;
  const r = mul(quat(w, l * dt), q);
  for (let i = 0; i < 4; i++) q[i] = r[i]!;
  normalize(q);
}
/** 转过之后的盒子在 n 方向上伸出多远 */
function support(q: Quat, half: Vec3, n: Vec3): number {
  const a = rotate(q, [half[0], 0, 0]), b = rotate(q, [0, half[1], 0]), c = rotate(q, [0, 0, half[2]]);
  const d = (v: Vec3): number => Math.abs(v[0] * n[0] + v[1] * n[1] + v[2] * n[2]);
  return d(a) + d(b) + d(c);
}

// ───────── 自带的碎块 ─────────

/** 自带材质的底色（线性）、粗糙度、金属度 */
export const DEBRIS_MATERIALS: Readonly<Record<DebrisKind, { baseColor: Vec3; roughness: number; metallic: number }>> = {
  stone: { baseColor: [0.105, 0.1, 0.094], roughness: 0.9, metallic: 0 },
  wood: { baseColor: [0.088, 0.056, 0.034], roughness: 0.82, metallic: 0 },
  metal: { baseColor: [0.075, 0.052, 0.038], roughness: 0.68, metallic: 0.6 },
  bone: { baseColor: [0.29, 0.25, 0.185], roughness: 0.6, metallic: 0 },
};

/** 一块碎片的网格（硬棱、长边 1 米、中心在原点；长轴是 x）。每种 DEBRIS_VARIANTS 个样子 */
export function debrisMesh(kind: DebrisKind, variant = 0): MeshData {
  let s = (DEBRIS_KINDS.indexOf(kind) * 97 + variant * 31 + 11) >>> 0;
  const rnd = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < 8; i++) rnd();
  const pos: number[] = [];
  const col: number[] = [];
  /** 一个三角形，正面朝 out（离开它的方向） */
  const tri = (a: Vec3, b: Vec3, c: Vec3, out: Vec3, shade: number): void => {
    const n = cross(sub(b, a), sub(c, a));
    const flip = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0;
    for (const p of flip ? [a, c, b] : [a, b, c]) {
      pos.push(p[0], p[1], p[2]);
      col.push(shade, shade, shade, 1);
    }
  };
  /** 一根管子：一圈圈的截面，两头封上。shade(圈) 是每一圈之间的深浅 */
  const tube = (rings: Vec3[][], shade: (ring: number, seg: number) => number): void => {
    const mid = rings.map((r) => r.reduce<Vec3>((a, p) => [a[0] + p[0] / r.length, a[1] + p[1] / r.length, a[2] + p[2] / r.length], [0, 0, 0]));
    for (let i = 0; i + 1 < rings.length; i++) {
      const a = rings[i]!, b = rings[i + 1]!, m: Vec3 = [(mid[i]![0] + mid[i + 1]![0]) / 2, (mid[i]![1] + mid[i + 1]![1]) / 2, (mid[i]![2] + mid[i + 1]![2]) / 2];
      for (let k = 0; k < a.length; k++) {
        const k1 = (k + 1) % a.length;
        const out = sub([(a[k]![0] + b[k1]![0]) / 2, (a[k]![1] + b[k1]![1]) / 2, (a[k]![2] + b[k1]![2]) / 2], m);
        tri(a[k]!, a[k1]!, b[k]!, out, shade(i, k));
        tri(a[k1]!, b[k1]!, b[k]!, out, shade(i, k));
      }
    }
    for (const end of [0, rings.length - 1]) {
      const r = rings[end]!;
      const x = end === 0 ? -1 : 1;
      for (let k = 0; k < r.length; k++) tri(mid[end]!, r[k]!, r[(k + 1) % r.length]!, [x, 0, 0], shade(-1, k));
    }
  };
  if (kind === 'stone') {
    // 一个球被十来个平面切出棱角
    const cuts = Array.from({ length: 11 }, () => {
      const th = rnd() * 6.283, y = rnd() * 2 - 1, r = Math.sqrt(1 - y * y);
      return { n: [Math.cos(th) * r, y, Math.sin(th) * r] as Vec3, d: 0.5 + rnd() * 0.35 };
    });
    const sq: Vec3 = [1, 0.55 + rnd() * 0.3, 0.65 + rnd() * 0.3];
    const at = (u: number, w: number): Vec3 => {
      const th = u * 6.28318, ph = (w - 0.5) * Math.PI;
      const d: Vec3 = [Math.cos(ph) * Math.cos(th), Math.sin(ph), Math.cos(ph) * Math.sin(th)];
      let r = 0.8;
      for (const c of cuts) {
        const k = d[0] * c.n[0] + d[1] * c.n[1] + d[2] * c.n[2];
        if (k > 0.05) r = Math.min(r, c.d / k);
      }
      return [d[0] * r * sq[0], d[1] * r * sq[1], d[2] * r * sq[2]];
    };
    const nu = 12, nv = 7;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = at(i / nu, j / nv), b = at((i + 1) / nu, j / nv), c = at(i / nu, (j + 1) / nv), d = at((i + 1) / nu, (j + 1) / nv);
      const shade = 0.8 + rnd() * 0.35;
      if (j > 0) tri(a, b, c, a, shade);
      if (j < nv - 1) tri(b, d, c, d, shade);
    }
  } else if (kind === 'wood') {
    // 劈开的木条：扁的截面，两头参差的茬
    const seg = 7;
    const wide = 0.09 + rnd() * 0.08, thin = 0.035 + rnd() * 0.035;
    const ang = Array.from({ length: seg }, (_, k) => ((k + rnd() * 0.6) / seg) * 6.283);
    const ends = [0, 1].map(() => ang.map(() => rnd() ** 1.3 * 0.38));
    const bend = (rnd() - 0.5) * 0.12;
    const ring = (x: number, k: number, off?: number[], sign = 1): Vec3[] => ang.map((a, i) => {
      const xx = x - sign * (off?.[i] ?? 0);
      return [xx, Math.sin(a) * thin * k + bend * xx * xx * 4, Math.cos(a) * wide * k];
    });
    tube([ring(-0.5, 0.8, ends[0], -1), ring(-0.08, 1), ring(0.06, 0.97), ring(0.5, 0.72, ends[1], 1)], (r) => (r < 0 ? 1.9 : 0.65 + rnd() * 0.6));
  } else if (kind === 'metal') {
    // 撕开的铁片：薄、卷着边（两面都有）
    const nx = 4, nz = 3;
    const grid: Vec3[][] = [];
    const curl = 0.25 + rnd() * 0.5, tw = (rnd() - 0.5) * 0.8;
    for (let j = 0; j <= nz; j++) {
      grid.push([]);
      for (let i = 0; i <= nx; i++) {
        const u = i / nx - 0.5, w = j / nz - 0.5;
        const edge = i === 0 || i === nx || j === 0 || j === nz ? 1 : 0;
        grid[j]!.push([u + edge * (rnd() - 0.5) * 0.16, curl * u * u + tw * u * w + (rnd() - 0.5) * 0.025, w * 0.6 + edge * (rnd() - 0.5) * 0.14]);
      }
    }
    for (const side of [1, -1]) for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const lift = (p: Vec3): Vec3 => [p[0], p[1] + side * 0.012, p[2]];
      const a = lift(grid[j]![i]!), b = lift(grid[j]![i + 1]!), c = lift(grid[j + 1]![i]!), d = lift(grid[j + 1]![i + 1]!);
      const shade = 0.75 + rnd() * 0.4;
      tri(a, b, c, [0, side, 0], shade);
      tri(b, d, c, [0, side, 0], shade);
    }
  } else {
    // 一截骨头：一头鼓、一头断
    const seg = 7;
    const prof: [number, number][] = [[-0.5, 0.03], [-0.47, 0.085], [-0.4, 0.1], [-0.31, 0.06], [-0.1, 0.045], [0.2, 0.045], [0.38, 0.055]];
    const bend = (rnd() - 0.5) * 0.25;
    const rings = prof.map(([x, r], i) => Array.from({ length: seg }, (_, k): Vec3 => {
      const a = (k / seg) * 6.283;
      const fork = i > 0 && i < 3 ? 1 + 0.45 * Math.abs(Math.cos(a)) : 1;
      return [x, Math.sin(a) * r + bend * x * x, Math.cos(a) * r * fork];
    }));
    rings.push(Array.from({ length: seg }, (_, k): Vec3 => [0.34 + rnd() * 0.16, Math.sin((k / seg) * 6.283) * 0.04 + bend * 0.2, Math.cos((k / seg) * 6.283) * 0.04]));
    tube(rings, (r) => (r < 0 ? 0.45 : 0.8 + rnd() * 0.25));
  }
  // 居中，长边缩放到 1 米；法线按面算
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) {
    min[i % 3] = Math.min(min[i % 3]!, pos[i]!);
    max[i % 3] = Math.max(max[i % 3]!, pos[i]!);
  }
  const k = 1 / Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const positions = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i++) positions[i] = (pos[i]! - (min[i % 3]! + max[i % 3]!) / 2) * k;
  const normals = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 9) {
    const p = (o: number): Vec3 => [positions[i + o]!, positions[i + o + 1]!, positions[i + o + 2]!];
    const n = cross(sub(p(3), p(0)), sub(p(6), p(0)));
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (let v = 0; v < 9; v++) normals[i + v] = l > 1e-9 ? n[v % 3]! / l : v % 3 === 1 ? 1 : 0;
  }
  const count = pos.length / 3;
  const hx = ((max[0] - min[0]) / 2) * k, hy = ((max[1] - min[1]) / 2) * k, hz = ((max[2] - min[2]) / 2) * k;
  return {
    name: `debris-${kind}-${variant}`,
    positions, normals, colors: new Float32Array(col),
    indices: Uint32Array.from({ length: count }, (_, i) => i),
    submeshes: [{ start: 0, count, material: 0 }],
    bounds: { min: [-hx, -hy, -hz], max: [hx, hy, hz] },
  };
}
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
