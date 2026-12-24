// 动作的写法：一个动作是什么性质的（推杆 / 按钮 / 带瞄准的按钮 / 要游戏给了文字才有效的交互），三种设备上各是哪个键。
// 游戏的代码里不出现键名和按钮号，只在这张表里出现一次。
import type { PadButton } from './pad';

/** 玩家此刻在用什么：最后动了哪个就是哪个 */
export type Device = 'keys' | 'pad' | 'touch';

/**
 * 触屏上放在哪：primary 右下的大圆；ring 围着大圆的小圆（按声明的先后排）；corner 上沿的小方钮（背包、菜单这类）；
 * none 不出按钮。交互（prompt）有自己的位置，不用写
 */
export type TouchSlot = 'primary' | 'ring' | 'corner' | 'none';

interface Common {
  /** 只在这些场合有效；不写 = 都有效 */
  in?: readonly string[];
  /** 提示里、触屏按钮上写的字 */
  label?: string;
  /** 不让玩家改键，它占的键也不让给别人（Esc、跳过这类） */
  fixed?: boolean;
}
export interface StickSpec extends Common {
  type: 'stick';
  /** 'wasd' = WASD 加方向键；或者四个方向各自的键（KeyboardEvent.code） */
  keys?: 'wasd' | { up: readonly string[]; down: readonly string[]; left: readonly string[]; right: readonly string[] };
  pad?: 'left' | 'right';
  /** 触屏上出不出摇杆（缺省出；一个游戏只能有一个） */
  touch?: boolean;
}
export interface ButtonSpec extends Common {
  type: 'button';
  /** KeyboardEvent.code；鼠标键写 Mouse0（左）、Mouse1（中）、Mouse2（右） */
  keys?: readonly string[];
  pad?: readonly PadButton[];
  touch?: TouchSlot;
}
export interface AimedSpec extends Common {
  type: 'aimed';
  keys?: readonly string[];
  pad?: readonly PadButton[];
  /** 手柄拿哪根摇杆瞄 */
  padAim?: 'left' | 'right';
  touch?: TouchSlot;
}
export interface PromptSpec extends Common {
  type: 'prompt';
  keys?: readonly string[];
  pad?: readonly PadButton[];
}
export type ActionSpec = StickSpec | ButtonSpec | AimedSpec | PromptSpec;

export const stick = (o: Omit<StickSpec, 'type'>): StickSpec => ({ type: 'stick', ...o });
export const button = (o: Omit<ButtonSpec, 'type'>): ButtonSpec => ({ type: 'button', ...o });
export const aimed = (o: Omit<AimedSpec, 'type'>): AimedSpec => ({ type: 'aimed', ...o });
export const prompt = (o: Omit<PromptSpec, 'type'>): PromptSpec => ({ type: 'prompt', ...o });

// ───────────────────────── 读数 ─────────────────────────

/** 推杆：x 向右为正、y 向上为正，长度不超过 1 */
export interface StickState {
  x: number;
  y: number;
  /** 推了多远。键盘和手柄就是 (x, y) 的长度；触屏是手指离底盘中心几个半径，推出圈外超过 1（最多 1.5）——拿它做"推到外圈 = 冲刺" */
  reach: number;
}
export interface ButtonState {
  /** 按着 */
  held: boolean;
  /** 这一 tick 刚按下 / 刚松开。一次按下的 pressed 和 released 不会在同一个 tick 里 */
  pressed: boolean;
  released: boolean;
  /** 这一 tick 被取消了（失焦、换了场合、触屏上拖回中心）：不要当松开处理 */
  cancelled: boolean;
  /** 按了多久（秒） */
  heldFor: number;
}
/**
 * 往哪瞄。三种来源不硬凑成一个坐标：
 *   point 鼠标：画布上的一点（CSS 像素），游戏自己投到地面上；
 *   dir   摇杆或拖动：屏幕上的方向（x 右 y 上，单位向量）和推了多远（0–1）；
 *   auto  没给方向：朝谁由游戏定（最近的敌人、面朝的方向……）
 */
export type Aim = { kind: 'point'; x: number; y: number } | { kind: 'dir'; x: number; y: number; amount: number } | { kind: 'auto' };
export interface AimedState extends ButtonState {
  aim: Aim;
}
export type FrameOf<A extends Record<string, ActionSpec>> = {
  readonly [K in keyof A]: Readonly<A[K] extends StickSpec ? StickState : A[K] extends AimedSpec ? AimedState : ButtonState>;
};
