// 布局：弹性盒的一个子集（横排可以换行：Layout.wrap；主轴上 grow / shrink / justify，交叉轴上 align；百分比、最小最大、内边距、间距、inset 脱离排列）。
// 两步：measure 量"按内容要多大"（给定可用宽度，文字按它断行），place 定下位置和尺寸再排孩子。
// 只对脏了的子树做：调用方（ui.ts）找到"尺寸不受内容影响"的那一层（宽高都写死的节点、列表的一行、根）从那里重排。
import type { Edges, Layout, Size } from './api';
import type { El } from './el';

const EMPTY: Layout = {};

export interface LayoutHost {
  /** 这一次布局的戳：量尺寸的缓存按它作废 */
  stamp: number;
  /** 量文字：结果存在 el.tW / tH / tLines 里 */
  measureText(el: El, availW: number): void;
  /** glyphs 节点的尺寸（u） */
  glyphSize(el: El): { w: number; h: number };
  /** 图集里一张图的尺寸（u） */
  spriteSize(name: string): { w: number; h: number } | null;
  /** 排虚拟列表已经建出来的那几行 */
  placeListRows(el: El): void;
  /** 一个节点定下来了（文字要对一下小图的键、滚动区要更新范围） */
  placed(el: El): void;
}

/** 内边距 → [上, 右, 下, 左] */
export function edges(e: Edges | undefined): readonly [number, number, number, number] {
  if (e === undefined) return ZERO4;
  if (typeof e === 'number') return [e, e, e, e];
  if (e.length === 2) return [e[0], e[1], e[0], e[1]];
  return e as readonly [number, number, number, number];
}
const ZERO4 = [0, 0, 0, 0] as const;

/** 尺寸写法 → u；auto（或百分比但基准未知）→ null */
export function sizeOf(s: Size | undefined, base: number): number | null {
  if (s === undefined || s === 'auto') return null;
  if (typeof s === 'number') return s;
  if (!Number.isFinite(base)) return null;
  return (base * parseFloat(s)) / 100;
}

function clamp(v: number, lo: number | undefined, hi: number | undefined): number {
  let x = v;
  if (hi !== undefined && x > hi) x = hi;
  if (lo !== undefined && x < lo) x = lo;
  return x < 0 ? 0 : x;
}

const layoutOf = (el: El): Layout => el.node.layout ?? EMPTY;
export const inFlow = (c: El): boolean => !c.hiddenStatic && layoutOf(c).inset === undefined;

/** 量 el 按内容要多大（u），可用宽高给定；结果存在 el.mw / mh */
export function measure(host: LayoutHost, el: El, availW: number, availH: number): void {
  if (el.mStamp === host.stamp && el.mAvailW === availW && el.mAvailH === availH) return;
  const L = layoutOf(el);
  const [pt, pr, pb, pl] = edges(L.padding);
  let w = sizeOf(L.width, availW);
  let h = sizeOf(L.height, availH);
  if (w !== null) w = clamp(w, L.minWidth, L.maxWidth);
  if (w === null || h === null) {
    let innerW = (w ?? (L.maxWidth !== undefined ? Math.min(availW, L.maxWidth) : availW)) - pl - pr;
    if (innerW < 0) innerW = 0;
    const innerH = h === null ? Infinity : Math.max(0, h - pt - pb);
    const c = contentSize(host, el, innerW, innerH);
    if (w === null) w = c.w + pl + pr;
    if (h === null) h = c.h + pt + pb;
  }
  el.mw = clamp(w, L.minWidth, L.maxWidth);
  el.mh = clamp(h, L.minHeight, L.maxHeight);
  el.mStamp = host.stamp;
  el.mAvailW = availW;
  el.mAvailH = availH;
}

