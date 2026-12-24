// createUi：保留式的界面树。render 对账、只把变了的子树标脏；draw 只在需要时布局 / 重建实例，
// Cell 变了只原地改那几行；指针、滚轮进来做命中和手势；update 推进惯性、过渡、长按和悬停的计时。
//
// 一帧里的三条路（从便宜到贵）：
//   1. 什么都没变：draw 原样交回上一帧的清单，version 不变
//   2. 只有 Cell 变了：改对应的实例行（字形换字、条改值、图标换图），version 加一，不对账、不布局、不画小图
//   3. 结构、状态、滚动、过渡变了：重建整张实例数组（不布局，几百行也就几微秒）；树变了还要先对账、只对脏子树布局
import type {
  BarNode,
  Bind,
  BoxNode,
  CanvasNode,
  DrawList,
  Font,
  GlyphAtlasSpec,
  GlyphsNode,
  IconNode,
  ImageNode,
  Layout,
  ListNode,
  Look,
  PaintRequest,
  PointerInput,
  PressInfo,
  Rgba,
  ScrollNode,
  SpriteInfo,
  TapInfo,
  TextNode,
  TextStroke,
  Ui,
  UiNode,
  UiOptions,
  UiProbe,
  UiStats,
} from './api';
import { isCell, read } from './cell';
import * as D from './draw';
import { El, type BindSlot, type Binding } from './el';
import { edges, inFlow, isBoundary, measure, place, placeInset, sizeOf, type LayoutHost } from './layout';
import { ScrollState } from './scroll';
import { cssColor, fontCss } from './text';
import { placeTooltip } from './tooltip';

/** 虚拟列表在可视区上下各多建几行 */
export const LIST_OVERSCAN = 2;
/** 小图四周的留白（CSS 像素）：字形会略出它的步进宽度 */
const PAINT_PAD_X = 2;
const PAINT_PAD_Y = 1;
/** 移动超过它（CSS 像素）就不算点了 */
export const SLOP: Record<PointerInput['device'], number> = { mouse: 4, pen: 4, touch: 8 };
/** 进场时从下面多远滑上来（u） */
const ENTER_SLIDE = 12;
/** 一行字形的行高（字号的倍数） */
const GLYPH_LINE = 1.25;
/** 空格的步进（em） */
const SPACE_ADVANCE = 0.3;
/** 在飞的滚动区被手指按住：速度大于它（u/秒）时这一下只算"停住"，不算点 */
const CATCH_SPEED = 40;

const WHITE: Rgba = [1, 1, 1, 1];
const CLEAR: Rgba = [0, 0, 0, 0];
const NO_CHILDREN: readonly UiNode[] = [];

interface PaintEntry {
  id: number;
  refs: number;
  req: PaintRequest;
}

interface Face {
  family: string;
  weight: number;
  index: number;
  /** 每个登记字的步进（em） */
  adv: Float32Array;
  /** 等宽数字的步进（em）：十个数字里最宽的那个 */
  tab: number;
}

/** 一根指针的手势（几根手指各有一个，互不相干） */
interface Gesture {
  id: number;
  device: PointerInput['device'];
  /** CSS 像素 */
  startX: number;
  startY: number;
  downTime: number;
  mode: 'pending' | 'drag' | 'scroll' | 'none';
  tap: El | null;
  drag: El | null;
  scroll: El | null;
  tip: El | null;
  longFired: boolean;
  /** 按住的是一个还在飞的滚动区：这一下只是让它停 */
  caught: boolean;
  /** 按下的是哪个键（0 主键、2 右键、别的不触发点击） */
  button: number;
  /** 按住的那个（onPress）：抬起、取消时告诉它 */
  press: El | null;
}

/** 写 2D 画布要用的那几样（OffscreenCanvas 或 DOM 画布的上下文） */
interface TextPainter {
  font: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: string;
  shadowColor: string;
  shadowOffsetX: number;
  shadowOffsetY: number;
  shadowBlur: number;
  textBaseline: string;
  textAlign: string;
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
}

class UiImpl implements Ui, LayoutHost {
  stamp = 0;
  readonly stats: UiStats = { layouts: 0, rebuilds: 0, reconciled: 0, instances: 0, paints: 0, paintTotal: 0, patches: 0 };

  private readonly longPress: number;
  private readonly hoverDelay: number;
  private chars: string[];
  private readonly charIndex = new Map<number, number>();
  private readonly faces: Face[] = [];
  private readonly faceMap = new Map<string, Face>();
  private spec: GlyphAtlasSpec | null = null;
  private specVersion = 0;

  private W = 0;
  private H = 0;
  private scale = 1;
  private root: El | null = null;
  private tip: El | null = null;
  private tipOwner: El | null = null;
  private readonly ids = new Map<string, El>();
  private readonly bindings: Binding[] = [];
  private readonly scrolls: El[] = [];
  private readonly lists: El[] = [];
  private readonly animating: El[] = [];
  private readonly dirty: El[] = [];
  private layoutAll = true;
  private needRebuild = true;
  private listsDirty = true;
  private readonly paintQueue: El[] = [];
  /** updateLists 用的：列表外面的滚动区（从里往外），复用着不分配 */
  private readonly scrollChain: El[] = [];
  private hitForPointer = true;

  private rows = new Float32Array(256 * D.ROW_FLOATS);
  private rowCount = 0;
  private version = 0;
  private readonly paintMap = new Map<string, PaintEntry>();
  private pendingPaints: PaintRequest[] = [];
  private outPaints: PaintRequest[] = [];
  private pendingReleased: string[] = [];
  private outReleased: string[] = [];
  private readonly freeIds: number[] = [];
  private readonly zombies: PaintEntry[] = [];
  /** 上次 draw 以来改过的行（成对的 [起, 止)）；重建过就是整张 */
  private readonly dirtyRows: number[] = [];
  private dirtyAll = true;
  private drawnVersion = 0;
  private nextPaintId = 0;
  private readonly list: { version: number; instances: Float32Array; count: number; paints: PaintRequest[]; released: string[]; glyphAtlas: GlyphAtlasSpec | null; dirty: number[]; dirtyBase: number };

  private readonly acc = { layouts: 0, rebuilds: 0, reconciled: 0, patches: 0 };
  private paintTotal = 0;

  /** 进行中的手势：每根按着的指针一个 */
  private readonly gs: Gesture[] = [];
  private readonly doubleTap: number;
  /** 上一次点的是谁、什么时候、连点到第几下 */
  private lastTap: El | null = null;
  private lastTapTime = -Infinity;
  private lastTapCount = 0;
  /** 鼠标现在压着的、写了 onHover 的节点 */
  private hoverCb: El | null = null;
  private hoverEl: El | null = null;
  private hoverTip: El | null = null;
  private hoverTime = 0;
  /** 按过一下之后：指针底下这个控件的提示先不弹，等指针挪到别的带提示的控件上（或者离开再回来）才重新计时 */
  private tipMuted = false;
  /** 鼠标最后在哪（u）；触屏按下之后不算数 */
  private mouseSeen = false;
  private mouseX = 0;
  private mouseY = 0;
  /** 内容在不动的鼠标底下挪过了（滚轮）、接不接指针变了：下一次 update 重新认悬停的是谁 */
  private rehover = false;
  private time = 0;

  constructor(private readonly options: UiOptions) {
    this.longPress = options.longPress ?? 0.45;
    this.hoverDelay = options.hoverDelay ?? 0.35;
    this.doubleTap = options.doubleTap ?? 0.4;
    this.chars = [];
    for (const ch of options.glyphs) {
      const cp = ch.codePointAt(0)!;
      if (cp === 32 || this.charIndex.has(cp)) continue;
      this.charIndex.set(cp, this.chars.length);
      this.chars.push(ch);
    }
    this.list = { version: 0, instances: this.rows, count: 0, paints: this.outPaints, released: this.outReleased, glyphAtlas: null, dirty: [], dirtyBase: -1 };
  }

  // ───────────────────────── 对外 ─────────────────────────

  resize(width: number, height: number, scale: number): void {
    if (width === this.W && height === this.H && scale === this.scale) return;
    this.W = width;
    this.H = height;
    this.scale = scale;
    this.layoutAll = true;
    this.needRebuild = true;
    this.hideTip();
  }

  render(node: UiNode): void {
    const r = this.root;
    if (r !== null && r.kind === node.kind && r.key === node.key) this.reconcile(r, node);
    else {
      if (r !== null) this.destroy(r);
      this.root = this.create(node, null);
      this.layoutAll = true;
    }
    // 提示开着：按控件现在的 tooltip() 重画一遍内容
    const owner = this.tipOwner;
    if (owner !== null && this.tip !== null) {
      const fn = owner.node.tooltip;
      if (fn === undefined) this.hideTip();
      else {
        const t = fn();
        if (t.kind === this.tip.kind && t.key === this.tip.key) this.reconcile(this.tip, t);
        else {
          this.destroy(this.tip);
          this.tip = this.create(t, null);
          this.markLayout(this.tip);
        }
      }
    }
    this.listsDirty = true;
    this.needRebuild = true;
  }

  pointer(e: PointerInput): boolean {
    const s = this.scale;
    const ux = e.x / s;
    const uy = e.y / s;
    let g: Gesture | null = null;
    for (let i = 0; i < this.gs.length; i++) if (this.gs[i]!.id === e.id) g = this.gs[i]!;
    if (e.device === 'mouse') {
      this.mouseSeen = true;
      this.mouseX = ux;
      this.mouseY = uy;
    } else if (e.type === 'down') this.mouseSeen = false;
    // 正在拖 / 滚的那根指针的移动：不用命中测试（目标早定了），也不用先整理树——拖动时每次移动只是改一个数
    const tracking = e.type === 'move' && g !== null && (g.mode === 'drag' || g.mode === 'scroll');
    if (!tracking) this.flush();
    const hit = tracking ? null : this.hitTest(ux, uy, true);
    switch (e.type) {
      case 'down': {
        // 同一根指针又按了一次（另一个键）：不另起手势
        if (g !== null) return hit !== null;
        this.hideTip();
        this.tipMuted = true;
        g = { id: e.id, device: e.device, startX: e.x, startY: e.y, downTime: e.time, mode: 'pending', tap: null, drag: null, scroll: null, tip: null, longFired: false, caught: false, button: e.button ?? 0, press: null };
        this.gs.push(g);
        // 右键只认 onContext；主键认 onTap、能拖；别的键（中键）什么都不触发
        g.tap = g.button === 0 ? nearest(hit, (n) => n.node.onTap !== undefined && !n.disabled) : g.button === 2 ? nearest(hit, (n) => n.node.onContext !== undefined && !n.disabled) : null;
        g.drag = g.button === 0 ? nearest(hit, (n) => n.node.onDrag !== undefined && !n.disabled) : null;
        g.scroll = g.button === 0 ? nearest(hit, (n) => n.kind === 'scroll') : null;
        g.tip = g.button === 0 ? nearest(hit, (n) => n.node.tooltip !== undefined) : null;
        g.caught = false;
        if (g.scroll !== null) {
          const st = g.scroll.scroll!;
          if (Math.abs(st.velocity) > CATCH_SPEED) g.caught = true;
          st.velocity = 0;
        }
        g.press = g.button === 0 ? nearest(hit, (n) => n.node.onPress !== undefined && !n.disabled) : null;
        this.setPressed(g.drag ?? g.tap, true);
        if (g.press !== null) {
          this.setPressed(g.press, true);
          g.press.node.onPress!(true, { id: e.id, x: ux, y: uy });
        }
        if (e.device !== 'mouse') {
          this.setHover(null, e.time);
          // 手指没有"悬停"：按着的这一会儿算移进了它（onHover(true)），抬起算移出——"点一下出详情"的界面靠它
          this.setHoverCb(hit);
        }
        return hit !== null;
      }
      case 'move': {
        if (g === null) {
          if (e.device === 'mouse' && this.gs.length === 0) this.setHover(hit, e.time);
          return hit !== null;
        }
        const dx = e.x - g.startX;
        const dy = e.y - g.startY;
        if (g.mode === 'pending' && !g.longFired && dx * dx + dy * dy > SLOP[g.device] * SLOP[g.device]) {
          this.setPressed(g.drag ?? g.tap, false);
          // 按住的那个不看挪没挪：抬起之前一直是按下的样子
          if (g.press !== null) this.setPressed(g.press, true);
          if (g.drag !== null) {
            g.mode = 'drag';
            g.drag.node.onDrag!('start', g.startX / s, g.startY / s);
          } else if (g.scroll !== null && ((g.scroll.node as { axis?: 'x' | 'y' }).axis === 'x' ? Math.abs(dx) >= Math.abs(dy) : Math.abs(dy) >= Math.abs(dx))) {
            g.mode = 'scroll';
            const x = (g.scroll.node as { axis?: 'x' | 'y' }).axis === 'x';
            g.scroll.scroll!.beginDrag((x ? g.startX : g.startY) / s, g.downTime);
          } else g.mode = 'none';
        }
        if (g.mode === 'drag' && g.drag !== null) g.drag.node.onDrag!('move', ux, uy);
        else if (g.mode === 'scroll' && g.scroll !== null) {
          const x = (g.scroll.node as { axis?: 'x' | 'y' }).axis === 'x';
          g.scroll.scroll!.dragTo(x ? ux : uy, e.time);
          this.needRebuild = true;
          this.listsDirty = true;
        }
        return true;
      }
      case 'up':
      case 'cancel': {
        if (g === null) return hit !== null;
        const cancel = e.type === 'cancel';
        if (g.mode === 'pending') {
          const t = g.tap;
          if (!cancel && !g.longFired && !g.caught && t !== null && !t.dead && hit !== null && hit.isWithin(t)) {
            const again = this.lastTap === t && g.button === 0 && e.time - this.lastTapTime <= this.doubleTap;
            const count = again ? this.lastTapCount + 1 : 1;
            if (g.button === 0) {
              this.lastTap = t;
              this.lastTapTime = e.time;
              this.lastTapCount = count;
            }
            const info: TapInfo = { button: g.button, shift: e.shift === true, ctrl: e.ctrl === true, alt: e.alt === true, count, x: ux, y: uy };
            if (g.button === 2) t.node.onContext?.(info);
            else t.node.onTap?.(info);
          }
        } else if (g.mode === 'drag' && g.drag !== null && !g.drag.dead) g.drag.node.onDrag!(cancel ? 'cancel' : 'end', ux, uy);
        else if (g.mode === 'scroll' && g.scroll !== null && !g.scroll.dead) {
          g.scroll.scroll!.endDrag(e.time);
          this.needRebuild = true;
        }
        this.setPressed(g.drag ?? g.tap, false);
        if (g.press !== null) {
          this.setPressed(g.press, false);
          if (!g.press.dead) g.press.node.onPress?.(false, { id: e.id, x: ux, y: uy });
        }
        this.gs.splice(this.gs.indexOf(g), 1);
        if (e.device !== 'mouse') this.setHoverCb(null);
        if (e.device === 'mouse') {
          this.setHover(hit, e.time);
          // 点完了：松手时指针底下的（哪怕是这一下刚换出来的新控件）不自己弹提示，挪开再回来才弹
          this.tipMuted = true;
        }
        return true;
      }
    }
  }

