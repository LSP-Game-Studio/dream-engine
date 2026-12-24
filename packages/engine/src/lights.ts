// 点光：火盆、灯笼、命中闪光、技能特效。在卡通明暗 / PBR 里给朝着它的面加一层光；shadows.count > 0 时最显眼的几盏投影（pointshadow.ts）。
// 这里不碰 GPU：渲染器每帧调 pack 把生效的灯写进一块数组（传到存储缓冲），调 packLightGrid 把它们分格。时间走特效时钟。
//
// 衰减模型：窗函数 (1 − (d / 半径)²)²——到半径处正好为 0、中心不发散（没有平方反比那种"贴近就爆白"）。
// 上限 MAX_POINT_LIGHTS 盏同时生效（一场灯会的量）；常驻的和一次性的闪光共用这个上限，超了丢掉离注视点最远的。
// 每个像素花的工夫只跟照得到它那一格的灯数有关（分格），不跟场上的总数有关。
import type { Vec3 } from '@dream/format';
import { LIGHT_CELL_COUNT_BITS, LIGHT_GRID, LIGHT_GRID_U32, MAX_POINT_LIGHTS, POINT_LIGHT_FLOATS, POINT_SHADOW_MAX } from './shaders';

export interface PointLightOptions {
  position: Vec3;
  /** 线性 rgb */
  color: Vec3;
  intensity: number;
  /** 照到多远（米），到这个距离衰减到 0 */
  radius: number;
  /** 参不参加投影的挑选（lights.shadows.count > 0 时）。缺省 true；补光、贴身的气焰给 false */
  shadow?: boolean;
  /** 离灯多近的东西不挡光（米）：灯放在碗里、笼子里时给到比它们大。缺省 0.3 */
  shadowNear?: number;
  /** 补光：只照亮，不在湿地、金属上打出高光（跟着主角走的灯用，不然地上总有一块跟着走的亮斑）；不投影。缺省 false。只对 pbr 材质有区别 */
  fill?: boolean;
  /**
   * 收拢 0..1（缺省 0 = 只有窗函数，照得匀）：1 = 窗函数之外再按平方反比往下掉，灯跟前一汪亮、半径的三成以外就暗下去——
   * 灯笼、石灯照地用。同样的 intensity 会暗不少，给到两三倍
   */
  focus?: number;
}

