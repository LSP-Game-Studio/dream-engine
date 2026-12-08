// 界面的字形图集：单通道的有向距离场（SDF）。
//
// 为什么不用伤害数字那种按字号画的位图格子：界面的数字有十几种字号（顶栏、角标、倒计时、列表里的序号），
// 设备像素比从 1 到 3，还有 scale（1u 等于几个 CSS 像素）。位图格子要按（字号 × 像素比）各画一套，
// 换一档就是一次重画 + 上传；SDF 一张图管所有大小：em 48 像素画一次，放大缩小都在片元里按距离重新抗锯齿，
// 换 scale、换像素比、字号做过渡都不碰贴图。代价：小于 ~11 像素的字比浏览器 hinting 过的位图略软，
// 细笔画的汉字会糊——所以这条路只给数字、倒计时这种短字；一段中文走 2D 画布画的小图（labels 那一套）。
//
// 做法：2D 画布按 em 像素把每个字画成覆盖率（alpha），再做两遍欧氏距离变换（Felzenszwalb）得到到边的距离，
// 编码成 0.5 + 距离 / (2 × spread)（里面为正）。这里不碰 GPU；Node 里（测试）覆盖率由调用方给。
import { atlasLayout, type AtlasLayout } from './floattext';

/** 字形图集的规格（和 @dream/ui 的 GlyphAtlasSpec 同形：引擎不 import 那个包） */
export interface UiGlyphAtlasSpec {
  version: number;
  faces: readonly { family: string; weight: number }[];
  chars: readonly string[];
  em: number;
  pad: number;
  cellW: number;
  cellH: number;
  baseline: number;
  columns: number;
  spread: number;
}

/** 覆盖率：width × height 个 0–255，第 f 种字体第 i 个字画在第 (f × 字数 + i) 格，字的左边对着 pad、基线对着 baseline */
export type UiGlyphCoverage = (spec: UiGlyphAtlasSpec, layout: AtlasLayout) => Uint8Array;

/** 规格 → 图集多大 */
export function uiGlyphLayout(spec: UiGlyphAtlasSpec): AtlasLayout {
  const count = Math.max(1, spec.faces.length * spec.chars.length);
  return atlasLayout(count, { em: spec.em, pad: spec.pad, cellW: spec.cellW, cellH: spec.cellH, baseline: spec.baseline }, spec.columns);
}

/** 用 2D 画布画覆盖率（字体要事先加载好：这里同步画，不等字体） */
export const canvasCoverage: UiGlyphCoverage = (spec, layout) => {
  let canvas: OffscreenCanvas | HTMLCanvasElement;
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(layout.width, layout.height);
  else {
    canvas = document.createElement('canvas');
    canvas.width = layout.width;
    canvas.height = layout.height;
  }
  const g = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!g) throw new Error('拿不到 2D 画布，画不了界面的字形图集');
  g.clearRect(0, 0, layout.width, layout.height);
  g.fillStyle = '#fff';
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  const n = spec.chars.length;
  spec.faces.forEach((face, f) => {
    g.font = `${face.weight} ${spec.em}px ${face.family}`;
    spec.chars.forEach((ch, i) => {
      const cell = f * n + i;
      const cx = (cell % spec.columns) * spec.cellW;
      const cy = Math.floor(cell / spec.columns) * spec.cellH;
      g.save();
      g.beginPath();
      g.rect(cx, cy, spec.cellW, spec.cellH);
      g.clip();
      g.fillText(ch, cx + spec.pad, cy + spec.baseline);
      g.restore();
    });
  });
  const img = g.getImageData(0, 0, layout.width, layout.height).data;
  const out = new Uint8Array(layout.width * layout.height);
  for (let i = 0; i < out.length; i++) out[i] = img[i * 4 + 3]!;
  return out;
};

const INF = 1e20;

/** 一维的平方距离变换（Felzenszwalb & Huttenlocher），原地改 grid 里从 offset 起、步长 stride 的 length 个数 */
function edt1d(grid: Float64Array, offset: number, stride: number, length: number, f: Float64Array, v: Uint16Array, z: Float64Array): void {
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  f[0] = grid[offset]!;
  for (let q = 1, k = 0, s = 0; q < length; q++) {
    f[q] = grid[offset + q * stride]!;
    const q2 = q * q;
    do {
      const r = v[k]!;
      s = (f[q]! - f[r]! + q2 - r * r) / (q - r) / 2;
    } while (s <= z[k]! && --k > -1);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  for (let q = 0, k = 0; q < length; q++) {
    while (z[k + 1]! < q) k++;
    const r = v[k]!;
    const d = q - r;
    grid[offset + q * stride] = f[r]! + d * d;
  }
}

function edt2d(grid: Float64Array, width: number, height: number, f: Float64Array, v: Uint16Array, z: Float64Array): void {
  for (let x = 0; x < width; x++) edt1d(grid, x, width, height, f, v, z);
  for (let y = 0; y < height; y++) edt1d(grid, y * width, 1, width, f, v, z);
}

/**
 * 覆盖率 → 距离场（0–255）。半覆盖的像素按覆盖率给亚像素的初值（tiny-sdf 的做法），边缘不起台阶。
 * 编码：0.5 + 有向距离 / (2 × spread)，里面为正；128 附近是字的边
 */
export function buildSdf(coverage: Uint8Array, width: number, height: number, spread: number): Uint8Array {
  const n = width * height;
  const outer = new Float64Array(n);
  const inner = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = coverage[i]! / 255;
    if (a >= 1) {
      outer[i] = 0;
      inner[i] = INF;
    } else if (a <= 0) {
      outer[i] = INF;
      inner[i] = 0;
    } else {
      const d = 0.5 - a;
      outer[i] = d > 0 ? d * d : 0;
      inner[i] = d < 0 ? d * d : 0;
    }
  }
  const m = Math.max(width, height);
  const f = new Float64Array(m);
  const v = new Uint16Array(m);
  const z = new Float64Array(m + 1);
  edt2d(outer, width, height, f, v, z);
  edt2d(inner, width, height, f, v, z);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    // 外面为正的距离（像素）
    const d = Math.sqrt(outer[i]!) - Math.sqrt(inner[i]!);
    const e = 0.5 - d / (2 * spread);
    out[i] = Math.round(Math.min(1, Math.max(0, e)) * 255);
  }
  return out;
}
