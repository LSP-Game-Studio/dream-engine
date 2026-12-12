// 角色的细节层级（LOD）：从重绑好的 <id>.wxm 减面出 <id>.lod1.wxm、<id>.lod2.wxm。
//
// 运行时（packages/game/src/battle/lod.ts）按角色在屏幕上的投影高度换网格；这里只出网格：
//   - 同一副骨架、同一套 UV、同一张材质表：输出顶点是原顶点的子集（meshoptimizer 的边折叠不挪顶点），
//     蒙皮权重、UV、顶点色、法线、描边法线原样带过来。运行时只取网格，材质和贴图用 LOD0 的（文件里不带贴图，省下载）。
//   - 身体和每件道具分开减：道具（烘进来的兵器、盾、弓、箭囊）是剪影上最要紧的东西，按身体比例的 propBoost 倍留面，
//     而且减完要"活下来"——包围盒每根长于 2 厘米的轴都不能缩过一成，缩了就加面重减，直到原样为止；
//     LOD2 可以把道具加粗（thicken：垂直于道具主轴的方向放大），三十来像素高的角色手里的剑才不至于细成一根线。
//   - 身体的误差度量：头、脖子（冠、鳍、发型）、手（握着兵器的那一截）周围放大，折叠器在那里少折叠。
//
// 预算写在 <charactersDir>/<id>/meta.json（目录见宿主配置）的 lod：[{ "triangles": 3300 }, { "triangles": 1050, "thicken": 1.4 }]
// （整个网格含道具的三角形数；不写按 LOD0 的 28 % 和 9 %）。
import type { MeshData, ModelData, SkeletonData, SubMesh, Vec3 } from '@dream/format';
import { computeBounds } from './convert';
import { jointPositions } from './rig/char-rig';
import { compactMesh, simplifyIndices } from './simplify';
import type { SimplifyOptions } from './simplify';

/**
 * 减到目标：先按接缝减（UV 接缝、道具的硬边两侧各自保留，贴图不错位）；生成的模型 UV 岛很碎，减到一定程度就卡住，
 * 卡在目标的 1.1 倍以上时再用 Permissive 从这一份接着减（允许跨接缝折叠，接缝处的贴图会抹一点——远处的小人看不出）
 */
export async function reduce(mesh: MeshData, src: Uint32Array, o: SimplifyOptions, extra: NewVerts | null): Promise<{ indices: Uint32Array; permissive: boolean }> {
  const first = await simplifyIndices(mesh, src, o);
  if (first.indices.length / 3 <= o.targetTriangles * 1.1) return { indices: first.indices, permissive: false };
  const second = await simplifyIndices(mesh, first.indices, { ...o, flags: [...(o.flags ?? []), 'Permissive'] });
  // 跨接缝折叠过：每个三角形的角挑回它所在那个 UV 岛的那份顶点（没有就补一个顶点，UV 投到这个岛上）
  const fixed = await fixSeamCorners(mesh, src, second.indices, extra);
  return { indices: fixed.indices, permissive: true };
}

/** 修接缝时补出来的顶点：第 base + i 个 = 原顶点 src[i] 的拷贝，UV 换成 uv[2i], uv[2i+1] */
export interface NewVerts {
  base: number;
  src: number[];
  uv: number[];
}

