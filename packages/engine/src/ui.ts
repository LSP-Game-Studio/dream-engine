// 界面层（docs/架构.md §8.1）：把 @dream/ui 交来的绘制清单在最终遍的最上面一次实例化画完。
// 引擎不 import @dream/ui：这里按同样的形状声明一份（和 marks.ts 声明内核的 WorldShape 一样）；
// 实例行的排布见 UI_FIELDS，和 packages/ui/src/draw.ts 逐字段相同（ui.test.ts 读那份源码核对）。
//
// 三张图、一次绘制：
//   小图（不常变的字）—— 复用 labels 的图集（LabelSystem：架子式分配、满了重排、只传画过的那一块），
//                        按清单里的 PaintRequest 画进去、钉住，按编号记它在图集里的位置（一张小表，顶点着色器查）
//   字形（每帧在变的数字）—— 单通道距离场（uiglyphs.ts），规格由清单给，只在第一次用到新字体时画一次
//   界面图集（图标、图片、九宫格）—— 调用方 setSprites 给一张整图
// 这里不碰 GPU：渲染器每帧调 prepare()，再按这里的脏标记传缓冲和贴图。Node 里（测试）没有画布，只记账不画像素。
import { LabelSystem, type LabelPainter, type LabelSprite } from './labels';
import { buildSdf, canvasCoverage, uiGlyphLayout, type UiGlyphAtlasSpec, type UiGlyphCoverage } from './uiglyphs';

/**
 * 实例行的排布（下标）。每行 32 个浮点 = 8 个 vec4：
 *   RECT（xywh，CSS 像素）· CLIP（x0 y0 x1 y1）· FILL（rgba 线性）· UV（图集像素 / 小图编号 / 条的值）·
 *   STYLE（种类, 圆角, 描边宽, 裁剪圆角）· BORDER（rgba）· SHADOW（rgba）· EXTRA（模糊, 下移, 距离场半径, 渐变方向）
 * RECT 的 UV 那一格放渐变的终点色；GLYPH 的 STYLE 描边宽 + BORDER 是距离场往外的描边
 */
export const UI_FIELDS = {
  ROW_FLOATS: 32,
  RECT_X: 0,
  RECT_Y: 1,
  RECT_W: 2,
  RECT_H: 3,
  CLIP_X0: 4,
  CLIP_Y0: 5,
  CLIP_X1: 6,
  CLIP_Y1: 7,
  FILL_R: 8,
  FILL_G: 9,
  FILL_B: 10,
  FILL_A: 11,
  UV_U0: 12,
  UV_V0: 13,
  UV_U1: 14,
  UV_V1: 15,
  STYLE_KIND: 16,
  STYLE_RADIUS: 17,
  STYLE_BORDER: 18,
  STYLE_CLIP_RADIUS: 19,
  BORDER_R: 20,
  BORDER_G: 21,
  BORDER_B: 22,
  BORDER_A: 23,
  SHADOW_R: 24,
  SHADOW_G: 25,
  SHADOW_B: 26,
  SHADOW_A: 27,
  EXTRA_BLUR: 28,
  EXTRA_SHADOW_Y: 29,
  EXTRA_SPREAD: 30,
  EXTRA_GRADIENT: 31,
  GRADIENT_NONE: 0,
  GRADIENT_DOWN: 1,
  GRADIENT_RIGHT: 2,
  KIND_RECT: 0,
  KIND_PAINT: 1,
  KIND_GLYPH: 2,
  KIND_SPRITE: 3,
  KIND_BAR: 4,
  KIND_GRAY: 8,
  BAR_LINE: 0,
  BAR_PIE: 1,
  BAR_PIE_CCW: 2,
} as const;

/** 一张要画进图集的小图（和 @dream/ui 的 PaintRequest 同形） */
export interface UiPaintLike {
  id: number;
  key: string;
  /** CSS 像素 */
  width: number;
  height: number;
  draw: (g: LabelPainter, width: number, height: number, ratio: number) => void;
}

