// 提示框的摆放：优先放在控件上方居中；上面放不下放下方；左右夹在屏幕里；上下都放不下就夹在屏幕里（可能盖住控件）。单位 u。

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TipPlacement {
  x: number;
  y: number;
  side: 'above' | 'below' | 'inside';
}

/** gap：和控件之间的缝；margin：离屏幕边至少多远 */
export function placeTooltip(anchor: Box, tip: { w: number; h: number }, screen: { w: number; h: number }, gap = 8, margin = 8): TipPlacement {
  const maxX = screen.w - margin - tip.w;
  let x = anchor.x + anchor.w / 2 - tip.w / 2;
  x = maxX < margin ? (screen.w - tip.w) / 2 : Math.min(Math.max(x, margin), maxX);
  const above = anchor.y - gap - tip.h;
  if (above >= margin) return { x, y: above, side: 'above' };
  const below = anchor.y + anchor.h + gap;
  if (below + tip.h <= screen.h - margin) return { x, y: below, side: 'below' };
  const maxY = screen.h - margin - tip.h;
  return { x, y: maxY < margin ? (screen.h - tip.h) / 2 : Math.min(Math.max(above, margin), maxY), side: 'inside' };
}