/** 把补出来的顶点接到网格后面（各逐顶点数组照原顶点拷，UV 用补的） */
export function appendVertices(mesh: MeshData, extra: NewVerts): MeshData {
  const m = extra.src.length;
  if (m === 0) return mesh;
  const n = extra.base;
  const grow = <T extends Float32Array | Uint16Array>(src: T | undefined, width: number): T | undefined => {
    if (!src) return undefined;
    const out = new (src.constructor as new (n: number) => T)((n + m) * width);
    out.set(src.subarray(0, n * width));
    for (let i = 0; i < m; i++) for (let k = 0; k < width; k++) out[(n + i) * width + k] = src[extra.src[i]! * width + k]!;
    return out;
  };
  const out: MeshData = { ...mesh, positions: grow(mesh.positions, 3)!, normals: grow(mesh.normals, 3)! };
  const uvs = grow(mesh.uvs, 2);
  if (uvs) {
    for (let i = 0; i < m; i++) {
      uvs[(n + i) * 2] = extra.uv[i * 2]!;
      uvs[(n + i) * 2 + 1] = extra.uv[i * 2 + 1]!;
    }
    out.uvs = uvs;
  }
  const colors = grow(mesh.colors, 4), ao = grow(mesh.ao, 1), joints = grow(mesh.joints, 4), weights = grow(mesh.weights, 4), outline = grow(mesh.outlineNormals, 3);
  if (colors) out.colors = colors;
  if (ao) out.ao = ao;
  if (joints) out.joints = joints;
  if (weights) out.weights = weights;
  if (outline) out.outlineNormals = outline;
  return out;
}

export interface LodLevelSpec {
  /** 整个网格（身体 + 道具）的目标三角形数 */
  triangles: number;
  /** 道具加粗的倍数（垂直于主轴）；缺省 1 */
  thicken?: number;
}

/** 不写 meta.json 的 lod 时：LOD0 的 28 % 和 9 % */
export const DEFAULT_LOD_RATIOS = [0.28, 0.09] as const;
/** 道具按身体比例的几倍留面 */
export const PROP_BOOST = 2.5;
/** 一件道具至少留多少三角形 */
export const PROP_MIN = 24;
/** 道具"活下来"：包围盒的轴（长于 SURVIVE_AXIS 米的）不能缩过 SURVIVE_SHRINK */
export const SURVIVE_AXIS = 0.02;
export const SURVIVE_SHRINK = 0.1;

/** meta.json 的 lod 字段：查格式，转成每级的规格；没写返回 null */
export function parseLodSpec(raw: unknown, who = 'meta.json'): LodLevelSpec[] | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length === 0) throw new Error(`${who} 的 lod 要是数组：[{ "triangles": 3300 }, { "triangles": 1050 }]`);
  return raw.map((x, i) => {
    if (typeof x !== 'object' || x === null) throw new Error(`${who} 的 lod[${i}] 要是对象`);
    const o = x as Record<string, unknown>;
    for (const k of Object.keys(o)) if (k !== 'triangles' && k !== 'thicken' && k !== 'note') throw new Error(`${who} 的 lod[${i}] 有不认识的字段 ${k}（能写 triangles、thicken、note）`);
    const t = o.triangles;
    if (typeof t !== 'number' || !Number.isInteger(t) || t < 50) throw new Error(`${who} 的 lod[${i}].triangles 要是不小于 50 的整数`);
    const spec: LodLevelSpec = { triangles: t };
    if (o.thicken !== undefined) {
      if (typeof o.thicken !== 'number' || o.thicken < 1 || o.thicken > 3) throw new Error(`${who} 的 lod[${i}].thicken 要在 1 到 3 之间`);
      spec.thicken = o.thicken;
    }
    return spec;
  });
}

/** 每级的规格：meta 给了用 meta 的，否则按 LOD0 的比例 */
export function lodSpecs(baseTriangles: number, meta: LodLevelSpec[] | null): LodLevelSpec[] {
  if (meta !== null) return meta;
  return DEFAULT_LOD_RATIOS.map((r) => ({ triangles: Math.max(50, Math.round(baseTriangles * r)) }));
}

/** 网格里的一块：身体，或者一件道具（烘进来的道具顶点全绑在一个关节上、权重 1） */
export interface LodPiece {
  kind: 'body' | 'prop';
  /** 道具绑的关节（身体为 -1） */
  joint: number;
  /** 这一块的子网格（原网格 submeshes 的下标） */
  submeshes: number[];
  triangles: number;
}

/** 道具的子网格：材质名以 att_ 开头（attach.ts 并进来的） */
function isPropMaterial(model: ModelData, material: number): boolean {
  return model.materials[material]?.name.startsWith('att_') ?? false;
}

