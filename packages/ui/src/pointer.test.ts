import { describe, expect, it } from 'vitest';
import type { UiNode } from './api';
import { bar, box, icon, scroll, text } from './build';
import { cell } from './cell';
import { ROW_FLOATS } from './draw';
import { FONT, INK, feed, testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };
const move = (x: number, y: number, time = 0) => ({ type: 'move', id: 1, x, y, device: 'mouse', time }) as const;
/** 一个按钮，上面盖着一条什么 */
const under = (taps: string[], cover: UiNode): UiNode =>
  box({}, [box({ id: 'button', look: solid, onTap: () => taps.push('button'), layout: { width: 200, height: 100 } }), cover]);
const tap = (ui: ReturnType<typeof testUi>, x: number, y: number, t = 0): boolean[] => feed(ui, 'mouse', [['down', x, y, t], ['up', x, y, t + 0.05]]);

describe('不写 pointer：原来的行为', () => {
  it('画了东西的都挡指针，不管接不接操作', () => {
    const covers: UiNode[] = [
      text('木石木石木石', { font: FONT, color: INK, layout: { inset: { left: 0, top: 0 }, width: 200, height: 100 } }),
      icon('wood', 100, { layout: { inset: { left: 0, top: 0 } } }),
      bar(0.5, { fill: INK, back: INK, layout: { inset: { left: 0, top: 0 }, width: 200, height: 100 } }),
      box({ look: solid, layout: { inset: { left: 0, top: 0 }, width: 200, height: 100 } }),
      scroll({ layout: { inset: { left: 0, top: 0 }, width: 200, height: 100 } }),
    ];
    for (const c of covers) {
      const taps: string[] = [];
      const ui = testUi();
      ui.render(under(taps, c));
      ui.draw();
      expect([c.kind, ...tap(ui, 50, 50)]).toEqual([c.kind, true, true]);
      expect(taps).toEqual([]);
    }
  });

  it('点击的范围是布局的那一块，不跟着 scale 变', () => {
    const ui = testUi();
    ui.render(box({}, [box({ look: solid, scale: 2, layout: { inset: { left: 100, top: 100 }, width: 40, height: 40 } })]));
    ui.draw();
    expect(ui.pointer(move(110, 110))).toBe(true);
    expect(ui.pointer(move(90, 90))).toBe(false);
  });

  it('按下时没点中控件：按下返回 false，这根指针后面的移动和抬起仍返回 true', () => {
    const ui = testUi();
    ui.render(box({}, [box({ look: solid, layout: { width: 50, height: 50 } })]));
    ui.draw();
    expect(feed(ui, 'touch', [['down', 300, 200, 0], ['move', 302, 200, 0.02], ['move', 340, 200, 0.04], ['up', 340, 200, 0.06]])).toEqual([false, true, true, true]);
    expect(feed(ui, 'touch', [['move', 340, 200, 0.1]])).toEqual([false]);
  });
});

describe("pointer: 'none'", () => {
  const banner = (props: object = {}, children: readonly UiNode[] = []): UiNode => box({ id: 'banner', pointer: 'none', look: solid, layout: { inset: { left: 0, top: 0 }, width: 300, height: 100 }, ...props }, children);

  it('盖着的按钮点得到；底下什么都没有时交给世界', () => {
    const taps: string[] = [];
    const ui = testUi();
    ui.render(under(taps, banner()));
    ui.draw();
    expect(tap(ui, 50, 50)).toEqual([true, true]);
    expect(taps).toEqual(['button']);
    expect(ui.pointer(move(250, 50, 1))).toBe(false);
  });

  it("整棵子树都穿过去：里面画了东西的、写了操作的、自己写 'auto' 的都不接", () => {
    const taps: string[] = [];
    const ui = testUi();
    const inner = box({ pointer: 'auto', look: solid, onTap: () => taps.push('inner'), onHover: () => taps.push('hover'), tooltip: () => box(), layout: { width: 200, height: 100 } }, [text('木', { font: FONT, color: INK })]);
    ui.render(under(taps, banner({ look: undefined }, [inner])));
    ui.draw();
    expect(ui.pointer(move(5, 5))).toBe(true);
    tap(ui, 5, 5, 0.1);
    tap(ui, 50, 50, 1);
    expect(taps).toEqual(['button', 'button']);
  });

  it('滚轮也穿过去，滚到底下的滚动区', () => {
    const ui = testUi();
    ui.render(box({}, [scroll({ id: 'list', layout: { width: 200, height: 100 } }, [box({ layout: { height: 500 } })]), banner({ onWheel: () => true })]));
    ui.draw();
    expect(ui.wheel(50, 50, 30)).toBe(true);
    expect(ui.find('list')!.scroll).toBe(30);
    expect(ui.wheel(250, 50, 30)).toBe(false);
  });

  it('probe 照旧按画面算：横幅自己看得见，被它盖住中心点的按钮算看不见', () => {
    const see = (pointer: 'auto' | 'none') => {
      const ui = testUi();
      ui.render(under([], banner({ pointer })));
      ui.draw();
      return ui.probes();
    };
    expect(see('none')).toEqual(see('auto'));
    expect(see('none').map((p) => [p.id, p.visible])).toEqual([['button', false], ['banner', true]]);
  });

  it('鼠标没动、中途改成 none：悬停换到底下的控件；画出来的行不变', () => {
    const over: string[] = [];
    const ui = testUi();
    const tree = (pointer?: 'none'): UiNode =>
      box({}, [
        box({ look: solid, onHover: (v) => over.push(`底 ${v}`), layout: { width: 200, height: 100 } }),
        box({ look: solid, onHover: (v) => over.push(`面 ${v}`), layout: { inset: { left: 0, top: 0 }, width: 200, height: 100 }, ...(pointer ? { pointer } : {}) }),
      ]);
    ui.render(tree());
    const before = ui.draw();
    const rows = before.instances.slice(0, before.count * ROW_FLOATS);
    ui.pointer(move(50, 50));
    ui.render(tree('none'));
    ui.update(0, 0.1);
    expect(over).toEqual(['面 true', '面 false', '底 true']);
    expect(ui.draw().instances.slice(0, rows.length)).toEqual(rows);
  });

  it('跟着 Cell 藏起来、再出现，仍不接指针', () => {
    const hidden = cell(true);
    const taps: string[] = [];
    const ui = testUi();
    ui.render(under(taps, banner({ hidden })));
    ui.draw();
    hidden.set(false);
    ui.draw();
    tap(ui, 50, 50);
    expect(taps).toEqual(['button']);
  });
});
