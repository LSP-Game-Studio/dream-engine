// glTF（gltf-transform 的 Document）→ ModelData。
//
// 输出约定（与 packages/format 一致）：
//  - 右手系、Y 向上、米。glTF 本身就是这个约定；模型朝向由调用方用 transformModel 归一。
//  - 所有图元并成一个 MeshData，按材质分 submesh。顶点位置已经烘到"静止姿势下的世界空间"。
//  - UV 沿用 glTF 约定：(0,0) 在图片左上角，v 向下。
//  - 骨架：所有 skin 的关节、它们的祖先、以及挂在下面的非网格节点（挂点、辅助点）并成一副，
//    父在子前（先序）。骨架之上不是关节、也没被动画驱动的祖先节点（RootNode、Armature 之类）会被"折叠"：
//    它们的平移旋转并进根关节，它们的等比缩放沿层级推下去（子关节的平移乘缩放），所以输出里没有额外的缩放节点。
//  - 逆绑定按 glTF 的蒙皮公式精确换算，不假设"静止姿势 = 绑定姿势"。
//  - 片段：LINEAR 采样器原样保留关键帧；STEP 在每个台阶末尾补一帧，形状不变；CUBICSPLINE 以 30fps 重采样；
//    恒定且等于静止姿势的轨道丢弃，恒定但不等于静止姿势的压成首尾两帧。
import type { Accessor, Document, Material, Node, Primitive, Skin, Texture } from '@gltf-transform/core';
import type {
  AssetSource,
  ClipData,
  ClipMarker,
  JointData,
  JointTracks,
  MaterialData,
  MeshData,
  ModelData,
  Quat,
  SkeletonData,
  SocketData,
  SubMesh,
  TextureData,
  Track,
  Transform,
  Vec3,
} from '@dream/format';
import {
  mat4Decompose,
  mat4FromTransform,
  mat4FromTrs,
  mat4Identity,
  mat4Invert,
  mat4Mul,
  quatMul,
  quatNormalize,
  quatRotate,
  transformPoint,
  type Mat4,
} from './math';
import { computeOutlineNormals } from './outline';
import { encodeTexture, type TextureInfo, type TextureOptions, type TextureRole } from './textures';

export interface SocketSpec {
  name: string;
  /** 关节名 */
  joint: string;
  offset?: Partial<Transform>;
}

export interface ConvertOptions {
  name: string;
  source: AssetSource;
  texture?: TextureOptions;
  /** 所有材质的 outline 标志，缺省 true */
  outline?: boolean;
  /** 所有材质的 unlit 标志，缺省不写 */
  unlit?: boolean;
  /** 留下法线贴图和遮蔽 / 粗糙度 / 金属度贴图，连同粗糙度、金属度的系数写进材质（缺省不留：只要底色） */
  pbr?: boolean;
  /**
   * 不按物理参数画、但留下法线贴图（卡通画法的材质带法线贴图：引擎的卡通着色见了就用，色阶里出得来衣褶和甲片的边）。
   * pbr 时本来就留，这一项不用写
   */
  normalMap?: boolean;
  /** 是否计算 outlineNormals，缺省 true（百万面的原始模型先关掉，减面后再算） */
  outlineNormals?: boolean;
  /** 是否保留顶点色，缺省 true */
  keepColors?: boolean;
  /** 片段是否循环。返回 undefined 时看动画 extras.loop，再没有就按名字猜 */
  loopOf?: (clipName: string) => boolean | undefined;
  /** 给片段补标记（转换完成、骨架就绪后调用） */
  markersOf?: (clip: ClipData, skeleton: SkeletonData) => ClipMarker[];
  /** 只保留这些片段；缺省全要 */
  clipFilter?: (clipName: string) => boolean;
  /** 挂点；指到不存在的关节时忽略并告警 */
  sockets?: SocketSpec[];
  /** 重采样帧率（仅 CUBICSPLINE 用），缺省 30 */
  resampleFps?: number;
}

export interface ConvertReport {
  warnings: string[];
  /** 被折叠掉的祖先节点名 */
  collapsedNodes: string[];
  /** 折叠时推下去的等比缩放（每个根关节一个） */
  rootScales: number[];
  /** 各 skin 里"静止姿势世界矩阵 × 逆绑定"的最大不一致（0 表示静止姿势就是绑定姿势） */
  bindPoseMismatch: number;
  textures: (TextureInfo & { name: string; bytes: number })[];
  droppedTextures: string[];
  /** 每顶点影响数的最大值（归一到 4 之前） */
  maxInfluences: number;
}

const LOOP_NAME = /^(idle|run|walk|fight|ride|float|sit|dig|fish|pick|drop$|specialidle|loop)/i;

function readVec(acc: Accessor, width: number): Float32Array {
  const count = acc.getCount();
  const size = acc.getElementSize();
  const out = new Float32Array(count * width);
  const raw = acc.getArray();
  if (raw instanceof Float32Array && size === width && !acc.getNormalized()) {
    out.set(raw.subarray(0, count * width));
    return out;
  }
  const el: number[] = [];
  for (let i = 0; i < count; i++) {
    acc.getElement(i, el); // 归一化整数在这里被解码成浮点
    for (let k = 0; k < width; k++) out[i * width + k] = k < size ? el[k]! : k === 3 ? 1 : 0;
  }
  return out;
}

