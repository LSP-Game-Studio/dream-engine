// 屏幕空间的贴图标签（2026-11 手机性能：头顶那一层交给显卡画）：名字、状态字、"起"字倒计时、台词气泡、精英词缀……
// 每个标签是一张小图：调用方用 2D 画布画（按 CSS 像素画，这里乘上画布的像素比），按"键"缓存在一张图集里；
// 每帧把要画的标签放进各自的一层（锚点是世界坐标，偏移是 CSS 像素），渲染器在最终遍一次实例化画完，大小不随距离变。
// 图集满了：丢掉最近两帧没用到的、把还在用的重新排一遍（重画）；还放不下就把图集加大一档（最大 maxSize），再放不下这一个不画。
// 这里不碰 GPU：图集的像素在 2D 画布上（OffscreenCanvas，没有就用 DOM 画布），渲染器只把变了的那一块传上去。
// Node 里（测试）没有画布：标签照样分配格子、记实例，只是不画像素。
import { LABEL_INSTANCE_FLOATS } from './shaders';

/** 2D 画布的上下文（OffscreenCanvas 的或 DOM 画布的） */
export type LabelPainter = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/**
 * 画一个标签：g 已经平移、缩放好，按 CSS 像素在 (0, 0)–(w, h) 里画。ratio 是缩放的倍数——
 * 2D 画布的 shadowBlur / shadowOffset 不跟着变换走，要自己乘
 */
export type LabelDraw = (g: LabelPainter, w: number, h: number, ratio: number) => void;

/** 图集里一个标签 */
export class LabelSprite {
  /** @internal 在图集里的位置和大小（图集像素） */
  ax = 0;
  ay = 0;
  pw = 0;
  ph = 0;
  /** @internal 画它时的像素比 */
  ratio = 1;
  /** @internal 最近一次用到它的帧 */
  used = 0;
  /** @internal 被挤出图集了（还拿着它的实例不画） */
  dead = false;
  /**
   * （界面层追加）钉住：重排时不看"最近两帧用没用到"，一直留着，直到 LabelSystem.drop(键)。
   * 界面的小图不是每帧都重新取一遍（取的那一刻才算用到），不钉住会被当成没人用挤掉
   */
  pinned = false;
  /** @internal（界面层追加）占着哪一层架子、占了多宽（含缝；拿空当时可能比 pw + 缝 宽）：丢掉时把这一段还给架子 */
  shelf: Shelf | null = null;
  slotW = 0;

  /** @internal */
  constructor(
    readonly key: string,
    /** CSS 像素 */
    readonly width: number,
    readonly height: number,
    /** @internal */
    readonly draw: LabelDraw,
  ) {}
}

interface Put {
  sprite: LabelSprite;
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  opacity: number;
  /** 屏幕坐标的（putScreen）：x, y 是左上角（CSS 像素），不投影 */
  screen: boolean;
  /** 屏幕坐标的：绕小图中心的缩放、转角（弧度，顺时针） */
  scale: number;
  angle: number;
}

/** 一层标签：调用方每帧 begin() 再 put()；层与层按 order 叠（大的在上），同一层按 put 的先后 */
export class LabelLayer {
  /** @internal */
  readonly puts: Put[] = [];
  /** @internal */
  count = 0;
  /** @internal */
  removed = false;

  /** @internal */
  constructor(
    private readonly system: LabelSystem,
    readonly order: number,
  ) {}

  /** 这一帧重新开始（上一帧放的全部收掉） */
  begin(): void {
    if (this.count > 0) this.system.dirty = true;
    this.count = 0;
  }

  /**
   * 放一个标签：锚点 (x, y, z) 是世界坐标；(dx, dy) 是标签左上角相对锚点投影的偏移（CSS 像素，y 向下）。
   * 锚点在相机后面的不画
   */
  put(sprite: LabelSprite, x: number, y: number, z: number, dx: number, dy: number, opacity = 1): void {
    this.push(sprite, x, y, z, dx, dy, opacity, false);
  }

