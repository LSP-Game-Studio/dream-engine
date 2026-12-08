// 屏幕空间的解析形状（2026-11 界面渲染优化 A4）：椭圆（描边 + 底 + 外面一圈投影）和带虚线的直条。
// 触屏的锁定圈、瞄准线、瞄准点原来是叠层里的 DOM（每帧改 width / height / transform，各自一个合成层），
// 现在每帧把要画的形状放进来，渲染器在最终遍的最上面一次实例化画完。大小、线宽按 CSS 像素给（照着原来的 CSS），这里乘上画布的像素比。
// 这里不碰 GPU：每个形状占实例数组里的一行，形状在片元着色器里按解析式画（边缘按 1 个画布像素抗锯齿）。
import { SHAPE_INSTANCE_FLOATS } from './shaders';

/** 颜色：显示空间（sRGB 0–1）的 rgb + 不透明度（和 CSS 的 rgba() 同一个意思，不预乘） */
export type ShapeColor = readonly [number, number, number, number];

export interface EllipseShape {
  /** 中心（CSS 像素，画布左上为原点） */
  x: number;
  y: number;
  /** 外沿的半轴（CSS 像素；= CSS 盒子宽高的一半，box-sizing: border-box） */
  rx: number;
  ry: number;
  /** 描边的宽（CSS 像素，往里描，同 CSS 的 border） */
  border: number;
  stroke: ShapeColor;
  /** 底（铺满外沿以内，描边压在它上面——同 CSS 的 background）；不写 = 没有 */
  fill?: ShapeColor;
  /** 外面一圈（同 CSS 的 box-shadow: 0 0 0 w color）：宽（CSS 像素）和颜色；不写 = 没有 */
  outline?: { width: number; color: ShapeColor };
}

export interface LineShape {
  /** 起点、终点（CSS 像素）：条从起点的那条短边起，到终点止 */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 条的宽（CSS 像素），中线就是起点 → 终点 */
  width: number;
  color: ShapeColor;
  /** 虚线（同 CSS 的 repeating-linear-gradient：从起点起画 on、空 off，CSS 像素）；不写 = 实线 */
  dash?: { on: number; off: number };
  outline?: { width: number; color: ShapeColor };
}

const KIND_ELLIPSE = 0;
const KIND_LINE = 1;
const NONE: ShapeColor = [0, 0, 0, 0];

/** 一层形状：调用方每帧 begin() 再放；层与层按 order 叠（大的在上），同一层按放的先后 */
export class ShapeLayer {
  /** @internal */
  readonly rows: number[][] = [];
  /** @internal */
  count = 0;
  /** @internal */
  removed = false;
  /** 不画（整层藏起来：触屏层被面板盖住时）；放进来的照记，只是不进绘制 */
  hidden = false;

  /** @internal */
  constructor(
    private readonly system: ShapeSystem,
    readonly order: number,
  ) {}

  /** 这一帧重新开始（上一帧放的全部收掉） */
  begin(): void {
    if (this.count > 0) this.system.dirty = true;
    this.count = 0;
  }

  ellipse(s: EllipseShape): void {
    const o = s.outline;
    this.push(KIND_ELLIPSE, s.x, s.y, s.rx, s.ry, s.border, 0, 0, s.stroke, s.fill ?? NONE, o?.color ?? NONE, o?.width ?? 0);
  }

  line(s: LineShape): void {
    const o = s.outline;
    this.push(KIND_LINE, s.x0, s.y0, s.x1, s.y1, s.width, s.dash?.on ?? 0, s.dash?.off ?? 0, s.color, NONE, o?.color ?? NONE, o?.width ?? 0);
  }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.count = 0;
    this.system.dropLayer(this);
  }

  private push(kind: number, a: number, b: number, c: number, d: number, w: number, on: number, off: number, stroke: ShapeColor, fill: ShapeColor, outline: ShapeColor, ow: number): void {
    if (![a, b, c, d, w].every(Number.isFinite)) return;
    let r = this.rows[this.count];
    if (r === undefined) {
      r = new Array<number>(SHAPE_INSTANCE_FLOATS).fill(0);
      this.rows.push(r);
    }
    r[0] = a;
    r[1] = b;
    r[2] = c;
    r[3] = d;
    r[4] = kind;
    r[5] = w;
    r[6] = on;
    r[7] = off;
    for (let i = 0; i < 4; i++) {
      r[8 + i] = stroke[i]!;
      r[12 + i] = fill[i]!;
      r[16 + i] = outline[i]!;
    }
    r[20] = ow;
    this.count++;
    this.system.dirty = true;
  }
}

export class ShapeSystem {
  /** 画布的像素比（画布像素 ÷ CSS 像素）。渲染器每帧按画布的尺寸写（和贴图标签同一个数） */
  ratio = 1;
  /** @internal 实例变过（要重新上传） */
  dirty = false;
  private readonly layers: ShapeLayer[] = [];
  private data = new Float32Array(16 * SHAPE_INSTANCE_FLOATS);
  private instanceCount = 0;
  private builtRatio = 1;

  /** 新开一层 */
  layer(order = 0): ShapeLayer {
    const l = new ShapeLayer(this, order);
    this.layers.push(l);
    this.layers.sort((a, b) => a.order - b.order);
    return l;
  }

  /** @internal */
  dropLayer(l: ShapeLayer): void {
    const i = this.layers.indexOf(l);
    if (i >= 0) this.layers.splice(i, 1);
    this.dirty = true;
  }

  /** 这一帧画几个 */
  get count(): number {
    return this.instanceCount;
  }

  /** @internal 实例数组（每帧渲染器调一次）：坐标、线宽换成画布像素 */
  build(): { data: Float32Array; count: number; dirty: boolean } {
    if (this.ratio !== this.builtRatio) this.dirty = true;
    if (!this.dirty) return { data: this.data, count: this.instanceCount, dirty: false };
    this.dirty = false;
    this.builtRatio = this.ratio;
    let n = 0;
    for (const l of this.layers) if (!l.hidden) n += l.count;
    if (n * SHAPE_INSTANCE_FLOATS > this.data.length) {
      let cap = this.data.length;
      while (n * SHAPE_INSTANCE_FLOATS > cap) cap *= 2;
      this.data = new Float32Array(cap);
    }
    const d = this.data;
    const k = this.ratio;
    let at = 0;
    for (const l of this.layers) {
      if (l.hidden) continue;
      for (let i = 0; i < l.count; i++) {
        const r = l.rows[i]!;
        const o = at * SHAPE_INSTANCE_FLOATS;
        for (let j = 0; j < SHAPE_INSTANCE_FLOATS; j++) d[o + j] = r[j]!;
        // 像素量换成画布像素：坐标 / 半轴、线宽、虚线、外圈
        d[o] = r[0]! * k;
        d[o + 1] = r[1]! * k;
        d[o + 2] = r[2]! * k;
        d[o + 3] = r[3]! * k;
        d[o + 5] = r[5]! * k;
        d[o + 6] = r[6]! * k;
        d[o + 7] = r[7]! * k;
        d[o + 20] = r[20]! * k;
        at++;
      }
    }
    this.instanceCount = at;
    return { data: d, count: at, dirty: true };
  }
}
