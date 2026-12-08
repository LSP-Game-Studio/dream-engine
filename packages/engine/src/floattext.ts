// 伤害数字：字形图集 + 实例化的广告牌。锚点是世界坐标，之后在屏幕空间里飘（上浮、弹跳、淡出都在顶点着色器里按年龄算）。
// 画在后处理之后，不被调色和暗角压；每个字带墨色描边，会心样式在墨边里面再衬一圈朱砂（鎏金的字配朱砂的边）。
// 这里不碰 GPU：图集的像素由 rasterize 给（浏览器里用 2D 画布现画，Node 里测试时换成假的），渲染器负责上传。
// 时间走特效时钟（顿帧时数字照常飘）。
import type { Vec3 } from '@dream/format';
import { PALETTE } from './color';
import { TEXT_INSTANCE_FLOATS } from './shaders';

export interface FloatTextSpawn {
  /** 只能用 setGlyphs 登记过的字（空格不用登记）；没登记的字跳过不画 */
  text: string;
  /** 世界坐标的锚点；之后在屏幕空间里飘，不随锚点动 */
  position: Vec3;
  /** 线性 rgb */
  color: Vec3;
  /** 字高（一个 em），屏幕高度的比例（0.022 在 1080p 下约 24 像素） */
  size: number;
  /** crit：出现时放大弹得更狠、墨边里再衬一圈 rimColor（缺省朱砂）、字身上半截提亮 */
  style: 'normal' | 'crit';
  /** 寿命（秒，特效时钟）；后三分之一淡出 */
  life: number;
  /** 初速度（屏幕高度的比例 / 秒）：x 向右，y 向上；按 FLOAT_TEXT_DRAG 减速 */
  velocity: readonly [number, number];
}

/** 速度阻尼（每秒）：位移 = 初速度 × (1 − e^(−k·t)) / k，总共飘出 初速度 / k */
export const FLOAT_TEXT_DRAG = 3;

/** 图集里一个字格的尺寸（像素）。字按 em 像素的字号画，四周留 pad 给描边和 mip */
export interface GlyphCell {
  em: number;
  pad: number;
  cellW: number;
  cellH: number;
  /** 基线到格子顶边的距离 */
  baseline: number;
}

export const GLYPH_CELL: GlyphCell = { em: 64, pad: 14, cellW: 92, cellH: 96, baseline: 70 };
/** 图集一行放几个字。固定不变：以后追加字时已有的字不挪位置 */
export const ATLAS_COLUMNS = 11;

export interface AtlasLayout {
  cell: GlyphCell;
  columns: number;
  rows: number;
  width: number;
  height: number;
}

/** 放 count 个字的图集有多大 */
export function atlasLayout(count: number, cell: GlyphCell = GLYPH_CELL, columns = ATLAS_COLUMNS): AtlasLayout {
  const rows = Math.max(1, Math.ceil(count / columns));
  return { cell, columns, rows, width: columns * cell.cellW, height: rows * cell.cellH };
}

export interface RasterizedGlyphs {
  /** RGBA8，width × height × 4：R = 字身，G = 字身 + 细边，B = 字身 + 粗边 */
  pixels: Uint8Array;
  /** 每个字的步进（像素，em 字号下） */
  advances: number[];
}

/** 把 chars 按顺序画进图集的格子（第 i 个字在第 i % columns 列、第 floor(i / columns) 行） */
export type GlyphRasterizer = (chars: readonly string[], font: string, layout: AtlasLayout) => Promise<RasterizedGlyphs> | RasterizedGlyphs;

/**
 * 用 2D 画布画图集（OffscreenCanvas，没有就用 DOM 画布）。不引入字体渲染库。
 * 三个通道各画一遍：黑底上用加色混合，粗描边进蓝、细描边进绿、字身进红。
 */
