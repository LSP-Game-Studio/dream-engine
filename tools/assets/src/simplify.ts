// 减面：meshoptimizer 的带属性误差的边折叠。
// 输出顶点是输入顶点的子集（不移动顶点），所以 UV、蒙皮权重、顶点色原样保留；
// 法线和 UV 作为属性参与误差度量，UV 接缝两侧的顶点各自保留。
import type { MeshData, SubMesh } from '@dream/format';
import { MeshoptSimplifier, type SimplifierFlags } from 'meshoptimizer';
import { computeBounds, computeSmoothNormals } from './convert';
import { computeOutlineNormals } from './outline';

export interface SimplifyOptions {
  /** 目标三角形数 */
  targetTriangles: number;
  /** 相对误差上限（占模型尺寸的比例）。缺省 1 = 不限，一定减到目标数 */
  targetError?: number;
  /** 法线属性的权重，缺省 0.5；0 = 不参与 */
  normalWeight?: number;
  /** UV 属性的权重，缺省 1；0 = 不参与 */
  uvWeight?: number;
  /** （追加）顶点色 RGB 的权重，缺省 0 = 不参与（程序化道具的花纹在顶点色里：盾面的圈） */
  colorWeight?: number;
  flags?: SimplifierFlags[];
  /**
   * 只用于误差度量的位置（xyz × 顶点数）。缺省用 mesh.positions。
   * 把想多留面的部位（脸、手）在这份拷贝里放大，折叠器就会在那里少折叠；输出仍指向原顶点。
   */
  metricPositions?: Float32Array;
  /** 每顶点锁定标志（1 = 不许动），长度 = 顶点数 */
  lock?: Uint8Array;
  /**
   * 每个三角形的"重要度"分组：给了就按组分别减面，组间边界锁住。
   * regionOf 返回组号，targets[组号] 是该组的目标三角形数。
   */
  regions?: { of: Uint8Array; targets: number[] };
}

export interface SimplifyResult {
  /** 实际达到的相对误差（多组时取最大） */
  error: number;
  triangles: number;
}

function attributeBuffer(mesh: MeshData, normalWeight: number, uvWeight: number, colorWeight = 0): { data: Float32Array; stride: number; weights: number[] } {
  const n = mesh.positions.length / 3;
  const useN = normalWeight > 0, useUv = uvWeight > 0 && !!mesh.uvs, useC = colorWeight > 0 && !!mesh.colors;
  const stride = (useN ? 3 : 0) + (useUv ? 2 : 0) + (useC ? 3 : 0);
  const data = new Float32Array(n * Math.max(stride, 1));
  const weights: number[] = [];
  if (useN) weights.push(normalWeight, normalWeight, normalWeight);
  if (useUv) weights.push(uvWeight, uvWeight);
  if (useC) weights.push(colorWeight, colorWeight, colorWeight);
  for (let i = 0; i < n; i++) {
    let o = i * stride;
    if (useN) {
      data[o++] = mesh.normals[i * 3]!;
      data[o++] = mesh.normals[i * 3 + 1]!;
      data[o++] = mesh.normals[i * 3 + 2]!;
    }
    if (useUv) {
      data[o++] = mesh.uvs![i * 2]!;
      data[o++] = mesh.uvs![i * 2 + 1]!;
    }
    if (useC) {
      data[o++] = mesh.colors![i * 4]!;
      data[o++] = mesh.colors![i * 4 + 1]!;
      data[o++] = mesh.colors![i * 4 + 2]!;
    }
  }
  return { data, stride, weights };
}

/** 对索引做一次减面，返回新的索引（仍指向原顶点缓冲） */
export async function simplifyIndices(mesh: MeshData, indices: Uint32Array, options: SimplifyOptions): Promise<{ indices: Uint32Array; error: number }> {
  await MeshoptSimplifier.ready;
  const target = Math.max(3, Math.floor(options.targetTriangles) * 3);
  if (indices.length <= target) return { indices, error: 0 };
  const attr = attributeBuffer(mesh, options.normalWeight ?? 0.5, options.uvWeight ?? 1, options.colorWeight ?? 0);
  const positions = options.metricPositions ?? mesh.positions;
  const [out, error] =
    attr.stride > 0
      ? MeshoptSimplifier.simplifyWithAttributes(indices, positions, 3, attr.data, attr.stride, attr.weights, options.lock ?? null, target, options.targetError ?? 1, options.flags ?? [])
      : MeshoptSimplifier.simplify(indices, positions, 3, target, options.targetError ?? 1, options.flags ?? []);
  return { indices: out, error };
}

