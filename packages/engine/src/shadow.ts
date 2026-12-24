// 阴影图拟合：正交阴影图贴合相机看得见的那块地面，按纹素对齐防抖。纯数学。
// 一张（fitShadow，缺省）或者由近到远几张（fitShadowCascades，级联）：近处的图小而细，远处的图大而粗，
// 压低镜头站在街上时脚边的影子清楚、几百米外也还有影子；着色器从细到粗取第一张包住这个点的图。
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
  return fitPoints(pts, input, input.prevRadius, out);
}

/** 级联的张数上限（帧 uniform 里留了这么多个矩阵，阴影图是这么多层的数组） */
export const MAX_SHADOW_CASCADES = 4;

/**
 * 级联的分界：把 near…far 这段视线距离切成 count 段，返回 count + 1 个分界（头是 near，尾是 far，递增）。
 * lambda 在均分（0）和按比例分（1，每段是上一段的同一个倍数——每张图上一个纹素在屏幕上差不多大）之间取：0.8 上下合用。
 * 按比例分的近端不小于 far / 500（near 很小时不让头几段挤成一点）。
 */
export function cascadeSplits(near: number, far: number, count: number, lambda: number): number[] {
  const n = Math.max(1, Math.floor(count));
  const k = Math.min(1, Math.max(0, lambda));
  const from = Math.max(near, far / 500);
  const out: number[] = [near];
  for (let i = 1; i < n; i++) {
    const f = i / n;
    const log = from * Math.pow(far / from, f);
    const lin = near + (far - near) * f;
    out.push(Math.min(far, Math.max(near, k * log + (1 - k) * lin)));
  }
  out.push(far);
  return out;
}

export interface ShadowCascadeInput extends Omit<ShadowFitInput, 'prevRadius'> {
  /** 要几张（1…MAX_SHADOW_CASCADES）。1 张、或者给了 bounds：就是 fitShadow */
  cascades: number;
  /** 分界怎么取（cascadeSplits 的 lambda） */
  lambda: number;
  /** 上一帧各张的半径（没有的填 0 或者不给） */
  prevRadii?: ArrayLike<number>;
  /**
   * 取景贴着什么：'ground'（缺省）= 视线扫过的那块地面和上面 casterHeight 以内的东西；
   * 'view' = 视锥的那一段本身，不管地面在哪（groundY、casterHeight 不用）——场景上下差几百米、没有一个"地面"的时候用。
   * 画面外往这里投影子的高处（悬崖、楼）全靠 backExtend 收：给到场景最高和最低的落差除以光的高度角的正弦
   */
  fit?: 'ground' | 'view';
}

const RAYS: [number, number][] = [...CORNERS, [0, 0]];

/**
 * 级联：写进 out[0…]，返回这一帧用了几张。第 i 张包住"从看得见的最近处到第 i + 1 个分界"的那块地面和上面 casterHeight 以内的东西
 * （后一张包着前一张：两张交界的地方后一张一定有数，着色器在前一张的边上往后一张混）。
 * 视线距离从近裁剪面量起，和 fitShadow 一样；看得见的最近处 = 视锥最早碰到"地面到 casterHeight 那一层"的地方
 * （镜头在这一层里面就是 0；高空俯视时是镜头到楼顶的距离——几张图全用在看得见的那一片上），最远处 = 视线落地的地方，不超过 maxDistance。
 * 每张各自取包围球、各自按纹素对齐：镜头平移时哪一张都不抖。
 */
