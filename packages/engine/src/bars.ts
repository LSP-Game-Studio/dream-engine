// 头顶血条：屏幕空间的小条，锚在世界坐标上，大小不随距离变。实例化，一次绘制调用画完。
// 一个条从下到上叠：墨底 → 拖影（刚掉的那一截）→ 当前值 → 护盾段（斜纹）→ 墨框；精英再套一圈鎏金双线框。
// 画在后处理之后、伤害数字之前。这里不碰 GPU：每个条占实例数组里固定的一行，setter 直接写数组。
import type { Vec3 } from '@dream/format';
import { PALETTE, mixColor } from './color';
import { BAR_INSTANCE_FLOATS } from './shaders';

export interface WorldBarOptions {
  /** 宽、高：屏幕高度的比例（0.06 × 0.006 在 1080p 下约 65 × 6.5 像素） */
  width: number;
  height: number;
  /** 当前值那一段的颜色，线性 rgb */
  color: Vec3;
  /** 精英：外面套鎏金双线框 */
  elite?: boolean;
}

export class WorldBar {
  /** @internal */
  removed = false;
  private shown = true;
  private alpha = 1;

  /** @internal */
  constructor(
    private readonly system: WorldBarSystem,
    /** 在实例数组里的行号 */
    readonly slot: number,
  ) {}

  /** 世界坐标的锚点（头顶）。条的中心落在它的投影上 */
  setAnchor(x: number, y: number, z: number): void {
    const d = this.system.data;
    const o = this.slot * BAR_INSTANCE_FLOATS;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    this.system.dirty = true;
  }

  /**
   * 当前值、拖影值（刚掉的那一截，由调用方让它慢慢追上当前值）、护盾，都是 0–1（占满条的比例）。
   * 护盾接在当前值右边；放不下时贴着右端往回盖。
   */
  set(value: number, lag: number, shield: number): void {
    const d = this.system.data;
    const o = this.slot * BAR_INSTANCE_FLOATS;
    d[o + 8] = value;
    d[o + 9] = lag;
    d[o + 10] = shield;
    this.system.dirty = true;
  }

  /** （追加 2026-11-30）改宽高（屏幕高度的比例）：镜头拉近拉远时小怪的条跟着角色的大小变 */
  setSize(width: number, height: number): void {
    const d = this.system.data;
    const o = this.slot * BAR_INSTANCE_FLOATS;
    if (d[o + 4] === width && d[o + 5] === height) return;
    d[o + 4] = width;
    d[o + 5] = height;
    this.system.dirty = true;
  }

  setColor(r: number, g: number, b: number): void {
    const d = this.system.data;
    const o = this.slot * BAR_INSTANCE_FLOATS;
    d[o + 12] = r;
    d[o + 13] = g;
    d[o + 14] = b;
    this.system.dirty = true;
  }

  /** 设为 false 就不画（满血的小怪、离得远的） */
  get visible(): boolean {
    return this.shown;
  }
  set visible(v: boolean) {
    this.shown = v;
    this.writeAlpha();
  }

  /** 不透明度 0–1（出现、消失时淡一下） */
  get opacity(): number {
    return this.alpha;
  }
  set opacity(v: number) {
    this.alpha = v;
    this.writeAlpha();
  }

  /**
   * （追加，battle 的能量条）锚点投影之后再往下挪多少（屏幕高度的比例，向下为正；缺省 0）。
   * 两根条叠在同一个锚点上时用它错开，不随相机远近变
   */
  setOffset(dy: number): void {
    this.system.data[this.slot * BAR_INSTANCE_FLOATS + 7] = dy;
    this.system.dirty = true;
  }

  /** 精英描边（鎏金双线框） */
  get elite(): boolean {
    return this.system.data[this.slot * BAR_INSTANCE_FLOATS + 6]! > 0.5;
  }
  set elite(v: boolean) {
    this.system.data[this.slot * BAR_INSTANCE_FLOATS + 6] = v ? 1 : 0;
    this.system.dirty = true;
  }

  /** 从场上删掉。之后这个对象不能再用 */
  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.system.release(this.slot);
  }

  private writeAlpha(): void {
    if (this.removed) return;
    this.system.data[this.slot * BAR_INSTANCE_FLOATS + 3] = this.shown ? Math.min(1, Math.max(0, this.alpha)) : 0;
    this.system.dirty = true;
  }
}

export class WorldBarSystem {
  /** 条的底色和墨框（线性 rgb） */
  backColor: Vec3 = PALETTE.ink;
  /** 拖影的颜色：玉白 */
  lagColor: Vec3 = PALETTE.jade;
  /** 护盾段的颜色：偏冷的玉白 */
  shieldColor: Vec3 = mixColor(PALETTE.jade, PALETTE.indigo, 0.35);
  /** 精英双线框的颜色：鎏金 */
  frameColor: Vec3 = PALETTE.gold;
  /** @internal */
  data = new Float32Array(64 * BAR_INSTANCE_FLOATS);
  /** @internal */
  dirty = false;
  private high = 0;
  private live = 0;
  private readonly free: number[] = [];

  add(o: WorldBarOptions): WorldBar {
    let slot = this.free.pop();
    if (slot === undefined) {
      slot = this.high++;
      if (this.high * BAR_INSTANCE_FLOATS > this.data.length) {
        const grown = new Float32Array(this.data.length * 2);
        grown.set(this.data);
        this.data = grown;
      }
    }
    const d = this.data;
    const b = slot * BAR_INSTANCE_FLOATS;
    d.fill(0, b, b + BAR_INSTANCE_FLOATS);
    d[b + 3] = 1;
    d[b + 4] = o.width;
    d[b + 5] = o.height;
    d[b + 6] = o.elite ? 1 : 0;
    d[b + 8] = 1;
    d[b + 9] = 1;
    d[b + 12] = o.color[0];
    d[b + 13] = o.color[1];
    d[b + 14] = o.color[2];
    this.live++;
    this.dirty = true;
    return new WorldBar(this, slot);
  }

  /** 场上的条数（含隐藏的） */
  get count(): number {
    return this.live;
  }

  /** @internal */
  release(slot: number): void {
    this.data[slot * BAR_INSTANCE_FLOATS + 3] = 0;
    this.free.push(slot);
    this.live--;
    this.dirty = true;
  }

  /** @internal 实例数组（前 count 行，其中隐藏和已删的行不透明度为 0）；dirty 表示要重新上传 */
  build(): { data: Float32Array; count: number; dirty: boolean } {
    const dirty = this.dirty;
    this.dirty = false;
    return { data: this.data, count: this.high, dirty };
  }
}
