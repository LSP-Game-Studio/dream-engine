// 网格顶点的打包：MeshData（一样属性一个数组）→ 显存里的交错顶点流，加上阴影遍用的精简顶点。
// 纯计算，不碰显卡也不碰页面，能放在 Worker 里做：大场景的网格在别的线程上拼好、包好（packMesh），
// 主线程只剩传进显存（Renderer.createMesh 的 packed）。
import type { MeshData } from '@dream/format';

/** 顶点流 0 的浮点数个数：位置 3, 法线 3, 描边法线 3, 颜色 4, uv 2 + AO 1 */
export const VERTEX_FLOATS = 16;
export const VERTEX_STRIDE = VERTEX_FLOATS * 4;
/** 顶点流 1（蒙皮）：关节下标 uint16×4 + 权重 float32×4 */
export const SKIN_STRIDE = 24;
/**
 * 紧凑的顶点（创建选项 compactVertices）：一个 36 字节，是原来的六成不到。
 *   0 位置 float32×3 · 12 法线（八面体展开，snorm16×2）· 16 AO 的一半（snorm16）· 18 描边法线（八面体展开，snorm8×2）· 20 颜色 float16×4 · 28 uv float32×2
 */
export const COMPACT_STRIDE = 36;
/** 紧凑时阴影遍、外壳描边遍的精简顶点：0 位置 float32×3 · 12 描边法线（八面体展开，snorm16×2） */
export const SLIM_STRIDE = 16;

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

const halfF = new Float32Array(1), halfU = new Uint32Array(halfF.buffer);
/** 32 位浮点 → 16 位（四舍五入；太大的夹到最大值，太小的归零） */
export function toHalf(v: number): number {
  halfF[0] = v;
  const x = halfU[0]!, sign = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
  if (e >= 31) return sign | 0x7bff;
  if (e > 0) return sign | Math.min(0x7bff, ((e << 10) | (m >>> 13)) + ((m >>> 12) & 1));
  if (e < -10) return sign;
  const shift = 14 - e, full = m | 0x800000;
  return sign | ((full >>> shift) + ((full >>> (shift - 1)) & 1));
}
const OCT = [0, 0];
/** 单位向量摊成八面体上的两个数（−1..1），着色器里 octDecode 还原。零向量给 (0, 0) */
function oct(x: number, y: number, z: number): number[] {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let u = s > 0 ? x / s : 0, v = s > 0 ? y / s : 0;
  if (z < 0) {
    const a = (1 - Math.abs(v)) * (u >= 0 ? 1 : -1);
    v = (1 - Math.abs(u)) * (v >= 0 ? 1 : -1);
    u = a;
  }
  OCT[0] = u;
  OCT[1] = v;
  return OCT;
}
const snorm = (v: number, most: number): number => Math.round(Math.max(-1, Math.min(1, v)) * most);

/** packVertices 的产出压成紧凑的一份（COMPACT_STRIDE）。返回的浮点视图只是装字节的，不能当数读 */
export function compactVertices(from: Float32Array): Float32Array {
  const n = from.length / VERTEX_FLOATS, F = COMPACT_STRIDE / 4, out = new Float32Array(n * F), i16 = new Int16Array(out.buffer), u16 = new Uint16Array(out.buffer), i8 = new Int8Array(out.buffer);
  for (let i = 0; i < n; i++) {
    const a = i * VERTEX_FLOATS, b = i * F, h = b * 2;
    out[b] = from[a]!;
    out[b + 1] = from[a + 1]!;
    out[b + 2] = from[a + 2]!;
    const nx = from[a + 3]!, ny = from[a + 4]!, nz = from[a + 5]!, q = oct(nx, ny, nz);
    i16[h + 6] = snorm(q[0]!, 32767);
    i16[h + 7] = snorm(q[1]!, 32767);
    i16[h + 8] = snorm(from[a + 15]! * 0.5, 32767);
    const ox = from[a + 6]!, oy = from[a + 7]!, oz = from[a + 8]!;
    if (ox !== nx || oy !== ny || oz !== nz) oct(ox, oy, oz);
    i8[b * 4 + 18] = snorm(OCT[0]!, 127);
    i8[b * 4 + 19] = snorm(OCT[1]!, 127);
    for (let k = 0; k < 4; k++) {
      const c = from[a + 9 + k]!;
      u16[h + 10 + k] = c === 1 ? 0x3c00 : toHalf(c);
    }
    out[b + 7] = from[a + 13]!;
    out[b + 8] = from[a + 14]!;
  }
  return out;
}
/** depthStream 的顶点再压成精简的一份（SLIM_STRIDE） */
export function slimVertices(from: Float32Array): Float32Array {
  const n = from.length / VERTEX_FLOATS, F = SLIM_STRIDE / 4, out = new Float32Array(n * F), i16 = new Int16Array(out.buffer);
  for (let i = 0; i < n; i++) {
    const a = i * VERTEX_FLOATS, b = i * F;
    out[b] = from[a]!;
    out[b + 1] = from[a + 1]!;
    out[b + 2] = from[a + 2]!;
    const q = oct(from[a + 6]!, from[a + 7]!, from[a + 8]!);
    i16[b * 2 + 6] = snorm(q[0]!, 32767);
    i16[b * 2 + 7] = snorm(q[1]!, 32767);
  }
  return out;
}
/** 打包好的换成紧凑的顶点（已经是的原样返回）。createMesh 会替没压过的压；网格多的在后台线程里先压好（packMesh 的 compact） */
export function compactMesh(p: PackedMesh): PackedMesh {
  if (p.compact) return p;
  return { ...p, vertices: compactVertices(p.vertices), depth: p.depth && { ...p.depth, vertices: slimVertices(p.depth.vertices) }, compact: true };
}

