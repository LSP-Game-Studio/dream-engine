// 贴图重编码：限制最长边、凑成 2 的幂、转 webp / png。
import type { TextureData } from '@dream/format';
import sharp from 'sharp';
import { decodeKtx2, isKtx2, ktx2Header } from './ktx2';

export interface TextureOptions {
  /** 最长边上限，缺省 1024 */
  maxSize?: number;
  /** 输出格式，缺省 webp */
  format?: 'webp' | 'png';
  /** webp 有损质量，缺省 90。最长边不超过 losslessBelow 的小图一律无损 */
  quality?: number;
  /** 缺省 256：手绘小贴图有损压缩会糊 */
  losslessBelow?: number;
}

/** 贴图当什么用：底色（sRGB）、法线（线性；glTF 的绿通道朝上，翻成引擎的朝下）、遮蔽粗糙金属（线性） */
export type TextureRole = 'color' | 'normal' | 'orm';

export interface TextureInfo {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  hasAlpha: boolean;
  /** alpha 通道里确实有不透明以外的值 */
  usesAlpha: boolean;
}

/** 不大于 n 的最大 2 的幂，再夹到 cap 以内 */
function potFloor(n: number, cap: number): number {
  let p = 1;
  while (p * 2 <= n && p * 2 <= cap) p *= 2;
  return p;
}

/** 最接近 n 的 2 的幂（比例意义上），夹到 cap 以内 */
function potNearest(n: number, cap: number): number {
  const lo = potFloor(n, cap);
  const hi = lo * 2;
  if (hi > cap) return lo;
  return n / lo > hi / n ? hi : lo;
}

export async function encodeTexture(
  name: string,
  source: Uint8Array,
  srgb: boolean,
  options: TextureOptions = {},
  role: TextureRole = 'color',
): Promise<{ texture: TextureData; info: TextureInfo }> {
  const maxSize = options.maxSize ?? 1024;
  const format = options.format ?? 'webp';
  const img = sharp(source, { failOn: 'none' });
  const meta = await img.metadata();
  const sw = meta.width ?? 0, sh = meta.height ?? 0;
  if (!sw || !sh) throw new Error(`贴图 ${name} 解码失败`);
  const w = potNearest(sw, maxSize), h = potNearest(sh, maxSize);
  const hasAlpha = meta.hasAlpha === true;
  let usesAlpha = false;
  if (hasAlpha) {
    const stats = await sharp(source, { failOn: 'none' }).extractChannel('alpha').stats();
    usesAlpha = (stats.channels[0]?.min ?? 255) < 250;
  }
  let pipeline = img;
  if (w !== sw || h !== sh) pipeline = pipeline.resize(w, h, { fit: 'fill', kernel: 'lanczos3' });
  // 没用到的 alpha 通道直接去掉，省一个通道也省得下游误判成镂空材质
  if (hasAlpha && (!usesAlpha || role !== 'color')) pipeline = pipeline.removeAlpha();
  // 法线贴图：glTF 约定绿通道朝贴图的上方（−v），引擎的约定是红朝 +u、绿朝 +v（format 的 MaterialData.normalTexture）：绿翻过来
  if (role === 'normal') pipeline = pipeline.toColourspace('srgb').linear([1, -1, 1], [0, 255, 0]);
  let bytes: Buffer;
  let mimeType: string;
  if (format === 'png') {
    bytes = await pipeline.png({ compressionLevel: 9 }).toBuffer();
    mimeType = 'image/png';
  } else {
    const lossless = Math.max(w, h) <= (options.losslessBelow ?? 256);
    // 法线贴图的红绿是两个方向分量：有损 webp 的色度降采样会把它们糊掉，用近无损
    const webp = lossless ? { lossless: true, effort: 6 } : role === 'normal' ? { nearLossless: true, quality: 60, effort: 6 } : { quality: options.quality ?? 90, alphaQuality: 100, effort: 6 };
    bytes = await pipeline.webp(webp).toBuffer();
    mimeType = 'image/webp';
  }
  return {
    texture: { name, mimeType, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice(), srgb },
    info: { width: w, height: h, sourceWidth: sw, sourceHeight: sh, hasAlpha, usesAlpha },
  };
}

/**
 * 已经编好的贴图缩到最长边不超过 cap（2 的幂），格式不变地重编一遍（webp：法线近无损，小图无损，别的有损 quality）。
 * 已经不大于 cap 的原样返回。法线贴图的通道不动（convert 时已经翻成引擎的约定）
 */
export async function shrinkTexture(texture: TextureData, cap: number, role: TextureRole = 'color', quality = 90): Promise<TextureData> {
  const meta = await sharp(Buffer.from(texture.bytes), { failOn: 'none' }).metadata();
  const sw = meta.width ?? 0, sh = meta.height ?? 0;
  if (Math.max(sw, sh) <= cap) return texture;
  const w = potFloor(sw, cap), h = potFloor(sh, cap);
  const img = sharp(Buffer.from(texture.bytes), { failOn: 'none' }).resize(w, h, { fit: 'fill', kernel: 'lanczos3' });
  let bytes: Buffer;
  let mimeType = texture.mimeType;
  if (texture.mimeType === 'image/png') bytes = await img.png({ compressionLevel: 9 }).toBuffer();
  else {
    const lossless = Math.max(w, h) <= 256;
    bytes = await img.webp(lossless ? { lossless: true, effort: 6 } : role === 'normal' ? { nearLossless: true, quality: 60, effort: 6 } : { quality, alphaQuality: 100, effort: 6 }).toBuffer();
    mimeType = 'image/webp';
  }
  return { ...texture, mimeType, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice() };
}

/** 解码成 RGBA8（离线渲染、取色用）。KTX2 的（ktx2.ts）解第 0 级 */
export async function decodeTextureRgba(bytes: Uint8Array): Promise<{ width: number; height: number; data: Uint8Array }> {
  if (isKtx2(bytes)) {
    const k = await decodeKtx2(bytes);
    return { width: k.width, height: k.height, data: k.data };
  }
  const { data, info } = await sharp(bytes, { failOn: 'none' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

/** 读出图片尺寸（inspect 用） */
export async function textureSize(bytes: Uint8Array): Promise<{ width: number; height: number }> {
  if (isKtx2(bytes)) {
    const h = ktx2Header(bytes);
    return { width: h.width, height: h.height };
  }
  const meta = await sharp(bytes, { failOn: 'none' }).metadata();
  return { width: meta.width ?? 0, height: meta.height ?? 0 };
}

/** 贴图转成 PNG 文件的字节（导出给别的工具看；KTX2 的先解开） */
export async function texturePng(bytes: Uint8Array): Promise<Uint8Array> {
  if (!isKtx2(bytes)) return new Uint8Array(await sharp(bytes, { failOn: 'none' }).png().toBuffer());
  const k = await decodeKtx2(bytes);
  return new Uint8Array(await sharp(Buffer.from(k.data), { raw: { width: k.width, height: k.height, channels: 4 } }).png().toBuffer());
}
