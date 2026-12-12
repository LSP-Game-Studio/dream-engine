// 场景里的图片精灵（2D / 2.5D 的游戏：棋子、卡面、角色的立绘、道具）：一张 RGBA 的图集 + 一层一层的四边形。
// 图：调用方按"键"放进图集——image(键, 图) 放一张现成的图（ImageBitmap、画布），paint(键, 宽, 高, draw) 用 2D 画布现画；
//   同一个键再放一次 = 换内容（大小没变就原地重画）。不用了 release(键)，那一格还给架子。图集放不下时先加大一档
//   （1024 → 2048 → 4096，旧像素原样拷过去、位置不变），到上限还放不下：这一张不进图集、返回 null，记进 rejected 并在控制台说一声。
//   没有"自动挤掉不用的"：一张图活多久由调用方定（和头顶标签不一样，那边的键是每帧现取的）。
// 层：layer(order, 选项)，每帧 begin() 再 put(图, 实例)。层按 order 从小到大画，同一层按 put 的先后画（后放的盖住先放的）。
//   plane（缺省）：四边形躺在一个世界平面里。缺省的平面是地面 y = 0，从正上方看：平面坐标 (x, y) = 世界 (x, 0, −y)——
//     +x 朝屏幕右，+y 朝屏幕上（配 TopDownCamera.fit2d）。大小的单位就是世界单位。缺省不做深度比较。
//   billboard：四边形绕世界里的一个锚点朝向相机（3D 场景里立着的图片角色）。缺省和场景比深度（被前面的东西挡住），不写深度。
// 画在合成遍里：场景合成之后、带状特效和粒子之前——刀光、光束、粒子落在精灵上面，亮的精灵（tint > 1、加色）会进泛光；
//   伤害数字、贴图标签、界面在最终遍，盖在它们全体上面。雾照常罩上去。这一帧一个精灵都没有时整段不画，画面和原来逐像素相同。
// 颜色：图是显示空间（sRGB）的，着色器里解回线性；tint 是线性的乘数。flash 往 flashColor 混（保留透明度：受击白闪）。
//   add：0 = 普通半透明，1 = 纯加色（一条管线，预乘输出）。
// 这里不碰 GPU：图集的像素在 2D 画布上（OffscreenCanvas，没有就用 DOM 画布），渲染器只把变了的那几块传上去。
// Node 里（测试）没有画布：照样分配格子、打包实例，只是不画像素。
import type { Vec3 } from '@dream/format';
import { SPRITE_INSTANCE_FLOATS } from './shaders';

/** 2D 画布的上下文（OffscreenCanvas 的或 DOM 画布的） */
export type SpritePainter = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/**
 * 画一张图：g 已经平移、缩放、裁好，在 (0, 0)–(w, h) 里画（单位是 paint 给的那个 w、h 的单位）。
 * ratio 是缩放的倍数——2D 画布的 shadowBlur / shadowOffset 不跟着变换走，要自己乘
 */
export type SpriteDraw = (g: SpritePainter, w: number, h: number, ratio: number) => void;

/** 能画进图集的现成的图（要有像素尺寸） */
export type SpriteSource = CanvasImageSource & { width: number; height: number };

/** 同时最多多少个精灵（多了的不画，记进 dropped） */
export const SPRITE_MAX = 16384;
/** 格子之间留的缝（图集像素）：线性采样不串到隔壁 */
const GAP = 2;

interface Shelf {
  y: number;
  h: number;
  /** 架子上下一个空位的 x */
  x: number;
  /** 还回来的段，按 x 排、相邻的合并 */
  free: { x: number; w: number }[];
}

/** 图集里的一张图 */
export class SpriteImage {
  /** @internal 在图集里的位置和大小（图集像素） */
  ax = 0;
  ay = 0;
  pw = 0;
  ph = 0;
  /** 已经 release 了（还拿着它 put 的不画） */
  dead = false;
  /** @internal 占着哪一层架子、占了多宽（含缝） */
  shelf: Shelf | null = null;
  slotW = 0;