/** 顶点不到 65536 个的，索引换成 16 位的存（同样的三角形，占一半）；已经是 16 位的原样返回 */
export function shortIndices(indices: Uint32Array | Uint16Array, vertices: number): Uint32Array | Uint16Array {
  return vertices > 65535 || indices instanceof Uint16Array ? indices : new Uint16Array(indices);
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
  /** 顶点是紧凑的那种（COMPACT_STRIDE、SLIM_STRIDE）；渲染器也要开 compactVertices */
  compact?: boolean;
}

/** 把一个网格打包好。depth = false：不做阴影遍的那一份（不投影的网格，比如地面）。compact = true：压成紧凑的顶点（渲染器开了 compactVertices 才能给） */
export function packMesh(mesh: MeshData, o: { depth?: boolean; compact?: boolean } = {}): PackedMesh {
  const vertices = packVertices(mesh);
  const skin = mesh.joints && mesh.weights ? packSkin(mesh) : null;
  const packed: PackedMesh = { vertices, skin, depth: o.depth === false ? null : depthStream(vertices, skin, mesh.indices as Uint32Array) };
  return o.compact ? compactMesh(packed) : packed;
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

/** packForTransfer 的产出 */
export interface PackedForTransfer {
  /** 只留了 createMesh 还要读的：位置、索引、分段、包围盒，蒙皮的带关节下标。法线是空的，颜色、uv、遮蔽、权重都没有（已经在 packed 里） */
  mesh: MeshData;
  packed: PackedMesh;
  /** postMessage 的转移清单，没有重复 */
  transfer: ArrayBuffer[];
}

/** 独占整块缓冲的原样用；是大缓冲里的一段（几个网格共用一块）、或者不是普通缓冲的，拷一份出来再转 */
function own<T extends Float32Array | Uint32Array | Uint16Array>(a: T): T {
  return a.buffer instanceof ArrayBuffer && a.byteLength === a.buffer.byteLength ? a : (a.slice() as T);
}

/**
 * 在后台线程里把一个网格打包好，连同主线程上传时还要读的那几样，整份转移过去（配 jobs.ts 的 serveJobs）。
 * 主线程那边：r.createMesh(p.mesh, materials, { packed: p.packed })。打包过的属性不再带一遍，省下传和存的那一半。
 * 转移之后，这边原来那个 mesh 的位置、索引、关节数组就空了，还要用的先拷。depth、compact 同 packMesh
 */
export function packForTransfer(mesh: MeshData, o: { depth?: boolean; compact?: boolean } = {}): PackedForTransfer {
  const packed = packMesh(mesh, o);
  const slim: MeshData = { name: mesh.name, positions: own(mesh.positions), normals: new Float32Array(0), indices: own(mesh.indices), submeshes: mesh.submeshes, bounds: mesh.bounds };
  // 关节下标不能省：createMesh 用它算要几根骨头（maxJointIndex）
  if (packed.skin && mesh.joints) slim.joints = own(mesh.joints);
  const mine = [slim.positions, slim.indices, ...(slim.joints ? [slim.joints] : [])].map((a) => a.buffer as ArrayBuffer);
  return { mesh: slim, packed, transfer: [...new Set([...mine, ...packedBuffers(packed)])] };
}

/** 一份数据的字节，不拷贝。蒙皮那份（packSkin）是整块的 ArrayBuffer，别的是视图：两种都得认，认错了传上去的是空的，人就没了身子 */
export const bytesOf = (from: ArrayBuffer | Float32Array | Uint32Array | Uint16Array): Uint8Array => (from instanceof ArrayBuffer ? new Uint8Array(from) : new Uint8Array(from.buffer, from.byteOffset, from.byteLength));

/** 一份数据的指纹（四个字节一步，尾巴逐个字节）。只拿来认"是不是同一份"，长度另外比 */
export function hashBytes(b: Uint8Array): string {
  const n = b.byteLength >> 2, aligned = (b.byteOffset & 3) === 0, w = aligned ? new Uint32Array(b.buffer, b.byteOffset, n) : new Uint32Array(b.slice(0, n * 4).buffer);
  let h = 0x811c9dc5, k = 0x9e3779b9;
  for (let i = 0; i < n; i++) {
    h = Math.imul(h ^ w[i]!, 0x01000193);
    k = Math.imul(k ^ (w[i]! >>> 15) ^ w[i]!, 0x85ebca6b) ^ (h >>> 13);
  }
  for (let i = n * 4; i < b.byteLength; i++) h = Math.imul(h ^ b[i]!, 0x01000193);
  return (h >>> 0).toString(36) + (k >>> 0).toString(36);
}
