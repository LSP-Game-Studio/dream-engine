// 手柄操作网页里的菜单：画一根指针，指到的按钮收到和鼠标一样的悬停、点击、滚动。菜单是 DOM 搭的游戏用它；
// 界面是显卡画的（@dream/ui）用 attachPadMenuUi，把指针的动作转成 ui.pointer / ui.wheel。
//   const m = attachPadMenu(input, root, { open: () => 菜单开着吗, back: () => 关掉它, primary: ['.main-button'] });
//   每帧在 poll 之后调 m.update(dt)
import type { ActionSpec } from './actions';
import type { Input } from './input';
import { PadPointer } from './pointer';
import type { Rect } from './pointer';

export interface PadMenuOptions {
  /** 菜单开着没有：开着、而且玩家在用手柄时才出指针 */
  open(): boolean;
  /** 按了 B */
  back(): void;
  /** 刚打开时指针落在哪：选择器，按先后找第一个看得见的；都没有就落在正中 */
  primary?: readonly string[];
  /** 哪些能点（缺省：按钮、链接、滑条、带 data-act 的） */
  clickable?: string;
  /** 指针的颜色 */
  color?: string;
}
export interface PadMenu {
  update(dt: number): void;
  dispose(): void;
}

function arrow(color = '#fff7e8'): HTMLDivElement {
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;left:0;top:0;width:26px;height:26px;margin:-2px 0 0 -2px;z-index:2147483000;pointer-events:none;display:none;will-change:transform;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))';
  dot.innerHTML = `<svg viewBox="0 0 26 26" width="26" height="26"><path d="M2 2 L11 23 L14 14 L23 11 Z" fill="${color}" stroke="#2a1c12" stroke-width="2" stroke-linejoin="round"/></svg>`;
  document.body.appendChild(dot);
  return dot;
}

export function attachPadMenu<A extends Record<string, ActionSpec>, C extends string>(input: Input<A, C>, root: HTMLElement, o: PadMenuOptions): PadMenu {
  const sel = o.clickable ?? 'button:not(:disabled), a[href], input, [role="button"], [data-act]';
  const p = new PadPointer();
  const dot = arrow(o.color);
  let was = false, over: Element | null = null;

  const rect = (e: Element): Rect => {
    const r = e.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  /** 看得见、没被别的盖住的那些 */
  const targets = (): Rect[] =>
    [...root.querySelectorAll(sel)]
      .filter((e) => {
        const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        if (r.width < 2 || r.height < 2 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
        const t = document.elementFromPoint(x, y);
        return t !== null && (e.contains(t) || t.contains(e));
      })
      .map(rect);
  const hover = (next: Element | null): void => {
    if (next === over) return;
    const ev = (type: string, bubbles: boolean, to: Element | null): PointerEvent => new PointerEvent(type, { bubbles, cancelable: bubbles, clientX: p.x, clientY: p.y, pointerType: 'mouse', relatedTarget: to });
    over?.dispatchEvent(ev('pointerout', true, next));
    over?.closest(sel)?.classList.remove('pad-hover');
    next?.dispatchEvent(ev('pointerover', true, over));
    next?.closest(sel)?.classList.add('pad-hover');
    over = next;
  };

  return {
    update(dt) {
      const on = o.open() && input.device === 'pad';
      if (on !== was) {
        was = on;
        dot.style.display = on ? 'block' : 'none';
        if (on) {
          const first = (o.primary ?? []).flatMap((q) => [...root.querySelectorAll(q)]).find((e) => e.getBoundingClientRect().width > 0);
          p.reset(first ? rect(first) : null, innerWidth, innerHeight);
        } else hover(null);
        // 打开菜单的那一下按键不顺手点下去
        if (on) return;
      }
      if (!on) return;
      const f = input.pad, r = p.update(f, dt, f.taps.size > 0 ? targets() : [], innerWidth, innerHeight);
      dot.style.transform = `translate(${r.x}px, ${r.y}px)`;
      const at = document.elementFromPoint(r.x, r.y);
      hover(at !== null && root.contains(at) ? at : null);
      if (r.scroll !== 0) {
        let e: Element | null = at;
        while (e !== null && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
        if (e !== null) e.scrollTop += r.scroll;
      }
      if (r.down) (at?.closest(sel) as HTMLElement | null)?.click();
      if (r.back) o.back();
    },
    dispose() {
      hover(null);
      dot.remove();
    },
  };
}

/** @dream/ui 的 Ui 里用得到的那几样（只认形状，不依赖那个包） */
export interface UiLike {
  probes(): readonly { id: string; x: number; y: number; width: number; height: number; visible: boolean; disabled: boolean; tap?: boolean }[];
  pointer(e: { type: 'down' | 'move' | 'up'; id: number; x: number; y: number; device: 'mouse'; time: number }): boolean;
  wheel(x: number, y: number, deltaY: number): boolean;
}
export interface PadMenuUiOptions extends Pick<PadMenuOptions, 'open' | 'back' | 'color'> {
  /** 刚换到这一屏时指针落在哪个 id 上（按先后找第一个点得到的） */
  primary?(): readonly string[];
  /** 哪一屏：变了就重新落一次指针 */
  screen?(): string;
  /** 和别处调 ui.pointer 用同一个钟（秒） */
  time(): number;
}
/** 同上，菜单是 @dream/ui 画的。canvas：界面画在哪块画布上 */
export function attachPadMenuUi<A extends Record<string, ActionSpec>, C extends string>(input: Input<A, C>, ui: UiLike, canvas: HTMLElement, o: PadMenuUiOptions): PadMenu {
  const p = new PadPointer(), dot = arrow(o.color), ID = 9001;
  let was: string | null = null, held = false;
  const targets = () => ui.probes().filter((q) => q.tap === true && q.visible && !q.disabled);
  const rect = (q: ReturnType<typeof targets>[number]): Rect => ({ x: q.x, y: q.y, w: q.width, h: q.height });
  const send = (type: 'down' | 'move' | 'up'): boolean => ui.pointer({ type, id: ID, x: p.x, y: p.y, device: 'mouse', time: o.time() });
  return {
    update(dt) {
      const now = o.open() && input.device === 'pad' ? (o.screen?.() ?? '') : null, box = canvas.getBoundingClientRect();
      if (now !== was) {
        if (held) send('up');
        held = false;
        was = now;
        dot.style.display = now === null ? 'none' : 'block';
        if (now === null) return;
        const all = targets(), first = (o.primary?.() ?? []).map((id) => all.find((q) => q.id === id)).find((q) => q !== undefined);
        p.reset(first ? rect(first) : null, box.width, box.height);
        send('move');
      } else if (now !== null) {
        const f = input.pad, r = p.update(f, dt, f.taps.size > 0 ? targets().map(rect) : [], box.width, box.height);
        if (r.moved) send('move');
        if (r.scroll !== 0) ui.wheel(r.x, r.y, r.scroll);
        if (r.down) held = (send('down'), true);
        if (r.up && held) held = (send('up'), false);
        if (r.back) o.back();
      } else return;
      dot.style.transform = `translate(${box.left + p.x}px, ${box.top + p.y}px)`;
    },
    dispose: () => dot.remove(),
  };
}
