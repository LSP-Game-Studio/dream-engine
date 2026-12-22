// 形变：把捏脸、身材的滑杆值叠到角色的网格和骨架上，得到一副新的网格和骨架。
//
// 数据来自 <角色>.shapes（ShapeSet，资产工具 char-rig 在模型旁边有形变源文件时写出来）。一个滑杆是一组或两组位移：
// 'noselong-' 和 'noselong+' 是同一个滑杆的两头，滑杆值 v ∈ [-1, 1]，v < 0 用前一组、权重 -v，v > 0 用后一组、权重 v。
// 各滑杆的位移直接相加（线性），所以存的只是滑杆值，网格随时能重算。
//
// 约定：
//   · 只在换装、捏脸界面和进场景时算一次，不是逐帧的：在 CPU 上算完，调用方重新建网格、重新建 rig。
//   · 骨架必须是标准骨架那样静止旋转全为单位四元数的（fitHumanoid 出来的都是）：关节挪位置只改平移和逆绑定矩阵。
//   · 算完默认把人放回地面（最低的顶点回到它原来的高度，通常是 0），返回抬了多少和新的身高（最高的顶点）。
//   · 一个角色拆成几个文件（身体、头发、衣服各一个网格、各一个形变文件）时：先算身体，拿到 lift 和新骨架；
//     其余每件用同样的滑杆值、options.lift 给身体的那个值，骨架用身体算出来的（各件文件里的关节位移是同一份）。
//   · 不改传进来的数据；没有任何滑杆有值时返回的网格、骨架就是传进来的那两个对象。
//   · 纯函数、不依赖 DOM / GPU。
import type { MeshData, ShapeData, ShapeSet, SkeletonData, Vec3 } from '@dream/format';

/** 一个滑杆：名字，和它两头各是 ShapeSet.shapes 里的哪一组（没有的一头是 -1） */
export interface ShapeSlider {
  name: string;
  neg: number;
  pos: number;
}

/** 滑杆值：滑杆名 → -1…1。没写的、写 0 的就是基础形 */
export type ShapeValues = Readonly<Record<string, number>>;

/** 文件里有哪些滑杆（按文件里的顺序） */
export function shapeSliders(set: ShapeSet): ShapeSlider[] {
  const out: ShapeSlider[] = [];
  const at = new Map<string, ShapeSlider>();
  set.shapes.forEach((s, i) => {
    const sign = s.name.slice(-1);
    if (sign !== '-' && sign !== '+') throw new Error(`形变 ${s.name} 的名字要以 - 或 + 结尾`);
    const name = s.name.slice(0, -1);
    let sl = at.get(name);
    if (!sl) {
      sl = { name, neg: -1, pos: -1 };
      at.set(name, sl);
      out.push(sl);
    }
    if (sign === '-') sl.neg = i;
    else sl.pos = i;
  });
  return out;
}

/** 滑杆值 → 每组形变的权重（只列出不为 0 的）。超出滑杆范围的值截到范围内；不认识的滑杆名忽略（存档比文件新、旧都能读） */
export function shapeWeights(set: ShapeSet, values: ShapeValues): { shape: ShapeData; weight: number }[] {
  const out: { shape: ShapeData; weight: number }[] = [];
  for (const sl of shapeSliders(set)) {
    const raw = values[sl.name];
    if (raw === undefined || !Number.isFinite(raw) || raw === 0) continue;
    const v = Math.max(sl.neg >= 0 ? -1 : 0, Math.min(sl.pos >= 0 ? 1 : 0, raw));
    if (v < 0) out.push({ shape: set.shapes[sl.neg]!, weight: -v });
    else if (v > 0) out.push({ shape: set.shapes[sl.pos]!, weight: v });
  }
  return out;
}

export interface ShapedCharacter {
  mesh: MeshData;
  skeleton: SkeletonData;
  /** 最高的顶点的高度（米）：给 rigFromSkeleton 的 height */
  height: number;
  /** 为了放回地面整体抬了多少（米） */
  lift: number;
}

