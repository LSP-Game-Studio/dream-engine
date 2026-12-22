// 投影贴花：血、焦痕、裂纹、霜——用一个盒子把一张贴图从某个方向"印"到场景上：坡地、台阶、石头都贴得住，角色身上不印。
// 和地面标记里的贴花（marks 的 pattern: 'decal'）不是一回事：那个是水墨画法的平面印子，这个是写实画面用的，受主光、点光、影子，
// 湿的地方有高光（血、水渍）。画在主遍之后、合成遍之前（环境遮蔽、屏幕空间反射、体积光都算在它上面）。
//
// 做法见 fxshaders.ts 的 DECAL_SHADER：读 G 缓冲的 1/深度反算世界位置，变到盒子里取贴图。
// 角色（蒙皮实例、InstanceOptions.decals = false 的、发丝）不印——靠 G 缓冲第四路的记号，只在描边模式 none / hull 时有；
// 描边走边缘检测（edge / mixed）时第四路放的是物体 id，分不出角色，会印到身上。
//
// 这里不碰 GPU：全是 CPU 上的簿记（环形、洇开、变干、淡出、按镜头剔除），时间走特效时钟，可在 Node 里测试。
import type { Vec3 } from '@dream/format';
import { sphereInFrustum } from './cull';
import { DECAL_INSTANCE_FLOATS } from './fxshaders';

/** 没有贴图时按解析式画的几种：飞溅、焦痕、裂纹、霜 */
export type DecalPattern = 'splat' | 'scorch' | 'crack' | 'frost';
const PATTERN_INDEX: Record<DecalPattern, number> = { splat: -1, scorch: -2, crack: -3, frost: -4 };

export interface DecalOptions {
  /** 盒子的中心（一般就是落点） */
  position: Vec3;
  /** 半边长（米）：一个数 = 正方形；[沿贴图横向, 沿贴图纵向] */
  size: number | [number, number];
  /** 投影方向上往两边各够多远（米）。缺省 = 半边长的 0.6，夹在 0.25–1.2：大了会印到旁边的矮台上，小了贴不满坡 */
  depth?: number;
  /** 贴在朝哪边的面上（朝外的方向，不必归一化）。缺省 [0, 1, 0]：从上往下印在地上；墙上的给墙的法线 */
  normal?: Vec3;
  /** 绕投影方向转多少（弧度）；给了 direction 就不看它 */
  rotation?: number;
  /** 贴图的横轴（u 增大）指向世界的哪边：有方向的飞溅给打击方向 */
  direction?: Vec3;
  /** 特效贴图的格子（renderer.fx.cell）；不给、< 0 = 照 pattern 画解析形状。亮度 = 厚薄 */
  sprite?: number;
  /** 缺省 'splat' */
  pattern?: DecalPattern;
  /** 薄处的底色（线性反照率，不是发光的颜色：血 [0.075, 0.003, 0.002]，厚处 [0.02, 0.001, 0.001]、焦痕 [0.012, 0.011, 0.01]） */
  color: Vec3;
  /** 厚处的底色。缺省 = color */
  core?: Vec3;
  opacity?: number;
  /** 边硬不硬 0–1：0 = 浓淡就是不透明度（焦痕、灰），1 = 薄处也盖得实、边是利的（血）。缺省 0.8 */
  hard?: number;
  /** 湿 0–1：粗糙度往 0.08 走，出高光、映天。缺省 0 */
  wet?: number;
  /** 几秒干透：wet 落到 dryTo（缺省 wet 的四分之一）。不给 = 一直湿着 */
  dry?: number;
  dryTo?: number;
  /** 干的时候的粗糙度。缺省 0.85 */
  roughness?: number;
  /** 用贴图的浓淡当高度，把法线掰多少（血的边缘鼓起来、裂纹凹下去给负数）。缺省 0.35；0 = 不掰，省两次取样 */
  bump?: number;
  /** 几秒洇开（从中间、从浓处往外）。缺省 0 = 一下就在 */
  grow?: number;
  /** 洇开前的大小占几成。缺省 0.45 */
  growFrom?: number;
  /** 存在多久（秒，不算淡出）。缺省 0 = 一直在，直到被新的顶掉或者 clear() */
  life?: number;
  /** 钉住：场景自带的痕迹，满了也不顶掉它（不计进 capacity；由放的人自己 remove） */
  pinned?: boolean;
  /** 最后几秒淡出。缺省 2 */
  fade?: number;
  /** 自发光（线性 rgb，按浓淡给）：刚裂开的地缝、烧着的焦痕 */
  emissive?: Vec3;
  /** 自发光几秒凉透（二次曲线）。缺省 0 = 一直亮 */
  emissiveLife?: number;
}

