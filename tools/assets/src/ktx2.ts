// 贴图压成 KTX2（Basis Universal 的 XUASTC LDR：ASTC 的块再压一道），以及把 KTX2 解回像素（接触表、inspect 用）。
//
// 为什么（2026-12 在 Pixel 9a 上量的，写在 packages/engine/src/ktx2.ts 的文件头）：下发 webp 的话要么不压（显存是四倍多），
// 要么在设备上现压（一个模型的三张贴图 1.3 秒）。KTX2 在设备上转码是毫秒级的，手机上直接是 ASTC、桌面转成 BC7。
// 代价是下载体积：1024 的底色 webp 232 KB → 6 × 6 的块 422 KB（法线贴图反而小：190 → 131 KB）；一个场景的贴图合计大六成
// （整场景量过的数在 README 的"贴图压成 KTX2"）。
//
// 做法：
//   - 这是出文件前的最后一步（ktx2Model）：尺寸、扩边、摊平都做完了，把模型里的 webp / png 解开、压成 KTX2 换回去。
//     已经是 KTX2 的原样留着（可以重复跑）。
//   - 尺寸取成块宽和 4 的公倍数（6 × 6 的块：12 的倍数，1024 → 1020、512 → 504）：WebGPU 要压缩贴图的宽高是块大小的整数倍，
//     这样手机上的 ASTC 6 × 6 和桌面的 BC7（4 × 4）都满足。UV 是 0…1 的，尺寸差这几个像素画面上看不出来。
//   - 最长边不超过 minSize（缺省 256）的不压：手绘的小贴图有损压了会糊（textures.ts 里它们是无损的 webp），本来也不占多少显存。
//   - 质量：底色、遮蔽粗糙金属 75，法线 90（法线的误差直接是明暗的误差）。mip 链由编码器出，存在文件里。
//   - 编码慢（1024 的一张 6 × 6 约十秒）：给了 cacheDir 就按"源字节 + 参数"记下来，同一张图第二次直接取。
//
// 编码器是 vendor/basis 的 WebAssembly（来源、版本、校验值见那里的 README）；它里面也带转码器，解贴图用的就是同一个模块。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { ModelData, TextureData } from '@dream/format';
import sharp from 'sharp';
import type { TextureRole } from './textures';

export const KTX2_MIME = 'image/ktx2';

/** 编码器换版本、同样的输入编出来的文件不一样了就改：旧的缓存不再认 */
const ENCODER_TAG = 'basis-v2_50';

export type Ktx2Block = 4 | 6 | 8;

export interface Ktx2Options {
  /** 块宽（方块）。缺省 6：显存是 4 的 44%，画质在近看的道具上分不出来；特写的角色可以用 4 */
  block?: Ktx2Block;
  /** 各种用处的质量（1…100）。缺省底色 75、法线 90、遮蔽粗糙金属 75 */
  quality?: Partial<Record<TextureRole, number>>;
  /** 编码器的用力程度（0…10）。缺省 3 */
  effort?: number;
  /** 最长边不超过它的贴图不压，缺省 256 */
  minSize?: number;
  /** 按用处限制最长边：超过的先缩小再压（比如法线 1024、底色照旧）。不写 = 不缩 */
  maxSize?: Partial<Record<TextureRole, number>>;
  /** 编好的文件记在这个目录里（不给就不记） */
  cacheDir?: string;
}

export interface Ktx2Report {
  name: string;
  role: TextureRole;
  from: { width: number; height: number; bytes: number; mimeType: string };
  /** 没压的（太小、已经是 KTX2）是 null，原因在 skipped */
  to: { width: number; height: number; bytes: number } | null;
  skipped?: string;
  cached: boolean;
  ms: number;
}

const QUALITY: Readonly<Record<TextureRole, number>> = { color: 75, normal: 90, orm: 75 };

const MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

/** 是不是 KTX2 文件（看开头的十二个字节） */
export function isKtx2(bytes: Uint8Array): boolean {
  if (bytes.length < 48) return false;
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) return false;
  return true;
}

/** KTX2 文件头里写的宽高和级数（不用载转码器） */
export function ktx2Header(bytes: Uint8Array): { width: number; height: number; levels: number } {
  if (!isKtx2(bytes)) throw new Error('不是 KTX2 文件');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: v.getUint32(20, true), height: v.getUint32(24, true), levels: Math.max(1, v.getUint32(40, true)) };
}

