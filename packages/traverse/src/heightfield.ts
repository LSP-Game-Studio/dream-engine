// 从网格造落脚面：把一件东西（屋顶、假山、桥）的网格从上往下"拍扁"成一张高度图，再按它摆在场景里的矩阵变成 collide.ts 的 Surface。
// 用在形状来自模型、不好拿盒子拼的东西上：脚踩的就是画出来的那个面，不会陷进瓦里。
//
// 约定：
//  - 高度图在模型自己的坐标里（y 朝上），一个模型算一张，摆多少个都共用。field 是个函数：第一次有人走到附近才算。
//  - 只有一层，记的是每一格最高的地方。桥洞、两层楼板底下要走人的，分成几件各给各的网格。
//  - 比一格还小的三角形不会漏（顶点落在哪格也记）；又细又长、比一格还窄的条子只保证两头，要紧的就把 cells 加大。
//  - 矩阵按列存（和引擎的实例矩阵一样），只认绕竖轴转、分轴缩放、平移。歪着放的、倒扣的抛错：高度图是从正上方拍的，斜过来就不对了。
//
// 用法：
//   let f: HeightField | undefined;
//   const roof = fieldSurface(() => (f ??= heightField(model.meshes)), matrix, { x0: -6, z0: -4, x1: 6, z1: 4 });
//   const world = createCollider({ solids, surfaces: [roof], ground });
import type { Surface } from './collide';

/** 从上往下看的高度图 */
export interface HeightField {
  /** 第一格的角 */
  x0: number;
  z0: number;
  /** 几格 × 几格，一格多大 */
  nx: number;
  nz: number;
  cell: number;
  /** 每格最高的地方，一行 nx 个；NaN = 这儿没有东西 */
  h: Float32Array;
}

/** 三角形网格里这里要用的两样（引擎的 MeshData 直接能给） */
export interface FieldMesh {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

/** 几个网格合起来拍成一张。cells：长的那一边分几格 */
export function heightField(meshes: readonly FieldMesh[], cells = 72): HeightField {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const { positions: p } of meshes)
    for (let i = 0; i < p.length; i += 3) {
      x0 = Math.min(x0, p[i]!);
      x1 = Math.max(x1, p[i]!);
      z0 = Math.min(z0, p[i + 2]!);
      z1 = Math.max(z1, p[i + 2]!);
    }
  if (!(x1 >= x0 && z1 >= z0)) return { x0: 0, z0: 0, nx: 1, nz: 1, cell: 1, h: new Float32Array(1).fill(NaN) };
  const cell = Math.max(x1 - x0, z1 - z0, 0.01) / cells;
  const nx = Math.max(1, Math.ceil((x1 - x0) / cell)), nz = Math.max(1, Math.ceil((z1 - z0) / cell));
  const h = new Float32Array(nx * nz).fill(NaN);
  const put = (ix: number, iz: number, y: number): void => {
    const k = iz * nx + ix;
    if (!(h[k]! >= y)) h[k] = y;
  };
  // 顶点：正好在最外那条边上的算最后一格的
  const corner = (u: number, v: number, y: number): void => put(Math.min(nx - 1, Math.floor(u)), Math.min(nz - 1, Math.floor(v)), y);
  for (const { positions: p, indices } of meshes)
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
      const ax = (p[a]! - x0) / cell, ay = p[a + 1]!, az = (p[a + 2]! - z0) / cell;
      const bx = (p[b]! - x0) / cell, by = p[b + 1]!, bz = (p[b + 2]! - z0) / cell;
      const cx = (p[c]! - x0) / cell, cy = p[c + 1]!, cz = (p[c + 2]! - z0) / cell;
      corner(ax, az, ay);
      corner(bx, bz, by);
      corner(cx, cz, cy);
      // 竖着的面从上面看没有面积
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(det) < 1e-9) continue;
      const u0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 0.5)), u1 = Math.min(nx - 1, Math.ceil(Math.max(ax, bx, cx)));
      const v0 = Math.max(0, Math.floor(Math.min(az, bz, cz) - 0.5)), v1 = Math.min(nz - 1, Math.ceil(Math.max(az, bz, cz)));
      for (let iz = v0; iz <= v1; iz++)
        for (let ix = u0; ix <= u1; ix++) {
          const x = ix + 0.5 - cx, z = iz + 0.5 - cz;
          const l0 = ((bz - cz) * x + (cx - bx) * z) / det;
          const l1 = ((cz - az) * x + (ax - cx) * z) / det;
          const l2 = 1 - l0 - l1;
          if (l0 >= 0 && l1 >= 0 && l2 >= 0) put(ix, iz, l0 * ay + l1 * by + l2 * cy);
        }
    }
  return { x0, z0, nx, nz, cell, h };
}