export function fitShadowCascades(input: ShadowCascadeInput, out: ShadowFit[]): number {
  const count = Math.min(MAX_SHADOW_CASCADES, Math.max(1, Math.floor(input.cascades)));
  const prev = input.prevRadii;
  const prevOf = (i: number): number | undefined => {
    const r = prev?.[i];
    return r !== undefined && r > 0 ? r : undefined;
  };
  const single = (): number => {
    out[0] = fitShadow({ ...input, prevRadius: prevOf(0) }, out[0]);
    return 1;
  };
  if (count === 1 || input.bounds) return single();
  const groundY = input.groundY ?? 0;
  const top = groundY + input.casterHeight;
  const inv = input.invViewProj;
  const view = input.fit === 'view';
  // 每条视线（四角 + 正中）：起点、方向、落地的距离
  const rays: number[] = [];
  let near = Infinity;
  let far = 0;
  for (const [nx, ny] of RAYS) {
    const a = unproject(inv, nx, ny, 0);
    const b = unproject(inv, nx, ny, 1);
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    let ground = dy < -1e-5 ? (groundY - a[1]) / dy : Infinity;
    if (view || !(ground >= 0) || ground > input.maxDistance) ground = input.maxDistance;
    const enter = view || a[1] <= top ? 0 : dy < -1e-5 ? (top - a[1]) / dy : Infinity;
    near = Math.min(near, Math.min(enter, input.maxDistance));
    far = Math.max(far, ground);
    rays.push(a[0], a[1], a[2], dx, dy, dz, ground);
  }
  if (!(far > near + 1e-3)) return single();
  const splits = cascadeSplits(near, far, count, input.lambda);
  const pts: number[] = [];
  for (let i = 0; i < count; i++) {
    pts.length = 0;
    for (let r = 0; r < rays.length; r += 7) {
      for (const d of [near, splits[i + 1]!]) {
        const t = Math.min(d, rays[r + 6]!);
        const x = rays[r]! + rays[r + 3]! * t;
        const z = rays[r + 2]! + rays[r + 5]! * t;
        if (view) pts.push(x, rays[r + 1]! + rays[r + 4]! * t, z);
        else pts.push(x, groundY, z, x, top, z);
      }
    }
    out[i] = fitPoints(pts, input, prevOf(i), out[i]);
  }
  return count;
}

/** 一组点的包围球 → 对齐到纹素的正交投影 */
function fitPoints(pts: number[], input: Pick<ShadowFitInput, 'lightDir' | 'resolution' | 'backExtend'>, prev: number | undefined, out?: ShadowFit): ShadowFit {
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

/**
 * 隔几帧才重画的那张图还能不能接着用：这一帧该有的取景（want）比图里画的那份（kept）挪了、大了多少，占 kept 半边长的比例。
 * 取景本来就比看得见的那一块放大了几个百分点，挪得比这少就还盖得住。没画过的是 Infinity
 */
export function fitDrift(kept: ShadowFit, want: ShadowFit): number {
  if (!(kept.radius > 0)) return Infinity;
  const a = kept.viewProj, b = want.viewProj;
  // 正交投影的每一行 = 单位方向 × 缩放，平移除以缩放就是米
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    const d = a[12 + i]! / Math.hypot(a[i]!, a[4 + i]!, a[8 + i]!) - b[12 + i]! / Math.hypot(b[i]!, b[4 + i]!, b[8 + i]!);
    sum += d * d;
  }
  return (Math.sqrt(sum) + Math.max(0, want.radius - kept.radius)) / kept.radius;
}

export function copyFit(from: ShadowFit, to: ShadowFit): void {
  to.viewProj.set(from.viewProj);
  to.shadowMat.set(from.shadowMat);
  to.radius = from.radius;
  to.texel = from.texel;
}

function unproject(inv: Float32Array, nx: number, ny: number, nz: number): Vec3 {
  const x = inv[0]! * nx + inv[4]! * ny + inv[8]! * nz + inv[12]!;
  const y = inv[1]! * nx + inv[5]! * ny + inv[9]! * nz + inv[13]!;
  const z = inv[2]! * nx + inv[6]! * ny + inv[10]! * nz + inv[14]!;
  const w = inv[3]! * nx + inv[7]! * ny + inv[11]! * nz + inv[15]!;
  return [x / w, y / w, z / w];
}
