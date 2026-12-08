import { describe, expect, it } from 'vitest';
import { box, col, text } from './build';
import { FONT, INK, feed, testUi } from './testing';
import { placeTooltip } from './tooltip';

const screen = { w: 400, h: 300 };

describe('提示框的摆放', () => {
  it('缺省放在上方居中', () => {
    expect(placeTooltip({ x: 180, y: 150, w: 40, h: 20 }, { w: 100, h: 30 }, screen)).toEqual({ x: 150, y: 112, side: 'above' });
  });
  it('上面放不下 → 下方', () => {
    expect(placeTooltip({ x: 180, y: 10, w: 40, h: 20 }, { w: 100, h: 30 }, screen)).toEqual({ x: 150, y: 38, side: 'below' });
  });
  it('左右贴边：夹在屏幕里（离边至少 8）', () => {
    expect(placeTooltip({ x: 0, y: 150, w: 20, h: 20 }, { w: 100, h: 30 }, screen).x).toBe(8);
    expect(placeTooltip({ x: 390, y: 150, w: 10, h: 20 }, { w: 100, h: 30 }, screen).x).toBe(292);
  });
  it('上下都放不下：夹在屏幕里', () => {
    const p = placeTooltip({ x: 100, y: 100, w: 20, h: 100 }, { w: 100, h: 200 }, screen);
    expect(p.side).toBe('inside');
    expect(p.y).toBeGreaterThanOrEqual(8);
    expect(p.y + 200).toBeLessThanOrEqual(292);
  });
  it('比屏幕还宽：居中', () => {
    expect(placeTooltip({ x: 100, y: 200, w: 20, h: 20 }, { w: 500, h: 30 }, screen).x).toBe(-50);
  });

  it('控件在右上角：真弹出来的提示整个在屏幕里、画在最上层', () => {
    const ui = testUi();
    ui.render(
      box({}, [
        box({
          id: 'corner',
          look: { fill: [1, 1, 1, 1] },
          tooltip: () => col({ id: 'tip', look: { fill: [0, 0, 0, 1] }, layout: { padding: 6 } }, [text('一段比较长的提示文字', { font: FONT, color: INK })]),
          layout: { width: 30, height: 30, inset: { right: 0, top: 0 } },
        }),
      ]),
    );
    ui.draw();
    feed(ui, 'mouse', [['move', 385, 15, 0]]);
    ui.update(0.5, 0.5);
    ui.draw();
    const tip = ui.find('tip')!;
    expect(tip.visible).toBe(true);
    expect(tip.x).toBeGreaterThanOrEqual(8);
    expect(tip.x + tip.width).toBeLessThanOrEqual(392);
    expect(tip.y).toBe(38);
    expect(tip.width).toBe(112);
  });
});
