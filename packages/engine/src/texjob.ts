// 压一张贴图的活（后台线程里跑，texworker.ts 接线）：图片字节 → 解成像素 → 整条 mip 链压成块；压过的记在本地缓存里，下次直接取。
// 这里是纯逻辑：解图、缓存、时钟都由调用方给（Worker 里是 createImageBitmap + OffscreenCanvas、IndexedDB；测试给替身）。
import { encodeMipChain, usesAlpha } from './texcodec';
import type { BlockFormat, EncodedLevel } from './texcodec';
import type { BlockCaps, Ktx2Image, Ktx2Target } from './ktx2';

/** 编码器改了、同样的输入编出来的块不一样了就加一：旧的缓存不再认 */
export const CODEC_VERSION = 1;

export interface TexJob {
  id: number;
  format: BlockFormat;
  srgb: boolean;
  /** 用不用本地缓存 */
  cache: boolean;
  /** 给图片文件的字节（bytes + mimeType），或者直接给 RGBA8 的像素（pixels + width + height） */
  bytes?: Uint8Array;
  mimeType?: string;
  pixels?: Uint8Array;
  width?: number;
  height?: number;
  /**
   * bytes 是一张 KTX2（ktx2.ts）：不解图、不压，按设备支持的格式转码。给了这一项，format / srgb / cache 不起作用，
   * 结果的 format 是实际转成的格式
   */
  ktx2?: BlockCaps;
}

export interface TexResult {
  id: number;
  ok: boolean;
  /** ok = false 时：为什么没压（尺寸不是 4 的倍数、解不出来……）。调用方退回不压缩的老路 */
  reason?: string;
  width: number;
  height: number;
  /** 图里有没有透明的像素 */
  alpha: boolean;
  /** 是从本地缓存取的（没有重新压） */
  cached: boolean;
  /** 只有 KTX2 转码的活有：转成了哪种格式（'rgba8' 时 levels 里是像素）、文件说自己是不是 sRGB */
  format?: Ktx2Target;
  srgb?: boolean;
  levels: EncodedLevel[];
  /** 这个活在线程里花了多少毫秒 */
  ms: number;
}

/** 存进本地缓存的一条 */
export interface CachedTex {
  width: number;
  height: number;
  alpha: boolean;
  levels: EncodedLevel[];
}

export interface TexEnv {
  /** 图片字节 → RGBA8 像素（不预乘） */
  decode(bytes: Uint8Array, mimeType: string): Promise<{ pixels: Uint8Array; width: number; height: number }>;
  cacheGet(key: string): Promise<CachedTex | null>;
  cachePut(key: string, value: CachedTex): Promise<void>;
  now(): number;
  /** 转一张 KTX2（环境里有转码器才给；texworker.ts 第一次用到时才载 vendor/basis 的那个模块） */
  transcode?(bytes: Uint8Array, caps: BlockCaps): Promise<Ktx2Image>;
}

/** 字节串的指纹：两个不同起点的 FNV-1a（合起来 64 位）。只用来当缓存的键，不防人为构造的碰撞 */
export function fingerprint(data: Uint8Array): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ data.length;
  for (let i = 0; i < data.length; i++) {
    const v = data[i]!;
    a = Math.imul(a ^ v, 0x01000193);
    b = Math.imul(b ^ v, 0x5bd1e995);
    b ^= b >>> 13;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** 缓存的键：编码器版本、格式、是不是 sRGB（影响逐级缩小）、输入的长度和指纹 */
export function cacheKey(job: TexJob): string {
  const src = job.bytes ?? job.pixels ?? new Uint8Array(0);
  const dims = job.bytes !== undefined ? '' : `:${job.width}x${job.height}`;
  return `v${CODEC_VERSION}:${job.format}:${job.srgb ? 's' : 'l'}:${src.length}:${fingerprint(src)}${dims}`;
}

const fail = (id: number, reason: string, ms: number): TexResult => ({ id, ok: false, reason, width: 0, height: 0, alpha: false, cached: false, levels: [], ms });

/** 干一个活。出错不抛：返回 ok = false 和原因 */
export async function runJob(job: TexJob, env: TexEnv): Promise<TexResult> {
  const t0 = env.now();
  try {
    if (job.ktx2 !== undefined) {
      if (job.bytes === undefined) return fail(job.id, 'KTX2 的活没有给文件字节', env.now() - t0);
      if (env.transcode === undefined) return fail(job.id, '这个环境里没有 KTX2 转码器', env.now() - t0);
      const img = await env.transcode(job.bytes, job.ktx2);
      return { id: job.id, ok: true, width: img.width, height: img.height, alpha: img.alpha, cached: false, format: img.format, srgb: img.srgb, levels: img.levels, ms: env.now() - t0 };
    }
    const key = job.cache ? cacheKey(job) : '';
    if (job.cache) {
      const hit = await env.cacheGet(key).catch(() => null);
      if (hit !== null) return { id: job.id, ok: true, width: hit.width, height: hit.height, alpha: hit.alpha, cached: true, levels: hit.levels, ms: env.now() - t0 };
    }
    let pixels: Uint8Array, width: number, height: number;
    if (job.bytes !== undefined) {
      const img = await env.decode(job.bytes, job.mimeType ?? 'image/png');
      pixels = img.pixels;
      width = img.width;
      height = img.height;
    } else if (job.pixels !== undefined && job.width !== undefined && job.height !== undefined) {
      pixels = job.pixels;
      width = job.width;
      height = job.height;
    } else {
      return fail(job.id, '没有给图片字节也没有给像素', env.now() - t0);
    }
    // 压缩贴图的第 0 级宽高得是 4 的倍数（显卡的规定）
    if (width < 4 || height < 4 || width % 4 !== 0 || height % 4 !== 0) return fail(job.id, `尺寸 ${width}×${height} 不是 4 的倍数`, env.now() - t0);
    if (pixels.length !== width * height * 4) return fail(job.id, '像素数和宽高对不上', env.now() - t0);
    const alpha = usesAlpha(pixels);
    const levels = encodeMipChain(pixels, width, height, job.format, { srgb: job.srgb, alpha });
    if (job.cache) await env.cachePut(key, { width, height, alpha, levels }).catch(() => undefined);
    return { id: job.id, ok: true, width, height, alpha, cached: false, levels, ms: env.now() - t0 };
  } catch (e) {
    return fail(job.id, e instanceof Error ? e.message : String(e), env.now() - t0);
  }
}
