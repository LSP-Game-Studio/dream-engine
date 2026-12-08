import { describe, expect, it } from 'vitest';
import { UI_INSTANCE_FLOATS } from './shaders';
import { UI_FIELDS, UiLayer, type UiDrawListLike, type UiPaintLike } from './ui';
import type { UiGlyphAtlasSpec } from './uiglyphs';

const noop = (): void => undefined;
const paint = (id: number, key: string, w = 40, h = 12): UiPaintLike => ({ id, key, width: w, height: h, draw: noop });
const list = (version: number, o: Partial<UiDrawListLike> = {}): UiDrawListLike => ({ version, instances: new Float32Array(64 * 32), count: 3, paints: [], released: [], glyphAtlas: null, ...o });

describe('界面层（Node 里没有画布：只记账、分格子）', () => {
  it('实例行的排布和 @dream/ui 的 draw.ts 逐字段相同', async () => {
    // 引擎的类型检查不带 Node 的类型：按字符串动态取 fs（只在测试里跑）
    const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as { readFileSync(p: URL, enc: 'utf8'): string };
    const src = fs.readFileSync(new URL('../../ui/src/draw.ts', import.meta.url), 'utf8');
    const theirs: Record<string, number> = {};
    for (const m of src.matchAll(/export const ([A-Z_0-9]+) = (\d+);/g)) theirs[m[1]!] = Number(m[2]);
    const ours: Record<string, number> = { ...UI_FIELDS };
    // 他们多一个 NO_CLIP（不裁时的大矩形），不是排布的一部分
    delete theirs.NO_CLIP;
    expect(theirs).toEqual(ours);
    expect(UI_FIELDS.ROW_FLOATS).toBe(UI_INSTANCE_FLOATS);
  });

  it('实例：清单的 version 变了才标脏（要重传），同一个 version 再交几次都不脏', () => {
    const ui = new UiLayer();
    ui.submit(list(1));
    expect(ui.instancesDirty).toBe(true);
    ui.instancesDirty = false;
    ui.submit(list(1));
    ui.submit(list(1));
    expect(ui.instancesDirty).toBe(false);
    ui.submit(list(2));
    expect(ui.instancesDirty).toBe(true);
  });

  it('实例的脏段：接得上上一张时只传改过的那几段；漏了一张、第一次就整张传', () => {
    const ui = new UiLayer();
    ui.submit(list(1, { dirty: [0, 3], dirtyBase: 0 }));
    expect(ui.uploadAll).toBe(true);
    // 渲染器传完清掉
    ui.instancesDirty = false;
    ui.uploadAll = false;
    ui.uploadRanges.length = 0;
    ui.submit(list(2, { dirty: [5, 8], dirtyBase: 1 }));
    expect([ui.uploadAll, [...ui.uploadRanges]]).toEqual([false, [5, 8]]);
    // 没 render 又交一张：两段攒在一起
    ui.submit(list(3, { dirty: [20, 21], dirtyBase: 2 }));
    expect([...ui.uploadRanges]).toEqual([5, 8, 20, 21]);
    ui.instancesDirty = false;
    ui.uploadRanges.length = 0;
    // 漏了 version 4（dirtyBase 对不上）：整张
    ui.submit(list(5, { dirty: [1, 2], dirtyBase: 4 }));
    expect(ui.uploadAll).toBe(true);
  });

  it('小图：按编号记在图集里的位置（像素比算进去）；同一帧不重画已有的', () => {
    const ui = new UiLayer();
    ui.ratio = 2;
    ui.submit(list(1, { paints: [paint(0, 'a'), paint(3, 'b', 10, 5)] }));
    expect(ui.prepare()).toBe(2);
    const a = ui.paintRect(0)!;
    const b = ui.paintRect(3)!;
    expect(a.slice(2)).toEqual([80, 24]);
    expect(b.slice(2)).toEqual([20, 10]);
    expect(ui.paintRect(1)).toBeNull();
    expect(ui.paintCount).toBe(2);
    expect(ui.tableDirty).toBe(true);
    // 什么都没交：不画、表不脏
    ui.tableDirty = false;
    ui.submit(list(1));
    expect(ui.prepare()).toBe(0);
    expect(ui.tableDirty).toBe(false);
  });

  it('释放：键丢掉、位置清零；编号被别的小图重用时表里换成新的', () => {
    const ui = new UiLayer();
    ui.submit(list(1, { paints: [paint(0, 'a'), paint(1, 'b')] }));
    ui.prepare();
    ui.submit(list(2, { released: ['a'], paints: [paint(0, 'c', 30, 30)] }));
    ui.prepare();
    expect(ui.paintCount).toBe(2);
    expect(ui.paintRect(0)!.slice(2)).toEqual([30, 30]);
    ui.submit(list(3, { released: ['b'] }));
    ui.prepare();
    expect(ui.paintRect(1)).toBeNull();
    expect(ui.paintCount).toBe(1);
  });

  it('两张清单之间没 render：释放和小图按交来的先后处理（编号先释放、再给了别的小图）', () => {
    const ui = new UiLayer();
    ui.submit(list(1, { paints: [paint(5, 'k', 40, 12)] }));
    ui.submit(list(2, { released: ['k'], paints: [paint(5, 'j', 20, 20)] }));
    ui.prepare();
    expect(ui.paintRect(5)!.slice(2)).toEqual([20, 20]);
    expect(ui.paintCount).toBe(1);
  });

  it('同一个键换了编号、旧编号已经给了别的小图：不清掉新主人的位置', () => {
    const ui = new UiLayer();
    ui.submit(list(1, { paints: [paint(3, '入库', 30, 10)] }));
    ui.prepare();
    ui.submit(list(2, { paints: [paint(3, '贝壳', 20, 10), paint(8, '入库', 30, 10)] }));
    ui.prepare();
    expect(ui.paintRect(3)!.slice(2)).toEqual([20, 10]);
    expect(ui.paintRect(8)!.slice(2)).toEqual([30, 10]);
    expect(ui.paintCount).toBe(2);
  });

  it('丢掉 N 张、再画 N 张同样尺寸的：住进空出来的格子——图集不长、不重排，要传的只是画过的那几块', () => {
    const ui = new UiLayer();
    ui.ratio = 2;
    const sizes: [number, number][] = [
      [400, 30],
      [380, 30],
      [420, 44],
      [120, 18],
      [90, 18],
      [300, 44],
    ];
    const batch = (tag: string, base: number) => sizes.map(([w, h], i) => paint(base + i, `${tag}${i}`, w, h));
    ui.submit(list(1, { paints: batch('a', 0) }));
    ui.prepare();
    const size = ui.atlas.size;
    const used = ui.atlas.used;
    const repacks = ui.atlas.repacks;
    ui.atlas.damageRects.length = 0;
    for (let round = 0; round < 10; round++) {
      const old = round % 2 === 0 ? 'a' : 'b';
      const next = round % 2 === 0 ? 'b' : 'a';
      // 释放的编号被新的小图重用（和 @dream/ui 一样）
      ui.submit(list(2 + round, { released: sizes.map((_, i) => `${old}${i}`), paints: batch(next, 0) }));
      ui.prepare();
      expect(ui.atlas.size).toBe(size);
      expect(ui.atlas.used).toBe(used);
      expect(ui.atlas.repacks).toBe(repacks);
      // 传的字节 = 画过的面积 × 4，一块一块记着
      const area = ui.atlas.damageRects.reduce((n, r) => n + (r.x1 - r.x0) * (r.y1 - r.y0), 0);
      const painted = sizes.reduce((n, [w, h]) => n + w * 2 * h * 2, 0);
      expect(area).toBe(painted);
      expect(ui.stats.paintedBytes).toBe(painted * 4);
      expect(ui.atlas.damageRects.length).toBe(sizes.length);
      ui.atlas.damageRects.length = 0;
    }
    for (let i = 0; i < sizes.length; i++) expect(ui.paintRect(i)!.slice(2)).toEqual([sizes[i]![0] * 2, sizes[i]![1] * 2]);
  });

  it('空当按位置合并、挨着架子末尾的退回去：丢掉两张相邻的，一张更宽的住得进去', () => {
    const ui = new UiLayer();
    ui.submit(list(1, { paints: [paint(0, 'x', 100, 20), paint(1, 'y', 100, 20), paint(2, 'z', 100, 20)] }));
    ui.prepare();
    const z = ui.paintRect(2)!;
    ui.submit(list(2, { released: ['x', 'y'], paints: [paint(3, 'w', 190, 20)] }));
    ui.prepare();
    // x、y 两格（各 100 + 缝 2）合起来 204 宽：190 + 缝住得下，就在原来 x 的位置
    expect(ui.paintRect(3)!.slice(0, 2)).toEqual([0, z[1]]);
    expect(ui.atlas.repacks).toBe(0);
  });

  it('一帧的画字预算：超出的留到下一帧，先后不乱', () => {
    const ui = new UiLayer();
    ui.paintBudget = 3000;
    ui.submit(list(1, { paints: [paint(0, 'a', 50, 40), paint(1, 'b', 50, 40), paint(2, 'c', 50, 40)], released: [] }));
    ui.prepare();
    // 一张 2000 像素：第二张会超预算 → 留着
    expect(ui.stats.painted).toBe(1);
    expect(ui.queued).toBe(2);
    expect(ui.paintRect(1)).toBeNull();
    ui.prepare();
    ui.prepare();
    expect(ui.queued).toBe(0);
    expect(ui.paintCount).toBe(3);
  });

  it('像素比变了：已有的全部按新的像素比重画（尺寸跟着变）', () => {
    const ui = new UiLayer();
    ui.ratio = 1;
    ui.submit(list(1, { paints: [paint(0, 'a')] }));
    ui.prepare();
    expect(ui.paintRect(0)!.slice(2)).toEqual([40, 12]);
    ui.ratio = 3;
    ui.submit(list(1));
    expect(ui.prepare()).toBe(1);
    expect(ui.paintRect(0)!.slice(2)).toEqual([120, 36]);
  });

  it('图集满了：钉住的小图不被挤掉；加大一档后整张表按新位置重写', () => {
    const ui = new UiLayer();
    // 1024 的图集，300 × 300 的格子（加缝 302）一行放三个、放三行
    const many = Array.from({ length: 9 }, (_, i) => paint(i, `p${i}`, 300, 300));
    ui.submit(list(1, { paints: many }));
    ui.prepare();
    expect(ui.atlas.size).toBe(1024);
    // 过了很多帧（labels 的"最近两帧没用到"规则对界面的小图不适用：它们钉住了）
    for (let i = 0; i < 5; i++) ui.atlas.build();
    ui.submit(list(2, { paints: [paint(9, 'p9', 300, 300)] }));
    ui.prepare();
    expect(ui.atlas.size).toBe(2048);
    expect(ui.paintCount).toBe(10);
    const rects = Array.from({ length: 10 }, (_, i) => ui.paintRect(i));
    expect(rects.every((r) => r !== null && r[2] === 300)).toBe(true);
    // 位置两两不重叠
    const key = new Set(rects.map((r) => `${r![0]},${r![1]}`));
    expect(key.size).toBe(10);
  });

  it('字形图集：规格的 version 变了才画一次距离场', () => {
    const ui = new UiLayer();
    let calls = 0;
    ui.glyphCoverage = (spec, layout) => {
      calls++;
      const c = new Uint8Array(layout.width * layout.height);
      // 每格中间涂一块
      for (let y = 20; y < 50; y++) for (let x = 12; x < 40; x++) c[y * layout.width + x] = 255;
      expect(spec.chars.length).toBe(3);
      return c;
    };
    const spec: UiGlyphAtlasSpec = { version: 1, faces: [{ family: 'x', weight: 400 }], chars: ['1', '2', '3'], em: 48, pad: 8, cellW: 64, cellH: 72, baseline: 52, columns: 16, spread: 6 };
    ui.submit(list(1, { glyphAtlas: spec }));
    ui.prepare();
    ui.submit(list(2, { glyphAtlas: spec }));
    ui.prepare();
    expect(calls).toBe(1);
    expect(ui.glyphVersion).toBe(1);
    expect([ui.glyphWidth, ui.glyphHeight]).toEqual([16 * 64, 72]);
    expect(ui.glyphPixels![35 * ui.glyphWidth + 26]!).toBeGreaterThan(200);
    expect(ui.glyphPixels![0]).toBe(0);
    ui.submit(list(3, { glyphAtlas: { ...spec, version: 2, faces: [...spec.faces, { family: 'x', weight: 700 }] } }));
    ui.prepare();
    expect(calls).toBe(2);
    expect(ui.glyphVersion).toBe(2);
  });
});
