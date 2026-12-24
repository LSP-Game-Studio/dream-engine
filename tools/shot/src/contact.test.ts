// 总览拼图：格数、行高、放得对不对。
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
// @ts-expect-error 工具是纯 JS，没有类型声明
import { contactSheet } from './contact.mjs';

const plain = (width: number, height: number, background: string): Promise<Buffer> => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();

describe('contactSheet', () => {
  it('按长宽比缩到格宽，一行跟最高的那张', async () => {
    const cells = [
      { png: await plain(200, 100, '#ff0000'), label: '甲 <1> & 2' },
      { png: await plain(200, 200, '#00ff00'), label: 'b' },
      { png: await plain(200, 100, '#0000ff'), label: 'c' },
    ];
    const { data, info } = await sharp(await contactSheet(cells, { cols: 2, width: 100 })).raw().toBuffer({ resolveWithObject: true });
    // 每格上面一条 24 的名字，格子之间空 4：第一行高 24 + 100，第二行 24 + 50
    expect([info.width, info.height]).toEqual([204, 124 + 4 + 74]);
    const at = (x: number, y: number): number[] => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    expect(at(50, 40)).toEqual([255, 0, 0]);
    expect(at(150, 110)).toEqual([0, 255, 0]);
    expect(at(50, 170)).toEqual([0, 0, 255]);
  });

  it('不够一行按实际的宽；一张都没有要报错', async () => {
    const one = await sharp(await contactSheet([{ png: await plain(64, 64, '#fff'), label: 'a' }], { cols: 4, width: 32 })).metadata();
    expect([one.width, one.height]).toEqual([32, 56]);
    await expect(contactSheet([])).rejects.toThrow(/一张图都没有/);
  });
});
