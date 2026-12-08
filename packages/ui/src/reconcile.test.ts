import { describe, expect, it } from 'vitest';
import type { UiNode } from './api';
import { box, col, scroll, text } from './build';
import { FONT, INK, rect, testUi } from './testing';

const item = (k: string, h = 20): UiNode => box({ key: k, id: k, look: { fill: [1, 1, 1, 1] }, layout: { height: h } }, [text(`字${k}`, { font: FONT, color: INK })]);

describe('对账', () => {
  it('按 key 对：换了顺序，节点（和它们的小图）留着，只是挪了位置', () => {
    const ui = testUi();
    ui.render(col({}, [item('a'), item('b'), item('c')]));
    ui.draw();
    expect(ui.stats.paintTotal).toBe(3);
    expect(rect(ui, 'a')[1]).toBe(0);
    ui.render(col({}, [item('c'), item('a'), item('b')]));
    const l = ui.draw();
    // 没有新画小图，也没有释放
    expect(ui.stats.paintTotal).toBe(3);
    expect(l.paints.length).toBe(0);
    expect(l.released.length).toBe(0);
    expect(rect(ui, 'c')[1]).toBe(0);
    expect(rect(ui, 'a')[1]).toBe(20);
    expect(rect(ui, 'b')[1]).toBe(40);
  });

  it('挪动的节点是同一个：滚动区换了位置，滚动的位置还在', () => {
    const ui = testUi();
    const sc = (k: string) => scroll({ key: k, id: k, layout: { height: 50 } }, [box({ look: { fill: [1, 1, 1, 1] }, layout: { height: 500 } })]);
    ui.render(col({}, [sc('x'), sc('y')]));
    ui.draw();
    ui.scrollTo('y', 120);
    ui.render(col({}, [sc('y'), sc('x')]));
    ui.draw();
    expect(ui.find('y')!.scroll).toBe(120);
    expect(ui.find('y')!.y).toBe(0);
    expect(ui.find('x')!.scroll).toBe(0);
  });

  it('删掉的：id 查不到了，它的小图在下一张清单里释放；剩下的往上补', () => {
    const ui = testUi();
    ui.render(col({}, [item('a'), item('b'), item('c')]));
    ui.draw();
    ui.render(col({}, [item('a'), item('c')]));
    const l = ui.draw();
    expect(ui.find('b')).toBeNull();
    expect(l.released).toEqual([expect.stringContaining('字b')]);
    expect(rect(ui, 'c')[1]).toBe(20);
    expect(ui.stats.paints).toBe(2);
  });

  it('同一帧里删掉一个、新建一个写着同样的字：同一张小图、同一个编号，不重画也不释放', () => {
    const ui = testUi();
    ui.render(col({}, [text('入库', { key: 'a', id: 'a', font: FONT, color: INK })]));
    const first = ui.draw();
    const id = first.paints[0]!.id;
    ui.render(col({}, [text('入库', { key: 'b', id: 'b', font: FONT, color: INK })]));
    const l = ui.draw();
    expect(l.paints.length).toBe(0);
    expect(l.released.length).toBe(0);
    expect(ui.stats.paints).toBe(1);
    // 新节点的小图行引用的还是那个编号
    expect(l.instances[12]).toBe(id);
  });

  it('没有 key 按位置对；同一位置换了种类就重建', () => {
    const ui = testUi();
    ui.render(col({}, [text('甲', { id: 't', font: FONT, color: INK }), box({ id: 'b' })]));
    ui.draw();
    ui.render(col({}, [text('乙', { id: 't', font: FONT, color: INK }), text('丙', { id: 'b', font: FONT, color: INK })]));
    ui.draw();
    expect(ui.find('t')!.text).toBe('乙');
    expect(ui.find('b')!.kind).toBe('text');
    // 根、t 各对一次，b 新建一个
    expect(ui.stats.reconciled).toBe(3);
  });

  it('结构没变、只是重新 render 一遍同样的树：对账，但不布局、不画新的小图', () => {
    const ui = testUi();
    const tree = () => col({}, [item('a'), item('b')]);
    ui.render(tree());
    const v0 = ui.draw().version;
    ui.render(tree());
    const l = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.reconciled).toBe(5);
    expect(l.paints.length).toBe(0);
    expect(l.version).toBeGreaterThanOrEqual(v0);
  });

  it('淡出过渡：拿掉以后先淡出（查不到、不能点），淡完才释放小图', () => {
    const ui = testUi();
    const fading = box({ key: 'f', id: 'f', transition: { opacity: 0.2 }, layout: { height: 20 } }, [text('淡', { font: FONT, color: INK })]);
    ui.render(col({}, [fading]));
    // 进场淡入
    for (let i = 0; i < 20; i++) ui.update(1 / 60, i / 60);
    ui.draw();
    ui.render(col({}, []));
    expect(ui.find('f')).toBeNull();
    expect(ui.draw().released.length).toBe(0);
    expect(ui.update(0.1, 1)).toBe(true);
    ui.draw();
    ui.update(0.15, 1.2);
    expect(ui.draw().released.length).toBe(1);
    expect(ui.update(0.1, 1.3)).toBe(false);
  });
});
