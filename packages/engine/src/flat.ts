// 平涂色（剪影、残影共用）：颜色和不透明度打包成一个 u32，存在实例数据的 misc.z 里；着色器里的解包见 shaders.ts 的 flatColor。
// 以及残影的簿记（谁活着、还剩多少不透明度、超了上限丢谁）。这里不碰 GPU，可在 Node 里测试。
import type { Vec3 } from '@dream/format';
import { FLAT_COLOR_RANGE, FX_COLOR_RANGE } from './shaders';

/**
 * 打包：rgb 各 8 位，开方编码（暗部精度高），量程 0..FLAT_COLOR_RANGE（可以带一点 HDR）；不透明度 8 位。
 * 不透明度 > 0 时至少是 1 / 255，不会被量化成 0。
 */
export function packFlat(color: Vec3, opacity: number): number {
  const enc = (v: number): number => Math.round(Math.sqrt(Math.min(Math.max(v, 0), FLAT_COLOR_RANGE) / FLAT_COLOR_RANGE) * 255);
  const a = opacity > 0 ? Math.max(1, Math.round(Math.min(opacity, 1) * 255)) : 0;
  return (enc(color[0]) | (enc(color[1]) << 8) | (enc(color[2]) << 16) | (a << 24)) >>> 0;
}

/** 解包（和着色器里的 flatColor 一致）：[r, g, b, 不透明度] */
export function unpackFlat(packed: number): [number, number, number, number] {
  const dec = (v: number): number => (v / 255) ** 2 * FLAT_COLOR_RANGE;
  return [dec(packed & 255), dec((packed >>> 8) & 255), dec((packed >>> 16) & 255), (packed >>> 24) / 255];
}

/** 实例自带的特效颜色打成 16 位：最高位 1 = 有，rgb 各 5 位、开方编码，量程 0..FX_COLOR_RANGE。null = 0（用全局的） */
export function packFxColor(color: Vec3 | null): number {
  if (color === null) return 0;
  const enc = (v: number): number => Math.round(Math.sqrt(Math.min(Math.max(v, 0), FX_COLOR_RANGE) / FX_COLOR_RANGE) * 31);
  return 0x8000 | enc(color[0]) | (enc(color[1]) << 5) | (enc(color[2]) << 10);
}

/** 解包（和着色器里的 fxColor 一致） */
export function unpackFxColor(bits: number): Vec3 | null {
  if ((bits & 0x8000) === 0) return null;
  const dec = (v: number): number => (v / 31) ** 2 * FX_COLOR_RANGE;
  return [dec(bits & 31), dec((bits >>> 5) & 31), dec((bits >>> 10) & 31)];
}

export interface AfterImageOptions {
  /** 线性 rgb：残影是单色的平涂身形（不带贴图、明暗和描边） */
  color: Vec3;
  /** 起始不透明度 0–1 */
  opacity: number;
  /** 寿命（秒，特效时钟）：线性淡到 0 */
  life: number;
}

/** 残影系统要渲染器替它做的三件事。S = 源实例，G = 定格出来的那一份 */
export interface AfterImageHost<S, G> {
  /** 把源实例此刻的姿势拷一份（世界矩阵、关节矩阵）。拷不了（实例已删）返回 null */
  clone(source: S): G | null;
  /** 写平涂色和不透明度 */
  paint(ghost: G, color: Vec3, opacity: number): void;
  release(ghost: G): void;
}

interface AfterImage<G> {
  ghost: G;
  color: Vec3;
  opacity: number;
  life: number;
  age: number;
}

/**
 * 残影：把一个蒙皮实例此刻的姿势定格一份，单色平涂，按寿命线性淡出后自己消失。
 * 不投影、不写深度、不进描边。同时存在的个数有上限，超了丢最旧的。
 */
export class AfterImageSystem<S, G> {
  private readonly items: AfterImage<G>[] = [];

  constructor(
    private readonly host: AfterImageHost<S, G>,
    /** 同时存在的残影个数上限（按实例数：一个角色拆成几个蒙皮网格就占几个） */
    readonly max = 64,
  ) {}

  /** 场上的残影数 */
  get count(): number {
    return this.items.length;
  }

  spawn(source: S, options: AfterImageOptions): void {
    if (!(options.opacity > 0) || !(options.life > 0)) return;
    const ghost = this.host.clone(source);
    if (ghost === null) return;
    while (this.items.length >= this.max) this.host.release(this.items.shift()!.ghost);
    const color: Vec3 = [options.color[0], options.color[1], options.color[2]];
    this.items.push({ ghost, color, opacity: Math.min(options.opacity, 1), life: options.life, age: 0 });
    this.host.paint(ghost, color, Math.min(options.opacity, 1));
  }

  /** 推进淡出。dt 用特效时钟 */
  update(dt: number): void {
    if (dt <= 0) return;
    const a = this.items;
    let w = 0;
    for (let i = 0; i < a.length; i++) {
      const it = a[i]!;
      it.age += dt;
      if (it.age >= it.life) {
        this.host.release(it.ghost);
        continue;
      }
      this.host.paint(it.ghost, it.color, it.opacity * (1 - it.age / it.life));
      a[w++] = it;
    }
    a.length = w;
  }

  clear(): void {
    for (const it of this.items) this.host.release(it.ghost);
    this.items.length = 0;
  }
}
