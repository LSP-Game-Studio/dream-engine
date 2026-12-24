// 显卡上现压贴图的纯逻辑：每一级在暂存缓冲里放哪、占多少显存、什么尺寸压得了。码流对不对在陈列页 texcodec 里和真显卡对。
import { describe, expect, it } from 'vitest';
import { GpuTexEncoder, blockChainBytes, blockLayout } from './texgpu';

describe('blockLayout', () => {
  it('偏移和一行的字节都是 256 的倍数，各级不重叠', () => {
    const { slots, bytes } = blockLayout(1024, 260, 11);
    let end = 0;
    for (const s of slots) {
      expect(s.offset % 256).toBe(0);
      expect(s.bytesPerRow % 256).toBe(0);
      expect(s.bytesPerRow).toBeGreaterThanOrEqual(s.bw * 16);
      expect(s.offset).toBe(end);
      end = s.offset + s.bytesPerRow * s.bh;
    }
    expect(bytes).toBe(end);
  });
  it('小于 4 的那几级也占一整块', () => {
    const { slots } = blockLayout(8, 8, 4);
    expect(slots.map((s) => [s.width, s.bw, s.bh])).toEqual([[8, 2, 2], [4, 1, 1], [2, 1, 1], [1, 1, 1]]);
  });
});

describe('blockChainBytes', () => {
  it('是 RGBA8 的四分之一（不算暂存里补齐的）', () => {
    expect(blockChainBytes(1024, 1024, 1)).toBe(1024 * 1024);
    expect(blockChainBytes(8, 8, 4)).toBe((4 + 1 + 1 + 1) * 16);
  });
});

describe('GpuTexEncoder.fits', () => {
  it('宽高要是 4 的倍数', () => {
    expect(GpuTexEncoder.fits(512, 1024)).toBe(true);
    expect(GpuTexEncoder.fits(512, 1365)).toBe(false);
    expect(GpuTexEncoder.fits(2, 2)).toBe(false);
  });
});
