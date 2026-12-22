// 远处用的粗模：一群人、一群牲口离远了只有几十个像素高，用不着几千个面。
// mergeMeshes 把一个角色的几件（身子、头发、衣服）合成一块（一块网格几段材质 = 一个实例）；
// bakeColors 把贴图的颜色烘进顶点色（粗模就不用带贴图）；clusterMesh 把顶点按小格子并掉；
// rigidPart 把不蒙皮的硬东西（头盔、矛）整块绑到一个关节上。蒙皮都留着，粗模照样能放动作。
// 常用的顺序：各件 bakeColors → mergeMeshes → clusterMesh(cell)。cell 按看的距离给：人在三十米外 0.04、八十米外 0.09 上下。
import type { MeshData } from '@dream/format';

type Rgb = readonly [number, number, number];

/** 把几块蒙皮网格首尾接成一块：每块自成一段，材质号照给的写 */
export function mergeMeshes(name: string, parts: readonly { mesh: MeshData; material: number }[]): MeshData {
  let nv = 0;
  let ni = 0;
  for (const p of parts) {
    nv += p.mesh.positions.length / 3;
    ni += p.mesh.indices.length;
  }
  const positions = new Float32Array(nv * 3);
  const normals = new Float32Array(nv * 3);
  const colors = new Float32Array(nv * 4).fill(1);
  const uvs = new Float32Array(nv * 2);
  const joints = new Uint16Array(nv * 4);
  const weights = new Float32Array(nv * 4);
  // 有哪一块烘过遮蔽就留着，没烘的那几块记 1（不压暗）
  const ao = parts.some((p) => p.mesh.ao) ? new Float32Array(nv).fill(1) : undefined;
  const indices = new Uint32Array(ni);
  const submeshes: MeshData['submeshes'] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let v0 = 0;
  let i0 = 0;
  for (const { mesh: m, material } of parts) {
    const n = m.positions.length / 3;
    positions.set(m.positions, v0 * 3);
    normals.set(m.normals, v0 * 3);
    if (m.colors) colors.set(m.colors, v0 * 4);
    if (m.uvs) uvs.set(m.uvs, v0 * 2);
    if (ao && m.ao) ao.set(m.ao, v0);
    if (m.joints && m.weights) {
      joints.set(m.joints, v0 * 4);
      weights.set(m.weights, v0 * 4);
    } else for (let v = 0; v < n; v++) weights[(v0 + v) * 4] = 1;
    for (let i = 0; i < m.indices.length; i++) indices[i0 + i] = m.indices[i]! + v0;
    if (m.indices.length > 0) submeshes.push({ start: i0, count: m.indices.length, material });
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, m.bounds.min[a]!);
      max[a] = Math.max(max[a]!, m.bounds.max[a]!);
    }
    v0 += n;
    i0 += m.indices.length;
  }
  return { name, positions, normals, colors, uvs, ...(ao ? { ao } : {}), joints, weights, indices, submeshes, bounds: { min, max } };
}

/**
 * 粗模：按（权重最大的关节, 边长 cell 的小格子, 法线的卦限）把顶点并成一个，位置、法线、颜色取平均，蒙皮取第一个顶点的；
 * 并完退化的、重复的三角形丢掉。按关节分开是为了两条腿、手臂和身子不被并到一起。只留一段材质（0 号）。
 */
