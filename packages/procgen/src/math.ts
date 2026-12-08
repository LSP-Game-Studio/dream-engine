// 生成器内部用的最小向量 / 矩阵工具。不追求通用，只求确定性和零依赖。
// 约定与 format 一致：右手系，Y 向上，单位米。矩阵是列主序 4×4（只用仿射部分）。

export type V2 = [number, number];
export type V3 = [number, number, number];
/** 线性空间 RGB，0..1 */
export type Col = [number, number, number];
export type Mat4 = Float64Array;

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export function norm(a: V3): V3 {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
}
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerp3 = (a: V3, b: V3, t: number): V3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 任取一个与 n 垂直的单位向量 */
export function perp(n: V3): V3 {
  const a: V3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return norm(cross(a, n));
}

export function mat4Identity(): Mat4 {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function mat4Translate(x: number, y: number, z: number): Mat4 {
  const m = mat4Identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

export function mat4Scale(x: number, y: number, z: number): Mat4 {
  const m = mat4Identity();
  m[0] = x;
  m[5] = y;
  m[10] = z;
  return m;
}

export function mat4RotX(a: number): Mat4 {
  const m = mat4Identity();
  const c = Math.cos(a);
  const s = Math.sin(a);
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

export function mat4RotY(a: number): Mat4 {
  const m = mat4Identity();
  const c = Math.cos(a);
  const s = Math.sin(a);
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

export function mat4RotZ(a: number): Mat4 {
  const m = mat4Identity();
  const c = Math.cos(a);
  const s = Math.sin(a);
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}

/** a × b（先应用 b，再应用 a） */
export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      o[c * 4 + r] = s;
    }
  }
  return o;
}

/** 依次相乘：compose(A, B, C) = A·B·C（最右边的最先作用于点） */
export function compose(...ms: Mat4[]): Mat4 {
  let m = mat4Identity();
  for (const x of ms) m = mat4Mul(m, x);
  return m;
}

/** 以 from→to 为 +Y 轴、原点在 from 的坐标系（把沿 +Y 造的零件摆到任意方向用） */
export function mat4AlongY(from: V3, to: V3, up?: V3): Mat4 {
  const y = norm(sub(to, from));
  let x: V3;
  if (up && Math.abs(dot(norm(up), y)) < 0.999) x = norm(cross(y, up));
  else x = perp(y);
  const z = cross(x, y);
  const m = mat4Identity();
  m[0] = x[0];
  m[1] = x[1];
  m[2] = x[2];
  m[4] = y[0];
  m[5] = y[1];
  m[6] = y[2];
  m[8] = z[0];
  m[9] = z[1];
  m[10] = z[2];
  m[12] = from[0];
  m[13] = from[1];
  m[14] = from[2];
  return m;
}

export function xformPoint(m: Mat4, p: V3): V3 {
  return [
    m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
    m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
    m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
  ];
}

export function xformDir(m: Mat4, p: V3): V3 {
  return [
    m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2],
    m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2],
    m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2],
  ];
}

/** 左上 3×3 的行列式；为负说明是镜像，三角形绕序要翻转 */
export function mat4Det3(m: Mat4): number {
  return (
    m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
    m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
    m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!)
  );
}

/** 整数哈希 → [0,1)。给"按位置抖动"用：同一位置永远得到同一个值，所以重合的顶点不会被扯开 */
export function hash3(x: number, y: number, z: number, seed: number): number {
  let h = (seed | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (x | 0), 0x85ebca6b);
  h = (h << 13) | (h >>> 19);
  h = Math.imul(h ^ (y | 0), 0xc2b2ae35);
  h = (h << 13) | (h >>> 19);
  h = Math.imul(h ^ (z | 0), 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 三维值噪声，输出 [-1, 1]，三次平滑插值 */
export function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fy = y - yi;
  const fz = z - zi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const h = (i: number, j: number, k: number): number => hash3(xi + i, yi + j, zi + k, seed);
  const x00 = lerp(h(0, 0, 0), h(1, 0, 0), ux);
  const x10 = lerp(h(0, 1, 0), h(1, 1, 0), ux);
  const x01 = lerp(h(0, 0, 1), h(1, 0, 1), ux);
  const x11 = lerp(h(0, 1, 1), h(1, 1, 1), ux);
  return lerp(lerp(x00, x10, uy), lerp(x01, x11, uy), uz) * 2 - 1;
}

/** 分形噪声（几个倍频相加），输出大致在 [-1, 1] */
export function fbm3(x: number, y: number, z: number, seed: number, octaves = 3): number {
  let amp = 0.5;
  let f = 1;
  let sum = 0;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise3(x * f, y * f, z * f, seed + i * 131) * amp;
    total += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / total;
}

/**
 * 点 (x, z) 是否在多边形里（奇偶规则）；tolerance > 0 时贴边容差内也算在里面。
 * 原来在 kit/types.ts（建筑套件的类型文件），套件没搬过来，地面的画法要用，挪到这里
 */
export function pointInPolygon(x: number, z: number, poly: readonly V2[], tolerance = 0): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    if (tolerance > 0) {
      const dx = xj - xi;
      const dz = zj - zi;
      const t = Math.max(0, Math.min(1, ((x - xi) * dx + (z - zi) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - (xi + dx * t), z - (zi + dz * t)) <= tolerance) return true;
    }
  }
  return inside;
}
