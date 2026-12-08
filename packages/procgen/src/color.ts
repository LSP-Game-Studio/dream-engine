// 颜色：一切颜色都从《东方美术规范》的 8 色板派生，禁止自由选色。
// 混色在 sRGB 空间里做（符合调色直觉），对外一律给线性值。
import type { Col } from './math';
import type { Rng } from './rng';

type Srgb = [number, number, number];

const hex = (h: string): Srgb => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const toLinear1 = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const toSrgb1 = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

export const srgbToLinear = (c: Srgb): Col => [toLinear1(c[0]), toLinear1(c[1]), toLinear1(c[2])];
export const linearToSrgb = (c: Col): Srgb => [toSrgb1(c[0]), toSrgb1(c[1]), toSrgb1(c[2])];

/** 8 色板，sRGB */
const P = {
  ink: hex('#1C1C1C'), // 墨黑
  paper: hex('#EDE3CF'), // 宣纸
  cinnabar: hex('#C3272B'), // 朱砂
  gold: hex('#C9A227'), // 鎏金
  bamboo: hex('#6B8E5A'), // 竹青
  indigo: hex('#3A4A6B'), // 黛蓝
  blood: hex('#D63A2A'), // 血红
  jade: hex('#F4F1E6'), // 玉白
} as const;

/** 按权重混多种色板色（sRGB 空间），返回线性值 */
function blend(...parts: [Srgb, number][]): Col {
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  for (const [c, k] of parts) {
    r += c[0] * k;
    g += c[1] * k;
    b += c[2] * k;
    w += k;
  }
  return srgbToLinear([r / w, g / w, b / w]);
}

/** 色板原色（线性） */
export const palette = {
  ink: srgbToLinear(P.ink),
  paper: srgbToLinear(P.paper),
  cinnabar: srgbToLinear(P.cinnabar),
  gold: srgbToLinear(P.gold),
  bamboo: srgbToLinear(P.bamboo),
  indigo: srgbToLinear(P.indigo),
  blood: srgbToLinear(P.blood),
  jade: srgbToLinear(P.jade),
} as const;

/**
 * 材质色调。全部是色板色的混合，饱和度压低：
 * 木、石、土这些大面积色只用 墨黑 / 宣纸 加一点暖色或冷色（60%）；
 * 朱砂、竹青、黛蓝做成片的辅色（30%）；鎏金、血红、玉白只点在小面积上（10%）。
 */