/** 内容区要多大：叶子按各自的内容；容器按孩子 */
function contentSize(host: LayoutHost, el: El, innerW: number, innerH: number): { w: number; h: number } {
  const n = el.node;
  switch (n.kind) {
    case 'text':
      host.measureText(el, innerW);
      return { w: el.tW, h: el.tH };
    case 'glyphs':
      return host.glyphSize(el);
    case 'icon':
      return { w: n.size, h: n.size };
    case 'image':
      return host.spriteSize(n.image) ?? { w: 0, h: 0 };
    case 'bar':
      return { w: 0, h: 8 };
    case 'list':
      // 列表没有自己的宽（靠父亲撑开）：按可用宽报的话，它会把"最少要多宽"撑成整行，旁边的导航被挤扁
      return { w: 0, h: n.count * n.rowHeight };
    default: {
      const L = layoutOf(el);
      const row = L.dir === 'row';
      const gap = L.gap ?? 0;
      if (row && L.wrap === true) return wrapLines(host, el, innerW, innerH, gap, L.lineGap ?? gap, null);
      let main = 0;
      let cross = 0;
      let count = 0;
      for (const c of el.children) {
        if (!inFlow(c)) continue;
        if (row) measure(host, c, innerW, innerH);
        else measure(host, c, innerW, Infinity);
        main += row ? c.mw : c.mh;
        cross = Math.max(cross, row ? c.mh : c.mw);
        count++;
      }
      if (count > 1) main += gap * (count - 1);
      // 横排放不下：孩子会被挤窄（shrink），挤窄了的字要多换几行——按挤窄之后的宽度再量一次高，
      // 不然这一排只留了一行的高，多出来的那几行压在下一排上。沿滚动轴的滚动区不挤，不用管
      if (row && Number.isFinite(innerW) && main > innerW + 1e-6 && !(n.kind === 'scroll' && (n.axis ?? 'y') === 'x')) {
        resolveMain(host, el, true, innerW, innerW, innerH, L.align ?? 'stretch', gap);
        cross = 0;
        for (const c of el.children) {
          if (!inFlow(c)) continue;
          const cl = layoutOf(c);
          const spec = sizeOf(cl.height, innerH);
          if (spec !== null) cross = Math.max(cross, clamp(spec, cl.minHeight, cl.maxHeight));
          else {
            measure(host, c, c.fMain, innerH);
            cross = Math.max(cross, c.mh);
          }
        }
      }
      return row ? { w: main, h: cross } : { w: cross, h: main };
    }
  }
}

/** 定下 el 的位置和尺寸，再排它的孩子 */
export function place(host: LayoutHost, el: El, x: number, y: number, w: number, h: number): void {
  el.x = x;
  el.y = y;
  el.w = w;
  el.h = h;
  el.layoutDirty = false;
  const n = el.node;
  if (n.kind === 'text') {
    const [, pr, , pl] = edges(layoutOf(el).padding);
    host.measureText(el, Math.max(0, w - pl - pr));
  } else if (n.kind === 'glyphs') {
    // 尺寸写死、没量过的也要定下字体分区和预留几个字
    host.glyphSize(el);
  } else if (n.kind === 'list') {
    el.contentW = w;
    el.contentH = n.count * n.rowHeight;
    host.placeListRows(el);
  } else if (n.kind === 'box' || n.kind === 'scroll') {
    layoutChildren(host, el);
  }
  host.placed(el);
}

/**
 * 换行的横排：孩子按各自量出来的尺寸从左往右排，放不下（超过 innerW）的另起一行。
 * out 给了就把每个孩子的位置（相对内容区左上角）和这一行的高写进去：[x, y, 行高] 一个孩子三个数，按 inFlow 的先后。
 * 返回内容的宽（最宽的一行）和高（各行的高加行距）
 */
