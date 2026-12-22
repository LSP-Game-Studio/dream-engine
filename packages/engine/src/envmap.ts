// 环境贴图：PBR 材质反射的"周围"。在 CPU 上把一个"方向 → 亮度"的函数烘成一张带 mip 的立方体贴图——
// 最清楚的一级给镜面一样的表面，越往下越糊，粗糙的表面取糊的那几级；最糊的两级当漫反射的环境光。
// 纯数学，不碰 GPU，Node 里可测。上传在 Renderer.setEnvironment。
//
// 没有做严格的按粗糙度预滤波：每一级是上一级的 2×2 平均。对风格化的写实够用，也便宜（64² 的一张图几毫秒）。
import type { Vec3 } from '@dream/format';

/** 方向（单位向量）→ 线性 rgb 的亮度，可以大于 1（灯、太阳） */
export type EnvFn = (x: number, y: number, z: number) => Vec3;

export interface EnvMapData {
  /** 最清楚那一级的边长（2 的幂） */
  size: number;
  /** levels[级][面] = 这一面的 rgb（每个纹素 3 个数）。面的顺序是 +X −X +Y −Y +Z −Z */
  levels: Float32Array[][];
}

/**
 * 立方体贴图的面上一点对应的方向（没归一化）。u、v ∈ [−1, 1]，u 向右、v 向下（贴图坐标），
 * 面的朝向照 WebGPU 的规定
 */
export function cubeDir(face: number, u: number, v: number): Vec3 {
  switch (face) {
    case 0:
      return [1, -v, -u];
    case 1:
      return [-1, -v, u];
    case 2:
      return [u, 1, v];
    case 3:
      return [u, -1, -v];
    case 4:
      return [u, -v, 1];
    default:
      return [-u, -v, -1];
  }
}

/** 把一个环境函数烘成立方体贴图（带整条 mip 链）。size 要是 2 的幂 */
export function buildEnvMap(size: number, fn: EnvFn): EnvMapData {
  if (size < 1 || (size & (size - 1)) !== 0) throw new Error(`环境贴图的边长要是 2 的幂：${size}`);
  const top: Float32Array[] = [];
  for (let face = 0; face < 6; face++) {
    const data = new Float32Array(size * size * 3);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const d = cubeDir(face, (2 * (i + 0.5)) / size - 1, (2 * (j + 0.5)) / size - 1);
        const len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
        const c = fn(d[0] / len, d[1] / len, d[2] / len);
        data.set(c, (j * size + i) * 3);
      }
    }
    top.push(data);
  }
  const levels = [top];
  for (let s = size >> 1; s >= 1; s >>= 1) {
    const prev = levels[levels.length - 1]!;
    const ps = s * 2;
    levels.push(
      prev.map((src) => {
        const out = new Float32Array(s * s * 3);
        for (let j = 0; j < s; j++) {
          for (let i = 0; i < s; i++) {
            for (let k = 0; k < 3; k++) {
              const a = (j * 2 * ps + i * 2) * 3 + k;
              out[(j * s + i) * 3 + k] = (src[a]! + src[a + 3]! + src[a + ps * 3]! + src[a + ps * 3 + 3]!) / 4;
            }
          }
        }
        return out;
      }),
    );
  }
  return { size, levels };
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface SkyEnvOptions {
  /** 天顶和地平线的颜色 */
  zenith: Vec3;
  horizon: Vec3;
  /** 地面（下半球）的颜色 */
  ground: Vec3;
  /** 指向太阳的方向（不必归一化）；不给就没有太阳 */
  sunDir?: Vec3;
  sunColor?: Vec3;
  /** 太阳的半角，度（缺省 3；光晕另外带一圈） */
  sunSize?: number;
  /** 太阳周围的光晕：[大而淡的一圈, 紧贴着太阳的一圈]，都按 sunColor 的几成算。缺省 [0.06, 0] */
  sunGlow?: readonly [wide: number, tight: number];
}

/** 室外：天空的渐变、地面、太阳和它周围的光晕 */
export function skyEnv(o: SkyEnvOptions): EnvFn {
  const sun = o.sunDir ? normalize(o.sunDir) : null;
  const sunColor = o.sunColor ?? [20, 18, 15];
  const cosSize = Math.cos(((o.sunSize ?? 3) * Math.PI) / 180);
  // 圆盘的软边：小太阳跟着窄（不然半角一度的太阳外面还是一圈四度的亮斑）
  const soft = Math.min(0.002, (1 - cosSize) * 1.46);
  const [wide, tight] = o.sunGlow ?? [0.06, 0];
  return (x, y, z) => {
    const up = smooth(-0.02, 0.6, y);
    const below = smooth(0.02, -0.12, y);
    const c: Vec3 = [o.horizon[0] + (o.zenith[0] - o.horizon[0]) * up, o.horizon[1] + (o.zenith[1] - o.horizon[1]) * up, o.horizon[2] + (o.zenith[2] - o.horizon[2]) * up];
    for (let k = 0; k < 3; k++) c[k] = c[k]! + (o.ground[k]! - c[k]!) * below;
    if (sun && y > -0.05) {
      const d = x * sun[0] + y * sun[1] + z * sun[2];
      const disc = smooth(cosSize - soft, cosSize + soft, d);
      const halo = Math.pow(Math.max(0, d), 24) * wide + (tight > 0 ? Math.pow(Math.max(0, d), 900) * tight : 0);
      for (let k = 0; k < 3; k++) c[k] = c[k]! + sunColor[k]! * (disc + halo);
    }
    return c;
  };
}

