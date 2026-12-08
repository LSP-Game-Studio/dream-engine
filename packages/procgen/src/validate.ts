// 网格校验：烘焙和测试都要过这一关。
import type { MeshData, ModelData } from '@dream/format';

export interface ValidateOptions {
  /** 要求是封闭流形：每条边恰好被两个三角形以相反方向共用（只对单个基础形体成立） */
  closed?: boolean;
}

/** 返回问题列表；空数组 = 通过 */
export function validateMesh(mesh: MeshData, options: ValidateOptions = {}): string[] {
  const problems: string[] = [];
  const n = mesh.positions.length / 3;
  const bad = (msg: string): void => {
    if (problems.length < 20) problems.push(`${mesh.name}: ${msg}`);
  };
  if (!Number.isInteger(n) || n === 0) bad('positions 为空或长度不是 3 的倍数');
  const check = (arr: ArrayLike<number> | undefined, stride: number, label: string): void => {
    if (!arr) return;
    if (arr.length !== n * stride) bad(`${label} 长度 ${arr.length} ≠ ${n} × ${stride}`);
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i]!)) {
        bad(`${label}[${i}] 不是有限数`);
        break;
      }
    }
  };
  check(mesh.positions, 3, 'positions');
  check(mesh.normals, 3, 'normals');
  check(mesh.colors, 4, 'colors');
  check(mesh.uvs, 2, 'uvs');
  check(mesh.outlineNormals, 3, 'outlineNormals');
  check(mesh.ao, 1, 'ao');
  for (const [arr, label] of [
    [mesh.normals, 'normals'],
    [mesh.outlineNormals, 'outlineNormals'],
  ] as const) {
    if (!arr) continue;
    for (let i = 0; i < n; i++) {
      const l = Math.hypot(arr[i * 3]!, arr[i * 3 + 1]!, arr[i * 3 + 2]!);
      if (Math.abs(l - 1) > 1e-3) {
        bad(`${label}[${i}] 不是单位向量（长度 ${l.toFixed(4)}）`);
        break;
      }
    }
  }
  for (const [arr, label] of [
    [mesh.colors, 'colors'],
    [mesh.ao, 'ao'],
  ] as const) {
    if (!arr) continue;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i]! < 0 || arr[i]! > 1) {
        bad(`${label}[${i}] = ${arr[i]} 超出 0..1`);
        break;
      }
    }
  }
  if (mesh.indices.length % 3 !== 0) bad('indices 长度不是 3 的倍数');
  let covered = 0;
  for (const sm of mesh.submeshes) {
    if (sm.start % 3 !== 0 || sm.count % 3 !== 0 || sm.start + sm.count > mesh.indices.length) bad('submesh 范围不合法');
    covered += sm.count;
  }
  if (covered !== mesh.indices.length) bad('submesh 没有恰好覆盖全部索引');
  const P = mesh.positions;
  const N = mesh.normals;
  const edges = new Map<string, number>();
  const posKey = (i: number): string =>
    `${Math.round(P[i * 3]! * 1e4)},${Math.round(P[i * 3 + 1]! * 1e4)},${Math.round(P[i * 3 + 2]! * 1e4)}`;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t]!;
    const b = mesh.indices[t + 1]!;
    const c = mesh.indices[t + 2]!;
    if (a >= n || b >= n || c >= n) {
      bad(`三角形 ${t / 3} 的索引越界`);
      continue;
    }
    const e1x = P[b * 3]! - P[a * 3]!;
    const e1y = P[b * 3 + 1]! - P[a * 3 + 1]!;
    const e1z = P[b * 3 + 2]! - P[a * 3 + 2]!;
    const e2x = P[c * 3]! - P[a * 3]!;
    const e2y = P[c * 3 + 1]! - P[a * 3 + 1]!;
    const e2z = P[c * 3 + 2]! - P[a * 3 + 2]!;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(nx, ny, nz);
    if (!(l > 1e-10)) {
      bad(`三角形 ${t / 3} 退化（面积为 0）`);
      continue;
    }
    // 绕序与着色法线一致：几何法线和三个顶点法线的平均应当同向
    const sx = N[a * 3]! + N[b * 3]! + N[c * 3]!;
    const sy = N[a * 3 + 1]! + N[b * 3 + 1]! + N[c * 3 + 1]!;
    const sz = N[a * 3 + 2]! + N[b * 3 + 2]! + N[c * 3 + 2]!;
    if (nx * sx + ny * sy + nz * sz <= 0) bad(`三角形 ${t / 3} 的绕序与法线相反`);
    if (options.closed) {
      const ks = [posKey(a), posKey(b), posKey(c)];
      for (let k = 0; k < 3; k++) {
        const key = `${ks[k]}>${ks[(k + 1) % 3]}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
  }
  if (options.closed) {
    for (const [key, count] of edges) {
      const [from, to] = key.split('>');
      const back = edges.get(`${to}>${from}`) ?? 0;
      if (count !== 1 || back !== 1) {
        bad(`不是封闭流形：边 ${key} 正向 ${count} 次、反向 ${back} 次`);
        break;
      }
    }
  }
  const bb = mesh.bounds;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = P[i * 3 + k]!;
      if (v < bb.min[k]! - 1e-5 || v > bb.max[k]! + 1e-5) {
        bad('bounds 没有包住全部顶点');
        i = n;
        break;
      }
    }
  }
  return problems;
}

export function validateModel(model: ModelData, options: ValidateOptions = {}): string[] {
  const problems: string[] = [];
  if (model.meshes.length === 0) problems.push(`${model.name}: 没有网格`);
  for (const mesh of model.meshes) {
    for (const sm of mesh.submeshes) {
      if (sm.material < 0 || sm.material >= model.materials.length) problems.push(`${model.name}/${mesh.name}: 材质下标越界`);
    }
    problems.push(...validateMesh(mesh, options).map((p) => `${model.name}/${p}`));
  }
  return problems;
}
