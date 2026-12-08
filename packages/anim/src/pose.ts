// 运行期姿势：采样、混合、叠加、世界矩阵、蒙皮矩阵、挂点。
// 全部函数写入调用方给的缓冲区，逐帧不分配内存。

import type { ClipData, SkeletonData, Track, Vec3 } from '@dream/format';
import { composeTRS, mulAffine } from './math';
import { findSocket } from './skeleton';

/** 局部姿势：每个关节相对父关节的平移、旋转、缩放 */
export interface Pose {
  /** xyz × 关节数 */
  t: Float32Array;
  /** xyzw × 关节数 */
  r: Float32Array;
  /** xyz × 关节数 */
  s: Float32Array;
}

export function createPose(skeleton: SkeletonData): Pose {
  const n = skeleton.joints.length;
  const pose: Pose = { t: new Float32Array(n * 3), r: new Float32Array(n * 4), s: new Float32Array(n * 3) };
  setRestPose(skeleton, pose);
  return pose;
}

export function setRestPose(skeleton: SkeletonData, out: Pose): Pose {
  const joints = skeleton.joints;
  for (let i = 0; i < joints.length; i++) {
    const rest = joints[i]!.rest;
    out.t[i * 3] = rest.t[0];
    out.t[i * 3 + 1] = rest.t[1];
    out.t[i * 3 + 2] = rest.t[2];
    out.r[i * 4] = rest.r[0];
    out.r[i * 4 + 1] = rest.r[1];
    out.r[i * 4 + 2] = rest.r[2];
    out.r[i * 4 + 3] = rest.r[3];
    out.s[i * 3] = rest.s[0];
    out.s[i * 3 + 1] = rest.s[1];
    out.s[i * 3 + 2] = rest.s[2];
  }
  return out;
}

export function copyPose(src: Pose, out: Pose): Pose {
  out.t.set(src.t);
  out.r.set(src.r);
  out.s.set(src.s);
  return out;
}

/** 循环片段把时间折回 [0, duration)，非循环片段夹到 [0, duration] */
export function wrapClipTime(clip: ClipData, time: number): number {
  const d = clip.duration;
  if (d <= 0) return 0;
  if (clip.loop) {
    const m = time % d;
    return m < 0 ? m + d : m;
  }
  return time < 0 ? 0 : time > d ? d : time;
}

/** 在 times 里找到 time 所在的区间，返回左端下标（0..n-2）；n < 2 时返回 0 */
function findSegment(times: Float32Array, time: number): number {
  const n = times.length;
  if (n < 2) return 0;
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid]! <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function sampleVec3(track: Track, time: number, out: Float32Array, o: number): void {
  const times = track.times;
  const v = track.values;
  const n = times.length;
  if (n === 0) return;
  if (n === 1 || time <= times[0]!) {
    out[o] = v[0]!;
    out[o + 1] = v[1]!;
    out[o + 2] = v[2]!;
    return;
  }
  if (time >= times[n - 1]!) {
    const k = (n - 1) * 3;
    out[o] = v[k]!;
    out[o + 1] = v[k + 1]!;
    out[o + 2] = v[k + 2]!;
    return;
  }
  const i = findSegment(times, time);
  const t0 = times[i]!;
  const t1 = times[i + 1]!;
  const f = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
  const a = i * 3;
  const b = a + 3;
  out[o] = v[a]! + (v[b]! - v[a]!) * f;
  out[o + 1] = v[a + 1]! + (v[b + 1]! - v[a + 1]!) * f;
  out[o + 2] = v[a + 2]! + (v[b + 2]! - v[a + 2]!) * f;
}

