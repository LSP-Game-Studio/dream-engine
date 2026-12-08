// 小型向量 / 四元数 / 矩阵工具。零依赖。
// 约定：右手系，四元数 [x, y, z, w]，矩阵 4×4 列主序（与 format、WebGPU 一致）。
// 元组版函数（返回新数组）给烘焙期用；带偏移量的 Float32Array 版给运行期用，不分配内存。

import type { Quat, Vec3 } from '@dream/format';

export type { Quat, Vec3 };

export const DEG = Math.PI / 180;

// ───────────────────────── Vec3 ─────────────────────────

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

/** a + b·s */
export function addScaled(a: Vec3, b: Vec3, s: number): Vec3 {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** 归一化；零向量返回 fallback（缺省 +Y） */
export function normalize(a: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (l < 1e-9) return [fallback[0], fallback[1], fallback[2]];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** 去掉 v 在单位向量 n 上的分量并归一化；退化时找一个任意垂直方向 */
export function perpendicular(v: Vec3, n: Vec3): Vec3 {
  const d = dot(v, n);
  const p: Vec3 = [v[0] - n[0] * d, v[1] - n[1] * d, v[2] - n[2] * d];
  const l = length(p);
  if (l > 1e-6) return [p[0] / l, p[1] / l, p[2] / l];
  return anyPerpendicular(n);
}

export function anyPerpendicular(n: Vec3): Vec3 {
  const a: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return normalize(cross(n, a));
}

// ───────────────────────── Quat ─────────────────────────

export function qIdentity(): Quat {
  return [0, 0, 0, 1];
}

/** a∘b：先转 b，再转 a */
export function qMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qConj(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function qNormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  if (l < 1e-12) return [0, 0, 0, 1];
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function qDot(a: Quat, b: Quat): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

export function qAxisAngle(axis: Vec3, rad: number): Quat {
  const n = normalize(axis);
  const s = Math.sin(rad / 2);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(rad / 2)];
}

export function qRotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  // t = 2·q.xyz × v ；v' = v + w·t + q.xyz × t
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

export function qSlerp(a: Quat, b: Quat, t: number): Quat {
  let d = qDot(a, b);
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  if (d < 0) {
    d = -d;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (d > 0.9995) {
    return qNormalize([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ]);
  }
  const th = Math.acos(d);
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}

/** 把单位向量 from 转到 to 的最短弧旋转 */
export function qFromTo(from: Vec3, to: Vec3): Quat {
  const a = normalize(from);
  const b = normalize(to);
  const d = dot(a, b);
  if (d > 1 - 1e-9) return [0, 0, 0, 1];
  if (d < -1 + 1e-9) {
    const p = anyPerpendicular(a);
    return [p[0], p[1], p[2], 0];
  }
  const c = cross(a, b);
  return qNormalize([c[0], c[1], c[2], 1 + d]);
}

/** 由三根正交单位轴（X、Y、Z 轴的像）得到四元数 */
export function qFromBasis(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x[0];
  const m10 = x[1];
  const m20 = x[2];
  const m01 = y[0];
  const m11 = y[1];
  const m21 = y[2];
  const m02 = z[0];
  const m12 = z[1];
  const m22 = z[2];
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
  }
  return qNormalize(q);
}

/** 以 primary 为主轴、secondary 为辅轴构造正交基的四元数（主轴 → X，辅轴的垂直分量 → Y） */
function frameQuat(primary: Vec3, secondary: Vec3): Quat {
  const x = normalize(primary);
  const y = perpendicular(secondary, x);
  const z = cross(x, y);
  return qFromBasis(x, y, z);
}

/**
 * 求旋转 R，使 R·a0 = a1，且 R·b0 尽量贴近 b1（b 只取垂直于 a 的分量）。
 * 用于"骨方向 + 铰链轴"这类两约束的定向。
 */
export function qFromPairs(a0: Vec3, b0: Vec3, a1: Vec3, b1: Vec3): Quat {
  return qNormalize(qMul(frameQuat(a1, b1), qConj(frameQuat(a0, b0))));
}

/** 欧拉角（弧度）：R = Ry(y)·Rx(x)·Rz(z) */
export function qFromYXZ(x: number, y: number, z: number): Quat {
  const qy: Quat = [0, Math.sin(y / 2), 0, Math.cos(y / 2)];
  const qx: Quat = [Math.sin(x / 2), 0, 0, Math.cos(x / 2)];
  const qz: Quat = [0, 0, Math.sin(z / 2), Math.cos(z / 2)];
  return qMul(qy, qMul(qx, qz));
}

/** 旋转角（弧度，0..π） */
export function qAngle(q: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(q[3])));
}

/** 把旋转的角度截到 maxRad 以内 */
export function qClampAngle(q: Quat, maxRad: number): Quat {
  const ang = qAngle(q);
  if (ang <= maxRad) return q;
  return qSlerp([0, 0, 0, 1], q, maxRad / ang);
}

// ───────────────────────── Mat4（Float32Array + 偏移） ─────────────────────────

/** 由平移、旋转、缩放写出 4×4 矩阵 */
export function composeTRS(
  out: Float32Array,
  o: number,
  tx: number,
  ty: number,
  tz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx: number,
  sy: number,
  sz: number,
): void {
  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;
  const xx = qx * x2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;
  out[o] = (1 - (yy + zz)) * sx;
  out[o + 1] = (xy + wz) * sx;
  out[o + 2] = (xz - wy) * sx;
  out[o + 3] = 0;
  out[o + 4] = (xy - wz) * sy;
  out[o + 5] = (1 - (xx + zz)) * sy;
  out[o + 6] = (yz + wx) * sy;
  out[o + 7] = 0;
  out[o + 8] = (xz + wy) * sz;
  out[o + 9] = (yz - wx) * sz;
  out[o + 10] = (1 - (xx + yy)) * sz;
  out[o + 11] = 0;
  out[o + 12] = tx;
  out[o + 13] = ty;
  out[o + 14] = tz;
  out[o + 15] = 1;
}