  /** @internal */
  constructor(
    readonly key: string,
    /** 天然大小：image 是源图的像素，paint 是画的时候给的 w、h */
    public width: number,
    public height: number,
  ) {}

  /** 宽 ÷ 高 */
  get aspect(): number {
    return this.height > 0 ? this.width / this.height : 1;
  }
}

export interface SpriteLayerOptions {
  /** plane（缺省）= 躺在一个世界平面里；billboard = 绕锚点朝向相机 */
  space?: 'plane' | 'billboard';
  /** plane：平面的原点和两根单位轴（世界坐标）。缺省 [0,0,0]、[1,0,0]、[0,0,−1]：地面，从上往下看 +x 朝右、+y 朝上 */
  origin?: Vec3;
  right?: Vec3;
  up?: Vec3;
  /** 和场景比深度（被场景里更靠前的东西挡住）。缺省：plane 不比，billboard 比。永远不写深度 */
  depthTest?: boolean;
}

export interface SpriteInstance {
  /** plane：平面坐标；billboard：世界坐标的 x、y */
  x: number;
  y: number;
  /** plane：离开平面多高（沿平面的法线 right × up，缺省 0）；billboard：世界坐标的 z */
  z?: number;
  /** 大小（世界单位），可以不等比 */
  w: number;
  h: number;
  /** 图上的哪一点落在 (x, y)：0–1，(0, 0) = 图的左上角，(0.5, 1) = 底边中点（脚下）。缺省 0.5, 0.5 */
  anchorX?: number;
  anchorY?: number;
  /** 绕锚点转（弧度）：逆时针为正（从相机看） */
  angle?: number;
  /** 左右翻（绕锚点：图上的锚点不动） */
  flipX?: boolean;
  /** 缺省 1 */
  opacity?: number;
  /** 线性 rgb 的乘数，缺省 [1, 1, 1]；可以 > 1（亮处进泛光） */
  tint?: Vec3;
  /** 0–1：颜色往 flashColor 混多少（透明度不变）。缺省 0 */
  flash?: number;
  /** 线性 rgb，缺省白 [1, 1, 1]；可以 > 1 */
  flashColor?: Vec3;
  /** 0 = 普通半透明（缺省），1 = 纯加色 */
  add?: number;
  /** 只取图的一块：[u0, v0, u1, v1]，图内的 0–1，(0, 0) = 左上。缺省整张 */
  uv?: readonly [number, number, number, number];
}

/** 一层精灵：每帧 begin() 再 put()；层与层按 order 叠（大的在上），同一层按 put 的先后 */
export class SpriteLayer {
  /** @internal 打包好的实例（图集坐标还是像素，build 时归一化） */
  data = new Float32Array(16 * SPRITE_INSTANCE_FLOATS);
  /** 这一帧放了几个 */
  count = 0;
  /** @internal */
  removed = false;
  /** @internal 0 平面 / 1 朝相机，+2 = 比深度 */
  readonly mode: number;
  readonly space: 'plane' | 'billboard';
  private readonly origin: Vec3;
  private readonly right: Vec3;
  private readonly up: Vec3;
  private readonly normal: Vec3;

