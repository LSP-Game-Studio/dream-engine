// 量字和断行。断行规则只有最朴素的那几条：汉字逐字可断、西文按词断、空格处可断，
// 避头的标点（，。、）」……）不放到行首：缺省挂在上一行末尾（略超行宽）；hang = false 时连同它前面那个字一起挪到下一行
// （不超行宽，和浏览器缺省的断法一样——内容会被裁的地方用它）。避尾的（（「“……）不留在行尾（带到下一行）。西文的标点跟着它的词走（"0.4%"、"word," 是一个整体，不从中间断）。
// 字宽本身交给浏览器量（createCanvasMeasure），测试里用确定的替身（fixedMeasure：汉字一个字宽、其余半个）。
import type { Font, Rgba, TextMeasure } from './api';

/** 缺省行高（字号的倍数） */
export const LINE_HEIGHT = 1.45;

const NO_START = new Set(Array.from('，。、；：？！）」』】〉》’”…—·%,.;:?!)]}～'));
const NO_END = new Set(Array.from('（「『【〈《‘“([{'));

/** 宽字（汉字、假名、全角标点）：逐字可断 */
export function isWide(code: number): boolean {
  return (code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xffef) || code >= 0x20000;
}

/** 切成断行的最小单位：一个宽字、一个空格、一串西文 */
function tokenize(paragraph: string): string[] {
  const out: string[] = [];
  let word = '';
  for (const ch of paragraph) {
    const code = ch.codePointAt(0)!;
    if (ch === ' ' || ch === '\t') {
      if (word !== '') out.push(word);
      word = '';
      out.push(' ');
    } else if (isWide(code) || (code > 0x7f && (NO_START.has(ch) || NO_END.has(ch)))) {
      if (word !== '') out.push(word);
      word = '';
      out.push(ch);
    } else word += ch;
  }
  if (word !== '') out.push(word);
  return out;
}

/**
 * 断行：width 量一段字的宽度（u）。maxLines 超了最后一行截断加省略号。
 * 行宽是逐个单位（一个汉字、一个词、一个空格）相加的：每个单位的宽度调用方可以缓存，
 * 不必把每一行整串再量一遍（浏览器量一串没见过的长字很慢，第一次打开一个面板时那一帧主要就花在这里）。
 * 汉字没有字距调整；西文的字距调整差一两个像素，画小图时四周有留白兜着
 */
export function wrapText(text: string, maxWidth: number, maxLines: number, width: (s: string) => number, hang = true): { lines: string[]; width: number } {
  const lines: string[] = [];
  const widths: number[] = [];
  const limit = maxLines > 0 ? maxLines : Infinity;
  const space = width(' ');
  for (const paragraph of text.split('\n')) {
    let line = '';
    let lineW = 0;
    /** 这一行最后放进来的那个单位和它的宽（避头时把它带到下一行） */
    let lastTok = '';
    let lastW = 0;
    const push = (): void => {
      let l = line;
      let w = lineW;
      while (l.endsWith(' ')) {
        l = l.slice(0, -1);
        w -= space;
      }
      lines.push(l);
      widths.push(Math.max(0, w));
      line = '';
      lineW = 0;
    };
    for (const tok of tokenize(paragraph)) {
      const tw = width(tok);
      if (line === '' && tok === ' ') continue;
      if (lineW + tw <= maxWidth + 1e-6 || line === '') {
        // 一个词本身就比一行还宽：逐字拆开
        if (tw > maxWidth && line === '' && tok.length > 1) {
          for (const ch of tok) {
            const cw = width(ch);
            if (lineW + cw > maxWidth + 1e-6 && line !== '') push();
            line += ch;
            lineW += cw;
          }
          continue;
        }
        line += tok;
        lineW += tw;
        lastTok = tok;
        lastW = tw;
        continue;
      }
      if (tok === ' ') {
        push();
        lastTok = '';
        continue;
      }
      // 避头：标点不放到行首。缺省挂在这一行末尾（允许略超）；hang = false：把这一行最后那个字带上，一起挪到下一行
      // （这一行不超宽）——这一行只有那一个字、或者最后那个也是标点 / 空格时照旧挂在行尾
      if (NO_START.has(tok)) {
        if (!hang && lastTok !== '' && lastTok !== ' ' && !NO_START.has(lastTok) && line.length > lastTok.length && line.endsWith(lastTok)) {
          line = line.slice(0, line.length - lastTok.length);
          lineW -= lastW;
          const moved = lastTok;
          const movedW = lastW;
          push();
          line = moved + tok;
          lineW = movedW + tw;
          lastTok = tok;
          lastW = tw;
          continue;
        }
        line += tok;
        lineW += tw;
        lastTok = tok;
        lastW = tw;
        continue;
      }
      // 避尾：行尾的开括号、开引号带到下一行
      let carry = '';
      let carryW = 0;
      const last = Array.from(line).pop();
      if (last !== undefined && NO_END.has(last) && line.length > last.length) {
        line = line.slice(0, line.length - last.length);
        carry = last;
        carryW = width(last);
        lineW -= carryW;
      }
      push();
      line = carry + tok;
      lineW = carryW + tw;
      lastTok = tok;
      lastW = tw;
    }
    push();
  }
  if (lines.length > limit) {
    lines.length = limit;
    widths.length = limit;
    let last = lines[limit - 1]!;
    while (last.length > 0 && width(`${last}…`) > maxWidth) last = Array.from(last).slice(0, -1).join('');
    lines[limit - 1] = `${last}…`;
    widths[limit - 1] = width(lines[limit - 1]!);
  }
  let w = 0;
  for (const x of widths) w = Math.max(w, x);
  return { lines, width: w };
}