function sampleQuat(track: Track, time: number, out: Float32Array, o: number): void {
  const times = track.times;
  const v = track.values;
  const n = times.length;
  if (n === 0) return;
  let a = 0;
  let f = 0;
  if (n === 1 || time <= times[0]!) {
    a = 0;
  } else if (time >= times[n - 1]!) {
    a = (n - 1) * 4;
  } else {
    const i = findSegment(times, time);
    const t0 = times[i]!;
    const t1 = times[i + 1]!;
    f = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
    a = i * 4;
  }
  const ax = v[a]!;
  const ay = v[a + 1]!;
  const az = v[a + 2]!;
  const aw = v[a + 3]!;
  if (f === 0) {
    out[o] = ax;
    out[o + 1] = ay;
    out[o + 2] = az;
    out[o + 3] = aw;
    return;
  }
  // 相邻关键帧很密，归一化线性插值足够
  let bx = v[a + 4]!;
  let by = v[a + 5]!;
  let bz = v[a + 6]!;
  let bw = v[a + 7]!;
  if (ax * bx + ay * by + az * bz + aw * bw < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  const x = ax + (bx - ax) * f;
  const y = ay + (by - ay) * f;
  const z = az + (bz - az) * f;
  const w = aw + (bw - aw) * f;
  // 不用 Math.hypot：四个参数的调用在 V8 里要装箱，这里每帧上万次（M3b 压测：全帧分配的九成）
  const l = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
  out[o] = x / l;
  out[o + 1] = y / l;
  out[o + 2] = z / l;
  out[o + 3] = w / l;
}

/**
 * 在 time（秒，片段时间）采样片段，写入 out。没有轨道的关节取静止姿势。
 * 循环片段自动折回；非循环片段夹在两端。
 */
export function sampleClip(skeleton: SkeletonData, clip: ClipData, time: number, out: Pose): Pose {
  setRestPose(skeleton, out);
  const t = wrapClipTime(clip, time);
  const tracks = clip.tracks;
  for (let k = 0; k < tracks.length; k++) {
    const jt = tracks[k]!;
    const j = jt.joint;
    if (jt.t) sampleVec3(jt.t, t, out.t, j * 3);
    if (jt.r) sampleQuat(jt.r, t, out.r, j * 4);
    if (jt.s) sampleVec3(jt.s, t, out.s, j * 3);
  }
  return out;
}

/**
 * 两个姿势按权重混合（交叉淡入用）：w = 0 得 a，w = 1 得 b。out 可以是 a 或 b。
 * mask 给出时（每关节 0..1），该关节的实际权重是 w·mask[j]。
 */
export function blendPoses(a: Pose, b: Pose, w: number, out: Pose, mask?: ArrayLike<number>): Pose {
  const n = a.r.length / 4;
  for (let j = 0; j < n; j++) {
    const f = mask ? w * mask[j]! : w;
    const t3 = j * 3;
    out.t[t3] = a.t[t3]! + (b.t[t3]! - a.t[t3]!) * f;
    out.t[t3 + 1] = a.t[t3 + 1]! + (b.t[t3 + 1]! - a.t[t3 + 1]!) * f;
    out.t[t3 + 2] = a.t[t3 + 2]! + (b.t[t3 + 2]! - a.t[t3 + 2]!) * f;
    out.s[t3] = a.s[t3]! + (b.s[t3]! - a.s[t3]!) * f;
    out.s[t3 + 1] = a.s[t3 + 1]! + (b.s[t3 + 1]! - a.s[t3 + 1]!) * f;
    out.s[t3 + 2] = a.s[t3 + 2]! + (b.s[t3 + 2]! - a.s[t3 + 2]!) * f;
    const q = j * 4;
    const ax = a.r[q]!;
    const ay = a.r[q + 1]!;
    const az = a.r[q + 2]!;
    const aw = a.r[q + 3]!;
    let bx = b.r[q]!;
    let by = b.r[q + 1]!;
    let bz = b.r[q + 2]!;
    let bw = b.r[q + 3]!;
    let d = ax * bx + ay * by + az * bz + aw * bw;
    if (d < 0) {
      d = -d;
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }
    let wa: number;
    let wb: number;
    if (d > 0.9995) {
      wa = 1 - f;
      wb = f;
    } else {
      const th = Math.acos(d);
      const s = Math.sin(th);
      wa = Math.sin((1 - f) * th) / s;
      wb = Math.sin(f * th) / s;
    }
    const x = ax * wa + bx * wb;
    const y = ay * wa + by * wb;
    const z = az * wa + bz * wb;
    const ww = aw * wa + bw * wb;
    const l = Math.sqrt(x * x + y * y + z * z + ww * ww) || 1;
    out.r[q] = x / l;
    out.r[q + 1] = y / l;
    out.r[q + 2] = z / l;
    out.r[q + 3] = ww / l;
  }
  return out;
}

/**
 * 叠加：out = base ⊕ weight·(add ⊖ ref)。
 * add 与 ref 是同一个叠加片段的"当前帧"和"参考帧"（通常是第 0 帧）。
 * 旋转增量在父空间左乘（delta = add·ref⁻¹），平移相加。out 可以是 base。
 * mask 给出时逐关节缩放权重（受击脉冲只叠上半身，脚不滑）。
 */
export function addPose(
  base: Pose,
  add: Pose,
  ref: Pose,
  weight: number,
  out: Pose,
  mask?: ArrayLike<number>,
): Pose {
  const n = base.r.length / 4;
  for (let j = 0; j < n; j++) {
    const w = mask ? weight * mask[j]! : weight;
    const t3 = j * 3;
    const q = j * 4;
    if (w === 0) {
      if (out !== base) {
        out.t[t3] = base.t[t3]!;
        out.t[t3 + 1] = base.t[t3 + 1]!;
        out.t[t3 + 2] = base.t[t3 + 2]!;
        out.r[q] = base.r[q]!;
        out.r[q + 1] = base.r[q + 1]!;
        out.r[q + 2] = base.r[q + 2]!;
        out.r[q + 3] = base.r[q + 3]!;
        out.s[t3] = base.s[t3]!;
        out.s[t3 + 1] = base.s[t3 + 1]!;
        out.s[t3 + 2] = base.s[t3 + 2]!;
      }
      continue;
    }
    out.t[t3] = base.t[t3]! + (add.t[t3]! - ref.t[t3]!) * w;
    out.t[t3 + 1] = base.t[t3 + 1]! + (add.t[t3 + 1]! - ref.t[t3 + 1]!) * w;
    out.t[t3 + 2] = base.t[t3 + 2]! + (add.t[t3 + 2]! - ref.t[t3 + 2]!) * w;
    out.s[t3] = base.s[t3]!;
    out.s[t3 + 1] = base.s[t3 + 1]!;
    out.s[t3 + 2] = base.s[t3 + 2]!;
    // delta = add · conj(ref)
    const ax = add.r[q]!;
    const ay = add.r[q + 1]!;
    const az = add.r[q + 2]!;
    const aw = add.r[q + 3]!;
    const rx = -ref.r[q]!;
    const ry = -ref.r[q + 1]!;
    const rz = -ref.r[q + 2]!;
    const rw = ref.r[q + 3]!;
    let dx = aw * rx + ax * rw + ay * rz - az * ry;
    let dy = aw * ry - ax * rz + ay * rw + az * rx;
    let dz = aw * rz + ax * ry - ay * rx + az * rw;
    let dw = aw * rw - ax * rx - ay * ry - az * rz;
    if (dw < 0) {
      dx = -dx;
      dy = -dy;
      dz = -dz;
      dw = -dw;
    }
    // 按权重缩放：与单位四元数做归一化线性插值（增量角度小，足够）
    dx *= w;
    dy *= w;
    dz *= w;
    dw = 1 + (dw - 1) * w;
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz + dw * dw) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    dw /= dl;
    const bx = base.r[q]!;
    const by = base.r[q + 1]!;
    const bz = base.r[q + 2]!;
    const bw = base.r[q + 3]!;
    out.r[q] = dw * bx + dx * bw + dy * bz - dz * by;
    out.r[q + 1] = dw * by - dx * bz + dy * bw + dz * bx;
    out.r[q + 2] = dw * bz + dx * by - dy * bx + dz * bw;
    out.r[q + 3] = dw * bw - dx * bx - dy * by - dz * bz;
  }
  return out;
}

