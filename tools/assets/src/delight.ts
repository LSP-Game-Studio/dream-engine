// 贴图空间的"去光照"（只用来和材质修正对照，见 packages/game/data/view/lod.yaml 的 shading）：
// 生成的角色底色里烘了明暗。估计低频的明暗、除掉一部分：
//   亮度 L（sRGB 解码到线性后的 Rec.709 亮度）→ 只在 UV 岛里做的大半径模糊（归一化卷积：模糊(L·岛) ÷ 模糊(岛)）= 低频明暗 B
//   S = (B ÷ 全图岛内的平均亮度)，夹在 [lo, hi]；去光照的底色 = 底色 ÷ S^strength（线性空间，逐通道一样，不改色相）
// 毛病是明摆着的：低频里分不清"烘进去的阴影"和"本来就深的东西"（深色靴子、黑头发会被抬成灰的）——所以只除一部分。
import type { MeshData, ModelData, TextureData } from '@dream/format';
import { islandMask } from './dilate';

export interface DelightOptions {
  /** 模糊半径（像素，按 1024 的贴图算，别的尺寸按比例） */
  radius?: number;
  /** 除掉多少：0 = 不动，1 = 全除 */
  strength?: number;
  /** S 的夹取范围 */
  lo?: number;
  hi?: number;
}

const toLin = (c: number): number => {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (x: number): number => {
  const v = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
};

/** 盒式模糊（积分图），w × h 的单通道 */
function boxBlur(src: Float64Array, w: number, h: number, r: number): Float64Array {
  const sat = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x]!;
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1]! + row;
    }
  }
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = sat[y1 * (w + 1) + x1]! - sat[y0 * (w + 1) + x1]! - sat[y1 * (w + 1) + x0]! + sat[y0 * (w + 1) + x0]!;
    }
  }
  return out;
}

/** 线性 RGBA8（sRGB 编码）的像素就地去光照；返回改过的像素数 */
export function delightPixels(px: Uint8Array, mask: Uint8Array, w: number, h: number, o: DelightOptions = {}): number {
  const r = Math.max(1, Math.round(((o.radius ?? 24) * w) / 1024));
  const strength = o.strength ?? 0.6;
  const lo = o.lo ?? 0.55;
  const hi = o.hi ?? 1.6;
  const L = new Float64Array(w * h);
  const M = new Float64Array(w * h);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i]) continue;
    const l = 0.2126 * toLin(px[i * 4]!) + 0.7152 * toLin(px[i * 4 + 1]!) + 0.0722 * toLin(px[i * 4 + 2]!);
    L[i] = l;
    M[i] = 1;
    sum += l;
    n++;
  }
  if (n === 0) return 0;
  const mean = sum / n;
  // 两遍盒式模糊近似高斯
  const bl = boxBlur(boxBlur(L, w, h, r), w, h, r);
  const bm = boxBlur(boxBlur(M, w, h, r), w, h, r);
  let changed = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || bm[i]! <= 0) continue;
    const s = Math.max(lo, Math.min(hi, bl[i]! / bm[i]! / mean));
    const k = 1 / s ** strength;
    for (let c = 0; c < 3; c++) px[i * 4 + c] = toSrgb(Math.min(1, toLin(px[i * 4 + c]!) * k));
    changed++;
  }
  return changed;
}

/** 一个模型的底色贴图去光照（网格用到的、带 UV 的那几张），返回新的模型（别的不动） */
export async function delightModel(model: ModelData, o: DelightOptions = {}): Promise<ModelData> {
  const sharp = (await import('sharp')).default;
  const mesh: MeshData = model.meshes[0]!;
  if (!mesh.uvs) return model;
  const used = new Set(mesh.submeshes.map((sm) => model.materials[sm.material]?.texture).filter((t): t is number => t !== undefined));
  const textures: TextureData[] = [...model.textures];
  for (const t of used) {
    const tex = textures[t]!;
    const { data, info } = await sharp(Buffer.from(tex.bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const px = new Uint8Array(data.buffer, data.byteOffset, data.length);
    const mask = islandMask(mesh.uvs, mesh.indices, info.width, info.height);
    delightPixels(px, mask, info.width, info.height, o);
    const raw = sharp(Buffer.from(px), { raw: { width: info.width, height: info.height, channels: 4 } });
    const bytes = tex.mimeType === 'image/png' ? await raw.png().toBuffer() : await raw.webp({ quality: 90, alphaQuality: 100, effort: 6 }).toBuffer();
    textures[t] = { ...tex, bytes: new Uint8Array(bytes) };
  }
  return { ...model, name: `${model.name}.delit`, textures };
}