/** 点光投影的设置（renderer.lights.shadows） */
export interface PointShadowSettings {
  /** 几盏投影：0（缺省）关，最多 4。每盏每帧多画六面深度图；自动挑离注视点近、又亮的，换灯时淡入淡出 */
  count: number;
  /** 每一面的边长（像素）。缺省 512 */
  resolution: number;
  /** 软边：影子边缘的半径占到灯距离的几成。缺省 0.03 */
  softness: number;
  /** 每个像素每盏取几次。缺省 8 */
  taps: number;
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
  /** 参不参加投影的挑选 */
  shadow: boolean;
  shadowNear: number;
  /** 补光：不打高光、不投影 */
  readonly fill: boolean;
  /** 收拢 0..1，见 PointLightOptions.focus */
  focus: number;
  /** @internal 正在用第几个投影名额（−1 = 没有） */
  slot = -1;
  /** @internal 加进来的时刻：刚亮起来的灯影子直接就有，不淡入 */
  born = 0;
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
    this.fill = o.fill ?? false;
    this.focus = Math.min(1, Math.max(0, o.focus ?? 0));
    this.shadow = !this.fill && (o.shadow ?? true);
    this.shadowNear = o.shadowNear ?? 0.3;
    this.born = system.time;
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
  /**
   * 点光掠射的高光收几成（缺省 0 = 不收，1 = 全收）：灯贴着地、挨着墙，眼睛也贴着地看过去时，糙的石板、泥地上那一圈反光收掉，
   * 法线贴图拧到背面去的像素也不再一粒粒闪；磨光的、湿的照旧亮。有很多低处的灯的写实场景用
   */
  grazing = 0;
  /** 点光投影。count 缺省 0 = 关，不花任何东西 */
  readonly shadows: PointShadowSettings = { count: 0, resolution: 512, softness: 0.03, taps: 8 };
  /** @internal 投影名额：第 i 个给了哪盏灯、影子有多浓 */
  readonly slots: { light: PointLight | null; weight: number }[] = Array.from({ length: POINT_SHADOW_MAX }, () => ({ light: null, weight: 0 }));
  /** @internal 特效时钟走到哪 */
  time = 0;
  private slotTime = -1;
  /** @internal */
  dirty = false;
  private readonly lights: PointLight[] = [];
  /** 超过上限时挑灯用：每盏的得分、找第 max 小的得分用的草稿 */
  private scores = new Float64Array(64);
  private scratch = new Float64Array(64);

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
    for (const l of this.lights) l.removed = true;
    this.lights.length = 0;
    this.dirty = false;
  }

  /** 推进闪光的衰减。dt 用特效时钟 */
  update(dt: number): void {
    this.time += dt;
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
   * @internal 挑这一帧投影的灯（render 每帧叫一次，在 pack 之前）。返回用了几个名额（0…shadows.count；中间可能有空的）。
   * 得分 = 亮度 ×（离注视点越远越低）；已经占着名额的加三成，免得两盏差不多的灯来回换。被换下的先淡出，再把名额给新的；
   * 刚亮起来的灯（闪光）和头一帧不淡入。visible 判一盏灯照得到的球在不在镜头里
   */
  selectShadows(focus: ArrayLike<number>, visible: (x: number, y: number, z: number, r: number) => boolean): number {
    const count = Math.min(POINT_SHADOW_MAX, Math.max(0, Math.floor(this.shadows.count) || 0));
    const slots = this.slots;
    const first = this.slotTime < 0;
    const fade = first ? 1 : Math.max(0, this.time - this.slotTime) / 0.2;
    if (count === 0) {
      for (const s of slots) {
        if (s.light) s.light.slot = -1;
        s.light = null;
        s.weight = 0;
      }
      this.slotTime = -1;
      return 0;
    }
    this.compact();
    this.slotTime = this.time;
    const score = (l: PointLight): number => {
      const level = this.level(l) * this.strength;
      if (l.removed || !l.shadow || !(level > 0) || !(l.radius > l.shadowNear) || !visible(l.x, l.y, l.z, l.radius)) return 0;
      const lum = 0.3 * l.color[0] + 0.6 * l.color[1] + 0.1 * l.color[2];
      const d = Math.hypot(l.x - focus[0]!, l.y - focus[1]!, l.z - focus[2]!);
      return (lum * level * (l.slot >= 0 ? 1.3 : 1)) / (1 + (d / l.radius) ** 2 * 3);
    };
    // 前 count 名（盏数少、名额少：插入排序就够）
    const best: { l: PointLight; s: number }[] = [];
    for (const l of this.lights) {
      const s = score(l);
      if (s <= 0 || (best.length === count && s <= best[count - 1]!.s)) continue;
      let i = best.length;
      while (i > 0 && best[i - 1]!.s < s) i--;
      best.splice(i, 0, { l, s });
      if (best.length > count) best.pop();
    }
    const wanted = new Set(best.map((b) => b.l));
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i]!;
      if (s.light === null) continue;
      const keep = wanted.has(s.light) && i < count;
      s.weight = Math.min(1, Math.max(0, s.weight + (keep ? fade : -fade)));
      if (s.light.removed || i >= count || (!keep && s.weight <= 0)) {
        s.light.slot = -1;
        s.light = null;
        s.weight = 0;
      }
    }
    for (const { l } of best) {
      if (l.slot >= 0) continue;
      const i = slots.findIndex((s, k) => k < count && s.light === null);
      if (i < 0) break;
      slots[i]!.light = l;
      slots[i]!.weight = first || this.time - l.born < 0.1 ? 1 : Math.min(1, fade);
      l.slot = i;
    }
    let used = 0;
    for (let i = 0; i < count; i++) if (slots[i]!.light !== null) used = i + 1;
    return used;
  }

  /**
   * 选出这一帧生效的灯，写进 out[offset…]（每盏 POINT_LIGHT_FLOATS 个数：位置 xyz、半径、颜色 × 亮度、第几个投影名额 + 1（0 = 不投影））。返回写了几盏。
   * 没超过上限：全部写进去。超过上限：按"到注视点的距离 − 半径"留下最小的 max 盏（得分一样时先加的优先）。
   * 写出来的次序总是加入的次序——镜头走动时只要选中的还是那些灯，写出来的数就一个不变，调用方据此省掉重传和重新分格。
   */
  pack(focus: ArrayLike<number>, out: Float32Array, offset: number): number {
    this.compact();
    const lights = this.lights;
    const total = lights.length;
    const max = this.max;
    // 先数亮着的；没超过上限（平常都是这样）就不用算得分
    let live = 0;
    for (let i = 0; i < total; i++) {
      const l = lights[i]!;
      if (this.level(l) > 0 && l.radius > 0) live++;
    }
    // limit：得分不超过它的才留；ties：得分正好等于它的还能留几盏
    let limit = Infinity;
    let ties = Infinity;
    let scores = this.scores;
    if (live > max) {
      if (scores.length < total) {
        scores = this.scores = new Float64Array(total * 2);
        this.scratch = new Float64Array(total * 2);
      }
      const scratch = this.scratch;
      const fx = focus[0]!, fy = focus[1]!, fz = focus[2]!;
      let n = 0;
      for (let i = 0; i < total; i++) {
        const l = lights[i]!;
        if (!(this.level(l) > 0 && l.radius > 0)) continue;
        const score = Math.hypot(l.x - fx, l.y - fy, l.z - fz) - l.radius;
        scores[i] = score;
        scratch[n++] = score;
      }
      limit = nthSmallest(scratch, n, max - 1);
      let below = 0;
      for (let i = 0; i < n; i++) if (scratch[i]! < limit) below++;
      ties = max - below;
    }
    let n = 0;
    for (let i = 0; i < total && n < max; i++) {
      const l = lights[i]!;
      const level = this.level(l);
      if (!(level > 0 && l.radius > 0)) continue;
      if (live > max) {
        const score = scores[i]!;
        if (score > limit) continue;
        if (score === limit && ties-- <= 0) continue;
      }
      const o = offset + n * POINT_LIGHT_FLOATS;
      const k = level * this.strength;
      out[o] = l.x;
      out[o + 1] = l.y;
      out[o + 2] = l.z;
      out[o + 3] = l.radius;
      out[o + 4] = l.color[0] * k;
      out[o + 5] = l.color[1] * k;
      out[o + 6] = l.color[2] * k;
      // 小数部分放 focus（0…0.4：不到 0.5，判投影的地方照旧）；补光没有
      out[o + 7] = l.fill ? -1 : l.slot + 1 + (l.focus > 0 ? Math.min(1, l.focus) * 0.4 : 0);
      n++;
    }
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

/** a[0…n) 里第 k 小的数（k 从 0 起）。原地挪动 a（快速选择，平均线性）。 */
function nthSmallest(a: Float64Array, n: number, k: number): number {
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    // 三数取中当基准：已经排好的、全一样的输入都不退化
    const mid = (lo + hi) >> 1;
    const x = a[lo]!, y = a[mid]!, z = a[hi]!;
    const pivot = x < y ? (y < z ? y : x < z ? z : x) : x < z ? x : y < z ? z : y;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i]! < pivot) i++;
      while (a[j]! > pivot) j--;
      if (i <= j) {
        const t = a[i]!;
        a[i] = a[j]!;
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k]!;
  }
  return a[k]!;
}

