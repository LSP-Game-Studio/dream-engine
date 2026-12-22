// 没有草的贴图时现画一张：一丛细长的草叶从底边中间往上散开，叶子之间透明。灰白底色，颜色交给草片的 tint。
import type { Renderer, Texture } from '@dream/engine';

/** 一丛草的像素（RGBA，size 见方，透明处垫着叶子的平均色）。同样的 seed 同样的图 */
export function tuftPixels(size = 256, seed = 7, blades = 46): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  let sd = seed >>> 0 || 1;
  const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < size * size; i++) px.set([150, 156, 132, 0], i * 4);
  for (let b = 0; b < blades; b++) {
    // 根挤在下沿中段，尖往两边倒；先画的在后面，暗一点
    const x0 = size * (0.12 + 0.76 * rnd()), tall = size * (0.45 + 0.5 * rnd() * (1 - Math.abs(x0 / size - 0.5) * 0.7));
    const lean = (rnd() - 0.5) * 0.5 * size + (x0 - size / 2) * 0.35, half = size * (0.008 + 0.008 * rnd());
    const tone = (0.62 + 0.38 * (b / blades)) * (0.9 + 0.2 * rnd());
    for (let k = 0; k <= tall; k += 0.5) {
      const f = k / tall, cx = x0 + lean * f * f, y = Math.floor(size - 1 - k), w = half * (1 - f * f * 0.95);
      if (y < 0) break;
      for (let x = Math.max(0, Math.ceil(cx - w - 0.5)); x <= Math.min(size - 1, cx + w + 0.5); x++) {
        // 中间一道亮的叶脉，两边暗
        const v = tone * (0.72 + 0.4 * f) * (1 - 0.25 * Math.abs(x - cx) / (w + 0.5));
        px.set([Math.min(255, 196 * v), Math.min(255, 204 * v), Math.min(255, 168 * v), 255], (y * size + x) * 4);
      }
    }
  }
  return px;
}
export const paintTuft = (r: Renderer, size = 256, seed = 7): Texture => r.createTextureFromPixels(tuftPixels(size, seed), size, size, true);