export interface StudioEnvOptions {
  /** 房间四壁和天花板的底色（暗） */
  walls: Vec3;
  /** 地板（下半球）的颜色：台面、地面的反光 */
  floor: Vec3;
  /** 顶上的灯：朝向（不必归一化）、颜色（可以远大于 1）、张角的半角（度） */
  lamps: { dir: Vec3; color: Vec3; size: number }[];
  /** 墙上一圈窗 / 灯带：仰角（度）、宽度（度）、颜色；不给就没有 */
  band?: { elevation: number; width: number; color: Vec3 };
}

/** 室内：暗的房间，顶上几盏柔光灯，可以再加一圈灯带。台球厅、擂台、棚拍那种反射 */
export function studioEnv(o: StudioEnvOptions): EnvFn {
  const lamps = o.lamps.map((l) => ({ dir: normalize(l.dir), color: l.color, cos: Math.cos((l.size * Math.PI) / 180) }));
  const band = o.band ? { sin: Math.sin((o.band.elevation * Math.PI) / 180), half: Math.sin((o.band.width * Math.PI) / 360), color: o.band.color } : null;
  return (x, y, z) => {
    const below = smooth(0.0, -0.15, y);
    const c: Vec3 = [o.walls[0] + (o.floor[0] - o.walls[0]) * below, o.walls[1] + (o.floor[1] - o.walls[1]) * below, o.walls[2] + (o.floor[2] - o.walls[2]) * below];
    for (const l of lamps) {
      const d = x * l.dir[0] + y * l.dir[1] + z * l.dir[2];
      // 灯面是软边的圆盘：边缘留一圈过渡，高光才不带锯齿
      const k = smooth(l.cos - 0.03, l.cos + 0.01, d);
      if (k > 0) for (let i = 0; i < 3; i++) c[i] = c[i]! + l.color[i]! * k;
    }
    if (band) {
      const k = smooth(band.half, band.half * 0.5, Math.abs(y - band.sin));
      if (k > 0) for (let i = 0; i < 3; i++) c[i] = c[i]! + band.color[i]! * k;
    }
    return c;
  };
}

export interface EquirectEnvOptions {
  /** 整体的倍数 */
  gain?: number;
  /** 输入是显示空间（sRGB）的 8 位图：先转线性，再把接近白的像素往上抬这么多倍，补回被压掉的高光（缺省 6） */
  highlight?: number;
}

/**
 * 全景图（经纬展开，宽 = 2 × 高）当环境。pixels 是 rgba 8 位、显示空间（画布读出来的那种）。
 * +Z 对着图的正中，+X 在右边
 */
export function equirectEnv(pixels: Uint8ClampedArray | Uint8Array, width: number, height: number, o: EquirectEnvOptions = {}): EnvFn {
  const gain = o.gain ?? 1;
  const highlight = o.highlight ?? 6;
  const lin = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const s = i / 255;
    lin[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }
  return (x, y, z) => {
    const u = Math.atan2(x, z) / (2 * Math.PI) + 0.5;
    const v = Math.acos(Math.min(1, Math.max(-1, y))) / Math.PI;
    const px = Math.min(width - 1, Math.max(0, Math.floor(u * width)));
    const py = Math.min(height - 1, Math.max(0, Math.floor(v * height)));
    const at = (py * width + px) * 4;
    const r = lin[pixels[at]!]!;
    const g = lin[pixels[at + 1]!]!;
    const b = lin[pixels[at + 2]!]!;
    const peak = Math.max(r, g, b);
    const boost = gain * (1 + (highlight - 1) * smooth(0.8, 1, peak));
    return [r * boost, g * boost, b * boost];
  };
}

function normalize(v: Vec3): Vec3 {
  const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** 单精度 → 半精度（rgba16float 的贴图上传用）。超出范围的夹到最大的有限值 */
export function toHalf(value: number): number {
  f32[0] = value;
  const x = u32[0]!;
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const m = (mant | 0x800000) >> (1 - exp);
    return sign | ((m + 0x1000) >> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  // 尾数进位可能进到指数上：用加法让它自然进位，进到无穷就夹回最大的有限值
  const half = (exp << 10) + ((mant + 0x1000) >> 13);
  return sign | (half >= 0x7c00 ? 0x7bff : half);
}

/** 一面的 rgb（Float32，每纹素 3 个）→ rgba16float 的字节（alpha 填 1） */
export function packHalfRgba(rgb: Float32Array): Uint16Array {
  const n = rgb.length / 3;
  const out = new Uint16Array(n * 4);
  const one = toHalf(1);
  for (let i = 0; i < n; i++) {
    out[i * 4] = toHalf(Math.max(0, rgb[i * 3]!));
    out[i * 4 + 1] = toHalf(Math.max(0, rgb[i * 3 + 1]!));
    out[i * 4 + 2] = toHalf(Math.max(0, rgb[i * 3 + 2]!));
    out[i * 4 + 3] = one;
  }
  return out;
}