/** 分格写进帧 uniform 的浮点数个数：原点 x、z，每米几格 x、z；x 方向几格，z 方向几格，两个未用 */
export const LIGHT_GRID_FLOATS = 8;

/**
 * 点光的分格：lights 里前 count 盏灯（pack 写好的，每盏 POINT_LIGHT_FLOATS 个数）照得到的那一块地面（世界 x、z 的包围盒）
 * 切成 nx × nz 格，每格记"哪几盏灯照得到"。着色器按像素的世界 x、z 查自己那一格，只算那几盏。
 *
 * 写出两样：
 *  · out[grid…] 的 LIGHT_GRID_FLOATS 个数：原点 x、z，每米几格 x、z，nx，nz（进帧 uniform）；
 *  · cells：前 nx × nz 个数是各格的条目（按行：z 格 × nx + x 格），条目 = 起点 << LIGHT_CELL_COUNT_BITS | 盏数，
 *    起点是这一格的灯的下标在 cells 里从哪开始；条目后面紧跟着各格的下标表（每格里按灯的下标从小到大）。
 * 返回 cells 用了多少个数（调用方只传这么多）。
 *
 * 格子多大：边长取灯的平均半径的一半左右，每边最多 LIGHT_GRID 格——格子比灯小，一格里就只有真照得到附近的那几盏；
 * 下标表放不下时（很多大灯叠在一起）把格子放大到放得下为止，最粗是一格（每个像素算全部的灯）。
 *
 * 保守：一盏灯按它的包围方块（中心 ± 半径，不看高度）落格，四边各再放宽一点（格子边上的像素在显卡的单精度下可能被算进隔壁那一格）。
 * 所以多算不漏算——照不到的灯在着色器里本来就是加 0，分格前后的画面一样。没有灯时 nx = nz = 0（所有像素都在格子外面）。
 * all = true：不分格，一格、每米 0 格，每个像素算全部的灯（PointLightSystem.grid = false；量"分格省了多少"、对照画面用）。
 */
