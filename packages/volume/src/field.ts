// 场：at(x, y, z) 是到地形表面的大致距离（米），负的在石头里。不必是准的距离，但有一条约定：
// 走一米，数值最多变 steep（建网格、沿线找表面时靠它跳过空的地方；说小了会漏掉薄的东西）。
// 缺省方向：y 朝上，单位米。部件多的场，within(box) 只留够得着这个盒子的那几样，建一块网格前叫一次，快很多。
export type V3 = [number, number, number];
export interface Box {
  min: Readonly<V3>;
  max: Readonly<V3>;
}
export interface Field {
  at(x: number, y: number, z: number): number;
  /** 走一米数值最多变多少（缺省 1） */
  readonly steep?: number;
  /**
   * 此外还可能突然错开多少（缺省 0）：岩壁一块进一块出的硬边，走几厘米就差几米，写进 steep 会让哪儿都跳不过去。
   * 只在表面附近（这么多以内）错开，远处照旧守着 steep
   */
  readonly jump?: number;
  /**
   * 通常走一米变多少（缺省 = steep）。steep 要管住最坏的地方，往往比大多数地方陡好几倍，照它建网格几乎一格也省不下来；
   * 给了这个，建网格先照它挑出表面附近的格子，再顺着表面一路跟到底：连着的面不会断，只可能漏掉整个藏在空处的小碎块
   */
  readonly usual?: number;
  /** 同一个场，只保证这个盒子里的值对 */
  within?(box: Box): Field;
}

/** 圆滑的并（取小）：k 是接缝处圆多宽 */
export function smin(a: number, b: number, k: number): number {
  const h = k - Math.abs(a - b);
  return h <= 0 ? (a < b ? a : b) : (a < b ? a : b) - (h * h) / (4 * k);
}
/** 圆滑的交（取大）；挖洞 = smax(地, -洞, k) */
export function smax(a: number, b: number, k: number): number {
  const h = k - Math.abs(a - b);
  return h <= 0 ? (a > b ? a : b) : (a > b ? a : b) + (h * h) / (4 * k);
}
/** 点到盒子的距离（盒子里是 0） */
export function boxDistance(b: Box, x: number, y: number, z: number): number {
  const dx = Math.max(b.min[0] - x, 0, x - b.max[0]), dy = Math.max(b.min[1] - y, 0, y - b.max[1]), dz = Math.max(b.min[2] - z, 0, z - b.max[2]);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