export function clusterMesh(mesh: MeshData, cell: number): MeshData {
  const n = mesh.positions.length / 3;
  const P = mesh.positions;
  const N = mesh.normals;
  const C = mesh.colors;
  const J = mesh.joints;
  const W = mesh.weights;
  // 只算画出来的三角形用到的顶点
  const used = new Uint8Array(n);
  for (const s of mesh.submeshes) for (let i = s.start; i < s.start + s.count; i++) used[mesh.indices[i]!] = 1;
  const inv = 1 / cell;
  const remap = new Int32Array(n).fill(-1);
  const ids = new Map<number, number>();
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const jo: number[] = [];
  const we: number[] = [];
  const count: number[] = [];
  for (let v = 0; v < n; v++) {
    if (!used[v]) continue;
    let joint = 0;
    if (J && W) {
      let best = -1;
      for (let k = 0; k < 4; k++) if (W[v * 4 + k]! > best) ((best = W[v * 4 + k]!), (joint = J[v * 4 + k]!));
    }
    const qx = Math.floor(P[v * 3]! * inv) + 512;
    const qy = Math.floor(P[v * 3 + 1]! * inv) + 512;
    const qz = Math.floor(P[v * 3 + 2]! * inv) + 512;
    // 法线朝向的卦限也算进去：衣服的里外两层（法线相反）不并到一起，不然颜色和明暗会花
    const oct = (N[v * 3]! < 0 ? 1 : 0) | (N[v * 3 + 1]! < 0 ? 2 : 0) | (N[v * 3 + 2]! < 0 ? 4 : 0);
    const key = (((joint * 1024 + qx) * 1024 + qy) * 1024 + qz) * 8 + oct;
    let id = ids.get(key);
    if (id === undefined) {
      id = count.length;
      ids.set(key, id);
      pos.push(0, 0, 0);
      nor.push(0, 0, 0);
      col.push(0, 0, 0, 0);
      if (J && W) for (let k = 0; k < 4; k++) (jo.push(J[v * 4 + k]!), we.push(W[v * 4 + k]!));
      else (jo.push(0, 0, 0, 0), we.push(1, 0, 0, 0));
      count.push(0);
    }
    remap[v] = id;
    count[id] = count[id]! + 1;
    for (let a = 0; a < 3; a++) {
      pos[id * 3 + a] = pos[id * 3 + a]! + P[v * 3 + a]!;
      nor[id * 3 + a] = nor[id * 3 + a]! + N[v * 3 + a]!;
    }
    for (let a = 0; a < 4; a++) col[id * 4 + a] = col[id * 4 + a]! + (C ? C[v * 4 + a]! : 1);
  }
  const m = count.length;
  const positions = new Float32Array(m * 3);
  const normals = new Float32Array(m * 3);
  const colors = new Float32Array(m * 4);
  for (let i = 0; i < m; i++) {
    const k = 1 / count[i]!;
    for (let a = 0; a < 3; a++) positions[i * 3 + a] = pos[i * 3 + a]! * k;
    const l = Math.hypot(nor[i * 3]!, nor[i * 3 + 1]!, nor[i * 3 + 2]!) || 1;
    for (let a = 0; a < 3; a++) normals[i * 3 + a] = nor[i * 3 + a]! / l;
    for (let a = 0; a < 4; a++) colors[i * 4 + a] = col[i * 4 + a]! * k;
  }
  const out: number[] = [];
  const seen = new Set<string>();
  for (const s of mesh.submeshes) {
    for (let i = s.start; i + 2 < s.start + s.count; i += 3) {
      const a = remap[mesh.indices[i]!]!;
      const b = remap[mesh.indices[i + 1]!]!;
      const c = remap[mesh.indices[i + 2]!]!;
      if (a === b || b === c || a === c) continue;
      const lo = Math.min(a, b, c);
      const hi = Math.max(a, b, c);
      const key = `${lo},${a + b + c - lo - hi},${hi}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(a, b, c);
    }
  }
  return { name: `${mesh.name}-far`, positions, normals, colors, joints: new Uint16Array(jo), weights: new Float32Array(we), indices: new Uint32Array(out), submeshes: [{ start: 0, count: out.length, material: 0 }], bounds: mesh.bounds };
}

/** 贴图上取颜色（线性空间）的函数；u、v 是贴图坐标（v 朝下）。浏览器里用 @dream/engine 的 colorSampler 得到 */
export type ColorSampler = (u: number, v: number) => Rgb;

/** 把贴图的颜色乘进顶点色（粗模不带贴图）。sampler 为 null 时只乘 base */
export function bakeColors(mesh: MeshData, sampler: ColorSampler | null, base: Rgb = [1, 1, 1]): MeshData {
  const n = mesh.positions.length / 3;
  const colors = mesh.colors ? new Float32Array(mesh.colors) : new Float32Array(n * 4).fill(1);
  for (let v = 0; v < n; v++) {
    const t = sampler && mesh.uvs ? sampler(mesh.uvs[v * 2]!, mesh.uvs[v * 2 + 1]!) : ([1, 1, 1] as Rgb);
    for (let c = 0; c < 3; c++) colors[v * 4 + c] = colors[v * 4 + c]! * t[c]! * base[c]!;
  }
  return { ...mesh, colors };
}

/** 4×4 列主序矩阵乘点 / 方向 */
function xf(m: ArrayLike<number>, x: number, y: number, z: number, w: number): [number, number, number] {
  return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w, m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w, m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w];
}

/**
 * 把一块不带蒙皮的网格（头盔、矛）整块绑到 joint 上：顶点先乘 matrix（绑定姿势下它在模型空间的摆法，列主序 16 个数），
 * 权重全给这个关节。出来的网格可以和身体合成一块，跟着那个关节动。
 */
export function rigidPart(mesh: MeshData, matrix: ArrayLike<number>, joint: number): MeshData {
  const n = mesh.positions.length / 3;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const joints = new Uint16Array(n * 4);
  const weights = new Float32Array(n * 4);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < n; v++) {
    const p = xf(matrix, mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!, 1);
    const q = xf(matrix, mesh.normals[v * 3]!, mesh.normals[v * 3 + 1]!, mesh.normals[v * 3 + 2]!, 0);
    const l = Math.hypot(q[0], q[1], q[2]) || 1;
    for (let a = 0; a < 3; a++) {
      positions[v * 3 + a] = p[a]!;
      normals[v * 3 + a] = q[a]! / l;
      min[a] = Math.min(min[a]!, p[a]!);
      max[a] = Math.max(max[a]!, p[a]!);
    }
    joints[v * 4] = joint;
    weights[v * 4] = 1;
  }
  const out: MeshData = { name: mesh.name, positions, normals, joints, weights, indices: mesh.indices, submeshes: mesh.submeshes, bounds: { min, max } };
  if (mesh.colors) out.colors = mesh.colors;
  if (mesh.uvs) out.uvs = mesh.uvs;
  return out;
}