/**
 * 局部姿势 → 模型空间矩阵（16 × 关节数，列主序）。
 * rootMatrix 给出时乘在最前面（得到世界空间矩阵）；一般留空，由引擎的实例矩阵负责摆放。
 */
export function computeWorldMatrices(
  skeleton: SkeletonData,
  pose: Pose,
  out: Float32Array = new Float32Array(skeleton.joints.length * 16),
  rootMatrix?: ArrayLike<number>,
): Float32Array {
  const joints = skeleton.joints;
  for (let j = 0; j < joints.length; j++) {
    const t3 = j * 3;
    const q = j * 4;
    const parent = joints[j]!.parent;
    if (parent < 0 && !rootMatrix) {
      composeTRS(
        out,
        j * 16,
        pose.t[t3]!,
        pose.t[t3 + 1]!,
        pose.t[t3 + 2]!,
        pose.r[q]!,
        pose.r[q + 1]!,
        pose.r[q + 2]!,
        pose.r[q + 3]!,
        pose.s[t3]!,
        pose.s[t3 + 1]!,
        pose.s[t3 + 2]!,
      );
      continue;
    }
    composeTRS(
      LOCAL,
      0,
      pose.t[t3]!,
      pose.t[t3 + 1]!,
      pose.t[t3 + 2]!,
      pose.r[q]!,
      pose.r[q + 1]!,
      pose.r[q + 2]!,
      pose.r[q + 3]!,
      pose.s[t3]!,
      pose.s[t3 + 1]!,
      pose.s[t3 + 2]!,
    );
    if (parent < 0) mulAffine(out, j * 16, rootMatrix!, 0, LOCAL, 0);
    else mulAffine(out, j * 16, out, parent * 16, LOCAL, 0);
  }
  return out;
}

