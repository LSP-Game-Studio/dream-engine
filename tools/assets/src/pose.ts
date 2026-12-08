// 姿势求值（管线自用：标记估算、离线渲染自检）。运行时的采样与混合在 @dream/anim，这里故意独立实现一份，
// 这样离线渲染出来的图能交叉验证 .wxm 里的骨架 / 逆绑定 / 片段数据本身是对的。
import type { ClipData, ModelData, SkeletonData, Track, Transform, Vec3 } from '@dream/format';
import { mat4FromTransform, mat4Mul, quatSlerp, type Mat4 } from './math';

function sampleTrack(track: Track, time: number, width: 3 | 4): number[] {
  const { times, values } = track;
  const n = times.length;
  const at = (i: number): number[] => Array.from(values.subarray(i * width, i * width + width));
  if (n === 0) return width === 4 ? [0, 0, 0, 1] : [0, 0, 0];
  if (n === 1 || time <= times[0]!) return at(0);
  if (time >= times[n - 1]!) return at(n - 1);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= time) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo]!, t1 = times[hi]!;
  const k = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
  const a = at(lo), b = at(hi);
  if (width === 4) return quatSlerp(a, b, k);
  return [a[0]! + (b[0]! - a[0]!) * k, a[1]! + (b[1]! - a[1]!) * k, a[2]! + (b[2]! - a[2]!) * k];
}

/** 片段在 time 时刻的局部姿势；片段没覆盖的关节保持静止姿势。clip 为空时返回静止姿势。 */
export function sampleLocalPose(skeleton: SkeletonData, clip: ClipData | undefined, time: number): Transform[] {
  const pose: Transform[] = skeleton.joints.map((j) => ({ t: [...j.rest.t] as Vec3, r: [...j.rest.r] as Transform['r'], s: [...j.rest.s] as Vec3 }));
  if (!clip) return pose;
  const t = clip.loop && clip.duration > 0 ? ((time % clip.duration) + clip.duration) % clip.duration : Math.max(0, Math.min(clip.duration, time));
  for (const jt of clip.tracks) {
    const p = pose[jt.joint];
    if (!p) continue;
    if (jt.t) p.t = sampleTrack(jt.t, t, 3) as Vec3;
    if (jt.r) p.r = sampleTrack(jt.r, t, 4) as Transform['r'];
    if (jt.s) p.s = sampleTrack(jt.s, t, 3) as Vec3;
  }
  return pose;
}

/** 局部姿势 → 各关节的世界矩阵（依赖"父在子前"的排序） */
export function worldMatrices(skeleton: SkeletonData, pose: Transform[]): Mat4[] {
  const out: Mat4[] = [];
  for (let i = 0; i < skeleton.joints.length; i++) {
    const local = mat4FromTransform(pose[i]!);
    const parent = skeleton.joints[i]!.parent;
    out.push(parent >= 0 ? mat4Mul(out[parent]!, local) : local);
  }
  return out;
}

/** 蒙皮矩阵 = 世界矩阵 × 逆绑定 */
export function skinMatrices(skeleton: SkeletonData, world: Mat4[]): Mat4[] {
  return world.map((w, i) => mat4Mul(w, skeleton.inverseBind.subarray(i * 16, i * 16 + 16)));
}

/** 在 CPU 上把整个模型蒙皮到某个姿势，返回每个网格的位置和法线（不改原数据）。 */
export function skinModel(model: ModelData, clip: ClipData | undefined, time: number): { positions: Float32Array; normals: Float32Array }[] {
  const sk = model.skeleton;
  if (!sk) return model.meshes.map((m) => ({ positions: m.positions, normals: m.normals }));
  return skinModelWithPose(model, sampleLocalPose(sk, clip, time));
}

/** 同 skinModel，但直接给局部姿势（摆自定义姿势测权重用） */
export function skinModelWithPose(model: ModelData, pose: Transform[]): { positions: Float32Array; normals: Float32Array }[] {
  const sk = model.skeleton;
  if (!sk) return model.meshes.map((m) => ({ positions: m.positions, normals: m.normals }));
  const mats = skinMatrices(sk, worldMatrices(sk, pose));
  return model.meshes.map((mesh) => {
    if (!mesh.joints || !mesh.weights) return { positions: mesh.positions, normals: mesh.normals };
    const n = mesh.positions.length / 3;
    const positions = new Float32Array(n * 3);
    const normals = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const px = mesh.positions[i * 3]!, py = mesh.positions[i * 3 + 1]!, pz = mesh.positions[i * 3 + 2]!;
      const nx = mesh.normals[i * 3]!, ny = mesh.normals[i * 3 + 1]!, nz = mesh.normals[i * 3 + 2]!;
      let ox = 0, oy = 0, oz = 0, mx = 0, my = 0, mz = 0;
      for (let k = 0; k < 4; k++) {
        const w = mesh.weights[i * 4 + k]!;
        if (w === 0) continue;
        const m = mats[mesh.joints[i * 4 + k]!]!;
        ox += w * (m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!);
        oy += w * (m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!);
        oz += w * (m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!);
        mx += w * (m[0]! * nx + m[4]! * ny + m[8]! * nz);
        my += w * (m[1]! * nx + m[5]! * ny + m[9]! * nz);
        mz += w * (m[2]! * nx + m[6]! * ny + m[10]! * nz);
      }
      const l = Math.hypot(mx, my, mz) || 1;
      positions[i * 3] = ox; positions[i * 3 + 1] = oy; positions[i * 3 + 2] = oz;
      normals[i * 3] = mx / l; normals[i * 3 + 1] = my / l; normals[i * 3 + 2] = mz / l;
    }
    return { positions, normals };
  });
}