  /**
   * 放一个屏幕坐标的标签（2026-11 界面渲染优化）：(x, y) 是小图左上角在画布上的位置（CSS 像素，左上为原点）——
   * 位置由调用方自己算好（防重叠、命中测试都在 JS 里按同一份矩形做），渲染器不投影，按画布像素对齐到整像素。
   * scale / angle（界面渲染优化第二轮）：绕小图中心缩放、转（弧度，顺时针——屏幕的 y 朝下）：告急方位标的脉动、来袭三角的朝向
   */
  putScreen(sprite: LabelSprite, x: number, y: number, opacity = 1, scale = 1, angle = 0): void {
    this.push(sprite, x, y, 0, 0, 0, opacity, true, scale, angle);
  }

  private push(sprite: LabelSprite, x: number, y: number, z: number, dx: number, dy: number, opacity: number, screen: boolean, scale = 1, angle = 0): void {
    if (sprite.dead || opacity <= 0) return;
    let p = this.puts[this.count];
    if (p === undefined) {
      p = { sprite, x, y, z, dx, dy, opacity, screen, scale, angle };
      this.puts.push(p);
    } else {
      p.scale = scale;
      p.angle = angle;
      p.sprite = sprite;
      p.x = x;
      p.y = y;
      p.z = z;
      p.dx = dx;
      p.dy = dy;
      p.opacity = opacity;
      p.screen = screen;
    }
    this.count++;
    this.system.dirty = true;
  }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.count = 0;
    this.system.dropLayer(this);
  }
}

/** 图集的一块画布（2D）；Node 里为 null */
interface Surface {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  g: LabelPainter;
}

function makeSurface(size: number): Surface | null {
  let canvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(size, size);
  else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    if (typeof c.getContext !== 'function') return null;
    c.width = size;
    c.height = size;
    canvas = c;
  }
  if (canvas === null) return null;
  const g = canvas.getContext('2d') as LabelPainter | null;
  return g === null ? null : { canvas, g };
}

interface Shelf {
  y: number;
  h: number;
  x: number;
  /** （界面层追加）丢掉的标签空出来的段，按 x 排、相邻的合并 */
  free: { x: number; w: number }[];
}

/** 格子之间留的缝（图集像素）：线性采样不串到隔壁 */
const GAP = 2;

export class LabelSystem {
  /** 画布的像素比（画布像素 ÷ CSS 像素）。渲染器每帧按画布的尺寸写；标签按它画，换了下次用到时重画 */
  ratio = 1;
  /** 图集的边长上限（像素） */
  maxSize = 2048;
  /** @internal 实例变过（要重新上传） */
  dirty = false;
  /** @internal 图集变了的那一块（图集像素）；没变为 null。渲染器传完清掉 */
  damage: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** @internal 图集整个重建过（换了尺寸）：渲染器重建贴图 */
  version = 0;
  /** 一共重排过几次、加大过几次（读数） */
  repacks = 0;
  /**
   * （界面层追加）丢掉 / 换掉的标签把它那一格还给架子，之后尺寸合适的新标签直接住进去（不用等重排）。
   * 缺省关：头顶标签照旧（它们不丢，满了靠重排挤掉没用到的）；界面层打开
   */
  reuseSlots = false;
  /** （界面层追加）也记下画过的每一块（不只是并起来的一大块）：渲染器只传画过的那几块 */
  trackRects = false;
  /** @internal 画过的每一块（图集像素），trackRects 时才记；渲染器传完清掉 */
  damageRects: { x0: number; y0: number; x1: number; y1: number }[] = [];
  /** @internal 整张都脏了（重排过）：damageRects 里只有整张那一块，之后画的不再另记；渲染器传完清掉 */
  damageFull = false;
  /** 住进空当的次数、一共画过的像素数（读数） */
  slotReuses = 0;
  paintedPixels = 0;