  wheel(x: number, y: number, deltaY: number): boolean {
    this.flush();
    const hit = this.hitTest(x / this.scale, y / this.scale, true);
    for (let sc = nearest(hit, (n) => n.kind === 'scroll' || n.node.onWheel !== undefined); sc !== null; sc = nearest(sc.parent, (n) => n.kind === 'scroll' || n.node.onWheel !== undefined)) {
      // 自己收滚轮的节点（缩放、平移）先问；它不要再看是不是滚动区
      if (sc.node.onWheel !== undefined && !sc.disabled && sc.node.onWheel(deltaY, x / this.scale, y / this.scale)) return true;
      if (sc.scroll === null) continue;
      if (sc.scroll.wheel(deltaY / this.scale)) {
        this.needRebuild = true;
        this.listsDirty = true;
        // 滚动区里的东西挪了位置：开着的提示是它们的就收掉（提示的主人在滚动区外面，没动，留着）
        if (this.tipOwner !== null && this.tipOwner.isWithin(sc)) this.hideTip();
        this.rehover = true;
        return true;
      }
    }
    return hit !== null;
  }

  update(dt: number, time: number): boolean {
    this.time = time;
    let busy = false;
    for (const sc of this.scrolls) {
      const st = sc.scroll!;
      if (!st.moving) continue;
      if (!st.dragging) {
        const before = st.offset;
        st.step(dt);
        if (st.offset !== before) {
          this.needRebuild = true;
          this.listsDirty = true;
        }
      }
      if (st.moving) busy = true;
    }
    for (let i = this.animating.length - 1; i >= 0; i--) {
      const el = this.animating[i]!;
      if (this.stepAnimation(el, dt)) continue;
      el.animating = false;
      this.animating[i] = this.animating[this.animating.length - 1]!;
      this.animating.pop();
    }
    if (this.animating.length > 0) busy = true;
    for (let i = 0; i < this.gs.length; i++) {
      const g = this.gs[i]!;
      if (g.mode !== 'pending' || g.longFired || g.tip === null || g.tip.dead) continue;
      if (time - g.downTime >= this.longPress) {
        g.longFired = true;
        this.setPressed(g.drag ?? g.tap, false);
        this.showTip(g.tip);
      } else busy = true;
    }
    const idle = this.gs.length === 0;
    if (this.rehover) {
      this.rehover = false;
      if (this.mouseSeen && idle) {
        // 鼠标没动、内容动了：按现在的位置重新认悬停，提示从头计时
        this.flush();
        this.setHover(this.hitTest(this.mouseX, this.mouseY, true), time);
        this.hoverTime = time;
      }
    }
    const ht = this.hoverTip;
    if (ht !== null && !ht.dead && this.tipOwner !== ht && idle && !this.tipMuted) {
      if (time - this.hoverTime >= this.hoverDelay) this.showTip(ht);
      else busy = true;
    }
    return busy || this.needRebuild || this.layoutAll || this.dirty.length > 0 || this.paintQueue.length > 0;
  }

  draw(): DrawList {
    this.checkBindings();
    this.flush();
    if (this.zombies.length > 0) this.releaseZombies();
    const list = this.list;
    // 上一次交出去的小图、释放的键，引擎已经拿走了：清掉，换成这一帧攒下的
    this.outPaints.length = 0;
    this.outReleased.length = 0;
    const p = this.outPaints;
    this.outPaints = this.pendingPaints;
    this.pendingPaints = p;
    const r = this.outReleased;
    this.outReleased = this.pendingReleased;
    this.pendingReleased = r;
    list.paints = this.outPaints;
    list.released = this.outReleased;
    // 改过的行：并成至多 16 段（相隔不到 8 行的连起来），交给引擎只传这几段；dirtyBase 是上一张清单的 version
    list.dirtyBase = this.drawnVersion;
    list.dirty.length = 0;
    if (this.version !== this.drawnVersion) {
      if (this.dirtyAll) list.dirty.push(0, this.rowCount);
      else mergeRanges(this.dirtyRows, list.dirty, 8, 16);
    }
    this.dirtyRows.length = 0;
    this.dirtyAll = false;
    this.drawnVersion = this.version;
    list.version = this.version;
    list.instances = this.rows;
    list.count = this.rowCount;
    list.glyphAtlas = this.spec;
    const st = this.stats;
    const a = this.acc;
    st.layouts = a.layouts;
    st.rebuilds = a.rebuilds;
    st.reconciled = a.reconciled;
    st.patches = a.patches;
    st.instances = this.rowCount;
    st.paints = this.paintMap.size;
    st.paintTotal = this.paintTotal;
    a.layouts = a.rebuilds = a.reconciled = a.patches = 0;
    return list;
  }

  addGlyphs(chars: string): boolean {
    const added: string[] = [];
    for (const ch of chars) {
      const cp = ch.codePointAt(0)!;
      if (cp === 32 || this.charIndex.has(cp)) continue;
      this.charIndex.set(cp, this.chars.length + added.length);
      added.push(ch);
    }
    if (added.length === 0) return false;
    // 字表换一个新数组（图集的规格里引用着旧的那个：规格是一份快照）
    this.chars = [...this.chars, ...added];
    for (const f of this.faces) {
      const adv = new Float32Array(this.chars.length);
      adv.set(f.adv);
      const probe: Font = { family: f.family, weight: f.weight, size: 100 };
      for (let i = f.adv.length; i < this.chars.length; i++) {
        adv[i] = this.options.measure(this.chars[i]!, probe, Infinity, 1).width / 100;
        if (isDigit(this.chars[i]!.codePointAt(0)!)) f.tab = Math.max(f.tab, adv[i]!);
      }
      f.adv = adv;
    }
    if (this.spec !== null) this.spec = { ...this.spec, version: ++this.specVersion, chars: this.chars };
    // 每种字体占的格子数变了（第二种字体起的格子都挪了）、原来画不出的字现在有了：字形节点重新量、整张重建
    this.layoutAll = true;
    this.needRebuild = true;
    return true;
  }

  find(id: string): UiProbe | null {
    this.flush();
    const el = this.ids.get(id);
    return el === undefined ? null : this.probe(el);
  }

  probes(): UiProbe[] {
    this.flush();
    const out: UiProbe[] = [];
    for (const el of this.ids.values()) out.push(this.probe(el));
    return out;
  }

  scrollTo(id: string, offset: number): boolean {
    this.flush();
    const el = this.ids.get(id);
    if (el === undefined || el.scroll === null) return false;
    el.scroll.jump(offset);
    this.needRebuild = true;
    this.listsDirty = true;
    return true;
  }

  reveal(id: string, margin = 8): boolean {
    this.flush();
    const el = this.ids.get(id);
    if (el === undefined) return false;
    let sc: El | null = el.parent;
    while (sc !== null && sc.scroll === null) sc = sc.parent;
    if (sc === null || sc.scroll === null) return false;
    const x = (sc.node as { axis?: string }).axis === 'x';
    const a0 = x ? el.ax : el.ay;
    const a1 = a0 + (x ? el.w : el.h);
    const v0 = x ? sc.ax : sc.ay;
    const v1 = v0 + (x ? sc.w : sc.h);
    const off = sc.scroll.offset;
    let next = off;
    if (a0 < v0 + margin) next = off - (v0 + margin - a0);
    else if (a1 > v1 - margin) next = off + Math.min(a1 - (v1 - margin), a0 - (v0 + margin));
    if (next === off) return false;
    sc.scroll.jump(next);
    if (sc.scroll.offset === off) return false;
    this.needRebuild = true;
    this.listsDirty = true;
    return true;
  }

  // ───────────────────────── 对账 ─────────────────────────

  private create(node: UiNode, parent: El | null): El {
    const el = new El(node, parent);
    this.acc.reconciled++;
    if (node.id !== undefined) this.ids.set(node.id, el);
    el.hiddenStatic = node.hidden === true;
    this.bindAll(el);
    if (node.kind === 'scroll') {
      el.scroll = new ScrollState();
      this.scrolls.push(el);
    } else if (node.kind === 'list') {
      this.lists.push(el);
      el.hasList = true;
    }
    if (node.kind === 'box' || node.kind === 'scroll') {
      for (const c of node.children ?? NO_CHILDREN) {
        const k = this.create(c, el);
        el.children.push(k);
        if (k.hasList) el.hasList = true;
      }
    }
    const tr = node.transition;
    if (tr !== undefined) {
      if (el.hiddenCell) {
        // 一出生就是隐藏的（Cell）：停在"出场完了"的样子，等显示时再进场
        if ((tr.opacity ?? 0) > 0) el.fade = 0;
        if ((tr.offset ?? 0) > 0) el.slide = ENTER_SLIDE;
      } else this.startIn(el, true);
    }
    return el;
  }

