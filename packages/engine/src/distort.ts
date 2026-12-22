// 屏幕扭曲（M5 特效优化 E4）：冲击波、热浪、"无形"的气团——不画颜色，只把它后面的画面推一下。
// "扭曲精灵"加色画进一张半分辨率的偏移缓冲（两个通道 = 屏幕坐标的偏移），最终遍取场景颜色之前先按它把坐标偏一下。
// 没有扭曲精灵的帧整遍不画，最终遍也不取这张图：画面和没有这一项时逐像素相同。
// 这里不碰 GPU，可在 Node 里测试。时间走特效时钟。

/** 同时最多几个（多了挤掉最旧的） */
export const DISTORT_MAX = 16;
/** 一个实例的浮点数个数：位置 3 + 半径, 环宽占半径的几成 / 强度 / 进度 / 起始半径占几成, 贴地 / 热浪的团数（0 = 不是热浪）/ 飘了多高（占半径的几成）/ 种子。
 *  热浪的"起始半径"那一格放的是高宽比 */
export const DISTORT_INSTANCE_FLOATS = 12;

export interface DistortOptions {
  /** 中心的世界位置（贴地的环给地面的高度） */
  x: number;
  y: number;
  z: number;
  /** 最大半径（米） */
  radius: number;
  /** 环宽（米）：一圈往外扩的波。缺省 0 = 实心的团（一块鼓起来的透镜） */
  ring?: number;
  /** 偏移最大是半径的几成。缺省 0.12 */
  strength?: number;
  /** 从出现到消失（秒）：越到后面越弱。Infinity = 常驻（火堆上的热浪），用返回的对象 remove() */
  life: number;
  /** 环：出现时的半径占 radius 的几成（缺省 0.15），之后先快后慢扩到 radius；团不用 */
  from?: number;
  /** true（缺省）躺在水平面上（冲击波）；false 朝相机（热浪、悬在半空的气团） */
  flat?: boolean;
  /** 热浪：不是往外推，是按往上飘的噪声来回抖。给的数 = 横着几团（3–6）。缺省 0 = 不是热浪。热浪总是竖着朝相机，ring、flat 不用 */
  noise?: number;
  /** 热浪往上飘多快（米/秒）。缺省 1 */
  rise?: number;
  /** 热浪的高是宽的几倍（中心在 x, y, z）。缺省 1.5 */
  height?: number;
}

/** add 返回的：常驻的热浪用它挪位置、改强弱、拿掉 */
export interface Distortion {
  x: number;
  y: number;
  z: number;
  strength: number;
  remove(): void;
}

interface Live extends Distortion {
  noise: number;
  rise: number;
  height: number;
  seed: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  ring: number;
  strength: number;
  life: number;
  from: number;
  flat: boolean;
  age: number;
}

const finite = (v: number | undefined, fallback: number): number => (v !== undefined && Number.isFinite(v) ? v : fallback);

export class DistortSystem {
  /** 整体的强度倍数（特效强度档：0 = 关，一个都不画） */
  scale = 1;
  private readonly live: Live[] = [];
  private seedCounter = 1;
  private readonly data = new Float32Array(DISTORT_MAX * DISTORT_INSTANCE_FLOATS);

  get count(): number {
    return this.live.length;
  }

  /** 这一帧要不要画扭曲那一遍 */
  get active(): boolean {
    return this.scale > 0 && this.live.length > 0;
  }

  /** 加一个；输入不对时不收，返回 null */
  add(o: DistortOptions): Distortion | null {
    const radius = finite(o.radius, 0);
    const life = o.life === Infinity ? Infinity : finite(o.life, 0);
    if (!(radius > 0) || !(life > 0) || !Number.isFinite(o.x) || !Number.isFinite(o.y) || !Number.isFinite(o.z)) return null;
    // 满了先挤掉最旧的一次性的，都是常驻的才挤最旧的那个
    if (this.live.length >= DISTORT_MAX) this.live.splice(Math.max(0, this.live.findIndex((l) => l.life !== Infinity)), 1);
    const item: Live = {
      x: o.x,
      y: o.y,
      z: o.z,
      radius,
      ring: Math.max(0, finite(o.ring, 0)),
      strength: Math.min(1, Math.max(0, finite(o.strength, 0.12))),
      life,
      from: Math.min(1, Math.max(0, finite(o.from, 0.15))),
      flat: o.flat !== false,
      age: 0,
      noise: Math.max(0, finite(o.noise, 0)),
      rise: finite(o.rise, 1),
      height: Math.max(0.1, finite(o.height, 1.5)),
      seed: (this.seedCounter++ * 7.31) % 97,
      remove: () => {
        const i = this.live.indexOf(item);
        if (i >= 0) this.live.splice(i, 1);
      },
    };
    this.live.push(item);
    return item;
  }

  update(dt: number): void {
    if (!(dt > 0) || this.live.length === 0) return;
    let kept = 0;
    for (const d of this.live) {
      d.age += dt;
      if (d.age < d.life) this.live[kept++] = d;
    }
    this.live.length = kept;
  }

  clear(): void {
    this.live.length = 0;
  }

  /** 实例数据（count 个，每个 DISTORT_INSTANCE_FLOATS 个浮点）。返回的数组下一次 build 时复用 */
  build(): { data: Float32Array; count: number } {
    const out = this.data;
    let n = 0;
    for (const d of this.live) {
      const o = n * DISTORT_INSTANCE_FLOATS;
      out[o] = d.x;
      out[o + 1] = d.y;
      out[o + 2] = d.z;
      out[o + 3] = d.radius;
      // 环宽换成占半径的几成（至少 2%：太细的环在半分辨率的缓冲里只剩锯齿）；0 = 团
      out[o + 4] = d.ring > 0 ? Math.max(0.02, Math.min(1, d.ring / d.radius)) : 0;
      out[o + 5] = d.strength;
      out[o + 6] = Math.min(1, d.age / d.life);
      const heat = d.noise > 0;
      out[o + 7] = heat ? d.height : d.from;
      out[o + 8] = d.flat && !heat ? 1 : 0;
      out[o + 9] = d.noise;
      out[o + 10] = heat ? (d.age * d.rise) / d.radius : 0;
      out[o + 11] = heat ? d.seed : 0;
      n++;
    }
    return { data: out, count: n };
  }
}