/** out = a·b（仿射矩阵，最后一行固定 0 0 0 1）。out 不能与 a、b 重叠 */
export function mulAffine(
  out: Float32Array,
  oo: number,
  a: ArrayLike<number>,
  ao: number,
  b: ArrayLike<number>,
  bo: number,
): void {
  const a00 = a[ao]!;
  const a10 = a[ao + 1]!;
  const a20 = a[ao + 2]!;
  const a01 = a[ao + 4]!;
  const a11 = a[ao + 5]!;
  const a21 = a[ao + 6]!;
  const a02 = a[ao + 8]!;
  const a12 = a[ao + 9]!;
  const a22 = a[ao + 10]!;
  const a03 = a[ao + 12]!;
  const a13 = a[ao + 13]!;
  const a23 = a[ao + 14]!;
  for (let c = 0; c < 4; c++) {
    const b0 = b[bo + c * 4]!;
    const b1 = b[bo + c * 4 + 1]!;
    const b2 = b[bo + c * 4 + 2]!;
    const w = c === 3 ? 1 : 0;
    out[oo + c * 4] = a00 * b0 + a01 * b1 + a02 * b2 + a03 * w;
    out[oo + c * 4 + 1] = a10 * b0 + a11 * b1 + a12 * b2 + a13 * w;
    out[oo + c * 4 + 2] = a20 * b0 + a21 * b1 + a22 * b2 + a23 * w;
    out[oo + c * 4 + 3] = w;
  }
}

/** 仿射矩阵求逆（允许非均匀缩放）。out 不能与 m 重叠 */
export function invertAffine(out: Float32Array, oo: number, m: ArrayLike<number>, mo: number): void {
  const a = m[mo]!;
  const b = m[mo + 1]!;
  const c = m[mo + 2]!;
  const d = m[mo + 4]!;
  const e = m[mo + 5]!;
  const f = m[mo + 6]!;
  const g = m[mo + 8]!;
  const h = m[mo + 9]!;
  const i = m[mo + 10]!;
  const tx = m[mo + 12]!;
  const ty = m[mo + 13]!;
  const tz = m[mo + 14]!;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  let det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-20) det = 1e-20;
  const inv = 1 / det;
  const r00 = A * inv;
  const r10 = (c * h - b * i) * inv;
  const r20 = (b * f - c * e) * inv;
  const r01 = B * inv;
  const r11 = (a * i - c * g) * inv;
  const r21 = (c * d - a * f) * inv;
  const r02 = C * inv;
  const r12 = (b * g - a * h) * inv;
  const r22 = (a * e - b * d) * inv;
  out[oo] = r00;
  out[oo + 1] = r10;
  out[oo + 2] = r20;
  out[oo + 3] = 0;
  out[oo + 4] = r01;
  out[oo + 5] = r11;
  out[oo + 6] = r21;
  out[oo + 7] = 0;
  out[oo + 8] = r02;
  out[oo + 9] = r12;
  out[oo + 10] = r22;
  out[oo + 11] = 0;
  out[oo + 12] = -(r00 * tx + r01 * ty + r02 * tz);
  out[oo + 13] = -(r10 * tx + r11 * ty + r12 * tz);
  out[oo + 14] = -(r20 * tx + r21 * ty + r22 * tz);
  out[oo + 15] = 1;
}

/** 矩阵的平移分量 */
export function matPosition(m: ArrayLike<number>, o: number): Vec3 {
  return [m[o + 12]!, m[o + 13]!, m[o + 14]!];
}

/** 用矩阵变换一个点 */
export function matTransformPoint(m: ArrayLike<number>, o: number, p: Vec3): Vec3 {
  return [
    m[o]! * p[0] + m[o + 4]! * p[1] + m[o + 8]! * p[2] + m[o + 12]!,
    m[o + 1]! * p[0] + m[o + 5]! * p[1] + m[o + 9]! * p[2] + m[o + 13]!,
    m[o + 2]! * p[0] + m[o + 6]! * p[1] + m[o + 10]! * p[2] + m[o + 14]!,
  ];
}

/** 用矩阵变换一个方向（不含平移，不归一化） */
export function matTransformDir(m: ArrayLike<number>, o: number, d: Vec3): Vec3 {
  return [
    m[o]! * d[0] + m[o + 4]! * d[1] + m[o + 8]! * d[2],
    m[o + 1]! * d[0] + m[o + 5]! * d[1] + m[o + 9]! * d[2],
    m[o + 2]! * d[0] + m[o + 6]! * d[1] + m[o + 10]! * d[2],
  ];
}

/** 取矩阵的旋转部分（去掉缩放） */
export function matRotation(m: ArrayLike<number>, o: number): Quat {
  const x = normalize([m[o]!, m[o + 1]!, m[o + 2]!], [1, 0, 0]);
  const y = perpendicular([m[o + 4]!, m[o + 5]!, m[o + 6]!], x);
  // z 由 x×y 重建：即使矩阵带镜像，也保证得到纯旋转
  return qFromBasis(x, y, cross(x, y));
}

/** 取矩阵三根轴的长度（缩放） */
export function matScale(m: ArrayLike<number>, o: number): Vec3 {
  return [
    Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!),
    Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!),
    Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!),
  ];
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}
