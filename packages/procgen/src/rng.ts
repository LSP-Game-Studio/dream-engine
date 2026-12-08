// 随机源的最小接口：工具箱里带随机的原语（log、plank、rock、crag、tileRoof、thatchBand、varyFaces、thatchSlope、vary、pick）只用到这四个方法。
// 原来直接用内核的 Rng 类型（@wuxia/kernel）；工具箱不依赖内核，这里只写结构类型，内核的 Rng 天然满足它，直接传进来即可。
// 同种子同结果的约定由调用方给的随机源保证。
export interface Rng {
  /** [0, 2^32) 的整数 */
  u32(): number;
  /** [min, max) 的浮点数 */
  range(min: number, max: number): number;
  /** [min, max] 的整数（含两端） */
  int(min: number, max: number): number;
  /** 以概率 p 返回 true */
  chance(p: number): boolean;
}
