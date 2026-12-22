// 手柄在菜单里当一根指针：左摇杆挪，十字键跳到那个方向上最近的按钮，A 点，B 返回，右摇杆滚动。
// 纯逻辑：画布上有哪些能点的（矩形）由调用方给；点下去、滚动由调用方去做。整套菜单不用为手柄另写一遍。
import type { PadFrame } from './pad';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PointerOut {
  x: number;
  y: number;
  /** A 刚按下 / 刚松开（拖动时两者之间照样挪） */
  down: boolean;
  up: boolean;
  /** B：返回 */
  back: boolean;
  /** 这一帧滚多少像素（向下为正） */
  scroll: number;
  /** 挪了 */
  moved: boolean;
}

/** 摇杆推满时每秒挪多少像素、滚多少像素 */
const SPEED = 950, SCROLL = 900;

/** 从 (x, y) 往一个方向（右 / 下为正）最近的那一个；没有返回 null。偏离方向的代价是沿着方向的两倍 */
export function nearest(rects: readonly Rect[], x: number, y: number, dx: number, dy: number): Rect | null {
  let best: Rect | null = null, score = Infinity;
  for (const r of rects) {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, along = (cx - x) * dx + (cy - y) * dy, off = Math.abs((cx - x) * dy) + Math.abs((cy - y) * dx);
    if (along < 4 || (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)) continue;
    const s = along + off * 2;
    if (s < score) {
      score = s;
      best = r;
    }
  }
  return best;
}

export class PadPointer {
  x = 0;
  y = 0;

  /** 换了一屏：落到主按钮上（没给就落在正中） */
  reset(at: Rect | null, width: number, height: number): void {
    this.x = at ? at.x + at.w / 2 : width / 2;
    this.y = at ? at.y + at.h / 2 : height / 2;
  }

  update(f: PadFrame, dt: number, rects: readonly Rect[], width: number, height: number): PointerOut {
    const ox = this.x, oy = this.y;
    for (const [b, dx, dy] of [['UP', 0, -1], ['DOWN', 0, 1], ['LEFT', -1, 0], ['RIGHT', 1, 0]] as const)
      if (f.taps.has(b)) {
        const r = nearest(rects, this.x, this.y, dx, dy);
        if (r) this.reset(r, width, height);
      }
    // 推得轻走得细：平方曲线
    const l = Math.hypot(f.lx, f.ly);
    this.x = Math.min(width - 1, Math.max(0, this.x + f.lx * l * SPEED * dt));
    this.y = Math.min(height - 1, Math.max(0, this.y - f.ly * l * SPEED * dt));
    return { x: this.x, y: this.y, down: f.pressed.has('A'), up: f.released.has('A'), back: f.pressed.has('B'), scroll: -f.ry * SCROLL * dt, moved: this.x !== ox || this.y !== oy };
  }
}
