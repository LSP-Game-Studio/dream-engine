// 贴图的岛外扩边：把 UV 岛外面（没有三角形覆盖的缝隙）的像素用岛边上的颜色往外填几圈。
//
// 为什么要（生成角色减面）：减面的输出顶点是原顶点的子集，UV 接缝上的顶点会被跳过几个，接缝边从折线变成直线，
// 切进岛外的缝隙一点点——缝隙里是生成器随手填的底色（常常是黑、暗红），模型上就冒出一粒粒的斑点（肩膀、胳膊上最显）。
// 先按原网格的 UV 三角形量出岛的范围，再往外扩 pad 像素，减面之后切进缝隙的那一点采到的就是岛边上的颜色。
import type { MeshData, TextureData } from '@dream/format';

/** 原始 RGBA 像素上的扩边（纯函数，测试用）：mask 1 = 岛内。返回扩了几个像素 */
export function dilateRgba(data: Uint8Array, mask: Uint8Array, width: number, height: number, pad: number): number {
  let filled = 0;
  let cur = mask;
  for (let k = 0; k < pad; k++) {
    const next = cur.slice();
    let changed = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (cur[i]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if ((dx === 0 && dy === 0) || xx < 0 || xx >= width) continue;
            const j = yy * width + xx;
            if (!cur[j]) continue;
            r += data[j * 4]!;
            g += data[j * 4 + 1]!;
            b += data[j * 4 + 2]!;
            a += data[j * 4 + 3]!;
            n++;
          }
        }
        if (n === 0) continue;
        data[i * 4] = Math.round(r / n);
        data[i * 4 + 1] = Math.round(g / n);
        data[i * 4 + 2] = Math.round(b / n);
        data[i * 4 + 3] = Math.round(a / n);
        next[i] = 1;
        changed++;
      }
    }
    cur = next;
    filled += changed;
    if (changed === 0) break;
  }
  return filled;
}

/** 按 UV 三角形量岛：像素中心落在三角形里（边上多算半个像素）的算岛内。v = 0 是图的上沿（glTF 的约定） */
export function islandMask(uvs: Float32Array, indices: Uint32Array, width: number, height: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let f = 0; f < indices.length; f += 3) {
    const a = indices[f]!;
    const b = indices[f + 1]!;
    const c = indices[f + 2]!;
    const ax = uvs[a * 2]! * width, ay = uvs[a * 2 + 1]! * height;
    const bx = uvs[b * 2]! * width, by = uvs[b * 2 + 1]! * height;
    const cx = uvs[c * 2]! * width, cy = uvs[c * 2 + 1]! * height;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 1));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx) + 1));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 1));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy) + 1));
    // 边到点的有符号距离（像素）：三条边都不小于 −0.5 的算在里面
    const edges = [
      [ax, ay, bx, by],
      [bx, by, cx, cy],
      [cx, cy, ax, ay],
    ].map(([px, py, qx, qy]) => {
      const len = Math.hypot(qx! - px!, qy! - py!) || 1;
      return { px: px!, py: py!, nx: (qy! - py!) / len, ny: -(qx! - px!) / len };
    });
    const sign = area > 0 ? -1 : 1;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const sx = x + 0.5;
        const sy = y + 0.5;
        let inside = true;
        for (const e of edges) {
          if (sign * ((sx - e.px) * e.nx + (sy - e.py) * e.ny) < -0.5) {
            inside = false;
            break;
          }
        }
        if (inside) mask[y * width + x] = 1;
      }
    }
  }
  return mask;
}

/**
 * 网格用到的那张底色贴图做岛外扩边，返回新的贴图（编码格式和原来一样；webp 按 quality 有损）。
 * 网格没有 UV 时原样返回
 */
export async function dilateTexture(texture: TextureData, mesh: MeshData, pad = 8, quality = 90): Promise<{ texture: TextureData; filled: number }> {
  if (!mesh.uvs) return { texture, filled: 0 };
  const sharp = (await import('sharp')).default;
  const { data, info } = await sharp(Buffer.from(texture.bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels = new Uint8Array(data.buffer, data.byteOffset, data.length);
  const mask = islandMask(mesh.uvs, mesh.indices, info.width, info.height);
  const filled = dilateRgba(pixels, mask, info.width, info.height, pad);
  const raw = sharp(Buffer.from(pixels), { raw: { width: info.width, height: info.height, channels: 4 } });
  const bytes =
    texture.mimeType === 'image/png'
      ? await raw.png().toBuffer()
      : texture.mimeType === 'image/jpeg'
        ? await raw.jpeg({ quality }).toBuffer()
        : await raw.webp({ quality, alphaQuality: 100, effort: 6 }).toBuffer();
  return { texture: { ...texture, bytes: new Uint8Array(bytes) }, filled };
}