function nodeLocal(node: Node): Transform {
  return { t: [...node.getTranslation()] as Vec3, r: quatNormalize(node.getRotation()), s: [...node.getScale()] as Vec3 };
}

function parentOf(node: Node): Node | null {
  return node.getParentNode();
}

function nodeWorld(node: Node, cache: Map<Node, Mat4>): Mat4 {
  const hit = cache.get(node);
  if (hit) return hit;
  const local = mat4FromTransform(nodeLocal(node));
  const parent = parentOf(node);
  const world = parent ? mat4Mul(nodeWorld(parent, cache), local) : local;
  cache.set(node, world);
  return world;
}

function isUniform(s: Vec3): boolean {
  const m = Math.max(Math.abs(s[0]), Math.abs(s[1]), Math.abs(s[2]));
  return Math.abs(s[0] - s[1]) <= 1e-4 * m && Math.abs(s[1] - s[2]) <= 1e-4 * m && s[0] > 0;
}

interface SkelBuild {
  nodes: Node[];
  index: Map<Node, number>;
  joints: JointData[];
  /** 每个关节所在子树被推下去的等比缩放 */
  pushScale: number[];
  /** 根关节的折叠前置变换（非根为 undefined） */
  pre: (Transform | undefined)[];
}

function buildSkeleton(doc: Document, skins: Skin[], report: ConvertReport): SkelBuild | undefined {
  const jointSet = new Set<Node>();
  for (const skin of skins) for (const j of skin.listJoints()) jointSet.add(j);
  if (jointSet.size === 0) return undefined;

  const animated = new Set<Node>();
  for (const anim of doc.getRoot().listAnimations()) {
    for (const ch of anim.listChannels()) {
      const n = ch.getTargetNode();
      if (n) animated.add(n);
    }
  }

  // 关节 + 祖先
  const included = new Set<Node>();
  for (const j of jointSet) {
    for (let n: Node | null = j; n; n = parentOf(n)) included.add(n);
  }
  // 再把挂在下面的非网格节点带上（挂点、辅助点）
  const addDescendants = (n: Node): void => {
    for (const c of n.listChildren()) {
      if (c.getMesh()) continue;
      included.add(c);
      addDescendants(c);
    }
  };
  for (const n of [...included]) addDescendants(n);

  // 折叠顶上的非关节、非动画祖先
  let roots: { node: Node; pre: Mat4 }[] = [...included].filter((n) => !parentOf(n) || !included.has(parentOf(n)!)).map((node) => {
    // 骨架之外的祖先（一般没有）也算进前置变换
    const p = parentOf(node);
    return { node, pre: p ? nodeWorld(p, new Map()) : mat4Identity() };
  });
  for (let changed = true; changed; ) {
    changed = false;
    const next: { node: Node; pre: Mat4 }[] = [];
    for (const r of roots) {
      if (!jointSet.has(r.node) && !animated.has(r.node)) {
        const m = mat4Mul(r.pre, mat4FromTransform(nodeLocal(r.node)));
        included.delete(r.node);
        report.collapsedNodes.push(r.node.getName());
        for (const c of r.node.listChildren()) if (included.has(c)) next.push({ node: c, pre: m });
        changed = true;
      } else next.push(r);
    }
    roots = next;
  }

  // 先序排列
  const nodes: Node[] = [];
  const index = new Map<Node, number>();
  const joints: JointData[] = [];
  const pushScale: number[] = [];
  const pre: (Transform | undefined)[] = [];
  const usedNames = new Set<string>();
  const visit = (node: Node, parent: number, scale: number, rootPre: Transform | undefined): void => {
    const i = nodes.length;
    nodes.push(node);
    index.set(node, i);
    let name = node.getName() || `joint_${i}`;
    if (usedNames.has(name)) {
      let k = 2;
      while (usedNames.has(`${name}#${k}`)) k++;
      report.warnings.push(`关节重名：${name}，第二个改名为 ${name}#${k}`);
      name = `${name}#${k}`;
    }
    usedNames.add(name);
    const local = nodeLocal(node);
    const rest: Transform = rootPre
      ? { t: transformPoint(mat4FromTransform(rootPre), local.t), r: quatNormalize(quatMul(rootPre.r, local.r)), s: local.s }
      : { t: [local.t[0] * scale, local.t[1] * scale, local.t[2] * scale], r: local.r, s: local.s };
    joints.push({ name, parent, rest });
    pushScale.push(scale);
    pre.push(rootPre);
    for (const c of node.listChildren()) if (included.has(c)) visit(c, i, scale, undefined);
  };
  for (const r of roots) {
    const d = mat4Decompose(r.pre);
    if (!isUniform(d.s)) {
      report.warnings.push(`根节点 ${r.node.getName()} 之上的缩放不是等比的 (${d.s.map((v) => v.toFixed(4)).join(', ')})，按 x 分量处理`);
    }
    const s = Math.abs(d.s[0]);
    report.rootScales.push(s);
    visit(r.node, -1, s, { t: d.t, r: d.r, s: [s, s, s] });
  }
  return { nodes, index, joints, pushScale, pre };
}

