// 把 Geo（三角形汤）收成 format 的 MeshData / ModelData：
// 去退化三角形 → 算着色法线（按平滑组）→ 算描边法线（跨硬边平均）→ 焊接 → 按材质分段 → 烘顶点 AO → 包围盒。
import type { Bounds, MaterialData, MeshData, ModelData, SubMesh } from '@dream/format';
import { Bvh } from './bvh';
import { type Geo, MAT_GLOW, MAT_TOON } from './geo';
import { hash3 } from './math';

/** 套件统一的三种材质，下标就是 Geo 里的材质号 */
export const KIT_MATERIALS: MaterialData[] = [
  { name: 'toon', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: true },
  { name: 'card', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: true, outline: false },
  { name: 'glow', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: true, outline: false, unlit: true },
];

export interface AoOptions {
  /** 每顶点射线数 */
  rays?: number;
  /** 遮蔽的最大作用距离（米） */
  distance?: number;
  /** 地面高度；null 表示没有地面（兵器） */
  ground?: number | null;
  /** 额外的遮挡体（比如屋顶压在楼身上） */
  extraOccluders?: Bvh[];
  /** 射线的起点沿法线抬多少（米）。缺省 0.012；脸、手这种几毫米的起伏要给小 */
  bias?: number;
}

export interface BuildMeshOptions {
  /** false 则不烘 AO（ao 省略） */
  ao?: AoOptions | false;
  /** 位置焊接精度（米） */
  weldEpsilon?: number;
}

const DEGENERATE_AREA2 = 1e-10; // |叉积| 的下限，约等于面积 0.5e-10 m²

/** 包围盒 */
export function computeBounds(positions: ArrayLike<number>): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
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

/**
 * 烘焙每顶点环境光遮蔽：从顶点沿法线半球按余弦分布射线，近处被挡得多就暗。
 * 返回 0..1，1 = 完全不遮蔽。采样方向由顶点位置哈希旋转，确定性。
 */
export function bakeAo(
  positions: ArrayLike<number>,
  normals: ArrayLike<number>,
  occluders: Bvh[],
  options: AoOptions = {},
): Float32Array {
  const rays = options.rays ?? 28;
  const maxDist = options.distance ?? 1.2;
  const ground = options.ground === undefined ? 0 : options.ground;
  const n = positions.length / 3;
  const ao = new Float32Array(n);
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));
  const bias = options.bias ?? 0.012;
  for (let i = 0; i < n; i++) {
    const px = positions[i * 3]!;
    const py = positions[i * 3 + 1]!;
    const pz = positions[i * 3 + 2]!;
    const nx = normals[i * 3]!;
    const ny = normals[i * 3 + 1]!;
    const nz = normals[i * 3 + 2]!;
    // 切线基
    let tx: number, ty: number, tz: number;
    if (Math.abs(ny) < 0.9) {
      // t = normalize(cross(up, n))
      tx = nz;
      ty = 0;
      tz = -nx;
    } else {
      tx = 0;
      ty = -nz;
      tz = ny;
    }
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;
    const rot = hash3(Math.round(px * 1000), Math.round(py * 1000), Math.round(pz * 1000), 7919) * Math.PI * 2;
    const ox = px + nx * bias;
    const oy = py + ny * bias;
    const oz = pz + nz * bias;
    let occ = 0;
    for (let s = 0; s < rays; s++) {
      const u = (s + 0.5) / rays;
      const r = Math.sqrt(u);
      const h = Math.sqrt(1 - u);
      const phi = s * GOLDEN + rot;
      const cx = r * Math.cos(phi);
      const cy = r * Math.sin(phi);
      const dx = tx * cx + bx * cy + nx * h;
      const dy = ty * cx + by * cy + ny * h;
      const dz = tz * cx + bz * cy + nz * h;
      let t = Infinity;
      for (const bvh of occluders) {
        const tt = bvh.raycast(ox, oy, oz, dx, dy, dz, maxDist);
        if (tt < t) t = tt;
      }
      if (ground !== null && dy < -1e-6) {
        const tg = Math.max(0, (ground - oy) / dy);
        if (tg < t) t = tg;
      }
      if (t < maxDist) occ += 1 - t / maxDist;
    }
    ao[i] = Math.min(1, Math.max(0, 1 - occ / rays));
  }
  return ao;
}