  private surface: Surface | null | undefined;
  private sizePx: number;
  private shelves: Shelf[] = [];
  private bottom = 0;
  private readonly sprites = new Map<string, LabelSprite>();
  private readonly layers: LabelLayer[] = [];
  private frame = 1;
  private data = new Float32Array(64 * LABEL_INSTANCE_FLOATS);
  private instanceCount = 0;

  constructor(size = 1024) {
    this.sizePx = size;
  }

  /** 图集的边长（像素） */
  get size(): number {
    return this.sizePx;
  }

  /** 缓存里有几个标签 */
  get cached(): number {
    return this.sprites.size;
  }

  /** 这一帧画几个 */
  get count(): number {
    return this.instanceCount;
  }

  /** @internal 图集的画布（Node 里为 null） */
  get canvas(): OffscreenCanvas | HTMLCanvasElement | null {
    return this.painter()?.canvas ?? null;
  }

  /** 新开一层 */
  layer(order = 0): LabelLayer {
    const l = new LabelLayer(this, order);
    this.layers.push(l);
    this.layers.sort((a, b) => a.order - b.order);
    return l;
  }

  /** @internal */
  dropLayer(l: LabelLayer): void {
    const i = this.layers.indexOf(l);
    if (i >= 0) this.layers.splice(i, 1);
    this.dirty = true;
  }

  /** 量一行字的宽度（CSS 像素）。font 是 CSS 的 font 写法（"700 18px serif"）；Node 里按字号乘字数估 */
  measure(font: string, text: string): number {
    const s = this.painter();
    if (s === null) {
      const m = /(\d+(?:\.\d+)?)px/.exec(font);
      return (m === null ? 16 : Number(m[1])) * [...text].length;
    }
    if (s.g.font !== font) s.g.font = font;
    return s.g.measureText(text).width;
  }

  /**
   * 取一个标签：同一个键缓存着（内容和样式都要编进键里）；没有就按 (w, h) 的 CSS 像素大小分一格、调 draw 画。
   * 图集实在放不下时返回 null（这一帧不画它）
   */
  sprite(key: string, w: number, h: number, draw: LabelDraw): LabelSprite | null {
    let s = this.sprites.get(key);
    if (s !== undefined && s.ratio === this.ratio && s.width === w && s.height === h) {
      s.used = this.frame;
      return s;
    }
    if (s !== undefined) {
      // 像素比换了（渲染分辨率调过）或大小变了：旧的作废（那一格等下次重排时收回），换一格重画
      s.dead = true;
      this.sprites.delete(key);
      this.release(s);
    }
    s = new LabelSprite(key, w, h, draw);
    s.used = this.frame;
    if (!this.place(s)) {
      this.repack();
      if (!this.place(s)) {
        if (this.sizePx * 2 > this.maxSize) return null;
        this.sizePx *= 2;
        this.surface = undefined;
        this.version++;
        this.repack();
        if (!this.place(s)) return null;
      }
    }
    this.sprites.set(key, s);
    this.paint(s);
    return s;
  }

  /** （界面层追加）丢掉一个：之后取同一个键要重画；它的格子在下一次重排时收回 */
  drop(key: string): void {
    const s = this.sprites.get(key);
    if (s === undefined) return;
    s.dead = true;
    s.pinned = false;
    this.sprites.delete(key);
    this.release(s);
  }

  /** 把一个标签占的那一段还给它的架子（reuseSlots 时）：和左右的空当合并；挨着架子末尾的直接退回去 */
  private release(s: LabelSprite): void {
    const sh = s.shelf;
    s.shelf = null;
    if (!this.reuseSlots || sh === null || s.slotW <= 0) return;
    const f = sh.free;
    let i = 0;
    while (i < f.length && f[i]!.x < s.ax) i++;
    f.splice(i, 0, { x: s.ax, w: s.slotW });
    if (i + 1 < f.length && f[i]!.x + f[i]!.w === f[i + 1]!.x) {
      f[i]!.w += f[i + 1]!.w;
      f.splice(i + 1, 1);
    }
    if (i > 0 && f[i - 1]!.x + f[i - 1]!.w === f[i]!.x) {
      f[i - 1]!.w += f[i]!.w;
      f.splice(i, 1);
      i--;
    }
    const last = f[f.length - 1];
    if (last !== undefined && last.x + last.w === sh.x) {
      sh.x = last.x;
      f.pop();
    }
  }