/** 一段字逐个单位相加的宽度（单位的宽度可以缓存） */
function sumWidth(text: string, width: (s: string) => number): number {
  let w = 0;
  for (const tok of tokenize(text)) w += width(tok);
  return w;
}
/** 单行、超宽截断加省略号 */
export function truncateLine(text: string, maxWidth: number, width: (s: string) => number): { lines: string[]; width: number } {
  const one = text.replace(/\n/g, ' ');
  let w = sumWidth(one, width);
  if (w <= maxWidth + 1e-6) return { lines: [one], width: w };
  let chars = Array.from(one);
  while (chars.length > 0 && width(`${chars.join('')}…`) > maxWidth) chars = chars.slice(0, -1);
  const line = `${chars.join('')}…`;
  w = width(line);
  return { lines: [line], width: w };
}

/** 测试用的确定替身：汉字一个字宽、其余半个；行高 LINE_HEIGHT */
export const fixedMeasure: TextMeasure = (text, font, maxWidth, maxLines) => {
  const width = (s: string): number => {
    let w = 0;
    for (const ch of s) w += isWide(ch.codePointAt(0)!) ? font.size : font.size / 2;
    return w;
  };
  const r = maxLines === 1 ? truncateLine(text, maxWidth, width) : wrapText(text, maxWidth, maxLines, width);
  return { width: r.width, height: Math.max(1, r.lines.length) * font.size * LINE_HEIGHT, lines: r.lines };
};

/** CSS 的 font 写法 */
export function fontCss(font: Font, size = font.size): string {
  return `${font.weight ?? 400} ${size}px ${font.family}`;
}

/** 量字的 2D 画布上下文：只要这两样（OffscreenCanvas 或 DOM 画布的都行） */
export interface MeasureContext {
  font: string;
  measureText(text: string): { width: number };
}

/** 一个汉字（统一表意文字及扩展 A）：同一种字体里它们的字宽全都一样 */
export function isIdeograph(s: string): boolean {
  if (s.length !== 1) return false;
  const code = s.charCodeAt(0);
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf);
}

/** 探等宽用的两个字：笔画最少的和笔画多的。两个一样宽，这种字体的汉字就按等宽算 */
const IDEOGRAPH_PROBES = ['一', '鬱'] as const;

/**
 * 浏览器里用的量字函数：按 100 像素的字号量再按比例缩（u 和像素无关），单字、单词的宽度缓存着。
 * 断行用上面的规则；wrap = false 的节点由界面传 maxLines = 1 + 宽度上限，在这里截断。
 * 汉字不逐个量：每种字体先量两个探字，一样宽（中文字体都是）就所有汉字用这一个宽度——头一回出现一屏没见过的字时
 * 不用为每个字问一次浏览器（它要给每个新字找回退字体、排一次版：手机上第一次打开一个面板，那一帧的四分之一花在这里）。
 * 两个探字不一样宽的字体（比例宽度的回退）照旧逐字量。标点、假名、全角符号不在此列：有的字体里它们不是整宽
 */
export function createCanvasMeasure(ctx: MeasureContext, options: { lineHeight?: number; hang?: boolean } = {}): TextMeasure {
  const lineHeight = options.lineHeight ?? LINE_HEIGHT;
  // 避头的标点挂不挂出行宽（见 wrapText）：缺省挂
  const hang = options.hang ?? true;
  const cache = new Map<string, number>();
  /** 字体 → 汉字的宽度（100 像素字号下）；-1 = 这种字体的汉字不等宽，逐字量 */
  const ideograph = new Map<string, number>();
  // 自己记上次设的字体：读回 ctx.font 得到的是浏览器规范化过的写法（引号、字重写法都可能变），
  // 拿它比永远不相等，每量一个字都重新解析一遍字体（第一次打开面板时那一帧的大头）。所以这个上下文要专门给量字用
  let current = '';
  return (text, font, maxWidth, maxLines) => {
    const css = fontCss(font, 100);
    const k = font.size / 100;
    const raw = (s: string): number => {
      if (current !== css) {
        ctx.font = css;
        current = css;
      }
      return ctx.measureText(s).width;
    };
    const width = (s: string): number => {
      if (isIdeograph(s)) {
        let iw = ideograph.get(css);
        if (iw === undefined) {
          const a = raw(IDEOGRAPH_PROBES[0]);
          iw = a > 0 && Math.abs(a - raw(IDEOGRAPH_PROBES[1])) < 0.01 ? a : -1;
          ideograph.set(css, iw);
        }
        if (iw >= 0) return iw * k;
      }
      const key = `${css}|${s}`;
      let w = cache.get(key);
      if (w === undefined) {
        w = raw(s);
        if (cache.size > 20000) cache.clear();
        cache.set(key, w);
      }
      return w * k;
    };
    const r = maxLines === 1 ? truncateLine(text, maxWidth, width) : wrapText(text, maxWidth, maxLines, width, hang);
    return { width: r.width, height: Math.max(1, r.lines.length) * font.size * lineHeight, lines: r.lines };
  };
}

/** 线性 → sRGB 的一个分量 */
export function toSrgb(c: number): number {
  const x = Math.min(1, Math.max(0, c));
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/** 线性 rgba → CSS 颜色（画小图时用） */
export function cssColor(c: Rgba): string {
  const r = Math.round(toSrgb(c[0]) * 255);
  const g = Math.round(toSrgb(c[1]) * 255);
  const b = Math.round(toSrgb(c[2]) * 255);
  return `rgba(${r},${g},${b},${Math.min(1, Math.max(0, c[3]))})`;
}

/** sRGB 的 #RRGGBB → 线性 rgba */
export function hex(h: string, a = 1): Rgba {
  const v = h.replace('#', '');
  const lin = (i: number): number => {
    const s = parseInt(v.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [lin(0), lin(2), lin(4), a];
}
