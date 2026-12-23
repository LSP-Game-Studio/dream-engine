// 一片布：大袖、披风、飘带、旗。COLS × ROWS 个质点连成网，有的钉在骨头上，其余的受重力、风、碰撞；
// 风按布面的朝向吃力（迎风鼓起来，顺风飘成一条），所以大袖会兜风，飘带会打着波往后飞。
// 每帧 step 一次，再用 bones() 取每个质点"静止 → 现在"的矩阵：布的网格（clothMesh）就按普通的蒙皮网格画，质点当骨头。
//
// 用法：
//   const cloth = new Cloth({ cols: 2, rows: 14, rest, joint: (c, r) => (r === 0 ? 腰的关节 : -1) });
//   const mesh = clothMesh(cloth, { split: 2 });          // 传给 createMesh + addSkinned（关节数 = cloth.count）
//   每帧：cloth.step(dt, 世界坐标的蒙皮矩阵, 风); inst.setPalette(cloth.bones());
//
// 模拟在传进来的矩阵那个空间里做。人飞得很快（几十米一秒）时别给真的世界坐标——布会被拉成一根直线；
// 让人在一个"慢一些"的空间里走（同样的方向，速度压到十米以内），风也按那个速度给。
// 确定性：没有随机数、没有时间源，同样的输入得到同样的结果。纯数学，不碰 DOM / GPU。
import type { MeshData, Vec3 } from '@dream/format';
import { cross, matTransformPoint, normalize } from './math';

/** 挡布的胶囊：两头跟着骨头走。a、b 是关节号，ra、rb 是静止姿势下（模型空间）的位置 */
export interface ClothCapsule {
  a: number;
  b: number;
  ra: Vec3;
  rb: Vec3;
  radius: number;
}
export interface ClothOptions {
  cols: number;
  rows: number;
  /** 每个质点在静止姿势下（模型空间）的位置，按行排：第 r 行第 c 列 = (r × cols + c) × 3 */
  rest: Float32Array;
  /** 钉在哪个关节上（−1 = 不钉） */
  joint: (col: number, row: number) => number;
  /** 不钉的质点轻轻往"跟着这个关节走"的样子靠：关节号和劲（每秒²；0 = 不靠）。衣料自己有点形 */
  follow?: (col: number, row: number) => readonly [joint: number, strength: number];
  capsules?: readonly ClothCapsule[];
  /** 重力（米/秒²，缺省 9.8）；纱、绸给小一些 */
  gravity?: number;
  /** 迎风面吃多大的力、顺着布面的摩擦、空气里散掉的速度（每秒） */
  lift?: number;
  drag?: number;
  damping?: number;
  /** 最多能挤到几成长（缺省 0.6：起褶子）、隔一个的（防来回折，缺省 0.86） */
  crush?: number;
  fold?: number;
  /** 斜着的也连（缺省要；两列的飘带也要，不然会扭成麻花） */
  shear?: boolean;
  /** 迭代几次（缺省 4） */
  iterations?: number;
}
const STEP = 1 / 120;

export class Cloth {
  readonly cols: number;
  readonly rows: number;
  readonly count: number;
  readonly rest: Float32Array;
  private readonly x: Float32Array;
  private readonly prev: Float32Array;
  private readonly from: Float32Array;
  private readonly to: Float32Array;
  private readonly pin: Int16Array;
  private readonly soft: Float32Array;
  private readonly softJoint: Int16Array;
  /** 每条线 [i, j]，长、下限 */
  private readonly pairs: Uint16Array;
  private readonly lengths: Float32Array;
  private readonly normals: Float32Array;
  private readonly rest0: Float32Array;
  private readonly out: Float32Array;
  private readonly reach: Float32Array;
  private readonly caps: readonly ClothCapsule[];
  private readonly capNow: Float32Array;
  private readonly capWas: Float32Array;
  private started = false;
  private carry = 0;
  private time = 0;

