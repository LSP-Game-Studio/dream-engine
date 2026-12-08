import { describe, expect, it } from 'vitest';
import { box, col, text } from './build';
import { cell } from './cell';
import * as D from './draw';
import { FONT, INK, testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };

describe('过渡：Cell 的 hidden、出场的偏移', () => {
  it('hidden 变 true：先淡出、往下滑走（这期间不能点），走完才隐藏；变回 false 再淡入、滑上来', () => {
    const ui = testUi();
    const hidden = cell(false);
    let taps = 0;
    ui.render(
      col({}, [
        box({ id: 'b', look: solid, layout: { height: 20 } }),
        box({ id: 'a', look: solid, hidden, onTap: () => taps++, transition: { opacity: 0.2, offset: 0.2 }, layout: { height: 20 } }),
      ]),
    );
    // 进场走完
    for (let i = 1; i <= 20; i++) ui.update(1 / 60, i / 60);
    ui.draw();
    expect(ui.find('a')).toMatchObject({ y: 20, visible: true });
    hidden.set(true);
    ui.draw();
    expect(ui.update(0.1, 1)).toBe(true);
    ui.draw();
    const mid = ui.find('a')!;
    // 一半：还画着、往下滑了一截；点不到
    expect(mid.visible).toBe(true);
    expect(mid.y).toBeGreaterThan(25);
    ui.pointer({ type: 'down', id: 1, x: 10, y: mid.y + 2, device: 'mouse', time: 1 });
    ui.pointer({ type: 'up', id: 1, x: 10, y: mid.y + 2, device: 'mouse', time: 1.01 });
    expect(taps).toBe(0);
    ui.update(0.15, 1.15);
    ui.draw();
    expect(ui.find('a')!.visible).toBe(false);
    expect(ui.update(0.1, 1.25)).toBe(false);
    hidden.set(false);
    ui.draw();
    ui.update(0.05, 2);
    ui.draw();
    const back = ui.find('a')!;
    expect(back.visible).toBe(true);
    expect(back.y).toBeGreaterThan(20);
    for (let i = 1; i <= 20; i++) ui.update(1 / 60, 2 + i / 60);
    ui.draw();
    expect(ui.find('a')!.y).toBe(20);
    expect(ui.stats.layouts).toBe(0);
  });

  it('一出生就隐藏（Cell）：不做进场，停着不空转', () => {
    const ui = testUi();
    ui.render(col({}, [box({ id: 'a', look: solid, hidden: cell(true), transition: { opacity: 0.2, offset: 0.2 }, layout: { height: 20 } })]));
    ui.draw();
    expect(ui.update(1 / 60, 0)).toBe(false);
    expect(ui.find('a')!.visible).toBe(false);
  });

  it('没写过渡的 hidden 照旧立刻生效', () => {
    const ui = testUi();
    const hidden = cell(false);
    ui.render(col({}, [box({ id: 'a', look: solid, hidden, layout: { height: 20 } })]));
    ui.draw();
    hidden.set(true);
    ui.draw();
    expect(ui.find('a')!.visible).toBe(false);
  });

  it('拿掉的节点只写了 offset：往下滑走（不透明度不变），走完删掉、释放小图', () => {
    const ui = testUi();
    const tree = (on: boolean) => col({}, on ? [box({ key: 'x', look: solid, transition: { offset: 0.2 }, layout: { height: 20 } }, [text('走', { font: FONT, color: INK })])] : []);
    ui.render(tree(true));
    for (let i = 1; i <= 20; i++) ui.update(1 / 60, i / 60);
    const l0 = ui.draw();
    const y0 = l0.instances[D.RECT_Y]!;
    ui.render(tree(false));
    ui.update(0.1, 1);
    const l1 = ui.draw();
    expect(l1.count).toBe(2);
    expect(l1.instances[D.RECT_Y]!).toBeGreaterThan(y0 + 5);
    expect(l1.instances[D.FILL_A]!).toBe(1);
    ui.update(0.15, 1.15);
    const l2 = ui.draw();
    expect(l2.count).toBe(0);
    expect(l2.released.length).toBe(1);
  });
});

describe('过渡：第一帧 dt = 0', () => {
  it('刚建出来的节点淡入：先来一步 dt = 0（按需出帧的第一帧）也照样淡入，不会停在不透明度 0', () => {
    const ui = testUi();
    ui.render(col({}, [box({ id: 'p', look: solid, transition: { opacity: 0.2, offset: 0.2 }, layout: { height: 20 } })]));
    ui.update(0, 5);
    ui.draw();
    for (let i = 1; i <= 20; i++) ui.update(1 / 60, 5 + i / 60);
    ui.draw();
    expect(ui.find('p')).toMatchObject({ visible: true, y: 0 });
  });
});
