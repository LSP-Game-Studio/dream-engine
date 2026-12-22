// 网格顶点的打包：MeshData（一样属性一个数组）→ 显存里的交错顶点流，加上阴影遍用的精简顶点。
// 纯计算，不碰显卡也不碰页面，能放在 Worker 里做：大场景的网格在别的线程上拼好、包好（packMesh），
// 主线程只剩传进显存（Renderer.createMesh 的 packed）。
import type { MeshData } from '@dream/format';

/** 顶点流 0 的浮点数个数：位置 3, 法线 3, 描边法线 3, 颜色 4, uv 2 + AO 1 */
export const VERTEX_FLOATS = 16;
export const VERTEX_STRIDE = VERTEX_FLOATS * 4;
/** 顶点流 1（蒙皮）：关节下标 uint16×4 + 权重 float32×4 */
export const SKIN_STRIDE = 24;

/** 把 MeshData 的分离属性交错打包成顶点流 0。缺省属性按格式约定补默认值（白色、AO = 1、描边法线 = 着色法线） */
export function packVertices(mesh: MeshData): Float32Array {
  const n = mesh.positions.length / 3;
  const out = new Float32Array(n * VERTEX_FLOATS);
  const { positions, normals, colors, uvs, ao } = mesh;
  const outline = mesh.outlineNormals ?? normals;
  for (let i = 0; i < n; i++) {
    const o = i * VERTEX_FLOATS;
    const i3 = i * 3;
    out[o] = positions[i3]!;
    out[o + 1] = positions[i3 + 1]!;
    out[o + 2] = positions[i3 + 2]!;
    out[o + 3] = normals[i3]!;
    out[o + 4] = normals[i3 + 1]!;
    out[o + 5] = normals[i3 + 2]!;
    out[o + 6] = outline[i3]!;
    out[o + 7] = outline[i3 + 1]!;
    out[o + 8] = outline[i3 + 2]!;
    if (colors) {
      out[o + 9] = colors[i * 4]!;
      out[o + 10] = colors[i * 4 + 1]!;
      out[o + 11] = colors[i * 4 + 2]!;
      out[o + 12] = colors[i * 4 + 3]!;
    } else {
      out[o + 9] = 1;
      out[o + 10] = 1;
      out[o + 11] = 1;
      out[o + 12] = 1;
    }
    if (uvs) {
      out[o + 13] = uvs[i * 2]!;
      out[o + 14] = uvs[i * 2 + 1]!;
    }
    out[o + 15] = ao ? ao[i]! : 1;
  }
  return out;
}

/** 打包蒙皮流：关节下标 + 权重（权重重新归一化，防止数据里的和不为 1） */
export function packSkin(mesh: MeshData): ArrayBuffer {
  const joints = mesh.joints;
  const weights = mesh.weights;
  if (!joints || !weights) throw new Error(`网格 ${mesh.name} 没有蒙皮数据`);
  const n = mesh.positions.length / 3;
  const buf = new ArrayBuffer(n * SKIN_STRIDE);
  const view = new DataView(buf);
  for (let i = 0; i < n; i++) {
    const o = i * SKIN_STRIDE;
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += weights[i * 4 + k]!;
    const inv = sum > 1e-8 ? 1 / sum : 0;
    for (let k = 0; k < 4; k++) {
      view.setUint16(o + k * 2, joints[i * 4 + k]!, true);
      // 全零权重的顶点整个绑到第一个关节，免得塌到原点
      const w = sum > 1e-8 ? weights[i * 4 + k]! * inv : k === 0 ? 1 : 0;
      view.setFloat32(o + 8 + k * 4, w, true);
    }
  }
  return buf;
}

/**
 * 阴影遍和外壳描边遍用的那一份精简顶点（"深度流"）：这两遍只读位置、描边法线和蒙皮，
 * 把这几样逐位相同的顶点并成一个（留第一个的整条记录），索引跟着换。平面着色的程序化网格（方块拼的兵、房子：
 * 每个面各有自己的四个顶点）并完只剩三分之一上下；贴图接缝上重复的顶点同理。三角形的集合、每个角的位置都不变，画出来逐像素相同。
 * 并完还剩七成五以上的不值得多存一份：返回 null。
 * vertices = packVertices 的产出，skin = packSkin 的产出（静态网格给 null）。
 */
