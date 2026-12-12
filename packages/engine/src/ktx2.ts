// KTX2 贴图（Basis Universal 压的，资产工具的 --ktx2 出的）在设备上转成显卡的块格式。
//
// 为什么要这一路（2026-12 在 Pixel 9a 上量的）：原来的办法是下载 webp、在后台线程里用 texcodec.ts 现压成 ASTC / BC7，
// 一个模型的三张贴图要压 1.3 秒，开着压缩的游戏第一次打开比不压慢 4 秒多、以后每次慢 2 秒。预先压好的 ASTC / BC7 直接下发又太大
// （1024 的底色 224 KB → 近 1 MB）。Basis 的"再压一道"的格式体积在两者之间（6 × 6 的块约是 webp 的 1.8 倍），到设备上转码是毫秒级的，
// 而且手机上直接是 ASTC 6 × 6：显存是 4 × 4 的 44%。
//
// 这里是纯逻辑：选目标格式的规则、用转码器模块转一张图。模块（vendor/basis 的 basis_transcoder）由调用方载好给进来——
// 浏览器里是后台线程（texworker.ts），Node 里是资产工具（解贴图出接触表）。
//
// 目标格式怎么选：设备有 ASTC 就用文件自己的块大小（4 × 4、6 × 6、8 × 8：XUASTC 原样解出来，最快、显存最省）；
//   没有 ASTC 有 BC 的（桌面）转 BC7；两样都没有的转成 RGBA8。
// 约定：WebGPU 要压缩贴图第 0 级的宽高是块大小的整数倍。资产工具出 6 × 6 的贴图时把尺寸取成 12 的倍数（1020、504……），
//   同时满足 6 × 6 和 BC7 的 4 × 4；尺寸对不上目标格式的块大小时这里退到 RGBA8（画面一样，多占显存）。
import type { BlockFormat, EncodedLevel } from './texcodec';

/** 显卡的块格式：texcodec.ts 自己会压的两种，加上只能从 KTX2 转出来的两种 */
export type GpuBlockFormat = BlockFormat | 'astc6x6' | 'astc8x8';
/** 转码的目标：某一种块格式，或者不压（RGBA8） */
export type Ktx2Target = GpuBlockFormat | 'rgba8';

/** 一种块格式的块有多宽（方的） */
export function blockSizeOf(format: GpuBlockFormat): number {
  return format === 'astc6x6' ? 6 : format === 'astc8x8' ? 8 : 4;
}

/** Basis 转码器里各目标格式的编号（transcoder_texture_format） */
export const BASIS_TARGET: Readonly<Record<Ktx2Target, number>> = { bc7: 6, astc4x4: 10, astc6x6: 31, astc8x8: 36, rgba8: 13 };

/** 设备支持哪些块格式（WebGPU 的 texture-compression-astc / -bc） */
export interface BlockCaps {
  astc: boolean;
  bc: boolean;
}

/** 选目标格式（见文件头）。block = 文件的块宽（方块），width / height = 第 0 级的宽高 */
export function pickKtx2Target(block: number, width: number, height: number, caps: BlockCaps): Ktx2Target {
  const fits = (b: number): boolean => width % b === 0 && height % b === 0;
  if (caps.astc) {
    const native: GpuBlockFormat = block === 6 ? 'astc6x6' : block === 8 ? 'astc8x8' : 'astc4x4';
    if (fits(blockSizeOf(native))) return native;
    if (fits(4)) return 'astc4x4';
  }
  if (caps.bc && fits(4)) return 'bc7';
  return 'rgba8';
}

/** 转码器模块里用到的那几样（vendor/basis/basis_transcoder.d.mts 的 BasisModule 满足） */
export interface Ktx2Module {
  KTX2File: new (data: Uint8Array) => {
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
  };
}

export interface Ktx2Image {
  format: Ktx2Target;
  width: number;
  height: number;
  alpha: boolean;
  srgb: boolean;
  /** 每一级：宽高和这一级的数据（块格式是块，rgba8 是像素） */
  levels: EncodedLevel[];
}

/** 是不是 KTX2 文件（看开头的十二个字节） */
export function isKtx2(bytes: Uint8Array): boolean {
  const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i++) if (bytes[i] !== magic[i]) return false;
  return true;
}

/**
 * 转一张 KTX2。target 不给就按 caps 选（pickKtx2Target）；给了就转成它（资产工具解贴图时给 'rgba8'）。
 * 出错抛异常（文件坏了、转码器不认这个格式）
 */
export function transcodeKtx2(mod: Ktx2Module, bytes: Uint8Array, caps: BlockCaps, target?: Ktx2Target): Ktx2Image {
  const file = new mod.KTX2File(bytes);
  try {
    if (!file.isValid()) throw new Error('不是合法的 KTX2 文件');
    const width = file.getWidth();
    const height = file.getHeight();
    const count = file.getLevels();
    const format = target ?? pickKtx2Target(file.getBlockWidth(), width, height, caps);
    const code = BASIS_TARGET[format];
    if (!file.startTranscoding()) throw new Error('KTX2 转码起不来');
    const levels: EncodedLevel[] = [];
    for (let l = 0; l < count; l++) {
      const size = file.getImageTranscodedSizeInBytes(l, 0, 0, code);
      const blocks = new Uint8Array(size);
      if (!file.transcodeImage(blocks, l, 0, 0, code, 0, -1, -1)) throw new Error(`KTX2 第 ${l} 级转不出来（目标 ${format}）`);
      levels.push({ width: Math.max(1, width >> l), height: Math.max(1, height >> l), blocks });
    }
    return { format, width, height, alpha: file.getHasAlpha(), srgb: file.isSRGB(), levels };
  } finally {
    file.close();
    file.delete();
  }
}
