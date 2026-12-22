// 水面（2026-11-30，"海和水的表现力"）：一张专门的水面，主遍里不透明的东西和角色都画完之后单独一次绘制。
//
// 输入：
//   1. 水域场（WaterField）：游戏按地形算好的一张规则网格，每格四个量——
//        r 到岸的有符号距离（米，水里为正、岸上为负）：岸线、白浪、湿沙带、礁石周围的一圈都按它在片元里阈值，和网格无关，所以边是利落的；
//        g 视觉水深 0–1（0 = 浅滩透亮见底，1 = 深水饱和的蓝绿）：不是真的水深，是"看起来多深"（营地的浅湾可以很大一片都浅）；
//        b 外海程度 0–1（1 = 朝外海的岸，一道道浪往岸上推；0 = 战场里的水坑、河道，只在边上一圈泡沫）；
//        a 没用。
//      传成一张 rgba16float 贴图（线性过滤），顶点和片元都取。网格外面按边上的值（贴图夹边）：边上是外海。
//   2. 外观参数（WaterLook，线性颜色 + 数）：表现数据给，见 packages/game/data/view/water.yaml。
//   3. 画质档（WaterQuality）：low / mid / high，着色器的 override 常量——细节法线几层、焦散、碎光、涟漪个数、阴影取几次。
//   4. 涟漪（每帧）：站在 / 走过浅水的单位，最多 MAX_RIPPLES 个，位置、半径、强度、移动方向。
//   5. 时钟：water.time（场景给；null = 用渲染器的帧时钟）。营地按需出帧时水跟着环境动画的时钟走，停下就停在那一刻。
//
// 几何：一张平的网格，场的范围里每 meshStep 米一格（顶点按三个方向的正弦波起伏，离岸 2.5 米以内压平：岸边的地面只比水面低几厘米，
// 起伏会把地面从波谷里露出来），场外面一圈圈按几何级数放大的格子一直铺到 far 米外（不起伏），远处由雾和菲涅耳化进天色。
// 这个文件是纯数学（Node 里能测），GPU 的那一半在 watergpu.ts（setWater）、renderer.ts（主遍里画）和 shaders.ts（WATER_SHADER）。
import type { Vec3 } from '@dream/format';

/** 水面的外观（线性颜色）。缺省值是潮汐群岛的海；游戏用表现数据覆盖 */
export interface WaterLook {
  /** 浅滩的颜色（透亮的青） */
  shallow: Vec3;
  /** 中等水深 */
  mid: Vec3;
  /** 深水（饱和的蓝绿） */
  deep: Vec3;
  /** 天光：掠射角（远处、地平线）反射的颜色 */
  sky: Vec3;
  foam: Vec3;
  /** 焦散的颜色（乘强度后加在浅水上） */
  caustic: Vec3;
  /** 最浅处（贴岸）的不透明度（0 = 完全看得见底） */
  shallowAlpha: number;
  /** 浅滩最深处（落差点之前）的不透明度 */
  shoalAlpha: number;
  /** 落差点：视觉水深到多少从半透明的浅滩变成不透明、饱和的深水（河和水坑利落，外海缓） */
  dropAt: number;
  /** 菲涅耳：掠射角往天光色混多少 */
  fresnel: number;
  /** 起伏：波高（米，三道波叠起来的最大幅度）、最长那道的波长（米）、波速（米 / 秒）、法线夸张倍数（卡通高光要看得见） */
  waveHeight: number;
  waveLength: number;
  waveSpeed: number;
  waveNormal: number;
  /** 细节法线：空间频率（每米）、强度、流速 */
  detailScale: number;
  detailStrength: number;
  detailSpeed: number;
  /**
   * 卡通高光带：法线比平的水面多朝半程向量偏多少（两个点积之差）就亮起来，亮多少。按差值算，相机俯仰变了高光的多少不变
   */
  highlight: number;
  highlightStrength: number;
  /** 太阳的碎光：多密（0–1）、多亮 */
  glintDensity: number;
  glintStrength: number;
  /** 岸线泡沫：贴岸的白边宽（米）、往岸上推的浪线几道、间距（米）、速度（道 / 秒）、碎的程度 0–1、不透明度 */
  foamWidth: number;
  foamLines: number;
  foamSpacing: number;
  foamSpeed: number;
  foamBreakup: number;
  foamOpacity: number;
  /** 涨落：水线前后挪多少米、一个来回几秒 */
  tideAmplitude: number;
  tidePeriod: number;
  /** 湿沙带：涨到最高处再往岸上多宽（米）、压暗多少、反光多少 */
  wetWidth: number;
  wetDarken: number;
  wetSheen: number;
  /** 焦散：空间频率、强度、视觉水深到多少就看不见了 */
  causticScale: number;
  causticStrength: number;
  causticDepth: number;
  /** 单位脚下的涟漪：圈的间距（米）、强度 */
  rippleSpacing: number;
  rippleStrength: number;
  /** 写实的倒影（缺省 0）：1 = 水面按菲涅耳映出环境贴图里的天（r.setEnvironment 给的，带云），近看透出水色、远看是天；0 = 掠射角往 sky 那个固定的颜色走（卡通的画面） */
  reflect: number;
  /** 点光（灯笼、火把）落在水面上的倒影和照进浑水里的亮，0 = 不算（缺省），1 = 照实 */
  lamps: number;
  /** 水边的渐隐（米，按场里的到岸距离，缺省 0）：水从岸线起在这么宽的一段里从全透明长到该有的不透明度——静水没有一条硬的水线；0 = 照旧切一刀 */
  edgeFade: number;
}

