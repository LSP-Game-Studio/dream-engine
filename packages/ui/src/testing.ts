// 单测共用的小工具（不从 index 导出）：确定的量字替身、几张假图、按顺序喂指针事件。
import type { Font, PointerInput, Rgba, Ui, UiOptions } from './api';
import { fixedMeasure } from './text';
import { createUi } from './ui';

export const FONT: Font = { family: 'test', size: 10 };
export const INK: Rgba = [0, 0, 0, 1];
export const RED: Rgba = [1, 0, 0, 1];
export const GLYPHS = '0123456789+-:/%.第天木石';

export function testUi(o: Partial<UiOptions> = {}, w = 400, h = 300, scale = 1): Ui {
  const ui = createUi({
    measure: fixedMeasure,
    glyphs: GLYPHS,
    sprites: { wood: { width: 32, height: 32, x: 0, y: 0 }, panel: { width: 48, height: 48, x: 32, y: 0 }, photo: { width: 200, height: 100, x: 0, y: 64 } },
    ...o,
  });
  ui.resize(w, h, scale);
  return ui;
}

/** 按顺序喂指针事件：每一步 [类型, x, y, 时刻]，中间按时刻推进 update */
export function feed(ui: Ui, device: PointerInput['device'], steps: readonly [PointerInput['type'], number, number, number][], id = 1): boolean[] {
  return steps.map(([type, x, y, time]) => {
    ui.update(0, time);
    return ui.pointer({ type, id, x, y, device, time });
  });
}

export function rect(ui: Ui, id: string): [number, number, number, number] {
  ui.draw();
  const p = ui.find(id);
  if (p === null) throw new Error(`找不到 ${id}`);
  return [p.x, p.y, p.width, p.height];
}