/** 绘制清单（和 @dream/ui 的 DrawList 同形） */
export interface UiDrawListLike {
  version: number;
  instances: Float32Array;
  count: number;
  paints: readonly UiPaintLike[];
  released: readonly string[];
  glyphAtlas?: UiGlyphAtlasSpec | null;
  /** 和 version 为 dirtyBase 的那一张相比改过的行（成对的 [起, 止)）；没给 = 整张都算改过 */
  dirty?: readonly number[];
  dirtyBase?: number;
}

/** 界面图集：一张整图（图标、图片、九宫格）。image 和 pixels 给一样：image 是画布 / 位图（预乘后传），pixels 是 RGBA8（未预乘） */
export interface UiSpriteSheet {
  width: number;
  height: number;
  image?: OffscreenCanvas | HTMLCanvasElement | ImageBitmap;
  pixels?: Uint8Array;
}

export interface UiLayerStats {
  /** 上一帧界面用了几次绘制调用（0 或 1） */
  drawCalls: number;
  /** 上一帧画了几个实例 */
  instances: number;
  /** 上一帧重传实例缓冲的次数（0 或 1：清单的 version 变了才传） */
  instanceUploads: number;
  instanceBytes: number;
  /** 上一帧传了多少贴图字节（小图图集的脏块 + 字形图集 + 界面图集） */
  atlasUploadBytes: number;
  /** 上一帧新画的小图张数、画了多少像素（图集像素 × 4 = 应该上传的字节） */
  painted: number;
  paintedBytes: number;
  /** 上一帧画小图（2D 画布写字）花的时间，毫秒（cpuMs 的一部分） */
  paintMs: number;
  /** 还排着没画的小图（paintBudget 用完了，留到下一帧） */
  queued: number;
  /** 图集里活着的小图数 */
  paints: number;
  /** 上一帧界面层在 CPU 上花的时间（准备 + 上传 + 编码），毫秒 */
  cpuMs: number;
}

interface Entry {
  id: number;
  req: UiPaintLike;
  sprite: LabelSprite | null;
}

export class UiLayer {
  /** 画布像素 ÷ CSS 像素：渲染器每帧按画布写（和贴图标签同一个数，不随 3D 的渲染分辨率变） */
  ratio = 1;
  /** 调试：关掉界面这一遍（量开销用；提交照收，只是不画） */
  enabled = true;
  /**
   * 圆角矩形、条、图集图的四条边和裁剪矩形对齐到画布像素，描边至少一个像素（缺省关）。界面单位不是整数个像素时
   * （缩放 0.88、1.25……）一个像素的框线不发虚、相邻两块之间不漏缝。位置每帧在变的东西会一个像素一个像素地走
   */
  snap = false;
  /** 小图的图集（复用贴图标签的那一套） */
  readonly atlas = new LabelSystem(1024);

  constructor() {
    // 丢掉的小图把格子还回来、新的同尺寸小图直接住进去；只传画过的那几块
    this.atlas.reuseSlots = true;
    // 整屏的面板（成百段字、几块自己画的图）比头顶标签多得多：上限放到 4096（用到才长）
    this.atlas.maxSize = 4096;
    this.atlas.trackRects = true;
  }
  readonly stats: UiLayerStats = { drawCalls: 0, instances: 0, instanceUploads: 0, instanceBytes: 0, atlasUploadBytes: 0, painted: 0, paintedBytes: 0, paintMs: 0, queued: 0, paints: 0, cpuMs: 0 };
  /**
   * 一帧最多画多少小图像素（图集像素）。一下子要画很多字（开一个新面板）时，超出的留到下一帧——那几个字晚一两帧出现，
   * 帧时间不跳。缺省不限；至少画一张（再大也画）
   */
  paintBudget = Infinity;
  /** 画字形覆盖率的函数（测试里换成假的） */
  glyphCoverage: UiGlyphCoverage = canvasCoverage;

