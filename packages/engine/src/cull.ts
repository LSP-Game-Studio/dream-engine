// 视锥剔除：从 viewProj 抽 6 个平面，按包围球判断。纯数学。

/**
 * 从列主序 viewProj（WebGPU 深度 0..1）抽出 6 个归一化平面，写进 out（6 × 4：nx, ny, nz, d）。
 * 平面朝内：dot(n, p) + d >= 0 表示在内侧。顺序：左、右、下、上、近、远。
 */
export function extractFrustumPlanes(m: Float32Array, out: Float32Array): Float32Array {
  // 行 i = (m[i], m[4+i], m[8+i], m[12+i])
  const r0x = m[0]!, r0y = m[4]!, r0z = m[8]!, r0w = m[12]!;
  const r1x = m[1]!, r1y = m[5]!, r1z = m[9]!, r1w = m[13]!;
  const r2x = m[2]!, r2y = m[6]!, r2z = m[10]!, r2w = m[14]!;
  const r3x = m[3]!, r3y = m[7]!, r3z = m[11]!, r3w = m[15]!;
  setPlane(out, 0, r3x + r0x, r3y + r0y, r3z + r0z, r3w + r0w);
  setPlane(out, 1, r3x - r0x, r3y - r0y, r3z - r0z, r3w - r0w);
  setPlane(out, 2, r3x + r1x, r3y + r1y, r3z + r1z, r3w + r1w);
  setPlane(out, 3, r3x - r1x, r3y - r1y, r3z - r1z, r3w - r1w);
  setPlane(out, 4, r2x, r2y, r2z, r2w);
  setPlane(out, 5, r3x - r2x, r3y - r2y, r3z - r2z, r3w - r2w);
  return out;
}

function setPlane(out: Float32Array, i: number, x: number, y: number, z: number, w: number): void {
  const len = Math.hypot(x, y, z) || 1;
  out[i * 4] = x / len;
  out[i * 4 + 1] = y / len;
  out[i * 4 + 2] = z / len;
  out[i * 4 + 3] = w / len;
}

/** 包围球是否和视锥相交（保守：可能把角落外的球判成可见） */
export function sphereInFrustum(planes: Float32Array, x: number, y: number, z: number, r: number): boolean {
  for (let i = 0; i < 24; i += 4) {
    if (planes[i]! * x + planes[i + 1]! * y + planes[i + 2]! * z + planes[i + 3]! < -r) return false;
  }
  return true;
}
