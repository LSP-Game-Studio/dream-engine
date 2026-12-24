// 逐像素比：数算得对不对、没画出来的图认不认得；同一套和自己比、换一张比、少一张比各得什么结果。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error 工具是纯 JS，没有类型声明
import { GALLERY_VIEWS, compareSets, shoot } from '../same.mjs';
// @ts-expect-error 同上
import { comparePixels, diffImage, isFlat } from './compare.mjs';

const dir = mkdtempSync(join(tmpdir(), 'dream-same-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const picture = (w: number, h: number): Uint8Array => Uint8Array.from({ length: w * h * 3 }, (_, i) => (i * 7) % 200);
const png = (data: Uint8Array, w: number, h: number): Promise<Buffer> => sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();

describe('comparePixels', () => {
  it('一样的两张全是 0', () => {
    const a = picture(10, 10);
    expect(comparePixels(a, a.slice(), 3)).toEqual({ mean: 0, over: 0, max: 0, changed: 0 });
  });

  it('改一个像素：最大差、比例、平均差都对得上', () => {
    const a = picture(10, 10), b = a.slice();
    b[31] = a[31]! + 40;
    expect(comparePixels(a, b, 3)).toEqual({ mean: 40 / 300, over: 1 / 100, max: 40, changed: 1 });
    // 差一档也要数得出来，只是不算"差得多"
    b[31] = a[31]! + 1;
    expect(comparePixels(a, b, 3)).toMatchObject({ over: 0, max: 1, changed: 1 });
    // big 是"超过"，正好等于不算
    b[31] = a[31]! + 24;
    expect(comparePixels(a, b, 3).over).toBe(0);
    expect(comparePixels(a, b, 3, 23).over).toBe(1 / 100);
  });

  it('大小对不上直接报错，不当成一样', () => {
    expect(() => comparePixels(picture(4, 4), picture(4, 5), 3)).toThrow(/对不上/);
    expect(() => comparePixels(new Uint8Array(0), new Uint8Array(0), 3)).toThrow(/对不上/);
  });

  it('整张一个颜色认得出来；差一档的地方在标红图里看得见', () => {
    expect(isFlat(Uint8Array.from([9, 8, 7, 9, 8, 7]), 3)).toBe(true);
    expect(isFlat(Uint8Array.from([9, 8, 7, 9, 8, 6]), 3)).toBe(false);
    const d = diffImage(Uint8Array.from([90, 90, 90, 90, 90, 90]), Uint8Array.from([90, 90, 90, 90, 91, 90]), 3);
    expect([...d.slice(0, 3)]).toEqual([27, 27, 27]);
    expect(d[3]!).toBeGreaterThan(d[4]! * 5);
  });
});

describe('两套图', () => {
  const W = 8, H = 6;
  const write = async (tag: string, views: Record<string, { data?: Uint8Array; error?: string; problems?: string[] }>, gpu = 'x'): Promise<string> => {
    const d = join(dir, tag);
    mkdirSync(d, { recursive: true });
    for (const [n, v] of Object.entries(views)) if (v.data) writeFileSync(join(d, `${n}.png`), await png(v.data, W, H));
    writeFileSync(join(d, 'meta.json'), JSON.stringify({ done: true, gpu, width: W, height: H, views: Object.fromEntries(Object.entries(views).map(([n, v]) => [n, { path: `/${n}`, error: v.error ?? null, problems: v.problems ?? [] }])) }));
    return d;
  };

  it('缺省一个像素都不许差，放宽门槛才放过', async () => {
    const a = picture(W, H), b = a.slice();
    b[0] = a[0]! + 1;
    const before = await write('a', { one: { data: a }, two: { data: a } });
    const now = await write('b', { one: { data: a }, two: { data: b, problems: ['[warn] 新的'] } });
    const r = await compareSets(before, now);
    expect(r.same).toBe(false);
    expect(r.views.map((v: { same: boolean }) => v.same)).toEqual([true, false]);
    expect(r.views[1]).toMatchObject({ changed: 1, max: 1, newProblems: ['[warn] 新的'] });
    expect((await sharp(r.views[1].diff).metadata()).width).toBe(W);
    expect((await compareSets(before, now, { mean: 0.1, max: 1 })).same).toBe(true);
  });

  it('少一张、没拍成一张都不算过；不是同一块显卡要说', async () => {
    const a = picture(W, H);
    const before = await write('c', { one: { data: a }, bad: { error: '编译不过' } });
    const now = await write('d', { one: { data: a }, bad: { error: '编译不过' }, extra: { data: a } }, 'y');
    const r = await compareSets(before, now);
    expect(r.same).toBe(false);
    expect(r.views.map((v: { error?: string }) => v.error ?? null)).toEqual([null, '旧的：编译不过；新的：编译不过', '旧的那套里没有']);
    expect(r.warn.join()).toMatch(/显卡/);
  });

  it('拍的时候：一张坏了接着拍，全一个颜色的算没拍成；不往不认识的目录里写', async () => {
    let at = '';
    const shots: Record<string, Buffer> = { '/good': await png(picture(W, H), W, H), '/blank': await png(new Uint8Array(W * H * 3).fill(7), W, H) };
    const open = async (): Promise<unknown> => ({
      page: { screenshot: async () => shots[at], evaluate: async () => null },
      problems: [],
      open: async (p: string) => {
        if (p === '/broken') throw new Error('坏了');
        at = p;
      },
      close: async () => {},
    });
    const out = join(dir, 'shoot');
    const o = { app: 'x', width: W, height: H, dir: out, open, say: () => {}, views: [{ name: 'broken', path: '/broken' }, { name: 'blank', path: '/blank' }, { name: 'good', path: '/good' }] };
    const meta = await shoot(o);
    expect(meta.views.broken.error).toBe('坏了');
    expect(meta.views.blank.error).toMatch(/一个颜色/);
    expect(meta.views.good.error).toBeNull();
    await shoot(o); // 自己写的目录可以再写
    const foreign = join(dir, 'foreign');
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'mine.txt'), 'x');
    await expect(shoot({ ...o, dir: foreign })).rejects.toThrow(/别的东西/);
  });

  it('陈列页的缺省清单每一张都定住了时间，名字不重复', () => {
    expect(new Set(GALLERY_VIEWS.map((v: { name: string }) => v.name)).size).toBe(GALLERY_VIEWS.length);
    for (const v of GALLERY_VIEWS) expect(v.path).toMatch(/[&?](t|at)=[\d.]+/);
  });
});