export interface ApplyShapesOptions {
  /** 算完把最低的顶点放回它原来的高度（缺省 true） */
  ground?: boolean;
  /** 直接给抬多少（米），不自己量：拆成几件的角色，别的件跟着身体抬 */
  lift?: number;
}

function check(mesh: MeshData, skeleton: SkeletonData, set: ShapeSet): void {
  if (mesh.positions.length / 3 !== set.vertexCount) throw new Error(`形变文件 ${set.name} 和网格不配套：顶点 ${set.vertexCount} 对 ${mesh.positions.length / 3}`);
  if (skeleton.joints.length !== set.jointCount) throw new Error(`形变文件 ${set.name} 和骨架不配套：关节 ${set.jointCount} 对 ${skeleton.joints.length}`);
}

/** 位置相同的顶点并成一组（贴图接缝把一个点拆成了几个），以及每个点原来的法线和面是不是一致。每个网格算一次 */
const WELD = new WeakMap<Float32Array, { group: Uint32Array; count: number; agrees: Uint8Array }>();

function weldOf(mesh: MeshData): { group: Uint32Array; count: number; agrees: Uint8Array } {
  const hit = WELD.get(mesh.positions);
  if (hit) return hit;
  const P = mesh.positions;
  const n = P.length / 3;
  const group = new Uint32Array(n);
  const seen = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(P[i * 3]! * 1e5)},${Math.round(P[i * 3 + 1]! * 1e5)},${Math.round(P[i * 3 + 2]! * 1e5)}`;
    let id = seen.get(key);
    if (id === undefined) seen.set(key, (id = seen.size));
    group[i] = id;
  }
  const g = faceNormals(P, mesh.indices, group, seen.size);
  const agrees = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const k = group[i]! * 3;
    agrees[i] = mesh.normals[i * 3]! * g[k]! + mesh.normals[i * 3 + 1]! * g[k + 1]! + mesh.normals[i * 3 + 2]! * g[k + 2]! > 0.5 ? 1 : 0;
  }
  const out = { group, count: seen.size, agrees };
  WELD.set(mesh.positions, out);
  return out;
}

/** 每组顶点周围的面按面积加权的法线（单位长；周围没有面的是 0） */
function faceNormals(P: Float32Array, indices: Uint32Array | Uint16Array, group: Uint32Array, count: number): Float32Array {
  const g = new Float32Array(count * 3);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
    const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!;
    const vx = P[c]! - P[a]!, vy = P[c + 1]! - P[a + 1]!, vz = P[c + 2]! - P[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const q of [indices[t]!, indices[t + 1]!, indices[t + 2]!]) {
      const k = group[q]! * 3;
      g[k] = g[k]! + nx;
      g[k + 1] = g[k + 1]! + ny;
      g[k + 2] = g[k + 2]! + nz;
    }
  }
  for (let k = 0; k < g.length; k += 3) {
    const l = Math.hypot(g[k]!, g[k + 1]!, g[k + 2]!);
    if (l > 1e-20) {
      g[k] = g[k]! / l;
      g[k + 1] = g[k + 1]! / l;
      g[k + 2] = g[k + 2]! / l;
    }
  }
  return g;
}

/** 把滑杆值叠到网格和骨架上 */
export function applyShapes(mesh: MeshData, skeleton: SkeletonData, set: ShapeSet, values: ShapeValues, options: ApplyShapesOptions = {}): ShapedCharacter {
  check(mesh, skeleton, set);
  const active = shapeWeights(set, values);
  const n = set.vertexCount;
  let top = -Infinity;
  if (active.length === 0 && !options.lift) {
    for (let i = 1; i < n * 3; i += 3) top = Math.max(top, mesh.positions[i]!);
    return { mesh, skeleton, height: top, lift: 0 };
  }
  const positions = new Float32Array(mesh.positions);
  const normals = new Float32Array(mesh.normals);
  const outline = mesh.outlineNormals ? new Float32Array(mesh.outlineNormals) : undefined;
  // 关节的模型空间位置（静止旋转是单位四元数：一路把平移加下来）
  const nj = skeleton.joints.length;
  const world = new Float32Array(nj * 3);
  skeleton.joints.forEach((j, i) => {
    const q = j.rest.r;
    if (Math.abs(q[0]) + Math.abs(q[1]) + Math.abs(q[2]) > 1e-5) throw new Error(`骨架 ${skeleton.name} 的关节 ${j.name} 静止时带旋转，形变只支持静止旋转为单位四元数的骨架`);
    for (let c = 0; c < 3; c++) world[i * 3 + c] = j.rest.t[c]! + (j.parent >= 0 ? world[j.parent * 3 + c]! : 0);
  });
  const touched = new Uint8Array(n);
  let jointsMoved = false;
  for (const { shape, weight } of active) {
    const k = weight * shape.scale;
    const kn = weight / 64;
    const ids = shape.indices;
    for (let a = 0; a < ids.length; a++) {
      const v = ids[a]! * 3;
      const s = a * 3;
      positions[v] = positions[v]! + shape.positions[s]! * k;
      positions[v + 1] = positions[v + 1]! + shape.positions[s + 1]! * k;
      positions[v + 2] = positions[v + 2]! + shape.positions[s + 2]! * k;
      const dx = shape.normals[s]! * kn;
      const dy = shape.normals[s + 1]! * kn;
      const dz = shape.normals[s + 2]! * kn;
      normals[v] = normals[v]! + dx;
      normals[v + 1] = normals[v + 1]! + dy;
      normals[v + 2] = normals[v + 2]! + dz;
      if (outline) {
        outline[v] = outline[v]! + dx;
        outline[v + 1] = outline[v + 1]! + dy;
        outline[v + 2] = outline[v + 2]! + dz;
      }
      touched[ids[a]!] = 1;
    }
    if (shape.joints) {
      jointsMoved = true;
      for (let i = 0; i < nj * 3; i++) world[i] = world[i]! + shape.joints[i]! * weight;
    }
  }
  const unit = (arr: Float32Array, v: number): void => {
    const l = Math.hypot(arr[v]!, arr[v + 1]!, arr[v + 2]!);
    if (l > 1e-8) {
      arr[v] = arr[v]! / l;
      arr[v + 1] = arr[v + 1]! / l;
      arr[v + 2] = arr[v + 2]! / l;
    }
  };
  for (let i = 0; i < n; i++) {
    if (!touched[i]) continue;
    unit(normals, i * 3);
    if (outline) unit(outline, i * 3);
  }
  // 校正算反了的法线：几组形变的法线变化叠在一起，个别点（嘴角、鼻翼这类法线转得快的地方）会被带到朝里，
  // 画出来是一块怎么打光都黑的面。原来的法线和面是一致的点，叠完之后和新的面差得太多（夹角 > 53°）就改用面的法线。
  {
    const w = weldOf(mesh);
    const g = faceNormals(positions, mesh.indices, w.group, w.count);
    for (let i = 0; i < n; i++) {
      if (!touched[i]) continue;
      const k = w.group[i]! * 3;
      const d = normals[i * 3]! * g[k]! + normals[i * 3 + 1]! * g[k + 1]! + normals[i * 3 + 2]! * g[k + 2]!;
      // 原来就和面不一致的点（硬边、特意摆过法线的发片）只在彻底朝里时才改
      if (d < (w.agrees[i] ? 0.6 : -0.1) && (g[k]! !== 0 || g[k + 1]! !== 0 || g[k + 2]! !== 0)) {
        normals[i * 3] = g[k]!;
        normals[i * 3 + 1] = g[k + 1]!;
        normals[i * 3 + 2] = g[k + 2]!;
        if (outline) {
          outline[i * 3] = g[k]!;
          outline[i * 3 + 1] = g[k + 1]!;
          outline[i * 3 + 2] = g[k + 2]!;
        }
      }
    }
  }
  // 放回地面
  let low = Infinity;
  let was = Infinity;
  for (let i = 1; i < n * 3; i += 3) {
    low = Math.min(low, positions[i]!);
    was = Math.min(was, mesh.positions[i]!);
  }
  const lift = options.lift ?? (options.ground === false ? 0 : was - low);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 3; i += 3) {
    positions[i + 1] = positions[i + 1]! + lift;
    for (let c = 0; c < 3; c++) {
      const x = positions[i + c]!;
      if (x < min[c]!) min[c] = x;
      if (x > max[c]!) max[c] = x;
    }
  }
  const out: MeshData = { ...mesh, positions, normals, bounds: { min, max } };
  if (outline) out.outlineNormals = outline;
  if (!jointsMoved && lift === 0) return { mesh: out, skeleton, height: max[1], lift };
  for (let i = 0; i < nj; i++) world[i * 3 + 1] = world[i * 3 + 1]! + lift;
  const inverseBind = new Float32Array(skeleton.inverseBind);
  const joints = skeleton.joints.map((j, i) => {
    const t: Vec3 = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      t[c] = world[i * 3 + c]! - (j.parent >= 0 ? world[j.parent * 3 + c]! : 0);
      inverseBind[i * 16 + 12 + c] = -world[i * 3 + c]!;
    }
    return { ...j, rest: { ...j.rest, t } };
  });
  return { mesh: out, skeleton: { ...skeleton, joints, inverseBind }, height: max[1], lift };
}

/**
 * 把几件藏起来：去掉三个顶点都属于这几件的三角形（顶点不动，所以形变、蒙皮照旧能用）。
 * parts 里没有的名字忽略。什么都没藏时返回传进来的网格。
 */
export function hideParts(mesh: MeshData, set: ShapeSet, hidden: readonly string[]): MeshData {
  const off = new Uint8Array(set.parts.length);
  let any = false;
  for (const name of hidden) {
    const i = set.parts.indexOf(name);
    if (i >= 0) {
      off[i] = 1;
      any = true;
    }
  }
  if (!any) return mesh;
  const part = set.part;
  const indices = new Uint32Array(mesh.indices.length);
  let w = 0;
  const submeshes = mesh.submeshes.map((sm) => {
    const start = w;
    for (let i = sm.start; i < sm.start + sm.count; i += 3) {
      const a = mesh.indices[i]!;
      const b = mesh.indices[i + 1]!;
      const c = mesh.indices[i + 2]!;
      if (off[part[a]!] && off[part[b]!] && off[part[c]!]) continue;
      indices[w++] = a;
      indices[w++] = b;
      indices[w++] = c;
    }
    return { ...sm, start, count: w - start };
  });
  return { ...mesh, indices: indices.slice(0, w), submeshes };
}

/**
 * 按件染色：返回带顶点色的网格，tints 里写了的件乘上给的颜色（线性空间），没写的是白色。
 * 顶点色和贴图相乘，所以只能往深里染、改色相有限；贴图本身颜色浅的件（白布、皮肤）染出来最准。
 */
export function tintParts(mesh: MeshData, set: ShapeSet, tints: Readonly<Record<string, readonly [number, number, number]>>): MeshData {
  const n = set.vertexCount;
  if (mesh.positions.length / 3 !== n) throw new Error(`形变文件 ${set.name} 和网格不配套`);
  const colors = mesh.colors ? new Float32Array(mesh.colors) : new Float32Array(n * 4).fill(1);
  const table = set.parts.map((name) => tints[name]);
  for (let i = 0; i < n; i++) {
    const t = table[set.part[i]!];
    if (!t) continue;
    colors[i * 4] = colors[i * 4]! * t[0];
    colors[i * 4 + 1] = colors[i * 4 + 1]! * t[1];
    colors[i * 4 + 2] = colors[i * 4 + 2]! * t[2];
  }
  return { ...mesh, colors };
}
