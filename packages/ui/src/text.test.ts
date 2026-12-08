import { describe, expect, it } from 'vitest';
import { createCanvasMeasure, fixedMeasure, isIdeograph, wrapText } from './text';

/** 汉字 1、其余 0.5 */
const w = (s: string): number => Array.from(s).reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? 1 : 0.5), 0);

describe('断行', () => {
  it('汉字逐字可断', () => {
    expect(wrapText('一二三四五六七', 3, 0, w).lines).toEqual(['一二三', '四五六', '七']);
  });
  it('避头：标点不放到行首，挂在上一行末尾', () => {
    expect(wrapText('一二三，四五', 3, 0, w).lines).toEqual(['一二三，', '四五']);
    expect(wrapText('一二三。」四', 3, 0, w).lines).toEqual(['一二三。」', '四']);
  });
  it('避尾：开括号不留在行尾', () => {
    expect(wrapText('一二（三四', 3, 0, w).lines).toEqual(['一二', '（三四']);
  });
  it('西文按词断，空格处换行时吃掉空格；太长的词逐字拆', () => {
    expect(wrapText('hello world foo', 3, 0, w).lines).toEqual(['hello', 'world', 'foo']);
    expect(wrapText('abcdefghij', 2, 0, w).lines).toEqual(['abcd', 'efgh', 'ij']);
  });
  it('汉字和西文混排、换行符', () => {
    expect(wrapText('木材 +12\n石料', 10, 0, w).lines).toEqual(['木材 +12', '石料']);
  });
  it('最多几行：最后一行截断加省略号', () => {
    const r = wrapText('一二三四五六七八九', 3, 2, w);
    expect(r.lines).toEqual(['一二三', '四五…']);
  });
});

describe('量字', () => {
  it('替身：汉字一个字宽、其余半个，行高 1.45', () => {
    const m = fixedMeasure('ab汉字', { family: 'x', size: 10 }, Infinity, 1);
    expect(m.width).toBe(30);
    expect(m.height).toBeCloseTo(14.5);
  });
  it('画布量字：按 100 像素量再缩放、缓存单字', () => {
    let calls = 0;
    const ctx = {
      font: '',
      measureText(t: string) {
        calls++;
        const size = Number(/(\d+)px/.exec(this.font)![1]);
        return { width: t.length * size * 0.5 };
      },
    };
    const m = createCanvasMeasure(ctx);
    const r = m('aaaa', { family: 'x', size: 20 }, Infinity, 0);
    expect(r.width).toBe(40);
    const before = calls;
    m('aaaa', { family: 'x', size: 20 }, Infinity, 0);
    expect(calls).toBe(before);
    // 单行截断
    expect(m('aaaaaaaa', { family: 'x', size: 20 }, 50, 1).lines).toEqual(['aaaa…']);
  });

  /** 量字上下文的替身：记下量过哪些串；宽度由 widthOf 给（字号从 font 里读） */
  const fakeCtx = (widthOf: (t: string, size: number) => number) => {
    const asked: string[] = [];
    const ctx = {
      font: '',
      measureText(t: string) {
        asked.push(t);
        return { width: widthOf(t, Number(/(\d+)px/.exec(ctx.font)![1])) };
      },
    };
    return { ctx, asked };
  };

  it('汉字不逐个量：每种字体量两个探字，之后一屏没见过的字一次都不问浏览器；宽度和逐字量的一样', () => {
    const wide = (t: string, size: number): number => Array.from(t).reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2e80 ? size : size * 0.5), 0);
    const { ctx, asked } = fakeCtx(wide);
    const m = createCanvasMeasure(ctx);
    const font = { family: 'x', size: 20 };
    expect(m('潮汐群岛', font, Infinity, 0).width).toBe(80);
    // 两个探字，加断行每次都要的空格宽度：四个汉字本身一个都没量
    expect(asked.sort()).toEqual([' ', '一', '鬱']);
    // 再来三百个没见过的字：不再量
    const many = Array.from({ length: 300 }, (_, i) => String.fromCharCode(0x4e00 + 37 * i + 5)).join('');
    expect(m(many, font, Infinity, 1).width).toBe(300 * 20);
    expect(asked).toHaveLength(3);
    // 换一种字重是另一种字体：再探一次
    m('深环', { family: 'x', size: 20, weight: 700 }, Infinity, 0);
    expect(asked).toHaveLength(6);
    // 断行照旧
    expect(m('一二三四五六七', font, 60, 0).lines).toEqual(['一二三', '四五六', '七']);
    expect(asked).toHaveLength(6);
  });

  it('标点、全角符号、西文和数字照旧逐个量、各自缓存（有的字体里标点不是整宽）', () => {
    const { ctx, asked } = fakeCtx((t, size) => (t === '，' ? size * 0.6 : Array.from(t).length * size * (t.charCodeAt(0) > 0x2e80 ? 1 : 0.5)));
    const m = createCanvasMeasure(ctx);
    const font = { family: 'x', size: 10 };
    expect(m('潮，汐 +12', font, Infinity, 0).width).toBeCloseTo(10 + 6 + 10 + 5 + 15, 6);
    expect(asked.filter((t) => t === '，')).toHaveLength(1);
    expect(asked).toContain('+12');
    const n = asked.length;
    m('潮，汐 +12', font, Infinity, 0);
    expect(asked).toHaveLength(n);
    expect(isIdeograph('潮')).toBe(true);
    for (const t of ['，', '「', 'あ', 'A', '1', '潮汐', ' ', '']) expect(isIdeograph(t), t).toBe(false);
  });

  it('两个探字不一样宽的字体（比例宽度的回退字体）：不走捷径，汉字逐字量', () => {
    const { ctx, asked } = fakeCtx((t, size) => (t === '一' ? size * 0.8 : t === '口' ? size * 0.9 : size));
    const m = createCanvasMeasure(ctx);
    const font = { family: 'y', size: 100 };
    expect(m('一口田', font, Infinity, 0).width).toBeCloseTo(80 + 90 + 100, 6);
    expect(asked).toEqual(expect.arrayContaining(['一', '口', '田']));
    // 探过一次就记住这种字体不等宽：不再探
    const probes = asked.filter((t) => t === '鬱').length;
    m('日月', font, Infinity, 0);
    expect(asked.filter((t) => t === '鬱')).toHaveLength(probes);
    expect(probes).toBe(1);
  });
});