export function packLightGrid(lights: Float32Array, count: number, out: Float32Array, grid: number, cells: Uint32Array, all = false): number {
  for (let i = 0; i < LIGHT_GRID_FLOATS; i++) out[grid + i] = 0;
  if (count <= 0) return 0;
  if (count > MAX_POINT_LIGHTS) count = MAX_POINT_LIGHTS;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  let radiusSum = 0;
  for (let i = 0; i < count; i++) {
    const o = i * POINT_LIGHT_FLOATS;
    const r = lights[o + 3]!;
    radiusSum += r;
    x0 = Math.min(x0, lights[o]! - r);
    x1 = Math.max(x1, lights[o]! + r);
    z0 = Math.min(z0, lights[o + 2]! - r);
    z1 = Math.max(z1, lights[o + 2]! + r);
  }
  // 包围盒自己也放宽一点：最外圈的像素不会因为舍入掉到格子外面
  const padX = (x1 - x0) * 1e-3 + 1e-3;
  const padZ = (z1 - z0) * 1e-3 + 1e-3;
  x0 -= padX;
  x1 += padX;
  z0 -= padZ;
  z1 += padZ;
  const capacity = cells.length;
  let cell = Math.max((radiusSum / count) * 0.5, (x1 - x0) / LIGHT_GRID, (z1 - z0) / LIGHT_GRID);
  let nx = 1;
  let nz = 1;
  let ox = 0, oz = 0, kx = 0, kz = 0;
  for (;;) {
    if (all) {
      // 不分格（对照用）：每米 0 格，所有像素都落在第 0 格，那一格记着全部的灯
      nx = 1;
      nz = 1;
      out[grid] = 0;
      out[grid + 1] = 0;
      out[grid + 2] = 0;
      out[grid + 3] = 0;
    } else {
      nx = Math.max(1, Math.min(LIGHT_GRID, Math.ceil((x1 - x0) / cell)));
      nz = Math.max(1, Math.min(LIGHT_GRID, Math.ceil((z1 - z0) / cell)));
      // 写进去的是单精度：格子的位置按写进去的那几个数算，和着色器里一致
      out[grid] = x0;
      out[grid + 1] = z0;
      out[grid + 2] = nx / (x1 - x0);
      out[grid + 3] = nz / (z1 - z0);
    }
    ox = out[grid]!;
    oz = out[grid + 1]!;
    kx = out[grid + 2]!;
    kz = out[grid + 3]!;
    if (all || (nx === 1 && nz === 1)) break;
    // 下标表要多长：每盏灯盖几格，加起来（不用真去填）
    let need = nx * nz;
    for (let i = 0; i < count && need <= capacity; i++) {
      const o = i * POINT_LIGHT_FLOATS;
      const r = lights[o + 3]!;
      need += (cellAt(lights[o]! + r, ox, kx, 0.02, nx) - cellAt(lights[o]! - r, ox, kx, -0.02, nx) + 1) * (cellAt(lights[o + 2]! + r, oz, kz, 0.02, nz) - cellAt(lights[o + 2]! - r, oz, kz, -0.02, nz) + 1);
    }
    if (need <= capacity) break;
    cell *= 1.5;
  }
  out[grid + 4] = nx;
  out[grid + 5] = nz;
  const n = nx * nz;
  // 第一遍：数每格几盏
  cells.fill(0, 0, n);
  for (let i = 0; i < count; i++) {
    const o = i * POINT_LIGHT_FLOATS;
    const r = lights[o + 3]!;
    // 格子坐标上四边各放宽 0.02 格
    const cx0 = cellAt(lights[o]! - r, ox, kx, -0.02, nx);
    const cx1 = cellAt(lights[o]! + r, ox, kx, 0.02, nx);
    const cz0 = cellAt(lights[o + 2]! - r, oz, kz, -0.02, nz);
    const cz1 = cellAt(lights[o + 2]! + r, oz, kz, 0.02, nz);
    for (let z = cz0; z <= cz1; z++) {
      const row = z * nx;
      for (let x = cx0; x <= cx1; x++) cells[row + x] = cells[row + x]! + 1;
    }
  }
  // 各格的起点：条目里先放"起点 << 位数"，盏数填下标的时候一盏一盏加回去
  let at = n;
  for (let i = 0; i < n; i++) {
    const c = cells[i]!;
    cells[i] = (at << LIGHT_CELL_COUNT_BITS) >>> 0;
    at += c;
  }
  const mask = (1 << LIGHT_CELL_COUNT_BITS) - 1;
  for (let i = 0; i < count; i++) {
    const o = i * POINT_LIGHT_FLOATS;
    const r = lights[o + 3]!;
    const cx0 = cellAt(lights[o]! - r, ox, kx, -0.02, nx);
    const cx1 = cellAt(lights[o]! + r, ox, kx, 0.02, nx);
    const cz0 = cellAt(lights[o + 2]! - r, oz, kz, -0.02, nz);
    const cz1 = cellAt(lights[o + 2]! + r, oz, kz, 0.02, nz);
    for (let z = cz0; z <= cz1; z++) {
      const row = z * nx;
      for (let x = cx0; x <= cx1; x++) {
        const c = cells[row + x]!;
        cells[(c >>> LIGHT_CELL_COUNT_BITS) + (c & mask)] = i;
        cells[row + x] = c + 1;
      }
    }
  }
  return at;
}

/** 世界坐标 v 落在第几格（原点 o、每米 k 格、放宽 pad 格），夹在 0…n − 1 */
function cellAt(v: number, o: number, k: number, pad: number, n: number): number {
  return Math.max(0, Math.min(n - 1, Math.floor((v - o) * k + pad)));
}

/** 分格那块缓冲的长度（u32 的个数；给调用方开缓冲用） */
export const LIGHT_GRID_LENGTH = LIGHT_GRID_U32;
