// 阴影图拟合：一张正交阴影图，贴合相机看得见的那块地面，按纹素对齐防抖。纯数学。
import { mat4 } from 'wgpu-matrix';
import type { Vec3 } from '@dream/format';

export interface ShadowFitInput {
  /** 相机的逆 viewProj */
  invViewProj: Float32Array;
  cameraPos: ArrayLike<number>;
  /** 指向光源的单位向量 */
  lightDir: Vec3;
  /** 阴影图边长（纹素） */
  resolution: number;
  /** 视线离地面太远（或不朝下）时，按这个距离截断，米 */
  maxDistance: number;
  /** 可见范围内投影体/受影体的最大高度，米 */
  casterHeight: number;
  /** 朝光源方向额外延伸多远去收画面外的投影体，米 */
  backExtend: number;
  groundY?: number;
  /** 上一帧的半径：相机只平移时沿用，保证纹素大小不变 */
  prevRadius?: number;
  /** 给了就不看相机：阴影图包住这个盒子（有界的场景；镜头怎么转精度都不变） */
  bounds?: { min: Vec3; max: Vec3 } | null;
}

export interface ShadowFit {
  /** 光源的 viewProj（世界 → 光源裁剪空间） */
  viewProj: Float32Array;
  /** 世界 → (u, v, 深度)，采样阴影图用 */
  shadowMat: Float32Array;
  /** 正交范围的半边长，米 */
  radius: number;
  /** 一个纹素对应多少米 */
  texel: number;
}

const CORNERS: [number, number][] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

export function fitShadow(input: ShadowFitInput, out?: ShadowFit): ShadowFit {
  const groundY = input.groundY ?? 0;
  const inv = input.invViewProj;
  const pts: number[] = [];
  const box = input.bounds;
  if (box) {
    for (let i = 0; i < 8; i++) pts.push(i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]);
  }
  for (const [nx, ny] of box ? [] : CORNERS) {
    const a = unproject(inv, nx, ny, 0);
    const b = unproject(inv, nx, ny, 1);
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    let t = dy < -1e-5 ? (groundY - a[1]) / dy : Infinity;
    if (!(t >= 0) || t > input.maxDistance) t = input.maxDistance;
    const x = a[0] + dx * t;
    const z = a[2] + dz * t;
    pts.push(x, groundY, z, x, groundY + input.casterHeight, z);
  }
  // 包围球：相机只平移时半径不变，偏航旋转时也不变
  let cx = 0;
  let cy = 0;
  let cz = 0;
  const n = pts.length / 3;
  for (let i = 0; i < n; i++) {
    cx += pts[i * 3]!;
    cy += pts[i * 3 + 1]!;
    cz += pts[i * 3 + 2]!;
  }
  cx /= n;
  cy /= n;
  cz /= n;
  let raw = 0;
  for (let i = 0; i < n; i++) {
    raw = Math.max(raw, Math.hypot(pts[i * 3]! - cx, pts[i * 3 + 1]! - cy, pts[i * 3 + 2]! - cz));
  }
  let radius: number;
  const prev = input.prevRadius;
  if (prev !== undefined && raw <= prev && raw > prev * 0.9) {
    radius = prev;
  } else {
    const q = 0.5;
    radius = Math.ceil((raw * 1.04) / q) * q;
  }
  const texel = (radius * 2) / input.resolution;

  const l = input.lightDir;
  const up: Vec3 = Math.abs(l[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  const view = mat4.lookAt(l, [0, 0, 0], up);
  // 球心转到光源空间，xy 对齐到纹素
  let lx = view[0]! * cx + view[4]! * cy + view[8]! * cz + view[12]!;
  let ly = view[1]! * cx + view[5]! * cy + view[9]! * cz + view[13]!;
  const lz = view[2]! * cx + view[6]! * cy + view[10]! * cz + view[14]!;
  lx = Math.round(lx / texel) * texel;
  ly = Math.round(ly / texel) * texel;
  const depth = -lz;
  const proj = mat4.ortho(lx - radius, lx + radius, ly - radius, ly + radius, depth - radius - input.backExtend, depth + radius);
  const result: ShadowFit = out ?? {
    viewProj: new Float32Array(16),
    shadowMat: new Float32Array(16),
    radius,
    texel,
  };
  mat4.multiply(proj, view, result.viewProj);
  // NDC(-1..1, y 向上) → uv(0..1, y 向下)
  const bias = mat4.set(0.5, 0, 0, 0, 0, -0.5, 0, 0, 0, 0, 1, 0, 0.5, 0.5, 0, 1);
  mat4.multiply(bias, result.viewProj, result.shadowMat);
  result.radius = radius;
  result.texel = texel;
  return result;
}

function unproject(inv: Float32Array, nx: number, ny: number, nz: number): Vec3 {
  const x = inv[0]! * nx + inv[4]! * ny + inv[8]! * nz + inv[12]!;
  const y = inv[1]! * nx + inv[5]! * ny + inv[9]! * nz + inv[13]!;
  const z = inv[2]! * nx + inv[6]! * ny + inv[10]! * nz + inv[14]!;
  const w = inv[3]! * nx + inv[7]! * ny + inv[11]! * nz + inv[15]!;
  return [x / w, y / w, z / w];
}