  private reconcile(el: El, node: UiNode): void {
    const old = el.node;
    // 还是同一个节点对象（调用方把没变的那一块原样交回来）：整棵子树都没变，不用看。
    // 里面有虚拟列表的不跳：行是现问的（row(i)），同一个节点对象背后的数据可能变了
    if (old === node && !el.hasList) return;
    this.acc.reconciled++;
    el.node = node;
    el.lookCacheBits = -1;
    if (old.id !== node.id) {
      if (old.id !== undefined && this.ids.get(old.id) === el) this.ids.delete(old.id);
      if (node.id !== undefined) this.ids.set(node.id, el);
      el.id = node.id;
    }
    let selfLayout = !sameLayout(old.layout, node.layout);
    let contentLayout = false;
    let rebuild = !sameLook(old.look, node.look) || !sameStates(old.states, node.states) || old.disabled !== node.disabled;
    const hs = node.hidden === true;
    if (hs !== el.hiddenStatic) {
      el.hiddenStatic = hs;
      selfLayout = true;
    }
    // 接不接指针变了：画面不变，但不动的鼠标底下换了人，下一次 update 重新认
    if ((old.pointer === 'none') !== (node.pointer === 'none')) this.rehover = true;
    if (!sameBind(old.hidden, node.hidden) || !sameBind(old.offset, node.offset) || !sameBind(old.scale, node.scale) || !sameBind(old.opacity, node.opacity) || !sameBind(old.gray, node.gray)) rebuild = true;
    switch (node.kind) {
      case 'box':
        if ((old as BoxNode).clip !== node.clip) rebuild = true;
        break;
      case 'canvas':
        if ((old as CanvasNode).paint !== node.paint) {
          this.paintQueue.push(el);
          rebuild = true;
        }
        break;
      case 'text': {
        const o = old as TextNode;
        if (o.text !== node.text || !sameFont(o.font, node.font) || o.wrap !== node.wrap || o.maxLines !== node.maxLines || o.lineHeight !== node.lineHeight) contentLayout = true;
        if (!sameRgba(o.color, node.color) || o.align !== node.align || !sameStroke(o.stroke, node.stroke) || !sameTextShadow(o.shadow, node.shadow)) {
          this.paintQueue.push(el);
          rebuild = true;
        }
        break;
      }
      case 'glyphs': {
        const o = old as GlyphsNode;
        if (!sameFont(o.font, node.font) || o.reserve !== node.reserve) contentLayout = true;
        if (!sameBind(o.text, node.text) || !sameBind(o.color, node.color) || o.align !== node.align || !sameStroke(o.stroke, node.stroke)) rebuild = true;
        break;
      }
      case 'icon': {
        const o = old as IconNode;
        if (o.size !== node.size) contentLayout = true;
        if (!sameBind(o.icon, node.icon) || !sameBind(o.tint, node.tint)) rebuild = true;
        break;
      }
      case 'image': {
        const o = old as ImageNode;
        if (o.image !== node.image || o.fit !== node.fit) contentLayout = true;
        break;
      }
      case 'bar': {
        const o = old as BarNode;
        if (!sameBind(o.value, node.value) || !sameBind(o.trail, node.trail) || !sameBind(o.fill, node.fill) || !sameRgba(o.back, node.back) || o.radius !== node.radius || o.shape !== node.shape || o.sweep !== node.sweep) rebuild = true;
        break;
      }
      case 'scroll': {
        if ((old as { axis?: string }).axis !== node.axis) contentLayout = true;
        const ob = (old as ScrollNode).bar;
        const nb = node.bar;
        if (ob !== nb && (ob === undefined || nb === undefined || ob.width !== nb.width || !sameRgba(ob.color, nb.color) || !sameRgba(ob.track, nb.track))) rebuild = true;
        break;
      }
      case 'list': {
        const o = old as ListNode;
        if (o.count !== node.count || o.rowHeight !== node.rowHeight) contentLayout = true;
        this.rerenderRows(el, node);
        break;
      }
      default:
        break;
    }
    // 绑定：按新节点重绑（同一个 Cell 版本照旧，不算变）
    this.rebind(el, !sameBind(old.hidden, node.hidden));
    if (node.kind === 'box' || node.kind === 'scroll') this.reconcileChildren(el, node.children ?? NO_CHILDREN);
    if (selfLayout) this.markLayout(el.parent ?? el);
    if (contentLayout) this.markLayout(el);
    if (rebuild) this.needRebuild = true;
  }

