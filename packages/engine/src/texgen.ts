// 程序化贴图的小工具：从一张高度图算法线贴图。纯数学，不碰 GPU。
// 结果交给 Renderer.createTextureFromPixels(pixels, w, h, false)（线性，不是 sRGB），当材质的 normalTexture。

/**
 * 高度图 → 切线空间的法线贴图（rgba 8 位，rgb = 法线 × 0.5 + 0.5）。
 * height 是 width × height 个数（任意量程）；strength 越大起伏越陡；四边按平铺接上（可以无缝重复）
 */
export function normalFromHeight(height: ArrayLike<number>, width: number, heightPx: number, strength = 1): Uint8Array {
  const out = new Uint8Array(width * heightPx * 4);
  const at = (x: number, y: number): number => height[((y + heightPx) % heightPx) * width + ((x + width) % width)]!;
  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < width; x++) {
      // 索贝尔算子：比直接左右相减平滑
      const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const dy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      let nx = (-dx * strength) / 8;
      // 贴图的 v 朝下：高度往下增大时法线朝上（贴图空间的 −y）
      let ny = (-dy * strength) / 8;
      let nz = 1;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const o = (y * width + x) * 4;
      out[o] = Math.round((nx * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}

/** 把三张灰度（0…1）并成遮蔽 / 粗糙度 / 金属度的贴图（rgba 8 位）；没给的通道填 1 */
export function packOrm(width: number, heightPx: number, o: { occlusion?: ArrayLike<number>; roughness?: ArrayLike<number>; metallic?: ArrayLike<number> }): Uint8Array {
  const out = new Uint8Array(width * heightPx * 4);
  const byte = (src: ArrayLike<number> | undefined, i: number): number => (src ? Math.round(Math.min(1, Math.max(0, src[i]!)) * 255) : 255);
  for (let i = 0; i < width * heightPx; i++) {
    out[i * 4] = byte(o.occlusion, i);
    out[i * 4 + 1] = byte(o.roughness, i);
    out[i * 4 + 2] = byte(o.metallic, i);
    out[i * 4 + 3] = 255;
  }
  return out;
}
