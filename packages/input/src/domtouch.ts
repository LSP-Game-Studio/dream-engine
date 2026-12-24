// 触屏控件的缺省画法（DOM）：一层盖在画布上的圆钮和摇杆。只有手指碰过屏幕、或者设备只有触屏时才出现；插上手柄、动了键鼠就收起来。
//   const t = attachTouch(input, parent, { icon: (id) => '<svg …>', cooldown: (id) => 0.4 });   每帧调 t.update()，不用了调 t.dispose()
// 换皮：颜色走 CSS 变量（--tp-*），图标由游戏给；想完全自己画就直接用 TouchPad（touch.ts）的 view()。
// 控件层自己不挡手指，只有圆钮和摇杆那一块接手指，游戏自己的界面照常点得到（把它放在这一层上面）。
import type { ActionSpec } from './actions';
import type { Input } from './input';
import { TouchPad } from './touch';

export interface TouchOptions {
  /** 按钮里的图标（HTML）；不给就写动作的 label */
  icon?(id: string): string | null;
  /** 冷却还剩几成（0–1）：盖一层扇形 */
  cooldown?(id: string): number;
  /** 蓄力到几成（0–1）：按着的时候沿外圈走一段弧，满了整圈换成 --tp-full */
  charge?(id: string): number;
  size?: number;
  leftHanded?: boolean;
}
export interface TouchHandle {
  update(): void;
  /** 现在显示着没有 */
  readonly visible: boolean;
  configure(o: Pick<TouchOptions, 'size' | 'leftHanded'>): void;
  dispose(): void;
}

const CSS = `
.tp{position:absolute;inset:0;pointer-events:none;overflow:hidden;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:none;font:600 14px system-ui,sans-serif;color:var(--tp-ink,#fff7e8)}
.tp[hidden]{display:none}
.tp-zone,.tp-b{position:absolute;pointer-events:auto;touch-action:none;-webkit-tap-highlight-color:transparent}
.tp-b{display:flex;align-items:center;justify-content:center;border-radius:999px;background:var(--tp-fill,rgba(28,22,18,.5));box-shadow:inset 0 0 0 2px var(--tp-line,rgba(255,240,210,.55)),0 2px 6px rgba(0,0,0,.35);transition:transform .08s,opacity .12s}
.tp-b.on{transform:scale(.94);background:var(--tp-fill-on,rgba(255,214,130,.38))}
.tp-b.prompt{background:var(--tp-accent,#b5442c);box-shadow:inset 0 0 0 2px rgba(255,240,210,.8),0 3px 10px rgba(0,0,0,.45);font-size:17px;letter-spacing:.06em;animation:tp-in .16s ease-out}
.tp-b.quit{background:rgba(150,40,30,.6)}
.tp-b>i{position:absolute;inset:0;border-radius:inherit;pointer-events:none}
.tp-b>i.arc{inset:-3px;background:conic-gradient(var(--tp-charge,#7ae3ec) calc(var(--c,0)*1turn),transparent 0);-webkit-mask:radial-gradient(closest-side,transparent calc(100% - 6px),#000 calc(100% - 5px));mask:radial-gradient(closest-side,transparent calc(100% - 6px),#000 calc(100% - 5px))}
.tp-b.full>i.arc{background:var(--tp-full,#ffd25e)}
.tp-ic{position:relative;pointer-events:none;display:flex;align-items:center;justify-content:center;width:62%;height:62%;text-align:center;line-height:1.1}
.tp-ic>*{max-width:100%;max-height:100%}
.prompt .tp-ic{width:auto;height:auto;white-space:nowrap}
.tp-knob,.tp-base{position:absolute;left:0;top:0;border-radius:50%;pointer-events:none;box-sizing:border-box}
.tp-base{border:2px solid var(--tp-line,rgba(255,240,210,.55));background:rgba(28,22,18,.25)}
.tp-knob{background:var(--tp-knob,rgba(255,240,210,.65));box-shadow:0 2px 6px rgba(0,0,0,.35)}
.tp-idle{opacity:.38}
@keyframes tp-in{from{transform:scale(.8);opacity:0}}`;

