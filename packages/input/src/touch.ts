// 触屏：控件摆哪、手指的动作是什么意思。纯逻辑，不碰 DOM（手指事件由调用方喂，画由调用方画；缺省的画法在 domtouch.ts）。
//
// 摆法：左边一大块哪里落指哪里起摇杆；右下角大圆是 primary，小圆围着它从九点钟往十二点钟排（ring，按声明的先后）；
//   能做交互时在大圆上方冒出写着字的按钮（prompt）；corner 在右上角一排。只摆此刻能用的动作：换了场合、没有交互时自动收起来。
//   尺寸按短边算、有上下限，再乘玩家设的大小；左手模式整套镜像；让开刘海和底部横条（insets）。
// 手势：
//   摇杆    落指处是底盘中心；拖出去太远底盘跟着走，往回一拉马上反向
//   aimed   按下就算按着（该蓄力就蓄力）；不拖 = auto；拖过一小段 = 朝拖的方向瞄；拖出去又拖回中心松手 = 取消
//   按钮    按下、松开
import type { ActionSpec } from './actions';
import type { Input } from './input';

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export interface TouchLayoutInput {
  width: number;
  height: number;
  insets?: Insets;
  /** 玩家设的按钮大小，0.8–1.4 */
  size?: number;
  leftHanded?: boolean;
  /** 摇杆在哪儿落指都行（没有别的按钮、一只手玩的竖屏游戏）；缺省只在左边一块 */
  stick?: 'side' | 'anywhere';
}
export interface TouchControl {
  id: string;
  kind: 'primary' | 'ring' | 'prompt' | 'corner';
  /** 中心和半径（CSS 像素）；prompt 是横着的长条，w 是总宽 */
  x: number;
  y: number;
  r: number;
  w: number;
  label: string;
}
/** 游戏自己的摆法：拿到缺省排好的一份，改位置、改大小、去掉几个都行；摇杆和瞄准的范围不归它管 */
export type TouchArrange = (controls: readonly TouchControl[], box: TouchLayoutInput) => TouchControl[];
export interface TouchView {
  /** 摇杆起在哪、头在哪；没按着时 active = false，x / y 是提示玩家"摇杆在这儿"的位置 */
  stick: { active: boolean; x: number; y: number; r: number; kx: number; ky: number } | null;
  controls: readonly (TouchControl & {
    held: boolean;
    /** 正在拖着瞄：头的位置（离中心多少像素）；null = 没拖 */
    drag: { x: number; y: number } | null;
    /** 现在松手就是取消 */
    cancelling: boolean;
  })[];
}

const DEG = Math.PI / 180;
/** 小圆排在这几个角度上（0 = 三点钟、逆时针），隔 32°，相邻两个不会叠 */
const RING = [184, 152, 120, 88, 56] as const;
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));

/** 摇杆的死区、推到多少算满；拖多少像素算"在瞄" */
const STICK_DEAD = 0.16, STICK_FULL = 0.85, DRAG = 14;

interface Finger {
  id: string;
  kind: 'stick' | 'aimed' | 'button';
  ox: number;
  oy: number;
  x: number;
  y: number;
  dragged: boolean;
}

