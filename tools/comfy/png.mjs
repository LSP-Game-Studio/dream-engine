// 很小的 PNG 读写：只为去背之后的那一步清理（把几乎透明的薄雾压成全透明）不必引依赖。
// 只认 8 位、不隔行的 RGBA（颜色类型 6）和 RGB（颜色类型 2）；别的抛错。写出去一律是 8 位 RGBA。
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** PNG 里的文字（tEXt 和没压缩的 iTXt）：关键字 → 内容。ComfyUI 把工作流存在 prompt 里 */
export function readPngText(bytes) {
  const buf = Buffer.from(bytes.buffer ?? bytes, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  const texts = {};
  for (let at = 8; at + 8 <= buf.length; ) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + length);
    const end = body.indexOf(0);
    if (type === 'tEXt' && end > 0) texts[body.toString('latin1', 0, end)] = body.toString('latin1', end + 1);
    else if (type === 'iTXt' && end > 0 && body[end + 1] === 0) {
      // 关键字 0 压缩标志 压缩方法 语言 0 译名 0 正文（UTF-8）
      const lang = body.indexOf(0, end + 3);
      const translated = lang < 0 ? -1 : body.indexOf(0, lang + 1);
      if (translated >= 0) texts[body.toString('latin1', 0, end)] = body.toString('utf8', translated + 1);
    } else if (type === 'IEND') break;
    at += 12 + length;
  }
  return texts;
}

/** @returns {{ width: number, height: number, data: Uint8Array }} data 是 RGBA，行优先 */
export function decodePng(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat = [];
  for (let at = 8; at + 8 <= buf.length; ) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9];
      if (body[8] !== 8 || (colorType !== 6 && colorType !== 2) || body[12] !== 0) throw new Error('only 8-bit, non-interlaced RGB or RGBA PNGs are supported');
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (colorType < 0) throw new Error('PNG has no header');
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const lines = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? lines[dst + x - bpp] : 0;
      const b = y > 0 ? lines[dst + x - stride] : 0;
      const c = x >= bpp && y > 0 ? lines[dst + x - stride - bpp] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`bad PNG filter ${filter}`);
      lines[dst + x] = v & 0xff;
    }
  }
  if (bpp === 4) return { width, height, data: lines };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < lines.length; i += 3, j += 4) {
    data[j] = lines[i];
    data[j + 1] = lines[i + 1];
    data[j + 2] = lines[i + 2];
    data[j + 3] = 255;
  }
  return { width, height, data };
}

function chunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

/** 写成 8 位 RGBA 的 PNG */
export function encodePng({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * 去背之后的清理：不透明度低于 threshold（缺省 16）的像素压成全透明（颜色也清零）。
 * 模型出的透明底常留一层不透明度 1–15 的薄雾，叠在深色背景上会显出一圈灰。
 * @returns {{ bytes: Buffer, cleared: number, opaque: number }} cleared = 被压掉的像素数，opaque = 剩下不透明度 > 0 的像素数
 */
export function cleanAlpha(bytes, threshold = 16) {
  const img = decodePng(bytes);
  let cleared = 0;
  let opaque = 0;
  for (let i = 3; i < img.data.length; i += 4) {
    const a = img.data[i];
    if (a === 0) continue;
    if (a < threshold) {
      img.data[i - 3] = 0;
      img.data[i - 2] = 0;
      img.data[i - 1] = 0;
      img.data[i] = 0;
      cleared++;
    } else opaque++;
  }
  return { bytes: encodePng(img), cleared, opaque };
}
