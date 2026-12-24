// createInput：把三种设备的原始事件收进来，每个 tick 交出一份按动作分好的读数。纯逻辑，不碰 DOM（浏览器的事件由 dom.ts 接进来）。
//
//   const input = createInput({ move: stick({ keys: 'wasd', pad: 'left' }), fire: aimed({ … }), interact: prompt({ … }) }, { contexts: ['hunt', 'menu'] });
//   每个逻辑 tick：const f = input.tick(dt);  → f.move.x、f.fire.released、f.fire.aim、f.interact.pressed
//
// 约定：
//   1. 一次按下至少占满一个 tick，松开在后面的 tick 才报。一帧里没走 tick，按下不会丢；一帧走几个 tick，按下只报一次；
//      按下马上松开，蓄力武器也是先收到 held、下一个 tick 收到 released。
//   2. 失焦（cancelAll）、动作在新场合里无效：报 cancelled，不报 released——切出窗口不会顺手射一箭。
//   3. 换场合时还按着的键要先松开再按才算数（关菜单的那一下 A 不会变成翻滚）。推杆例外：一直推着就一直走。
//   4. prompt 类的动作只有 input.prompt(名字, 文字) 给了文字才有效；给 null 就收起来。
//   5. 读数对象是复用的：下一次 tick 会改写，要留就自己抄一份。
import type { ActionSpec, Aim, AimedState, Device, FrameOf, StickState } from './actions';
import { keyName, padName } from './glyphs';
import { isReserved } from './keys';
import { IDLE_PAD, PAD, PadReader, padStyle } from './pad';
import type { PadButton, PadFrame, PadSnapshot, PadStyle } from './pad';

export interface Glyph {
  device: Device;
  /** 印在键帽 / 按钮上的字；触屏上是空的（按钮本身就是提示） */
  text: string;
  /** 手柄：是哪个按钮（游戏想画自己的图标时用） */
  pad?: PadButton;
}
export interface Hint<K extends string = string> {
  id: K;
  label: string;
  glyph: Glyph;
  held: boolean;
}
export type StickDir = 'up' | 'down' | 'left' | 'right';
/** 一个动作现在绑着哪些键（推杆的键盘是四个方向各自的） */
export interface Binding {
  keys: readonly string[] | Readonly<Record<StickDir, readonly string[]>>;
  pad: readonly PadButton[];
}
/** 玩家改过的那些，存进 localStorage 用 */
export type SavedBindings = Record<string, { keys?: Binding['keys']; pad?: readonly string[] }>;
/** 改键的结果：成了（和谁对调了），或者被谁挡住了 */
export type RebindResult = { ok: true; swapped: string | null } | { ok: false; by: string | null };

export interface InputOptions<C extends string> {
  /** 有哪些场合。动作的 in 里只能写这里有的 */
  contexts?: readonly C[];
  start?: C;
  /** 键名换成自己的叫法：{ Space: '空格', Mouse0: '左键' } */
  names?: Readonly<Record<string, string>>;
}