/** 丢掉没被引用的顶点，重排所有逐顶点数组 */
export function compactMesh(mesh: MeshData, indices: Uint32Array, submeshes: SubMesh[]): MeshData {
  const n = mesh.positions.length / 3;
  const remap = new Int32Array(n).fill(-1);
  let count = 0;
  const newIndices = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]!;
    if (remap[v] === -1) remap[v] = count++;
    newIndices[i] = remap[v]!;
  }
  const take = <T extends Float32Array | Uint16Array>(src: T | undefined, width: number): T | undefined => {
    if (!src) return undefined;
    const out = new (src.constructor as new (n: number) => T)(count * width);
    for (let v = 0; v < n; v++) {
      const d = remap[v]!;
      if (d < 0) continue;
      for (let k = 0; k < width; k++) out[d * width + k] = src[v * width + k]!;
    }
    return out;
  };
  const positions = take(mesh.positions, 3)!;
  const out: MeshData = { name: mesh.name, positions, normals: take(mesh.normals, 3)!, indices: newIndices, submeshes, bounds: computeBounds(positions) };
  const uvs = take(mesh.uvs, 2), colors = take(mesh.colors, 4), ao = take(mesh.ao, 1);
  const joints = take(mesh.joints, 4), weights = take(mesh.weights, 4), outline = take(mesh.outlineNormals, 3);
  if (uvs) out.uvs = uvs;
  if (colors) out.colors = colors;
  if (ao) out.ao = ao;
  if (joints) out.joints = joints;
  if (weights) out.weights = weights;
  if (outline) out.outlineNormals = outline;
  return out;
}

/**
 * 减面并返回新的 MeshData。多个 submesh 时各自按比例减、submesh 之间的边界锁住。
 * @param normals 'keep' 保留原顶点法线（带着高模的细节起伏）；'smooth' 按减面后的几何、跨接缝焊接后重算（卡通着色更干净）
 */
export async function simplifyMesh(mesh: MeshData, options: SimplifyOptions, normals: 'keep' | 'smooth' = 'smooth'): Promise<{ mesh: MeshData; result: SimplifyResult }> {
  const total = mesh.indices.length / 3;
  const parts: Uint32Array[] = [];
  const submeshes: SubMesh[] = [];
  let error = 0, offset = 0;
  for (const sub of mesh.submeshes) {
    const src = mesh.indices.subarray(sub.start, sub.start + sub.count);
    const share = options.targetTriangles * (sub.count / 3 / total);
    let outIdx: Uint32Array;
    if (options.regions) {
      const { of, targets } = options.regions;
      const groups: number[][] = targets.map(() => []);
      const firstTri = sub.start / 3;
      for (let f = 0; f < src.length; f += 3) groups[of[firstTri + f / 3]!]!.push(src[f]!, src[f + 1]!, src[f + 2]!);
      const pieces: Uint32Array[] = [];
      for (let g = 0; g < groups.length; g++) {
        if (groups[g]!.length === 0) continue;
        const r = await simplifyIndices(mesh, Uint32Array.from(groups[g]!), { ...options, targetTriangles: targets[g]!, flags: [...(options.flags ?? []), 'LockBorder'] });
        error = Math.max(error, r.error);
        pieces.push(r.indices);
      }
      outIdx = new Uint32Array(pieces.reduce((s, p) => s + p.length, 0));
      let o = 0;
      for (const p of pieces) {
        outIdx.set(p, o);
        o += p.length;
      }
    } else {
      const flags = mesh.submeshes.length > 1 ? [...(options.flags ?? []), 'LockBorder' as const] : options.flags;
      const r = await simplifyIndices(mesh, src, { ...options, targetTriangles: share, ...(flags ? { flags } : {}) });
      error = Math.max(error, r.error);
      outIdx = r.indices;
    }
    parts.push(outIdx);
    submeshes.push({ start: offset, count: outIdx.length, material: sub.material });
    offset += outIdx.length;
  }
  const indices = new Uint32Array(offset);
  let o = 0;
  for (const p of parts) {
    indices.set(p, o);
    o += p.length;
  }
  const out = compactMesh(mesh, indices, submeshes);
  if (normals === 'smooth') {
    // 跨 UV 接缝焊接后的夹角加权法线：接缝两侧法线一致，明暗不会在接缝处断开
    out.normals = computeOutlineNormals(out.positions, out.indices, undefined, computeSmoothNormals(out.positions, out.indices));
  }
  out.outlineNormals = computeOutlineNormals(out.positions, out.indices, undefined, out.normals);
  return { mesh: out, result: { error, triangles: indices.length / 3 } };
}