  /** @internal 最近交来的清单 */
  list: UiDrawListLike | null = null;
  /** @internal 实例要重传 */
  instancesDirty = false;
  /** @internal 要整张重传（否则只传 uploadRanges 那几段）：中间漏了一张清单、第一次、缓冲重建过 */
  uploadAll = true;
  /** @internal 要传的行段（成对的 [起, 止)），uploadAll 时不看 */
  readonly uploadRanges: number[] = [];
  /** @internal 小图编号 → 图集里的位置：每个编号 4 个浮点（左, 上, 宽, 高；图集像素），宽 0 = 不画 */
  table = new Float32Array(64 * 4);
  /** @internal */
  tableDirty = true;
  /** @internal 字形图集（距离场，单通道）；还没有为 null */
  glyphPixels: Uint8Array | null = null;
  glyphWidth = 1;
  glyphHeight = 1;
  /** @internal 字形图集重画过就加一 */
  glyphVersion = 0;
  /** @internal */
  sprites: UiSpriteSheet | null = null;
  /** @internal */
  spritesVersion = 0;

  private lastVersion = -1;
  /** 交来还没处理的：释放（键）和小图，按交来的先后排着（先后要紧：同一个编号可能先被释放、再给了别的小图） */
  private readonly pending: (UiPaintLike | string)[] = [];
  private readonly entries = new Map<string, Entry>();
  /** 每个编号现在归谁 */
  private readonly owners: (Entry | undefined)[] = [];
  private ratioSeen = -1;
  private repacksSeen = 0;
  private sizeSeen = 0;
  private glyphSpecSeen = -1;

  /**
   * 交一张清单（每帧 ui.draw() 之后调）。version 没变就什么都不做；新的小图、释放的键记下来，
   * 下一次 render 时（像素比已经按画布更新过）画进图集
   */
  submit(list: UiDrawListLike): void {
    this.list = list;
    if (list.version !== this.lastVersion) {
      // 和上一张接得上（dirtyBase 就是上一张的 version）：只记下改过的那几段；接不上就整张传
      const chained = list.dirty !== undefined && list.dirtyBase === this.lastVersion;
      if (!this.instancesDirty) {
        this.uploadAll = false;
        this.uploadRanges.length = 0;
      }
      if (chained && !this.uploadAll) for (let i = 0; i < list.dirty!.length; i++) this.uploadRanges.push(list.dirty![i]!);
      else this.uploadAll = true;
      this.lastVersion = list.version;
      this.instancesDirty = true;
    }
    for (let i = 0; i < list.released.length; i++) this.pending.push(list.released[i]!);
    for (let i = 0; i < list.paints.length; i++) this.pending.push(list.paints[i]!);
  }

  /** 换界面图集（图标、图片、九宫格）。坐标就是 @dream/ui 的 SpriteInfo.x / y */
  setSprites(sheet: UiSpriteSheet): void {
    this.sprites = sheet;
    this.spritesVersion++;
  }

  /** 还排着没处理的小图和释放（paintBudget 留下来的）：大于 0 时调用方要接着出帧 */
  get queued(): number {
    return this.pending.length;
  }

  /** 活着的小图数 */
  get paintCount(): number {
    return this.entries.size;
  }