/** 把网格分成身体和各件道具（道具按绑的关节分件：一只手一件） */
export function splitPieces(model: ModelData): LodPiece[] {
  const mesh = model.meshes[0]!;
  const body: LodPiece = { kind: 'body', joint: -1, submeshes: [], triangles: 0 };
  const props = new Map<number, LodPiece>();
  mesh.submeshes.forEach((sm, i) => {
    const tris = sm.count / 3;
    if (!isPropMaterial(model, sm.material) || !mesh.joints) {
      body.submeshes.push(i);
      body.triangles += tris;
      return;
    }
    const joint = mesh.joints[mesh.indices[sm.start]! * 4]!;
    let p = props.get(joint);
    if (p === undefined) props.set(joint, (p = { kind: 'prop', joint, submeshes: [], triangles: 0 }));
    p.submeshes.push(i);
    p.triangles += tris;
  });
  return [body, ...props.values()];
}

/**
 * 标准骨架上的误差度量位置（char-rig 的 detailMetric 认的是 Mixamo 的关节名，重绑之后是标准名）：
 * 主要权重落在头、脖子上的顶点绕头关节放大 kHead 倍，落在手、手指上的绕手腕放大 kHand 倍
 */
export function standardDetailMetric(mesh: MeshData, skeleton: SkeletonData, kHead = 2.5, kHand = 2): Float32Array {
  const pos = jointPositions(skeleton);
  const P = mesh.positions;
  const metric = Float32Array.from(P);
  if (!mesh.joints || !mesh.weights) return metric;
  const centre: (Vec3 | null)[] = [];
  const factor: number[] = [];
  skeleton.joints.forEach((j, i) => {
    if (j.name === 'head' || j.name === 'neck') {
      centre[i] = pos.get('head') ?? null;
      factor[i] = kHead;
    } else if (/^(hand|fingers|thumb)_[lr]$/.test(j.name)) {
      centre[i] = pos.get(j.name.endsWith('_l') ? 'hand_l' : 'hand_r') ?? null;
      factor[i] = kHand;
    } else {
      centre[i] = null;
      factor[i] = 1;
    }
  });
  for (let v = 0; v < P.length / 3; v++) {
    let best = -1;
    let bw = 0;
    for (let c = 0; c < 4; c++) {
      const w = mesh.weights[v * 4 + c]!;
      if (w > bw) {
        bw = w;
        best = mesh.joints[v * 4 + c]!;
      }
    }
    const c0 = best >= 0 ? centre[best] : null;
    if (!c0) continue;
    const k = factor[best]!;
    for (let a = 0; a < 3; a++) metric[v * 3 + a] = c0[a]! + (P[v * 3 + a]! - c0[a]!) * k;
  }
  return metric;
}