  /** 全部丢掉（换场景时可以调；不调也行，用不到的满了自然挤出去） */
  clear(): void {
    for (const s of this.sprites.values()) s.dead = true;
    this.sprites.clear();
    this.shelves = [];
    this.bottom = 0;
    this.dirty = true;
  }

  /** （界面层追加）图集里已经开出去的高度（像素）：没重排、没加大时只会因为开新架子而涨 */
  get used(): number {
    return this.bottom;
  }

  /** @internal 实例数组（每帧渲染器调一次）：按层的先后串起来，图集坐标归一化 */
  build(): { data: Float32Array; count: number; dirty: boolean } {
    this.frame++;
    const dirty = this.dirty;
    if (!dirty) return { data: this.data, count: this.instanceCount, dirty: false };
    this.dirty = false;
    let n = 0;
    for (const l of this.layers) n += l.count;
    if (n * LABEL_INSTANCE_FLOATS > this.data.length) {
      let cap = this.data.length;
      while (n * LABEL_INSTANCE_FLOATS > cap) cap *= 2;
      this.data = new Float32Array(cap);
    }
    const d = this.data;
    const inv = 1 / this.sizePx;
    let k = 0;
    for (const l of this.layers) {
      for (let i = 0; i < l.count; i++) {
        const p = l.puts[i]!;
        const s = p.sprite;
        if (s.dead) continue;
        const o = k * LABEL_INSTANCE_FLOATS;
        if (p.screen) {
          // 屏幕坐标：锚点直接是画布像素的左上角，不透明度取负当记号（着色器见 LABEL_SHADER）
          d[o] = Math.round(p.x * s.ratio);
          d[o + 1] = Math.round(p.y * s.ratio);
          d[o + 2] = 0;
          d[o + 3] = -p.opacity;
          // 缩放、转角（着色器里 0 当 1；转了就不对齐整像素）
          d[o + 4] = p.scale === 1 ? 0 : p.scale;
          d[o + 5] = p.angle;
        } else {
          d[o] = p.x;
          d[o + 1] = p.y;
          d[o + 2] = p.z;
          d[o + 3] = p.opacity;
          d[o + 4] = Math.round(p.dx * s.ratio);
          d[o + 5] = Math.round(p.dy * s.ratio);
        }
        d[o + 6] = s.pw;
        d[o + 7] = s.ph;
        d[o + 8] = s.ax * inv;
        d[o + 9] = s.ay * inv;
        d[o + 10] = (s.ax + s.pw) * inv;
        d[o + 11] = (s.ay + s.ph) * inv;
        k++;
      }
    }
    this.instanceCount = k;
    return { data: d, count: k, dirty: true };
  }

  private painter(): Surface | null {
    if (this.surface === undefined) this.surface = makeSurface(this.sizePx);
    return this.surface;
  }