  constructor(private readonly o: ClothOptions) {
    const { cols, rows, rest } = o, n = (this.count = cols * rows);
    this.cols = cols;
    this.rows = rows;
    this.rest = rest;
    this.x = new Float32Array(rest);
    this.prev = new Float32Array(rest);
    this.from = new Float32Array(rest);
    this.to = new Float32Array(rest);
    this.normals = new Float32Array(n * 3);
    this.out = new Float32Array(n * 16);
    this.pin = new Int16Array(n);
    this.soft = new Float32Array(n);
    this.softJoint = new Int16Array(n).fill(-1);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const m = r * cols + c;
      this.pin[m] = o.joint(c, r);
      const f = o.follow?.(c, r);
      if (f) {
        this.softJoint[m] = f[0];
        this.soft[m] = f[1];
      }
    }
    const pairs: number[] = [], lengths: number[] = [], crush = o.crush ?? 0.6, fold = o.fold ?? 0.86;
    const link = (a: number, b: number, min: number): void => {
      if (this.pin[a]! >= 0 && this.pin[b]! >= 0) return;
      const l = Math.hypot(rest[a * 3]! - rest[b * 3]!, rest[a * 3 + 1]! - rest[b * 3 + 1]!, rest[a * 3 + 2]! - rest[b * 3 + 2]!);
      pairs.push(a, b);
      lengths.push(l, l * min);
    };
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const m = r * cols + c;
      if (r + 1 < rows) link(m, m + cols, crush);
      if (c + 1 < cols) link(m, m + 1, crush);
      if (o.shear !== false && r + 1 < rows && c + 1 < cols) {
        link(m, m + cols + 1, crush * 0.9);
        link(m + 1, m + cols, crush * 0.9);
      }
      if (r + 2 < rows) link(m, m + cols * 2, fold);
      if (c + 2 < cols) link(m, m + 2, fold * 0.8);
    }
    this.pairs = new Uint16Array(pairs);
    this.lengths = new Float32Array(lengths);
    // 静止时就贴着身体的地方，碰撞的半径不超过那时候的距离：站着不会被自己的身体顶开
    this.caps = o.capsules ?? [];
    this.capNow = new Float32Array(this.caps.length * 6);
    this.capWas = new Float32Array(this.caps.length * 6);
    this.reach = new Float32Array(n * this.caps.length);
    this.caps.forEach((cap, k) => {
      for (let m = 0; m < n; m++) this.reach[m * this.caps.length + k] = Math.max(0, Math.min(cap.radius, away(rest, m * 3, cap.ra[0], cap.ra[1], cap.ra[2], cap.rb[0], cap.rb[1], cap.rb[2]) - 0.003));
    });
    this.rest0 = new Float32Array(n * 9);
    for (let m = 0; m < n; m++) this.frame(rest, m, this.rest0, m * 9);
  }

  private frame(x: Float32Array, m: number, out: Float32Array, o: number): void {
    const { cols, rows } = this, c = m % cols, r = (m - c) / cols;
    const a = (r * cols + Math.min(cols - 1, c + 1)) * 3, b = (r * cols + Math.max(0, c - 1)) * 3;
    const d = (Math.min(rows - 1, r + 1) * cols + c) * 3, e = (Math.max(0, r - 1) * cols + c) * 3;
    const w = normalize([x[d]! - x[e]!, x[d + 1]! - x[e + 1]!, x[d + 2]! - x[e + 2]!]);
    const n = normalize(cross([x[a]! - x[b]!, x[a + 1]! - x[b + 1]!, x[a + 2]! - x[b + 2]!], w), [0, 0, 1]);
    const u = cross(w, n);
    out.set(u, o);
    out.set(w, o + 3);
    out.set(n, o + 6);
  }

  private goals(palette: ArrayLike<number>, out: Float32Array): void {
    const { rest, pin, softJoint } = this;
    for (let m = 0; m < this.count; m++) {
      const j = pin[m]! >= 0 ? pin[m]! : softJoint[m]!;
      if (j < 0) continue;
      const p = matTransformPoint(palette, j * 16, [rest[m * 3]!, rest[m * 3 + 1]!, rest[m * 3 + 2]!]);
      out[m * 3] = p[0];
      out[m * 3 + 1] = p[1];
      out[m * 3 + 2] = p[2];
    }
    this.caps.forEach((c, k) => {
      this.capNow.set(matTransformPoint(palette, c.a * 16, c.ra), k * 6);
      this.capNow.set(matTransformPoint(palette, c.b * 16, c.rb), k * 6 + 3);
    });
  }

  /** 直接摆成静止的样子跟着骨头，速度清零（传送之后） */
  reset(palette: ArrayLike<number>): void {
    this.goals(palette, this.to);
    let anchor = 0;
    for (let m = 0; m < this.count; m++) if (this.pin[m]! >= 0) anchor = this.pin[m]!;
    for (let m = 0; m < this.count; m++) {
      const j = this.pin[m]! >= 0 ? this.pin[m]! : this.softJoint[m]! >= 0 ? this.softJoint[m]! : anchor;
      this.x.set(matTransformPoint(palette, j * 16, [this.rest[m * 3]!, this.rest[m * 3 + 1]!, this.rest[m * 3 + 2]!]), m * 3);
    }
    this.prev.set(this.x);
    this.from.set(this.to);
    this.capWas.set(this.capNow);
    this.carry = 0;
    this.started = true;
  }

  /**
   * 走一步。palette：蒙皮矩阵（静止 → 现在，每个关节 16 个数）；wind：这个空间里空气往哪流、多快（米/秒）；
   * gust：风里的乱流有几成（缺省 0.25），布面上的波就是它推出来的
   */
  step(dt: number, palette: ArrayLike<number>, wind: Readonly<Vec3> = [0, 0, 0], gust = 0.25): void {
    if (!this.started) this.reset(palette);
    this.from.set(this.to);
    this.capWas.set(this.capNow);
    this.goals(palette, this.to);
    for (let m = 0; m < this.count; m++) if (this.pin[m]! >= 0) {
      if (Math.hypot(this.to[m * 3]! - this.from[m * 3]!, this.to[m * 3 + 1]! - this.from[m * 3 + 1]!, this.to[m * 3 + 2]! - this.from[m * 3 + 2]!) > 1.2) return this.reset(palette);
      break;
    }
    const total = Math.min(dt, 0.1) + this.carry, steps = Math.floor(total / STEP + 1e-6);
    this.carry = Math.max(0, total - steps * STEP);
    for (let s = 0; s < steps; s++) this.sub((s + 1) / steps, wind, gust);
  }

  private sub(t: number, wind: Readonly<Vec3>, gust: number): void {
    const { x, prev, from, to, pin, soft, softJoint, normals, o, cols, rows, count } = this;
    this.time += STEP;
    const T = this.time, g = o.gravity ?? 9.8, lift = o.lift ?? 2.2, drag = o.drag ?? 0.5, keep = Math.exp(-(o.damping ?? 0.6) * STEP), top = cols;
    // 布面的朝向
    for (let m = 0; m < count; m++) {
      const c = m % cols, r = (m - c) / cols;
      const a = (r * cols + Math.min(cols - 1, c + 1)) * 3, b = (r * cols + Math.max(0, c - 1)) * 3, d = (Math.min(rows - 1, r + 1) * cols + c) * 3, e = (Math.max(0, r - 1) * cols + c) * 3;
      const ux = x[a]! - x[b]!, uy = x[a + 1]! - x[b + 1]!, uz = x[a + 2]! - x[b + 2]!, wx = x[d]! - x[e]!, wy = x[d + 1]! - x[e + 1]!, wz = x[d + 2]! - x[e + 2]!;
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
      normals[m * 3] = nx / l;
      normals[m * 3 + 1] = ny / l;
      normals[m * 3 + 2] = nz / l;
    }
    const strength = Math.hypot(wind[0], wind[1], wind[2]);
    for (let m = 0; m < count; m++) {
      const k = m * 3;
      if (pin[m]! >= 0) {
        for (let a = 0; a < 3; a++) {
          prev[k + a] = x[k + a]!;
          x[k + a] = from[k + a]! + (to[k + a]! - from[k + a]!) * t;
        }
        continue;
      }
      let vx = ((x[k]! - prev[k]!) / STEP) * keep, vy = ((x[k + 1]! - prev[k + 1]!) / STEP) * keep, vz = ((x[k + 2]! - prev[k + 2]!) / STEP) * keep;
      // 乱流：顺着布往下跑的波，几个频率叠着
      const r = (m - (m % top)) / top, c = m % top;
      const wob = strength * gust * (Math.sin(T * 9.1 - r * 0.95 + c * 0.6) + 0.6 * Math.sin(T * 15.7 - r * 1.7 - c * 1.1 + 1.3) + 0.35 * Math.sin(T * 4.3 + c * 0.4));
      const nx = normals[k]!, ny = normals[k + 1]!, nz = normals[k + 2]!;
      const ax = wind[0] - vx, ay = wind[1] - vy, az = wind[2] - vz, into = ax * nx + ay * ny + az * nz + wob;
      // 迎风的力和速度差成正比、有上限：风再大也不会一步把布推飞
      const push = Math.max(-60, Math.min(60, into * lift));
      const kf = 1 - Math.exp(-drag * STEP);
      vx += push * nx * STEP * 2 + ax * kf;
      vy += push * ny * STEP * 2 + ay * kf - g * STEP;
      vz += push * nz * STEP * 2 + az * kf;
      if (softJoint[m]! >= 0) {
        const f = soft[m]! * STEP;
        vx += (from[k]! + (to[k]! - from[k]!) * t - x[k]!) * f;
        vy += (from[k + 1]! + (to[k + 1]! - from[k + 1]!) * t - x[k + 1]!) * f;
        vz += (from[k + 2]! + (to[k + 2]! - from[k + 2]!) * t - x[k + 2]!) * f;
      }
      const l = Math.hypot(vx, vy, vz), lim = l > 30 ? 30 / l : 1;
      prev[k] = x[k]!;
      prev[k + 1] = x[k + 1]!;
      prev[k + 2] = x[k + 2]!;
      x[k] = x[k]! + vx * lim * STEP;
      x[k + 1] = x[k + 1]! + vy * lim * STEP;
      x[k + 2] = x[k + 2]! + vz * lim * STEP;
    }
    const { pairs, lengths, caps } = this, its = o.iterations ?? 4;
    for (let it = 0; it < its; it++) {
      for (let e = 0; e < pairs.length; e += 2) {
        const i = pairs[e]!, j = pairs[e + 1]!, a = i * 3, b = j * 3;
        const dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!, l = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const full = lengths[e]!, least = lengths[e + 1]!, want = l > full ? full : l < least ? least : l;
        if (want === l || l < 1e-7) continue;
        const wi = pin[i]! >= 0 ? 0 : 1, wj = pin[j]! >= 0 ? 0 : 1, k = (l - want) / l / (wi + wj);
        x[a] = x[a]! + dx * k * wi;
        x[a + 1] = x[a + 1]! + dy * k * wi;
        x[a + 2] = x[a + 2]! + dz * k * wi;
        x[b] = x[b]! - dx * k * wj;
        x[b + 1] = x[b + 1]! - dy * k * wj;
        x[b + 2] = x[b + 2]! - dz * k * wj;
      }
      for (let q = 0; q < caps.length; q++) {
        const w = this.capWas, v = this.capNow, at = q * 6, L = (i: number): number => w[at + i]! + (v[at + i]! - w[at + i]!) * t;
        const px = L(0), py = L(1), pz = L(2), ex = L(3) - px, ey = L(4) - py, ez = L(5) - pz, ee = ex * ex + ey * ey + ez * ez || 1;
        for (let m = 0; m < count; m++) {
          const R = this.reach[m * caps.length + q]!;
          if (pin[m]! >= 0 || R <= 0) continue;
          const k = m * 3, sx = x[k]! - px, sy = x[k + 1]! - py, sz = x[k + 2]! - pz, u = Math.min(1, Math.max(0, (sx * ex + sy * ey + sz * ez) / ee));
          const hx = sx - ex * u, hy = sy - ey * u, hz = sz - ez * u, d2 = hx * hx + hy * hy + hz * hz;
          if (d2 >= R * R || d2 < 1e-10) continue;
          const f = R / Math.sqrt(d2) - 1;
          x[k] = x[k]! + hx * f;
          x[k + 1] = x[k + 1]! + hy * f;
          x[k + 2] = x[k + 2]! + hz * f;
        }
      }
    }
  }

  /** 每个质点"静止 → 现在"的矩阵（和 step 的 palette 同一个空间），列主序，count 个 */
  bones(out: Float32Array = this.out, offset = 0): Float32Array {
    const F = new Float32Array(9), R0 = this.rest0;
    for (let m = 0; m < this.count; m++) {
      this.frame(this.x, m, F, 0);
      const o = offset + m * 16;
      for (let c = 0; c < 3; c++) {
        for (let r = 0; r < 3; r++) out[o + c * 4 + r] = F[r]! * R0[m * 9 + c]! + F[3 + r]! * R0[m * 9 + 3 + c]! + F[6 + r]! * R0[m * 9 + 6 + c]!;
        out[o + c * 4 + 3] = 0;
      }
      for (let r = 0; r < 3; r++) out[o + 12 + r] = this.x[m * 3 + r]! - out[o + r]! * this.rest[m * 3]! - out[o + 4 + r]! * this.rest[m * 3 + 1]! - out[o + 8 + r]! * this.rest[m * 3 + 2]!;
      out[o + 15] = 1;
    }
    return out;
  }

  /** 第 m 个质点现在在哪 */
  node(m: number): Vec3 {
    return [this.x[m * 3]!, this.x[m * 3 + 1]!, this.x[m * 3 + 2]!];
  }
}
function away(p: Float32Array, i: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const ex = bx - ax, ey = by - ay, ez = bz - az, sx = p[i]! - ax, sy = p[i + 1]! - ay, sz = p[i + 2]! - az, u = Math.min(1, Math.max(0, (sx * ex + sy * ey + sz * ez) / (ex * ex + ey * ey + ez * ez || 1)));
  return Math.hypot(sx - ex * u, sy - ey * u, sz - ez * u);
}