function wrapLines(host: LayoutHost, el: El, innerW: number, innerH: number, gap: number, lineGap: number, out: number[] | null): { w: number; h: number } {
  let x = 0;
  let y = 0;
  let lineH = 0;
  let maxW = 0;
  let lineStart = 0;
  let n = 0;
  for (const c of el.children) {
    if (!inFlow(c)) continue;
    measure(host, c, innerW, innerH);
    const w = c.mw;
    if (x > 0 && x + w > innerW + 1e-6) {
      // 另起一行：把上一行的行高补进去
      if (out !== null) for (let i = lineStart; i < n; i++) out[i * 3 + 2] = lineH;
      y += lineH + lineGap;
      x = 0;
      lineH = 0;
      lineStart = n;
    }
    if (out !== null) out.push(x, y, 0);
    x += w;
    maxW = Math.max(maxW, x);
    x += gap;
    lineH = Math.max(lineH, c.mh);
    n++;
  }
  if (out !== null) for (let i = lineStart; i < n; i++) out[i * 3 + 2] = lineH;
  return { w: maxW, h: n === 0 ? 0 : y + lineH };
}

/** 换行的横排：定下每个孩子的位置（justify 按行、align 在行里） */
function layoutWrapped(host: LayoutHost, el: El, ix: number, iy: number, iw: number, ih: number, L: Layout): void {
  const gap = L.gap ?? 0;
  const pos: number[] = [];
  wrapLines(host, el, iw, ih, gap, L.lineGap ?? gap, pos);
  const align = L.align ?? 'stretch';
  const justify = L.justify ?? 'start';
  const flow: El[] = [];
  for (const c of el.children) if (inFlow(c)) flow.push(c);
  let extentX = 0;
  let extentY = 0;
  let i = 0;
  while (i < flow.length) {
    // 这一行：y 相同的连着的几个
    let j = i;
    const y = pos[i * 3 + 1]!;
    while (j < flow.length && pos[j * 3 + 1] === y) j++;
    const last = flow[j - 1]!;
    const lineW = pos[(j - 1) * 3]! + last.mw;
    const free = Math.max(0, iw - lineW);
    const shift = justify === 'center' ? free / 2 : justify === 'end' ? free : 0;
    const lineH = pos[i * 3 + 2]!;
    for (let k = i; k < j; k++) {
      const c = flow[k]!;
      const cl = layoutOf(c);
      const spec = sizeOf(cl.height, ih);
      const h = clamp(spec !== null ? spec : align === 'stretch' ? lineH : c.mh, cl.minHeight, cl.maxHeight);
      const dy = align === 'center' ? (lineH - h) / 2 : align === 'end' ? lineH - h : 0;
      place(host, c, ix + pos[k * 3]! + shift, iy + y + dy, c.mw, h);
      extentX = Math.max(extentX, c.x + c.w - el.x);
      extentY = Math.max(extentY, c.y + c.h - el.y);
    }
    i = j;
  }
  const [, pr, pb] = edges(L.padding);
  el.contentW = extentX + pr;
  el.contentH = extentY + pb;
}

/**
 * 主轴怎么分：各自的基础尺寸，再分剩下的（grow）或者让出不够的（shrink）。结果写在每个孩子的 fMain 里。
 * 排（layoutChildren）和量（contentSize：横排放不下时，孩子按让出之后的宽度再量一次高）都用它
 */