function restWorldMatrices(joints: JointData[]): Mat4[] {
  const out: Mat4[] = [];
  for (let i = 0; i < joints.length; i++) {
    const local = mat4FromTransform(joints[i]!.rest);
    const p = joints[i]!.parent;
    out.push(p >= 0 ? mat4Mul(out[p]!, local) : local);
  }
  return out;
}

interface Chunk {
  material: number;
  positions: Float32Array;
  normals: Float32Array | undefined;
  uvs: Float32Array | undefined;
  colors: Float32Array | undefined;
  joints: Uint16Array | undefined;
  weights: Float32Array | undefined;
  indices: Uint32Array;
}

function triangleIndices(prim: Primitive, vertexCount: number, warnings: string[]): Uint32Array | undefined {
  const mode = prim.getMode();
  const src = prim.getIndices();
  const idx = src ? Uint32Array.from(src.getArray() as ArrayLike<number>) : Uint32Array.from({ length: vertexCount }, (_, i) => i);
  if (mode === 4) return idx.subarray(0, idx.length - (idx.length % 3));
  if (mode === 5) {
    const out: number[] = [];
    for (let i = 0; i + 2 < idx.length; i++) {
      if (i % 2 === 0) out.push(idx[i]!, idx[i + 1]!, idx[i + 2]!);
      else out.push(idx[i + 1]!, idx[i]!, idx[i + 2]!);
    }
    return Uint32Array.from(out);
  }
  if (mode === 6) {
    const out: number[] = [];
    for (let i = 1; i + 1 < idx.length; i++) out.push(idx[0]!, idx[i]!, idx[i + 1]!);
    return Uint32Array.from(out);
  }
  warnings.push(`跳过非三角形图元（mode ${mode}）`);
  return undefined;
}

/** 面积加权的平滑法线（源数据没有法线时用） */
export function computeSmoothNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const out = new Float32Array(positions.length);
  for (let f = 0; f + 2 < indices.length; f += 3) {
    const a = indices[f]! * 3, b = indices[f + 1]! * 3, c = indices[f + 2]! * 3;
    const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) {
      out[i] = out[i]! + nx;
      out[i + 1] = out[i + 1]! + ny;
      out[i + 2] = out[i + 2]! + nz;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!);
    if (l > 1e-20) {
      out[i] = out[i]! / l;
      out[i + 1] = out[i + 1]! / l;
      out[i + 2] = out[i + 2]! / l;
    } else out[i + 1] = 1;
  }
  return out;
}

export function computeBounds(positions: Float32Array): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  if (positions.length === 0) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

/** 读蒙皮属性并归一到 4 个影响：取权重最大的 4 个，重新归一，按权重降序排。返回的关节下标还是 skin 内的下标。 */
function readSkinAttributes(prim: Primitive, vertexCount: number, report: ConvertReport): { joints: Uint16Array; weights: Float32Array } | undefined {
  const sets: { j: Float32Array; w: Float32Array }[] = [];
  for (let s = 0; s < 4; s++) {
    const j = prim.getAttribute(`JOINTS_${s}`), w = prim.getAttribute(`WEIGHTS_${s}`);
    if (!j || !w) break;
    const ja = new Float32Array(vertexCount * 4);
    const raw = j.getArray()!;
    for (let i = 0; i < vertexCount * 4; i++) ja[i] = raw[i]!;
    sets.push({ j: ja, w: readVec(w, 4) });
  }
  if (sets.length === 0) return undefined;
  const joints = new Uint16Array(vertexCount * 4);
  const weights = new Float32Array(vertexCount * 4);
  const pairs: [number, number][] = [];
  for (let i = 0; i < vertexCount; i++) {
    pairs.length = 0;
    for (const set of sets) {
      for (let k = 0; k < 4; k++) {
        const w = set.w[i * 4 + k]!;
        if (!(w > 0)) continue;
        const j = set.j[i * 4 + k]!;
        const same = pairs.find((p) => p[0] === j);
        if (same) same[1] += w;
        else pairs.push([j, w]);
      }
    }
    if (pairs.length > report.maxInfluences) report.maxInfluences = pairs.length;
    pairs.sort((a, b) => b[1] - a[1]);
    const top = pairs.slice(0, 4);
    let sum = 0;
    for (const p of top) sum += p[1];
    if (sum <= 0) {
      // 没有任何权重：绑到 skin 的第 0 个关节，至少不会塌到原点
      joints[i * 4] = 0;
      weights[i * 4] = 1;
      continue;
    }
    for (let k = 0; k < top.length; k++) {
      joints[i * 4 + k] = top[k]![0];
      weights[i * 4 + k] = top[k]![1] / sum;
    }
  }
  return { joints, weights };
}

function slerpKeys(values: Float32Array): void {
  // 相邻关键帧的四元数取同半球，下游用 nlerp 也不会绕远路
  for (let i = 0; i < values.length; i += 4) {
    const l = Math.hypot(values[i]!, values[i + 1]!, values[i + 2]!, values[i + 3]!) || 1;
    let sign = 1 / l;
    if (i >= 4) {
      const dot = values[i]! * values[i - 4]! + values[i + 1]! * values[i - 3]! + values[i + 2]! * values[i - 2]! + values[i + 3]! * values[i - 1]!;
      if (dot < 0) sign = -sign;
    }
    values[i] = values[i]! * sign;
    values[i + 1] = values[i + 1]! * sign;
    values[i + 2] = values[i + 2]! * sign;
    values[i + 3] = values[i + 3]! * sign;
  }
}

