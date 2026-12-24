// 键盘事件里哪些归游戏、哪些留给浏览器。纯逻辑，不碰 DOM（dom.ts 把事件原样递进来）。
//   Shift  按住时别的键照常：Shift 能当"按住冲刺"。
//   Alt    绑了动作、此刻有效时也是个普通的键：按住它方向键照样收，浏览器的 Alt 组合（D 去地址栏、← 后退）和松开时弹出的菜单都拦下。
//          没绑、或者这个场合用不着它，就还是浏览器的。
//   Ctrl、⌘  永远是浏览器的：Ctrl+W 关页面，网页拦不住，所以不许绑（input.ts 的 check）。
import type { ActionSpec } from './actions';
import type { Input } from './input';

export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}
export const isReserved = (code: string): boolean => /^(Control|Meta)/.test(code);
/** 和 Alt 合起来是浏览器快捷键的那些；Alt+Tab、Alt+F4 是系统的，不碰 */
const WITH_ALT = /^(Key|Digit|Arrow|Home)/;

export class KeyGate<A extends Record<string, ActionSpec>, C extends string> {
  /** 按着的、归游戏用的 Alt */
  private readonly alt = new Set<string>();
  constructor(private readonly input: Input<A, C>) {}

  /** 按下。返回 true = 要拦下浏览器的缺省动作 */
  down(e: KeyPress): boolean {
    // Ctrl、⌘ 自己也递进去：没有动作用它，但设置页正等着按键时要能回一句"这个键不行"
    if (isReserved(e.code)) return this.input.keyDown(e.code);
    if (e.ctrlKey || e.metaKey) return false;
    if (e.code.startsWith('Alt')) {
      if (!this.input.keyDown(e.code)) return false;
      this.alt.add(e.code);
      return true;
    }
    if (e.altKey && this.alt.size === 0) return false;
    return this.input.keyDown(e.code) || (e.altKey && WITH_ALT.test(e.code));
  }

  up(code: string): boolean {
    this.input.keyUp(code);
    return this.alt.delete(code);
  }

  /** 失焦：松开的事件不会再来了 */
  lost(): void {
    this.alt.clear();
  }
}