export const canvasRasterizer: GlyphRasterizer = async (chars, font, layout) => {
  const { em, pad, cellW, cellH, baseline } = layout.cell;
  const css = `${em}px ${font}`;
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  if (fonts) {
    try {
      await fonts.load(css, chars.join(''));
    } catch {
      // 字体没加载成也照画：浏览器会回退到别的字体
    }
  }
  let canvas: OffscreenCanvas | HTMLCanvasElement;
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(layout.width, layout.height);
  else {
    canvas = document.createElement('canvas');
    canvas.width = layout.width;
    canvas.height = layout.height;
  }
  const g = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!g) throw new Error('拿不到 2D 画布，画不了字形图集');
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#000';
  g.fillRect(0, 0, layout.width, layout.height);
  g.globalCompositeOperation = 'lighter';
  g.font = css;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.lineJoin = 'round';
  const advances: number[] = [];
  const layers: [string, number][] = [
    ['#00f', em * 0.2],
    ['#0f0', em * 0.075],
    // 字身略加粗：仓库里只有思源宋体的常规字重，数字要在乱战里一眼读出来
    ['#f00', em * 0.03],
  ];
  chars.forEach((ch, i) => {
    const cx = (i % layout.columns) * cellW;
    const cy = Math.floor(i / layout.columns) * cellH;
    advances.push(g.measureText(ch).width);
    g.save();
    g.beginPath();
    g.rect(cx, cy, cellW, cellH);
    g.clip();
    for (const [color, width] of layers) {
      g.strokeStyle = color;
      g.fillStyle = color;
      g.lineWidth = width;
      g.strokeText(ch, cx + pad, cy + baseline);
      g.fillText(ch, cx + pad, cy + baseline);
    }
    g.restore();
  });
  const image = g.getImageData(0, 0, layout.width, layout.height);
  return { pixels: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength), advances };
};

interface Glyph {
  /** 在图集里的第几格 */
  index: number;
  /** 步进，em */
  advance: number;
}

export interface GlyphAtlas {
  pixels: Uint8Array;
  width: number;
  height: number;
}

/** 空格的步进（em） */
const SPACE_ADVANCE = 0.3;
/** 字间距（em）：描边会让字挤在一起，略放开一点 */
const LETTER_SPACING = 0.03;

export class FloatTextSystem {
  /** 字形实例的上限：到了就不再接新的数字（500 个五位数 = 2500 个字形） */
  maxGlyphs = 16384;
  /** 墨边的颜色（线性 rgb） */
  inkColor: Vec3 = PALETTE.ink;
  /**
   * 会心样式那圈衬边的颜色（线性 rgb）。缺省朱砂：配鎏金的字身。
   * 它也会填进笔画之间的缝里，所以要和字身的颜色拉开——字身用朱砂时把它换成鎏金
   */
  rimColor: Vec3 = PALETTE.cinnabar;
  /** 当前的图集；还没登记过字时为 null。渲染器看 atlasVersion 变了就重新上传 */
  atlas: GlyphAtlas | null = null;
  atlasVersion = 0;
  /** 特效时钟的当前读数（秒）；场上没有数字时归零 */
  time = 0;