/** 把一个采样器变成线性关键帧 */
function samplerToLinear(times: Float32Array, values: Float32Array, width: 3 | 4, interpolation: string, fps: number): Track {
  if (interpolation === 'LINEAR' || times.length <= 1) {
    return { times: Float32Array.from(times), values: Float32Array.from(values.subarray(0, times.length * width)) };
  }
  if (interpolation === 'STEP') {
    // 阶跃不重采样：每个台阶末尾补一帧"旧值"，紧挨着下一帧的"新值"，线性插值下形状严格不变
    const eps = 1e-4;
    const outT: number[] = [], outV: number[] = [];
    for (let i = 0; i < times.length; i++) {
      if (i > 0 && times[i]! - times[i - 1]! > 2 * eps) {
        outT.push(times[i]! - eps);
        for (let k = 0; k < width; k++) outV.push(values[(i - 1) * width + k]!);
      }
      outT.push(times[i]!);
      for (let k = 0; k < width; k++) outV.push(values[i * width + k]!);
    }
    return { times: Float32Array.from(outT), values: Float32Array.from(outV) };
  }
  const t0 = times[0]!, t1 = times[times.length - 1]!;
  const n = Math.max(2, Math.round((t1 - t0) * fps) + 1);
  const outT = new Float32Array(n);
  const outV = new Float32Array(n * width);
  let seg = 0;
  for (let i = 0; i < n; i++) {
    const t = i === n - 1 ? t1 : t0 + i / fps;
    outT[i] = t;
    while (seg + 2 < times.length && times[seg + 1]! <= t) seg++;
    const ta = times[seg]!, tb = times[seg + 1]!;
    const dt = tb - ta;
    const u = dt > 0 ? Math.min(1, Math.max(0, (t - ta) / dt)) : 0;
    for (let k = 0; k < width; k++) {
      // CUBICSPLINE：每帧 [入切线, 值, 出切线]
      const p0 = values[(seg * 3 + 1) * width + k]!, m0 = values[(seg * 3 + 2) * width + k]! * dt;
      const p1 = values[((seg + 1) * 3 + 1) * width + k]!, m1 = values[(seg + 1) * 3 * width + k]! * dt;
      const u2 = u * u, u3 = u2 * u;
      outV[i * width + k] = (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1;
    }
  }
  return { times: outT, values: outV };
}

function isConstant(values: Float32Array, width: number, eps: number): boolean {
  for (let i = width; i < values.length; i++) {
    if (Math.abs(values[i]! - values[i % width]!) > eps) return false;
  }
  return true;
}

function quatClose(a: ArrayLike<number>, b: ArrayLike<number>, eps: number): boolean {
  const dot = Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!);
  return 1 - dot < eps;
}

function convertClips(doc: Document, skel: SkelBuild, options: ConvertOptions, report: ConvertReport): ClipData[] {
  const fps = options.resampleFps ?? 30;
  const clips: ClipData[] = [];
  const usedNames = new Set<string>();
  doc.getRoot().listAnimations().forEach((anim, ai) => {
    let name = anim.getName() || `clip_${ai}`;
    if (options.clipFilter && !options.clipFilter(name)) return;
    if (usedNames.has(name)) {
      report.warnings.push(`片段重名：${name}`);
      name = `${name}_${ai}`;
    }
    usedNames.add(name);

    let tMin = Infinity, tMax = -Infinity;
    const perJoint = new Map<number, JointTracks>();
    const constantTracks = new Set<Track>();
    for (const ch of anim.listChannels()) {
      const node = ch.getTargetNode();
      const sampler = ch.getSampler();
      const path = ch.getTargetPath();
      const input = sampler?.getInput(), output = sampler?.getOutput();
      if (!node || !sampler || !input || !output || !path || path === 'weights') continue;
      const times = readVec(input, 1);
      if (times.length === 0) continue;
      tMin = Math.min(tMin, times[0]!);
      tMax = Math.max(tMax, times[times.length - 1]!);
      const j = skel.index.get(node);
      if (j === undefined) continue; // 骨架之外的节点（网格节点等）
      const width = path === 'rotation' ? 4 : 3;
      const track = samplerToLinear(times, readVec(output, width), width, sampler.getInterpolation(), fps);
      const rest = skel.joints[j]!.rest;
      const pre = skel.pre[j];
      const v = track.values;
      if (path === 'translation') {
        if (pre) {
          const m = mat4FromTransform(pre);
          for (let i = 0; i < v.length; i += 3) v.set(transformPoint(m, v.subarray(i, i + 3)), i);
        } else {
          const s = skel.pushScale[j]!;
          if (s !== 1) for (let i = 0; i < v.length; i++) v[i] = v[i]! * s;
        }
      } else if (path === 'rotation') {
        if (pre) for (let i = 0; i < v.length; i += 4) v.set(quatMul(pre.r, v.subarray(i, i + 4)), i);
        slerpKeys(v);
      }
      // 恒定轨道：等于静止姿势就丢掉，否则压成首尾两帧
      const key = path === 'translation' ? 't' : path === 'rotation' ? 'r' : 's';
      let out: Track | undefined = track;
      if (isConstant(v, width, 1e-5)) {
        const first = v.subarray(0, width);
        const restValue = key === 't' ? rest.t : key === 'r' ? rest.r : rest.s;
        const same = key === 'r' ? quatClose(first, restValue, 1e-7) : Math.max(...Array.from(first, (x, k) => Math.abs(x - restValue[k]!))) < 1e-5;
        out = same ? undefined : { times: new Float32Array(2), values: Float32Array.from([...first, ...first]) };
        if (out) constantTracks.add(out);
      }
      if (!out) continue;
      let jt = perJoint.get(j);
      if (!jt) perJoint.set(j, (jt = { joint: j }));
      jt[key] = out;
    }
    if (!Number.isFinite(tMin)) return; // 没有任何通道
    const duration = Math.max(0, tMax - tMin);
    const tracks = [...perJoint.values()].sort((a, b) => a.joint - b.joint);
    for (const jt of tracks) {
      for (const tr of [jt.t, jt.r, jt.s]) {
        if (!tr) continue;
        if (constantTracks.has(tr)) {
          tr.times[0] = 0;
          tr.times[1] = duration;
        } else if (tMin !== 0) {
          for (let i = 0; i < tr.times.length; i++) tr.times[i] = Math.max(0, tr.times[i]! - tMin);
        }
      }
    }
    const extras = anim.getExtras() as { loop?: unknown };
    const loop = options.loopOf?.(name) ?? (typeof extras.loop === 'boolean' ? extras.loop : LOOP_NAME.test(name));
    clips.push({ name, duration, loop, tracks, markers: [] });
  });
  return clips;
}