/** 手柄松手时摇杆常常先回了中：这么久以内（秒）还按最后瞄的方向算 */
const AIM_GRACE = 0.22;
/** 用着手柄、触屏时，鼠标要挪过这么多像素才算"换成键鼠了" */
const MOUSE_WAKE = 24;
const WASD = { up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'] } as const;

interface Slot {
  id: string;
  /** 自己的一份：改键改的是它，游戏给的表不动 */
  spec: ActionSpec;
  /** 现在按着它的来源（'k:KeyE'、'p:A'、't:'） */
  down: Set<string>;
  /** 有一次按下还没交出去 */
  press: boolean;
  cancel: boolean;
  /** 上一个 tick 报的 held */
  on: boolean;
  /** 这一次是哪个设备按下的 */
  by: Device;
  label: string | null;
  aim: Aim;
  /** 手柄：最后一次推出来的方向、过去多久了 */
  lastDir: Aim | null;
  sinceDir: number;
  state: AimedState | StickState;
}

export interface Input<A extends Record<string, ActionSpec>, C extends string = string> {
  readonly specs: A;
  /** 走一个逻辑 tick：交出读数，并清掉这一次的按下 / 松开 */
  tick(dt: number): FrameOf<A>;
  /** 换场合 */
  use(context: C): void;
  readonly context: C | null;
  /** 现在能做这个交互：给文字；做不了了给 null */
  prompt(id: keyof A & string, label: string | null): void;
  /** 改一个按钮上的字（换了武器、换了技能） */
  setLabel(id: keyof A & string, label: string): void;
  label(id: keyof A & string): string | null;
  /** 这个动作现在能不能用（场合对、prompt 有文字） */
  available(id: keyof A & string): boolean;
  /** 玩家此刻在用什么 */
  readonly device: Device;
  readonly padStyle: PadStyle;
  /** 直接说玩家在用什么（触屏控件、设置里手动选用它） */
  wake(d: Device): void;
  /** 换设备时调（返回取消的函数） */
  onDevice(fn: (d: Device) => void): () => void;
  /** 这个动作此刻该提示哪个键；没绑返回 null */
  glyph(id: keyof A & string): Glyph | null;
  /** 有文字、现在能用的动作：画提示条用 */
  hints(): Hint<keyof A & string>[];
  /** 手柄这一帧的原始读数：菜单里给 PadPointer 用 */
  readonly pad: PadFrame;
  /** 失焦、切到后台：按着的全部取消 */
  cancelAll(): void;

  // ── 改键 ──
  binding(id: keyof A & string): Binding;
  /** 把第一个键换成 code。那个键正被同一场合的别的动作用着时两边对调；是 fixed 的动作占着、或者调完会打架，就不改 */
  rebind(id: keyof A & string, device: 'keys' | 'pad', code: string, dir?: StickDir): RebindResult;
  /** 下一次按下交给 fn（设置页里"请按一个键"），不算到动作头上；按 Esc 或返回的函数取消，fn 收到 null */
  listen(device: 'keys' | 'pad', fn: (code: string | null) => void): () => void;
  resetBindings(): void;
  /** 只含和缺省不同的 */
  saveBindings(): SavedBindings;
  /** 读回来；认不得的跳过。新版本加的按钮占了玩家早就改用的键：让给玩家。还打架就整份不用（返回 false），不会把玩家锁在外面 */
  loadBindings(saved: unknown): boolean;

  // ── 设备那一侧喂进来（dom.ts、触屏控件、测试）──
  /** 键盘、鼠标键（code；鼠标键 Mouse0–4）。返回这个键现在有没有用（决定要不要拦下浏览器的缺省动作） */
  keyDown(code: string): boolean;
  keyUp(code: string): void;
  /** 鼠标在画布上的位置（CSS 像素） */
  mouseMove(x: number, y: number): void;
  /** 每帧喂一次手柄（null = 没接） */
  feedPad(p: PadSnapshot | null, dt: number): void;
  /** 触屏的推杆、按钮 */
  touchStick(id: keyof A & string, x: number, y: number, reach?: number): void;
  touchDown(id: keyof A & string): void;
  touchUp(id: keyof A & string): void;
  touchCancel(id: keyof A & string): void;
  touchAim(id: keyof A & string, aim: Aim): void;
}

const off = (): AimedState => ({ held: false, pressed: false, released: false, cancelled: false, heldFor: 0, aim: { kind: 'auto' } });

const isPad = (b: string): b is PadButton => b in PAD;
const dirs = (k: Readonly<Record<StickDir, readonly string[]>>): Record<StickDir, string[]> => ({ up: [...k.up], down: [...k.down], left: [...k.left], right: [...k.right] });
/** 抄一份可以改的；'wasd' 展开成四个方向各自的键 */
function own(s: ActionSpec): ActionSpec {
  if (s.type === 'stick') return { ...s, ...(s.keys === undefined ? {} : { keys: dirs(s.keys === 'wasd' ? WASD : s.keys) }) };
  return { ...s, ...(s.keys === undefined ? {} : { keys: [...s.keys] }), ...(s.pad === undefined ? {} : { pad: [...s.pad] }) } as ActionSpec;
}

export function createInput<const A extends Record<string, ActionSpec>, C extends string = string>(specs: A, opts: InputOptions<C> = {}): Input<A, C> {
  type Id = keyof A & string;
  const slots = Object.entries(specs).map(([id, spec]): Slot => ({ id, spec: own(spec), down: new Set(), press: false, cancel: false, on: false, by: 'keys', label: spec.type === 'prompt' ? null : (spec.label ?? null), aim: { kind: 'auto' }, lastDir: null, sinceDir: Infinity, state: spec.type === 'stick' ? { x: 0, y: 0, reach: 0 } : off() }));
  const by = new Map(slots.map((s) => [s.id, s]));
  const get = (id: string): Slot => {
    const s = by.get(id);
    if (s === undefined) throw new Error(`没有这个动作：${id}`);
    return s;
  };
  const frame = Object.fromEntries(slots.map((s) => [s.id, s.state])) as unknown as FrameOf<A>;
  let context: C | null = opts.start ?? opts.contexts?.[0] ?? null;
  check(slots, opts.contexts);

  /** 真的按着的键（不管场合）。换场合时还按着的留在这里，再来一次按下之前不会算到新场合的动作头上 */
  const raw = new Set<string>();
  let listening: { device: 'keys' | 'pad'; fn: (code: string | null) => void } | null = null;
  const reader = new PadReader();
  let pad: PadFrame = IDLE_PAD, style: PadStyle = 'xbox', device: Device = 'keys';
  let mx = 0, my = 0, mouse = false, wake = 0;
  const touch = new Map<string, [number, number, number]>();
  const watchers = new Set<(d: Device) => void>();

  const live = (s: Slot): boolean => (s.spec.in === undefined || (context !== null && s.spec.in.includes(context))) && (s.spec.type !== 'prompt' || s.label !== null);
  const setDevice = (d: Device): void => {
    wake = 0;
    if (d === device) return;
    device = d;
    for (const f of watchers) f(d);
  };
  const press = (s: Slot, source: string, d: Device): void => {
    if (s.down.size === 0) {
      s.press = true;
      s.by = d;
      s.lastDir = null;
      s.sinceDir = Infinity;
    }
    s.down.add(source);
  };
  /** 动作失效：按着的取消，没交出去的按下作废 */
  const drop = (s: Slot): void => {
    s.down.clear();
    s.press = false;
    if (s.on) s.cancel = true;
  };
  const matches = (s: Slot, source: string): boolean => {
    if (s.spec.type === 'stick') return false;
    return source.startsWith('k:') ? (s.spec.keys?.includes(source.slice(2)) ?? false) : source.startsWith('p:') && (s.spec.pad?.includes(source.slice(2) as PadButton) ?? false);
  };
  const down = (source: string, d: Device): boolean => {
    if (raw.has(source)) return slots.some((s) => live(s) && matches(s, source));
    raw.add(source);
    let used = false;
    for (const s of slots)
      if (live(s) && matches(s, source)) {
        used = true;
        press(s, source, d);
      }
    return used;
  };
  const up = (source: string): void => {
    raw.delete(source);
    for (const s of slots) s.down.delete(source);
  };
  const stickKeys = (s: Slot): { [K in keyof typeof WASD]: readonly string[] } | null => (s.spec.type !== 'stick' || s.spec.keys === undefined ? null : s.spec.keys === 'wasd' ? WASD : s.spec.keys);

  const readStick = (s: Slot): void => {
    const st = s.state as StickState;
    let x = 0, y = 0, reach = 0;
    if (live(s) && s.spec.type === 'stick') {
      const k = stickKeys(s);
      if (k) {
        const on = (codes: readonly string[]): number => (codes.some((c) => raw.has(`k:${c}`)) ? 1 : 0);
        x += on(k.right) - on(k.left);
        y += on(k.up) - on(k.down);
      }
      if (s.spec.pad === 'left') [x, y] = [x + pad.lx, y + pad.ly];
      if (s.spec.pad === 'right') [x, y] = [x + pad.rx, y + pad.ry];
      const t = touch.get(s.id);
      if (t) [x, y] = [x + t[0], y + t[1]];
      const l = Math.hypot(x, y);
      if (l > 1) [x, y] = [x / l, y / l];
      reach = Math.max(Math.min(1, l), t?.[2] ?? 0);
    }
    st.x = x;
    st.y = y;
    st.reach = reach;
  };

  /** 此刻往哪瞄 */
  const readAim = (s: Slot, dt: number): Aim => {
    if (s.spec.type !== 'aimed') return { kind: 'auto' };
    const d = s.on || s.press ? s.by : device;
    if (d === 'touch') return s.aim;
    if (d === 'keys') return mouse ? { kind: 'point', x: mx, y: my } : { kind: 'auto' };
    const [x, y] = s.spec.padAim === 'left' ? [pad.lx, pad.ly] : [pad.rx, pad.ry], l = Math.hypot(x, y);
    if (l > 0.12) {
      s.lastDir = { kind: 'dir', x: x / l, y: y / l, amount: Math.min(1, l) };
      s.sinceDir = 0;
    } else s.sinceDir += dt;
    return s.lastDir !== null && s.sinceDir <= AIM_GRACE ? s.lastDir : { kind: 'auto' };
  };

  const step = (s: Slot, dt: number): void => {
    const st = s.state as AimedState;
    st.aim = readAim(s, dt);
    st.pressed = st.released = st.cancelled = false;
    if (s.cancel) {
      s.cancel = false;
      st.cancelled = s.on;
      s.on = false;
      st.heldFor = 0;
    } else if (s.press && s.on) {
      // 两个 tick 之间松开又按下：先把上一次收尾，这一次留到下个 tick
      st.released = true;
      s.on = false;
    } else if (s.press) {
      s.press = false;
      s.on = true;
      st.pressed = true;
      st.heldFor = 0;
    } else if (s.on && s.down.size === 0) {
      st.released = true;
      s.on = false;
    }
    st.held = s.on;
    // 松开的那一个 tick 还给出一共按了多久，之后归零
    if (s.on) st.heldFor += dt;
    else if (!st.released) st.heldFor = 0;
  };

  const glyph = (id: Id): Glyph | null => {
    const s = get(id).spec;
    if (device === 'touch') return { device, text: '' };
    if (device === 'pad') {
      const b = s.type === 'stick' ? undefined : s.pad?.[0];
      return b === undefined ? null : { device, text: padName(b, style), pad: b };
    }
    const k = s.type === 'stick' ? undefined : s.keys?.[0];
    return k === undefined ? null : { device, text: opts.names?.[k] ?? keyName(k) };
  };

  const cancelAll = (): void => {
    raw.clear();
    touch.clear();
    for (const s of slots) drop(s);
  };
  /** 等着按键时先截下来。返回 true = 这一下已经用掉 */
  const heard = (d: 'keys' | 'pad', code: string): boolean => {
    const l = listening;
    if (l === null || (l.device !== d && code !== 'Escape')) return false;
    listening = null;
    l.fn(code === 'Escape' ? null : code);
    return true;
  };
  /** 一个动作在这种设备上的几张键表（推杆的键盘有四张） */
  const lists = (s: Slot, d: 'keys' | 'pad'): string[][] => (s.spec.type === 'stick' ? (d === 'keys' ? (Object.values(s.spec.keys ?? {}) as string[][]) : []) : [(s.spec[d] ?? []) as string[]]);
  const snapshot = (): ActionSpec[] => slots.map((s) => own(s.spec));
  /** 试着改；改完打架就还原 */
  const attempt = (fn: () => void): boolean => {
    const old = snapshot();
    try {
      fn();
      check(slots, opts.contexts);
      cancelAll();
      return true;
    } catch {
      slots.forEach((s, i) => (s.spec = old[i]!));
      return false;
    }
  };

  return {
    specs,
    binding(id) {
      const s = own(get(id).spec);
      return s.type === 'stick' ? { keys: (s.keys ?? { up: [], down: [], left: [], right: [] }) as Record<StickDir, readonly string[]>, pad: [] } : { keys: s.keys ?? [], pad: s.pad ?? [] };
    },
    rebind(id, d, code, dir) {
      const s = get(id);
      if (s.spec.fixed || (d === 'pad' && (s.spec.type === 'stick' || !isPad(code)))) return { ok: false, by: id };
      if (s.spec.type === 'stick' && (dir === undefined || s.spec.keys === undefined)) return { ok: false, by: id };
      const mine = s.spec.type === 'stick' ? ((s.spec.keys as Record<StickDir, string[]>)[dir!] as string[]) : (((s.spec as { keys?: string[]; pad?: string[] })[d] ??= []) as string[]);
      const before = mine[0];
      if (before === code) return { ok: true, swapped: null };
      const meets = (o: Slot): boolean => meet(o, s);
      let swapped: string | null = null;
      for (const o of slots) {
        if (!meets(o) || !lists(o, d).some((l) => l !== mine && l.includes(code))) continue;
        if (o.spec.fixed) return { ok: false, by: o.id };
        swapped ??= o.id;
      }
      // 先只动同一场合里撞上的那几个；还打架（对方在别的场合里也用着旧键）就把两个键整套对调——对调不会产生新的冲突
      const trade = (all: boolean): boolean => attempt(() => {
        for (const o of slots) {
          if (o.spec.fixed || !(all || meets(o))) continue;
          for (const l of lists(o, d)) {
            if (l === mine) continue;
            const i = l.indexOf(code), j = all && before !== undefined ? l.indexOf(before) : -1;
            if (i >= 0 && before === undefined) l.splice(i, 1);
            else if (i >= 0) l[i] = before!;
            if (j >= 0) l[j] = code;
          }
        }
        const k = mine.indexOf(code);
        if (k > 0) mine[k] = before!;
        mine[0] = code;
      });
      const ok = trade(false) || (before !== undefined && trade(true));
      return ok ? { ok, swapped } : { ok, by: swapped };
    },
    listen(d, fn) {
      listening?.fn(null);
      const me = (listening = { device: d, fn });
      return () => {
        if (listening !== me) return;
        listening = null;
        fn(null);
      };
    },
    resetBindings() {
      for (const s of slots) s.spec = own(specs[s.id]!);
      cancelAll();
    },
    saveBindings() {
      const out: SavedBindings = {};
      for (const s of slots) {
        const a = s.spec, b = own(specs[s.id]!), e: SavedBindings[string] = {};
        if (JSON.stringify(a.keys) !== JSON.stringify(b.keys)) e.keys = a.keys as Binding['keys'];
        if (a.type !== 'stick' && b.type !== 'stick' && JSON.stringify(a.pad) !== JSON.stringify(b.pad)) e.pad = a.pad ?? [];
        if (e.keys !== undefined || e.pad !== undefined) out[s.id] = JSON.parse(JSON.stringify(e)) as SavedBindings[string];
      }
      return out;
    },
    loadBindings(saved) {
      if (typeof saved !== 'object' || saved === null) return false;
      const codes = (v: unknown): v is string[] => Array.isArray(v) && v.every((c) => typeof c === 'string');
      return attempt(() => {
        for (const s of slots) {
          s.spec = own(specs[s.id]!);
          const e = (saved as Record<string, { keys?: unknown; pad?: unknown } | undefined>)[s.id];
          if (typeof e !== 'object' || e === null || s.spec.fixed) continue;
          if (s.spec.type === 'stick') {
            const k = e.keys as Record<StickDir, unknown> | undefined;
            if (k && codes(k.up) && codes(k.down) && codes(k.left) && codes(k.right)) s.spec.keys = { up: [...k.up], down: [...k.down], left: [...k.left], right: [...k.right] };
            continue;
          }
          if (codes(e.keys)) s.spec.keys = [...e.keys];
          if (codes(e.pad)) s.spec.pad = e.pad.filter(isPad);
        }
        // 存档里没提到的动作，缺省键要是被存档里的占了就让出来（存的时候还没有这个动作）
        const said = (s: Slot): boolean => Object.hasOwn(saved, s.id) && !s.spec.fixed;
        for (const s of slots) {
          if (said(s) || s.spec.fixed || s.spec.type === 'stick') continue;
          for (const d of ['keys', 'pad'] as const) {
            const l = s.spec[d] as string[] | undefined;
            if (l) (s.spec as { keys?: string[]; pad?: string[] })[d] = l.filter((c) => !slots.some((o) => said(o) && meet(o, s) && lists(o, d).some((v) => v.includes(c))));
          }
        }
      });
    },
    get context() {
      return context;
    },
    get device() {
      return device;
    },
    get padStyle() {
      return style;
    },
    get pad() {
      return pad;
    },
    tick(dt) {
      for (const s of slots) if (s.spec.type === 'stick') readStick(s);
        else step(s, dt);
      return frame;
    },
    use(next) {
      if (next === context) return;
      if (opts.contexts !== undefined && !opts.contexts.includes(next)) throw new Error(`没有这个场合：${next}（有 ${opts.contexts.join('、')}）`);
      const was = new Map(slots.map((s) => [s, live(s)]));
      context = next;
      for (const s of slots) if (was.get(s) === true && !live(s)) drop(s);
    },
    prompt(id, label) {
      const s = get(id);
      if (s.spec.type !== 'prompt') throw new Error(`${id} 不是 prompt 类的动作`);
      if (s.label === label) return;
      s.label = label;
      if (label === null) drop(s);
    },
    setLabel(id, label) {
      const s = get(id);
      if (s.spec.type !== 'prompt') s.label = label;
    },
    label: (id) => get(id).label,
    available: (id) => live(get(id)),
    wake: setDevice,
    onDevice(fn) {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    glyph,
    hints() {
      const out: Hint<Id>[] = [];
      for (const s of slots) {
        if (s.label === null || !live(s)) continue;
        const g = glyph(s.id as Id);
        if (g !== null) out.push({ id: s.id as Id, label: s.label, glyph: g, held: s.on });
      }
      return out;
    },
    cancelAll,
    keyDown(code) {
      if (heard('keys', code)) return true;
      const src = `k:${code}`;
      const steer = slots.some((s) => live(s) && Object.values(stickKeys(s) ?? {}).some((c) => c.includes(code)));
      const used = down(src, 'keys') || steer;
      if (used) setDevice('keys');
      return used;
    },
    keyUp: (code) => up(`k:${code}`),
    mouseMove(x, y) {
      if (device !== 'keys' && mouse) {
        wake += Math.hypot(x - mx, y - my);
        if (wake > MOUSE_WAKE) setDevice('keys');
      }
      mx = x;
      my = y;
      mouse = true;
    },
    feedPad(p, dt) {
      pad = reader.read(p, dt);
      if (p?.id !== undefined) style = padStyle(p.id);
      for (const b of pad.released) up(`p:${b}`);
      for (const b of pad.pressed) if (!heard('pad', b)) down(`p:${b}`, 'pad');
      if (pad.active) setDevice('pad');
    },
    touchStick(id, x, y, reach = Math.hypot(x, y)) {
      get(id);
      if (x === 0 && y === 0) touch.delete(id);
      else touch.set(id, [x, y, reach]);
    },
    touchDown(id) {
      const s = get(id);
      setDevice('touch');
      if (!live(s)) return;
      s.aim = { kind: 'auto' };
      press(s, 't:', 'touch');
    },
    touchUp: (id) => void get(id).down.delete('t:'),
    touchCancel(id) {
      const s = get(id);
      if (!s.down.has('t:')) return;
      drop(s);
    },
    touchAim(id, aim) {
      get(id).aim = aim;
    },
  };
}

/** 两个动作有没有同时有效的场合 */
const meet = (a: Slot, b: Slot): boolean => !a.spec.in || !b.spec.in || a.spec.in.some((c) => b.spec.in!.includes(c));

/** 开局就把写错的表拦下来：场合写错、用了浏览器的键、同一个场合里一个键绑了两件事、两根触屏摇杆 */
function check(slots: readonly Slot[], contexts: readonly string[] | undefined): void {
  const seen = new Map<string, Slot[]>();
  for (const s of slots) {
    for (const c of s.spec.in ?? []) if (!contexts?.includes(c)) throw new Error(`动作 ${s.id} 写了不存在的场合：${c}`);
    const k = s.spec.type === 'stick' ? (s.spec.keys === 'wasd' ? Object.values(WASD).flat() : Object.values(s.spec.keys ?? {}).flat()) : (s.spec.keys ?? []);
    const p = s.spec.type === 'stick' ? (s.spec.pad ? [`摇杆 ${s.spec.pad}`] : []) : (s.spec.pad ?? []);
    const bad = k.find(isReserved);
    if (bad !== undefined) throw new Error(`${s.id} 不能用 ${bad}：Ctrl+W 会关掉页面，网页拦不住`);
    for (const key of [...k.map((x) => `键 ${x}`), ...p.map((x) => `手柄 ${x}`)]) {
      for (const o of seen.get(key) ?? []) if (meet(o, s)) throw new Error(`${key} 同时绑给了 ${o.id} 和 ${s.id}（在同一个场合里）`);
      seen.set(key, [...(seen.get(key) ?? []), s]);
    }
  }
  const sticks = slots.filter((s) => s.spec.type === 'stick' && s.spec.touch !== false && s.spec.pad !== 'right');
  if (sticks.length > 1) throw new Error(`触屏上只能有一根摇杆：${sticks.map((s) => s.id).join('、')}（多的写 touch: false）`);
}