export function extentOf(positions: Float32Array, indices: Uint32Array): Vec3 {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]!;
    for (let a = 0; a < 3; a++) {
      const x = positions[v * 3 + a]!;
      if (x < min[a]!) min[a] = x;
      if (x > max[a]!) max[a] = x;
    }
  }
  return indices.length === 0 ? [0, 0, 0] : [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

/** 道具减完还在不在：原来长于 SURVIVE_AXIS 的每根轴，都没缩过 SURVIVE_SHRINK */
export function survives(before: Vec3, after: Vec3): boolean {
  for (let a = 0; a < 3; a++) if (before[a]! > SURVIVE_AXIS && after[a]! < before[a]! * (1 - SURVIVE_SHRINK)) return false;
  return true;
}

export interface LodPieceReport {
  kind: 'body' | 'prop';
  joint: string;
  before: number;
  after: number;
  /** 道具：减到预算时缩了，加了面重减（最后用的预算） */
  retried: boolean;
  /** 身体：按接缝减卡住了，跨接缝接着减过 */
  permissive?: boolean;
  /** 道具：包围盒（米）减面前后 */
  extent?: { before: Vec3; after: Vec3 };
}

export interface LodResult {
  model: ModelData;
  triangles: number;
  pieces: LodPieceReport[];
}

const concat = (parts: Uint32Array[]): Uint32Array => {
  const out = new Uint32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/**
 * 出一级 LOD：身体和各件道具分开减（道具按 PROP_BOOST 倍身体比例留面、减完包围盒缩了就加面重减），
 * 骨架、材质表原样，贴图不带（运行时用 LOD0 的）。spec.thicken > 1 时把道具垂直于主轴加粗
 */
export async function buildLod(model: ModelData, spec: LodLevelSpec, level: number): Promise<LodResult> {
  const mesh = model.meshes[0];
  if (!mesh || !model.skeleton || !mesh.joints || !mesh.weights) throw new Error(`${model.name}：不是蒙皮角色，出不了 LOD`);
  const pieces = splitPieces(model);
  const total = mesh.indices.length / 3;
  const bodyPiece = pieces[0]!;
  // 身体的比例：先按整体，道具留得多，身体再让出来
  const ratio = Math.min(1, spec.triangles / total);
  const propRatio = Math.min(1, ratio * PROP_BOOST);
  const propTarget = (p: LodPiece): number => Math.min(p.triangles, Math.max(PROP_MIN, Math.round(p.triangles * propRatio)));
  const propBudget = pieces.filter((p) => p.kind === 'prop').reduce((s, p) => s + propTarget(p), 0);
  const bodyTarget = Math.max(50, spec.triangles - propBudget);
  const metric = standardDetailMetric(mesh, model.skeleton);
  const jointName = (j: number): string => (j < 0 ? 'body' : (model.skeleton!.joints[j]?.name ?? String(j)));

  const out: Uint32Array[] = [];
  const submeshes: SubMesh[] = [];
  const reports: LodPieceReport[] = [];
  const extra: NewVerts = { base: mesh.positions.length / 3, src: [], uv: [] };
  const propVerts: { piece: LodPiece; indices: Uint32Array }[] = [];
  let offset = 0;
  const emit = (sm: SubMesh, idx: Uint32Array): void => {
    out.push(idx);
    submeshes.push({ start: offset, count: idx.length, material: sm.material });
    offset += idx.length;
  };

  for (const piece of pieces) {
    if (piece.submeshes.length === 0) continue;
    const subs = piece.submeshes.map((i) => mesh.submeshes[i]!);
    const many = subs.length > 1;
    if (piece.kind === 'body') {
      let after = 0;
      let permissive = false;
      for (const sm of subs) {
        const src = mesh.indices.subarray(sm.start, sm.start + sm.count);
        const share = bodyTarget * (sm.count / 3 / bodyPiece.triangles);
        const r = await reduce(mesh, src, { targetTriangles: share, normalWeight: 0.5, uvWeight: 1, metricPositions: metric, ...(many ? { flags: ['LockBorder'] } : {}) }, extra);
        emit(sm, r.indices);
        after += r.indices.length / 3;
        permissive ||= r.permissive;
      }
      reports.push({ kind: 'body', joint: 'body', before: piece.triangles, after, retried: false, permissive });
      continue;
    }
    // 道具：减到预算，包围盒缩了就加面重减（最多到原样）
    const srcAll = concat(subs.map((sm) => mesh.indices.subarray(sm.start, sm.start + sm.count)));
    const before = extentOf(mesh.positions, srcAll);
    let target = propTarget(piece);
    let retried = false;
    let result: Uint32Array[] = [];
    for (;;) {
      result = [];
      for (const sm of subs) {
        const src = mesh.indices.subarray(sm.start, sm.start + sm.count);
        const share = Math.max(4, target * (sm.count / 3 / piece.triangles));
        const r = await reduce(mesh, src, { targetTriangles: share, normalWeight: 0.3, uvWeight: 0, colorWeight: 1, ...(many ? { flags: ['LockBorder'] } : {}) }, null);
        result.push(r.indices);
      }
      const after = extentOf(mesh.positions, concat(result));
      if (survives(before, after) || target >= piece.triangles) break;
      target = Math.min(piece.triangles, Math.ceil(target * 1.6));
      retried = true;
    }
    subs.forEach((sm, i) => emit(sm, result[i]!));
    const all = concat(result);
    propVerts.push({ piece, indices: all });
    reports.push({ kind: 'prop', joint: jointName(piece.joint), before: piece.triangles, after: all.length / 3, retried, extent: { before, after: extentOf(mesh.positions, all) } });
  }

  const indices = concat(out);
  // 修接缝补的顶点接在后面；道具加粗在顶点上改（compactMesh 之前；道具的顶点只属于这件道具）
  let source: MeshData = appendVertices(mesh, extra);
  const k = spec.thicken ?? 1;
  if (k > 1 && propVerts.length > 0) {
    const positions = Float32Array.from(source.positions);
    for (const { indices: idx } of propVerts) thicken(positions, idx, k);
    source = { ...source, positions };
  }
  const compact = compactMesh(source, indices, submeshes);
  compact.name = `${mesh.name}.lod${level}`;
  compact.bounds = computeBounds(compact.positions);
  // 贴图不带：运行时用 LOD0 的材质和贴图；材质表原样（下标对得上），只去掉贴图引用
  const materials = model.materials.map((m) => {
    const { texture: _texture, normalTexture: _normal, ormTexture: _orm, ...rest } = m;
    return { ...rest };
  });
  const lod: ModelData = { name: `${model.name}.lod${level}`, source: model.source, meshes: [compact], materials, textures: [], skeleton: model.skeleton, clips: [] };
  return { model: lod, triangles: indices.length / 3, pieces: reports };
}

/** 一组顶点（道具）垂直于主轴放大 k 倍：主轴取协方差最大的方向（幂迭代），绕质心那条线放大 */
export function thicken(positions: Float32Array, indices: Uint32Array, k: number): void {
  const verts = [...new Set(indices)];
  if (verts.length < 3) return;
  const c: Vec3 = [0, 0, 0];
  for (const v of verts) for (let a = 0; a < 3; a++) c[a]! += positions[v * 3 + a]! / verts.length;
  const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const v of verts) {
    const d = [positions[v * 3]! - c[0], positions[v * 3 + 1]! - c[1], positions[v * 3 + 2]! - c[2]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i * 3 + j]! += d[i]! * d[j]!;
  }
  let axis: Vec3 = [1, 1, 1];
  for (let it = 0; it < 32; it++) {
    const n: Vec3 = [cov[0]! * axis[0] + cov[1]! * axis[1] + cov[2]! * axis[2], cov[3]! * axis[0] + cov[4]! * axis[1] + cov[5]! * axis[2], cov[6]! * axis[0] + cov[7]! * axis[1] + cov[8]! * axis[2]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    axis = [n[0] / len, n[1] / len, n[2] / len];
  }
  for (const v of verts) {
    const d = [positions[v * 3]! - c[0], positions[v * 3 + 1]! - c[1], positions[v * 3 + 2]! - c[2]];
    const along = d[0]! * axis[0] + d[1]! * axis[1] + d[2]! * axis[2];
    for (let a = 0; a < 3; a++) {
      const par = along * axis[a]!;
      positions[v * 3 + a] = c[a]! + par + (d[a]! - par) * k;
    }
  }
}

/** 文件名：<dir>/<id>.wxm → <dir>/<id>.lod<n>.wxm */
export function lodPath(base: string, level: number): string {
  return base.replace(/\.wxm$/, `.lod${level}.wxm`);
}

/**
 * 跨接缝折叠之后的修补：一个输出三角形的角可能落在"别的 UV 岛"的那份顶点上（接缝两侧同一个位置有两三份顶点，UV 各不相同），
 * 整个三角形就去采别的岛的贴图——生成的模型 UV 岛很碎，减狠了身上一道道错色。
 * 修法：输出三角形找离它最近、朝向一致的原三角形，认它所在的岛（原网格按顶点下标连通的一片）；
 * 每个角在同位置的几份顶点里挑属于这个岛的那份（没有就留原样）。几何不变，只换顶点的那一份。
 * 程序化道具同理：硬边两侧的顶点是几份，挑回这一面的那份，平面的法线和顶点色就回来了
 */
export async function fixSeamCorners(mesh: MeshData, original: Uint32Array, simplified: Uint32Array, extra: NewVerts | null = null): Promise<{ indices: Uint32Array; changed: number; added: number }> {
  const { MeshoptSimplifier } = await import('meshoptimizer');
  await MeshoptSimplifier.ready;
  const P = mesh.positions;
  const remap = MeshoptSimplifier.generatePositionRemap(P, 3);
  // 同位置的几份顶点
  const copies = new Map<number, number[]>();
  const used = new Set(original);
  for (const v of used) {
    const c = remap[v]!;
    let l = copies.get(c);
    if (l === undefined) copies.set(c, (l = []));
    l.push(v);
  }
  // 岛：原三角形按顶点下标连通（并查集）
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let y = x;
    while (parent.get(y) !== r) {
      const n = parent.get(y)!;
      parent.set(y, r);
      y = n;
    }
    return r;
  };
  for (const v of used) parent.set(v, v);
  for (let t = 0; t < original.length; t += 3) {
    const a = find(original[t]!);
    const b = find(original[t + 1]!);
    const c = find(original[t + 2]!);
    parent.set(b, a);
    parent.set(c, a);
  }
  const island = (v: number): number => find(v);
  // 原三角形的中心和法线，放进网格桶里找最近
  const nt = original.length / 3;
  const cen = new Float32Array(nt * 3);
  const nor = new Float32Array(nt * 3);
  const faceOf = (idx: Uint32Array, t: number, c: Float32Array | number[], n: Float32Array | number[], o = 0): void => {
    const a = idx[t * 3]! * 3, b = idx[t * 3 + 1]! * 3, d = idx[t * 3 + 2]! * 3;
    for (let k = 0; k < 3; k++) c[o + k] = (P[a + k]! + P[b + k]! + P[d + k]!) / 3;
    const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!;
    const vx = P[d]! - P[a]!, vy = P[d + 1]! - P[a + 1]!, vz = P[d + 2]! - P[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    n[o] = nx / len;
    n[o + 1] = ny / len;
    n[o + 2] = nz / len;
  };
  for (let t = 0; t < nt; t++) faceOf(original, t, cen, nor, t * 3);
  const b = computeBounds(P);
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  const cell = size / 48;
  const key = (x: number, y: number, z: number): number => ((Math.floor(x / cell) + 512) * 1024 + (Math.floor(y / cell) + 512)) * 1024 + (Math.floor(z / cell) + 512);
  const grid = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    const k = key(cen[t * 3]!, cen[t * 3 + 1]!, cen[t * 3 + 2]!);
    let l = grid.get(k);
    if (l === undefined) grid.set(k, (l = []));
    l.push(t);
  }
  const out = Uint32Array.from(simplified);
  const c = [0, 0, 0];
  const n = [0, 0, 0];
  let changed = 0;
  let added = 0;
  const UV = mesh.uvs;
  const madeFor = new Map<string, number>();
  /** 角 v 投到岛 want 上离它最近的原三角形，按重心坐标插出 UV；找不到返回 null */
  const projectUv = (v: number, want: number): [number, number] | null => {
    if (!UV) return null;
    const px = P[v * 3]!, py = P[v * 3 + 1]!, pz = P[v * 3 + 2]!;
    const cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
    let best: [number, number] | null = null;
    let bd = Infinity;
    for (let dx = -3; dx <= 3; dx++)
      for (let dy = -3; dy <= 3; dy++)
        for (let dz = -3; dz <= 3; dz++) {
          const l = grid.get(((cx + dx + 512) * 1024 + (cy + dy + 512)) * 1024 + (cz + dz + 512));
          if (l === undefined) continue;
          for (const o of l) {
            const a = original[o * 3]!, b = original[o * 3 + 1]!, d = original[o * 3 + 2]!;
            if (island(a) !== want) continue;
            const w = closestBary(P, a, b, d, px, py, pz);
            if (w.dist2 < bd) {
              bd = w.dist2;
              best = [UV[a * 2]! * w.u + UV[b * 2]! * w.v + UV[d * 2]! * w.w, UV[a * 2 + 1]! * w.u + UV[b * 2 + 1]! * w.v + UV[d * 2 + 1]! * w.w];
            }
          }
        }
    return best;
  };
  for (let t = 0; t < out.length / 3; t++) {
    faceOf(out, t, c, n);
    let best = -1;
    let bd = Infinity;
    for (let r = 1; r <= 3 && best < 0; r++) {
      const cx = Math.floor(c[0]! / cell), cy = Math.floor(c[1]! / cell), cz = Math.floor(c[2]! / cell);
      for (let dx = -r; dx <= r; dx++)
        for (let dy = -r; dy <= r; dy++)
          for (let dz = -r; dz <= r; dz++) {
            const l = grid.get(((cx + dx + 512) * 1024 + (cy + dy + 512)) * 1024 + (cz + dz + 512));
            if (l === undefined) continue;
            for (const o of l) {
              if (nor[o * 3]! * n[0]! + nor[o * 3 + 1]! * n[1]! + nor[o * 3 + 2]! * n[2]! < 0.2) continue;
              const d = (cen[o * 3]! - c[0]!) ** 2 + (cen[o * 3 + 1]! - c[1]!) ** 2 + (cen[o * 3 + 2]! - c[2]!) ** 2;
              if (d < bd) {
                bd = d;
                best = o;
              }
            }
          }
    }
    if (best < 0) continue;
    const want = island(original[best * 3]!);
    for (let k = 0; k < 3; k++) {
      const v = out[t * 3 + k]!;
      if (island(v) === want) continue;
      const alt = copies.get(remap[v]!)?.find((x) => island(x) === want);
      if (alt !== undefined) {
        out[t * 3 + k] = alt;
        changed++;
        continue;
      }
      if (extra === null) continue;
      // 这个位置在这个岛上没有顶点：补一个，UV 投到这个岛上
      const key2 = `${v}|${want}`;
      let made = madeFor.get(key2);
      if (made === undefined) {
        const uv = projectUv(v, want);
        if (uv === null) continue;
        made = extra.base + extra.src.length;
        extra.src.push(v);
        extra.uv.push(uv[0], uv[1]);
        madeFor.set(key2, made);
        added++;
      }
      out[t * 3 + k] = made;
      changed++;
    }
  }
  return { indices: out, changed, added };
}

/** 点到三角形 (a, b, d) 的最近点：重心坐标和距离的平方（Ericson《Real-Time Collision Detection》5.1.5） */
function closestBary(P: Float32Array, ia: number, ib: number, id: number, px: number, py: number, pz: number): { u: number; v: number; w: number; dist2: number } {
  const ax = P[ia * 3]!, ay = P[ia * 3 + 1]!, az = P[ia * 3 + 2]!;
  const abx = P[ib * 3]! - ax, aby = P[ib * 3 + 1]! - ay, abz = P[ib * 3 + 2]! - az;
  const acx = P[id * 3]! - ax, acy = P[id * 3 + 1]! - ay, acz = P[id * 3 + 2]! - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  const bary = (v: number, w: number): { u: number; v: number; w: number; dist2: number } => {
    const qx = ax + abx * v + acx * w, qy = ay + aby * v + acy * w, qz = az + abz * v + acz * w;
    return { u: 1 - v - w, v, w, dist2: (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2 };
  };
  if (d1 <= 0 && d2 <= 0) return bary(0, 0);
  const bpx = px - (ax + abx), bpy = py - (ay + aby), bpz = pz - (az + abz);
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bary(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return bary(d1 / (d1 - d3), 0);
  const cpx = px - (ax + acx), cpy = py - (ay + acy), cpz = pz - (az + acz);
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return bary(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return bary(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const t = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return bary(1 - t, t);
  }
  const den = 1 / (va + vb + vc);
  return bary(vb * den, vc * den);
}
