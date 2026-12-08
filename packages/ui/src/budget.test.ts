// 预算测试（docs/架构.md §8.1 第 1、4 条写成断言）：第一帧之后，只有 Cell 在变的 300 帧里——
// 不布局、不对账、不画新的小图、实例数组不长；一个 Cell 都没变的帧交回同一个 version。
import { describe, expect, it } from 'vitest';
import type { Rgba, UiNode } from './api';
import { bar, box, col, glyphs, icon, list, row, scroll, text } from './build';
import { cell } from './cell';
import { FONT, INK, RED, testUi } from './testing';

function screen() {
  const wood = cell('0');
  const stone = cell('0');
  const clock = cell('00:00');
  const progress = cell(0);
  const warn = cell<Rgba>(INK);
  const res = (id: string, v: typeof wood): UiNode => row({ id, layout: { gap: 4, align: 'center' } }, [icon('wood', 16), glyphs(v, { font: FONT, color: INK, reserve: 6 })]);
  const tree = box({ layout: { padding: 8, gap: 8 } }, [
    row({ id: 'top', look: { fill: [1, 1, 1, 1], radius: 6, shadow: { blur: 6, y: 2, color: [0, 0, 0, 0.3] } }, layout: { height: 30, gap: 12 } }, [
      res('wood', wood),
      res('stone', stone),
      glyphs(clock, { id: 'clock', font: FONT, color: warn }),
    ]),
    col({ id: 'panel', look: { fill: [1, 1, 1, 1], radius: 10, border: { width: 1, color: INK } }, layout: { width: 300, height: 220, padding: 10, gap: 6 } }, [
      text('设施详情', { font: FONT, color: INK }),
      bar(progress, { id: 'progress', fill: RED, back: [0, 0, 0, 0.2], layout: { height: 8 } }),
      scroll({ id: 'body', layout: { grow: 1 } }, [
        col({ layout: { gap: 4 } }, [
          text('第一段说明文字，比较长，会断成好几行，用来确认断行和裁剪都只在内容变了的时候发生。', { font: FONT, color: INK }),
          list({ id: 'log', count: 200, rowHeight: 18, row: (i) => row({ id: `log-${i}` }, [text('入库', { font: FONT, color: INK }), glyphs(String(i), { font: FONT, color: INK, reserve: 3 })]) }),
        ]),
      ]),
    ]),
  ]);
  return { tree, wood, stone, clock, progress, warn };
}

describe('预算：稳态下界面这一层每帧只改几个数', () => {
  it('300 帧只有 Cell 在变：0 次布局、0 次对账、不画新小图、实例数组不长', () => {
    const ui = testUi({}, 800, 600);
    const s = screen();
    ui.render(s.tree);
    ui.update(0, 0);
    const first = ui.draw();
    expect(first.paints.length).toBeGreaterThan(0);
    const paintTotal = ui.stats.paintTotal;
    const length = first.instances.length;
    const count = first.count;
    let version = first.version;
    for (let f = 1; f <= 300; f++) {
      const t = f / 60;
      s.wood.set(String(Math.floor(t * 37)));
      s.stone.set(String(f * 3));
      s.clock.set(`${String(Math.floor(f / 60)).padStart(2, '0')}:${String(f % 60).padStart(2, '0')}`);
      s.progress.set((f % 120) / 120);
      if (f % 50 === 0) s.warn.set(f % 100 === 0 ? INK : RED);
      expect(ui.update(1 / 60, t)).toBe(false);
      const l = ui.draw();
      expect(ui.stats.layouts).toBe(0);
      expect(ui.stats.reconciled).toBe(0);
      expect(ui.stats.rebuilds).toBe(0);
      expect(ui.stats.paintTotal).toBe(paintTotal);
      expect(l.paints.length).toBe(0);
      expect(l.released.length).toBe(0);
      expect(l.instances.length).toBe(length);
      expect(l.count).toBe(count);
      expect(l.version).toBe(version + 1);
      expect(ui.stats.patches).toBeGreaterThan(0);
      // 只有改过的那几段要传，不是整张
      let rows = 0;
      for (let i = 0; i < l.dirty.length; i += 2) rows += l.dirty[i + 1]! - l.dirty[i]!;
      expect(l.dirtyBase).toBe(version);
      expect(rows).toBeLessThan(count / 2);
      version = l.version;
    }
  });

  it('拖着走（Cell 的 offset）300 帧：0 次布局、0 次对账、0 次重建、不画小图；只有那棵子树的几行是脏的', () => {
    const ui = testUi({}, 800, 600);
    const s = screen();
    const off = cell<readonly [number, number]>([0, 0]);
    const chip = row({ id: 'chip', offset: off, look: { fill: INK, radius: 12 }, layout: { height: 30, padding: 6, gap: 4, inset: { left: 10, bottom: 10 } } }, [icon('wood', 16), text('工人 ×3', { font: FONT, color: INK })]);
    ui.render(box({}, [s.tree, chip]));
    ui.update(0, 0);
    const first = ui.draw();
    const total = ui.stats.paintTotal;
    const length = first.instances.length;
    const count = first.count;
    const x0 = ui.find('chip')!.x;
    for (let f = 1; f <= 300; f++) {
      off.set([f, -f / 2]);
      ui.update(1 / 60, f / 60);
      const l = ui.draw();
      expect(ui.stats.layouts).toBe(0);
      expect(ui.stats.reconciled).toBe(0);
      expect(ui.stats.rebuilds).toBe(0);
      expect(ui.stats.paintTotal).toBe(total);
      expect(l.paints.length).toBe(0);
      expect(l.instances.length).toBe(length);
      expect(l.count).toBe(count);
      // 脏的只有筹码那一段：底色、图标、小图三行
      expect(l.dirtyBase).toBe(l.version - 1);
      expect(Array.from(l.dirty)).toEqual([count - 3, count]);
    }
    expect(ui.find('chip')!.x).toBe(x0 + 300);
  });

  it('一个 Cell 都没变的帧：同一张清单、同一个 version、没有一行被改', () => {
    const ui = testUi({}, 800, 600);
    const s = screen();
    ui.render(s.tree);
    ui.update(0, 0);
    const a = ui.draw();
    const v = a.version;
    for (let f = 1; f <= 60; f++) {
      expect(ui.update(1 / 60, f / 60)).toBe(false);
      const b = ui.draw();
      expect(b).toBe(a);
      expect(b.version).toBe(v);
      expect(ui.stats.patches + ui.stats.rebuilds + ui.stats.layouts + ui.stats.reconciled).toBe(0);
    }
  });

  it('悬停一个控件：只重建实例（不布局、不画小图），之后又安静下来', () => {
    const ui = testUi({}, 800, 600);
    const tree = box({}, [box({ id: 'btn', look: { fill: INK }, states: { hover: { fill: RED } }, onTap: () => undefined, layout: { width: 100, height: 40 } }, [text('按钮', { font: FONT, color: INK })])]);
    ui.render(tree);
    ui.draw();
    const total = ui.stats.paintTotal;
    ui.pointer({ type: 'move', id: 1, x: 50, y: 20, device: 'mouse', time: 1 });
    expect(ui.update(1 / 60, 1)).toBe(true);
    ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.rebuilds).toBe(1);
    expect(ui.stats.paintTotal).toBe(total);
    expect(ui.update(1 / 60, 1.02)).toBe(false);
  });
});
