import { describe, expect, it } from 'vitest';
import { box, col, scroll, text } from './build';
import { SCROLL, ScrollState, rubberBand } from './scroll';
import { FONT, INK, feed, testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };

/** 一个滚动区（可视 100 高，内容 1000 高），里面第一块能点 */
function scroller(log: string[]) {
  const ui = testUi();
  ui.render(
    scroll({ id: 'sc', layout: { width: 200, height: 100 } }, [
      col({}, [
        box({ id: 'btn', look: solid, onTap: () => log.push('tap'), tooltip: () => text('提示', { id: 'tip', font: FONT, color: INK }), layout: { height: 50 } }),
        box({ look: solid, layout: { height: 950 } }),
      ]),
    ]),
  );
  ui.draw();
  return ui;
}

describe('手势：按脚本喂指针事件', () => {
  it('点：按下、在容差内松开 → onTap；按下时是按下的样子', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(box({ id: 'b', look: solid, states: { press: { fill: [0, 0, 0, 1] } }, onTap: () => log.push('tap'), layout: { width: 80, height: 40 } }));
    ui.draw();
    feed(ui, 'touch', [['down', 10, 10, 0]]);
    expect(ui.find('b')!.press).toBe(true);
    feed(ui, 'touch', [
      ['move', 14, 13, 0.05],
      ['up', 14, 13, 0.1],
    ]);
    expect(log).toEqual(['tap']);
    expect(ui.find('b')!.press).toBeUndefined();
  });

  it('拖：写了 onDrag 的超过容差就是拖（start / move / end，坐标是 u），不再算点', () => {
    const log: string[] = [];
    const ui = testUi({}, 400, 300, 2);
    ui.render(box({ id: 'chip', look: solid, onTap: () => log.push('tap'), onDrag: (p, x, y) => log.push(`${p} ${x} ${y}`), layout: { width: 40, height: 40 } }));
    ui.draw();
    feed(ui, 'mouse', [
      ['down', 20, 20, 0],
      ['move', 22, 21, 0.02],
      ['move', 40, 30, 0.04],
      ['move', 60, 40, 0.06],
      ['up', 60, 40, 0.08],
    ]);
    expect(log).toEqual(['start 10 10', 'move 20 15', 'move 30 20', 'end 30 20']);
  });

  it('长按（触屏）：到时间弹出提示，松手不算点；下一次按下收掉提示', () => {
    const log: string[] = [];
    const ui = scroller(log);
    feed(ui, 'touch', [['down', 50, 20, 0]]);
    expect(ui.update(0.3, 0.3)).toBe(true);
    expect(ui.find('tip')).toBeNull();
    ui.update(0.2, 0.5);
    const tip = ui.find('tip');
    expect(tip).not.toBeNull();
    expect(tip!.visible).toBe(true);
    feed(ui, 'touch', [['up', 50, 20, 0.6]]);
    expect(log).toEqual([]);
    expect(ui.find('tip')).not.toBeNull();
    feed(ui, 'touch', [['down', 150, 80, 1]]);
    expect(ui.find('tip')).toBeNull();
  });

  it('桌面悬停一会儿出提示，移开就收', () => {
    const ui = scroller([]);
    feed(ui, 'mouse', [['move', 50, 20, 0]]);
    ui.update(0.2, 0.2);
    expect(ui.find('tip')).toBeNull();
    ui.update(0.2, 0.4);
    expect(ui.find('tip')).not.toBeNull();
    feed(ui, 'mouse', [['move', 50, 300, 0.5]]);
    expect(ui.find('tip')).toBeNull();
  });

  it('点过带提示的按钮：提示不马上弹回来，指针离开再回来才重新计时', () => {
    const log: string[] = [];
    const ui = scroller(log);
    feed(ui, 'mouse', [['move', 50, 20, 0]]);
    ui.update(0.4, 0.4);
    expect(ui.find('tip')).not.toBeNull();
    feed(ui, 'mouse', [
      ['down', 50, 20, 0.5],
      ['up', 50, 20, 0.55],
    ]);
    expect(log).toEqual(['tap']);
    expect(ui.find('tip')).toBeNull();
    // 指针还停在按钮上：等多久都不弹，也不让界面空转
    expect(ui.update(1, 1.55)).toBe(false);
    ui.update(1, 2.55);
    expect(ui.find('tip')).toBeNull();
    // 在按钮里面挪一挪也不弹
    feed(ui, 'mouse', [['move', 60, 25, 3]]);
    ui.update(1, 4);
    expect(ui.find('tip')).toBeNull();
    // 离开再回来：照常等一会儿弹
    feed(ui, 'mouse', [
      ['move', 50, 300, 4.1],
      ['move', 50, 20, 4.2],
    ]);
    ui.update(0.2, 4.4);
    expect(ui.find('tip')).toBeNull();
    ui.update(0.2, 4.6);
    expect(ui.find('tip')).not.toBeNull();
  });

  it('点一下换出来的新控件正好在指针底下：它的提示也不自己弹', () => {
    const ui = testUi();
    const tree = (open: boolean) =>
      open
        ? box({ key: 'sheet', id: 'sheet', look: solid, tooltip: () => text('面板', { id: 'tip', font: FONT, color: INK }), layout: { width: 200, height: 100 } })
        : box({ key: 'btn', id: 'btn', look: solid, onTap: () => ui.render(tree(true)), layout: { width: 200, height: 100 } });
    ui.render(tree(false));
    ui.draw();
    feed(ui, 'mouse', [
      ['move', 50, 20, 0],
      ['down', 50, 20, 0.1],
      ['up', 50, 20, 0.2],
    ]);
    expect(ui.find('sheet')).not.toBeNull();
    ui.update(1, 1.2);
    ui.draw();
    ui.update(1, 2.2);
    expect(ui.find('tip')).toBeNull();
    feed(ui, 'mouse', [
      ['move', 50, 250, 3],
      ['move', 50, 20, 3.1],
    ]);
    ui.update(0.5, 3.6);
    expect(ui.find('tip')).not.toBeNull();
  });

  it('滚轮把带提示的控件滚走：提示立刻收掉，不再弹回来，悬停也跟着换人', () => {
    const ui = scroller([]);
    feed(ui, 'mouse', [['move', 50, 20, 0]]);
    ui.update(0.4, 0.4);
    expect(ui.find('tip')).not.toBeNull();
    expect(ui.find('btn')!.hover).toBe(true);
    expect(ui.wheel(50, 20, 120)).toBe(true);
    expect(ui.find('tip')).toBeNull();
    ui.update(1 / 60, 0.42);
    ui.draw();
    expect(ui.find('btn')!.hover).toBeUndefined();
    ui.update(1, 1.42);
    ui.update(1, 2.42);
    expect(ui.find('tip')).toBeNull();
    // 滚回来：按钮又在指针底下，等一会儿照常弹
    expect(ui.wheel(50, 20, -120)).toBe(true);
    ui.update(1 / 60, 2.44);
    expect(ui.find('tip')).toBeNull();
    expect(ui.find('btn')!.hover).toBe(true);
    ui.update(0.4, 2.84);
    expect(ui.find('tip')).not.toBeNull();
  });

  it('滚了一点、控件还在指针底下：提示先收，等一会儿在新位置重新弹', () => {
    const ui = scroller([]);
    feed(ui, 'mouse', [['move', 50, 20, 0]]);
    ui.update(0.4, 0.4);
    ui.draw();
    const before = ui.find('tip')!.y;
    ui.wheel(50, 20, 10);
    expect(ui.find('tip')).toBeNull();
    ui.update(1 / 60, 5);
    expect(ui.find('tip')).toBeNull();
    ui.update(0.2, 5.2);
    expect(ui.find('tip')).toBeNull();
    ui.update(0.2, 5.4);
    ui.draw();
    expect(ui.find('tip')).not.toBeNull();
    expect(ui.find('tip')!.y).not.toBe(before);
  });

  it('提示的主人在滚动区外面（包着它）：滚轮不收提示', () => {
    const ui = testUi();
    ui.render(
      box({ id: 'wrap', look: solid, tooltip: () => text('外面的', { id: 'tip', font: FONT, color: INK }), layout: { width: 200, height: 100 } }, [
        scroll({ id: 'sc', layout: { width: 200, height: 100 } }, [box({ look: solid, layout: { height: 1000 } })]),
      ]),
    );
    ui.draw();
    feed(ui, 'mouse', [['move', 50, 20, 0]]);
    ui.update(0.4, 0.4);
    expect(ui.find('tip')).not.toBeNull();
    expect(ui.wheel(50, 20, 120)).toBe(true);
    ui.update(1 / 60, 0.42);
    expect(ui.find('sc')!.scroll).toBe(120);
    expect(ui.find('tip')).not.toBeNull();
  });

  it('没见过鼠标（只有触屏、或者脚本喂的滚轮）：滚轮不去认悬停', () => {
    const ui = scroller([]);
    ui.wheel(50, 20, 10);
    ui.update(1, 1);
    ui.update(1, 2);
    expect(ui.find('btn')!.hover).toBeUndefined();
    expect(ui.find('tip')).toBeNull();
  });

  it('在按钮上竖着拖：滚动赢，不点；松手带速度进入惯性，最后停下', () => {
    const log: string[] = [];
    const ui = scroller(log);
    feed(ui, 'touch', [
      ['down', 50, 40, 0],
      ['move', 50, 30, 0.016],
      ['move', 50, 15, 0.033],
      ['move', 50, 0, 0.05],
      ['up', 50, 0, 0.05],
    ]);
    expect(log).toEqual([]);
    const after = ui.find('sc')!.scroll!;
    expect(after).toBe(40);
    // 惯性：还在往后滚
    let moving = ui.update(1 / 60, 0.066);
    ui.draw();
    expect(moving).toBe(true);
    expect(ui.find('sc')!.scroll!).toBeGreaterThan(after);
    let t = 0.066;
    for (let i = 0; i < 600 && moving; i++) {
      t += 1 / 60;
      moving = ui.update(1 / 60, t);
      ui.draw();
    }
    expect(moving).toBe(false);
    const rest = ui.find('sc')!.scroll!;
    expect(rest).toBeGreaterThan(after + 50);
    expect(rest).toBeLessThanOrEqual(900);
  });

  it('惯性按固定步长衰减：每 1/60 秒速度乘 e^(−friction/60)', () => {
    const s = new ScrollState();
    s.setBounds(100000, 100);
    s.offset = 500;
    s.velocity = 1000;
    s.step(1 / 60);
    expect(s.velocity).toBeCloseTo(1000 * Math.exp(-SCROLL.friction / 60), 6);
    // 位置：两个半步（子步长 1/120），每步先走再衰减
    const h = 1 / 120;
    const k = Math.exp(-SCROLL.friction * h);
    expect(s.offset).toBeCloseTo(500 + 1000 * h + 1000 * k * h, 6);
    for (let i = 0; i < 60 * 5; i++) s.step(1 / 60);
    expect(s.velocity).toBe(0);
    // 总共滑出去的接近 v0 / friction
    expect(s.offset - 500).toBeGreaterThan((1000 / SCROLL.friction) * 0.95);
    expect(s.offset - 500).toBeLessThan((1000 / SCROLL.friction) * 1.01);
  });

  it('拉过头：越拉越沉（橡皮筋），松手弹回边上', () => {
    const s = new ScrollState();
    s.setBounds(500, 100);
    s.beginDrag(0, 0);
    s.dragTo(60, 0.1);
    // 往下拉 60（内容往下走 = 位置往负方向）
    expect(s.offset).toBeCloseTo(-rubberBand(60, 100), 6);
    expect(-s.offset).toBeLessThan(60);
    expect(-s.offset).toBeGreaterThan(0);
    s.endDrag(0.5);
    for (let i = 0; i < 120; i++) s.step(1 / 60);
    expect(s.offset).toBe(0);
    expect(s.moving).toBe(false);
  });

  it('滚轮：滚动区吃掉、夹在范围内；不在滚动区上的不吃', () => {
    const ui = scroller([]);
    expect(ui.wheel(50, 50, 120)).toBe(true);
    expect(ui.find('sc')!.scroll).toBe(120);
    expect(ui.wheel(50, 50, 99999)).toBe(true);
    expect(ui.find('sc')!.scroll).toBe(900);
    expect(ui.wheel(300, 250, 50)).toBe(false);
  });

  it('按住在飞的列表只是让它停，不点到下面的按钮', () => {
    const log: string[] = [];
    const ui = scroller(log);
    const sc = ui.find('sc')!;
    expect(sc.scroll).toBe(0);
    feed(ui, 'touch', [
      ['down', 50, 90, 0],
      ['move', 50, 60, 0.02],
      ['move', 50, 30, 0.04],
      ['up', 50, 30, 0.04],
    ]);
    ui.update(1 / 60, 0.05);
    ui.draw();
    feed(ui, 'touch', [
      ['down', 50, 5, 0.06],
      ['up', 50, 5, 0.08],
    ]);
    expect(log).toEqual([]);
    // 停住的列表再点一下：这次算点
    ui.scrollTo('sc', 0);
    feed(ui, 'touch', [
      ['down', 50, 5, 0.5],
      ['up', 50, 5, 0.55],
    ]);
    expect(log).toEqual(['tap']);
  });
});