export function depthStream(vertices: Float32Array, skin: ArrayBuffer | null, indices: Uint32Array): { vertices: Float32Array; skin: ArrayBuffer | null; indices: Uint32Array; count: number } | null {
  const n = vertices.length / VERTEX_FLOATS;
  if (n === 0) return null;
  const vw = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);
  const SKIN_WORDS = SKIN_STRIDE / 4;
  const sw = skin ? new Uint32Array(skin) : null;
  // 开放寻址的哈希表：槽里记"并到哪个顶点"的原编号 + 1（0 = 空）
  let cap = 16;
  while (cap < n * 2) cap *= 2;
  const table = new Uint32Array(cap);
  const remap = new Uint32Array(n);
  const first: number[] = [];
  const same = (a: number, b: number): boolean => {
    const oa = a * VERTEX_FLOATS;
    const ob = b * VERTEX_FLOATS;
    if (vw[oa] !== vw[ob] || vw[oa + 1] !== vw[ob + 1] || vw[oa + 2] !== vw[ob + 2]) return false;
    if (vw[oa + 6] !== vw[ob + 6] || vw[oa + 7] !== vw[ob + 7] || vw[oa + 8] !== vw[ob + 8]) return false;
    if (sw) for (let k = 0; k < SKIN_WORDS; k++) if (sw[a * SKIN_WORDS + k] !== sw[b * SKIN_WORDS + k]) return false;
    return true;
  };
  for (let v = 0; v < n; v++) {
    const o = v * VERTEX_FLOATS;
    let h = (Math.imul(vw[o]!, 73856093) ^ Math.imul(vw[o + 1]!, 19349663) ^ Math.imul(vw[o + 2]!, 83492791)) >>> 0;
    if (sw) h = (h ^ Math.imul(sw[v * SKIN_WORDS]!, 2654435761)) >>> 0;
    let slot = h & (cap - 1);
    for (;;) {
      const e = table[slot]!;
      if (e === 0) {
        table[slot] = v + 1;
        remap[v] = first.length;
        first.push(v);
        break;
      }
      if (same(e - 1, v)) {
        remap[v] = remap[e - 1]!;
        break;
      }
      slot = (slot + 1) & (cap - 1);
    }
  }
  const count = first.length;
  if (count > n * 0.75) return null;
  const outV = new Float32Array(count * VERTEX_FLOATS);
  for (let i = 0; i < count; i++) outV.set(vertices.subarray(first[i]! * VERTEX_FLOATS, first[i]! * VERTEX_FLOATS + VERTEX_FLOATS), i * VERTEX_FLOATS);
  let outS: ArrayBuffer | null = null;
  if (skin) {
    outS = new ArrayBuffer(count * SKIN_STRIDE);
    const src = new Uint8Array(skin);
    const dst = new Uint8Array(outS);
    for (let i = 0; i < count; i++) dst.set(src.subarray(first[i]! * SKIN_STRIDE, first[i]! * SKIN_STRIDE + SKIN_STRIDE), i * SKIN_STRIDE);
  }
  const outI = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) outI[i] = remap[indices[i]!]!;
  return { vertices: outV, skin: outS, indices: outI, count };
}

/** 网格里关节下标的最大值 + 1（校验调色板长度用） */
export function maxJointIndex(mesh: MeshData): number {
  let m = -1;
  const j = mesh.joints;
  if (j) for (let i = 0; i < j.length; i++) if (j[i]! > m) m = j[i]!;
  return m + 1;
}

/** 打包好的一个网格。里面都是独占的缓冲，可以 postMessage 时转移过去（packedBuffers 列出来） */
export interface PackedMesh {
  vertices: Float32Array;
  skin: ArrayBuffer | null;
  /** 阴影遍用的精简顶点；null = 不投影，或者并不掉多少（两种情况都直接用上面那一份） */
  depth: ReturnType<typeof depthStream>;
}

/** 把一个网格打包好。depth = false：不做阴影遍的那一份（不投影的网格，比如地面） */
export function packMesh(mesh: MeshData, o: { depth?: boolean } = {}): PackedMesh {
  const vertices = packVertices(mesh);
  const skin = mesh.joints && mesh.weights ? packSkin(mesh) : null;
  return { vertices, skin, depth: o.depth === false ? null : depthStream(vertices, skin, mesh.indices as Uint32Array) };
}

/** PackedMesh 里的缓冲（postMessage 的转移清单用） */
export function packedBuffers(p: PackedMesh): ArrayBuffer[] {
  const out = [p.vertices.buffer as ArrayBuffer];
  if (p.skin) out.push(p.skin);
  if (p.depth) {
    out.push(p.depth.vertices.buffer as ArrayBuffer, p.depth.indices.buffer as ArrayBuffer);
    if (p.depth.skin) out.push(p.depth.skin);
  }
  return out;
}