export interface ClothMeshOptions {
  name?: string;
  /** 每两个质点之间再细分几格（缺省 3）：褶子圆不圆 */
  split?: number;
  /** 顶点颜色（线性），u、v 从 0 到 1（v = 0 是第一行） */
  color?: (u: number, v: number) => readonly [number, number, number];
  /** 贴图坐标每单位多少米（缺省 1） */
  metres?: number;
}
/** 布的网格：静止时的样子，每个顶点挂在周围四个质点上（关节号 = 质点号 + base）。两面都要看得见的话材质开 doubleSided */
export function clothMesh(cloth: Pick<Cloth, 'cols' | 'rows' | 'rest'>, o: ClothMeshOptions = {}, base = 0): MeshData {
  const { cols, rows, rest } = cloth, split = o.split ?? 3, nx = (cols - 1) * split + 1, ny = (rows - 1) * split + 1, n = nx * ny;
  const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), uvs = new Float32Array(n * 2), colors = new Float32Array(n * 4).fill(1), joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4), indices = new Uint32Array((nx - 1) * (ny - 1) * 6);
  const at = (c: number, r: number, a: number): number => rest[(r * cols + c) * 3 + a]!;
  const soft = (t: number): number => t;
  for (let j = 0, v = 0; j < ny; j++) for (let i = 0; i < nx; i++, v++) {
    const c = Math.min(cols - 2, Math.floor(i / split)), r = Math.min(rows - 2, Math.floor(j / split)), u = soft(i / split - c), w = soft(j / split - r);
    const W = [(1 - u) * (1 - w), u * (1 - w), (1 - u) * w, u * w], N = [r * cols + c, r * cols + c + 1, (r + 1) * cols + c, (r + 1) * cols + c + 1];
    for (let a = 0; a < 3; a++) positions[v * 3 + a] = at(c, r, a) * W[0]! + at(c + 1, r, a) * W[1]! + at(c, r + 1, a) * W[2]! + at(c + 1, r + 1, a) * W[3]!;
    for (let q = 0; q < 4; q++) {
      joints[v * 4 + q] = base + N[q]!;
      weights[v * 4 + q] = W[q]!;
    }
    const e1: Vec3 = [at(c + 1, r, 0) - at(c, r, 0) + at(c + 1, r + 1, 0) - at(c, r + 1, 0), at(c + 1, r, 1) - at(c, r, 1) + at(c + 1, r + 1, 1) - at(c, r + 1, 1), at(c + 1, r, 2) - at(c, r, 2) + at(c + 1, r + 1, 2) - at(c, r + 1, 2)];
    const e2: Vec3 = [at(c, r + 1, 0) - at(c, r, 0) + at(c + 1, r + 1, 0) - at(c + 1, r, 0), at(c, r + 1, 1) - at(c, r, 1) + at(c + 1, r + 1, 1) - at(c + 1, r, 1), at(c, r + 1, 2) - at(c, r, 2) + at(c + 1, r + 1, 2) - at(c + 1, r, 2)];
    normals.set(normalize(cross(e1, e2), [0, 0, 1]), v * 3);
    const U = i / (nx - 1), V = j / (ny - 1), m = o.metres ?? 1;
    uvs[v * 2] = (U * Math.hypot(at(cols - 1, rows - 1, 0) - at(0, rows - 1, 0), at(cols - 1, rows - 1, 1) - at(0, rows - 1, 1), at(cols - 1, rows - 1, 2) - at(0, rows - 1, 2))) / m;
    uvs[v * 2 + 1] = (V * Math.hypot(at(0, rows - 1, 0) - at(0, 0, 0), at(0, rows - 1, 1) - at(0, 0, 1), at(0, rows - 1, 2) - at(0, 0, 2))) / m;
    if (o.color) colors.set(o.color(U, V), v * 4);
  }
  // 平滑的法线：同一处折角两边平均
  const acc = new Float32Array(n * 3);
  for (let j = 0, q = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    indices.set([a, c, b, b, c, d], q);
    q += 6;
    for (const v of [a, b, c, d]) for (let k = 0; k < 3; k++) acc[v * 3 + k] = acc[v * 3 + k]! + (normals[a * 3 + k]! + normals[d * 3 + k]!) * 0.5;
  }
  for (let v = 0; v < n; v++) normals.set(normalize([acc[v * 3]!, acc[v * 3 + 1]!, acc[v * 3 + 2]!], [normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!]), v * 3);
  // 三角形的正面对上法线
  {
    const p = (v: number): Vec3 => [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!], k = Math.floor(indices.length / 12) * 6, a = p(indices[k]!), b = p(indices[k + 1]!), c = p(indices[k + 2]!);
    const f = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]), v = indices[k]! * 3;
    if (f[0] * normals[v]! + f[1] * normals[v + 1]! + f[2] * normals[v + 2]! < 0) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2]!, indices[i + 1]!];
  }
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < n; v++) for (let a = 0; a < 3; a++) {
    min[a] = Math.min(min[a]!, positions[v * 3 + a]!);
    max[a] = Math.max(max[a]!, positions[v * 3 + a]!);
  }
  return { name: o.name ?? 'cloth', positions, normals, uvs, colors, joints, weights, indices, submeshes: [{ start: 0, count: indices.length, material: 0 }], bounds: { min, max } };
}