export const DEFAULT_WATER_LOOK: WaterLook = {
  shallow: [0.36, 0.78, 0.7],
  mid: [0.06, 0.48, 0.58],
  deep: [0.02, 0.27, 0.42],
  sky: [0.55, 0.8, 0.82],
  foam: [0.95, 0.98, 0.96],
  caustic: [1.0, 1.0, 0.92],
  shallowAlpha: 0.4,
  shoalAlpha: 0.82,
  dropAt: 0.3,
  fresnel: 0.6,
  waveHeight: 0.05,
  waveLength: 5,
  waveSpeed: 0.7,
  waveNormal: 4,
  detailScale: 1.4,
  detailStrength: 0.22,
  detailSpeed: 0.35,
  highlight: 0.07,
  highlightStrength: 0.45,
  glintDensity: 0.35,
  glintStrength: 1.4,
  foamWidth: 0.3,
  foamLines: 3,
  foamSpacing: 0.6,
  foamSpeed: 0.28,
  foamBreakup: 0.55,
  foamOpacity: 0.92,
  tideAmplitude: 0.1,
  tidePeriod: 7,
  wetWidth: 0.35,
  wetDarken: 0.28,
  wetSheen: 0.12,
  causticScale: 1.6,
  causticStrength: 0.3,
  causticDepth: 0.45,
  rippleSpacing: 0.32,
  rippleStrength: 0.8,
  reflect: 0,
  lamps: 0,
  edgeFade: 0,
};

/** 画质档 */
export type WaterQuality = 'low' | 'mid' | 'high';

/** 每一档开了什么（着色器的 override 常量） */
export interface WaterTier {
  /** 细节法线几层（0 = 只有三道大波的解析法线） */
  detail: 0 | 1 | 2;
  caustics: boolean;
  glints: boolean;
  /** 涟漪最多算几个 */
  ripples: number;
  /** 水面上的阴影取几次（1 = 一次硬件比较，9 = 3 × 3） */
  shadowTaps: 1 | 9;
}

export const WATER_TIERS: Readonly<Record<WaterQuality, WaterTier>> = {
  high: { detail: 2, caustics: true, glints: true, ripples: 16, shadowTaps: 9 },
  mid: { detail: 1, caustics: true, glints: true, ripples: 8, shadowTaps: 9 },
  low: { detail: 0, caustics: false, glints: false, ripples: 4, shadowTaps: 1 },
};

/** 涟漪的上限（uniform 数组的长度） */
export const MAX_RIPPLES = 16;

/** 水域场：cols × rows 个格点，(x0, z0) 是第 0 列第 0 行，step 米一格，行优先，每格 4 个数（见文件头） */
export interface WaterField {
  x0: number;
  z0: number;
  step: number;
  cols: number;
  rows: number;
  data: Float32Array;
}

/** 一片水：场 + 水面高度 + 网格怎么铺 */
export interface WaterSurface {
  field: WaterField;
  /** 水面的高度（米） */
  level: number;
  /** 场的范围里网格多少米一格（缺省 1） */
  meshStep?: number;
  /** 网格从场的边往外铺多远（米，缺省 200） */
  far?: number;
  /**
   * 整片水（场 + 网格）在世界里平移多少米 [x, z]（缺省不挪）。每帧读：改它不重建网格、不重传贴图——
   * 沿一个方向周期重复的水域（跟着镜头走的无尽海岸）按周期挪过去就是下一段，不用每走一段重建一片。
   * 浪、细节、焦散都按世界坐标算，挪的时候不跳
   */
  offset?: [number, number];
  /**
   * 网格里整格都在岸上、离水线超过这么多米的格子不出三角形（缺省 2）：那里的片元反正全丢，
   * 不出就连顶点和片元都省了（岸占了大半个画面的俯视镜头，水面这一遍的填充少一半）。
   * 要比湿沙带（涨落幅度 + 湿沙宽）宽；给负数 = 不裁
   */
  landCull?: number;
}