  /** @internal */
  constructor(
    private readonly system: SpriteSystem,
    readonly order: number,
    /** @internal 同一个 order 的按新开的先后 */
    readonly serial: number,
    opts: SpriteLayerOptions,
  ) {
    this.space = opts.space ?? 'plane';
    const depth = opts.depthTest ?? this.space === 'billboard';
    this.mode = (this.space === 'billboard' ? 1 : 0) + (depth ? 2 : 0);
    this.origin = opts.origin ?? [0, 0, 0];
    this.right = opts.right ?? [1, 0, 0];
    this.up = opts.up ?? [0, 0, -1];
    const r = this.right;
    const u = this.up;
    this.normal = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]];
  }

  /** 这一帧重新开始（上一帧放的全部收掉） */
  begin(): void {
    this.count = 0;
  }

  /** 放一个。图已经 release 了、不透明度 ≤ 0、大小为 0 的不放 */
  put(image: SpriteImage, s: SpriteInstance): void {
    const opacity = s.opacity ?? 1;
    if (image.dead || opacity <= 0 || s.w === 0 || s.h === 0) return;
    if (this.count >= SPRITE_MAX) {
      this.system.dropped++;
      return;
    }
    const F = SPRITE_INSTANCE_FLOATS;
    if ((this.count + 1) * F > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    const o = this.count * F;
    const angle = s.angle ?? 0;
    const c = angle === 0 ? 1 : Math.cos(angle);
    const sn = angle === 0 ? 0 : Math.sin(angle);
    const z = s.z ?? 0;
    if (this.space === 'billboard') {
      d[o] = s.x;
      d[o + 1] = s.y;
      d[o + 2] = z;
      // 朝相机的：两根轴写成相机的右、上的系数，着色器里换成世界方向
      d[o + 4] = c * s.w;
      d[o + 5] = sn * s.w;
      d[o + 6] = 0;
      d[o + 8] = -sn * s.h;
      d[o + 9] = c * s.h;
      d[o + 10] = 0;
    } else {
      const g = this.origin;
      const r = this.right;
      const u = this.up;
      const n = this.normal;
      d[o] = g[0] + r[0] * s.x + u[0] * s.y + n[0] * z;
      d[o + 1] = g[1] + r[1] * s.x + u[1] * s.y + n[1] * z;
      d[o + 2] = g[2] + r[2] * s.x + u[2] * s.y + n[2] * z;
      d[o + 4] = (r[0] * c + u[0] * sn) * s.w;
      d[o + 5] = (r[1] * c + u[1] * sn) * s.w;
      d[o + 6] = (r[2] * c + u[2] * sn) * s.w;
      d[o + 8] = (u[0] * c - r[0] * sn) * s.h;
      d[o + 9] = (u[1] * c - r[1] * sn) * s.h;
      d[o + 10] = (u[2] * c - r[2] * sn) * s.h;
    }
    d[o + 3] = this.mode;
    const flip = s.flipX === true;
    const ax = s.anchorX ?? 0.5;
    // 左右翻：图上的锚点不动，所以四边形里的锚点换到另一边
    d[o + 7] = flip ? 1 - ax : ax;
    d[o + 11] = s.anchorY ?? 0.5;
    const uv = s.uv;
    let u0 = image.ax;
    let v0 = image.ay;
    let u1 = image.ax + image.pw;
    let v1 = image.ay + image.ph;
    if (uv !== undefined) {
      u0 = image.ax + image.pw * uv[0];
      v0 = image.ay + image.ph * uv[1];
      u1 = image.ax + image.pw * uv[2];
      v1 = image.ay + image.ph * uv[3];
    }
    d[o + 12] = flip ? u1 : u0;
    d[o + 13] = v0;
    d[o + 14] = flip ? u0 : u1;
    d[o + 15] = v1;
    const t = s.tint;
    d[o + 16] = t === undefined ? 1 : t[0];
    d[o + 17] = t === undefined ? 1 : t[1];
    d[o + 18] = t === undefined ? 1 : t[2];
    d[o + 19] = Math.min(1, opacity);
    const f = s.flashColor;
    d[o + 20] = f === undefined ? 1 : f[0];
    d[o + 21] = f === undefined ? 1 : f[1];
    d[o + 22] = f === undefined ? 1 : f[2];
    d[o + 23] = Math.min(1, Math.max(0, s.flash ?? 0));
    d[o + 24] = Math.min(1, Math.max(0, s.add ?? 0));
    d[o + 25] = 0;
    d[o + 26] = 0;
    d[o + 27] = 0;
    this.count++;
  }

  /** 拿掉这一层 */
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
  g: SpritePainter;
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
  const g = canvas.getContext('2d') as SpritePainter | null;
  return g === null ? null : { canvas, g };
}

