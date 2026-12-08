import { describe, expect, it } from 'vitest';
import { box, col, scroll } from './build';
import { testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };

function make() {
  const ui = testUi({}, 400, 300, 2);
  // 滚动区在 (10, 20) 起、120 × 60 u；里面 5 块，每块 30 高
  ui.render(
    box({ layout: { padding: [20, 10] } }, [
      scroll({ id: 'sc', layout: { width: 120, height: 60 } }, [col({}, [0, 1, 2, 3, 4].map((i) => box({ id: `b${i}`, look: solid, layout: { height: 30 } })))]),
    ]),
  );
  ui.draw();
  return ui;
}

describe('find：CSS 像素、算上滚动、裁掉的不算', () => {
  it('没滚：第 0、1 块看得见，第 2 块整个在可视区外', () => {
    const ui = make();
    expect(ui.find('b0')).toMatchObject({ x: 20, y: 40, width: 240, height: 60, visible: true });
    expect(ui.find('b1')).toMatchObject({ y: 100, height: 60, visible: true });
    expect(ui.find('b2')).toMatchObject({ height: 0, visible: false });
    expect(ui.find('nope')).toBeNull();
  });

  it('滚了 45u：第 1 块只剩下半截，第 2 块露出上半截', () => {
    const ui = make();
    ui.scrollTo('sc', 45);
    const b1 = ui.find('b1')!;
    // 内容里 30–60 → 屏幕 u 里 20 + 30 − 45 = 5 起，裁到可视区的 20 起 → 剩 15u 高
    expect([b1.y, b1.height, b1.visible]).toEqual([40, 30, true]);
    const b2 = ui.find('b2')!;
    expect([b2.y, b2.height, b2.visible]).toEqual([70, 60, true]);
    expect(ui.find('b0')!.visible).toBe(false);
    expect(ui.find('sc')!.scroll).toBe(45);
  });

  it('probes 列出所有带 id 的', () => {
    const ui = make();
    expect(
      ui
        .probes()
        .map((p) => p.id)
        .sort(),
    ).toEqual(['b0', 'b1', 'b2', 'b3', 'b4', 'sc']);
  });
});