/** 三道波：方向（弧度）、波长倍数、振幅倍数、速度倍数、相位。振幅倍数加起来是 1：波高参数就是最大幅度 */
export const WAVES: readonly { angle: number; length: number; amp: number; speed: number; phase: number }[] = [
  { angle: 0.6, length: 1, amp: 0.5, speed: 1, phase: 0 },
  { angle: 2.2, length: 0.61, amp: 0.3, speed: 1.17, phase: 1.7 },
  { angle: 4.0, length: 0.37, amp: 0.2, speed: 1.31, phase: 4.1 },
];

/** 三道波叠起来的高度（单位振幅：乘 waveHeight 才是米）和对 x、z 的偏导。着色器里是同一个公式 */
export function waveField(look: Pick<WaterLook, 'waveLength' | 'waveSpeed'>, x: number, z: number, t: number): [number, number, number] {
  let h = 0;
  let dx = 0;
  let dz = 0;
  for (const w of WAVES) {
    const k = (Math.PI * 2) / Math.max(0.05, look.waveLength * w.length);
    const cx = Math.cos(w.angle);
    const cz = Math.sin(w.angle);
    const ph = k * (cx * x + cz * z) - t * k * look.waveSpeed * w.speed + w.phase;
    h += w.amp * Math.sin(ph);
    const c = w.amp * k * Math.cos(ph);
    dx += c * cx;
    dz += c * cz;
  }
  return [h, dx, dz];
}

/** 起伏离岸多远压平：smoothstep(0.3, 2.5, 到岸距离)。着色器里同一个 */
export function waveAtten(sdf: number): number {
  const t = Math.min(1, Math.max(0, (sdf - 0.3) / 2.2));
  return t * t * (3 - 2 * t);
}

/** 涨落：水线此刻往岸上挪了多少米（正 = 涨） */
export function tideOffset(look: Pick<WaterLook, 'tideAmplitude' | 'tidePeriod'>, t: number): number {
  return look.tideAmplitude * Math.sin((t * Math.PI * 2) / Math.max(0.5, look.tidePeriod));
}

/** 在场上双线性取第 ch 个量；场外按边上的值 */
export function sampleWaterField(f: WaterField, x: number, z: number, ch = 0): number {
  const fx = Math.min(Math.max((x - f.x0) / f.step, 0), f.cols - 1);
  const fz = Math.min(Math.max((z - f.z0) / f.step, 0), f.rows - 1);
  const i = Math.min(Math.floor(fx), Math.max(0, f.cols - 2));
  const j = Math.min(Math.floor(fz), Math.max(0, f.rows - 2));
  const u = Math.min(1, fx - i);
  const v = Math.min(1, fz - j);
  const i1 = Math.min(i + 1, f.cols - 1);
  const j1 = Math.min(j + 1, f.rows - 1);
  const d = f.data;
  const a = d[(j * f.cols + i) * 4 + ch]!;
  const b = d[(j * f.cols + i1) * 4 + ch]!;
  const c = d[(j1 * f.cols + i) * 4 + ch]!;
  const e = d[(j1 * f.cols + i1) * 4 + ch]!;
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + e * u) * v;
}

/** 按一个取样函数建场：sample(x, z) 返回 [到岸距离, 视觉水深, 外海程度]。rect = [x0, x1, z0, z1] */
export function buildWaterField(rect: readonly [number, number, number, number], step: number, sample: (x: number, z: number) => readonly [number, number, number]): WaterField {
  const [x0, x1, z0, z1] = rect;
  const cols = Math.max(2, Math.round((x1 - x0) / step) + 1);
  const rows = Math.max(2, Math.round((z1 - z0) / step) + 1);
  const sx = (x1 - x0) / (cols - 1);
  const data = new Float32Array(cols * rows * 4);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const s = sample(x0 + i * sx, z0 + j * sx);
      const o = (j * cols + i) * 4;
      data[o] = s[0];
      data[o + 1] = Math.min(1, Math.max(0, s[1]));
      data[o + 2] = Math.min(1, Math.max(0, s[2]));
      data[o + 3] = 1;
    }
  }
  return { x0, z0, step: sx, cols, rows, data };
}