  private fontFamily = 'serif';
  private readonly chars: string[] = [];
  private readonly glyphs = new Map<string, Glyph>();
  private readonly missing = new Set<string>();
  private data = new Float32Array(1024 * TEXT_INSTANCE_FLOATS);
  private glyphCount = 0;
  private dirty = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly rasterize: GlyphRasterizer = canvasRasterizer) {}

  /** 当前字体（CSS 的 font-family 写法） */
  get font(): string {
    return this.fontFamily;
  }

  /**
   * 换字体：传已经加载好的字体名（CSS 的 font-family 写法，例如 '"Source Han Serif CN", serif'）。
   * 已登记的字用新字体重画。
   */
  setFont(family: string): Promise<void> {
    if (family === this.fontFamily) return this.pending;
    this.fontFamily = family;
    return this.rebuild();
  }

  /** 登记要用到的字（数字、标点和几个汉字）；重复调用取并集。等它完成后这些字才画得出来 */
  setGlyphs(chars: string): Promise<void> {
    let added = false;
    for (const ch of chars) {
      if (ch === ' ' || this.chars.includes(ch)) continue;
      this.chars.push(ch);
      added = true;
    }
    return added ? this.rebuild() : this.pending;
  }

  /** 这个字登记过、并且已经画进图集了吗 */
  has(ch: string): boolean {
    return ch === ' ' || this.glyphs.has(ch);
  }

  /** 一行字的宽度（em）。没登记的字不算 */
  measure(text: string): number {
    let w = 0;
    for (const ch of text) {
      if (ch === ' ') w += SPACE_ADVANCE;
      else {
        const g = this.glyphs.get(ch);
        if (g) w += g.advance + LETTER_SPACING;
      }
    }
    return w;
  }

  /** 放一个数字。字以锚点为中心横排，基线在锚点上 */
  spawn(s: FloatTextSpawn): void {
    const glyphs = this.glyphs;
    let total = 0;
    let n = 0;
    for (const ch of s.text) {
      if (ch === ' ') {
        total += SPACE_ADVANCE;
        continue;
      }
      const g = glyphs.get(ch);
      if (!g) {
        if (!this.missing.has(ch)) {
          this.missing.add(ch);
          console.warn(`[engine] 伤害数字用到了没登记的字：${ch}（先调 floatText.setGlyphs）`);
        }
        continue;
      }
      total += g.advance + LETTER_SPACING;
      n++;
    }
    if (n === 0 || this.glyphCount + n > this.maxGlyphs) return;
    const need = (this.glyphCount + n) * TEXT_INSTANCE_FLOATS;
    if (need > this.data.length) {
      const grown = new Float32Array(Math.max(need, this.data.length * 2));
      grown.set(this.data);
      this.data = grown;
    }
    const d = this.data;
    const { em, pad, cellW, cellH, baseline } = GLYPH_CELL;
    const crit = s.style === 'crit' ? 1 : 0;
    let pen = -(total - LETTER_SPACING) / 2;
    for (const ch of s.text) {
      if (ch === ' ') {
        pen += SPACE_ADVANCE;
        continue;
      }
      const g = glyphs.get(ch);
      if (!g) continue;
      const o = this.glyphCount++ * TEXT_INSTANCE_FLOATS;
      d[o] = s.position[0];
      d[o + 1] = s.position[1];
      d[o + 2] = s.position[2];
      d[o + 3] = this.time;
      d[o + 4] = s.velocity[0];
      d[o + 5] = s.velocity[1];
      d[o + 6] = Math.max(s.life, 1e-3);
      d[o + 7] = s.size;
      // 这个字的四边形（em，相对整行的中心和基线）：盖住图集里的整个格子
      d[o + 8] = pen - pad / em;
      d[o + 9] = -(cellH - baseline) / em;
      d[o + 10] = cellW / em;
      d[o + 11] = cellH / em;
      // 图集里的格子（像素）：左、上、右、下
      const cx = (g.index % ATLAS_COLUMNS) * cellW;
      const cy = Math.floor(g.index / ATLAS_COLUMNS) * cellH;
      d[o + 12] = cx;
      d[o + 13] = cy;
      d[o + 14] = cx + cellW;
      d[o + 15] = cy + cellH;
      d[o + 16] = s.color[0];
      d[o + 17] = s.color[1];
      d[o + 18] = s.color[2];
      d[o + 19] = crit;
      pen += g.advance + LETTER_SPACING;
    }
    this.dirty = true;
  }

  /** 场上的字形实例数（一个数字有几个字就占几个） */
  get count(): number {
    return this.glyphCount;
  }

  clear(): void {
    if (this.glyphCount > 0) this.dirty = true;
    this.glyphCount = 0;
    this.time = 0;
  }

  /** 推进时钟，清掉到寿命的字。dt 用特效时钟 */
  update(dt: number): void {
    if (this.glyphCount === 0) {
      this.time = 0;
      return;
    }
    this.time += dt;
    const d = this.data;
    const now = this.time;
    const n = this.glyphCount;
    // 保持顺序地压缩：后放的数字始终画在先放的上面
    let w = 0;
    for (let i = 0; i < n; i++) {
      const o = i * TEXT_INSTANCE_FLOATS;
      if (now - d[o + 3]! >= d[o + 6]!) continue;
      if (w !== i) d.copyWithin(w * TEXT_INSTANCE_FLOATS, o, o + TEXT_INSTANCE_FLOATS);
      w++;
    }
    if (w !== n) {
      this.glyphCount = w;
      this.dirty = true;
    }
  }

  /** @internal 实例数组；dirty 表示自上次 build 以来内容变过（要重新上传） */
  build(): { data: Float32Array; count: number; dirty: boolean } {
    const dirty = this.dirty;
    this.dirty = false;
    return { data: this.data, count: this.glyphCount, dirty };
  }

  private rebuild(): Promise<void> {
    // 串行：前一次还没画完时排在它后面，免得旧的结果盖掉新的
    const previous = this.pending.catch(() => undefined);
    this.pending = previous.then(async () => {
      const chars = this.chars.slice();
      const font = this.fontFamily;
      if (chars.length === 0) return;
      const layout = atlasLayout(chars.length);
      const out = await this.rasterize(chars, font, layout);
      const em = layout.cell.em;
      chars.forEach((ch, i) => this.glyphs.set(ch, { index: i, advance: (out.advances[i] ?? em * 0.5) / em }));
      this.atlas = { pixels: out.pixels, width: layout.width, height: layout.height };
      this.atlasVersion++;
      this.missing.clear();
    });
    return this.pending;
  }
}
