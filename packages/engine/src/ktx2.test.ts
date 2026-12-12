// KTX2 转码的纯逻辑：选目标格式的规则、一张图逐级转出来、活（runJob）和格式名。转码器用替身
// （真的编一张、转一张的往返测试在资产工具那边：tools/assets/src/ktx2.test.ts）。
import { describe, expect, it } from 'vitest';
import { BASIS_TARGET, blockSizeOf, isKtx2, pickKtx2Target, transcodeKtx2 } from './ktx2';
import type { Ktx2Module } from './ktx2';
import { blockTextureFormat } from './resources';
import { runJob } from './texjob';
import type { TexEnv } from './texjob';

const MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

/** 转码器的替身：记下被要了哪种格式；每一级的字节数按那种格式的规矩算 */
function fakeModule(o: { width: number; height: number; levels: number; block: number; valid?: boolean; failLevel?: number }): Ktx2Module & { asked: number[]; closed: number } {
  const state = { asked: [] as number[], closed: 0 };
  const sizeOf = (level: number, format: number): number => {
    const w = Math.max(1, o.width >> level), h = Math.max(1, o.height >> level);
    if (format === BASIS_TARGET.rgba8) return w * h * 4;
    const b = format === BASIS_TARGET.astc6x6 ? 6 : format === BASIS_TARGET.astc8x8 ? 8 : 4;
    return Math.ceil(w / b) * Math.ceil(h / b) * 16;
  };
  class File {
    isValid = (): boolean => o.valid ?? true;
    getWidth = (): number => o.width;
    getHeight = (): number => o.height;
    getLevels = (): number => o.levels;
    getBlockWidth = (): number => o.block;
    getHasAlpha = (): boolean => false;
    isSRGB = (): boolean => true;
    startTranscoding = (): boolean => true;
    getImageTranscodedSizeInBytes = (level: number, _layer: number, _face: number, format: number): number => sizeOf(level, format);
    transcodeImage(dst: Uint8Array, level: number, _layer: number, _face: number, format: number): boolean {
      state.asked.push(format);
      if (level === o.failLevel) return false;
      dst.fill(level + 1);
      return true;
    }
    close(): void {
      state.closed++;
    }
    delete(): void {}
  }
  return Object.assign(state, { KTX2File: File as unknown as Ktx2Module['KTX2File'] });
}

describe('pickKtx2Target', () => {
  it('有 ASTC 的设备用文件自己的块大小', () => {
    expect(pickKtx2Target(6, 1020, 1020, { astc: true, bc: false })).toBe('astc6x6');
    expect(pickKtx2Target(4, 1024, 512, { astc: true, bc: false })).toBe('astc4x4');
    expect(pickKtx2Target(8, 1024, 1024, { astc: true, bc: true })).toBe('astc8x8');
  });

  it('没有 ASTC 有 BC 的（桌面）转 BC7', () => {
    expect(pickKtx2Target(6, 1020, 504, { astc: false, bc: true })).toBe('bc7');
  });

  it('尺寸对不上块大小：ASTC 退到 4 × 4，再不行就不压', () => {
    // 1024 不是 6 的倍数，是 4 的倍数
    expect(pickKtx2Target(6, 1024, 1024, { astc: true, bc: false })).toBe('astc4x4');
    // 1026 是 6 的倍数，不是 4 的倍数：手机上原样，桌面上不压
    expect(pickKtx2Target(6, 1026, 1026, { astc: true, bc: true })).toBe('astc6x6');
    expect(pickKtx2Target(6, 1026, 1026, { astc: false, bc: true })).toBe('rgba8');
    expect(pickKtx2Target(4, 30, 30, { astc: true, bc: true })).toBe('rgba8');
  });

  it('两样都不支持的设备不压', () => {
    expect(pickKtx2Target(6, 1020, 1020, { astc: false, bc: false })).toBe('rgba8');
  });
});

describe('isKtx2', () => {
  it('看开头的十二个字节', () => {
    expect(isKtx2(new Uint8Array([...MAGIC, 1, 2, 3]))).toBe(true);
    expect(isKtx2(new Uint8Array(MAGIC.slice(0, 11)))).toBe(false);
    // webp 的开头
    expect(isKtx2(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0]))).toBe(false);
  });
});