  /** @internal 渲染器每帧调：释放、按新的像素比重画、画新的小图、整理位置表；字形规格变了重画距离场。返回这一帧新画了几张小图 */
  prepare(): number {
    const sys = this.atlas;
    sys.ratio = this.ratio;
    const px0 = sys.paintedPixels;
    let painted = 0;
    // 像素比变了（换屏、缩放）：已有的全部按新的像素比重画
    if (this.ratioSeen !== this.ratio) {
      this.ratioSeen = this.ratio;
      for (const e of this.entries.values()) {
        e.sprite = this.place(e.req);
        if (this.owners[e.id] === e) this.writeEntry(e.id, e.sprite);
        painted++;
      }
    }
    const r2 = this.ratio * this.ratio;
    let done = 0;
    for (const op of this.pending) {
      // 预算用完：剩下的（连同后面的释放，先后不能乱）留到下一帧
      if (typeof op !== 'string' && painted > 0 && sys.paintedPixels - px0 + op.width * op.height * r2 > this.paintBudget) break;
      done++;
      if (typeof op === 'string') {
        const e = this.entries.get(op);
        if (e === undefined) continue;
        this.entries.delete(op);
        sys.drop(op);
        this.disown(e);
        continue;
      }
      const old = this.entries.get(op.key);
      if (old !== undefined) this.disown(old);
      const e: Entry = { id: op.id, req: op, sprite: this.place(op) };
      this.entries.set(op.key, e);
      // 编号原来的主人还挂着（它的释放没赶上）：顶掉
      const prev = this.owners[op.id];
      if (prev !== undefined && prev !== e && this.entries.get(prev.req.key) === prev) {
        this.entries.delete(prev.req.key);
        sys.drop(prev.req.key);
      }
      this.owners[op.id] = e;
      this.writeEntry(e.id, e.sprite);
      painted++;
    }
    this.pending.splice(0, done);
    // 图集重排过或者加大过：位置全变了，整张表重写
    if (sys.repacks !== this.repacksSeen || sys.version !== this.sizeSeen) {
      this.repacksSeen = sys.repacks;
      this.sizeSeen = sys.version;
      for (const e of this.entries.values()) if (this.owners[e.id] === e) this.writeEntry(e.id, e.sprite);
    }
    const spec = this.list?.glyphAtlas ?? null;
    if (spec !== null && spec.version !== this.glyphSpecSeen) {
      this.glyphSpecSeen = spec.version;
      const layout = uiGlyphLayout(spec);
      const coverage = this.glyphCoverage(spec, layout);
      this.glyphPixels = buildSdf(coverage, layout.width, layout.height, spec.spread);
      this.glyphWidth = layout.width;
      this.glyphHeight = layout.height;
      this.glyphVersion++;
    }
    this.stats.painted = painted;
    this.stats.paintedBytes = (sys.paintedPixels - px0) * 4;
    this.stats.queued = this.pending.length;
    this.stats.paints = this.entries.size;
    return painted;
  }

  /** 编号 id 的小图在图集里的位置（左, 上, 宽, 高；图集像素）；没有为 null */
  paintRect(id: number): [number, number, number, number] | null {
    const o = id * 4;
    if (o + 3 >= this.table.length || this.table[o + 2]! <= 0) return null;
    return [this.table[o]!, this.table[o + 1]!, this.table[o + 2]!, this.table[o + 3]!];
  }

  /** 一个小图不再占它的编号：只有编号还归它时才清表（编号可能已经给了别的小图） */
  private disown(e: Entry): void {
    if (this.owners[e.id] !== e) return;
    this.owners[e.id] = undefined;
    this.writeEntry(e.id, null);
  }

  private place(p: UiPaintLike): LabelSprite | null {
    const s = this.atlas.sprite(p.key, p.width, p.height, p.draw);
    if (s !== null) s.pinned = true;
    return s;
  }

  private writeEntry(id: number, s: LabelSprite | null): void {
    const need = (id + 1) * 4;
    if (need > this.table.length) {
      let cap = this.table.length;
      while (cap < need) cap *= 2;
      const grown = new Float32Array(cap);
      grown.set(this.table);
      this.table = grown;
    }
    const o = id * 4;
    const live = s !== null && !s.dead;
    this.table[o] = live ? s.ax : 0;
    this.table[o + 1] = live ? s.ay : 0;
    this.table[o + 2] = live ? s.pw : 0;
    this.table[o + 3] = live ? s.ph : 0;
    this.tableDirty = true;
  }
}