/** 右下的一簇按钮摆在哪 */
export function layoutTouch(o: TouchLayoutInput, actions: readonly { id: string; kind: TouchControl['kind']; label: string }[]): { stick: { x0: number; y0: number; x1: number; y1: number; r: number; hx: number; hy: number }; controls: TouchControl[]; aimRadius: number; cancelRadius: number } {
  const n = o.insets ?? { top: 0, right: 0, bottom: 0, left: 0 }, k = clamp(o.size ?? 1, 0.8, 1.4), short = Math.min(o.width, o.height);
  const big = clamp(short * 0.12, 40, 66) * k, small = clamp(short * 0.066, 24, 38) * k, margin = clamp(short * 0.045, 14, 28);
  // 左手模式：先按右手算，最后镜像
  const L = o.leftHanded ? n.right : n.left, R = o.leftHanded ? n.left : n.right;
  const cx = o.width - R - margin - big, cy = o.height - n.bottom - margin - big, orbit = Math.max(big + small * 1.42, (small * 2.2) / (2 * Math.sin(16 * DEG)));
  const controls: TouchControl[] = [];
  let ring = 0, corner = 0, prompts = 0;
  for (const a of actions) {
    if (a.kind === 'primary') controls.push({ ...a, x: cx, y: cy, r: big, w: big * 2 });
    else if (a.kind === 'ring') {
      const t = RING[Math.min(ring++, RING.length - 1)]! * DEG;
      controls.push({ ...a, x: cx + Math.cos(t) * orbit, y: cy - Math.sin(t) * orbit, r: small, w: small * 2 });
    } else if (a.kind === 'corner') {
      const r = Math.max(22, small * 0.85);
      controls.push({ ...a, x: o.width - R - margin - r - corner++ * r * 2.5, y: n.top + margin + r, r, w: r * 2 });
    } else {
      // 交互：在环的上面，右边对齐大圆的右边；字多就往左长
      const r = Math.max(24, small * 0.92), w = Math.max(r * 2.6, [...a.label].length * r * 0.72 + r * 1.5);
      controls.push({ ...a, x: o.width - R - margin - w / 2, y: cy - orbit - small - r - 12 - prompts++ * (r * 2 + 10), r, w });
    }
  }
  const stickR = clamp(short * 0.14, 46, 84) * k;
  let z = { x0: L, y0: n.top + (o.height - n.top) * 0.28, x1: o.width * 0.45, y1: o.height, r: stickR, hx: L + margin * 1.6 + stickR, hy: o.height - n.bottom - margin * 1.6 - stickR };
  if (o.stick === 'anywhere') z = { ...z, x0: 0, x1: o.width, y0: o.height / 3 };
  else if (o.leftHanded) z = { ...z, x0: o.width - z.x1, x1: o.width - z.x0 };
  if (o.leftHanded) {
    for (const c of controls) c.x = o.width - c.x;
    z = { ...z, hx: o.width - z.hx };
  }
  return { stick: z, controls, aimRadius: clamp(short * 0.22, 70, 150), cancelRadius: big * 0.55 };
}

export class TouchPad<A extends Record<string, ActionSpec>, C extends string = string> {
  private readonly fingers = new Map<number, Finger>();
  private readonly stickId: string | null;
  private box: TouchLayoutInput = { width: 1, height: 1 };

  constructor(
    private readonly input: Input<A, C>,
    private readonly o: { arrange?: TouchArrange } = {},
  ) {
    this.stickId = Object.entries(input.specs).find(([, s]) => s.type === 'stick' && s.touch !== false && s.pad !== 'right')?.[0] ?? null;
  }

  /** 屏幕大小、刘海、玩家的设置变了就给一次 */
  resize(o: TouchLayoutInput): void {
    this.box = o;
  }

  private layout(): ReturnType<typeof layoutTouch> {
    const list: { id: string; kind: TouchControl['kind']; label: string }[] = [];
    for (const [id, s] of Object.entries(this.input.specs)) {
      if (s.type === 'stick' || !this.input.available(id)) continue;
      const kind = s.type === 'prompt' ? 'prompt' : (s.touch ?? 'none');
      if (kind !== 'none') list.push({ id, kind, label: this.input.label(id) ?? '' });
    }
    const l = layoutTouch(this.box, list);
    return this.o.arrange ? { ...l, controls: this.o.arrange(l.controls, this.box) } : l;
  }

  /** 手指按下；落在控件或摇杆区里返回 true（调用方据此决定还要不要交给别人） */
  down(finger: number, x: number, y: number): boolean {
    const l = this.layout();
    // 手指比光标粗：圆外面再放宽一点，几个都沾上时取最近的
    let hit: TouchControl | null = null, best = 0;
    for (const c of l.controls) {
      const half = c.w / 2 - c.r, d = Math.hypot(Math.max(0, Math.abs(x - c.x) - half), y - c.y) - c.r - 8;
      if (d < best) {
        best = d;
        hit = c;
      }
    }
    if (hit !== null) {
      const s = this.input.specs[hit.id]!;
      this.fingers.set(finger, { id: hit.id, kind: s.type === 'aimed' ? 'aimed' : 'button', ox: hit.x, oy: hit.y, x, y, dragged: false });
      this.input.touchDown(hit.id);
      return true;
    }
    if (this.stickId === null || !this.input.available(this.stickId) || [...this.fingers.values()].some((f) => f.kind === 'stick')) return false;
    if (x < l.stick.x0 || x > l.stick.x1 || y < l.stick.y0 || y > l.stick.y1) return false;
    this.fingers.set(finger, { id: this.stickId, kind: 'stick', ox: x, oy: y, x, y, dragged: false });
    this.input.wake('touch');
    return true;
  }

