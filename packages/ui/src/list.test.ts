import { describe, expect, it } from 'vitest';
import { box, col, list, row, scroll, text } from './build';
import { FONT, INK, testUi } from './testing';
import { LIST_OVERSCAN } from './ui';

function make(count = 200) {
  let built = 0;
  const ui = testUi();
  ui.render(
    scroll({ id: 'sc', layout: { width: 300, height: 100 } }, [
      col({}, [
        box({ id: 'head', look: { fill: [1, 1, 1, 1] }, layout: { height: 40 } }),
        list({
          id: 'list',
          count,
          rowHeight: 20,
          row: (i) => {
            built++;
            return row({ id: `row-${i}`, look: { fill: [1, 1, 1, 1] } }, [text(`第${i}行`, { font: FONT, color: INK })]);
          },
        }),
      ]),
    ]),
  );
  ui.draw();
  return { ui, built: () => built };
}

const present = (ui: ReturnType<typeof testUi>): number[] =>
  ui
    .probes()
    .filter((p) => p.id.startsWith('row-'))
    .map((p) => Number(p.id.slice(4)))
    .sort((a, b) => a - b);

describe('虚拟列表', () => {
  it('只建看得见的几行（上下各多 LIST_OVERSCAN 行）；列表的高 = 行数 × 行高', () => {
    const { ui, built } = make();
    // 可视 0–100，列表从 40 起：第 0–2 行看得见（40–100），再多建两行
    expect(present(ui)).toEqual([0, 1, 2, 3, 4]);
    expect(built()).toBe(3 + LIST_OVERSCAN);
    expect(ui.find('list')!.height).toBe(60);
    expect(ui.find('row-2')!.y).toBe(80);
  });

  it('滚下去：窗口跟着挪，滚出去的删掉、新的建出来，只给新行布局', () => {
    const { ui, built } = make();
    const before = built();
    ui.scrollTo('sc', 2000);
    ui.draw();
    // 可视区在内容里的 2000–2100 → 列表里的 1960–2060 → 第 98–102 行，前后各多两行
    expect(present(ui)).toEqual([96, 97, 98, 99, 100, 101, 102, 103, 104]);
    expect(built() - before).toBe(9);
    expect(ui.stats.layouts).toBe(9);
    const p = ui.find('row-100')!;
    // 第 100 行在内容里的 40 + 2000 = 2040，减去滚动 2000
    expect(p.y).toBe(40);
    expect(ui.find('row-0')).toBeNull();
    // 再往下滚一行：只多建一行
    ui.scrollTo('sc', 2020);
    ui.draw();
    expect(ui.stats.layouts).toBe(1);
  });

  it('滚到底：窗口不越界；行数变少时多出来的行删掉', () => {
    const { ui } = make(10);
    ui.scrollTo('sc', 1e9);
    ui.draw();
    // 可视区在列表里的 100–200 → 第 5–9 行，往上多建两行，往下没有了
    expect(present(ui)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    expect(ui.find('sc')!.scroll).toBe(140);
  });

  it('嵌套的滚动区：窗口算上每一层的偏移和裁剪（外层没滚到时一行都不建）', () => {
    const ui = testUi();
    ui.render(
      scroll({ id: 'outer', layout: { width: 300, height: 200 } }, [
        col({}, [
          box({ look: { fill: [1, 1, 1, 1] }, layout: { height: 300 } }),
          scroll({ id: 'inner', layout: { height: 300 } }, [
            col({}, [list({ id: 'list', count: 200, rowHeight: 20, row: (i) => row({ id: `row-${i}`, look: { fill: [1, 1, 1, 1] } }, [text(`${i}`, { font: FONT, color: INK })]) })]),
          ]),
        ]),
      ]),
    );
    ui.draw();
    // 里层在外层内容的 300–600：外层可视 0–200，看不见
    expect(present(ui)).toEqual([]);
    ui.scrollTo('outer', 250);
    ui.draw();
    // 里层画在 50–350，和外层可视区交出 50–200 → 列表里的 0–150 → 第 0–7 行，往下多两行
    expect(present(ui)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    ui.scrollTo('inner', 400);
    ui.draw();
    // 再加里层的 400 → 列表里的 400–550 → 第 20–27 行，上下各多两行
    expect(present(ui)).toEqual([18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
    const p = ui.find('row-20')!;
    // 第 20 行在里层内容的 400：画在 300 − 250 + 400 − 400 = 50
    expect([p.y, p.visible]).toEqual([50, true]);
  });

  it('滚出去的行释放它的小图', () => {
    const { ui } = make();
    const live = ui.stats.paints;
    ui.scrollTo('sc', 3000);
    const l = ui.draw();
    expect(l.released.length).toBe(5);
    expect(ui.stats.paints).toBe(live + 4);
  });
});