export class Decal {
  /** 不透明度的倍数，随时可改 */
  opacity = 1;
  /** @internal 盒子的三根轴（单位向量）：贴图横向、朝外、贴图纵向 */
  readonly axes = new Float32Array(9);
  /** @internal */
  age = 0;
  /** @internal 从哪一刻起淡出；Infinity = 不淡 */
  fadeAt = Infinity;
  /** @internal */
  fade: number;
  /** @internal */
  removed = false;
  /** @internal */
  readonly radius: number;
  /** @internal */
  constructor(
    /** @internal */ readonly o: Readonly<DecalOptions>,
    /** @internal */ readonly half: readonly [number, number, number],
  ) {
    this.fade = Math.max(0, o.fade ?? 2);
    if (o.life !== undefined && o.life > 0) this.fadeAt = o.life;
    this.radius = Math.hypot(half[0], half[1], half[2]);
    const n = o.normal ?? [0, 1, 0];
    const nl = Math.hypot(n[0], n[1], n[2]) || 1;
    const nx = n[0] / nl, ny = n[1] / nl, nz = n[2] / nl;
    // 横轴：给了方向就用它在面上的投影；没给就从世界的 +x（面正好朝 ±x 时用 +z）转 rotation
    let d = o.direction;
    if (d !== undefined && Math.hypot(ny * d[2] - nz * d[1], nz * d[0] - nx * d[2], nx * d[1] - ny * d[0]) < 1e-5) d = undefined;
    const s: Vec3 = d ?? (Math.abs(nx) > 0.9 ? [0, 0, 1] : [1, 0, 0]);
    const k = s[0] * nx + s[1] * ny + s[2] * nz;
    let tx = s[0] - nx * k, ty = s[1] - ny * k, tz = s[2] - nz * k;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    // 纵轴 = 横轴 × 朝外：朝上的面上，横轴 +x 时纵轴是 +z（贴图正着躺在地上）
    let bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
    const r = d === undefined ? (o.rotation ?? 0) : 0;
    if (r !== 0) {
      const c = Math.cos(r), q = Math.sin(r);
      const ux = tx * c + bx * q, uy = ty * c + by * q, uz = tz * c + bz * q;
      bx = bx * c - tx * q; by = by * c - ty * q; bz = bz * c - tz * q;
      tx = ux; ty = uy; tz = uz;
    }
    this.axes.set([tx, ty, tz, nx, ny, nz, bx, by, bz]);
  }

  /** 从现在起用 seconds 秒淡掉，然后自己没 */
  fadeOut(seconds = 0.5): void {
    if (this.age < this.fadeAt) this.fadeAt = this.age;
    this.fade = Math.max(seconds, 1e-3);
  }

  /** 立刻拿掉 */
  remove(): void {
    this.removed = true;
  }
}

const easeOut = (t: number): number => 1 - (1 - t) * (1 - t) * (1 - t);

export class DecalSystem {
  /** 同时最多几个：快满时最旧的先淡掉腾地方（不会一下子没），再多就直接顶掉最旧的 */
  capacity: number;
  /** 整体的不透明度（血量设置：0 = 全不画） */
  opacity = 1;
  private live: Decal[] = [];
  /** 钉住的：画在最底下 */
  private pinned: Decal[] = [];
  private data = new Float32Array(64 * DECAL_INSTANCE_FLOATS);

  constructor(capacity = 1024) {
    this.capacity = capacity;
  }

  /** 场上有几个 */
  get count(): number {
    return this.live.length + this.pinned.length;
  }

  add(o: DecalOptions): Decal {
    const w = Math.max(0.01, typeof o.size === 'number' ? o.size : o.size[0]);
    const h = Math.max(0.01, typeof o.size === 'number' ? o.size : o.size[1]);
    const depth = Math.max(0.01, o.depth ?? Math.min(1.2, Math.max(0.25, Math.max(w, h) * 0.6)));
    const d = new Decal(o, [w, depth, h]);
    if (o.pinned) {
      this.pinned.push(d);
      return d;
    }
    const live = this.live;
    // 留 1/16 的余量：最旧的那几个先开始淡
    const over = live.length - Math.floor(this.capacity * 0.9375);
    for (let i = 0; i <= over && i < live.length; i++) {
      const old = live[i]!;
      if (old.age < old.fadeAt) old.fadeOut(0.6);
    }
    while (live.length >= Math.max(1, this.capacity)) live.shift();
    live.push(d);
    return d;
  }