  /** 架子式的分配：找一层高度合适、还有地方的架子；没有就在底下开一层新的 */
  private place(s: LabelSprite): boolean {
    const pw = Math.max(1, Math.ceil(s.width * this.ratio));
    const ph = Math.max(1, Math.ceil(s.height * this.ratio));
    const size = this.sizePx;
    if (pw + GAP > size || ph + GAP > size) return false;
    const need = pw + GAP;
    // 先找空当（reuseSlots 时）：高度档合适的架子上、够宽的那一段，挑浪费最少的；剩得多就切开，剩下的还是空当
    if (this.reuseSlots) {
      let sh0: Shelf | null = null;
      let fi = -1;
      let waste = Infinity;
      for (const sh of this.shelves) {
        if (sh.h < ph || sh.h > ph * 1.5 + 4) continue;
        for (let i = 0; i < sh.free.length; i++) {
          const f = sh.free[i]!;
          if (f.w < need) continue;
          const w = f.w - need + (sh.h - ph) * 4;
          if (w < waste) {
            waste = w;
            sh0 = sh;
            fi = i;
          }
        }
      }
      if (sh0 !== null) {
        const f = sh0.free[fi]!;
        s.ax = f.x;
        s.ay = sh0.y;
        if (f.w - need >= 16) {
          s.slotW = need;
          f.x += need;
          f.w -= need;
        } else {
          s.slotW = f.w;
          sh0.free.splice(fi, 1);
        }
        s.shelf = sh0;
        s.pw = pw;
        s.ph = ph;
        s.ratio = this.ratio;
        s.dead = false;
        this.slotReuses++;
        return true;
      }
    }
    let best: Shelf | null = null;
    for (const sh of this.shelves) {
      if (sh.h < ph || sh.h > ph * 1.5 + 4 || sh.x + pw + GAP > size) continue;
      if (best === null || sh.h < best.h) best = sh;
    }
    if (best === null) {
      if (this.bottom + ph + GAP > size) return false;
      best = { y: this.bottom, h: ph, x: 0, free: [] };
      this.bottom += ph + GAP;
      this.shelves.push(best);
    }
    s.ax = best.x;
    s.ay = best.y;
    s.pw = pw;
    s.ph = ph;
    s.ratio = this.ratio;
    s.dead = false;
    s.shelf = best;
    s.slotW = need;
    best.x += need;
    return true;
  }

  /** 丢掉最近两帧没用到的，剩下的从头排一遍、重画 */
  private repack(): void {
    this.repacks++;
    const keep: LabelSprite[] = [];
    for (const s of this.sprites.values()) {
      s.shelf = null;
      if ((s.used >= this.frame - 1 || s.pinned) && s.ratio === this.ratio) keep.push(s);
      else s.dead = true;
    }
    this.sprites.clear();
    this.shelves = [];
    this.bottom = 0;
    const g = this.painter();
    if (g !== null) g.g.clearRect(0, 0, this.sizePx, this.sizePx);
    this.damage = { x0: 0, y0: 0, x1: this.sizePx, y1: this.sizePx };
    if (this.trackRects) {
      this.damageRects.length = 0;
      this.damageRects.push({ x0: 0, y0: 0, x1: this.sizePx, y1: this.sizePx });
      this.damageFull = true;
    }
    keep.sort((a, b) => b.height - a.height);
    for (const s of keep) {
      if (!this.place(s)) {
        s.dead = true;
        continue;
      }
      this.sprites.set(s.key, s);
      this.paint(s);
    }
    this.dirty = true;
  }

  private paint(s: LabelSprite): void {
    this.paintedPixels += s.pw * s.ph;
    if (this.trackRects && !this.damageFull) this.damageRects.push({ x0: s.ax, y0: s.ay, x1: s.ax + s.pw, y1: s.ay + s.ph });
    const d = this.damage;
    if (d === null) this.damage = { x0: s.ax, y0: s.ay, x1: s.ax + s.pw, y1: s.ay + s.ph };
    else {
      d.x0 = Math.min(d.x0, s.ax);
      d.y0 = Math.min(d.y0, s.ay);
      d.x1 = Math.max(d.x1, s.ax + s.pw);
      d.y1 = Math.max(d.y1, s.ay + s.ph);
    }
    this.dirty = true;
    const surface = this.painter();
    if (surface === null) return;
    const g = surface.g;
    g.save();
    g.clearRect(s.ax, s.ay, s.pw, s.ph);
    g.beginPath();
    g.rect(s.ax, s.ay, s.pw, s.ph);
    g.clip();
    g.translate(s.ax, s.ay);
    g.scale(s.ratio, s.ratio);
    try {
      s.draw(g, s.width, s.height, s.ratio);
    } finally {
      g.restore();
    }
  }
}
