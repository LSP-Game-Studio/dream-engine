// 树冠的明暗：叶簇卡片原来一样亮，整团看着像剪纸。载入细模的时候按叶子的疏密算一遍"这儿能见到多少天"，
// 乘进顶点色：冠里头、底下暗，外缘和顶上亮；再给每张卡片一点自己的深浅和黄绿偏向。纯数据，不碰渲染器。
import type { MeshData } from '@dream/format';

export interface ShadeOptions {
  /** 最里头暗到几成 */
  floor?: number;
  /** 疏密的格子边长（米） */
  cell?: number;
  /** 每张卡片深浅差多少 */
  vary?: number;
  /** 往黄 / 往青偏多少（花树给 0） */
  hue?: number;
}

const DIRS: readonly (readonly [number, number, number, number])[] = [
  [0, 1, 0, 2.2],
  ...[0, 1, 2, 3, 4, 5].map((i) => [Math.cos(i * 1.047) * 0.72, 0.69, Math.sin(i * 1.047) * 0.72, 1] as const),
  ...[0, 1, 2, 3].map((i) => [Math.cos(i * 1.571 + 0.5) * 0.97, 0.2, Math.sin(i * 1.571 + 0.5) * 0.97, 0.7] as const),
];

const hash = (a: number, b: number, c: number): number => {
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return s - Math.floor(s);
};

/** leafy：哪几段材质是叶子。返回换了顶点色的网格（别的数组共用） */
export function shadeFoliage(mesh: MeshData, leafy: (material: number) => boolean, o: ShadeOptions = {}): MeshData {
  const P = mesh.positions, I = mesh.indices, n = P.length / 3;
  const floor = o.floor ?? 0.34, vary = o.vary ?? 0.16, hue = o.hue ?? 1;
  const tris: number[] = [];
  for (const s of mesh.submeshes) if (leafy(s.material)) for (let i = s.start; i < s.start + s.count; i += 3) tris.push(i);
  if (!tris.length) return mesh;
  // 连在一起的三角形是一张卡片
  const up = new Int32Array(n).map((_, i) => i);
  const find = (v: number): number => {
    while (up[v] !== v) v = up[v] = up[up[v]!]!;
    return v;
  };
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const i of tris) {
    const a = find(I[i]!);
    up[find(I[i + 1]!)] = a;
    up[find(I[i + 2]!)] = a;
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) {
      const x = P[I[i + k]! * 3 + c]!;
      lo[c] = Math.min(lo[c]!, x);
      hi[c] = Math.max(hi[c]!, x);
    }
  }
  const size = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  const cell = o.cell ?? Math.max(0.25, size / 18);
  const nx = Math.ceil((hi[0]! - lo[0]!) / cell) + 1, ny = Math.ceil((hi[1]! - lo[1]!) / cell) + 1, nz = Math.ceil((hi[2]! - lo[2]!) / cell) + 1;
  const dens = new Float32Array(nx * ny * nz);
  const at = (x: number, y: number, z: number): number => Math.floor((x - lo[0]!) / cell) + nx * (Math.floor((y - lo[1]!) / cell) + ny * Math.floor((z - lo[2]!) / cell));
  for (const i of tris) {
    const a = I[i]! * 3, b = I[i + 1]! * 3, c = I[i + 2]! * 3;
    const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!, vx = P[c]! - P[a]!, vy = P[c + 1]! - P[a + 1]!, vz = P[c + 2]! - P[a + 2]!;
    const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    // 一个三角形比一格大：撒四个点
    for (const [p, q] of [[0.33, 0.33], [0.7, 0.15], [0.15, 0.7], [0.12, 0.12]] as const) dens[at(P[a]! + ux * p + vx * q, P[a + 1]! + uy * p + vy * q, P[a + 2]! + uz * p + vz * q)]! += area / 4;
  }
  // 每格的叶面积换成走过一格挡掉多少；疏密按这棵树自己最密处的八成归一，大树小树一个样
  const full = [...dens].filter((x) => x > 0).sort((a, b) => a - b);
  const ref = full[Math.floor(full.length * 0.8)] || 1;
  const vis = new Map<number, number>();
  const see = (x: number, y: number, z: number): number => {
    let sum = 0, total = 0;
    for (const [dx, dy, dz, w] of DIRS) {
      let t = 0;
      for (let k = 1; k < 14; k++) {
        const ix = Math.floor((x + dx * k * cell - lo[0]!) / cell), iy = Math.floor((y + dy * k * cell - lo[1]!) / cell), iz = Math.floor((z + dz * k * cell - lo[2]!) / cell);
        if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) break;
        t += dens[ix + nx * (iy + ny * iz)]!;
      }
      sum += Math.exp((-t / ref) * 0.42) * w;
      total += w;
    }
    return sum / total;
  };
  const colors = mesh.colors ? new Float32Array(mesh.colors) : new Float32Array(n * 4).fill(1);
  const done = new Uint8Array(n);
  for (const i of tris) for (let k = 0; k < 3; k++) {
    const v = I[i + k]!;
    if (done[v]) continue;
    done[v] = 1;
    vis.set(v, see(P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!));
  }
  // 平均亮度不变：暗处暗下去多少，亮处就提上来多少
  let mean = 0;
  for (const x of vis.values()) mean += floor + (1 - floor) * x;
  mean /= vis.size;
  for (const [v, x] of vis) {
    const id = find(v), h = hash(id, 3.1, 7.7), h2 = hash(id, 9.2, 1.3);
    const lit = Math.min(1.42, ((floor + (1 - floor) * x) / mean) * (1 + (h - 0.5) * 2 * vary));
    // 见光的偏黄，背阴的偏青
    const warm = ((h2 - 0.5) * 0.22 + (x - 0.5) * 0.24) * hue;
    colors[v * 4] = colors[v * 4]! * lit * (1 + warm);
    colors[v * 4 + 1] = colors[v * 4 + 1]! * lit * (1 + warm * 0.15);
    colors[v * 4 + 2] = colors[v * 4 + 2]! * lit * (1 - warm * 0.7);
  }
  return { ...mesh, colors };
}