/** 压成 KTX2 时这条边取多长：不大于 n 的、块宽和 4 的公倍数（至少一个） */
export function ktx2Size(n: number, block: Ktx2Block): number {
  const unit = block === 6 ? 12 : block;
  return Math.max(unit, Math.floor(n / unit) * unit);
}

interface BasisEncoder {
  setStatusOutput(on: boolean): void;
  setDebug(on: boolean): void;
  setCreateKTX2File(on: boolean): void;
  setKTX2UASTCSupercompression(on: boolean): void;
  setKTX2AndBasisSRGBTransferFunc(srgb: boolean): void;
  setSliceSourceImage(slice: number, pixels: Uint8Array, width: number, height: number, isPng: boolean): boolean;
  setPerceptual(on: boolean): void;
  setCheckForAlpha(on: boolean): void;
  setMipSRGB(on: boolean): void;
  setMipGen(on: boolean): void;
  setFormatModeAndQualityEffort(format: number, quality: number, effort: number): void;
  encode(out: Uint8Array): number;
  delete(): void;
}

interface BasisKtx2File {
  isValid(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLevels(): number;
  getBlockWidth(): number;
  getHasAlpha(): boolean;
  isSRGB(): boolean;
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
  transcodeImage(dst: Uint8Array, level: number, layer: number, face: number, format: number, getAlphaForOpaqueFormats: number, channel0: number, channel1: number): boolean;
  close(): void;
  delete(): void;
}

/** 编码器模块里用到的那几样（它也带着转码器） */
export interface BasisModule {
  initializeBasis(): void;
  BasisEncoder: new () => BasisEncoder;
  KTX2File: new (data: Uint8Array) => BasisKtx2File;
  basis_tex_format: Record<string, { value: number }>;
}

/** 转码器里 RGBA8 的编号（transcoder_texture_format::cTFRGBA32） */
const TF_RGBA32 = 13;

let basis: Promise<BasisModule> | null = null;

/** 载编码器（第一次用到时；三兆的 WebAssembly，载一次） */
export function loadBasis(): Promise<BasisModule> {
  basis ??= (async () => {
    // 官方的胶水代码是 CommonJS 的写法：按 CommonJS 载，WebAssembly 的字节自己读了给它
    const require = createRequire(import.meta.url);
    const factory = require('../vendor/basis/basis_encoder.cjs') as (o: { wasmBinary: Uint8Array }) => Promise<BasisModule>;
    const mod = await factory({ wasmBinary: readFileSync(new URL('../vendor/basis/basis_encoder.wasm', import.meta.url)) });
    mod.initializeBasis();
    return mod;
  })();
  return basis;
}

export interface Ktx2EncodeOptions {
  srgb: boolean;
  block: Ktx2Block;
  quality: number;
  effort: number;
}

/** 一张 RGBA8 的图（宽高已经是块宽和 4 的公倍数）→ KTX2 文件，带整条 mip 链 */
export async function encodeKtx2(rgba: Uint8Array, width: number, height: number, o: Ktx2EncodeOptions): Promise<Uint8Array> {
  if (rgba.length !== width * height * 4) throw new Error('像素数和宽高对不上');
  const unit = o.block === 6 ? 12 : o.block;
  if (width % unit !== 0 || height % unit !== 0) throw new Error(`尺寸 ${width}×${height} 不是 ${unit} 的倍数（${o.block}×${o.block} 的块要这样，见 ktx2Size）`);
  const E = await loadBasis();
  const format = E.basis_tex_format[`cXUASTC_LDR_${o.block}x${o.block}`];
  if (format === undefined) throw new Error(`编码器里没有 ${o.block}×${o.block} 的 XUASTC`);
  const enc = new E.BasisEncoder();
  try {
    enc.setStatusOutput(false);
    enc.setDebug(false);
    enc.setCreateKTX2File(true);
    enc.setKTX2UASTCSupercompression(true);
    enc.setKTX2AndBasisSRGBTransferFunc(o.srgb);
    if (!enc.setSliceSourceImage(0, rgba, width, height, false)) throw new Error('编码器不收这张图');
    // 颜色贴图按人眼的误差压、mip 在线性光里缩；法线和遮蔽粗糙金属是数据，按数值压
    enc.setPerceptual(o.srgb);
    enc.setMipSRGB(o.srgb);
    enc.setMipGen(true);
    // 没有用到透明度的图不带 alpha 通道（块里省下的位给颜色）
    enc.setCheckForAlpha(true);
    enc.setFormatModeAndQualityEffort(format.value, o.quality, o.effort);
    const out = new Uint8Array(width * height * 8 + 4096);
    const n = enc.encode(out);
    if (n === 0) throw new Error('KTX2 编码失败');
    return out.slice(0, n);
  } finally {
    enc.delete();
  }
}

/** KTX2 → 第 0 级的 RGBA8 像素（接触表、离线渲染、对照画质用） */
export async function decodeKtx2(bytes: Uint8Array): Promise<{ width: number; height: number; data: Uint8Array; levels: number; block: number; alpha: boolean; srgb: boolean }> {
  const E = await loadBasis();
  const file = new E.KTX2File(bytes);
  try {
    if (!file.isValid()) throw new Error('不是合法的 KTX2 文件');
    const width = file.getWidth(), height = file.getHeight();
    if (!file.startTranscoding()) throw new Error('KTX2 转码起不来');
    const data = new Uint8Array(file.getImageTranscodedSizeInBytes(0, 0, 0, TF_RGBA32));
    if (!file.transcodeImage(data, 0, 0, 0, TF_RGBA32, 0, -1, -1)) throw new Error('KTX2 解不出来');
    return { width, height, data, levels: file.getLevels(), block: file.getBlockWidth(), alpha: file.getHasAlpha(), srgb: file.isSRGB() };
  } finally {
    file.close();
    file.delete();
  }
}

/**
 * meta.json 的 ktx2、命令行的 --ktx2 / --ktx2-block 读成选项：true（或 {}）= 缺省，{ "block": 4 } 换块宽，
 * { "quality": { "color": 85 } } 换质量；不写、false = 不压（返回 undefined）
 */
export function parseKtx2(raw: unknown, where: string): Ktx2Options | undefined {
  if (raw === undefined || raw === null || raw === false) return undefined;
  if (raw === true) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}：ktx2 要写 true 或者 { "block": 4 | 6 | 8, "quality": { "color": 75, "normal": 90, "orm": 75 } }`);
  const o = raw as Record<string, unknown>;
  const out: Ktx2Options = {};
  for (const k of Object.keys(o)) if (!['block', 'quality', 'effort', 'minSize'].includes(k)) throw new Error(`${where}：ktx2 里不认得 ${k}`);
  if (o.block !== undefined) {
    if (o.block !== 4 && o.block !== 6 && o.block !== 8) throw new Error(`${where}：ktx2.block 要是 4、6 或 8（实际 ${String(o.block)}）`);
    out.block = o.block;
  }
  if (o.quality !== undefined) {
    if (typeof o.quality !== 'object' || o.quality === null) throw new Error(`${where}：ktx2.quality 要写 { "color": 75, "normal": 90, "orm": 75 } 里的几项`);
    const q: Partial<Record<TextureRole, number>> = {};
    for (const [k, v] of Object.entries(o.quality as Record<string, unknown>)) {
      if (k !== 'color' && k !== 'normal' && k !== 'orm') throw new Error(`${where}：ktx2.quality 里不认得 ${k}`);
      if (typeof v !== 'number' || !(v >= 1 && v <= 100)) throw new Error(`${where}：ktx2.quality.${k} 要是 1…100 的数`);
      q[k] = v;
    }
    out.quality = q;
  }
  for (const k of ['effort', 'minSize'] as const) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== 'number' || !(o[k] >= 0)) throw new Error(`${where}：ktx2.${k} 要是不小于 0 的数`);
    out[k] = o[k];
  }
  return out;
}

/** 模型里每张贴图当什么用（看材质怎么引用它；没人引用的按 srgb 标记猜） */
export function textureRoles(model: ModelData): TextureRole[] {
  const roles: (TextureRole | undefined)[] = model.textures.map(() => undefined);
  for (const m of model.materials) {
    if (m.texture !== undefined) roles[m.texture] ??= 'color';
    if (m.normalTexture !== undefined) roles[m.normalTexture] ??= 'normal';
    if (m.ormTexture !== undefined) roles[m.ormTexture] ??= 'orm';
  }
  return roles.map((r, i) => r ?? (model.textures[i]!.srgb ? 'color' : 'orm'));
}

/** 一张贴图压成 KTX2（见文件头）。返回新的贴图和这一张的报告 */
export async function ktx2Texture(texture: TextureData, role: TextureRole, o: Ktx2Options = {}): Promise<{ texture: TextureData; report: Ktx2Report }> {
  const t0 = performance.now();
  const block = o.block ?? 6;
  const quality = o.quality?.[role] ?? QUALITY[role];
  const effort = o.effort ?? 3;
  const skip = (width: number, height: number, skipped: string): { texture: TextureData; report: Ktx2Report } => ({
    texture,
    report: { name: texture.name, role, from: { width, height, bytes: texture.bytes.byteLength, mimeType: texture.mimeType }, to: null, skipped, cached: false, ms: performance.now() - t0 },
  });
  if (isKtx2(texture.bytes)) {
    const h = ktx2Header(texture.bytes);
    return skip(h.width, h.height, '已经是 KTX2');
  }
  const meta = await sharp(Buffer.from(texture.bytes), { failOn: 'none' }).metadata();
  const sw = meta.width ?? 0, sh = meta.height ?? 0;
  if (!sw || !sh) throw new Error(`贴图 ${texture.name} 解码失败`);
  if (Math.max(sw, sh) <= (o.minSize ?? 256)) return skip(sw, sh, `不大于 ${o.minSize ?? 256}，留着无损的`);
  const fit = Math.min(1, (o.maxSize?.[role] ?? Infinity) / Math.max(sw, sh));
  const w = ktx2Size(Math.round(sw * fit), block), h = ktx2Size(Math.round(sh * fit), block);
  const from = { width: sw, height: sh, bytes: texture.bytes.byteLength, mimeType: texture.mimeType };
  const done = (bytes: Uint8Array, cached: boolean): { texture: TextureData; report: Ktx2Report } => ({
    texture: { ...texture, mimeType: KTX2_MIME, bytes },
    report: { name: texture.name, role, from, to: { width: w, height: h, bytes: bytes.byteLength }, cached, ms: performance.now() - t0 },
  });
  const key = o.cacheDir === undefined ? '' : createHash('sha256').update(`${ENCODER_TAG}:${block}:${quality}:${effort}:${texture.srgb ? 's' : 'l'}:${w}x${h}:`).update(texture.bytes).digest('hex');
  const cacheFile = o.cacheDir === undefined ? undefined : join(o.cacheDir, `${key}.ktx2`);
  if (cacheFile !== undefined && existsSync(cacheFile)) return done(new Uint8Array(readFileSync(cacheFile)), true);
  let img = sharp(Buffer.from(texture.bytes), { failOn: 'none' });
  if (w !== sw || h !== sh) img = img.resize(w, h, { fit: 'fill', kernel: 'lanczos3' });
  const { data } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const bytes = await encodeKtx2(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), w, h, { srgb: texture.srgb, block, quality, effort });
  if (cacheFile !== undefined) {
    mkdirSync(o.cacheDir!, { recursive: true });
    writeFileSync(cacheFile, bytes);
  }
  return done(bytes, false);
}

/** 模型里的贴图都压成 KTX2（见文件头）。不改传进来的模型 */
export async function ktx2Model(model: ModelData, o: Ktx2Options = {}): Promise<{ model: ModelData; report: Ktx2Report[] }> {
  const roles = textureRoles(model);
  const textures: TextureData[] = [];
  const report: Ktx2Report[] = [];
  for (let i = 0; i < model.textures.length; i++) {
    const r = await ktx2Texture(model.textures[i]!, roles[i]!, o);
    textures.push(r.texture);
    report.push(r.report);
  }
  return { model: { ...model, textures }, report };
}

const ROLE_NAME: Readonly<Record<TextureRole, string>> = { color: '底色', normal: '法线', orm: '遮蔽粗糙金属' };

/** 报告排成几行字（命令行打印用） */
export function formatKtx2Report(report: readonly Ktx2Report[]): string {
  const kb = (n: number): string => `${(n / 1024).toFixed(0)} KB`;
  const lines = report.map((r) =>
    r.to === null
      ? `  KTX2 ${ROLE_NAME[r.role]} ${r.name}：${r.from.width}×${r.from.height} 没压（${r.skipped}）`
      : `  KTX2 ${ROLE_NAME[r.role]} ${r.name}：${r.from.width}×${r.from.height} ${kb(r.from.bytes)} → ${r.to.width}×${r.to.height} ${kb(r.to.bytes)}${r.cached ? '（取的缓存）' : `（编码 ${(r.ms / 1000).toFixed(1)} 秒）`}`,
  );
  const done = report.filter((r) => r.to !== null);
  if (done.length > 1) lines.push(`  KTX2 合计 ${kb(done.reduce((s, r) => s + r.from.bytes, 0))} → ${kb(done.reduce((s, r) => s + r.to!.bytes, 0))}`);
  return lines.join('\n');
}