  /** 这根手指归不归它管 */
  has(finger: number): boolean {
    return this.fingers.has(finger);
  }

  move(finger: number, x: number, y: number): void {
    const f = this.fingers.get(finger);
    if (f === undefined) return;
    const sx = f.x, sy = f.y;
    f.x = x;
    f.y = y;
    const l = this.layout();
    if (f.kind === 'stick') {
      const r = l.stick.r, d = Math.hypot(x - f.ox, y - f.oy);
      if (d > r * 1.5) {
        f.ox += ((x - f.ox) * (d - r * 1.5)) / d;
        f.oy += ((y - f.oy) * (d - r * 1.5)) / d;
      }
      const dx = x - f.ox, dy = y - f.oy, m = Math.hypot(dx, dy), a = clamp((m / r - STICK_DEAD) / (STICK_FULL - STICK_DEAD), 0, 1);
      this.input.touchStick(f.id, m > 0 ? (dx / m) * a : 0, m > 0 ? (-dy / m) * a : 0, m / r);
    } else if (f.kind === 'aimed') {
      const d = Math.hypot(x - f.ox, y - f.oy);
      // 落指处不一定在圆心：要真的拖过一段才算在瞄
      if (!f.dragged && Math.hypot(x - sx, y - sy) < DRAG && d < l.cancelRadius + DRAG) {
        f.x = sx;
        f.y = sy;
        return;
      }
      f.dragged = true;
      this.input.touchAim(f.id, d <= l.cancelRadius ? { kind: 'auto' } : { kind: 'dir', x: (x - f.ox) / d, y: -(y - f.oy) / d, amount: clamp((d - l.cancelRadius) / (l.aimRadius - l.cancelRadius), 0, 1) });
    }
  }

  /** 松手。cancelled = 系统把手指收走了（来电话、切出去） */
  up(finger: number, cancelled = false): void {
    const f = this.fingers.get(finger);
    if (f === undefined) return;
    this.fingers.delete(finger);
    if (f.kind === 'stick') this.input.touchStick(f.id, 0, 0);
    else if (cancelled || this.cancelling(f)) this.input.touchCancel(f.id);
    else this.input.touchUp(f.id);
  }

  /** 全部收走（换设备、失焦） */
  release(): void {
    for (const id of [...this.fingers.keys()]) this.up(id, true);
  }

  private cancelling(f: Finger): boolean {
    return f.kind === 'aimed' && f.dragged && Math.hypot(f.x - f.ox, f.y - f.oy) <= this.layout().cancelRadius;
  }

  /** 这一帧画什么 */
  view(): TouchView {
    const l = this.layout(), fs = [...this.fingers.values()];
    const st = fs.find((f) => f.kind === 'stick');
    let stick: TouchView['stick'] = null;
    if (this.stickId !== null && this.input.available(this.stickId)) {
      const z = l.stick;
      if (st) {
        const dx = st.x - st.ox, dy = st.y - st.oy, m = Math.hypot(dx, dy), k = m > z.r ? z.r / m : 1;
        stick = { active: true, x: st.ox, y: st.oy, r: z.r, kx: dx * k, ky: dy * k };
      } else stick = { active: false, x: z.hx, y: z.hy, r: z.r, kx: 0, ky: 0 };
    }
    return {
      stick,
      controls: l.controls.map((c) => {
        const f = fs.find((q) => q.id === c.id && q.kind !== 'stick'), d = f?.dragged ? Math.hypot(f.x - f.ox, f.y - f.oy) : 0, k = d > l.aimRadius ? l.aimRadius / d : 1;
        return { ...c, held: f !== undefined, drag: f?.dragged ? { x: (f.x - f.ox) * k, y: (f.y - f.oy) * k } : null, cancelling: f !== undefined && this.cancelling(f) };
      }),
    };
  }
}