/** 模型坐标的 (x, z) 处有多高：旁边四格按远近平均，空着的格不算；这儿没有东西 = null */
export function fieldAt(f: HeightField, x: number, z: number): number | null {
  const u = (x - f.x0) / f.cell - 0.5, v = (z - f.z0) / f.cell - 0.5;
  const iu = Math.floor(u), iv = Math.floor(v);
  let sum = 0, w = 0, top = -Infinity;
  for (let k = 0; k < 4; k++) {
    const ix = iu + (k & 1), iz = iv + (k >> 1);
    if (ix < 0 || iz < 0 || ix >= f.nx || iz >= f.nz) continue;
    const h = f.h[iz * f.nx + ix]!;
    if (Number.isNaN(h)) continue;
    const q = (k & 1 ? u - iu : 1 - u + iu) * (k >> 1 ? v - iv : 1 - v + iv);
    sum += h * q;
    w += q;
    top = Math.max(top, h);
  }
  if (w < 0.35) return null;
  // 檐口、屋脊这种高差大的地方不取平均：平均出来的那个高度上什么都没有
  const mean = sum / w;
  return top - mean > f.cell * 2.5 ? top : mean;
}

/**
 * 高度图按一个实例的矩阵（按列存的 4×4）摆到世界里，给 createCollider 的 surfaces。矩阵当场抄下来，之后再改它不影响这个面。
 * bounds 是模型坐标里的范围（不用为了知道它先把高度图算出来）；thick 是面有多厚（世界里的米），人在它下面这么多就从底下过得去
 */
export function fieldSurface(field: () => HeightField, matrix: ArrayLike<number>, bounds: { x0: number; z0: number; x1: number; z1: number }, thick = 0.8): Surface {
  const at = (i: number): number => matrix[i] ?? NaN;
  // x' = a x + b z + tx，z' = c x + d z + tz，y' = up y + ty
  const a = at(0), c = at(2), b = at(8), d = at(10), up = at(5), tx = at(12), ty = at(13), tz = at(14);
  const tilt = Math.max(Math.abs(at(1)) / Math.hypot(a, c), Math.abs(at(9)) / Math.hypot(b, d), Math.hypot(at(4), at(6)) / Math.abs(up));
  // 写成"不小于就抛"：NaN、缩成 0 的也在这里拦下
  if (!(tilt < 1e-4)) throw new Error('fieldSurface：矩阵只能绕竖轴转、缩放、平移（这个是歪的，或者有一轴缩成了 0）');
  if (!(up > 0)) throw new Error('fieldSurface：矩阵把东西倒扣过来了，高度图只有朝上的那一面');
  const det = a * d - b * c;
  if (!(Math.abs(det) > 1e-12) || !Number.isFinite(tx + ty + tz)) throw new Error('fieldSurface：矩阵求不了逆');
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const px of [bounds.x0, bounds.x1])
    for (const pz of [bounds.z0, bounds.z1]) {
      const wx = a * px + b * pz + tx, wz = c * px + d * pz + tz;
      x0 = Math.min(x0, wx);
      x1 = Math.max(x1, wx);
      z0 = Math.min(z0, wz);
      z1 = Math.max(z1, wz);
    }
  return {
    x0, z0, x1, z1, thick,
    height(x, z) {
      const dx = x - tx, dz = z - tz;
      const h = fieldAt(field(), (d * dx - b * dz) / det, (a * dz - c * dx) / det);
      return h === null ? null : h * up + ty;
    },
  };
}