/** 网格的一列坐标：场里等距，外面按几何级数放大到 far 米 */
export function meshAxis(a: number, b: number, step: number, far: number): { coords: number[]; inside: boolean[] } {
  const n = Math.max(1, Math.round((b - a) / step));
  const inner: number[] = [];
  for (let i = 0; i <= n; i++) inner.push(a + ((b - a) * i) / n);
  const out: number[] = [];
  let s = step * 2;
  let d = 0;
  while (d < far) {
    d = Math.min(far, d + s);
    out.push(d);
    s *= 1.6;
  }
  const coords = [...out.map((o) => a - o).reverse(), ...inner, ...out.map((o) => b + o)];
  const inside = [...out.map(() => false), ...inner.map(() => true), ...out.map(() => false)];
  return { coords, inside };
}

/** 水面网格：顶点 (x, z, 起伏权重)，场里权重 1，外面第一圈 0.5、再外面 0；三角形从上往下看逆时针 */
export function buildWaterMesh(s: WaterSurface): { vertices: Float32Array; indices: Uint32Array; cols: number; rows: number } {
  const f = s.field;
  const step = s.meshStep ?? 1;
  const far = s.far ?? 200;
  const xa = meshAxis(f.x0, f.x0 + f.step * (f.cols - 1), step, far);
  const za = meshAxis(f.z0, f.z0 + f.step * (f.rows - 1), step, far);
  const cols = xa.coords.length;
  const rows = za.coords.length;
  const vertices = new Float32Array(cols * rows * 3);
  const firstIn = (inside: boolean[]): [number, number] => [inside.indexOf(true), inside.lastIndexOf(true)];
  const [xi0, xi1] = firstIn(xa.inside);
  const [zi0, zi1] = firstIn(za.inside);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const o = (j * cols + i) * 3;
      vertices[o] = xa.coords[i]!;
      vertices[o + 1] = za.coords[j]!;
      // 起伏权重：场里 1，场外一格 0.5，更远 0（大格子上的起伏只会走样）
      const ring = Math.max(Math.max(0, xi0 - i, i - xi1), Math.max(0, zi0 - j, j - zi1));
      vertices[o + 2] = ring === 0 ? 1 : ring === 1 ? 0.5 : 0;
    }
  }
  const all = new Uint32Array((cols - 1) * (rows - 1) * 6);
  const cull = s.landCull ?? 2;
  // 一格里到岸距离最大是多少：场是双线性的，最大值落在格点上——取这一格（夹到场的范围里）盖住的所有格点
  const node = (v: number, o: number, n: number): number => Math.min(n - 1, Math.max(0, (v - o) / f.step));
  const xn0 = xa.coords.map((x) => Math.floor(node(x, f.x0, f.cols) + 1e-6));
  const xn1 = xa.coords.map((x) => Math.ceil(node(x, f.x0, f.cols) - 1e-6));
  const zn0 = za.coords.map((z) => Math.floor(node(z, f.z0, f.rows) + 1e-6));
  const zn1 = za.coords.map((z) => Math.ceil(node(z, f.z0, f.rows) - 1e-6));
  const dry = (i: number, j: number): boolean => {
    for (let jj = zn0[j]!; jj <= zn1[j + 1]!; jj++) {
      const base = jj * f.cols;
      for (let ii = xn0[i]!; ii <= xn1[i + 1]!; ii++) if (f.data[(base + ii) * 4]! >= -cull) return false;
    }
    return true;
  };
  let k = 0;
  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < cols; i++) {
      if (cull >= 0 && dry(i, j)) continue;
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      all[k++] = a;
      all[k++] = c;
      all[k++] = d;
      all[k++] = a;
      all[k++] = d;
      all[k++] = b;
    }
  }
  // 整片都在岸上（没有一格留下）时留一个退化的三角形：缓冲不能是空的
  const indices = k === all.length ? all : all.slice(0, Math.max(3, k));
  return { vertices, indices, cols, rows };
}

// toHalf 用的一对共享缓冲的数组（每次调用新建两个数组的话，一片大水面三十万个数要几十毫秒）
const HALF_F32 = new Float32Array(1);
const HALF_U32 = new Uint32Array(HALF_F32.buffer);