/** Geo → MeshData */
export function buildMesh(geo: Geo, name: string, options: BuildMeshOptions = {}): MeshData {
  const eps = options.weldEpsilon ?? 1e-4;
  const inv = 1 / eps;
  const triCountIn = geo.triCount;
  const P = geo.pos;

  // 1. 位置焊接成 posId
  const posIds = new Uint32Array(triCountIn * 3);
  const posMap = new Map<string, number>();
  const posList: number[] = [];
  for (let c = 0; c < triCountIn * 3; c++) {
    const x = P[c * 3]!;
    const y = P[c * 3 + 1]!;
    const z = P[c * 3 + 2]!;
    const key = `${Math.round(x * inv)},${Math.round(y * inv)},${Math.round(z * inv)}`;
    let id = posMap.get(key);
    if (id === undefined) {
      id = posList.length / 3;
      posMap.set(key, id);
      posList.push(x, y, z);
    }
    posIds[c] = id;
  }
  const posCount = posList.length / 3;

  // 2. 面法线、角度；丢掉退化三角形
  const keep: number[] = [];
  const faceN = new Float64Array(triCountIn * 3);
  const cornerAngle = new Float64Array(triCountIn * 3);
  for (let t = 0; t < triCountIn; t++) {
    const ia = posIds[t * 3]! * 3;
    const ib = posIds[t * 3 + 1]! * 3;
    const ic = posIds[t * 3 + 2]! * 3;
    if (ia === ib || ib === ic || ia === ic) continue;
    const ax = posList[ia]!, ay = posList[ia + 1]!, az = posList[ia + 2]!;
    const bx = posList[ib]!, by = posList[ib + 1]!, bz = posList[ib + 2]!;
    const cx = posList[ic]!, cy = posList[ic + 1]!, cz = posList[ic + 2]!;
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(nx, ny, nz);
    if (!(l > DEGENERATE_AREA2)) continue;
    faceN[t * 3] = nx / l;
    faceN[t * 3 + 1] = ny / l;
    faceN[t * 3 + 2] = nz / l;
    const ang = (ux: number, uy: number, uz: number, vx: number, vy: number, vz: number): number => {
      const d = (ux * vx + uy * vy + uz * vz) / (Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz) || 1);
      return Math.acos(Math.min(1, Math.max(-1, d)));
    };
    cornerAngle[t * 3] = ang(e1x, e1y, e1z, e2x, e2y, e2z);
    cornerAngle[t * 3 + 1] = ang(cx - bx, cy - by, cz - bz, ax - bx, ay - by, az - bz);
    cornerAngle[t * 3 + 2] = ang(ax - cx, ay - cy, az - cz, bx - cx, by - cy, bz - cz);
    keep.push(t);
  }

  // 3. 描边法线：同一位置上所有面的法线按夹角加权平均
  const outlineAcc = new Float64Array(posCount * 3);
  // 平滑组法线：同一位置同一组
  const smoothAcc = new Map<number, [number, number, number]>();
  const sgKey = (posId: number, sg: number): number => posId * 1048576 + sg;
  for (const t of keep) {
    const sg = geo.sg[t]!;
    for (let k = 0; k < 3; k++) {
      const w = cornerAngle[t * 3 + k]!;
      const id = posIds[t * 3 + k]!;
      outlineAcc[id * 3] = outlineAcc[id * 3]! + faceN[t * 3]! * w;
      outlineAcc[id * 3 + 1] = outlineAcc[id * 3 + 1]! + faceN[t * 3 + 1]! * w;
      outlineAcc[id * 3 + 2] = outlineAcc[id * 3 + 2]! + faceN[t * 3 + 2]! * w;
      if (sg !== 0) {
        const key = sgKey(id, sg);
        let acc = smoothAcc.get(key);
        if (!acc) {
          acc = [0, 0, 0];
          smoothAcc.set(key, acc);
        }
        acc[0] += faceN[t * 3]! * w;
        acc[1] += faceN[t * 3 + 1]! * w;
        acc[2] += faceN[t * 3 + 2]! * w;
      }
    }
  }

  // 4. 焊接顶点（位置、法线、颜色、UV 全相同才合并）
  const vertMap = new Map<string, number>();
  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outCol: number[] = [];
  const outUv: number[] = [];
  const outOutline: number[] = [];
  const byMat = new Map<number, number[]>();
  for (const t of keep) {
    const sg = geo.sg[t]!;
    const fnx = faceN[t * 3]!;
    const fny = faceN[t * 3 + 1]!;
    const fnz = faceN[t * 3 + 2]!;
    const mat = geo.mat[t]!;
    let list = byMat.get(mat);
    if (!list) {
      list = [];
      byMat.set(mat, list);
    }
    for (let k = 0; k < 3; k++) {
      const c = t * 3 + k;
      const id = posIds[c]!;
      let nx = fnx;
      let ny = fny;
      let nz = fnz;
      if (sg !== 0) {
        const acc = smoothAcc.get(sgKey(id, sg))!;
        const l = Math.hypot(acc[0], acc[1], acc[2]);
        if (l > 1e-6) {
          nx = acc[0] / l;
          ny = acc[1] / l;
          nz = acc[2] / l;
        }
      }
      const r = geo.col[c * 3]!;
      const g = geo.col[c * 3 + 1]!;
      const b = geo.col[c * 3 + 2]!;
      let u = geo.uv[c * 2]!;
      let v = geo.uv[c * 2 + 1]!;
      if (Number.isNaN(u) || Number.isNaN(v)) {
        // 盒式投影，单位米
        const x = posList[id * 3]!;
        const y = posList[id * 3 + 1]!;
        const z = posList[id * 3 + 2]!;
        const ax = Math.abs(fnx);
        const ay = Math.abs(fny);
        const az = Math.abs(fnz);
        if (ay >= ax && ay >= az) {
          u = x;
          v = z;
        } else if (ax >= az) {
          u = z;
          v = y;
        } else {
          u = x;
          v = y;
        }
      }
      const key =
        `${id}|${Math.round(nx * 500)},${Math.round(ny * 500)},${Math.round(nz * 500)}|` +
        `${Math.round(r * 1023)},${Math.round(g * 1023)},${Math.round(b * 1023)}|` +
        `${Math.round(u * 2000)},${Math.round(v * 2000)}`;
      let vi = vertMap.get(key);
      if (vi === undefined) {
        vi = outPos.length / 3;
        vertMap.set(key, vi);
        outPos.push(posList[id * 3]!, posList[id * 3 + 1]!, posList[id * 3 + 2]!);
        outNrm.push(nx, ny, nz);
        outCol.push(Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b)), 1);
        outUv.push(u, v);
        let ox = outlineAcc[id * 3]!;
        let oy = outlineAcc[id * 3 + 1]!;
        let oz = outlineAcc[id * 3 + 2]!;
        const ol = Math.hypot(ox, oy, oz);
        // 薄片正反两面的法线互相抵消时，退回着色法线
        if (ol > 0.15) {
          ox /= ol;
          oy /= ol;
          oz /= ol;
        } else {
          ox = nx;
          oy = ny;
          oz = nz;
        }
        outOutline.push(ox, oy, oz);
      }
      list.push(vi);
    }
  }

  // 5. 按材质号分段
  const mats = [...byMat.keys()].sort((a, b) => a - b);
  const indexList: number[] = [];
  const submeshes: SubMesh[] = [];
  for (const m of mats) {
    const list = byMat.get(m)!;
    submeshes.push({ start: indexList.length, count: list.length, material: m });
    for (const i of list) indexList.push(i);
  }

  const positions = new Float32Array(outPos);
  const normals = new Float32Array(outNrm);
  const indices = new Uint32Array(indexList);
  const mesh: MeshData = {
    name,
    positions,
    normals,
    colors: new Float32Array(outCol),
    uvs: new Float32Array(outUv),
    outlineNormals: new Float32Array(outOutline),
    indices,
    submeshes,
    bounds: computeBounds(positions),
  };
  if (options.ao !== false) {
    // 发光面（火焰）不挡光也不被挡；薄片（叶子）只被挡一半，免得叶丛发黑
    const solid: number[] = [];
    for (const sm of submeshes) {
      if (sm.material === MAT_GLOW) continue;
      for (let i = sm.start; i < sm.start + sm.count; i++) solid.push(indices[i]!);
    }
    const own = new Bvh(positions, solid);
    const extra = options.ao?.extraOccluders ?? [];
    const ao = bakeAo(positions, normals, [own, ...extra], options.ao ?? {});
    for (const sm of submeshes) {
      if (sm.material === MAT_TOON) continue;
      for (let i = sm.start; i < sm.start + sm.count; i++) {
        const vi = indices[i]!;
        ao[vi] = sm.material === MAT_GLOW ? 1 : Math.max(ao[vi]!, 0.5 + 0.5 * ao[vi]!);
      }
    }
    mesh.ao = ao;
  }
  return mesh;
}

