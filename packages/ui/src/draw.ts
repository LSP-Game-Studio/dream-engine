// 实例行的排布：绘制清单里每个实例占 ROW_FLOATS 个浮点（8 个 vec4），引擎的界面层（packages/engine/src/ui.ts）照着读。
// 引擎不 import 这个包，在那边按同样的下标再声明一份；engine/src/ui.test.ts 读这份源码核对两边一致。
// 所有长度都是 CSS 像素（界面单位 u × scale），原点在画布左上；引擎乘像素比画到画布上。
// 颜色是线性 rgba（0–1），不预乘；不透明度已经乘进各个颜色的 a 里。
import type { GlyphAtlasSpec } from './api';

/** 每个实例几个浮点 */
export const ROW_FLOATS = 32;

// ─── 第 0 个 vec4：RECT ───
/** 左上角 x（CSS 像素，已经算上滚动、平移、过渡） */
export const RECT_X = 0;
/** 左上角 y */
export const RECT_Y = 1;
/** 宽 */
export const RECT_W = 2;
/** 高 */
export const RECT_H = 3;

// ─── 第 1 个 vec4：CLIP ───
/** 裁剪矩形的左（CSS 像素）：滚动区的可视区与所有祖先的交；不裁时是一个很大的矩形 */
export const CLIP_X0 = 4;
/** 裁剪矩形的上 */
export const CLIP_Y0 = 5;
/** 裁剪矩形的右 */
export const CLIP_X1 = 6;
/** 裁剪矩形的下 */
export const CLIP_Y1 = 7;

// ─── 第 2 个 vec4：FILL ───
/** 主色 r：RECT 的底色、GLYPH 的字色、SPRITE 的染色、BAR 的当前值段；PAINT 只用 a（小图自带颜色） */
export const FILL_R = 8;
export const FILL_G = 9;
export const FILL_B = 10;
/** 主色的 a（已乘不透明度） */
export const FILL_A = 11;

// ─── 第 3 个 vec4：UV ───
// RECT 不用贴图：这一格放渐变的终点色（线性 rgba，a 已乘不透明度），EXTRA_GRADIENT 说往哪个方向渐变
/** GLYPH / SPRITE：图集里的左（图集像素）；PAINT：小图编号（PaintRequest.id）；BAR：当前值 0–1；RECT：渐变终点色 r */
export const UV_U0 = 12;
/** GLYPH / SPRITE：图集里的上；BAR：拖影值 0–1 */
export const UV_V0 = 13;
/** GLYPH / SPRITE：图集里的右；BAR：形状 BAR_* */
export const UV_U1 = 14;
/** GLYPH / SPRITE：图集里的下 */
export const UV_V1 = 15;

// ─── 第 4 个 vec4：STYLE ───
/** 种类：KIND_* */
export const STYLE_KIND = 16;
/** 圆角半径（CSS 像素）：RECT、BAR 用 */
export const STYLE_RADIUS = 17;
/** 描边宽（CSS 像素）：RECT 往里画；GLYPH 往外描（距离场），颜色在 BORDER */
export const STYLE_BORDER = 18;
/** 裁剪矩形的圆角半径（CSS 像素）：圆角面板里的滚动区，内容不从角上漏出去 */
export const STYLE_CLIP_RADIUS = 19;

// ─── 第 5 个 vec4：BORDER ───
/** RECT 的描边色；BAR 的底色；GLYPH 的描边色 */
export const BORDER_R = 20;
export const BORDER_G = 21;
export const BORDER_B = 22;
export const BORDER_A = 23;

// ─── 第 6 个 vec4：SHADOW ───
/** RECT 的软影颜色；BAR 的拖影色 */
export const SHADOW_R = 24;
export const SHADOW_G = 25;
export const SHADOW_B = 26;
export const SHADOW_A = 27;

// ─── 第 7 个 vec4：EXTRA ───
/** RECT 软影的模糊半径（CSS 像素） */
export const EXTRA_BLUR = 28;
/** RECT 软影往下偏多少（CSS 像素） */
export const EXTRA_SHADOW_Y = 29;
/** GLYPH：距离场的半径（图集像素，= GlyphAtlasSpec.spread） */
export const EXTRA_SPREAD = 30;
/** RECT 的渐变方向：GRADIENT_*（终点色在 UV 那一格） */
export const EXTRA_GRADIENT = 31;

/** 不渐变 */
export const GRADIENT_NONE = 0;
/** 从上（FILL）到下（UV 那一格的颜色） */
export const GRADIENT_DOWN = 1;
/** 从左到右 */
export const GRADIENT_RIGHT = 2;

/** 圆角矩形：底色 + 往里的描边 + 投在下面的软影，全在片元里按解析式算 */
export const KIND_RECT = 0;
/** 2D 画布画的小图（不常变的字）：UV_U0 是小图编号，位置对齐到整像素、按图集像素原样贴 */
export const KIND_PAINT = 1;
/** 字形图集里的一个字（有向距离场）：每帧可能变的数字 */
export const KIND_GLYPH = 2;
/** 界面图集里的一块：图标、图片、九宫格的一格；FILL 是染色 */
export const KIND_SPRITE = 3;
/** 进度条：一个圆角矩形里分三段（当前值 / 拖影 / 底）；横条按横坐标分，扇形按角度分（UV_U1） */
export const KIND_BAR = 4;
/** 加在种类上的一位：这个实例画成灰的（片元里算完颜色再去色）。种类 = STYLE_KIND 的低三位 */
export const KIND_GRAY = 8;

/** 条的形状：横条（按横坐标分段） */
export const BAR_LINE = 0;
/** 条的形状：扇形（从正上方起顺时针转，按角度分段）：技能冷却的遮罩 */
export const BAR_PIE = 1;
/** 条的形状：扇形，从正上方起逆时针转（冷却的遮罩从后往前缩：和 CSS 的 conic-gradient 把深色放在后一段是同一个样子） */
export const BAR_PIE_CCW = 2;

/** 不裁时的裁剪矩形 */
export const NO_CLIP = 1e6;

/**
 * 字形图集的格子（图集像素）：em 48 画字，四周留 8（距离场半径 8：描边最宽到约字号的 1/6），一格 64 × 72，一行 16 格。
 * 半径 8 时一个编码级差 16/255 ≈ 0.06 图集像素，边的精度够用
 */
export const GLYPH_GRID = { em: 48, pad: 8, cellW: 64, cellH: 72, baseline: 52, columns: 16, spread: 8 } as const;

/** 第 index 格在图集里的左上角（图集像素） */
export function glyphCell(spec: Pick<GlyphAtlasSpec, 'columns' | 'cellW' | 'cellH'>, index: number): { x: number; y: number } {
  return { x: (index % spec.columns) * spec.cellW, y: Math.floor(index / spec.columns) * spec.cellH };
}
