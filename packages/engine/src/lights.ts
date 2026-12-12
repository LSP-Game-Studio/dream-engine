// 点光：火盆、命中闪光、技能特效。不投影，只在卡通明暗里给朝着它的面加一层光。
// 这里不碰 GPU：渲染器每帧调 pack 把生效的灯写进帧 uniform。时间走特效时钟。
//
// 衰减模型：窗函数 (1 − (d / 半径)²)²——到半径处正好为 0、中心不发散（没有平方反比那种"贴近就爆白"）。
// 上限 MAX_POINT_LIGHTS 盏同时生效；常驻的和一次性的闪光共用这个上限，超了丢掉离注视点最远的。
import type { Vec3 } from '@dream/format';
import { LIGHT_GRID, LIGHT_GRID_CELLS, MAX_POINT_LIGHTS, POINT_LIGHT_FLOATS } from './shaders';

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
  /** 分格：每个像素只算照得到它那一格的灯（见 packLightGrid）。false = 每个像素算全部的灯，画面一样、只是慢——量开销、对照用 */
  grid = true;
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

/**
 * 点光的分格：pack 写好的 count 盏灯（在 out[lights…]）照得到的那一块地面（世界 x、z 的包围盒）切成 LIGHT_GRID × LIGHT_GRID 格，
 * 每格记"哪几盏灯照得到"——写进 out[grid…]（原点 x、z，每米几格 x、z）和 cells（每格一个位掩码，按行：z 格 × LIGHT_GRID + x 格）。
 * 着色器按像素的世界 x、z 查自己那一格，只算那几盏。
 *
 * 保守：一盏灯按它的包围方块（中心 ± 半径，不看高度）落格，四边各再放宽一点（格子边上的像素在显卡的单精度下可能被算进隔壁那一格）。
 * 所以多算不漏算——照不到的灯在着色器里本来就是加 0，分格前后的画面一样。没有灯时格子是空的（每米 0 格，所有像素都落在第 0 格、掩码 0）。
 * all = true：不分格，每个像素算全部的灯（PointLightSystem.grid = false；量"分格省了多少"、对照画面用）。
 */
export function packLightGrid(out: Float32Array, lights: number, count: number, grid: number, cells: Uint32Array, all = false): void {
  cells.fill(0);
  if (all && count > 0) {
    // 不分格（对照用）：每米 0 格，所有像素都落在第 0 格，那一格记着全部的灯——就是分格之前"每个像素把所有的灯过一遍"
    out[grid] = 0;
    out[grid + 1] = 0;
    out[grid + 2] = 0;
    out[grid + 3] = 0;
    cells[0] = count >= 32 ? 0xffffffff : ((1 << count) - 1) >>> 0;
    return;
  }
  if (count <= 0) {
    out[grid] = 0;
    out[grid + 1] = 0;
    out[grid + 2] = 0;
    out[grid + 3] = 0;
    return;
  }
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < count; i++) {
    const o = lights + i * POINT_LIGHT_FLOATS;
    const r = out[o + 3]!;
    x0 = Math.min(x0, out[o]! - r);
    x1 = Math.max(x1, out[o]! + r);
    z0 = Math.min(z0, out[o + 2]! - r);
    z1 = Math.max(z1, out[o + 2]! + r);
  }
  // 包围盒自己也放宽一点：最外圈的像素不会因为舍入掉到格子外面
  const padX = (x1 - x0) * 1e-3 + 1e-3;
  const padZ = (z1 - z0) * 1e-3 + 1e-3;
  x0 -= padX;
  x1 += padX;
  z0 -= padZ;
  z1 += padZ;
  // 写进去的是单精度：格子的位置按写进去的那两个数算，和着色器里一致
  out[grid] = x0;
  out[grid + 1] = z0;
  out[grid + 2] = LIGHT_GRID / (x1 - x0);
  out[grid + 3] = LIGHT_GRID / (z1 - z0);
  const ox = out[grid]!, oz = out[grid + 1]!, kx = out[grid + 2]!, kz = out[grid + 3]!;
  const last = LIGHT_GRID - 1;
  for (let i = 0; i < count; i++) {
    const o = lights + i * POINT_LIGHT_FLOATS;
    const r = out[o + 3]!;
    // 格子坐标上四边各放宽 0.02 格
    const cx0 = Math.max(0, Math.min(last, Math.floor((out[o]! - r - ox) * kx - 0.02)));
    const cx1 = Math.max(0, Math.min(last, Math.floor((out[o]! + r - ox) * kx + 0.02)));
    const cz0 = Math.max(0, Math.min(last, Math.floor((out[o + 2]! - r - oz) * kz - 0.02)));
    const cz1 = Math.max(0, Math.min(last, Math.floor((out[o + 2]! + r - oz) * kz + 0.02)));
    const bit = 1 << i;
    for (let z = cz0; z <= cz1; z++) {
      const row = z * LIGHT_GRID;
      for (let x = cx0; x <= cx1; x++) cells[row + x] = (cells[row + x]! | bit) >>> 0;
    }
  }
}

/** 分格的掩码数组长度（给调用方开缓冲用） */
export const LIGHT_GRID_LENGTH = LIGHT_GRID_CELLS;