function resolveMain(host: LayoutHost, el: El, row: boolean, iw: number, mainAvail: number, crossAvail: number, align: string, gap: number): { count: number; gaps: number } {
  // 第一步：各自的基础尺寸
  let sum = 0;
  let count = 0;
  let growSum = 0;
  let shrinkSum = 0;
  for (const c of el.children) {
    if (!inFlow(c)) continue;
    const cl = layoutOf(c);
    let base: number | null;
    // 写了 grow、主轴没写尺寸的：基础尺寸从"最少要多大"起（CSS 的 flex: 1 = 基础 0、被自动最小夹住），
    // 装着长列表的面板不会因为内容长而把兄弟挤扁
    const flexible = (cl.grow ?? 0) > 0 && Number.isFinite(mainAvail);
    if (row) {
      base = sizeOf(cl.width, iw);
      if (base === null) {
        if (flexible) base = autoMin(host, c, true, iw, crossAvail);
        else {
          measure(host, c, iw, crossAvail);
          base = c.mw;
        }
      }
      base = clamp(base, cl.minWidth, cl.maxWidth);
    } else {
      base = sizeOf(cl.height, mainAvail);
      if (base === null) {
        const cw = crossWidth(host, c, crossAvail, align);
        if (flexible) base = autoMin(host, c, false, cw, crossAvail);
        else {
          measure(host, c, cw, Infinity);
          base = c.mh;
        }
      }
      base = clamp(base, cl.minHeight, cl.maxHeight);
    }
    c.fMain = base;
    sum += base;
    count++;
    growSum += cl.grow ?? 0;
    shrinkSum += (cl.shrink ?? 1) * base;
  }
  const gaps = count > 1 ? gap * (count - 1) : 0;
  const free = Number.isFinite(mainAvail) ? mainAvail - sum - gaps : 0;

  // 第二步：分剩下的、或者让出不够的。被最小 / 最大夹住的冻结，剩下的差额在没冻结的里面再分（和 CSS 一样迭代）
  if ((free > 0 && growSum > 0) || (free < 0 && shrinkSum > 0)) {
    const growing = free > 0;
    for (const c of el.children) {
      if (!inFlow(c)) continue;
      const cl = layoutOf(c);
      c.fBase = c.fMain;
      c.fFrozen = growing ? (cl.grow ?? 0) <= 0 : (cl.shrink ?? 1) <= 0;
      c.fLimit = growing ? ((row ? cl.maxWidth : cl.maxHeight) ?? Infinity) : autoMin(host, c, row, row ? iw : crossWidth(host, c, crossAvail, align), crossAvail);
    }
    for (let iter = 0; iter <= count; iter++) {
      let left = mainAvail - gaps;
      let weight = 0;
      for (const c of el.children) {
        if (!inFlow(c)) continue;
        left -= c.fFrozen ? c.fMain : c.fBase;
        if (!c.fFrozen) weight += growing ? (layoutOf(c).grow ?? 0) : (layoutOf(c).shrink ?? 1) * c.fBase;
      }
      if (weight <= 0) break;
      let violated = false;
      for (const c of el.children) {
        if (!inFlow(c) || c.fFrozen) continue;
        const w = growing ? (layoutOf(c).grow ?? 0) : (layoutOf(c).shrink ?? 1) * c.fBase;
        const target = c.fBase + (left * w) / weight;
        if (growing ? target > c.fLimit : target < c.fLimit) {
          c.fMain = c.fLimit;
          c.fFrozen = true;
          violated = true;
        } else c.fMain = target;
      }
      if (!violated) break;
    }
  }
  return { count, gaps };
}

