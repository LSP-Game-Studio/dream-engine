// 总览：把一组截图按格子拼成一张，每格上面一条写名字。一眼看完一组，再去翻单张。
import sharp from 'sharp'; // 仓库根的开发依赖（sheet.mjs 也用它），这里不另外声明

const BAR = 24, GAP = 4, BACK = '#1c1c1c';
const escape = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/**
 * cells [{ png: Buffer, label }]；o.cols 一行几格（格子不够一行时按实际的）；o.width 每格多宽。
 * 每张按原来的长宽比缩到格宽，一行的高度跟这行最高的那张。返回 PNG
 */
export async function contactSheet(cells, { cols = 3, width = 480 } = {}) {
  if (cells.length === 0) throw new Error('一张图都没有，拼不了总览');
  const n = Math.max(1, Math.min(cols, cells.length));
  const thumbs = await Promise.all(cells.map(({ png }) => sharp(png).resize({ width }).removeAlpha().png().toBuffer({ resolveWithObject: true })));
  const layers = [];
  let y = 0;
  for (let i = 0; i < cells.length; i += n) {
    const row = thumbs.slice(i, i + n);
    row.forEach((t, k) => {
      const left = k * (width + GAP);
      // 每格的字各是一张小图：太长的在自己格子里裁掉，不盖到隔壁
      layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${BAR}"><text x="6" y="17" font-family="Consolas, Menlo, monospace" font-size="14" fill="#ede3cf">${escape(cells[i + k].label)}</text></svg>`), left, top: y });
      layers.push({ input: t.data, left, top: y + BAR });
    });
    y += BAR + Math.max(...row.map((t) => t.info.height)) + GAP;
  }
  return sharp({ create: { width: n * width + (n - 1) * GAP, height: y - GAP, channels: 3, background: BACK } }).composite(layers).png().toBuffer();
}