/** float32 → float16 的位（rgba16float 的贴图用；就近舍入，溢出到无穷） */
export function toHalf(v: number): number {
  HALF_F32[0] = v;
  const x = HALF_U32[0]!;
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant !== 0 ? 0x200 : 0);
  let e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - e);
    if (mant & 0x1000) mant += 0x2000;
    return sign | (mant >>> 13);
  }
  if (mant & 0x1000) {
    mant += 0x2000;
    if (mant & 0x800000) {
      mant = 0;
      e += 1;
      if (e >= 0x1f) return sign | 0x7c00;
    }
  }
  return sign | (e << 10) | (mant >>> 13);
}

/** float16 的位 → 数（测试用） */
export function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 0x1f) return m !== 0 ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** 场 → rgba16float 的像素（每格 4 个半精度） */
export function packWaterField(f: WaterField): Uint16Array {
  const out = new Uint16Array(f.cols * f.rows * 4);
  for (let i = 0; i < out.length; i++) out[i] = toHalf(f.data[i]!);
  return out;
}

/** 水面 uniform 的浮点数个数：20 行参数 + 涟漪每个两行 */
export const WATER_PARAM_ROWS = 20;
export const WATER_FLOATS = (WATER_PARAM_ROWS + MAX_RIPPLES * 2) * 4;

/**
 * 水面的状态（CPU 这一半）：外观、画质档、时钟、这一帧的涟漪、当前的场。渲染器持有一个（r.water），着色器的 uniform 由 pack 打包。
 * 涟漪每帧由场景重写：beginRipples() 清空，ripple(...) 一个个加（超过上限的丢掉）
 */
export class WaterState {
  /** 外观。改了之后下一帧生效（每帧都打包） */
  look: WaterLook = { ...DEFAULT_WATER_LOOK, shallow: [...DEFAULT_WATER_LOOK.shallow], mid: [...DEFAULT_WATER_LOOK.mid], deep: [...DEFAULT_WATER_LOOK.deep], sky: [...DEFAULT_WATER_LOOK.sky], foam: [...DEFAULT_WATER_LOOK.foam], caustic: [...DEFAULT_WATER_LOOK.caustic] };
  /** 画质档：改了之后渲染器换管线（新管线编好之前照旧用老的） */
  quality: WaterQuality = 'high';
  /** 水面的时钟（秒）。null = 用渲染器的帧时钟 */
  time: number | null = null;
  /** 调试：关掉水面这一遍（量开销用） */
  enabled = true;
  /**
   * 水面接屏幕空间反射：映出画面里的岸、树、房子（要开 r.post.ssr，look.reflect 大于 0；打不中的地方仍是环境图里的天）。
   * 开了以后水面把自己的法线、深度写进 G 缓冲，所以不能和边缘检测的描边一起用。缺省关
   */
  mirror = false;
  /** 当前的水（渲染器的 setWater 设） */
  surface: WaterSurface | null = null;
  readonly ripples = new Float32Array(MAX_RIPPLES * 8);
  rippleCount = 0;

  /** 清空这一帧的涟漪 */
  beginRipples(): void {
    this.rippleCount = 0;
  }

  /**
   * 加一个涟漪：(x, z) 位置，radius 半径（米，单位的身体半径），strength 0–1（站着不动的一圈很淡，走动的强），
   * (dx, dz) 移动方向（没在动给 0, 0），seed 错开相位。满了返回 false
   */
  ripple(x: number, z: number, radius: number, strength: number, dx = 0, dz = 0, seed = 0): boolean {
    if (this.rippleCount >= MAX_RIPPLES) return false;
    const o = this.rippleCount * 8;
    const r = this.ripples;
    r[o] = x;
    r[o + 1] = z;
    r[o + 2] = Math.max(0.05, radius);
    r[o + 3] = Math.min(1, Math.max(0, strength));
    const len = Math.hypot(dx, dz);
    r[o + 4] = len > 1e-4 ? dx / len : 0;
    r[o + 5] = len > 1e-4 ? dz / len : 0;
    r[o + 6] = Math.min(1, len);
    r[o + 7] = seed;
    this.rippleCount++;
    return true;
  }

  /** 某一点在场上的取样：[到岸距离, 视觉水深, 外海程度]；没有水为 null */
  sample(x: number, z: number): [number, number, number] | null {
    const s = this.surface;
    if (s === null) return null;
    const lx = x - (s.offset?.[0] ?? 0);
    const lz = z - (s.offset?.[1] ?? 0);
    return [sampleWaterField(s.field, lx, lz, 0), sampleWaterField(s.field, lx, lz, 1), sampleWaterField(s.field, lx, lz, 2)];
  }