describe('transcodeKtx2', () => {
  it('按设备选格式，逐级转出来；每一级的宽高是上一级的一半', () => {
    const mod = fakeModule({ width: 1020, height: 504, levels: 4, block: 6 });
    const img = transcodeKtx2(mod, new Uint8Array(4), { astc: true, bc: false });
    expect(img).toMatchObject({ format: 'astc6x6', width: 1020, height: 504, srgb: true, alpha: false });
    expect(img.levels.map((l) => [l.width, l.height])).toEqual([[1020, 504], [510, 252], [255, 126], [127, 63]]);
    // 第 2 级 255 × 126：43 × 21 块
    expect(img.levels[2]!.blocks.length).toBe(43 * 21 * 16);
    expect(mod.asked).toEqual([31, 31, 31, 31]);
    expect(mod.closed).toBe(1);
  });

  it('桌面转 BC7；指定了目标就用指定的（资产工具解贴图用 rgba8）', () => {
    const mod = fakeModule({ width: 24, height: 24, levels: 1, block: 6 });
    expect(transcodeKtx2(mod, new Uint8Array(4), { astc: false, bc: true }).format).toBe('bc7');
    const raw = transcodeKtx2(mod, new Uint8Array(4), { astc: true, bc: true }, 'rgba8');
    expect(raw.format).toBe('rgba8');
    expect(raw.levels[0]!.blocks.length).toBe(24 * 24 * 4);
    expect(mod.asked).toEqual([BASIS_TARGET.bc7, BASIS_TARGET.rgba8]);
  });

  it('文件不合法、某一级转不出来：抛异常，文件对象照样关掉', () => {
    const bad = fakeModule({ width: 12, height: 12, levels: 1, block: 6, valid: false });
    expect(() => transcodeKtx2(bad, new Uint8Array(4), { astc: true, bc: true })).toThrow('不是合法的 KTX2');
    expect(bad.closed).toBe(1);
    const broken = fakeModule({ width: 12, height: 12, levels: 2, block: 6, failLevel: 1 });
    expect(() => transcodeKtx2(broken, new Uint8Array(4), { astc: true, bc: true })).toThrow('第 1 级');
    expect(broken.closed).toBe(1);
  });
});

describe('runJob 的 KTX2 那一路', () => {
  const base: TexEnv = {
    async decode() {
      throw new Error('KTX2 的活不该去解图');
    },
    async cacheGet() {
      throw new Error('KTX2 的活不该读缓存');
    },
    async cachePut() {
      throw new Error('KTX2 的活不该写缓存');
    },
    now: () => 0,
  };

  it('不解图、不碰缓存，结果带着实际转成的格式', async () => {
    const mod = fakeModule({ width: 12, height: 12, levels: 2, block: 6 });
    const env: TexEnv = { ...base, transcode: async (bytes, caps) => transcodeKtx2(mod, bytes, caps) };
    const r = await runJob({ id: 3, format: 'bc7', srgb: false, cache: true, bytes: new Uint8Array(MAGIC), ktx2: { astc: true, bc: false } }, env);
    expect(r).toMatchObject({ id: 3, ok: true, width: 12, height: 12, format: 'astc6x6', srgb: true, cached: false });
    expect(r.levels.length).toBe(2);
  });

  it('环境里没有转码器、转码抛了异常：报失败，不抛', async () => {
    const none = await runJob({ id: 1, format: 'bc7', srgb: false, cache: false, bytes: new Uint8Array(MAGIC), ktx2: { astc: true, bc: true } }, base);
    expect(none.ok).toBe(false);
    expect(none.reason).toContain('转码器');
    const env: TexEnv = { ...base, transcode: async () => Promise.reject(new Error('坏文件')) };
    const thrown = await runJob({ id: 2, format: 'bc7', srgb: false, cache: false, bytes: new Uint8Array(MAGIC), ktx2: { astc: true, bc: true } }, env);
    expect(thrown.ok).toBe(false);
    expect(thrown.reason).toContain('坏文件');
  });
});

describe('块格式的名字和块宽', () => {
  it('6 × 6、8 × 8 的 ASTC 有自己的格式名；颜色贴图用 sRGB 的那一种', () => {
    expect(blockTextureFormat('astc6x6', true)).toBe('astc-6x6-unorm-srgb');
    expect(blockTextureFormat('astc6x6', false)).toBe('astc-6x6-unorm');
    expect(blockTextureFormat('astc8x8', true)).toBe('astc-8x8-unorm-srgb');
    expect(blockTextureFormat('astc4x4', false)).toBe('astc-4x4-unorm');
    expect([blockSizeOf('bc7'), blockSizeOf('astc4x4'), blockSizeOf('astc6x6'), blockSizeOf('astc8x8')]).toEqual([4, 4, 6, 8]);
  });
});
