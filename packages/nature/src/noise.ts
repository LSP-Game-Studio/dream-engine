// 地形、草地、云共用的二维噪声（纯函数，同样的坐标永远同样的值）。
/** 两个整数定一个 0..1 */
export const hash = (i: number, j: number): number => {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const smooth = (t: number): number => t * t * (3 - 2 * t);
/** a 以下是 0、b 以上是 1，中间平滑过渡（a 可以大于 b） */
export const step01 = (a: number, b: number, x: number): number => smooth(Math.min(1, Math.max(0, (x - a) / (b - a))));
/** 一层值噪声 0..1，起伏的尺度是 1 */
export function noise(x: number, z: number): number {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const u = smooth(x - i);
  const v = smooth(z - j);
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
}
/** 几层叠起来（每层细一倍、弱一半），0..1，多数落在 0.3–0.7 */
export function fbm(x: number, z: number, octaves = 4): number {
  let s = 0;
  let a = 0.5;
  let n = 0;
  for (let o = 0; o < octaves; o++) {
    s += noise(x, z) * a;
    n += a;
    a *= 0.5;
    x = x * 2.03 + 17.1;
    z = z * 2.03 - 9.7;
  }
  return s / n;
}
