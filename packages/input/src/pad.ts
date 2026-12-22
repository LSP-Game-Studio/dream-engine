// 手柄：浏览器的 Gamepad（标准布局，按 Xbox 的叫法）→ 每帧"刚按下 / 刚松开 / 按着 / 十字键连发"。纯逻辑，读数由调用方喂。
// 只要手柄读数的游戏可以单独用 PadReader，不必用整套动作表。

/** 标准布局里按钮的下标 */
export const PAD = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 } as const;
export type PadButton = keyof typeof PAD;
const NAMES = Object.keys(PAD) as PadButton[];

/** Gamepad 里用得到的那部分（测试里手搭一个） */
export interface PadSnapshot {
  readonly id?: string;
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly pressed: boolean; readonly value: number }[];
}
/** 按钮上印的字按哪家的来 */
export type PadStyle = 'xbox' | 'ps' | 'switch';
export function padStyle(id: string): PadStyle {
  if (/054c|dualshock|dualsense|playstation/i.test(id)) return 'ps';
  if (/057e|nintendo|joy-con|pro controller/i.test(id)) return 'switch';
  return 'xbox';
}

export const DEADZONE = 0.18;
/** 扳机：按过这么深算按下，回到这么浅才算松开（中间不来回跳） */
const TRIGGER_ON = 0.35, TRIGGER_OFF = 0.2;
/** 十字键按住连发：先等多久、之后隔多久（秒） */
const REPEAT_DELAY = 0.32, REPEAT_EVERY = 0.07;

/** 圆形死区：死区里是 0，出了死区从 0 重新量到 1，方向不变 */
export function deadzone(x: number, y: number, dz = DEADZONE): [number, number] {
  const l = Math.hypot(x, y);
  if (!(l > dz)) return [0, 0];
  const k = Math.min(1, (l - dz) / (1 - dz)) / l;
  return [x * k, y * k];
}

export interface PadFrame {
  /** 过了死区的摇杆，−1…1，**y 向上为正** */
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  lt: number;
  rt: number;
  held: ReadonlySet<PadButton>;
  pressed: ReadonlySet<PadButton>;
  released: ReadonlySet<PadButton>;
  /** 十字键"按了一下"：刚按下，或者按住到了连发的点上 */
  taps: ReadonlySet<PadButton>;
  /** 有动静：玩家在用手柄（摇杆漂一点不算） */
  active: boolean;
}
const NONE: ReadonlySet<PadButton> = new Set();
export const IDLE_PAD: PadFrame = { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, held: NONE, pressed: NONE, released: NONE, taps: NONE, active: false };

export class PadReader {
  private before: ReadonlySet<PadButton> = NONE;
  private readonly since = new Map<PadButton, number>();

  /** pad 为 null = 没接手柄（之前按着的都算松开） */
  read(pad: PadSnapshot | null, dt: number): PadFrame {
    if (pad === null) {
      if (this.before.size === 0) return IDLE_PAD;
      const released = this.before;
      this.before = NONE;
      this.since.clear();
      return { ...IDLE_PAD, released };
    }
    const held = new Set<PadButton>(), pressed = new Set<PadButton>(), released = new Set<PadButton>(), taps = new Set<PadButton>();
    for (const n of NAMES) {
      const b = pad.buttons[PAD[n]], was = this.before.has(n);
      if (b === undefined) continue;
      const on = n === 'LT' || n === 'RT' ? Math.max(b.value, b.pressed && b.value === 0 ? 1 : 0) > (was ? TRIGGER_OFF : TRIGGER_ON) : b.pressed;
      if (on) held.add(n);
      if (on && !was) pressed.add(n);
      if (!on && was) released.add(n);
    }
    const ticks = (t: number): number => (t < REPEAT_DELAY ? 0 : 1 + Math.floor((t - REPEAT_DELAY) / REPEAT_EVERY));
    for (const n of ['UP', 'DOWN', 'LEFT', 'RIGHT'] as const) {
      if (!held.has(n)) this.since.delete(n);
      else if (pressed.has(n)) {
        taps.add(n);
        this.since.set(n, 0);
      } else {
        const t0 = this.since.get(n) ?? 0;
        this.since.set(n, t0 + dt);
        if (ticks(t0 + dt) > ticks(t0)) taps.add(n);
      }
    }
    this.before = held;
    const [lx, ly] = deadzone(pad.axes[0] ?? 0, pad.axes[1] ?? 0), [rx, ry] = deadzone(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
    const active = pressed.size > 0 || held.size > 0 || Math.hypot(lx, ly) > 0.25 || Math.hypot(rx, ry) > 0.25;
    return { lx, ly: 0 - ly, rx, ry: 0 - ry, lt: pad.buttons[PAD.LT]?.value ?? 0, rt: pad.buttons[PAD.RT]?.value ?? 0, held, pressed, released, taps, active };
  }
}