const LOCAL = new Float32Array(16);

/**
 * 蒙皮矩阵表：palette[j] = world[j] × inverseBind[j]，Float32Array(16 × 关节数)。
 * 这就是交给引擎的东西。world 用模型空间矩阵，引擎再乘实例矩阵。
 */
export function computeSkinPalette(
  skeleton: SkeletonData,
  world: Float32Array,
  out: Float32Array = new Float32Array(skeleton.joints.length * 16),
): Float32Array {
  const n = skeleton.joints.length;
  for (let j = 0; j < n; j++) mulAffine(out, j * 16, world, j * 16, skeleton.inverseBind, j * 16);
  return out;
}

/**
 * 挂点的矩阵（与 world 同一个空间）。socket 可以是下标或名字。
 * 写入 out[offset .. offset+16)。
 */
export function socketMatrix(
  skeleton: SkeletonData,
  world: Float32Array,
  socket: number | string,
  out: Float32Array = new Float32Array(16),
  offset = 0,
): Float32Array {
  const index = typeof socket === 'number' ? socket : findSocket(skeleton, socket);
  const sk = skeleton.sockets[index];
  if (!sk) throw new Error(`没有这个挂点：${String(socket)}`);
  const o = sk.offset;
  composeTRS(LOCAL, 0, o.t[0], o.t[1], o.t[2], o.r[0], o.r[1], o.r[2], o.r[3], o.s[0], o.s[1], o.s[2]);
  mulAffine(out, offset, world, sk.joint * 16, LOCAL, 0);
  return out;
}

/** 关节在 world 所在空间里的位置 */
export function jointPosition(world: Float32Array, joint: number): Vec3 {
  const o = joint * 16;
  return [world[o + 12]!, world[o + 13]!, world[o + 14]!];
}

/**
 * 剑身上的两个点（护手处、剑尖），与 world 同一个空间。拖尾每个子步调一次，把两点连成带。
 * guard / tip 是沿挂点 +Y 的距离（米），见 HumanoidRig.blade。
 */
export function bladePoints(
  skeleton: SkeletonData,
  world: Float32Array,
  socket: number | string,
  guard: number,
  tip: number,
  out: Float32Array = new Float32Array(6),
  offset = 0,
): Float32Array {
  socketMatrix(skeleton, world, socket, SOCKET, 0);
  const ax = SOCKET[4]!;
  const ay = SOCKET[5]!;
  const az = SOCKET[6]!;
  const px = SOCKET[12]!;
  const py = SOCKET[13]!;
  const pz = SOCKET[14]!;
  out[offset] = px + ax * guard;
  out[offset + 1] = py + ay * guard;
  out[offset + 2] = pz + az * guard;
  out[offset + 3] = px + ax * tip;
  out[offset + 4] = py + ay * tip;
  out[offset + 5] = pz + az * tip;
  return out;
}

const SOCKET = new Float32Array(16);

/** 逐关节权重表：names 里的关节取 1，其余取 0 */
export function jointMask(skeleton: SkeletonData, names: readonly string[]): Float32Array {
  const mask = new Float32Array(skeleton.joints.length);
  const set = new Set(names);
  skeleton.joints.forEach((j, i) => {
    if (set.has(j.name)) mask[i] = 1;
  });
  return mask;
}
