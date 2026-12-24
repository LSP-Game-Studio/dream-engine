// 两张图逐像素比：纯计算，不读文件、不碰浏览器。像素是按行排好的 0–255 字节，每个像素 channels 个数。

/** 两张图差多少。返回
 *   mean     所有通道差值的平均（0–255 的档）
 *   over     差得多的像素占几成（0–1）：有一个通道差过 big 就算
 *   max      差得最多的一个通道差几档
 *   changed  有任何差别的像素有几个 */
export function comparePixels(a, b, channels, big = 24) {
  if (a.length !== b.length || a.length === 0 || a.length % channels !== 0) throw new Error(`两张图对不上：${a.length} 和 ${b.length} 个字节，每个像素 ${channels} 个`);
  let sum = 0, over = 0, max = 0, changed = 0;
  for (let i = 0; i < a.length; i += channels) {
    let most = 0;
    for (let c = i; c < i + channels; c++) {
      const d = Math.abs(a[c] - b[c]);
      sum += d;
      if (d > most) most = d;
    }
    if (most > 0) changed++;
    if (most > big) over++;
    if (most > max) max = most;
  }
  return { mean: sum / a.length, over: (over * channels) / a.length, max, changed };
}

/** 整张只有一个颜色：多半是没画出来。两张都没画出来时逐像素比是"一样"的，所以要单独查 */
export function isFlat(pixels, channels) {
  for (let i = channels; i < pixels.length; i++) if (pixels[i] !== pixels[i - channels]) return false;
  return true;
}

/** 看差别在哪的图（RGB）：旧图压暗成灰底，有差别的地方标红，差一档也看得见，差得越多越亮 */
export function diffImage(a, b, channels) {
  const out = new Uint8Array((a.length / channels) * 3);
  for (let i = 0, o = 0; i < a.length; i += channels, o += 3) {
    let most = 0, light = 0;
    for (let c = i; c < i + channels; c++) {
      most = Math.max(most, Math.abs(a[c] - b[c]));
      light += a[c];
    }
    const base = (light / channels) * 0.3;
    out[o] = most > 0 ? Math.min(255, 110 + most * 6) : base;
    out[o + 1] = out[o + 2] = most > 0 ? base * 0.4 : base;
  }
  return out;
}