export const tone = {
  // 木：墨 + 宣纸打底，朱砂和鎏金给一点暖
  woodDark: blend([P.ink, 0.6], [P.paper, 0.14], [P.cinnabar, 0.13], [P.gold, 0.13]),
  wood: blend([P.ink, 0.45], [P.paper, 0.3], [P.cinnabar, 0.11], [P.gold, 0.14]),
  woodLight: blend([P.ink, 0.27], [P.paper, 0.49], [P.cinnabar, 0.08], [P.gold, 0.16]),
  /** 新砍开的木茬（削尖的桩头、断口） */
  woodCut: blend([P.ink, 0.06], [P.paper, 0.66], [P.gold, 0.22], [P.cinnabar, 0.06]),
  /** 风化发灰的旧木 */
  woodGrey: blend([P.ink, 0.42], [P.paper, 0.4], [P.indigo, 0.12], [P.gold, 0.06]),
  bark: blend([P.ink, 0.62], [P.paper, 0.16], [P.cinnabar, 0.1], [P.gold, 0.06], [P.indigo, 0.06]),
  // 石：宣纸 + 墨，带一点黛蓝的冷
  stoneDark: blend([P.ink, 0.5], [P.paper, 0.3], [P.indigo, 0.2]),
  stone: blend([P.ink, 0.36], [P.paper, 0.44], [P.indigo, 0.2]),
  stoneLight: blend([P.ink, 0.2], [P.paper, 0.62], [P.indigo, 0.18]),
  moss: blend([P.bamboo, 0.6], [P.ink, 0.25], [P.paper, 0.15]),
  // 土
  earth: blend([P.ink, 0.3], [P.paper, 0.48], [P.gold, 0.16], [P.cinnabar, 0.06]),
  earthDark: blend([P.ink, 0.46], [P.paper, 0.34], [P.gold, 0.14], [P.cinnabar, 0.06]),
  earthLight: blend([P.ink, 0.16], [P.paper, 0.64], [P.gold, 0.16], [P.cinnabar, 0.04]),
  grass: blend([P.bamboo, 0.5], [P.paper, 0.3], [P.ink, 0.12], [P.gold, 0.08]),
  // 地面（水墨的画法：宣纸打底，深浅靠墨）
  /** 院内夯土的亮处：发暖的宣纸 */
  groundPaper: blend([P.paper, 0.7], [P.ink, 0.17], [P.gold, 0.1], [P.cinnabar, 0.03]),
  /** 夯土的湿处、暗处 */
  groundDamp: blend([P.paper, 0.5], [P.ink, 0.33], [P.gold, 0.09], [P.indigo, 0.08]),
  /** 踩白了的路 */
  groundPath: blend([P.paper, 0.84], [P.ink, 0.08], [P.gold, 0.08]),
  /** 院外的草地：竹青压灰 */
  groundGrass: blend([P.bamboo, 0.44], [P.paper, 0.3], [P.ink, 0.2], [P.indigo, 0.06]),
  groundGrassDark: blend([P.bamboo, 0.4], [P.ink, 0.31], [P.paper, 0.21], [P.indigo, 0.08]),
  /** 散落的草屑 */
  groundStraw: blend([P.gold, 0.42], [P.paper, 0.34], [P.ink, 0.24]),
  /** 火光照到的地面：发亮的鎏金暖色 */
  groundFirelight: blend([P.paper, 0.46], [P.gold, 0.44], [P.cinnabar, 0.1]),
  /** 墙根、杂物脚下积的深色 */
  groundGrime: blend([P.ink, 0.62], [P.paper, 0.24], [P.indigo, 0.14]),
  // 茅草、麻布、绳
  thatch: blend([P.gold, 0.4], [P.paper, 0.4], [P.ink, 0.2]),
  thatchDark: blend([P.gold, 0.32], [P.paper, 0.24], [P.ink, 0.44]),
  straw: blend([P.gold, 0.36], [P.paper, 0.52], [P.ink, 0.12]),
  cloth: blend([P.paper, 0.72], [P.ink, 0.18], [P.gold, 0.1]),
  clothDark: blend([P.paper, 0.48], [P.ink, 0.4], [P.gold, 0.12]),
  rope: blend([P.paper, 0.5], [P.gold, 0.24], [P.ink, 0.26]),
  // 辅色
  banner: blend([P.cinnabar, 0.9], [P.ink, 0.1]),
  bannerDark: blend([P.cinnabar, 0.62], [P.ink, 0.38]),
  bamboo: blend([P.bamboo, 0.86], [P.paper, 0.14]),
  bambooDark: blend([P.bamboo, 0.62], [P.ink, 0.38]),
  bambooLight: blend([P.bamboo, 0.6], [P.paper, 0.26], [P.gold, 0.14]),
  pine: blend([P.bamboo, 0.44], [P.indigo, 0.26], [P.ink, 0.3]),
  pineLight: blend([P.bamboo, 0.58], [P.indigo, 0.16], [P.ink, 0.12], [P.paper, 0.14]),
  indigoCloth: blend([P.indigo, 0.8], [P.ink, 0.2]),
  // 金属
  iron: blend([P.ink, 0.62], [P.indigo, 0.26], [P.paper, 0.12]),
  ironLight: blend([P.ink, 0.34], [P.indigo, 0.26], [P.paper, 0.4]),
  steel: blend([P.jade, 0.62], [P.indigo, 0.24], [P.ink, 0.14]),
  steelEdge: blend([P.jade, 0.9], [P.indigo, 0.1]),
  gold: blend([P.gold, 0.9], [P.ink, 0.1]),
  goldDark: blend([P.gold, 0.62], [P.ink, 0.38]),
  // 火
  ember: blend([P.blood, 0.7], [P.ink, 0.3]),
  flameOuter: blend([P.blood, 0.86], [P.gold, 0.14]),
  flameMid: blend([P.gold, 0.7], [P.blood, 0.3]),
  flameCore: blend([P.jade, 0.6], [P.gold, 0.4]),
  ash: blend([P.ink, 0.72], [P.paper, 0.22], [P.indigo, 0.06]),
  ink: blend([P.ink, 0.92], [P.indigo, 0.08]),
  inkSoft: blend([P.ink, 0.74], [P.paper, 0.16], [P.indigo, 0.1]),
  paper: srgbToLinear(P.paper),
  jade: srgbToLinear(P.jade),
} as const;

/** 线性空间里两色插值 */
export const mix = (a: Col, b: Col, t: number): Col => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** 整体提亮 / 压暗（k>1 提亮），不改色相 */
export const shade = (c: Col, k: number): Col => [Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)];

/** 手工感：亮度随机浮动 ±amount（相对值），每块木板、每根原木调一次 */
export function vary(c: Col, rng: Rng, amount = 0.12): Col {
  return shade(c, 1 + rng.range(-amount, amount));
}

/** 在几个色之间随机取一个带浮动的 */
export function pick(rng: Rng, colors: readonly Col[], amount = 0.08): Col {
  const c = colors[rng.int(0, colors.length - 1)]!;
  return vary(c, rng, amount);
}
