// 点光：火盆、命中闪光、技能特效。不投影，只在卡通明暗里给朝着它的面加一层光。
// 这里不碰 GPU：渲染器每帧调 pack 把生效的灯写进帧 uniform。时间走特效时钟。
//
// 衰减模型：窗函数 (1 − (d / 半径)²)²——到半径处正好为 0、中心不发散（没有平方反比那种"贴近就爆白"）。
// 上限 MAX_POINT_LIGHTS 盏同时生效；常驻的和一次性的闪光共用这个上限，超了丢掉离注视点最远的。
import type { Vec3 } from '@dream/format';
import { MAX_POINT_LIGHTS, POINT_LIGHT_FLOATS } from './shaders';

export interface PointLightOptions {
  position: Vec3;
  /** 线性 rgb */
  color: Vec3;
  intensity: number;
  /** 照到多远（米），到这个距离衰减到 0 */
  radius: number;
}

export class PointLight {
  x: number;
  y: number;
  z: number;
  /** 线性 rgb */
  color: Vec3;
  /** 亮度倍数；0 = 不亮（不占名额） */
  intensity: number;
  radius: number;
  /** @internal 一次性闪光的寿命（秒）；0 = 常驻 */
  life = 0;
  /** @internal */
  age = 0;
  /** @internal */
  removed = false;

  /** @internal */
  constructor(
    private readonly system: PointLightSystem,
    o: PointLightOptions,
  ) {
    this.x = o.position[0];
    this.y = o.position[1];
    this.z = o.position[2];
    this.color = [o.color[0], o.color[1], o.color[2]];
    this.intensity = o.intensity;
    this.radius = o.radius;
  }

  setPosition(x: number, y: number, z: number): void {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.system.dirty = true;
  }
}

export class PointLightSystem {
  /** 同时生效的点光个数上限 */
  readonly max = MAX_POINT_LIGHTS;
  /** 全部点光的总亮度系数（氛围整体调暗调亮用） */
  strength = 1;
  /** @internal */
  dirty = false;
  private readonly lights: PointLight[] = [];
  private readonly picked: PointLight[] = [];
  private readonly scores = new Float64Array(MAX_POINT_LIGHTS);

  /** 加一盏常驻的灯（火盆）。闪烁由调用方每帧改 intensity */
  add(o: PointLightOptions): PointLight {
    const light = new PointLight(this, o);
    this.lights.push(light);
    return light;
  }

  /** 一次性闪光：life 秒（特效时钟）内按二次曲线衰减到 0，自己消失 */
  flash(o: PointLightOptions & { life: number }): void {
    const light = new PointLight(this, o);
    light.life = Math.max(o.life, 1e-3);
    this.lights.push(light);
  }

  /** 场上的灯数（含排不上名额的） */
  get count(): number {
    this.compact();
    return this.lights.length;
  }

  clear(): void {
    this.lights.length = 0;
    this.dirty = false;
  }

  /** 推进闪光的衰减。dt 用特效时钟 */
  update(dt: number): void {
    for (const l of this.lights) {
      if (l.life <= 0) continue;
      l.age += dt;
      if (l.age >= l.life) {
        l.removed = true;
        this.dirty = true;
      }
    }
    this.compact();
  }

  /**
   * 选出这一帧生效的灯，写进 out[offset…]（每盏 POINT_LIGHT_FLOATS 个数：位置 xyz、半径、颜色 × 亮度、未用）。
   * 超过上限时按"到注视点的距离 − 半径"从小到大取。返回写了几盏。
   */
  pack(focus: ArrayLike<number>, out: Float32Array, offset: number): number {
    this.compact();
    const picked = this.picked;
    const scores = this.scores;
    const fx = focus[0]!, fy = focus[1]!, fz = focus[2]!;
    let n = 0;
    for (const l of this.lights) {
      if (this.level(l) <= 0 || l.radius <= 0) continue;
      const score = Math.hypot(l.x - fx, l.y - fy, l.z - fz) - l.radius;
      // 插入排序进前 max 名（场上的灯一般不到两位数）
      let i = n < this.max ? n : this.max - 1;
      if (n >= this.max && score >= scores[i]!) continue;
      while (i > 0 && scores[i - 1]! > score) {
        scores[i] = scores[i - 1]!;
        picked[i] = picked[i - 1]!;
        i--;
      }
      scores[i] = score;
      picked[i] = l;
      if (n < this.max) n++;
    }
    for (let i = 0; i < n; i++) {
      const l = picked[i]!;
      const o = offset + i * POINT_LIGHT_FLOATS;
      const k = this.level(l) * this.strength;
      out[o] = l.x;
      out[o + 1] = l.y;
      out[o + 2] = l.z;
      out[o + 3] = l.radius;
      out[o + 4] = l.color[0] * k;
      out[o + 5] = l.color[1] * k;
      out[o + 6] = l.color[2] * k;
      out[o + 7] = 0;
    }
    picked.length = 0;
    return n;
  }

  /** 这一刻的实际亮度：闪光按 (1 − 年龄 / 寿命)² 衰减 */
  private level(l: PointLight): number {
    if (l.life <= 0) return l.intensity;
    const k = Math.max(0, 1 - l.age / l.life);
    return l.intensity * k * k;
  }

  private compact(): void {
    if (!this.dirty) return;
    const a = this.lights;
    let w = 0;
    for (let i = 0; i < a.length; i++) {
      const l = a[i]!;
      if (!l.removed) a[w++] = l;
    }
    a.length = w;
    this.dirty = false;
  }
}
