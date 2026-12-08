// 描边的远近换算（纯数学，不碰 GPU）：渲染器每帧按它写帧 uniform 的 outlineFar 和后处理的 edgeInner，
// 着色器里的 outlineScale（shaders.ts）和这里的 outlineScale 是同一个公式。
//
// 线宽的单位：OutlineSettings.width / edgeWidth 是"画面高度的 1/1080"。渲染器乘上 渲染目标高度 ÷ 1080 换成渲染像素，
// 所以线占画面的比例和设备像素比、3D 渲染分辨率（画质档的像素比）都无关——降分辨率线不会变粗，3 倍屏也不会变细。
// 远近再乘一个比例（见 outlineScale）。只有下限（minWidth）按物理像素给，并且至少 1 个渲染像素：再细就闪。

import type { OutlineSettings } from './settings';

export type OutlineFarSettings = Pick<OutlineSettings, 'refSpan' | 'falloff' | 'minWidth' | 'hullMinScale' | 'innerFadeStart' | 'innerFadeEnd' | 'normalOpacity' | 'depthOpacity' | 'contourDepth' | 'contourNormal'>;

/**
 * 远近比例：span = 物体所在深度上整幅画面高度对应的世界尺寸（米）。span ≤ refSpan 时 1；拉远之后 (refSpan / span)^falloff。
 * refSpan ≤ 0 时恒为 1（不随远近变）
 */
export function outlineScale(refSpan: number, falloff: number, span: number): number {
  if (!(refSpan > 0)) return 1;
  return Math.min(1, Math.pow(refSpan / Math.max(span, 1e-4), falloff));
}

/** 视图深度 depth（米）处整幅画面高度对应多少米：竖直视场角 fov（弧度） */
export function spanAt(depth: number, fov: number): number {
  return 2 * depth * Math.tan(fov / 2);
}

/**
 * 最细线宽换成渲染像素：minWidth 物理像素 × (渲染像素 / 物理像素)，至少 1 个渲染像素。
 * targetHeight = 3D 渲染目标的高（像素）；cssHeight = 画布的 CSS 高；dpr = 设备像素比。量不到 CSS 高时按 1 渲染像素 = 1 物理像素
 */
export function minWidthPx(minWidth: number, targetHeight: number, cssHeight: number, dpr: number): number {
  const physical = cssHeight > 0 ? cssHeight * Math.max(dpr, 1e-3) : targetHeight;
  const renderPerPhysical = targetHeight / Math.max(1, physical);
  return Math.max(1, Math.max(0, minWidth) * renderPerPhysical);
}

/** 帧 uniform 的 outlineFar：参考视野, 衰减指数, 最细线宽（渲染像素）, 外壳线的最小比例。refSpan ≤ 0 时全是"关"（和原来逐像素相同） */
export function outlineFarUniform(o: OutlineFarSettings, targetHeight: number, cssHeight: number, dpr: number): [number, number, number, number] {
  if (!(o.refSpan > 0)) return [0, 1, 0, 1];
  return [o.refSpan, Math.max(0, o.falloff), minWidthPx(o.minWidth, targetHeight, cssHeight, dpr), clamp01(o.hullMinScale)];
}

/** 后处理的 edgeInner：法线边强度, 深度边强度, 开始淡的比例, 淡没的比例（开始 > 淡没）。refSpan ≤ 0 时不淡 */
export function edgeInnerUniform(o: OutlineFarSettings): [number, number, number, number] {
  const n = clamp01(o.normalOpacity);
  const d = clamp01(o.depthOpacity);
  if (!(o.refSpan > 0)) return [n, d, -1, -2];
  const start = Math.max(o.innerFadeStart, o.innerFadeEnd + 1e-3);
  return [n, d, start, o.innerFadeEnd];
}

/** 后处理的 edgeContour：深度边、法线边算外轮廓的阈值（0 = 关）。refSpan ≤ 0 时内部线不淡，轮廓分不分都一样 */
export function edgeContourUniform(o: OutlineFarSettings): [number, number] {
  const pos = (v: number): number => (Number.isFinite(v) ? Math.max(0, v) : 0);
  return [pos(o.contourDepth), pos(o.contourNormal)];
}

/** 和着色器同一套：在比例 scale 下内部线的不透明度（smoothstep(淡没, 开始, scale)） */
export function innerOpacity(o: OutlineFarSettings, scale: number): number {
  const [, , start, end] = edgeInnerUniform(o);
  const t = clamp01((scale - end) / (start - end));
  return t * t * (3 - 2 * t);
}

/**
 * 和着色器同一套：基准线宽 basePx（渲染像素，已乘 渲染高 ÷ 1080）在比例 scale 下实际画多宽、不透明度多少。
 * 细过下限就停在下限，差的那一截换成不透明度。外壳线先把 scale 夹到 hullMinScale 以上再传进来
 */
export function lineAt(basePx: number, scale: number, minPx: number, floorOpacity = 0): { width: number; opacity: number } {
  const w = basePx * scale;
  if (w >= minPx) return { width: w, opacity: 1 };
  return { width: minPx, opacity: Math.max(w / minPx, floorOpacity) };
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