function layoutChildren(host: LayoutHost, el: El): void {
  const L = layoutOf(el);
  const [pt, pr, pb, pl] = edges(L.padding);
  const ix = el.x + pl;
  const iy = el.y + pt;
  const iw = Math.max(0, el.w - pl - pr);
  const ih = Math.max(0, el.h - pt - pb);
  const row = L.dir === 'row';
  const gap = L.gap ?? 0;
  const align = L.align ?? 'stretch';
  const justify = L.justify ?? 'start';
  // 滚动区沿滚动轴不限长
  const axis = el.node.kind === 'scroll' ? (el.node.axis ?? 'y') : null;
  const mainAvail = axis !== null && (axis === 'x') === row ? Infinity : row ? iw : ih;
  const crossAvail = axis !== null && (axis === 'x') !== row ? Infinity : row ? ih : iw;

  if (row && L.wrap === true && Number.isFinite(mainAvail)) {
    layoutWrapped(host, el, ix, iy, iw, crossAvail, L);
    placeInsets(host, el);
    return;
  }

  const { count, gaps } = resolveMain(host, el, row, iw, mainAvail, crossAvail, align, gap);
  let free: number;
  let used = gaps;
  for (const c of el.children) if (inFlow(c)) used += c.fMain;
  free = Number.isFinite(mainAvail) ? mainAvail - used : 0;
  let pos = row ? ix : iy;
  let spacing = gap;
  if (free > 0) {
    if (justify === 'center') pos += free / 2;
    else if (justify === 'end') pos += free;
    else if (justify === 'between' && count > 1) spacing += free / (count - 1);
  }

  // 第三步：交叉轴，然后定下来
  const crossStart = row ? iy : ix;
  let extentX = 0;
  let extentY = 0;
  for (const c of el.children) {
    if (!inFlow(c)) continue;
    const cl = layoutOf(c);
    const spec = sizeOf(row ? cl.height : cl.width, crossAvail);
    let cs: number;
    if (spec !== null) cs = spec;
    else if (align === 'stretch' && Number.isFinite(crossAvail)) cs = crossAvail;
    else if (row) {
      measure(host, c, c.fMain, crossAvail);
      cs = c.mh;
    } else {
      measure(host, c, crossAvail, Infinity);
      cs = Number.isFinite(crossAvail) ? Math.min(c.mw, crossAvail) : c.mw;
    }
    cs = clamp(cs, row ? cl.minHeight : cl.minWidth, row ? cl.maxHeight : cl.maxWidth);
    let cp = crossStart;
    if (Number.isFinite(crossAvail)) {
      if (align === 'center') cp += (crossAvail - cs) / 2;
      else if (align === 'end') cp += crossAvail - cs;
    }
    if (row) place(host, c, pos, cp, c.fMain, cs);
    else place(host, c, cp, pos, cs, c.fMain);
    pos += c.fMain + spacing;
    extentX = Math.max(extentX, c.x + c.w - el.x);
    extentY = Math.max(extentY, c.y + c.h - el.y);
  }
  el.contentW = extentX + pr;
  el.contentH = extentY + pb;

  placeInsets(host, el);
}

/** 脱离排列的：按父亲的边定位 */
function placeInsets(host: LayoutHost, el: El): void {
  for (const c of el.children) {
    if (c.hiddenStatic) continue;
    const ins = layoutOf(c).inset;
    if (ins === undefined) continue;
    placeInset(host, el, c, ins);
  }
}

/**
 * 让空间时最多让到多小（CSS 的 min-size: auto 的简化版）：写了最小的按它；沿滚动轴的滚动区、横排里的文字（能断行、能截断）让到 0；
 * 其余的不让到内容以下（写死的尺寸比内容还小时按写死的）。顶栏这种写死高度的不会被旁边一个很长的列表挤扁
 */
function autoMin(host: LayoutHost, c: El, row: boolean, crossW: number, crossAvail: number): number {
  const cl = layoutOf(c);
  const explicit = row ? cl.minWidth : cl.minHeight;
  if (explicit !== undefined) return explicit;
  const n = c.node;
  if (n.kind === 'scroll' && (n.axis === 'x') === row) return 0;
  if (row && n.kind === 'text') return 0;
  const spec = sizeOf(row ? cl.width : cl.height, NaN);
  const content = minContent(host, c, row, crossW, crossAvail);
  return spec !== null ? Math.min(spec, content) : content;
}

/**
 * 内容最少要多大（沿 horiz 指的那个轴）：容器沿自己的方向把孩子的加起来、横着取最大；
 * 里面的滚动区沿滚动轴只算 0（不然一个装着长列表的面板永远让不出地方——CSS 要在每一层写 min-height: 0 的那个坑）
 */