export function attachTouch<A extends Record<string, ActionSpec>, C extends string>(input: Input<A, C>, parent: HTMLElement, o: TouchOptions = {}): TouchHandle {
  const ac = new AbortController(), sig = { signal: ac.signal };
  const pad = new TouchPad(input);
  let size = o.size ?? 1, left = o.leftHanded ?? false;
  const root = document.createElement('div');
  root.className = 'tp';
  root.hidden = true;
  const style = document.createElement('style');
  style.textContent = CSS;
  const mk = (cls: string): HTMLDivElement => {
    const d = document.createElement('div');
    d.className = cls;
    return d;
  };
  const zone = mk('tp-zone'), base = mk('tp-base'), knob = mk('tp-knob');
  root.append(style, zone, base, knob);
  parent.appendChild(root);
  // 刘海和底部横条的宽度只有 CSS 知道：放一个看不见的块去量
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  document.body.appendChild(probe);
  const buttons = new Map<string, { el: HTMLDivElement; ring: HTMLElement; arc: HTMLElement; ic: HTMLElement; html: string }>();

  const resize = (): void => {
    const c = getComputedStyle(probe), r = root.getBoundingClientRect(), n = (v: string): number => Number.parseFloat(v) || 0;
    pad.resize({ width: r.width || innerWidth, height: r.height || innerHeight, size, leftHanded: left, insets: { top: n(c.paddingTop), right: n(c.paddingRight), bottom: n(c.paddingBottom), left: n(c.paddingLeft) } });
  };
  window.addEventListener('resize', resize, sig);
  // 只有触屏的设备：一上来就给控件，不等第一下
  if (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches) input.wake('touch');
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') input.wake('touch');
  }, { ...sig, capture: true });

  const at = (e: PointerEvent): [number, number] => {
    const r = root.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  root.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !pad.down(e.pointerId, ...at(e))) return;
    e.preventDefault();
    // 按钮收起来了（交互做完了）手指还在：事件要继续收得到
    root.setPointerCapture(e.pointerId);
  }, sig);
  root.addEventListener('pointermove', (e) => pad.move(e.pointerId, ...at(e)), sig);
  root.addEventListener('pointerup', (e) => pad.up(e.pointerId), sig);
  root.addEventListener('pointercancel', (e) => pad.up(e.pointerId, true), sig);
  root.addEventListener('contextmenu', (e) => e.preventDefault(), sig);
  window.addEventListener('blur', () => pad.release(), sig);
  const off = input.onDevice((d) => d !== 'touch' && pad.release());

  const put = (el: HTMLElement, x: number, y: number, w: number, h: number): void => {
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    el.style.translate = `${x - w / 2}px ${y - h / 2}px`;
  };
  return {
    get visible() {
      return !root.hidden;
    },
    configure(n) {
      size = n.size ?? size;
      left = n.leftHanded ?? left;
      resize();
    },
    update() {
      const show = input.device === 'touch';
      if (root.hidden === show) {
        root.hidden = !show;
        if (show) resize();
      }
      if (!show) return;
      const v = pad.view(), s = v.stick;
      zone.style.display = base.style.display = knob.style.display = s === null ? 'none' : '';
      if (s !== null) {
        const w = root.clientWidth, h = root.clientHeight;
        // 接手指的那一块：比实际起摇杆的范围大一点无妨，越界的 pad 自己不收
        put(zone, left ? w * 0.725 : w * 0.275, h * 0.64, w * 0.55, h * 0.72);
        put(base, s.x, s.y, s.r * 2, s.r * 2);
        put(knob, s.x + s.kx, s.y + s.ky, s.r * 0.86, s.r * 0.86);
        base.classList.toggle('tp-idle', !s.active);
        knob.classList.toggle('tp-idle', !s.active);
      }
      const seen = new Set<string>();
      for (const c of v.controls) {
        seen.add(c.id);
        let b = buttons.get(c.id);
        if (b === undefined) {
          const el = mk(`tp-b ${c.kind}`), ring = document.createElement('i'), arc = document.createElement('i'), ic = mk('tp-ic');
          arc.className = 'arc';
          el.dataset.action = c.id;
          el.append(ring, ic, arc);
          root.appendChild(el);
          buttons.set(c.id, (b = { el, ring, arc, ic, html: '' }));
        }
        const html = c.kind === 'prompt' ? c.label : (o.icon?.(c.id) ?? c.label);
        if (b.html !== html) {
          b.html = html;
          if (html.startsWith('<')) b.ic.innerHTML = html;
          else b.ic.textContent = html;
        }
        put(b.el, c.x + (c.drag?.x ?? 0) * 0.35, c.y + (c.drag?.y ?? 0) * 0.35, c.w, c.r * 2);
        b.el.classList.toggle('on', c.held);
        b.el.classList.toggle('quit', c.cancelling);
        const cd = o.cooldown?.(c.id) ?? 0, ch = c.held ? (o.charge?.(c.id) ?? 0) : 0;
        b.ring.style.background = cd > 0 ? `conic-gradient(rgba(10,8,6,.62) ${cd * 360}deg, transparent 0)` : '';
        b.arc.style.setProperty('--c', ch.toFixed(3));
        b.el.classList.toggle('full', ch >= 1);
      }
      for (const [id, b] of buttons)
        if (!seen.has(id)) {
          b.el.remove();
          buttons.delete(id);
        }
    },
    dispose() {
      ac.abort();
      off();
      pad.release();
      root.remove();
      probe.remove();
    },
  };
}
