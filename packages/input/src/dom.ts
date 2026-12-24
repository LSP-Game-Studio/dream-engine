// 把浏览器接进来：键盘、鼠标、手柄、失焦。整个包里只有 dom*.ts 碰 DOM。
//   const d = attachDom(input, canvas);   每个渲染帧先调 d.poll(dt)（读手柄），再走逻辑 tick；不用了调 d.dispose()
// 键盘收整个窗口的，鼠标只收 el 上按下的（松开收整个窗口的）。正在往输入框里打字时不收键盘。
// Shift、Alt 可以绑成按住的动作，Ctrl 不行：各自的缘故在 keys.ts。
import type { ActionSpec } from './actions';
import type { Input } from './input';
import { KeyGate } from './keys';

export interface DomBinding {
  poll(dt: number): void;
  dispose(): void;
}

/** PointerEvent.buttons 的每一位是哪个键 */
const BITS = [[1, 'Mouse0'], [2, 'Mouse2'], [4, 'Mouse1'], [8, 'Mouse3'], [16, 'Mouse4']] as const;
const typing = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && (t as HTMLInputElement).type !== 'range';

export function attachDom<A extends Record<string, ActionSpec>, C extends string>(input: Input<A, C>, el: HTMLElement): DomBinding {
  const ac = new AbortController(), o = { signal: ac.signal };
  const gate = new KeyGate(input);
  let bits = 0;
  window.addEventListener('keydown', (e) => {
    // 按住的重复也要拦（空格会滚页面），但不重复记
    if (!typing(e.target) && gate.down(e)) e.preventDefault();
  }, o);
  window.addEventListener('keyup', (e) => gate.up(e.code) && e.preventDefault(), o);

  // 一个键按着再按另一个键，浏览器发的是 pointermove、不是 pointerdown：所以按 buttons 的变化认
  const mouse = (e: PointerEvent, canPress: boolean): void => {
    if (e.pointerType === 'touch') return;
    const r = el.getBoundingClientRect();
    input.mouseMove(e.clientX - r.left, e.clientY - r.top);
    for (const [bit, code] of BITS) {
      const was = (bits & bit) !== 0, on = (e.buttons & bit) !== 0;
      if (on && !was && canPress) {
        bits |= bit;
        if (input.keyDown(code)) e.preventDefault();
      } else if (!on && was) {
        bits &= ~bit;
        input.keyUp(code);
      }
    }
  };
  el.addEventListener('pointerdown', (e) => mouse(e, true), o);
  window.addEventListener('pointermove', (e) => mouse(e, e.target === el), o);
  window.addEventListener('pointerup', (e) => mouse(e, false), o);
  el.addEventListener('contextmenu', (e) => e.preventDefault(), o);
  const lost = (): void => {
    bits = 0;
    gate.lost();
    input.cancelAll();
  };
  window.addEventListener('blur', lost, o);
  document.addEventListener('visibilitychange', () => document.hidden && lost(), o);

  return {
    poll(dt) {
      // 接了几个就用最近动过的那一个
      let best: Gamepad | null = null;
      for (const p of navigator.getGamepads?.() ?? []) if (p?.connected && p.mapping === 'standard' && (best === null || p.timestamp > best.timestamp)) best = p;
      input.feedPad(best, dt);
    },
    dispose: () => ac.abort(),
  };
}
