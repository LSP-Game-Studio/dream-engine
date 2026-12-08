// 描边用平滑法线：把位置相同的顶点焊到一起（跨 UV 接缝、硬边），
// 按夹角加权累加面法线后归一，再发回每个顶点。外壳法描边沿它外扩就不会在接缝处裂开。

/** 把位置相同（落在同一个 eps 网格里）的顶点编成组。返回每个顶点的组号和组数。 */
export function weldGroups(positions: Float32Array, weldEpsilon?: number): { group: Uint32Array; count: number } {
  const vertexCount = positions.length / 3;
  let eps = weldEpsilon;
  if (eps === undefined) {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < vertexCount; i++) {
      const x = positions[i * 3]!, y = positions[i * 3 + 1]!, z = positions[i * 3 + 2]!;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    eps = Math.max(1e-6, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 1e-5);
  }
  const inv = 1 / eps;
  const group = new Uint32Array(vertexCount);
  const lookup = new Map<string, number>();
  let count = 0;
  for (let i = 0; i < vertexCount; i++) {
    const key = `${Math.round(positions[i * 3]! * inv)},${Math.round(positions[i * 3 + 1]! * inv)},${Math.round(positions[i * 3 + 2]! * inv)}`;
    let g = lookup.get(key);
    if (g === undefined) {
      g = count++;
      lookup.set(key, g);
    }
    group[i] = g;
  }
  return { group, count };
}

/**
 * @param positions xyz × 顶点数
 * @param indices 三角形索引
 * @param weldEpsilon 焊接网格的边长（米）。缺省取包围盒对角线的 1e-5，最小 1e-6
 * @param fallback 累加结果为零（孤立点、正反面抵消的薄片）时退回的法线，一般传着色法线
 */
export function computeOutlineNormals(positions: Float32Array, indices: Uint32Array, weldEpsilon?: number, fallback?: Float32Array): Float32Array {
  const vertexCount = positions.length / 3;
  const { group, count: groupCount } = weldGroups(positions, weldEpsilon);

  const acc = new Float64Array(groupCount * 3);
  const p = (i: number, k: number): number => positions[i * 3 + k]!;
  for (let f = 0; f + 2 < indices.length; f += 3) {
    const tri = [indices[f]!, indices[f + 1]!, indices[f + 2]!] as const;
    const ax = p(tri[1], 0) - p(tri[0], 0), ay = p(tri[1], 1) - p(tri[0], 1), az = p(tri[1], 2) - p(tri[0], 2);
    const bx = p(tri[2], 0) - p(tri[0], 0), by = p(tri[2], 1) - p(tri[0], 1), bz = p(tri[2], 2) - p(tri[0], 2);
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-20) continue; // 退化三角形
    nx /= nl; ny /= nl; nz /= nl;
    for (let c = 0; c < 3; c++) {
      const i0 = tri[c]!, i1 = tri[(c + 1) % 3]!, i2 = tri[(c + 2) % 3]!;
      const ux = p(i1, 0) - p(i0, 0), uy = p(i1, 1) - p(i0, 1), uz = p(i1, 2) - p(i0, 2);
      const vx = p(i2, 0) - p(i0, 0), vy = p(i2, 1) - p(i0, 1), vz = p(i2, 2) - p(i0, 2);
      const ul = Math.hypot(ux, uy, uz), vl = Math.hypot(vx, vy, vz);
      if (ul < 1e-20 || vl < 1e-20) continue;
      const angle = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (ul * vl))));
      const g = group[i0]! * 3;
      acc[g] = acc[g]! + nx * angle;
      acc[g + 1] = acc[g + 1]! + ny * angle;
      acc[g + 2] = acc[g + 2]! + nz * angle;
    }
  }

  const out = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    const g = group[i]! * 3;
    const x = acc[g]!, y = acc[g + 1]!, z = acc[g + 2]!;
    const l = Math.hypot(x, y, z);
    if (l > 1e-12) {
      out[i * 3] = x / l;
      out[i * 3 + 1] = y / l;
      out[i * 3 + 2] = z / l;
    } else if (fallback) {
      // 孤立点或正反抵消（双面薄片）：退回着色法线
      out[i * 3] = fallback[i * 3]!;
      out[i * 3 + 1] = fallback[i * 3 + 1]!;
      out[i * 3 + 2] = fallback[i * 3 + 2]!;
    } else {
      out[i * 3 + 1] = 1; // 没有可退回的法线：给个朝上的单位向量，避免 NaN
    }
  }
  return out;
}

/**
 * 法线场的拉普拉斯平滑：每个焊接组的法线向邻居的平均靠拢。低模直接算出来的法线在脸、手这种地方
 * 一块一块的，两段式卡通明暗会出碎斑；松弛几轮以后明暗交界线连贯得多。返回新的法线数组。
 */
export function relaxNormals(positions: Float32Array, indices: Uint32Array, normals: Float32Array, iterations: number, strength = 0.5): Float32Array {
  const vertexCount = positions.length / 3;
  const { group, count } = weldGroups(positions);
  const neighbors: Set<number>[] = Array.from({ length: count }, () => new Set<number>());
  for (let f = 0; f + 2 < indices.length; f += 3) {
    const a = group[indices[f]!]!, b = group[indices[f + 1]!]!, c = group[indices[f + 2]!]!;
    if (a !== b) { neighbors[a]!.add(b); neighbors[b]!.add(a); }
    if (b !== c) { neighbors[b]!.add(c); neighbors[c]!.add(b); }
    if (a !== c) { neighbors[a]!.add(c); neighbors[c]!.add(a); }
  }
  let cur = new Float64Array(count * 3);
  for (let i = 0; i < vertexCount; i++) {
    const g = group[i]! * 3;
    cur[g] = cur[g]! + normals[i * 3]!;
    cur[g + 1] = cur[g + 1]! + normals[i * 3 + 1]!;
    cur[g + 2] = cur[g + 2]! + normals[i * 3 + 2]!;
  }
  const normalizeAll = (a: Float64Array): void => {
    for (let g = 0; g < a.length; g += 3) {
      const l = Math.hypot(a[g]!, a[g + 1]!, a[g + 2]!) || 1;
      a[g] = a[g]! / l; a[g + 1] = a[g + 1]! / l; a[g + 2] = a[g + 2]! / l;
    }
  };
  normalizeAll(cur);
  for (let it = 0; it < iterations; it++) {
    const next = new Float64Array(count * 3);
    for (let g = 0; g < count; g++) {
      let x = 0, y = 0, z = 0;
      for (const n of neighbors[g]!) {
        x += cur[n * 3]!; y += cur[n * 3 + 1]!; z += cur[n * 3 + 2]!;
      }
      const k = neighbors[g]!.size || 1;
      next[g * 3] = cur[g * 3]! * (1 - strength) + (x / k) * strength;
      next[g * 3 + 1] = cur[g * 3 + 1]! * (1 - strength) + (y / k) * strength;
      next[g * 3 + 2] = cur[g * 3 + 2]! * (1 - strength) + (z / k) * strength;
    }
    normalizeAll(next);
    cur = next;
  }
  const out = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    const g = group[i]! * 3;
    out[i * 3] = cur[g]!; out[i * 3 + 1] = cur[g + 1]!; out[i * 3 + 2] = cur[g + 2]!;
  }
  return out;
}