/**
 * 拼一张遮蔽（r）/ 粗糙度（g）/ 金属度（b）贴图。occlusion：
 *   'same' 遮蔽就在这张图的 r 里（原样）；'only' 这张图只是遮蔽图（g、b 填满，让系数说了算）；
 *   一张别的图：取它的 r 换进来（缩到一样大）；null 没有遮蔽图（r 填满）
 */
async function composeOrm(image: Uint8Array, occlusion: Uint8Array | 'same' | 'only' | null): Promise<Uint8Array> {
  if (occlusion === 'same') return image;
  const sharp = (await import('sharp')).default;
  const { data, info } = await sharp(image, { failOn: 'none' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  if (occlusion === 'only') {
    for (let i = 0; i < n; i++) data[i * 3 + 1] = data[i * 3 + 2] = 255;
  } else if (occlusion === null) {
    for (let i = 0; i < n; i++) data[i * 3] = 255;
  } else {
    const occ = await sharp(occlusion, { failOn: 'none' }).resize(info.width, info.height, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
    for (let i = 0; i < n; i++) data[i * 3] = occ[i * 3]!;
  }
  const out = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function convertMaterial(mat: Material | null, textureIndex: (t: Texture, role?: TextureRole, occlusion?: Texture | 'only' | null) => number, options: ConvertOptions, report: ConvertReport): MaterialData {
  if (!mat) {
    return { name: 'default', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: options.outline ?? true, ...(options.unlit !== undefined ? { unlit: options.unlit } : {}) };
  }
  const mode = mat.getAlphaMode();
  if (mode === 'BLEND') report.warnings.push(`材质 ${mat.getName()} 是 BLEND，格式只有 opaque / mask，按 mask(0.5) 处理`);
  const tex = mat.getBaseColorTexture();
  const f = mat.getBaseColorFactor();
  const out: MaterialData = {
    name: mat.getName() || 'material',
    baseColor: [f[0]!, f[1]!, f[2]!, f[3]!],
    alphaMode: mode === 'OPAQUE' ? 'opaque' : 'mask',
    doubleSided: mat.getDoubleSided(),
    outline: options.outline ?? true,
  };
  if (tex) out.texture = textureIndex(tex);
  if (out.alphaMode === 'mask') out.alphaCutoff = mode === 'MASK' ? mat.getAlphaCutoff() : 0.5;
  if (options.unlit !== undefined) out.unlit = options.unlit;
  if (options.pbr) {
    const normal = mat.getNormalTexture();
    if (normal) out.normalTexture = textureIndex(normal, 'normal');
    // glTF：金属粗糙度贴图的 g 是粗糙度、b 是金属度，遮蔽贴图用 r——常常就是同一张图。不是同一张时把遮蔽并进 r
    const mr = mat.getMetallicRoughnessTexture();
    const occ = mat.getOcclusionTexture();
    if (mr) out.ormTexture = textureIndex(mr, 'orm', occ);
    // 只有遮蔽贴图时它的 g、b 不是粗糙度和金属度：那两个通道在编码时填满，让系数说了算
    else if (occ) out.ormTexture = textureIndex(occ, 'orm', 'only');
    out.roughness = mat.getRoughnessFactor();
    out.metallic = mat.getMetallicFactor();
    if (mat.getEmissiveTexture()) report.droppedTextures.push(`${mat.getName()}:emissive`);
  } else {
    const normal = mat.getNormalTexture();
    if (options.normalMap && normal) out.normalTexture = textureIndex(normal, 'normal');
    for (const [label, t] of [['normal', options.normalMap ? null : normal], ['metallicRoughness', mat.getMetallicRoughnessTexture()], ['occlusion', mat.getOcclusionTexture()], ['emissive', mat.getEmissiveTexture()]] as const) {
      if (t) report.droppedTextures.push(`${mat.getName()}:${label}`);
    }
  }
  return out;
}

export async function convertDocument(doc: Document, options: ConvertOptions): Promise<{ model: ModelData; report: ConvertReport }> {
  const report: ConvertReport = { warnings: [], collapsedNodes: [], rootScales: [], bindPoseMismatch: 0, textures: [], droppedTextures: [], maxInfluences: 0 };
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) throw new Error('glTF 里没有场景');

  const meshNodes: Node[] = [];
  scene.traverse((n) => {
    if (n.getMesh()) meshNodes.push(n);
  });
  const skins = [...new Set(meshNodes.map((n) => n.getSkin()).filter((s): s is Skin => !!s))];
  const skel = buildSkeleton(doc, skins, report);
  const worldCache = new Map<Node, Mat4>();

  // skin → 公共绑定矩阵 B、关节下标映射、逆绑定
  const invBind = skel ? new Float64Array(skel.joints.length * 16) : undefined;
  const invBindSet = skel ? new Uint8Array(skel.joints.length) : undefined;
  const skinInfo = new Map<Skin, { B: Mat4; remap: Uint16Array }>();
  if (skel && invBind && invBindSet) {
    for (const skin of skins) {
      const joints = skin.listJoints();
      const ibmAcc = skin.getInverseBindMatrices();
      const ibm = (k: number): Mat4 => {
        if (!ibmAcc) return mat4Identity();
        const el: number[] = [];
        ibmAcc.getElement(k, el);
        return Float64Array.from(el);
      };
      // B_k = 关节世界静止矩阵 × 逆绑定。静止姿势等于绑定姿势时所有 B_k 相同。
      const Bs = joints.map((j, k) => mat4Mul(nodeWorld(j, worldCache), ibm(k)));
      const B = Bs[0]!;
      for (const b of Bs) for (let e = 0; e < 16; e++) report.bindPoseMismatch = Math.max(report.bindPoseMismatch, Math.abs(b[e]! - B[e]!));
      const Binv = mat4Invert(B);
      const remap = new Uint16Array(joints.length);
      joints.forEach((j, k) => {
        const idx = skel.index.get(j);
        if (idx === undefined) throw new Error(`skin 关节 ${j.getName()} 不在骨架里`);
        remap[k] = idx;
        // invBind' = S(s) × IBM × B⁻¹
        const s = skel.pushScale[idx]!;
        const m = mat4Mul(mat4FromTrs([0, 0, 0], [0, 0, 0, 1], [s, s, s]), mat4Mul(ibm(k), Binv));
        if (invBindSet[idx]) {
          let diff = 0;
          for (let e = 0; e < 16; e++) diff = Math.max(diff, Math.abs(m[e]! - invBind[idx * 16 + e]!));
          if (diff > 1e-3) report.warnings.push(`关节 ${j.getName()} 在不同 skin 里的逆绑定不一致（差 ${diff.toExponential(2)}），用了第一个`);
        } else {
          invBind.set(m, idx * 16);
          invBindSet[idx] = 1;
        }
      });
      skinInfo.set(skin, { B, remap });
    }
    // 没进任何 skin 的关节：逆绑定 = 静止世界矩阵的逆
    const world = restWorldMatrices(skel.joints);
    for (let i = 0; i < skel.joints.length; i++) {
      if (!invBindSet[i]) invBind.set(mat4Invert(world[i]!), i * 16);
    }
  }

  // 材质与贴图
  const materials: MaterialData[] = [];
  const materialIndex = new Map<Material | null, number>();
  // 同一张图当不同的用途（底色 / 法线 / 遮蔽粗糙金属）要各存一份：编码不一样
  const textureList: { t: Texture; role: TextureRole; occlusion: Texture | 'only' | null }[] = [];
  const textureIndex = (t: Texture, role: TextureRole = 'color', occlusion: Texture | 'only' | null = null): number => {
    let i = textureList.findIndex((e) => e.t === t && e.role === role && e.occlusion === occlusion);
    if (i < 0) {
      i = textureList.length;
      textureList.push({ t, role, occlusion });
    }
    return i;
  };
  const materialOf = (mat: Material | null): number => {
    let i = materialIndex.get(mat);
    if (i === undefined) {
      i = materials.length;
      materials.push(convertMaterial(mat, textureIndex, options, report));
      materialIndex.set(mat, i);
    }
    return i;
  };

  // 图元 → 烘到世界空间的分块
  const chunks: Chunk[] = [];
  for (const node of meshNodes) {
    const mesh = node.getMesh()!;
    const skin = node.getSkin();
    const info = skin ? skinInfo.get(skin) : undefined;
    for (const prim of mesh.listPrimitives()) {
      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const count = posAcc.getCount();
      const indices = triangleIndices(prim, count, report.warnings);
      if (!indices || indices.length === 0) continue;
      const mat = prim.getMaterial();
      const material = materialOf(mat);
      const positions = readVec(posAcc, 3);
      const nAcc = prim.getAttribute('NORMAL');
      let normals = nAcc ? readVec(nAcc, 3) : undefined;
      const texCoord = mat?.getBaseColorTextureInfo()?.getTexCoord() ?? 0;
      const uvAcc = prim.getAttribute(`TEXCOORD_${texCoord}`) ?? prim.getAttribute('TEXCOORD_0');
      const uvs = uvAcc ? readVec(uvAcc, 2) : undefined;
      const cAcc = options.keepColors === false ? null : prim.getAttribute('COLOR_0');
      const colors = cAcc ? readVec(cAcc, 4) : undefined;
      let joints: Uint16Array | undefined;
      let weights: Float32Array | undefined;

      let bake: Mat4;
      if (info && skel) {
        const sk = readSkinAttributes(prim, count, report);
        if (sk) {
          joints = sk.joints;
          weights = sk.weights;
          for (let i = 0; i < joints.length; i++) joints[i] = weights[i]! > 0 ? info.remap[joints[i]!]! : 0;
        } else report.warnings.push(`网格 ${mesh.getName()} 挂了 skin 却没有 JOINTS_0/WEIGHTS_0`);
        bake = info.B;
      } else {
        bake = nodeWorld(node, worldCache);
        if (skel) {
          // 骨架模型里的刚性网格：绑到最近的关节祖先，找不到就绑根
          let j = 0;
          for (let n: Node | null = parentOf(node); n; n = parentOf(n)) {
            const idx = skel.index.get(n);
            if (idx !== undefined) {
              j = idx;
              break;
            }
          }
          joints = new Uint16Array(count * 4);
          weights = new Float32Array(count * 4);
          for (let i = 0; i < count; i++) {
            joints[i * 4] = j;
            weights[i * 4] = 1;
          }
          report.warnings.push(`刚性网格 ${mesh.getName()} 整体绑到关节 ${skel.joints[j]!.name}`);
        }
      }
      if (skel && (!joints || !weights)) {
        joints = new Uint16Array(count * 4);
        weights = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) weights[i * 4] = 1;
      }

      // 位置乘 bake，法线乘 bake 的逆转置
      const nm = mat4Invert(bake);
      for (let i = 0; i < count; i++) {
        const p = transformPoint(bake, positions.subarray(i * 3, i * 3 + 3));
        positions[i * 3] = p[0];
        positions[i * 3 + 1] = p[1];
        positions[i * 3 + 2] = p[2];
        if (normals) {
          const x = normals[i * 3]!, y = normals[i * 3 + 1]!, z = normals[i * 3 + 2]!;
          const nx = nm[0]! * x + nm[1]! * y + nm[2]! * z;
          const ny = nm[4]! * x + nm[5]! * y + nm[6]! * z;
          const nz = nm[8]! * x + nm[9]! * y + nm[10]! * z;
          const l = Math.hypot(nx, ny, nz) || 1;
          normals[i * 3] = nx / l;
          normals[i * 3 + 1] = ny / l;
          normals[i * 3 + 2] = nz / l;
        }
      }
      // 镜像变换会翻转绕序
      const det = bake[0]! * (bake[5]! * bake[10]! - bake[6]! * bake[9]!) - bake[4]! * (bake[1]! * bake[10]! - bake[2]! * bake[9]!) + bake[8]! * (bake[1]! * bake[6]! - bake[2]! * bake[5]!);
      if (det < 0) {
        for (let f = 0; f + 2 < indices.length; f += 3) {
          const t = indices[f + 1]!;
          indices[f + 1] = indices[f + 2]!;
          indices[f + 2] = t;
        }
      }
      if (!normals) normals = computeSmoothNormals(positions, indices);
      chunks.push({ material, positions, normals, uvs, colors, joints, weights, indices });
    }
  }
  if (chunks.length === 0) throw new Error('glTF 里没有可用的三角形网格');

  // 合并成一个网格，按材质分段
  chunks.sort((a, b) => a.material - b.material);
  const vertexCount = chunks.reduce((n, c) => n + c.positions.length / 3, 0);
  const indexCount = chunks.reduce((n, c) => n + c.indices.length, 0);
  const anyUv = chunks.some((c) => c.uvs), anyColor = chunks.some((c) => c.colors);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = anyUv ? new Float32Array(vertexCount * 2) : undefined;
  const colors = anyColor ? new Float32Array(vertexCount * 4).fill(1) : undefined;
  const joints = skel ? new Uint16Array(vertexCount * 4) : undefined;
  const weights = skel ? new Float32Array(vertexCount * 4) : undefined;
  const indices = new Uint32Array(indexCount);
  const submeshes: SubMesh[] = [];
  let vo = 0, io = 0;
  for (const c of chunks) {
    positions.set(c.positions, vo * 3);
    normals.set(c.normals!, vo * 3);
    if (uvs && c.uvs) uvs.set(c.uvs, vo * 2);
    if (colors && c.colors) colors.set(c.colors, vo * 4);
    if (joints && c.joints) joints.set(c.joints, vo * 4);
    if (weights && c.weights) weights.set(c.weights, vo * 4);
    for (let i = 0; i < c.indices.length; i++) indices[io + i] = c.indices[i]! + vo;
    const last = submeshes[submeshes.length - 1];
    if (last && last.material === c.material) last.count += c.indices.length;
    else submeshes.push({ start: io, count: c.indices.length, material: c.material });
    vo += c.positions.length / 3;
    io += c.indices.length;
  }
  const mesh: MeshData = { name: options.name, positions, normals, indices, submeshes, bounds: computeBounds(positions) };
  if (uvs) mesh.uvs = uvs;
  if (colors) mesh.colors = colors;
  if (joints && weights) {
    mesh.joints = joints;
    mesh.weights = weights;
  }
  if (options.outlineNormals !== false) mesh.outlineNormals = computeOutlineNormals(positions, indices, undefined, normals);

  // 贴图
  const textures: TextureData[] = [];
  for (const { t, role, occlusion } of textureList) {
    let image = t.getImage();
    if (!image) throw new Error(`贴图 ${t.getName()} 没有图片数据`);
    if (role === 'orm') {
      const occ = occlusion === t ? 'same' : occlusion === 'only' || occlusion === null ? occlusion : occlusion.getImage();
      const composed: Uint8Array = await composeOrm(image, occ);
      image = composed as typeof image;
    }
    const tName = `${t.getName() || `texture_${textures.length}`}${role === 'color' ? '' : `_${role}`}`;
    const { texture, info } = await encodeTexture(tName, image, role === 'color', options.texture, role);
    textures.push(texture);
    report.textures.push({ name: tName, bytes: texture.bytes.byteLength, ...info });
  }

  const model: ModelData = { name: options.name, source: options.source, meshes: [mesh], materials, textures, clips: [] };
  if (skel && invBind) {
    const sockets: SocketData[] = [];
    for (const spec of options.sockets ?? []) {
      const j = skel.joints.findIndex((jt) => jt.name === spec.joint);
      if (j < 0) {
        report.warnings.push(`挂点 ${spec.name} 指向不存在的关节 ${spec.joint}`);
        continue;
      }
      sockets.push({ name: spec.name, joint: j, offset: { t: spec.offset?.t ?? [0, 0, 0], r: spec.offset?.r ?? [0, 0, 0, 1], s: spec.offset?.s ?? [1, 1, 1] } });
    }
    model.skeleton = { name: options.name, joints: skel.joints, inverseBind: Float32Array.from(invBind), sockets };
    model.clips = convertClips(doc, skel, options, report);
    if (options.markersOf) for (const clip of model.clips) clip.markers = options.markersOf(clip, model.skeleton);
  }
  return { model, report };
}

export interface RootTransform {
  /** 等比缩放，缺省 1 */
  scale?: number;
  /** 旋转，缺省单位四元数 */
  rotation?: Quat;
  /** 平移（缩放旋转之后），缺省 0 */
  translation?: Vec3;
}

/**
 * 对整个模型施加 p' = T + R·(s·p)：网格、骨架静止姿势、逆绑定、片段一起变，蒙皮结果严格等价。
 * 缩放沿层级推下去，不留在根关节上。原地修改并返回 model。
 */
export function transformModel(model: ModelData, xf: RootTransform): ModelData {
  const s = xf.scale ?? 1;
  const r = quatNormalize(xf.rotation ?? [0, 0, 0, 1]);
  const t = xf.translation ?? [0, 0, 0];
  const G = mat4FromTrs(t, r, [s, s, s]);
  for (const mesh of model.meshes) {
    const { positions, normals, outlineNormals } = mesh;
    for (let i = 0; i < positions.length; i += 3) positions.set(transformPoint(G, positions.subarray(i, i + 3)), i);
    for (const arr of [normals, outlineNormals]) {
      if (!arr) continue;
      for (let i = 0; i < arr.length; i += 3) arr.set(quatRotate(r, arr.subarray(i, i + 3)), i);
    }
    mesh.bounds = computeBounds(positions);
  }
  const sk = model.skeleton;
  if (!sk) return model;
  const isRoot = sk.joints.map((j) => j.parent < 0);
  sk.joints.forEach((j, i) => {
    if (isRoot[i]) {
      j.rest.t = transformPoint(G, j.rest.t);
      j.rest.r = quatNormalize(quatMul(r, j.rest.r));
    } else j.rest.t = [j.rest.t[0] * s, j.rest.t[1] * s, j.rest.t[2] * s];
  });
  // invBind' = S(s) × invBind × G⁻¹
  const Ginv = mat4Invert(G);
  const S = mat4FromTrs([0, 0, 0], [0, 0, 0, 1], [s, s, s]);
  for (let i = 0; i < sk.joints.length; i++) {
    const m = mat4Mul(S, mat4Mul(sk.inverseBind.subarray(i * 16, i * 16 + 16), Ginv));
    sk.inverseBind.set(m, i * 16);
  }
  for (const socket of sk.sockets) socket.offset.t = [socket.offset.t[0] * s, socket.offset.t[1] * s, socket.offset.t[2] * s];
  for (const clip of model.clips) {
    for (const jt of clip.tracks) {
      if (jt.t) {
        const v = jt.t.values;
        if (isRoot[jt.joint]) for (let i = 0; i < v.length; i += 3) v.set(transformPoint(G, v.subarray(i, i + 3)), i);
        else for (let i = 0; i < v.length; i++) v[i] = v[i]! * s;
      }
      if (jt.r && isRoot[jt.joint]) {
        const v = jt.r.values;
        for (let i = 0; i < v.length; i += 4) v.set(quatMul(r, v.subarray(i, i + 4)), i);
      }
    }
  }
  return model;
}

/** 三角形总数 */
export function triangleCount(model: ModelData): number {
  return model.meshes.reduce((n, m) => n + m.indices.length / 3, 0);
}
