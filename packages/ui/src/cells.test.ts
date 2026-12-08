import { describe, expect, it } from 'vitest';
import { bar, box, col, glyphs, icon, row, text } from './build';
import { cell } from './cell';
import * as D from './draw';
import { FONT, INK, RED, testUi } from './testing';

describe('Cell：改值只改实例行', () => {
  it('字形换字：不布局、不重建、不画小图，只改预留的那几行，version 加一', () => {
    const ui = testUi();
    const n = cell('12');
    ui.render(col({}, [text('木材', { font: FONT, color: INK }), glyphs(n, { id: 'n', font: FONT, color: INK, reserve: 5 })]));
    ui.update(0, 0);
    const first = ui.draw();
    const v0 = first.version;
    const rows = first.count;
    const before = Array.from(first.instances.subarray(0, rows * D.ROW_FLOATS));
    n.set('12345');
    const l = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.rebuilds).toBe(0);
    expect(ui.stats.reconciled).toBe(0);
    expect(ui.stats.patches).toBe(5);
    expect(l.version).toBe(v0 + 1);
    expect(l.count).toBe(rows);
    expect(l.paints.length).toBe(0);
    const after = Array.from(l.instances.subarray(0, rows * D.ROW_FLOATS));
    // 小图那一行（第 0 行）一个数都没动；字形的行变了
    expect(after.slice(0, D.ROW_FLOATS)).toEqual(before.slice(0, D.ROW_FLOATS));
    expect(after).not.toEqual(before);
    expect(ui.find('n')!.text).toBe('12345');
  });

  it('等宽数字：换数不挪别的字；预留不够的截掉，多出来的行清零', () => {
    const ui = testUi();
    const n = cell('111');
    ui.render(glyphs(n, { font: FONT, color: INK, reserve: 3 }));
    ui.draw();
    const read = (l: ReturnType<typeof ui.draw>, i: number, f: number): number => l.instances[i * D.ROW_FLOATS + f]!;
    let l = ui.draw();
    const x0 = [0, 1, 2].map((i) => read(l, i, D.RECT_X));
    n.set('888');
    l = ui.draw();
    // 每个字的格子左边 = 笔位 + (等宽 − 自己的步进)/2：替身里数字都是半个字宽，位置不变
    expect([0, 1, 2].map((i) => read(l, i, D.RECT_X))).toEqual(x0);
    n.set('9');
    l = ui.draw();
    expect(read(l, 1, D.FILL_A)).toBe(0);
    expect(read(l, 2, D.RECT_W)).toBe(0);
    n.set('123456');
    l = ui.draw();
    expect(l.count).toBe(3);
  });

  it('条：值、颜色改了只改它那一行；图标换图只改 UV', () => {
    const ui = testUi();
    const v = cell(0.25);
    const c = cell(INK);
    const ic = cell('wood');
    ui.render(row({}, [bar(v, { id: 'bar', fill: c, back: [0, 0, 0, 0.3], layout: { width: 100, height: 10 } }), icon(ic, 16, { id: 'icon' })]));
    let l = ui.draw();
    expect(l.instances[D.UV_U0]).toBe(0.25);
    v.set(0.75);
    c.set(RED);
    l = ui.draw();
    expect(ui.stats.layouts + ui.stats.rebuilds + ui.stats.reconciled).toBe(0);
    expect(l.instances[D.UV_U0]).toBe(0.75);
    expect(l.instances[D.FILL_R]).toBe(1);
    ic.set('panel');
    l = ui.draw();
    expect(l.instances[D.ROW_FLOATS + D.UV_U0]).toBe(32);
    expect(ui.stats.patches).toBe(1);
  });

  it('扇形的条（冷却遮罩）：形状写在 UV_U1，不写圆角是方的；值照样只改那一行；换形状只重建实例', () => {
    const ui = testUi();
    const v = cell(0.4);
    const tree = (shape: 'line' | 'pie'): ReturnType<typeof row> => row({}, [bar(v, { id: 'cd', shape, fill: [0, 0, 0, 0.6], back: [0, 0, 0, 0], layout: { width: 40, height: 40 } })]);
    ui.render(tree('pie'));
    let l = ui.draw();
    expect([l.instances[D.UV_U0], l.instances[D.UV_U1], l.instances[D.STYLE_RADIUS]]).toEqual([0.4000000059604645, D.BAR_PIE, 0]);
    v.set(0.9);
    l = ui.draw();
    expect(ui.stats.layouts + ui.stats.rebuilds + ui.stats.reconciled).toBe(0);
    expect(l.instances[D.UV_U0]).toBeCloseTo(0.9, 6);
    ui.render(tree('line'));
    l = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect([l.instances[D.UV_U1], l.instances[D.STYLE_RADIUS]]).toEqual([D.BAR_LINE, 20]);
    // 逆时针的扇形：只是形状那一格不同
    ui.render(row({}, [bar(v, { id: 'cd', shape: 'pie', sweep: 'ccw', fill: [0, 0, 0, 0.6], back: [0, 0, 0, 0], layout: { width: 40, height: 40 } })]));
    expect(ui.draw().instances[D.UV_U1]).toBe(D.BAR_PIE_CCW);
  });

  it('Cell 的 hidden / offset：不对账、不布局，只重建实例', () => {
    const ui = testUi();
    const hidden = cell(false);
    const off = cell<readonly [number, number]>([0, 0]);
    ui.render(col({}, [text('甲', { id: 'a', font: FONT, color: INK, hidden }), text('乙', { id: 'b', font: FONT, color: INK, offset: off })]));
    ui.draw();
    const y = ui.find('b')!.y;
    hidden.set(true);
    off.set([30, 5]);
    ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.reconciled).toBe(0);
    expect(ui.stats.rebuilds).toBe(1);
    expect(ui.find('a')!.visible).toBe(false);
    // 隐藏的还占着位置
    expect(ui.find('b')!.y).toBe(y + 5);
    expect(ui.find('b')!.x).toBe(30);
  });

  it('Cell 的 hidden 改了之后、画之前又对了一次账：改的那一次不丢', () => {
    const ui = testUi();
    const hidden = cell(false);
    const tree = (extra: boolean) =>
      col({}, [text('甲', { key: 'a', id: 'a', font: FONT, color: INK, hidden }), ...(extra ? [text('丙', { key: 'c', id: 'c', font: FONT, color: INK })] : [])]);
    ui.render(tree(false));
    ui.draw();
    expect(ui.find('a')!.visible).toBe(true);
    hidden.set(true);
    // 同一个 Cell，树上别处多了一个节点
    ui.render(tree(true));
    ui.draw();
    expect(ui.find('a')!.visible).toBe(false);
    hidden.set(false);
    ui.render(tree(false));
    ui.draw();
    expect(ui.find('a')!.visible).toBe(true);
  });

  it('scale：整棵子树绕自己的中心放大，宽高、圆角跟着乘；不动布局；放大着的时候改里面的字也对', () => {
    const ui = testUi();
    const k = cell(1);
    const label = cell('1');
    const tree = col({}, [
      box({ id: 'card', look: { fill: [1, 1, 1, 1], radius: 4 }, layout: { width: 40, height: 20 }, scale: k }, [glyphs(label, { id: 'n', font: FONT, color: INK })]),
      box({ id: 'below', look: { fill: [1, 1, 1, 1] }, layout: { height: 10 } }),
    ]);
    ui.render(tree);
    let l = ui.draw();
    // 行的顺序：卡的底（0）、卡里的一个字（1）、下面那块（2）
    const o = 0;
    const before = Array.from(l.instances.subarray(o, o + 4));
    const radius = l.instances[o + D.STYLE_RADIUS]!;
    const belowY = ui.find('below')!.y;
    k.set(2);
    l = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.reconciled).toBe(0);
    const after = Array.from(l.instances.subarray(o, o + 4));
    // 中心不动，宽高翻倍
    expect(after[2]).toBeCloseTo(before[2]! * 2, 4);
    expect(after[3]).toBeCloseTo(before[3]! * 2, 4);
    expect(after[0]! + after[2]! / 2).toBeCloseTo(before[0]! + before[2]! / 2, 4);
    expect(after[1]! + after[3]! / 2).toBeCloseTo(before[1]! + before[3]! / 2, 4);
    expect(l.instances[o + D.STYLE_RADIUS]).toBeCloseTo(radius * 2, 4);
    expect(ui.find('below')!.y).toBe(belowY);
    // 放大着的时候改字：字的行也是放大过的（不走原地改行的近路）
    const g = D.ROW_FLOATS;
    expect(l.instances[g + D.STYLE_KIND]).toBe(D.KIND_GLYPH);
    const gw = l.instances[g + D.RECT_W]!;
    const hBig = l.instances[g + D.RECT_H]!;
    label.set('2');
    l = ui.draw();
    expect(l.instances[g + D.RECT_W]).toBeGreaterThan(gw * 0.5);
    expect(l.instances[g + D.RECT_H]).toBeCloseTo(hBig, 3);
    k.set(1);
    l = ui.draw();
    expect(Array.from(l.instances.subarray(o, o + 4))).toEqual(before);
  });

  it('什么都没变的一帧：原样交回同一张清单（version 不变）', () => {
    const ui = testUi();
    const n = cell('1');
    ui.render(glyphs(n, { font: FONT, color: INK }));
    const a = ui.draw();
    const v = a.version;
    // 同一个值再 set 一次不算变
    n.set('1');
    const b = ui.draw();
    expect(b).toBe(a);
    expect(b.version).toBe(v);
  });
});