  private reconcileChildren(el: El, nodes: readonly UiNode[]): void {
    const old = el.children;
    let changed = old.length !== nodes.length;
    let keyed: Map<string, El> | null = null;
    const unkeyed: El[] = [];
    for (const c of old) {
      if (c.key !== undefined) (keyed ??= new Map()).set(c.key, c);
      else unkeyed.push(c);
    }
    const used = new Set<El>();
    const next: El[] = [];
    let created: El[] | null = null;
    let ui = 0;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      let m: El | undefined = n.key !== undefined ? keyed?.get(n.key) : unkeyed[ui++];
      if (m !== undefined && m.kind === n.kind && !used.has(m)) this.reconcile(m, n);
      else {
        m = this.create(n, el);
        (created ??= []).push(m);
        changed = true;
      }
      used.add(m);
      if (old[i] !== m) changed = true;
      next.push(m);
    }
    for (const c of old) {
      if (!used.has(c)) {
        this.removeChild(el, c);
        changed = true;
      }
    }
    el.children = next;
    let hasList = false;
    for (const c of next) if (c.hasList) hasList = true;
    el.hasList = hasList;
    if (changed) {
      // 参与排列的孩子（先后也算）变了才要重排这个父亲。只是多了、少了、挪了脱离排列的孩子（贴边的面板、提示条、飞行的图标）：
      // 别的孩子的位置不受影响——新来的那几个各自按父亲现在的框定位就行；少了的不用排
      let flow = false;
      let i = 0;
      for (const c of old) {
        if (!inFlow(c)) continue;
        while (i < next.length && !inFlow(next[i]!)) i++;
        if (next[i] !== c) {
          flow = true;
          break;
        }
        i++;
      }
      if (!flow) for (; i < next.length; i++) if (inFlow(next[i]!)) flow = true;
      if (flow) this.markLayout(el);
      else if (created !== null) for (const c of created) if (!c.hiddenStatic && !this.dirty.includes(c)) this.dirty.push(c);
      this.needRebuild = true;
    }
  }

  /** 拿掉一个孩子：有淡出过渡的先淡出（不参与布局、不能点），淡完再删 */
  private removeChild(parent: El, c: El): void {
    if (hasTransition(c) && !c.dead) {
      this.forgetIds(c);
      c.leavingOut = true;
      (parent.leaving ??= []).push(c);
      this.startOut(c);
    } else this.destroy(c);
  }

  private forgetIds(el: El): void {
    if (el.id !== undefined && this.ids.get(el.id) === el) this.ids.delete(el.id);
    for (const c of el.children) this.forgetIds(c);
  }

  private destroy(el: El): void {
    if (el.dead) return;
    el.dead = true;
    for (const c of el.children) this.destroy(c);
    if (el.leaving !== null) for (const c of el.leaving) this.destroy(c);
    this.unbindAll(el);
    if (el.id !== undefined && this.ids.get(el.id) === el) this.ids.delete(el.id);
    this.unrefPaint(el);
    if (el.scroll !== null) removeFrom(this.scrolls, el);
    if (el.kind === 'list') removeFrom(this.lists, el);
    if (this.hoverEl === el) this.hoverEl = null;
    if (this.hoverTip === el) this.hoverTip = null;
    if (this.lastTap === el) this.lastTap = null;
    if (this.hoverCb === el) {
      this.hoverCb = null;
      el.node.onHover?.(false);
    }
    if (this.tipOwner === el) this.hideTip();
    for (let i = 0; i < this.gs.length; i++) {
      const g = this.gs[i]!;
      if (g.tap === el) g.tap = null;
      if (g.drag === el) g.drag = null;
      if (g.scroll === el) g.scroll = null;
      if (g.tip === el) g.tip = null;
      if (g.press === el) {
        // 按着的节点没了：补一次松开（不然"按住放技能"的键就一直按着）
        g.press = null;
        el.node.onPress?.(false, { id: g.id, x: g.startX / this.scale, y: g.startY / this.scale });
      }
    }
    this.needRebuild = true;
  }

  /** 从 el 往上找到尺寸不受内容影响的那一层，标脏 */
  private markLayout(el: El): void {
    let b = el;
    while (!isBoundary(b) && b.parent !== null) b = b.parent;
    if (!this.dirty.includes(b)) this.dirty.push(b);
    this.needRebuild = true;
  }

  // ───────────────────────── 绑定 ─────────────────────────

  private bindAll(el: El, initHidden = true): void {
    const n = el.node;
    this.bind(el, n.hidden, 'hidden');
    if (initHidden && isCell(n.hidden)) el.hiddenCell = n.hidden.value === true;
    this.bind(el, n.offset, 'offset');
    this.bind(el, n.scale, 'scale');
    this.bind(el, n.opacity, 'opacity');
    this.bind(el, n.gray, 'gray');
    switch (n.kind) {
      case 'glyphs':
        this.bind(el, n.text, 'glyphText');
        this.bind(el, n.color, 'glyphColor');
        break;
      case 'bar':
        this.bind(el, n.value, 'barValue');
        this.bind(el, n.trail, 'barTrail');
        this.bind(el, n.fill, 'barFill');
        break;
      case 'icon':
        this.bind(el, n.icon, 'icon');
        this.bind(el, n.tint, 'iconTint');
        break;
      default:
        break;
    }
  }

  private bind(el: El, b: Bind<unknown> | undefined, slot: BindSlot): void {
    if (!isCell(b)) return;
    const binding: Binding = { el, cell: b, version: b.version, slot, index: this.bindings.length };
    this.bindings.push(binding);
    (el.bindings ??= []).push(binding);
  }

  private unbindAll(el: El): void {
    const list = el.bindings;
    if (list === null) return;
    for (const b of list) {
      const last = this.bindings.pop()!;
      if (last !== b) {
        this.bindings[b.index] = last;
        last.index = b.index;
      }
    }
    el.bindings = null;
  }

  /** 按新节点重绑。hidden 换了一个 Cell（或者换成写死的）才重读隐藏状态：同一个 Cell 的话正在走的出场不被打断 */
  private rebind(el: El, hiddenChanged: boolean): void {
    // 同一个 Cell：旧绑定记着的版本要带到新绑定上。上一次 draw 之后改过、还没在 checkBindings 里处理的那一次
    // 不能因为中间对了一次账就丢掉（丢了的话节点就一直停在旧的显隐状态上）
    const old = hiddenChanged ? undefined : el.bindings?.find((b) => b.slot === 'hidden');
    this.unbindAll(el);
    if (hiddenChanged) {
      el.hiddenCell = false;
      el.hiding = false;
    }
    this.bindAll(el, hiddenChanged);
    if (old !== undefined) {
      const now = el.bindings?.find((b) => b.slot === 'hidden');
      if (now !== undefined && now.cell === old.cell) now.version = old.version;
    }
  }

  /** 每帧：比一下每个 Cell 的版本，变了的原地改实例行 */
  private checkBindings(): void {
    const bs = this.bindings;
    // 要重建（或者要布局）的话改行是白改：只记下版本
    const deferred = this.needRebuild || this.layoutAll || this.dirty.length > 0;
    let patched = 0;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i]!;
      const v = b.cell.version;
      if (v === b.version) continue;
      b.version = v;
      const el = b.el;
      switch (b.slot) {
        case 'hidden': {
          const h = b.cell.value === true;
          if (!hasTransition(el)) {
            if (h !== el.hiddenCell) {
              el.hiddenCell = h;
              this.needRebuild = true;
            }
          } else if (h && !el.hiddenCell && !el.hiding) {
            // 有过渡：先出场（淡出、往下滑），走完才真的隐藏
            el.hiding = true;
            this.startOut(el);
          } else if (!h && (el.hiddenCell || el.hiding)) {
            el.hiddenCell = false;
            el.hiding = false;
            this.startIn(el, false);
          }
          break;
        }
        case 'scale':
          this.needRebuild = true;
          break;
        case 'opacity':
        case 'gray':
        case 'offset':
          // 整棵子树平移 / 换不透明度：只重写这一段（不对账、不布局、不重建整张）。
          // 它在某个放大 / 缩小过的祖先里面：重写出来的行没乘过祖先的倍数，只好整张重建
          if (this.scaledAbove(el.parent)) this.needRebuild = true;
          else if (!deferred) {
            const n = this.reemit(el);
            if (n < 0) this.needRebuild = true;
            else patched += n;
          }
          break;
        case 'glyphText':
        case 'glyphColor':
          if (this.scaledAbove(el)) this.needRebuild = true;
          else if (!deferred && el.row >= 0) {
            patched += this.writeGlyphs(el);
            this.markDirty(el.row, el.row + el.rows);
          }
          break;
        case 'barValue':
        case 'barTrail':
        case 'barFill':
          if (this.scaledAbove(el)) this.needRebuild = true;
          else if (!deferred && el.row >= 0) {
            patched += this.writeBar(el);
            this.markDirty(el.row, el.row + 1);
          }
          break;
        case 'icon':
        case 'iconTint':
          if (this.scaledAbove(el)) this.needRebuild = true;
          else if (!deferred && el.row >= 0) {
            patched += this.writeIcon(el);
            this.markDirty(el.row, el.row + 1);
          }
          break;
      }
    }
    if (patched > 0) {
      this.acc.patches += patched;
      this.version++;
    }
  }

  // ───────────────────────── 布局 ─────────────────────────

  private flush(): void {
    const root = this.root;
    if (root === null) return;
    if (this.layoutAll || this.dirty.length > 0) this.runLayout();
    if (this.paintQueue.length > 0) this.processPaints();
    if (this.listsDirty) this.updateLists();
    if (this.paintQueue.length > 0) this.processPaints();
    if (this.needRebuild) this.rebuild();
  }

  private runLayout(): void {
    const root = this.root!;
    this.stamp++;
    if (this.layoutAll) {
      this.layoutAll = false;
      this.dirty.length = 0;
      this.placeRoot(root);
      this.acc.layouts++;
      if (this.tip !== null) this.layoutTip();
    } else {
      // 先排浅的：祖先排过了，子孙就不必再排
      const ds = this.dirty.slice().sort((a, b) => depth(a) - depth(b));
      this.dirty.length = 0;
      for (const b of ds) {
        if (b.dead) continue;
        let covered = false;
        for (let p = b.parent; p !== null; p = p.parent) if (ds.includes(p) && !p.dead) covered = true;
        if (covered) continue;
        const inset = b.node.layout?.inset;
        if (b === this.tip) this.layoutTip();
        else if (b === root) this.placeRoot(root);
        // 脱离排列的：框跟着内容变（没写死的那一边），按父亲现在的框重新定位
        else if (inset !== undefined && b.parent !== null && b.listIndex < 0) placeInset(this, b.parent, b, inset);
        else place(this, b, b.x, b.y, b.w, b.h);
        this.acc.layouts++;
      }
    }
    this.listsDirty = true;
    this.needRebuild = true;
  }

  /** 根放在左上角：写了宽高按它（百分比按屏幕），没写撑满屏幕 */
  private placeRoot(root: El): void {
    const sw = this.W / this.scale;
    const sh = this.H / this.scale;
    const L = root.node.layout;
    const w = sizeOf(L?.width, sw) ?? sw;
    const h = sizeOf(L?.height, sh) ?? sh;
    place(this, root, 0, 0, w, h);
  }

  measureText(el: El, availW: number): void {
    const n = el.node as TextNode;
    const wrap = n.wrap ?? true;
    const maxLines = wrap ? (n.maxLines ?? 0) : 1;
    const font = fontCss(n.font);
    // 上次按更宽的可用宽度量、最宽一行又放得进这次的宽度：断行不会变，不必再量
    if (el.tText === n.text && el.tFont === font && el.tMaxLines === maxLines && el.tLineHeight === n.lineHeight && (availW === el.tAvail || (el.tW <= availW + 1e-6 && availW <= el.tAvail))) return;
    const m = this.options.measure(n.text, n.font, Number.isFinite(availW) ? availW : Infinity, maxLines);
    el.tLineHeight = n.lineHeight;
    el.tText = n.text;
    el.tFont = font;
    el.tMaxLines = maxLines;
    el.tAvail = availW;
    el.tLines = m.lines;
    el.tW = m.width;
    // 节点自己写了行高：按它（字号的倍数）算高；小图里每行占这么高、字在行里竖着居中
    el.tH = n.lineHeight !== undefined ? Math.max(1, m.lines.length) * n.font.size * n.lineHeight : m.height;
  }

  glyphSize(el: El): { w: number; h: number } {
    const n = el.node as GlyphsNode;
    const f = this.faceOf(n.font);
    el.face = f.index;
    const text = read(n.text);
    let count = 0;
    let w = 0;
    for (let i = 0; i < text.length; i++) {
      let cp = text.charCodeAt(i);
      if (cp >= 0xd800 && cp < 0xdc00 && i + 1 < text.length) cp = ((cp - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00) + 0x10000;
      if (cp === 32) {
        w += SPACE_ADVANCE;
        continue;
      }
      const idx = this.charIndex.get(cp);
      if (idx === undefined) continue;
      w += isDigit(cp) ? f.tab : f.adv[idx]!;
      count++;
    }
    const reserve = n.reserve ?? count;
    el.glyphCap = Math.max(reserve, count);
    return { w: Math.max(w, reserve * f.tab) * n.font.size, h: n.font.size * GLYPH_LINE };
  }

  spriteSize(name: string): { w: number; h: number } | null {
    const s = this.options.sprites[name];
    if (s === undefined) return null;
    const d = s.density ?? 1;
    return { w: s.width / d, h: s.height / d };
  }

  placeListRows(el: El): void {
    const n = el.node as ListNode;
    for (const row of el.children) place(this, row, el.x, el.y + row.listIndex * n.rowHeight, el.w, n.rowHeight);
    this.listsDirty = true;
  }

  placed(el: El): void {
    if (el.kind === 'text' || el.kind === 'canvas') this.paintQueue.push(el);
    else if (el.scroll !== null) {
      const y = (el.node as { axis?: string }).axis !== 'x';
      el.scroll.setBounds(y ? el.contentH : el.contentW, y ? el.h : el.w);
    }
  }

  private layoutTip(): void {
    const tip = this.tip;
    const owner = this.tipOwner;
    if (tip === null || owner === null) return;
    const sw = this.W / this.scale;
    const sh = this.H / this.scale;
    this.stamp++;
    measure(this, tip, Math.min(sw - 16, 360), Infinity);
    const p = placeTooltip({ x: owner.ax, y: owner.ay, w: owner.w, h: owner.h }, { w: tip.mw, h: tip.mh }, { w: sw, h: sh });
    place(this, tip, p.x, p.y, tip.mw, tip.mh);
  }

  // ───────────────────────── 虚拟列表 ─────────────────────────

  private updateLists(): void {
    this.listsDirty = false;
    for (const el of this.lists) {
      if (el.dead || el.hiddenStatic) continue;
      const n = el.node as ListNode;
      // 可视的那一截：从外往里，屏幕 ∩ 每一层滚动区画出来的框（框的位置要减掉它外面那些滚动区的偏移），
      // 最后加回所有竖向滚动的偏移，换成列表的布局坐标
      const chain = this.scrollChain;
      chain.length = 0;
      for (let p = el.parent; p !== null; p = p.parent) if (p.scroll !== null) chain.push(p);
      let top = 0;
      let bottom = this.H / this.scale;
      let cum = 0;
      for (let i = chain.length - 1; i >= 0; i--) {
        const s = chain[i]!;
        const y0 = s.y - cum;
        top = Math.max(top, y0);
        bottom = Math.min(bottom, y0 + s.h);
        if ((s.node as { axis?: string }).axis !== 'x') cum += s.scroll!.offset;
      }
      top += cum;
      bottom += cum;
      const rh = n.rowHeight;
      let first = 0;
      let last = -1;
      if (n.count > 0 && rh > 0 && bottom > top) {
        first = Math.max(0, Math.floor((top - el.y) / rh) - LIST_OVERSCAN);
        last = Math.min(n.count - 1, Math.ceil((bottom - el.y) / rh) - 1 + LIST_OVERSCAN);
        if (first > last) {
          first = 0;
          last = -1;
        }
      }
      if (first === el.listFirst && last === el.listLast) continue;
      this.materialise(el, first, last);
    }
  }

  /** 让列表正好建出 first..last 这几行：已有的按键留下，没有的新建并排好，滚出去的删掉 */
  private materialise(el: El, first: number, last: number): void {
    const n = el.node as ListNode;
    const old = el.children;
    const next: El[] = [];
    for (let i = first; i <= last; i++) {
      const key = n.rowKey ? n.rowKey(i) : String(i);
      let m: El | undefined;
      for (const c of old) if (c.key === key && !c.dead) m = c;
      if (m === undefined) {
        m = this.create(n.row(i), el);
        m.key = key;
        m.listIndex = i;
        this.stamp++;
        place(this, m, el.x, el.y + i * n.rowHeight, el.w, n.rowHeight);
        this.acc.layouts++;
      } else if (m.listIndex !== i) {
        m.listIndex = i;
        this.stamp++;
        place(this, m, el.x, el.y + i * n.rowHeight, el.w, n.rowHeight);
        this.acc.layouts++;
      }
      next.push(m);
    }
    for (const c of old) if (!next.includes(c)) this.destroy(c);
    el.children = next;
    el.listFirst = first;
    el.listLast = last;
    this.needRebuild = true;
  }

  /** render 时：已经建出来的行按新的 row() 再对一遍账 */
  private rerenderRows(el: El, n: ListNode): void {
    const next: El[] = [];
    for (const c of el.children) {
      const i = c.listIndex;
      if (i >= n.count) {
        this.destroy(c);
        continue;
      }
      const node = n.row(i);
      const key = n.rowKey ? n.rowKey(i) : String(i);
      if (key === c.key && node.kind === c.kind) {
        this.reconcile(c, node);
        next.push(c);
      } else {
        this.destroy(c);
        const m = this.create(node, el);
        m.key = key;
        m.listIndex = i;
        next.push(m);
        this.markLayout(m);
      }
    }
    el.children = next;
    this.listsDirty = true;
  }

  // ───────────────────────── 小图（不常变的字） ─────────────────────────

  private processPaints(): void {
    const q = this.paintQueue;
    for (let i = 0; i < q.length; i++) {
      const el = q[i]!;
      if (!el.dead) this.updatePaint(el);
    }
    q.length = 0;
  }

  private updatePaint(el: El): void {
    if (el.kind === 'canvas') {
      this.updateCanvas(el);
      return;
    }
    const n = el.node as TextNode;
    if (el.hiddenStatic || el.tLines.length === 0 || el.tW <= 0) {
      if (el.paintKey !== null) {
        this.unrefPaint(el);
        this.needRebuild = true;
      }
      return;
    }
    const s = this.scale;
    // 描边、投影画在留白里：留白跟着加宽（不参与量字、不改布局）
    const stroke = n.stroke;
    const shadow = n.shadow;
    const sw = stroke !== undefined && stroke.width > 0 ? stroke.width * s : 0;
    const shY = shadow !== undefined ? shadow.y * s : 0;
    const shB = shadow !== undefined ? (shadow.blur ?? 0) * s : 0;
    const padX = PAINT_PAD_X + Math.ceil(sw + shB);
    const padY = PAINT_PAD_Y + Math.ceil(sw + shB + Math.abs(shY));
    const pw = Math.ceil(el.tW * s) + 2 * padX;
    const ph = Math.ceil(el.tH * s) + 2 * padY;
    const size = n.font.size * s;
    const font = fontCss(n.font, size);
    const align = n.align ?? 'start';
    const lines = el.tLines;
    const deco = stroke === undefined && shadow === undefined ? '' : `|s${sw}:${stroke?.color.join(',') ?? ''}|d${shY}:${shB}:${shadow?.color.join(',') ?? ''}`;
    const key = `${font}|${n.color.join(',')}|${align}|${pw}x${ph}|${lines.join('\n')}${deco}`;
    if (key === el.paintKey) return;
    this.unrefPaint(el);
    let entry = this.paintMap.get(key);
    if (entry === undefined) {
      const id = this.freeIds.pop() ?? this.nextPaintId++;
      const color = cssColor(n.color);
      const strokeColor = stroke !== undefined ? cssColor(stroke.color) : '';
      const shadowColor = shadow !== undefined ? cssColor(shadow.color) : '';
      const lineH = (el.tH * s) / lines.length;
      const draw = (g: unknown, w: number, _h: number, ratio: number): void => {
        const p = g as TextPainter;
        p.font = font;
        p.textBaseline = 'middle';
        p.textAlign = align === 'center' ? 'center' : align === 'end' ? 'right' : 'left';
        const x = align === 'center' ? w / 2 : align === 'end' ? w - padX : padX;
        if (shadowColor !== '') {
          // 画布的投影不吃变换矩阵：偏移、模糊按画布像素给
          p.shadowColor = shadowColor;
          p.shadowOffsetX = 0;
          p.shadowOffsetY = shY * ratio;
          p.shadowBlur = shB * ratio;
        }
        if (sw > 0) {
          // 描边是往两边描的：线宽给两倍，字再盖在上面，露出来的就是往外的 sw
          p.strokeStyle = strokeColor;
          p.lineWidth = sw * 2;
          p.lineJoin = 'round';
          for (let i = 0; i < lines.length; i++) p.strokeText(lines[i]!, x, padY + (i + 0.5) * lineH);
          // 投影只投一次（在描边上）：字本身不再带影子
          if (shadowColor !== '') p.shadowColor = 'rgba(0,0,0,0)';
        }
        p.fillStyle = color;
        for (let i = 0; i < lines.length; i++) p.fillText(lines[i]!, x, padY + (i + 0.5) * lineH);
        if (shadowColor !== '') p.shadowColor = 'rgba(0,0,0,0)';
      };
      entry = { id, refs: 0, req: { id, key, width: pw, height: ph, draw } };
      this.paintMap.set(key, entry);
      this.pendingPaints.push(entry.req);
      this.paintTotal++;
    }
    entry.refs++;
    el.paintKey = key;
    el.paintId = entry.id;
    el.paintW = pw;
    el.paintH = ph;
    el.paintPadX = padX;
    el.paintPadY = padY;
    this.needRebuild = true;
  }

  /** 自己画的一块：键 = 内容的键 + 尺寸（CSS 像素）。画的时候把坐标换成 u（调用方在 (0,0)–(w,h) u 里画） */
  private updateCanvas(el: El): void {
    const n = el.node as CanvasNode;
    const s = this.scale;
    const pw = Math.ceil(el.w * s);
    const ph = Math.ceil(el.h * s);
    if (el.hiddenStatic || pw <= 0 || ph <= 0) {
      if (el.paintKey !== null) {
        this.unrefPaint(el);
        this.needRebuild = true;
      }
      return;
    }
    const key = `canvas|${n.paint}|${pw}x${ph}|${s}`;
    if (key === el.paintKey) return;
    this.unrefPaint(el);
    let entry = this.paintMap.get(key);
    if (entry === undefined) {
      const id = this.freeIds.pop() ?? this.nextPaintId++;
      const user = n.draw;
      const uw = el.w;
      const uh = el.h;
      const draw = (g: unknown): void => {
        const c = g as { save?: () => void; restore?: () => void; scale?: (x: number, y: number) => void };
        c.save?.();
        c.scale?.(s, s);
        user(g, uw, uh);
        c.restore?.();
      };
      entry = { id, refs: 0, req: { id, key, width: pw, height: ph, draw } };
      this.paintMap.set(key, entry);
      this.pendingPaints.push(entry.req);
      this.paintTotal++;
    }
    entry.refs++;
    el.paintKey = key;
    el.paintId = entry.id;
    el.paintW = pw;
    el.paintH = ph;
    el.paintPadX = 0;
    el.paintPadY = 0;
    this.needRebuild = true;
  }

  private unrefPaint(el: El): void {
    const key = el.paintKey;
    if (key === null) return;
    el.paintKey = null;
    el.paintId = -1;
    const e = this.paintMap.get(key);
    if (e === undefined) return;
    e.refs--;
    // 没人用了也先留着，到 draw 交清单时再真的释放：同一帧里滚出去一行、滚进来一行用同一段字，
    // 照旧是同一个编号、不重画、不进 released
    if (e.refs <= 0) this.zombies.push(e);
  }

  /** draw 时：这一帧里没人再要的小图真的释放（编号收回；还没交出去的直接撤回，引擎根本不知道它） */
  private releaseZombies(): void {
    const zs = this.zombies;
    for (let i = 0; i < zs.length; i++) {
      const e = zs[i]!;
      if (e.refs > 0 || this.paintMap.get(e.req.key) !== e) continue;
      this.paintMap.delete(e.req.key);
      this.freeIds.push(e.id);
      const p = this.pendingPaints.indexOf(e.req);
      if (p >= 0) this.pendingPaints.splice(p, 1);
      else this.pendingReleased.push(e.req.key);
    }
    zs.length = 0;
  }

  // ───────────────────────── 字形 ─────────────────────────

  private faceOf(font: Font): Face {
    const weight = font.weight ?? 400;
    const key = `${weight}|${font.family}`;
    let f = this.faceMap.get(key);
    if (f !== undefined) return f;
    const adv = new Float32Array(this.chars.length);
    const probe: Font = { family: font.family, weight, size: 100 };
    let tab = 0;
    this.chars.forEach((ch, i) => {
      adv[i] = this.options.measure(ch, probe, Infinity, 1).width / 100;
      if (isDigit(ch.codePointAt(0)!)) tab = Math.max(tab, adv[i]!);
    });
    f = { family: font.family, weight, index: this.faces.length, adv, tab: tab > 0 ? tab : 0.6 };
    this.faces.push(f);
    this.faceMap.set(key, f);
    const G = D.GLYPH_GRID;
    this.spec = {
      version: ++this.specVersion,
      faces: this.faces.map((x) => ({ family: x.family, weight: x.weight })),
      chars: this.chars,
      em: G.em,
      pad: G.pad,
      cellW: G.cellW,
      cellH: G.cellH,
      baseline: G.baseline,
      columns: G.columns,
      spread: G.spread,
    };
    return f;
  }

  // ───────────────────────── 实例行 ─────────────────────────

  private rebuild(): void {
    this.needRebuild = false;
    this.dirtyAll = true;
    this.dirtyRows.length = 0;
    this.rowCount = 0;
    const N = D.NO_CLIP;
    if (this.root !== null) this.emit(this.root, 0, 0, -N, -N, N, N, 0, 1, false);
    if (this.tip !== null) this.emit(this.tip, 0, 0, -N, -N, N, N, 0, 1, false);
    this.version++;
    this.acc.rebuilds++;
  }

  private alloc(): number {
    const need = (this.rowCount + 1) * D.ROW_FLOATS;
    if (need > this.rows.length) {
      const grown = new Float32Array(this.rows.length * 2);
      grown.set(this.rows);
      this.rows = grown;
    }
    const o = this.rowCount * D.ROW_FLOATS;
    this.rowCount++;
    return o;
  }

  private emit(el: El, tx: number, ty: number, c0x: number, c0y: number, c1x: number, c1y: number, cr: number, alpha: number, gray: boolean): void {
    el.lookRow = -1;
    el.lookRows = 0;
    el.row = -1;
    el.rows = 0;
    // 记下这棵子树的行在哪一段、进来时的平移 / 不透明度：Cell 的 offset 变了只重写这一段（reemit）
    el.subStart = this.rowCount;
    el.subEnd = this.rowCount;
    el.ptx = tx;
    el.pty = ty;
    el.palpha = alpha;
    el.pgray = gray;
    el.c0x = c0x;
    el.c0y = c0y;
    el.c1x = c1x;
    el.c1y = c1y;
    el.cr = cr;
    if (el.hiddenStatic) {
      el.drawn = false;
      return;
    }
    const n = el.node;
    if (n.offset !== undefined) {
      const o = read(n.offset);
      tx += o[0];
      ty += o[1];
    }
    ty += el.slide;
    const look = this.lookOf(el);
    // 外观自己带的平移（按下去下沉）：和 offset 一样整棵子树一起挪
    el.lookDx = 0;
    el.lookDy = 0;
    if (look?.offset !== undefined) {
      tx += look.offset[0];
      ty += look.offset[1];
      el.lookDx = look.offset[0];
      el.lookDy = look.offset[1];
    }
    let a = alpha * el.fade * (look?.opacity ?? 1);
    if (n.opacity !== undefined) a *= clamp01(read(n.opacity));
    if (el.hiddenCell) a = 0;
    const g = gray || (n.gray !== undefined && read(n.gray) === true);
    el.grayBit = g ? D.KIND_GRAY : 0;
    el.ax = el.x + tx;
    el.ay = el.y + ty;
    el.c0x = c0x;
    el.c0y = c0y;
    el.c1x = c1x;
    el.c1y = c1y;
    el.cr = cr;
    el.alpha = a;
    el.drawn = a > 0.001 && el.ax < c1x && el.ax + el.w > c0x && el.ay < c1y && el.ay + el.h > c0y;
    if (a > 0.001) {
      if (look !== undefined) this.emitLook(el, look, a);
      this.emitContent(el);
    }
    let ctx = tx;
    let cty = ty;
    let n0x = c0x;
    let n0y = c0y;
    let n1x = c1x;
    let n1y = c1y;
    let ncr = cr;
    if (el.scroll !== null) {
      n0x = Math.max(c0x, el.ax);
      n0y = Math.max(c0y, el.ay);
      n1x = Math.min(c1x, el.ax + el.w);
      n1y = Math.min(c1y, el.ay + el.h);
      ncr = look?.radius ?? 0;
      if ((n as { axis?: string }).axis === 'x') ctx -= el.scroll.offset;
      else cty -= el.scroll.offset;
    } else if (n.kind === 'box' && n.clip === true) {
      n0x = Math.max(c0x, el.ax);
      n0y = Math.max(c0y, el.ay);
      n1x = Math.min(c1x, el.ax + el.w);
      n1y = Math.min(c1y, el.ay + el.h);
      ncr = look?.radius ?? 0;
    }
    if (el.leaving !== null) for (const c of el.leaving) this.emit(c, ctx, cty, n0x, n0y, n1x, n1y, ncr, a, g);
    for (const c of el.children) this.emit(c, ctx, cty, n0x, n0y, n1x, n1y, ncr, a, g);
    if (el.scroll !== null && a > 0.001) this.emitScrollBar(el, a);
    el.subEnd = this.rowCount;
    // 放大 / 缩小：这棵子树的行都写完了，统一绕这个节点的中心乘一遍（里层的先乘过了，外层再乘，自然叠起来）
    if (n.scale !== undefined) {
      const k = read(n.scale);
      if (k !== 1 && el.subEnd > el.subStart) {
        this.scaleRows(el.subStart, el.subEnd, (el.ax + el.w * 0.5) * this.scale, (el.ay + el.h * 0.5) * this.scale, Math.max(0, k));
      }
    }
  }

  /** 滚动条：内容比可视区长才画；滑块的长按可视区占内容的比例（至少 16u），位置按滚到哪 */
  private emitScrollBar(el: El, a: number): void {
    const bar = (el.node as ScrollNode).bar;
    const st = el.scroll!;
    if (bar === undefined || st.max <= 0 || st.view <= 0) return;
    const x = (el.node as ScrollNode).axis === 'x';
    const thick = bar.width ?? 6;
    const len = x ? el.w : el.h;
    const thumb = Math.min(len, Math.max(16, (len * st.view) / (st.view + st.max)));
    const at = (len - thumb) * Math.min(1, Math.max(0, st.offset / st.max));
    if (bar.track !== undefined) this.plainRect(el, x ? el.ax : el.ax + el.w - thick, x ? el.ay + el.h - thick : el.ay, x ? len : thick, x ? thick : len, bar.track, a);
    this.plainRect(el, x ? el.ax + at : el.ax + el.w - thick, x ? el.ay + el.h - thick : el.ay + at, x ? thumb : thick, x ? thick : thumb, bar.color, a);
  }

  /** 一行纯色的矩形（u）：裁剪用 el 进来时的那一个 */
  private plainRect(el: El, x: number, y: number, w: number, h: number, color: Rgba, a: number): void {
    const o = this.alloc();
    const d = this.rows;
    const s = this.scale;
    d.fill(0, o, o + D.ROW_FLOATS);
    d[o + D.RECT_X] = x * s;
    d[o + D.RECT_Y] = y * s;
    d[o + D.RECT_W] = w * s;
    d[o + D.RECT_H] = h * s;
    this.clipInto(o, el);
    d[o + D.FILL_R] = color[0];
    d[o + D.FILL_G] = color[1];
    d[o + D.FILL_B] = color[2];
    d[o + D.FILL_A] = color[3] * a;
    d[o + D.STYLE_KIND] = D.KIND_RECT + el.grayBit;
  }

  /**
   * el 自己或者它的哪个祖先现在放大 / 缩小着（倍数不是 1）：它的行是乘过倍数的，原地改行的近路走不了（改出来的没乘过），要整张重建。
   * 只看这一条链：别处有放大着的东西不碍事
   */
  private scaledAbove(el: El | null): boolean {
    for (let e = el; e !== null; e = e.parent) {
      const sc = e.node.scale;
      if (sc !== undefined && read(sc) !== 1) return true;
    }
    return false;
  }

  /** 把 [from, to) 这些行绕 (px, py)（设备像素）放大 k 倍：位置、宽高、圆角、边宽、阴影都乘；贴图坐标、字的距离场半径（图集像素）和裁剪区不动 */
  private scaleRows(from: number, to: number, px: number, py: number, k: number): void {
    const d = this.rows;
    for (let r = from; r < to; r++) {
      const o = r * D.ROW_FLOATS;
      d[o + D.RECT_X] = px + (d[o + D.RECT_X]! - px) * k;
      d[o + D.RECT_Y] = py + (d[o + D.RECT_Y]! - py) * k;
      d[o + D.RECT_W] = d[o + D.RECT_W]! * k;
      d[o + D.RECT_H] = d[o + D.RECT_H]! * k;
      d[o + D.STYLE_RADIUS] = d[o + D.STYLE_RADIUS]! * k;
      d[o + D.STYLE_BORDER] = d[o + D.STYLE_BORDER]! * k;
      d[o + D.EXTRA_BLUR] = d[o + D.EXTRA_BLUR]! * k;
      d[o + D.EXTRA_SHADOW_Y] = d[o + D.EXTRA_SHADOW_Y]! * k;
    }
  }

  /**
   * 只重写一棵子树的行（Cell 的 offset 变了）：先在数组末尾按原来的平移、裁剪、不透明度重新写一遍，
   * 行数没变就挪回原来那一段、记成脏的一段；行数变了（不会发生，保险）返回 false，调用方整张重建
   */
  private reemit(el: El): number {
    const start = el.subStart;
    const n = el.subEnd - start;
    const scratch = this.rowCount;
    this.emit(el, el.ptx, el.pty, el.c0x, el.c0y, el.c1x, el.c1y, el.cr, el.palpha, el.pgray);
    const m = this.rowCount - scratch;
    this.rowCount = scratch;
    if (m !== n) return -1;
    if (n > 0) {
      this.rows.copyWithin(start * D.ROW_FLOATS, scratch * D.ROW_FLOATS, (scratch + n) * D.ROW_FLOATS);
      shiftRows(el, start - scratch);
      this.markDirty(start, start + n);
    }
    return n;
  }

  /** 记一段改过的行 [from, to)：交清单时并成几段，引擎只传这几段 */
  private markDirty(from: number, to: number): void {
    if (this.dirtyAll || to <= from) return;
    this.dirtyRows.push(from, to);
  }

  private clipInto(o: number, el: El): void {
    const d = this.rows;
    const s = this.scale;
    d[o + D.CLIP_X0] = el.c0x * s;
    d[o + D.CLIP_Y0] = el.c0y * s;
    d[o + D.CLIP_X1] = el.c1x * s;
    d[o + D.CLIP_Y1] = el.c1y * s;
    d[o + D.STYLE_CLIP_RADIUS] = el.cr * s;
  }

  /** 清一行（不画）：种类和裁剪留着，宽高、颜色归零 */
  private blank(o: number, kind: number, el: El): void {
    this.rows.fill(0, o, o + D.ROW_FLOATS);
    this.rows[o + D.STYLE_KIND] = kind + el.grayBit;
    this.clipInto(o, el);
  }

  private emitLook(el: El, look: Look, a: number): void {
    const d = this.rows;
    const s = this.scale;
    if (look.sprite !== undefined) {
      const sp = this.options.sprites[look.sprite];
      if (sp === undefined) return;
      const tint = look.fill ?? WHITE;
      el.lookRow = this.rowCount;
      if (look.slice === undefined) {
        this.spriteRow(el, sp, el.ax, el.ay, el.w, el.h, sx(sp), sy(sp), sp.width, sp.height, tint, a);
        el.lookRows = 1;
        return;
      }
      // 九宫格：图的边（像素）按 density 换成 u，四角原样、四边沿一个方向拉、中间两个方向拉
      const [t, r, b, l] = edges(look.slice);
      const k = 1 / (sp.density ?? 1);
      const X = [el.ax, el.ax + l * k, el.ax + el.w - r * k, el.ax + el.w];
      const Y = [el.ay, el.ay + t * k, el.ay + el.h - b * k, el.ay + el.h];
      const U = [sx(sp), sx(sp) + l, sx(sp) + sp.width - r, sx(sp) + sp.width];
      const V = [sy(sp), sy(sp) + t, sy(sp) + sp.height - b, sy(sp) + sp.height];
      let rows = 0;
      for (let j = 0; j < 3; j++) {
        for (let i = 0; i < 3; i++) {
          const w = X[i + 1]! - X[i]!;
          const h = Y[j + 1]! - Y[j]!;
          if (w <= 0 || h <= 0) continue;
          this.spriteRow(el, sp, X[i]!, Y[j]!, w, h, U[i]!, V[j]!, U[i + 1]! - U[i]!, V[j + 1]! - V[j]!, tint, a);
          rows++;
        }
      }
      el.lookRows = rows;
      return;
    }
    const fill = look.fill;
    const border = look.border;
    const shadow = look.shadow;
    const grad = look.gradient;
    const ring = look.ring;
    if (fill === undefined && border === undefined && shadow === undefined && grad === undefined && ring === undefined) return;
    const o = this.alloc();
    el.lookRow = this.rowCount - 1;
    el.lookRows = 1;
    d[o + D.RECT_X] = el.ax * s;
    d[o + D.RECT_Y] = el.ay * s;
    d[o + D.RECT_W] = el.w * s;
    d[o + D.RECT_H] = el.h * s;
    this.clipInto(o, el);
    const f = fill ?? CLEAR;
    d[o + D.FILL_R] = f[0];
    d[o + D.FILL_G] = f[1];
    d[o + D.FILL_B] = f[2];
    d[o + D.FILL_A] = f[3] * a;
    // 渐变的终点色放在 UV 那一格（圆角矩形不用贴图）
    const g = grad?.color ?? CLEAR;
    d[o + D.UV_U0] = g[0];
    d[o + D.UV_V0] = g[1];
    d[o + D.UV_U1] = g[2];
    d[o + D.UV_V1] = g[3] * a;
    d[o + D.STYLE_KIND] = D.KIND_RECT + el.grayBit;
    const radius = Math.min(look.radius ?? 0, el.w / 2, el.h / 2);
    d[o + D.STYLE_RADIUS] = radius * s;
    d[o + D.STYLE_BORDER] = (border?.width ?? 0) * s;
    const bc = border?.color ?? CLEAR;
    d[o + D.BORDER_R] = bc[0];
    d[o + D.BORDER_G] = bc[1];
    d[o + D.BORDER_B] = bc[2];
    d[o + D.BORDER_A] = bc[3] * a;
    const sc = shadow?.color ?? CLEAR;
    d[o + D.SHADOW_R] = sc[0];
    d[o + D.SHADOW_G] = sc[1];
    d[o + D.SHADOW_B] = sc[2];
    d[o + D.SHADOW_A] = sc[3] * a;
    d[o + D.EXTRA_BLUR] = (shadow?.blur ?? 0) * s;
    d[o + D.EXTRA_SHADOW_Y] = (shadow?.y ?? 0) * s;
    d[o + D.EXTRA_SPREAD] = 0;
    d[o + D.EXTRA_GRADIENT] = grad === undefined ? D.GRADIENT_NONE : grad.dir === 'right' ? D.GRADIENT_RIGHT : D.GRADIENT_DOWN;
    if (ring === undefined) return;
    // 第二道描边：再写一行只有描边的圆角矩形，缩进外描边 + inset，圆角跟着缩
    const k = (border?.width ?? 0) + (ring.inset ?? 0);
    const w = el.w - 2 * k;
    const h = el.h - 2 * k;
    if (w <= 0 || h <= 0) return;
    const r = this.alloc();
    el.lookRows = 2;
    d.fill(0, r, r + D.ROW_FLOATS);
    d[r + D.RECT_X] = (el.ax + k) * s;
    d[r + D.RECT_Y] = (el.ay + k) * s;
    d[r + D.RECT_W] = w * s;
    d[r + D.RECT_H] = h * s;
    this.clipInto(r, el);
    d[r + D.STYLE_KIND] = D.KIND_RECT + el.grayBit;
    d[r + D.STYLE_RADIUS] = Math.max(0, Math.min(radius - k, w / 2, h / 2)) * s;
    d[r + D.STYLE_BORDER] = ring.width * s;
    d[r + D.BORDER_R] = ring.color[0];
    d[r + D.BORDER_G] = ring.color[1];
    d[r + D.BORDER_B] = ring.color[2];
    d[r + D.BORDER_A] = ring.color[3] * a;
  }

  /** 一行 SPRITE：目标矩形（u）、图集里的源矩形（像素） */
  private spriteRow(el: El, _sp: SpriteInfo, x: number, y: number, w: number, h: number, u: number, v: number, uw: number, vh: number, tint: Rgba, a: number): void {
    const o = this.alloc();
    this.writeSprite(o, el, x, y, w, h, u, v, uw, vh, tint, a);
  }

  private writeSprite(o: number, el: El, x: number, y: number, w: number, h: number, u: number, v: number, uw: number, vh: number, tint: Rgba, a: number): void {
    const d = this.rows;
    const s = this.scale;
    d.fill(0, o, o + D.ROW_FLOATS);
    d[o + D.RECT_X] = x * s;
    d[o + D.RECT_Y] = y * s;
    d[o + D.RECT_W] = w * s;
    d[o + D.RECT_H] = h * s;
    this.clipInto(o, el);
    d[o + D.FILL_R] = tint[0];
    d[o + D.FILL_G] = tint[1];
    d[o + D.FILL_B] = tint[2];
    d[o + D.FILL_A] = tint[3] * a;
    d[o + D.UV_U0] = u;
    d[o + D.UV_V0] = v;
    d[o + D.UV_U1] = u + uw;
    d[o + D.UV_V1] = v + vh;
    d[o + D.STYLE_KIND] = D.KIND_SPRITE + el.grayBit;
  }

  private emitContent(el: El): void {
    switch (el.kind) {
      case 'text': {
        if (el.paintId < 0) return;
        const o = this.alloc();
        el.row = this.rowCount - 1;
        el.rows = 1;
        this.writePaint(o, el);
        return;
      }
      case 'canvas': {
        if (el.paintId < 0) return;
        const o = this.alloc();
        el.row = this.rowCount - 1;
        el.rows = 1;
        const d = this.rows;
        d.fill(0, o, o + D.ROW_FLOATS);
        d[o + D.RECT_X] = el.ax * this.scale;
        d[o + D.RECT_Y] = el.ay * this.scale;
        d[o + D.RECT_W] = el.paintW;
        d[o + D.RECT_H] = el.paintH;
        this.clipInto(o, el);
        d[o + D.FILL_R] = 1;
        d[o + D.FILL_G] = 1;
        d[o + D.FILL_B] = 1;
        d[o + D.FILL_A] = el.alpha;
        d[o + D.UV_U0] = el.paintId;
        d[o + D.STYLE_KIND] = D.KIND_PAINT + el.grayBit;
        return;
      }
      case 'glyphs': {
        const n = el.glyphCap;
        if (n <= 0) return;
        el.row = this.rowCount;
        el.rows = n;
        for (let i = 0; i < n; i++) this.alloc();
        this.writeGlyphs(el);
        return;
      }
      case 'icon':
        el.row = this.rowCount;
        el.rows = 1;
        this.alloc();
        this.writeIcon(el);
        return;
      case 'image':
        el.row = this.rowCount;
        el.rows = 1;
        this.alloc();
        this.writeImage(el);
        return;
      case 'bar':
        el.row = this.rowCount;
        el.rows = 1;
        this.alloc();
        this.writeBar(el);
        return;
      default:
        return;
    }
  }

  private writePaint(o: number, el: El): void {
    const n = el.node as TextNode;
    const d = this.rows;
    const s = this.scale;
    const [pt, pr, pb, pl] = edges(n.layout?.padding);
    const cx = (el.ax + pl) * s;
    const cw = (el.w - pl - pr) * s;
    const cy = (el.ay + pt) * s;
    const ch = (el.h - pt - pb) * s;
    const tw = el.paintW - 2 * el.paintPadX;
    const th = el.paintH - 2 * el.paintPadY;
    const align = n.align ?? 'start';
    const x = align === 'center' ? cx + (cw - tw) / 2 : align === 'end' ? cx + cw - tw : cx;
    // 盒子比字高：竖着居中
    const y = cy + Math.max(0, (ch - th) / 2);
    d.fill(0, o, o + D.ROW_FLOATS);
    d[o + D.RECT_X] = x - el.paintPadX;
    d[o + D.RECT_Y] = y - el.paintPadY;
    d[o + D.RECT_W] = el.paintW;
    d[o + D.RECT_H] = el.paintH;
    this.clipInto(o, el);
    d[o + D.FILL_R] = 1;
    d[o + D.FILL_G] = 1;
    d[o + D.FILL_B] = 1;
    d[o + D.FILL_A] = el.alpha;
    d[o + D.UV_U0] = el.paintId;
    d[o + D.STYLE_KIND] = D.KIND_PAINT + el.grayBit;
  }

  /** 写一段字形（预留的每一行都写：用不到的清零）。返回写了几行 */
  private writeGlyphs(el: El): number {
    const n = el.node as GlyphsNode;
    const spec = this.spec;
    const f = this.faces[el.face];
    if (spec === null || f === undefined) return 0;
    const d = this.rows;
    const s = this.scale;
    const text = read(n.text);
    const color = read(n.color);
    const size = n.font.size;
    const k = size / spec.em;
    const [pt, pr, pb, pl] = edges(n.layout?.padding);
    const cx = el.ax + pl;
    const cw = el.w - pl - pr;
    const cy = el.ay + pt;
    const ch = el.h - pt - pb;
    // 先量一遍总宽（为了对齐）
    let total = 0;
    for (let i = 0; i < text.length; i++) {
      let cp = text.charCodeAt(i);
      if (cp >= 0xd800 && cp < 0xdc00 && i + 1 < text.length) cp = ((cp - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00) + 0x10000;
      if (cp === 32) total += SPACE_ADVANCE * size;
      else {
        const idx = this.charIndex.get(cp);
        if (idx !== undefined) total += (isDigit(cp) ? f.tab : f.adv[idx]!) * size;
      }
    }
    const align = n.align ?? 'start';
    let pen = align === 'center' ? cx + (cw - total) / 2 : align === 'end' ? cx + cw - total : cx;
    // 基线：数字的视觉中心（基线上方约 0.35 em）落在盒子中线上
    const base = cy + ch / 2 + 0.35 * size;
    const nChars = this.chars.length;
    const a = el.alpha * color[3];
    // 描边：距离场往外描（宽度在着色器里自然夹在距离场的半径以内）
    const stroke = n.stroke;
    const sw = stroke !== undefined ? stroke.width * s : 0;
    const sc = stroke?.color ?? CLEAR;
    let row = 0;
    const cap = el.rows;
    for (let i = 0; i < text.length && row < cap; i++) {
      let cp = text.charCodeAt(i);
      if (cp >= 0xd800 && cp < 0xdc00 && i + 1 < text.length) cp = ((cp - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00) + 0x10000;
      if (cp === 32) {
        pen += SPACE_ADVANCE * size;
        continue;
      }
      const idx = this.charIndex.get(cp);
      if (idx === undefined) continue;
      const adv = f.adv[idx]! * size;
      const step = isDigit(cp) ? f.tab * size : adv;
      const gx = pen + (step - adv) / 2;
      const cell = f.index * nChars + idx;
      const ux = (cell % spec.columns) * spec.cellW;
      const uy = Math.floor(cell / spec.columns) * spec.cellH;
      const o = (el.row + row) * D.ROW_FLOATS;
      d[o + D.RECT_X] = (gx - spec.pad * k) * s;
      d[o + D.RECT_Y] = (base - spec.baseline * k) * s;
      d[o + D.RECT_W] = spec.cellW * k * s;
      d[o + D.RECT_H] = spec.cellH * k * s;
      this.clipInto(o, el);
      d[o + D.FILL_R] = color[0];
      d[o + D.FILL_G] = color[1];
      d[o + D.FILL_B] = color[2];
      d[o + D.FILL_A] = a;
      d[o + D.UV_U0] = ux;
      d[o + D.UV_V0] = uy;
      d[o + D.UV_U1] = ux + spec.cellW;
      d[o + D.UV_V1] = uy + spec.cellH;
      d[o + D.STYLE_KIND] = D.KIND_GLYPH + el.grayBit;
      d[o + D.STYLE_RADIUS] = 0;
      d[o + D.STYLE_BORDER] = sw;
      d[o + D.BORDER_R] = sc[0];
      d[o + D.BORDER_G] = sc[1];
      d[o + D.BORDER_B] = sc[2];
      d[o + D.BORDER_A] = sc[3] * el.alpha;
      d[o + D.EXTRA_SPREAD] = spec.spread;
      pen += step;
      row++;
    }
    for (; row < cap; row++) this.blank((el.row + row) * D.ROW_FLOATS, D.KIND_GLYPH, el);
    return cap;
  }

  private writeBar(el: El): number {
    const n = el.node as BarNode;
    const d = this.rows;
    const s = this.scale;
    const o = el.row * D.ROW_FLOATS;
    const value = clamp01(read(n.value));
    const trail = n.trail === undefined ? value : clamp01(read(n.trail));
    const fill = read(n.fill);
    const a = el.alpha;
    d[o + D.RECT_X] = el.ax * s;
    d[o + D.RECT_Y] = el.ay * s;
    d[o + D.RECT_W] = el.w * s;
    d[o + D.RECT_H] = el.h * s;
    this.clipInto(o, el);
    d[o + D.FILL_R] = fill[0];
    d[o + D.FILL_G] = fill[1];
    d[o + D.FILL_B] = fill[2];
    d[o + D.FILL_A] = fill[3] * a;
    d[o + D.UV_U0] = value;
    d[o + D.UV_V0] = trail;
    d[o + D.UV_U1] = n.shape === 'pie' ? (n.sweep === 'ccw' ? D.BAR_PIE_CCW : D.BAR_PIE) : D.BAR_LINE;
    d[o + D.UV_V1] = 0;
    d[o + D.STYLE_KIND] = D.KIND_BAR + el.grayBit;
    d[o + D.STYLE_RADIUS] = Math.min(n.radius ?? (n.shape === 'pie' ? 0 : el.h / 2), el.h / 2, el.w / 2) * s;
    d[o + D.STYLE_BORDER] = 0;
    d[o + D.BORDER_R] = n.back[0];
    d[o + D.BORDER_G] = n.back[1];
    d[o + D.BORDER_B] = n.back[2];
    d[o + D.BORDER_A] = n.back[3] * a;
    // 拖影：当前值的颜色往白里调一半
    d[o + D.SHADOW_R] = fill[0] + (1 - fill[0]) * 0.55;
    d[o + D.SHADOW_G] = fill[1] + (1 - fill[1]) * 0.55;
    d[o + D.SHADOW_B] = fill[2] + (1 - fill[2]) * 0.55;
    d[o + D.SHADOW_A] = 0.9 * a;
    d[o + D.EXTRA_BLUR] = 0;
    d[o + D.EXTRA_SHADOW_Y] = 0;
    return 1;
  }

  private writeIcon(el: El): number {
    const n = el.node as IconNode;
    const o = el.row * D.ROW_FLOATS;
    const sp = this.options.sprites[read(n.icon)];
    if (sp === undefined) {
      this.blank(o, D.KIND_SPRITE, el);
      return 1;
    }
    // 图标是正方形的 size × size，居中在盒子里
    const x = el.ax + (el.w - n.size) / 2;
    const y = el.ay + (el.h - n.size) / 2;
    this.writeSprite(o, el, x, y, n.size, n.size, sx(sp), sy(sp), sp.width, sp.height, read(n.tint ?? WHITE), el.alpha);
    return 1;
  }

  private writeImage(el: El): void {
    const n = el.node as ImageNode;
    const o = el.row * D.ROW_FLOATS;
    const sp = this.options.sprites[n.image];
    if (sp === undefined || sp.width <= 0 || sp.height <= 0 || el.w <= 0 || el.h <= 0) {
      this.blank(o, D.KIND_SPRITE, el);
      return;
    }
    const ia = sp.width / sp.height;
    const ba = el.w / el.h;
    let x = el.ax;
    let y = el.ay;
    let w = el.w;
    let h = el.h;
    let u = sx(sp);
    let v = sy(sp);
    let uw = sp.width;
    let vh = sp.height;
    if ((n.fit ?? 'cover') === 'contain') {
      if (ia > ba) {
        h = w / ia;
        y += (el.h - h) / 2;
      } else {
        w = h * ia;
        x += (el.w - w) / 2;
      }
    } else if (ia > ba) {
      uw = sp.height * ba;
      u += (sp.width - uw) / 2;
    } else {
      vh = sp.width / ba;
      v += (sp.height - vh) / 2;
    }
    this.writeSprite(o, el, x, y, w, h, u, v, uw, vh, WHITE, el.alpha);
  }

  /** 合并过状态的外观（缓存着：状态和节点没变就是同一个对象） */
  private lookOf(el: El): Look | undefined {
    const n = el.node;
    const st = n.states;
    const dis = st?.disabled !== undefined && el.disabled;
    const bits = (el.hovered ? 1 : 0) | (el.pressed ? 2 : 0) | (dis ? 4 : 0);
    if (bits === el.lookCacheBits) return el.lookCache;
    let look = n.look;
    if (st !== undefined) {
      if (el.hovered && st.hover !== undefined) look = { ...look, ...st.hover };
      if (el.pressed && st.press !== undefined) look = { ...look, ...st.press };
      if (dis) look = { ...look, ...st.disabled };
    }
    el.lookCache = look;
    el.lookCacheBits = bits;
    return look;
  }

  // ───────────────────────── 命中、状态 ─────────────────────────

  /** 最上面、最深的那个"实心"节点（画了东西或者能操作的）。forPointer：提示框、pointer: 'none' 的不挡指针 */
  private hitTest(x: number, y: number, forPointer: boolean): El | null {
    this.hitForPointer = forPointer;
    if (!forPointer && this.tip !== null) {
      const t = this.hitEl(this.tip, x, y);
      if (t !== null) return t;
    }
    return this.root === null ? null : this.hitEl(this.root, x, y);
  }

  private hitEl(el: El, x: number, y: number): El | null {
    // 正在出场的还画着（挡得住别人的中心点），但不接指针
    // pointer: 'none' 的整棵子树也一样：指针穿过去，probe 问"看不看得见"时照样算
    if (el.hiddenStatic || el.hiddenCell || (this.hitForPointer && (el.hiding || el.node.pointer === 'none')) || el.dead || el.alpha <= 0.001) return null;
    // 孩子的裁剪矩形都在自己的里面：点在裁剪外，整棵子树都不用看
    if (x < el.c0x || x >= el.c1x || y < el.c0y || y >= el.c1y) return null;
    const cs = el.children;
    for (let i = cs.length - 1; i >= 0; i--) {
      const r = this.hitEl(cs[i]!, x, y);
      if (r !== null) return r;
    }
    // 命中按没下沉的位置算：按下去主面挪了几 u，按在上沿的手指松开时还算点在它上面
    const hx = el.ax - el.lookDx;
    const hy = el.ay - el.lookDy;
    if (x >= hx && x < hx + el.w && y >= hy && y < hy + el.h && solid(el)) return el;
    return null;
  }

  private setPressed(el: El | null, v: boolean): void {
    if (el === null || el.pressed === v) return;
    el.pressed = v;
    if (el.node.states?.press !== undefined) this.needRebuild = true;
  }

  /** 写了 onHover 的那个节点换了：旧的收一次 false、新的收一次 true */
  private setHoverCb(hit: El | null): void {
    const cb = nearest(hit, (n) => n.node.onHover !== undefined && !n.disabled);
    if (cb === this.hoverCb) return;
    const old = this.hoverCb;
    this.hoverCb = cb;
    if (old !== null && !old.dead) old.node.onHover?.(false);
    if (cb !== null) cb.node.onHover?.(true);
  }

  private setHover(hit: El | null, time: number): void {
    this.setHoverCb(hit);
    const h = nearest(
      hit,
      (n) => !n.disabled && (n.node.states?.hover !== undefined || n.node.onTap !== undefined || n.node.onContext !== undefined || n.node.tooltip !== undefined || n.node.onDrag !== undefined || n.node.onPress !== undefined),
    );
    if (h !== this.hoverEl) {
      const old = this.hoverEl;
      if (old !== null) {
        old.hovered = false;
        if (old.node.states?.hover !== undefined) this.needRebuild = true;
      }
      if (h !== null) {
        h.hovered = true;
        if (h.node.states?.hover !== undefined) this.needRebuild = true;
      }
      this.hoverEl = h;
    }
    const tip = nearest(hit, (n) => n.node.tooltip !== undefined);
    if (tip !== this.hoverTip) {
      this.hoverTip = tip;
      this.hoverTime = time;
      this.tipMuted = false;
      if (this.tipOwner !== null && this.tipOwner !== tip) this.hideTip();
    }
  }

  private showTip(owner: El): void {
    const fn = owner.node.tooltip;
    if (fn === undefined) return;
    this.hideTip();
    this.tipOwner = owner;
    this.tip = this.create(fn(), null);
    this.layoutTip();
    this.acc.layouts++;
    this.needRebuild = true;
  }

  private hideTip(): void {
    if (this.tip === null) {
      this.tipOwner = null;
      return;
    }
    const t = this.tip;
    this.tip = null;
    this.tipOwner = null;
    this.destroy(t);
    this.needRebuild = true;
  }

  private probe(el: El): UiProbe {
    const s = this.scale;
    const x0 = Math.max(el.ax, el.c0x);
    const y0 = Math.max(el.ay, el.c0y);
    const x1 = Math.min(el.ax + el.w, el.c1x);
    const y1 = Math.min(el.ay + el.h, el.c1y);
    const w = Math.max(0, x1 - x0);
    const h = Math.max(0, y1 - y0);
    const sw = this.W / s;
    const sh = this.H / s;
    let visible = el.drawn && w > 0 && h > 0 && x0 >= -0.01 && y0 >= -0.01 && x1 <= sw + 0.01 && y1 <= sh + 0.01;
    if (visible) {
      const top = this.hitTest(x0 + w / 2, y0 + h / 2, false);
      visible = top !== null && top.isWithin(el);
    }
    const p: UiProbe = { id: el.id ?? '', kind: el.kind, x: x0 * s, y: y0 * s, width: w * s, height: h * s, visible, disabled: el.disabled,
      ...(el.node.onTap !== undefined || el.node.onPress !== undefined ? { tap: true } : {}) };
    const n = el.node;
    if (n.kind === 'text') p.text = n.text;
    else if (n.kind === 'glyphs') p.text = read(n.text);
    if (el.scroll !== null) p.scroll = el.scroll.offset;
    if (el.hovered) p.hover = true;
    if (el.pressed) p.press = true;
    return p;
  }

  // ───────────────────────── 过渡 ─────────────────────────

  private animate(el: El): void {
    if (el.animating) return;
    el.animating = true;
    this.animating.push(el);
  }

  /** 进场：淡入（从现在的不透明度起）、从下面滑上来（从现在的偏移起）。fresh = 刚建出来的（从头开始） */
  private startIn(el: El, fresh: boolean): void {
    const tr = el.node.transition;
    if ((tr?.opacity ?? 0) > 0) {
      if (fresh) el.fade = 0;
      el.fadeDir = 1;
    } else el.fade = 1;
    if ((tr?.offset ?? 0) > 0) {
      el.slideFrom = fresh ? ENTER_SLIDE : el.slide;
      el.slideTo = 0;
      el.slideT = 0;
      el.slide = el.slideFrom;
    } else el.slide = 0;
    this.animate(el);
    this.needRebuild = true;
  }

  /** 出场：淡出、往下滑走（拿掉的节点走完删掉；Cell 隐藏的走完才算隐藏） */
  private startOut(el: El): void {
    const tr = el.node.transition;
    if ((tr?.opacity ?? 0) > 0) el.fadeDir = -1;
    if ((tr?.offset ?? 0) > 0) {
      el.slideFrom = el.slide;
      el.slideTo = ENTER_SLIDE;
      el.slideT = 0;
    }
    this.animate(el);
    this.needRebuild = true;
  }

  /** 推进一个节点的进出场。返回还在动 */
  private stepAnimation(el: El, dt: number): boolean {
    if (el.dead) return false;
    const tr = el.node.transition;
    let moving = false;
    if (el.fadeDir !== 0) {
      const T = Math.max(1e-3, tr?.opacity ?? 0.2);
      el.fade += (el.fadeDir * dt) / T;
      // 按方向判断走完：dt = 0 的一步（按需出帧时第一帧常见）不能把刚开始的淡入当成"淡出走完"
      if (el.fadeDir > 0 && el.fade >= 1) {
        el.fade = 1;
        el.fadeDir = 0;
      } else if (el.fadeDir < 0 && el.fade <= 0) {
        el.fade = 0;
        el.fadeDir = 0;
      } else moving = true;
    }
    if (el.slideT < 1) {
      const T = Math.max(1e-3, tr?.offset ?? 0.2);
      el.slideT = Math.min(1, el.slideT + dt / T);
      const e = 1 - Math.pow(1 - el.slideT, 3);
      el.slide = el.slideFrom + (el.slideTo - el.slideFrom) * e;
      if (el.slideT < 1) moving = true;
    }
    this.needRebuild = true;
    if (moving) return true;
    if (el.leavingOut) this.finishLeave(el);
    else if (el.hiding) {
      el.hiding = false;
      el.hiddenCell = true;
    }
    return false;
  }
  private finishLeave(el: El): void {
    const p = el.parent;
    if (p !== null && p.leaving !== null) {
      removeFrom(p.leaving, el);
      if (p.leaving.length === 0) p.leaving = null;
    }
    this.destroy(el);
  }
}

// ───────────────────────── 小工具 ─────────────────────────

function nearest(el: El | null, pred: (e: El) => boolean): El | null {
  for (let e = el; e !== null; e = e.parent) if (pred(e)) return e;
  return null;
}

/** 能挡住指针的：画了东西、或者能操作。透明的排版盒子让指针穿过去（交给世界） */
function solid(el: El): boolean {
  const n = el.node;
  if (n.onTap !== undefined || n.onDrag !== undefined || n.tooltip !== undefined || n.onContext !== undefined || n.onHover !== undefined || n.onPress !== undefined || n.onWheel !== undefined) return true;
  if (n.kind === 'box' || n.kind === 'list') {
    const l = n.look;
    return l !== undefined && (l.sprite !== undefined || (l.fill !== undefined && l.fill[3] > 0) || l.border !== undefined);
  }
  return true;
}

/** 子树里记的行号整体挪 delta（reemit 在数组末尾写完再挪回原处） */
function shiftRows(el: El, delta: number): void {
  if (el.lookRow >= 0) el.lookRow += delta;
  if (el.row >= 0) el.row += delta;
  el.subStart += delta;
  el.subEnd += delta;
  if (el.leaving !== null) for (const c of el.leaving) shiftRows(c, delta);
  for (const c of el.children) shiftRows(c, delta);
}

/** 成对的区间 [起, 止) 排序、相隔不到 gap 的合并；超过 max 段就把相隔最近的两段并起来。结果写进 out（不分配：原地插入排序） */
export function mergeRanges(pairs: readonly number[], out: number[], gap: number, max: number): void {
  for (let i = 0; i < pairs.length; i++) out.push(pairs[i]!);
  // 按起点插入排序（一帧也就几段到几十段）
  for (let i = 2; i < out.length; i += 2) {
    const f = out[i]!;
    const t = out[i + 1]!;
    let j = i - 2;
    while (j >= 0 && out[j]! > f) {
      out[j + 2] = out[j]!;
      out[j + 3] = out[j + 1]!;
      j -= 2;
    }
    out[j + 2] = f;
    out[j + 3] = t;
  }
  let w = 0;
  for (let i = 0; i < out.length; i += 2) {
    const f = out[i]!;
    const t = out[i + 1]!;
    if (w > 0 && f <= out[w - 1]! + gap) out[w - 1] = Math.max(out[w - 1]!, t);
    else {
      out[w] = f;
      out[w + 1] = t;
      w += 2;
    }
  }
  out.length = w;
  while (out.length / 2 > max) {
    let best = 0;
    let bestGap = Infinity;
    for (let i = 0; i + 3 < out.length; i += 2) {
      const g = out[i + 2]! - out[i + 1]!;
      if (g < bestGap) {
        bestGap = g;
        best = i;
      }
    }
    out[best + 1] = out[best + 3]!;
    out.splice(best + 2, 2);
  }
}
function depth(el: El): number {
  let d = 0;
  for (let e = el.parent; e !== null; e = e.parent) d++;
  return d;
}

function removeFrom<T>(arr: T[], x: T): void {
  const i = arr.indexOf(x);
  if (i >= 0) arr.splice(i, 1);
}

const isDigit = (cp: number): boolean => cp >= 48 && cp <= 57;
const hasTransition = (el: El): boolean => (el.node.transition?.opacity ?? 0) > 0 || (el.node.transition?.offset ?? 0) > 0;
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const sx = (sp: SpriteInfo): number => sp.x ?? 0;
const sy = (sp: SpriteInfo): number => sp.y ?? 0;

function sameRgba(a: Rgba | undefined, b: Rgba | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function sameEdges(a: Layout['padding'], b: Layout['padding']): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (typeof a === 'number' || typeof b === 'number') return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameLayout(a: Layout | undefined, b: Layout | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.dir !== b.dir || a.gap !== b.gap || a.align !== b.align || a.justify !== b.justify || a.width !== b.width || a.height !== b.height) return false;
  if (a.minWidth !== b.minWidth || a.maxWidth !== b.maxWidth || a.minHeight !== b.minHeight || a.maxHeight !== b.maxHeight || a.grow !== b.grow || a.shrink !== b.shrink) return false;
  if (!sameEdges(a.padding, b.padding)) return false;
  if (a.wrap !== b.wrap || a.lineGap !== b.lineGap) return false;
  const i = a.inset;
  const j = b.inset;
  if (i === j) return true;
  if (i === undefined || j === undefined) return false;
  return i.left === j.left && i.top === j.top && i.right === j.right && i.bottom === j.bottom;
}

function sameLook(a: Look | undefined, b: Look | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (!sameRgba(a.fill, b.fill) || a.radius !== b.radius || a.sprite !== b.sprite || a.opacity !== b.opacity || !sameEdges(a.slice, b.slice)) return false;
  if (a.border !== b.border && (a.border === undefined || b.border === undefined || a.border.width !== b.border.width || !sameRgba(a.border.color, b.border.color))) return false;
  if (a.shadow !== b.shadow && (a.shadow === undefined || b.shadow === undefined || a.shadow.blur !== b.shadow.blur || a.shadow.y !== b.shadow.y || !sameRgba(a.shadow.color, b.shadow.color))) return false;
  if (a.gradient !== b.gradient && (a.gradient === undefined || b.gradient === undefined || a.gradient.dir !== b.gradient.dir || !sameRgba(a.gradient.color, b.gradient.color))) return false;
  if (a.ring !== b.ring && (a.ring === undefined || b.ring === undefined || a.ring.width !== b.ring.width || a.ring.inset !== b.ring.inset || !sameRgba(a.ring.color, b.ring.color))) return false;
  if (a.offset !== b.offset && (a.offset === undefined || b.offset === undefined || a.offset[0] !== b.offset[0] || a.offset[1] !== b.offset[1])) return false;
  return true;
}

function sameStroke(a: TextStroke | undefined, b: TextStroke | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.width === b.width && sameRgba(a.color, b.color));
}

function sameTextShadow(a: TextNode['shadow'], b: TextNode['shadow']): boolean {
  return a === b || (a !== undefined && b !== undefined && a.y === b.y && a.blur === b.blur && sameRgba(a.color, b.color));
}

function sameStates(a: BoxNode['states'], b: BoxNode['states']): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return sameLook(a.hover, b.hover) && sameLook(a.press, b.press) && sameLook(a.disabled, b.disabled);
}

function sameFont(a: Font, b: Font): boolean {
  return a === b || (a.family === b.family && a.size === b.size && a.weight === b.weight);
}

/** 同一个 Cell、或者写死的同一个值（颜色数组按值比） */
function sameBind(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  return false;
}

/** 新建一个界面 */
export function createUi(options: UiOptions): Ui {
  return new UiImpl(options);
}