export interface ModelPart {
  name: string;
  geo: Geo;
  /** 烘 AO 时是否把同模型里的其它部件也当遮挡体。屋顶这种可隐藏件应当设 true，楼身不设 */
  occludedByOthers?: boolean;
  /**
   * 边缘检测的描线提示，烘焙时写进清单（每个变体的 flatEdges / outlineOnly），由客户端传给引擎。
   * true：不描内部折线，只描前后断开处和轮廓——密排的木桩、篱笆，每条棱都描会糊成一团黑。
   * 'outline'：只描外轮廓——茅草这种一层压一层的碎片，内部亚像素的缝会被描成黑点，镜头一动就闪。
   */
  flatEdges?: boolean | 'outline';
  /** 完全不描线（草叶这种成簇的薄片） */
  noLines?: boolean;
}

export interface BuildModelOptions {
  ao?: AoOptions | false;
}

/** 若干 Geo → ModelData（材质固定为 KIT_MATERIALS） */
export function buildModel(name: string, parts: ModelPart[], options: BuildModelOptions = {}): ModelData {
  const meshes: MeshData[] = [];
  const bvhs = new Map<ModelPart, Bvh>();
  const needOthers = parts.some((p) => p.occludedByOthers);
  if (needOthers && options.ao !== false) {
    for (const p of parts) bvhs.set(p, new Bvh(p.geo.pos));
  }
  for (const part of parts) {
    let ao: AoOptions | false = options.ao ?? {};
    if (ao !== false && part.occludedByOthers) {
      const extra = parts.filter((p) => p !== part).map((p) => bvhs.get(p)!);
      ao = { ...ao, extraOccluders: [...(ao.extraOccluders ?? []), ...extra] };
    }
    meshes.push(buildMesh(part.geo, part.name, { ao }));
  }
  return {
    name,
    source: 'procedural',
    meshes,
    materials: KIT_MATERIALS.map((m) => ({ ...m, baseColor: [...m.baseColor] as [number, number, number, number] })),
    textures: [],
    clips: [],
  };
}

/** 模型的三角形总数 */
export function triangleCount(model: ModelData): number {
  let n = 0;
  for (const m of model.meshes) n += m.indices.length / 3;
  return n;
}

/** 模型整体包围盒 */
export function modelBounds(model: ModelData): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const m of model.meshes) {
    for (let k = 0; k < 3; k++) {
      if (m.bounds.min[k]! < min[k]!) min[k] = m.bounds.min[k]!;
      if (m.bounds.max[k]! > max[k]!) max[k] = m.bounds.max[k]!;
    }
  }
  return { min, max };
}