export interface SpriteRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export class SpriteSystem {
  /**
   * paint 缺省的像素比（图集像素 ÷ paint 的单位）。渲染器每帧写成"画布像素 ÷ CSS 像素"：
   * 按 CSS 像素画、按 1 个世界单位 = 1 个 CSS 像素摆的图正好一个像素对一个像素。别的比例在 paint 的最后一个参数里给
   */
  ratio = 1;
  /** 图集的边长上限（像素） */
  maxSize = 4096;
  /** 放不下、没进图集的次数；多于 SPRITE_MAX 没画的个数（读数） */
  rejected = 0;
  dropped = 0;
  /** 加大过几次、一共画过的像素数（读数） */
  grows = 0;
  paintedPixels = 0;
  /** @internal 图集换过尺寸：渲染器重建贴图、整张重传 */
  version = 0;
  /** @internal 画过的每一块（图集像素）；渲染器传完清掉 */
  damage: SpriteRect[] = [];
  /** @internal 整张都要传（刚加大过） */
  damageFull = false;

  private surface: Surface | null | undefined;
  private sizePx: number;
  private shelves: Shelf[] = [];
  private bottom = 0;
  private readonly images = new Map<string, SpriteImage>();
  private readonly layers: SpriteLayer[] = [];
  private serial = 0;
  private data = new Float32Array(64 * SPRITE_INSTANCE_FLOATS);
  private instanceCount = 0;
  private readonly warned = new Set<string>();

  constructor(size = 1024) {
    this.sizePx = size;
  }

  /** 图集现在的边长（像素） */
  get size(): number {
    return this.sizePx;
  }

  /** 图集里有几张图 */
  get cached(): number {
    return this.images.size;
  }

  /** 上一次 build 出来几个实例 */
  get count(): number {
    return this.instanceCount;
  }

  /** 图集里已经开出去的高度（像素） */
  get used(): number {
    return this.bottom;
  }

  /** @internal 图集的画布（Node 里为 null） */
  get canvas(): OffscreenCanvas | HTMLCanvasElement | null {
    return this.painter()?.canvas ?? null;
  }

  /** 新开一层。order 小的先画（在下面）；order 相同的按新开的先后 */
  layer(order = 0, opts: SpriteLayerOptions = {}): SpriteLayer {
    const l = new SpriteLayer(this, order, this.serial++, opts);
    this.layers.push(l);
    this.layers.sort((a, b) => a.order - b.order || a.serial - b.serial);
    return l;
  }

  /** @internal */
  dropLayer(l: SpriteLayer): void {
    const i = this.layers.indexOf(l);
    if (i >= 0) this.layers.splice(i, 1);
  }

  /** 这个键在图集里 */
  has(key: string): boolean {
    return this.images.has(key);
  }

  /** 取一张已经放进去的图；没有返回 null */
  get(key: string): SpriteImage | null {
    return this.images.get(key) ?? null;
  }

