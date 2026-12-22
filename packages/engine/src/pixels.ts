// 图片字节上的几样小工具（要浏览器：createImageBitmap、OffscreenCanvas）：编 PNG、给带透明的贴图垫底色、把贴图解成取色函数。
import type { TextureData } from '@dream/format';

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
  return out;
}
/** 不压缩的 zlib 流（stored 块）：贴图只在本机内存里过一下，不用省字节 */
function zlibStored(raw: Uint8Array): Uint8Array {
  const blocks = Math.ceil(raw.length / 65535) || 1;
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let at = 2;
  let a = 1, b = 0;
  for (let i = 0; i < blocks; i++) {
    const part = raw.subarray(i * 65535, Math.min(raw.length, (i + 1) * 65535));
    out[at++] = i === blocks - 1 ? 1 : 0;
    out[at++] = part.length & 255;
    out[at++] = part.length >>> 8;
    out[at++] = ~part.length & 255;
    out[at++] = (~part.length >>> 8) & 255;
    out.set(part, at);
    at += part.length;
  }
  // adler32：分段取模
  for (let i = 0; i < raw.length; ) {
    const end = Math.min(raw.length, i + 3800);
    for (; i < end; i++) (a += raw[i]!), (b += a);
    a %= 65521;
    b %= 65521;
  }
  new DataView(out.buffer).setUint32(at, ((b << 16) | a) >>> 0);
  return out;
}
/** RGBA 8 位像素编成 PNG。不压缩：只在内存里过一下，要的是像素原样（经 2D 画布会按透明度预乘，全透明处的颜色保不住） */
export function encodePng(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlibStored(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

/**
 * 带透明的贴图（叶子、草）：透明处的颜色原本是白的或黑的，缩小取样（远看）时会混进来，树和草远看就发白。
 * 这里把透明处的颜色改成不透明处的平均色（透明度不动），返回像素（交给 createTextureFromPixels）。KTX2 的过不了
 */
export async function bleedPixels(bytes: Uint8Array, mimeType: string): Promise<{ pixels: Uint8Array; width: number; height: number }> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mimeType }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  const d = img.data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 200) (r += d[i]!), (g += d[i + 1]!), (b += d[i + 2]!), n++;
  const out = { pixels: new Uint8Array(d.buffer, d.byteOffset, d.byteLength), width: bitmap.width, height: bitmap.height };
  bitmap.close();
  if (!n) return out;
  r /= n; g /= n; b /= n;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3]! / 255;
    if (a > 0.78) continue;
    // 半透明的边按透明度往平均色靠；全透明的直接是平均色
    const k = a < 0.05 ? 0 : a / 0.78;
    d[i] = d[i]! * k + r * (1 - k);
    d[i + 1] = d[i + 1]! * k + g * (1 - k);
    d[i + 2] = d[i + 2]! * k + b * (1 - k);
  }
  return out;
}

/** 同 bleedPixels，但结果编回 PNG 字节：贴图还要当文件往下传的时候用（模型里的贴图）。直接要建贴图就用 bleedPixels，省掉编码再解码 */
export async function bleedAlpha(bytes: Uint8Array, mimeType: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const p = await bleedPixels(bytes, mimeType);
  // 画回画布会按透明度预乘、全透明处的颜色保不住：直接把像素编码成 PNG
  return { bytes: encodePng(p.pixels, p.width, p.height), mimeType: 'image/png' };
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** 把一张颜色贴图解出来缩到 size 见方，返回取色函数；解不了的格式（ktx2）返回 null */
export async function colorSampler(tex: TextureData, size = 128): Promise<((u: number, v: number) => readonly [number, number, number]) | null> {
  if (!/png|webp|jpe?g/.test(tex.mimeType)) return null;
  try {
    const bitmap = await createImageBitmap(new Blob([tex.bytes as BlobPart], { type: tex.mimeType }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const ctx = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bitmap, 0, 0, size, size);
    bitmap.close();
    const px = ctx.getImageData(0, 0, size, size).data;
    const lin = new Float32Array(size * size * 3);
    for (let i = 0; i < size * size; i++) for (let c = 0; c < 3; c++) lin[i * 3 + c] = tex.srgb ? toLinear(px[i * 4 + c]! / 255) : px[i * 4 + c]! / 255;
    return (u, v) => {
      const x = Math.min(size - 1, Math.max(0, Math.floor((u - Math.floor(u)) * size)));
      const y = Math.min(size - 1, Math.max(0, Math.floor((v - Math.floor(v)) * size)));
      const o = (y * size + x) * 3;
      return [lin[o]!, lin[o + 1]!, lin[o + 2]!];
    };
  } catch {
    return null;
  }
}