function minContent(host: LayoutHost, c: El, horiz: boolean, crossW: number, crossAvail: number): number {
  const cl = layoutOf(c);
  const n = c.node;
  const [pt, pr, pb, pl] = edges(cl.padding);
  const padAlong = horiz ? pl + pr : pt + pb;
  const innerW = Math.max(0, crossW - pl - pr);
  if (n.kind === 'scroll' && (n.axis === 'x') === horiz) return padAlong;
  if (n.kind === 'box' || n.kind === 'scroll') {
    // 换行的横排：横着最少只要最宽的那个孩子（别的可以排到下一行）
    const along = (cl.dir === 'row') === horiz && !(horiz && cl.wrap === true);
    let sum = 0;
    let max = 0;
    let count = 0;
    for (const k of c.children) {
      if (!inFlow(k)) continue;
      const kl = layoutOf(k);
      const explicit = horiz ? kl.minWidth : kl.minHeight;
      const spec = sizeOf(horiz ? kl.width : kl.height, NaN);
      let v: number;
      if (explicit !== undefined) v = explicit;
      else if (horiz && k.kind === 'text') v = 0;
      else v = spec !== null ? spec : minContent(host, k, horiz, innerW, crossAvail);
      sum += v;
      max = Math.max(max, v);
      count++;
    }
    return (along ? sum + (count > 1 ? (cl.gap ?? 0) * (count - 1) : 0) : max) + padAlong;
  }
  if (horiz) return contentSize(host, c, innerW, Math.max(0, crossAvail - pt - pb)).w + padAlong;
  return contentSize(host, c, innerW, Infinity).h + padAlong;
}

/** 竖排时孩子的宽：写死的 → 它；stretch → 撑满；否则按内容（不超过可用宽） */
function crossWidth(host: LayoutHost, c: El, crossAvail: number, align: string): number {
  const cl = layoutOf(c);
  const spec = sizeOf(cl.width, crossAvail);
  if (spec !== null) return clamp(spec, cl.minWidth, cl.maxWidth);
  if (align === 'stretch' && Number.isFinite(crossAvail)) return clamp(crossAvail, cl.minWidth, cl.maxWidth);
  measure(host, c, crossAvail, Infinity);
  return Number.isFinite(crossAvail) ? Math.min(c.mw, crossAvail) : c.mw;
}

export function placeInset(host: LayoutHost, parent: El, c: El, ins: NonNullable<Layout['inset']>): void {
  const cl = layoutOf(c);
  let w = sizeOf(cl.width, parent.w);
  let h = sizeOf(cl.height, parent.h);
  if (w === null && ins.left !== undefined && ins.right !== undefined) w = parent.w - ins.left - ins.right;
  if (h === null && ins.top !== undefined && ins.bottom !== undefined) h = parent.h - ins.top - ins.bottom;
  if (w === null || h === null) {
    measure(host, c, w ?? parent.w, h ?? parent.h);
    w ??= c.mw;
    h ??= c.mh;
  }
  w = clamp(w, cl.minWidth, cl.maxWidth);
  h = clamp(h, cl.minHeight, cl.maxHeight);
  const x = ins.left !== undefined ? parent.x + ins.left : ins.right !== undefined ? parent.x + parent.w - ins.right - w : parent.x;
  const y = ins.top !== undefined ? parent.y + ins.top : ins.bottom !== undefined ? parent.y + parent.h - ins.bottom - h : parent.y;
  place(host, c, x, y, w, h);
}

/**
 * 脏了从它这里重排就够的节点：内容怎么变都不影响父亲和兄弟。
 *  - 宽高都写死的（尺寸只由它自己定）；
 *  - 脱离排列的（layout.inset）：它不占父亲的排列、不算进父亲的内容范围，自己的框只看父亲的框和自己的内容——
 *    内容变了，按父亲现在的框把它重新定位、重排它这一棵就行（placeInset）。整屏的 HUD 是根下面一块块贴边的面板：
 *    没有这一条，哪块面板里换一个字都要从根把所有面板重排一遍
 */
export function isBoundary(el: El): boolean {
  if (el.parent === null || el.listIndex >= 0) return true;
  if (el.hiddenStatic) return false;
  const L = layoutOf(el);
  return L.inset !== undefined || (typeof L.width === 'number' && typeof L.height === 'number');
}