  /**
   * 放一张现成的图。scale：存进图集时缩到几成（缺省 1 = 原样；大图在小屏上用不到原尺寸时省图集）。
   * 同一个键再放 = 换内容。放不下返回 null
   */
  image(key: string, source: SpriteSource, scale = 1): SpriteImage | null {
    const w = Math.max(1, Math.round(source.width));
    const h = Math.max(1, Math.round(source.height));
    const s = this.slot(key, w, h, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    if (s === null) return null;
    this.fill(s, (g) => g.drawImage(source, 0, 0, s.pw, s.ph));
    return s;
  }

  /**
   * 用 2D 画布画一张：在 (0, 0)–(w, h) 里画，存成 w × ratio、h × ratio 个像素（ratio 缺省 this.ratio）。
   * 同一个键再画 = 换内容（内容变了就再调一次；不用每帧调）。放不下返回 null
   */
  paint(key: string, w: number, h: number, draw: SpriteDraw, ratio = this.ratio): SpriteImage | null {
    const s = this.slot(key, w, h, Math.max(1, Math.ceil(w * ratio)), Math.max(1, Math.ceil(h * ratio)));
    if (s === null) return null;
    this.fill(s, (g) => {
      g.scale(s.pw / w, s.ph / h);
      draw(g, w, h, ratio);
    });
    return s;
  }

  /** 不用了：那一格还给架子，还拿着它 put 的不画 */
  release(key: string): void {
    const s = this.images.get(key);
    if (s === undefined) return;
    this.images.delete(key);
    s.dead = true;
    this.freeSlot(s);
  }

  /** 全部丢掉（换场景） */
  clear(): void {
    for (const s of this.images.values()) s.dead = true;
    this.images.clear();
    this.shelves = [];
    this.bottom = 0;
  }

  /**
   * @internal 实例数组（渲染器每帧调一次）：按层的先后串起来，图集坐标归一化。
   * 多于 SPRITE_MAX 的不画（后面的层先丢）
   */
  build(): { data: Float32Array; count: number } {
    const F = SPRITE_INSTANCE_FLOATS;
    let n = 0;
    for (const l of this.layers) n += l.count;
    if (n > SPRITE_MAX) {
      this.dropped += n - SPRITE_MAX;
      n = SPRITE_MAX;
    }
    if (n * F > this.data.length) {
      let cap = this.data.length;
      while (n * F > cap) cap *= 2;
      this.data = new Float32Array(cap);
    }
    const d = this.data;
    const inv = 1 / this.sizePx;
    let k = 0;
    for (const l of this.layers) {
      if (k >= n) break;
      // 这一层这一帧没有东西：跳过它，后面的层照画（不能在这里停下）
      if (l.count === 0) continue;
      const take = Math.min(l.count, n - k);
      d.set(l.data.subarray(0, take * F), k * F);
      for (let i = 0; i < take; i++) {
        const o = (k + i) * F + 12;
        d[o] = d[o]! * inv;
        d[o + 1] = d[o + 1]! * inv;
        d[o + 2] = d[o + 2]! * inv;
        d[o + 3] = d[o + 3]! * inv;
      }
      k += take;
    }
    this.instanceCount = k;
    return { data: d, count: k };
  }

  // ───────────────────────── 图集 ─────────────────────────

  private painter(): Surface | null {
    if (this.surface === undefined) this.surface = makeSurface(this.sizePx);
    return this.surface;
  }

  /** 给这个键一格 pw × ph（图集像素）：已有的同样大小就用原来那格，大小变了换一格 */
  private slot(key: string, width: number, height: number, pw: number, ph: number): SpriteImage | null {
    let s = this.images.get(key);
    if (s !== undefined) {
      s.width = width;
      s.height = height;
      if (s.pw === pw && s.ph === ph) return s;
      this.freeSlot(s);
    } else s = new SpriteImage(key, width, height);
    if (!this.place(s, pw, ph)) {
      this.images.delete(key);
      s.dead = true;
      this.rejected++;
      if (!this.warned.has(key)) {
        this.warned.add(key);
        console.warn(`[engine] 精灵图集放不下「${key}」（${pw} × ${ph} 像素；图集 ${this.sizePx}，上限 ${this.maxSize}）：这一张不画`);
      }
      return null;
    }
    s.dead = false;
    this.images.set(key, s);
    return s;
  }

  /** 架子式的分配：先找还回来的空当，再找有地方的架子，再开新架子；都不行就加大图集再来 */
  private place(s: SpriteImage, pw: number, ph: number): boolean {
    if (pw + GAP > this.maxSize || ph + GAP > this.maxSize) return false;
    for (;;) {
      if (this.tryPlace(s, pw, ph)) return true;
      if (!this.grow()) return false;
    }
  }

  private tryPlace(s: SpriteImage, pw: number, ph: number): boolean {
    const size = this.sizePx;
    const need = pw + GAP;
    if (need > size || ph + GAP > size) return false;
    // 空当：高度合适的架子上够宽的那一段，挑浪费最少的；剩得多就切开
    let best: Shelf | null = null;
    let bi = -1;
    let waste = Infinity;
    for (const sh of this.shelves) {
      if (sh.h < ph || sh.h > ph * 1.5 + 4) continue;
      for (let i = 0; i < sh.free.length; i++) {
        const f = sh.free[i]!;
        if (f.w < need) continue;
        const w = f.w - need + (sh.h - ph) * 4;
        if (w < waste) {
          waste = w;
          best = sh;
          bi = i;
        }
      }
    }
    if (best !== null) {
      const f = best.free[bi]!;
      s.ax = f.x;
      s.ay = best.y;
      if (f.w - need >= 16) {
        s.slotW = need;
        f.x += need;
        f.w -= need;
      } else {
        s.slotW = f.w;
        best.free.splice(bi, 1);
      }
      s.shelf = best;
      s.pw = pw;
      s.ph = ph;
      return true;
    }
    // 架子的末尾：高度最贴的那一层
    let tail: Shelf | null = null;
    for (const sh of this.shelves) {
      if (sh.h < ph || sh.h > ph * 1.5 + 4 || sh.x + need > size) continue;
      if (tail === null || sh.h < tail.h) tail = sh;
    }
    if (tail === null) {
      if (this.bottom + ph + GAP > size) return false;
      tail = { y: this.bottom, h: ph, x: 0, free: [] };
      this.shelves.push(tail);
      this.bottom += ph + GAP;
    }
    s.ax = tail.x;
    s.ay = tail.y;
    s.pw = pw;
    s.ph = ph;
    s.slotW = need;
    s.shelf = tail;
    tail.x += need;
    return true;
  }

  /** 把一张图占的那一段还给它的架子：和左右的空当合并；挨着架子末尾的直接退回去 */
  private freeSlot(s: SpriteImage): void {
    const sh = s.shelf;
    s.shelf = null;
    if (sh === null || s.slotW <= 0) return;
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
    }
    const last = f[f.length - 1];
    if (last !== undefined && last.x + last.w === sh.x) {
      sh.x = last.x;
      f.pop();
    }
    s.slotW = 0;
  }