  clear(): void {
    this.live.length = this.pinned.length = 0;
  }

  /** 推进时间（特效时钟） */
  update(dt: number): void {
    this.step(this.live, dt);
    this.step(this.pinned, dt);
  }

  private step(live: Decal[], dt: number): void {
    let w = 0;
    for (let i = 0; i < live.length; i++) {
      const d = live[i]!;
      d.age += dt;
      if (d.removed || d.age >= d.fadeAt + d.fade) continue;
      live[w++] = d;
    }
    live.length = w;
  }

  /**
   * 打包看得见的（planes = 相机的六个平面；不给就全要），旧的在前、新的在后（新的盖在旧的上面）。返回的数组在下次 build 前有效。
   * 每个 DECAL_INSTANCE_FLOATS 个数，布局见 fxshaders.ts
   */
  build(planes?: Float32Array): { data: Float32Array; count: number } {
    const live = this.pinned.length > 0 ? [...this.pinned, ...this.live] : this.live;
    if (this.opacity <= 0) return { data: this.data, count: 0 };
    if (this.data.length < live.length * DECAL_INSTANCE_FLOATS) this.data = new Float32Array(Math.max(live.length, this.data.length / DECAL_INSTANCE_FLOATS * 2) * DECAL_INSTANCE_FLOATS);
    const out = this.data;
    let n = 0;
    for (let i = 0; i < live.length; i++) {
      const d = live[i]!;
      if (d.removed) continue;
      const { o, half, axes, age } = d;
      const p = o.position;
      if (planes !== undefined && !sphereInFrustum(planes, p[0], p[1], p[2], d.radius)) continue;
      const fade = age > d.fadeAt ? Math.max(0, 1 - (age - d.fadeAt) / Math.max(d.fade, 1e-3)) : 1;
      const opacity = (o.opacity ?? 1) * d.opacity * this.opacity * fade;
      if (opacity <= 0) continue;
      const g = o.grow !== undefined && o.grow > 0 ? easeOut(Math.min(1, age / o.grow)) : 1;
      const from = o.growFrom ?? 0.45;
      const scale = from + (1 - from) * g;
      const wet = o.wet ?? 0;
      const dryness = o.dry !== undefined && o.dry > 0 ? Math.min(1, age / o.dry) : 0;
      const heat = o.emissive === undefined ? 0 : o.emissiveLife !== undefined && o.emissiveLife > 0 ? Math.max(0, 1 - age / o.emissiveLife) ** 2 : 1;
      const core = o.core ?? o.color;
      const e = o.emissive;
      const sprite = o.sprite !== undefined && o.sprite >= 0 ? o.sprite : PATTERN_INDEX[o.pattern ?? 'splat'];
      const q = n * DECAL_INSTANCE_FLOATS;
      out[q] = p[0]; out[q + 1] = p[1]; out[q + 2] = p[2]; out[q + 3] = half[1];
      out[q + 4] = axes[0]!; out[q + 5] = axes[1]!; out[q + 6] = axes[2]!; out[q + 7] = half[0] * scale;
      out[q + 8] = axes[6]!; out[q + 9] = axes[7]!; out[q + 10] = axes[8]!; out[q + 11] = half[2] * scale;
      out[q + 12] = o.color[0]; out[q + 13] = o.color[1]; out[q + 14] = o.color[2]; out[q + 15] = opacity;
      out[q + 16] = core[0]; out[q + 17] = core[1]; out[q + 18] = core[2]; out[q + 19] = wet + ((o.dryTo ?? wet * 0.25) - wet) * dryness;
      out[q + 20] = sprite;
      // 洇开的阈值：从浓处先出来
      out[q + 21] = (1 - g) * 0.85;
      out[q + 22] = o.bump ?? 0.35;
      out[q + 23] = o.roughness ?? 0.85;
      out[q + 24] = e ? e[0] * heat : 0; out[q + 25] = e ? e[1] * heat : 0; out[q + 26] = e ? e[2] * heat : 0;
      out[q + 27] = o.hard ?? 0.8;
      n++;
    }
    return { data: out, count: n };
  }
}