  /** 水面在 (x, z) 此刻的高度和坡度（漂浮物跟着起伏）：[y, ∂y/∂x, ∂y/∂z]。没有水返回 null */
  surfaceAt(x: number, z: number, t: number): [number, number, number] | null {
    const s = this.surface;
    if (s === null) return null;
    const amp = this.look.waveHeight * waveAtten(sampleWaterField(s.field, x - (s.offset?.[0] ?? 0), z - (s.offset?.[1] ?? 0), 0));
    const w = waveField(this.look, x, z, t);
    return [s.level + w[0] * amp, w[1] * amp, w[2] * amp];
  }

  /** 打包 uniform（纯函数式：只写 out）。time = 这一帧水的时钟 */
  pack(out: Float32Array, time: number): Float32Array {
    const L = this.look;
    const s = this.surface;
    const f = s?.field;
    let r = 0;
    const row = (a: number, b: number, c: number, d: number): void => {
      out[r] = a;
      out[r + 1] = b;
      out[r + 2] = c;
      out[r + 3] = d;
      r += 4;
    };
    const ox = s?.offset?.[0] ?? 0;
    const oz = s?.offset?.[1] ?? 0;
    // 0 场：第 0 格的 x0, z0（已经加上平移）, 1/格距, 未用（贴图坐标 = ((p − x0z0) / 格距 + 0.5) / 贴图尺寸：格点落在纹素中心）
    row((f?.x0 ?? 0) + ox, (f?.z0 ?? 0) + oz, 1 / Math.max(1e-6, f?.step ?? 1), 0);
    // 1 水面：高度, 时钟, 涨落（此刻的水线偏移，米）, 涨落的最大幅度
    row(s?.level ?? 0, time, tideOffset(L, time), Math.abs(L.tideAmplitude));
    row(L.shallow[0], L.shallow[1], L.shallow[2], clamp01(L.shallowAlpha));
    row(L.mid[0], L.mid[1], L.mid[2], clamp01(L.shoalAlpha));
    row(L.deep[0], L.deep[1], L.deep[2], Math.min(0.95, Math.max(0.05, L.dropAt)));
    row(L.sky[0], L.sky[1], L.sky[2], Math.max(0, L.fresnel));
    row(L.foam[0], L.foam[1], L.foam[2], clamp01(L.foamOpacity));
    // 7 泡沫：白边宽, 浪线道数, 间距, 速度
    row(Math.max(0.01, L.foamWidth), Math.max(0, L.foamLines), Math.max(0.05, L.foamSpacing), L.foamSpeed);
    // 8 泡沫：碎的程度, 涟漪间距, 涟漪强度, 未用
    row(clamp01(L.foamBreakup), Math.max(0.05, L.rippleSpacing), Math.max(0, L.rippleStrength), clamp01(L.reflect));
    // 9 起伏：波高, 波长, 波速, 法线夸张
    row(Math.max(0, L.waveHeight), Math.max(0.05, L.waveLength), L.waveSpeed, Math.max(0, L.waveNormal));
    // 10 细节法线：频率, 强度, 流速, 灯火倒影的量
    row(Math.max(0.01, L.detailScale), Math.max(0, L.detailStrength), L.detailSpeed, Math.max(0, L.lamps));
    // 11 光：高光阈值, 高光强度, 碎光密度, 碎光强度
    row(L.highlight, Math.max(0, L.highlightStrength), clamp01(L.glintDensity), Math.max(0, L.glintStrength));
    // 12 湿沙：宽, 压暗, 反光, 水边渐隐的宽
    row(Math.max(0.01, L.wetWidth), clamp01(L.wetDarken), Math.max(0, L.wetSheen), Math.max(0, L.edgeFade));
    // 13 焦散：颜色, 强度
    row(L.caustic[0], L.caustic[1], L.caustic[2], Math.max(0, L.causticStrength));
    // 14 焦散：频率, 到多深看不见, 涟漪个数, 未用
    row(Math.max(0.01, L.causticScale), Math.max(0.01, L.causticDepth), this.rippleCount, 0);
    // 15 平移：网格的顶点在顶点着色器里加上它
    row(ox, oz, 0, 0);
    // 16–19 留着
    while (r < WATER_PARAM_ROWS * 4) row(0, 0, 0, 0);
    out.set(this.ripples.subarray(0, MAX_RIPPLES * 8), WATER_PARAM_ROWS * 4);
    return out;
  }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
