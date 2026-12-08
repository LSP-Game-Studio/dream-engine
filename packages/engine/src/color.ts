// 颜色工具和美术规范里的 8 色板（docs/表现/东方美术规范.md）。引擎内部一律线性空间。
import type { Vec3 } from '@dream/format';

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** '#RRGGBB' → 线性空间 rgb */
export function hexToLinear(hex: string): Vec3 {
  const [r, g, b] = hexToSrgb(hex);
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

/** '#RRGGBB' → 显示空间 rgb（0..1，不做伽马解码） */
export function hexToSrgb(hex: string): Vec3 {
  const v = parseInt(hex.replace('#', ''), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** 两个线性颜色之间插值 */
export function mixColor(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** 规范色板，线性空间 */
export const PALETTE = {
  /** 墨黑 */
  ink: hexToLinear('#1C1C1C'),
  /** 宣纸 */
  paper: hexToLinear('#EDE3CF'),
  /** 朱砂 */
  cinnabar: hexToLinear('#C3272B'),
  /** 鎏金 */
  gold: hexToLinear('#C9A227'),
  /** 竹青 */
  bamboo: hexToLinear('#6B8E5A'),
  /** 黛蓝 */
  indigo: hexToLinear('#3A4A6B'),
  /** 血红 */
  blood: hexToLinear('#D63A2A'),
  /** 玉白 */
  jade: hexToLinear('#F4F1E6'),
} as const;
