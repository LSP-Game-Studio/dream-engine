// 界面树的内部节点：对账之后留下来的那一份。布局结果、画到哪、实例行在哪、手势状态都挂在它身上。
import type { Cell, Look, UiNode } from './api';
import type { ScrollState } from './scroll';

/** 一个绑定：某个节点的某个字段跟着一个 Cell 走 */
export interface Binding {
  el: El;
  cell: Cell<unknown>;
  /** 上次读到的版本 */
  version: number;
  slot: BindSlot;
  /** 在 Ui 的绑定数组里的下标（删的时候和最后一个对调） */
  index: number;
}

/**
 * 绑定改了以后怎么办：
 *  glyphs / bar / icon 的几样只改它自己的实例行（patch）；hidden / offset 要重排实例（rebuild，不布局）
 */
export type BindSlot = 'glyphText' | 'glyphColor' | 'barValue' | 'barTrail' | 'barFill' | 'icon' | 'iconTint' | 'hidden' | 'offset' | 'scale' | 'opacity' | 'gray';

export class El {
  node: UiNode;
  readonly kind: UiNode['kind'];
  parent: El | null;
  children: El[] = [];
  /** 正在淡出的孩子（已经不在 children 里、不参与布局，画在 children 下面，淡完就删） */
  leaving: El[] | null = null;
  key: string | undefined;
  id: string | undefined;
  dead = false;
  /** 写死的 hidden: true：不布局、不画 */
  hiddenStatic = false;
  /** Cell 的 hidden 现在是 true：占着布局的位置、不画、不能点 */
  hiddenCell = false;

  // ── 布局结果（u，根坐标，没算滚动和平移）──
  x = 0;
  y = 0;
  w = 0;
  h = 0;
  /** 内容的范围（从自己的左上角量，含内边距）：滚动区的可滚范围由它定 */
  contentW = 0;
  contentH = 0;
  /** 布局脏了 */
  layoutDirty = true;

  // ── 量尺寸的缓存（一次布局里）──
  mStamp = -1;
  mAvailW = NaN;
  mAvailH = NaN;
  mw = 0;
  mh = 0;
  /** 弹性分配时这一轮的主轴尺寸、分配前的基础尺寸、能长到 / 让到的界限、被界限夹住了 */
  fMain = 0;
  fBase = 0;
  fLimit = 0;
  fFrozen = false;

  // ── 文字节点：量出来的行 ──
  tText: string | null = null;
  tFont = '';
  tMaxLines = 0;
  tLineHeight: number | undefined = undefined;
  tAvail = NaN;
  tLines: readonly string[] = [];
  tW = 0;
  tH = 0;
  /** 小图要不要重新对一下键 */
  paintDirty = true;
  paintKey: string | null = null;
  paintId = -1;
  /** 小图的 CSS 像素尺寸（含四周留白） */
  paintW = 0;
  paintH = 0;
  /** 小图四周的留白（CSS 像素）：描边、投影往这里画 */
  paintPadX = 0;
  paintPadY = 0;

  // ── 字形节点 ──
  /** 用的是第几种字体（字形图集里的分区） */
  face = -1;
  /** 预留了几行实例（几个字） */
  glyphCap = 0;

  // ── 画到了哪（u，算上滚动和平移）、裁剪、不透明度 ──
  ax = 0;
  ay = 0;
  c0x = 0;
  c0y = 0;
  c1x = 0;
  c1y = 0;
  cr = 0;
  alpha = 1;
  /** 外观带的平移（Look.offset，按下去下沉）：ax / ay 已经算上了，命中时减掉 */
  lookDx = 0;
  lookDy = 0;
  /** 这一次重建里画了没有（隐藏、不透明度 0 的不算） */
  drawn = false;
  /** 自己的外观行从哪一行起、几行 */
  lookRow = -1;
  lookRows = 0;
  /** 内容的实例行（文字、字形、图标、条）从哪一行起、几行 */
  row = -1;
  rows = 0;
  /** 整棵子树（含自己）的行是哪一段 [subStart, subEnd)；进来时的平移和不透明度（只重写这棵子树时用） */
  subStart = 0;
  subEnd = 0;
  ptx = 0;
  pty = 0;
  palpha = 1;
  /** 进来时祖先灰不灰；自己这一段写实例时加在种类上的那一位（0 或 KIND_GRAY） */
  pgray = false;
  grayBit = 0;

  // ── 状态 ──
  hovered = false;
  pressed = false;
  /** 合并过悬停、按下、禁用之后的外观；状态或节点变了就作废 */
  lookCache: Look | undefined = undefined;
  lookCacheBits = -1;

  bindings: Binding[] | null = null;
  scroll: ScrollState | null = null;

  // ── 虚拟列表 ──
  listFirst = 0;
  listLast = -1;
  /** 是虚拟列表的一行：第几行（-1 = 不是） */
  listIndex = -1;
  /** 这棵子树里有虚拟列表（自己是，或者哪个后代是）：对账时不能因为"节点还是同一个对象"就跳过（行要重新问一遍） */
  hasList = false;

  // ── 过渡 ──
  /** 进出场的不透明度 0–1 */
  fade = 1;
  /** 1 = 正在淡入，−1 = 正在淡出，0 = 不动（出场走没走完看 ui.ts 的 stepAnimation） */
  fadeDir = 0;
  /** 进出场时往下偏的量（u）：从 slideFrom 缓动到 slideTo，slideT 0–1（1 = 停了） */
  slide = 0;
  slideFrom = 0;
  slideTo = 0;
  slideT = 1;
  /** 已经拿掉、正在出场（走完删掉） */
  leavingOut = false;
  /** Cell 的 hidden 变成 true、正在出场（走完才真的隐藏）；这期间不能点 */
  hiding = false;
  /** 已经在 Ui 的动画列表里 */
  animating = false;

  constructor(node: UiNode, parent: El | null) {
    this.node = node;
    this.kind = node.kind;
    this.parent = parent;
    this.key = node.key;
    this.id = node.id;
  }

  /** 这个节点或者它的祖先禁用了 */
  get disabled(): boolean {
    for (let e: El | null = this; e !== null; e = e.parent) if (e.node.disabled) return true;
    return false;
  }

  /** a 是不是自己或者自己的祖先 */
  isWithin(a: El): boolean {
    for (let e: El | null = this; e !== null; e = e.parent) if (e === a) return true;
    return false;
  }
}