  /** 图集加大一档：新画布把旧画布原样拷到左上角，已有的位置不变、不重画。到上限了返回 false */
  private grow(): boolean {
    const next = this.sizePx * 2;
    if (next > this.maxSize) return false;
    const old = this.surface;
    this.sizePx = next;
    this.surface = undefined;
    this.version++;
    this.grows++;
    this.damage.length = 0;
    this.damageFull = true;
    if (old !== undefined && old !== null) {
      const s = this.painter();
      if (s !== null) {
        s.g.save();
        s.g.globalCompositeOperation = 'copy';
        s.g.drawImage(old.canvas, 0, 0);
        s.g.restore();
      }
    }
    return true;
  }

  /** 画一格：先把这一格（连右边、下边的缝）擦干净，再裁到格子里画 */
  private fill(s: SpriteImage, draw: (g: SpritePainter) => void): void {
    this.paintedPixels += s.pw * s.ph;
    if (!this.damageFull) this.damage.push({ x0: s.ax, y0: s.ay, x1: s.ax + s.pw + GAP, y1: s.ay + s.ph + GAP });
    const surface = this.painter();
    if (surface === null) return;
    const g = surface.g;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(s.ax, s.ay, s.pw + GAP, s.ph + GAP);
    g.beginPath();
    g.rect(s.ax, s.ay, s.pw, s.ph);
    g.clip();
    g.translate(s.ax, s.ay);
    draw(g);
    g.restore();
  }
}
