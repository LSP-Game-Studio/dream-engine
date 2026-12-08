// 画面上的地形高度（客户端设计 §22）：一张规则网格的高度图。引擎只拿它做两件事——
//   1. 地面标记贴地：标记画成 MARK_GRID × MARK_GRID 的细分网格，顶点着色器按世界 xz 在高度图上双线性取高（textureLoad）；
//   2. 拾取：TopDownCamera.screenToSurface 沿视线走、碰到 h(x, z) 的那一点。
// 高度图是谁算的、按什么规则算，引擎不管（不知道游戏规则）；没有高度图时一切照平地。纯数学，可在 Node 里测试。

/** 一张高度图：(x0, z0) 是第 0 列第 0 行的世界坐标，step 米一格，行优先（row * cols + col），单位米 */
export interface TerrainGrid {
  x0: number;
  z0: number;
  step: number;
  cols: number;
  rows: number;
  heights: Float32Array;
}

/** 地面标记细分成几乘几的网格（有高度图时；没有时是一整块四边形） */
export const MARK_GRID = 20;

/** 有高度图时标记额外抬高多少（米）：细分网格的弦和地面网格之间的那一点差，靠它压住，不和地面打架 */
export const MARK_TERRAIN_LIFT = 0.05;

/** 在高度图上双线性取高；出了网格按边上的值 */
export function sampleTerrain(grid: TerrainGrid, x: number, z: number): number {
  const fx = Math.min(Math.max((x - grid.x0) / grid.step, 0), grid.cols - 1);
  const fz = Math.min(Math.max((z - grid.z0) / grid.step, 0), grid.rows - 1);
  const i = Math.min(Math.floor(fx), grid.cols - 2);
  const j = Math.min(Math.floor(fz), grid.rows - 2);
  if (i < 0 || j < 0) return grid.heights[0] ?? 0;
  const u = fx - i;
  const v = fz - j;
  const h = grid.heights;
  const c = grid.cols;
  const a = h[j * c + i]!;
  const b = h[j * c + i + 1]!;
  const d = h[(j + 1) * c + i]!;
  const e = h[(j + 1) * c + i + 1]!;
  return (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v;
}
