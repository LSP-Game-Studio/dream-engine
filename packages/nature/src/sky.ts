// 天和天气：太阳月亮、天空贴图（带云）、雾、曝光跟着钟点走；天气（晴、阴、雾、雨、雪）改天色和雾，
// 雨把地面打湿、雪把朝天的面盖白（引擎的 r.weather），雨雪是镜头周围的一团粒子；平常日子有落叶、花瓣、浮尘、炊烟。
// 光怎么算见 daylight.ts。这里只写引擎的这几样：light、fog、weather、bloom、环境贴图，
// post 里的 exposure、stars、volumetric，另把 post.sky 打开（不然天空贴图只参与照明、不画出来）；
// 调色（饱和度、反差）不动，要改在 onApply 里自己来。曝光照 post.tonemap = 'agx' 调的；默认的水墨调色（palette、paper）和它不搭，写实的游戏先关掉。
//
// 用法：
//   const sky = createSky(r, { ground: 地面高度 });
//   sky.hour = 17.5; sky.weather = 'rain'; sky.apply();      // 改了之后叫一次
//   每帧：sky.update(dt, eye, 镜头朝向);
// apply 里重烤天空贴图要几十到一百多毫秒（钟点每变十分钟、换天气才烤）；钟点一直在走时自动换小图。
import { buildEnvMap, skyEnv, type Renderer } from '@dream/engine';

import { type Daylight, type Weather, daylight } from './daylight';
import { fbm } from './noise';

type V3 = [number, number, number];
export interface Sky {
  hour: number;
  weather: Weather;
  /** 头顶被树冠遮住多少 0..1（密林里） */
  canopy: number;
  /** 镜头离地多高（米） */
  altitude: number;
  /** 夜里曝光往上提多少，见 daylight.ts */
  nightLift: number;
  /** 白天有云时天和远雾亮几倍（缺省 1），见 daylight.ts */
  glow: number;
  /** 蓝调时刻 0..1（缺省 0 = 没有），见 daylight.ts */
  blueHour: number;
  /** 这个钟点、天气的曝光；想做人眼适应的，每帧拿它乘一下写回 r.post.exposure */
  exposure: number;
  /** 白天的程度 0..1（给别处用：夜里人少、灯亮） */
  readonly day: number;
  /** 上一次 apply 算出来的光 */
  readonly light: Daylight;
  /** 改了上面几样之后叫一次 */
  apply(): void;
  /** high：镜头在高空，粒子太小看不见，不下 */
  update(dt: number, eye: readonly [number, number, number], forward: readonly [number, number, number], high?: boolean): void;
}

/** 从一批树冠上往下飘的东西（落叶、红叶、花瓣） */
export interface Falling {
  /** 树冠中间的位置 */
  from: readonly Readonly<V3>[];
  /** 多近的树才掉（米，缺省 36） */
  range?: number;
  /** 每二十分之一秒掉几片 = base + per × 附近几棵，封顶 most */
  base?: number;
  per: number;
  most?: number;
  /** 往树冠四周撒多宽、上下多厚（米） */
  spread?: number;
  /** 往下、顺风的速度（米/秒） */
  sink?: number;
  drift?: number;
  life?: number;
  /** 一片多大（米，范围） */
  size?: readonly [number, number];
  /** 几种颜色（线性），随机挑 */
  colors: readonly Readonly<V3>[];
  /** 天黑到这个程度就不掉（缺省 0 = 夜里也掉） */
  fromDay?: number;
}

export interface SkyOptions {
  /** 地面有多高：雨点溅在哪儿（不给就没有水花） */
  ground?: (x: number, z: number) => number;
  falling?: readonly Falling[];
  /** 冒炊烟的地方（烟囱、屋顶） */
  smoke?: readonly Readonly<V3>[];
  /** 天空贴图多大（缺省 512；手机给 256）。钟点一直在走时用 128 */
  envSize?: number;
  /** 地平线往下多少（方向的竖直分量）还是天边那一圈的颜色，再往下才是地面：站得高、脚下是云海或大海的场合给（缺省 0） */
  haze?: number;
  /** apply 的最后叫：在这里调色、点窗户的灯 */
  onApply?: (d: Daylight) => void;
  /** 随机数的种子 */
  seed?: number;
}

const mix = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const ss = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 这个钟点、天气的云：返回一个函数，给方向和那儿的天色，盖上云。拿去包 skyEnv 的结果 */
export function cloudLayer(hour: number, w: Weather, d: Daylight): (x: number, y: number, z: number, c: V3) => V3 {
  const { day, low, cloud } = d, h = ((hour % 24) + 24) % 24;
  // 云：天上一层，按方向投到一张平面上取噪声。晴天是一朵朵的，阴雨雪是铺满的一层有深有浅；
  // 朝太阳的一面亮、厚的地方底下发灰，太阳贴着地平线时染上霞色。跟着钟点慢慢挪
  const cover = w === 'clear' ? 0.42 : w === 'cloudy' ? 0.8 : 0.95;
  const litC: V3 = mix(mul(mix([0.05, 0.06, 0.09], [1.25, 1.25, 1.28], day), 1 - cloud * 0.45), [1.15, 0.47, 0.22], low * 0.9 * (1 - cloud));
  const shadeC: V3 = mul(mix([0.012, 0.015, 0.025], [0.5, 0.56, 0.68], day), 1 - cloud * 0.5);
  // 蓝调时刻：云和天一个颜色，只剩一点深浅
  if (d.blue > 0) for (let i = 0; i < 3; i++) {
    const k = d.blue * (0.35 + 0.65 * cloud);
    litC[i] = litC[i]! + (d.horizon[i]! * 1.12 - litC[i]!) * k;
    shadeC[i] = shadeC[i]! + (d.zenith[i]! * 0.72 - shadeC[i]!) * k;
  }
  const sunN = d.day > 0.03 ? d.sun : d.moon, up = d.glow;
  return (x: number, y: number, z: number, c: V3): V3 => {
    if (y < 0.012) return c;
    const k = 1.25 / (y + 0.14);
    const u = x * k + h * 0.22, v = z * k + 3.7;
    const n = fbm(u, v, 5) * 0.8 + fbm(u * 4.1 + 9, v * 4.1 - 2, 3) * 0.2;
    const a = ss(1.02 - cover, 1.3 - cover, n * 1.25) * ss(0.012, 0.11, y);
    if (a <= 0) return c;
    const thick = ss(1.12 - cover, 1.55 - cover, n * 1.25);
    const toSun = Math.max(0, x * sunN[0] + y * sunN[1] + z * sunN[2]);
    const g = 1 - thick * 0.62 + Math.pow(toSun, 6) * (1 - thick) * 0.5;
    const col: V3 = [(shadeC[0] + (litC[0] - shadeC[0]) * g) * up, (shadeC[1] + (litC[1] - shadeC[1]) * g) * up, (shadeC[2] + (litC[2] - shadeC[2]) * g) * up];
    const t = a * 0.96;
    return [c[0] + (col[0] - c[0]) * t, c[1] + (col[1] - c[1]) * t, c[2] + (col[2] - c[2]) * t];
  };
}

export function createSky(r: Renderer, o: SkyOptions = {}): Sky {
  r.post.sky = 1;
  let light = daylight({ hour: 15, weather: 'clear' });
  let day = light.day;
  let baked = '';
  let bakedAt = -1e9;
  let rain = 0;
  let splash = 0;
  let air = 0;
  let seed = o.seed ?? 4242;
  // 雨点一滴连取三个数定位置：线性同余的相邻几个数落在一排排平行的面上，雨丝会排成网格，用 mulberry32
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // 只从跟前的树冠上掉，没有树的地方天上就是干净的：挑出附近的几棵，走远了再重挑
  const falls = (o.falling ?? []).filter((f) => f.from.length > 0).map((f) => {
    const range = f.range ?? 36, spread = f.spread ?? 3, [s0, s1] = f.size ?? [0.035, 0.06];
    let at: [number, number] = [1e9, 0];
    let near: Readonly<V3>[] = [];
    return {
      drop(eye: readonly [number, number, number], gust: number): void {
        if (day < (f.fromDay ?? 0)) return;
        if (Math.hypot(eye[0] - at[0], eye[2] - at[1]) > 8) {
          at = [eye[0], eye[2]];
          near = f.from.filter((c) => (c[0] - eye[0]) ** 2 + (c[2] - eye[2]) ** 2 < range * range);
        }
        if (near.length === 0) return;
        const rate = Math.min(f.most ?? 1, (f.base ?? 0) + near.length * f.per) * gust;
        for (let n = Math.floor(rate) + (rnd() < rate % 1 ? 1 : 0); n > 0; n--) {
          const c = near[Math.floor(rnd() * near.length)]!, a = rnd() * 6.283, d = Math.sqrt(rnd()) * spread;
          const col = f.colors[Math.floor(rnd() * f.colors.length)]!, k = 0.85 + rnd() * 0.3, sink = f.sink ?? 0.6, drift = f.drift ?? 0.85;
          r.particles.emit({ position: [c[0] + Math.cos(a) * d, c[1] + (rnd() - 0.6) * 2, c[2] + Math.sin(a) * d], velocity: [drift * gust * (0.6 + rnd() * 0.8), -sink * (0.7 + rnd() * 0.6), (rnd() - 0.5) * drift], life: (f.life ?? 8) * (0.85 + rnd() * 0.3), size: s0 + (s1 - s0) * rnd(), color: [col[0] * k, col[1] * k, col[2] * k, 0.97], shape: 'leaf', rotation: rnd() * 6.283, spin: 3, drag: 0.22, fadeIn: 0.05 });
        }
      },
    };
  });
  const sky: Sky = {
    hour: 15,
    weather: 'clear',
    canopy: 0,
    altitude: 0,
    nightLift: 0.9,
    glow: 1,
    blueHour: 0,
    exposure: 1,
    get day() {
      return day;
    },
    get light() {
      return light;
    },
    apply() {
      const d = (light = daylight(sky)), w = sky.weather;
      day = d.day;
      r.light.direction = d.direction;
      r.light.color = d.color;
      r.light.ambientSky = d.ambientSky;
      r.light.ambientGround = d.ambientGround;
      Object.assign(r.fog, d.fog);
      r.post.exposure = sky.exposure = d.exposure;
      r.bloom.strength = d.bloom.strength;
      r.bloom.threshold = d.bloom.threshold;
      r.post.stars = d.stars;
      r.post.volumetric = d.shafts;
      // 天空烤成环境贴图（费 CPU）：钟点粗一点记，变了才重烤
      const key = `${Math.round((((sky.hour % 24) + 24) % 24) * 6)}|${w}`;
      if (key !== baked) {
        baked = key;
        const sunny = d.day > 0.03;
        const base = skyEnv({ zenith: d.zenith, horizon: d.horizon, ground: d.below, ...(d.cloud > 0.5 ? {} : { sunDir: sunny ? d.sun : d.moon, sunColor: sunny ? mix([34, 15, 5.5], [40, 36, 30], ss(0.04, 0.4, d.up)) : ([2.6, 3, 3.8] as V3), sunSize: sunny ? 0.8 : 1.3, ...(sunny ? { sunGlow: [0.022, 0.22] as const } : {}) }) });
        const clouds = cloudLayer(sky.hour, w, d);
        // 钟点在流动（两次重烤隔得近）时用小一号的图，不然一烤一顿
        const now = performance.now();
        const size = now - bakedAt < 2500 ? 128 : (o.envSize ?? 512);
        bakedAt = now;
        const haze = o.haze ?? 0, under = (x: number, y: number, z: number): V3 => {
          const c = base(x, y, z) as V3, k = haze > 0 && y < 0.02 ? 1 - ss(haze, haze + 0.2, -y) : 0;
          return k > 0 ? mix(c, d.horizon, k * ss(0.02, -0.02, y)) : c;
        };
        r.setEnvironment(buildEnvMap(size, (x, y, z) => clouds(x, y, z, under(x, y, z))));
      }
      // 积雪、淋湿：引擎按面的朝向和头顶有没有遮挡来算，所有的东西一起变
      r.weather.wet = w === 'rain' ? 1 : 0;
      r.weather.snow = w === 'snow' ? 1 : 0;
      o.onApply?.(d);
    },
    update(dt, eye, forward, high = false) {
      // 雨雪：镜头前面一团。镜头在高空时粒子太小看不见，不下
      const w = sky.weather;
      if ((w === 'rain' || w === 'snow') && !high) {
        rain += dt * (w === 'rain' ? 2600 : 1300);
        const n = Math.min(400, Math.floor(rain));
        const lum = 0.07 + 0.85 * day; // 雨丝、雪片只映天光：夜里是暗的
        rain -= n;
        for (let i = 0; i < n; i++) {
          // 一半密密地落在跟前，一半铺到远处
          const box = i & 1 ? 16 : 36;
          const x = eye[0] + forward[0] * box * 0.4 + (rnd() - 0.5) * box;
          const z = eye[2] + forward[2] * box * 0.4 + (rnd() - 0.5) * box;
          const y = eye[1] + (i & 1 ? 0.5 + rnd() * 6 : 2 + rnd() * 9);
          // 贴着镜头的雪片会糊成一个大圆斑
          if (w === 'snow' && Math.hypot(x + 0.7 - eye[0], z + 0.3 - eye[2]) < 2.6) continue;
          if (w === 'rain') r.particles.emit({ position: [x, y, z], velocity: [1.1 + rnd() * 0.5, -8.6 - rnd() * 1.6, 0.4 + rnd() * 0.3], life: 1, size: 0.0022 + rnd() * 0.0018, color: [0.8 * lum, 0.86 * lum, 0.95 * lum, 0.3 + rnd() * 0.18], colorEnd: [0.8 * lum, 0.86 * lum, 0.95 * lum, 0.3], stretch: 0.016 + rnd() * 0.012, fadeIn: 0.08, shape: 'dot', fromSky: true });
          else r.particles.emit({ position: [x, y, z], velocity: [0.7 + (rnd() - 0.5) * 0.8, -1.3 - rnd() * 0.6, 0.3 + (rnd() - 0.5) * 0.8], life: 5, size: 0.016 + rnd() * rnd() * 0.026, color: [0.9 * lum, 0.93 * lum, lum, 0.9], shape: 'dot', fromSky: true, drag: 0.1 });
        }
      }
      // 雨点打在地上：一小圈水花，溅起两三粒
      if (w === 'rain' && !high && o.ground) {
        splash += dt * 260;
        const lum = 0.05 + 0.8 * day;
        for (; splash > 1; splash--) {
          const a = rnd() * 6.283, d = 1 + Math.sqrt(rnd()) * 11;
          const x = eye[0] + forward[0] * 5 + Math.cos(a) * d, z = eye[2] + forward[2] * 5 + Math.sin(a) * d;
          const y = o.ground(x, z) + 0.02;
          if (eye[1] - y > 9) continue;
          r.particles.emit({ position: [x, y, z], life: 0.22, size: 0.012, sizeEnd: 0.05, color: [0.8 * lum, 0.85 * lum, 0.92 * lum, 0.3], colorEnd: [0.8 * lum, 0.85 * lum, 0.92 * lum, 0], shape: 'dot', face: 'ground', fromSky: true });
          for (let k = 0; k < 2; k++) {
            const b = rnd() * 6.283;
            r.particles.emit({ position: [x, y, z], velocity: [Math.cos(b) * 0.5, 0.9 + rnd() * 0.7, Math.sin(b) * 0.5], gravity: 9.8, life: 0.2 + rnd() * 0.08, size: 0.004, color: [0.85 * lum, 0.9 * lum, 0.98 * lum, 0.6], shape: 'dot', fromSky: true });
          }
        }
      }
      // 平常日子空气里的东西：风里飘的落叶，日头下浮着的尘，人家屋顶的炊烟
      if (!high && w !== 'rain' && w !== 'snow') {
        const gust = w === 'fog' ? 0.3 : 1;
        air += dt;
        while (air > 0) {
          air -= 0.05;
          for (const f of falls) f.drop(eye, gust);
          if (day > 0.5 && w !== 'fog') {
            for (let k = 0; k < 2; k++) {
              const d = 1.5 + rnd() * 6;
              const a = rnd() * 6.283;
              r.particles.emit({ position: [eye[0] + forward[0] * 4 + Math.cos(a) * d, eye[1] - 1 + rnd() * 3.5, eye[2] + forward[2] * 4 + Math.sin(a) * d], velocity: [0.15 + (rnd() - 0.5) * 0.2, (rnd() - 0.4) * 0.12, (rnd() - 0.5) * 0.2], life: 5, size: 0.003 + rnd() * 0.004, color: [1, 0.93, 0.78, w === 'clear' ? 0.28 : 0.12], shape: 'dot', additive: 0.5, fadeIn: 0.35 });
            }
          }
          const ch = o.smoke;
          if (ch && ch.length > 0 && day > 0.15) {
            for (let k = 0; k < 14; k++) {
              const c = ch[Math.floor(rnd() * ch.length)]!;
              const dx = c[0] - eye[0], dz = c[2] - eye[2];
              if (dx * dx + dz * dz > 260 * 260) continue;
              r.particles.emit({ position: [c[0] + (rnd() - 0.5) * 0.3, c[1], c[2] + (rnd() - 0.5) * 0.3], velocity: [0.5 + rnd() * 0.5, 0.8 + rnd() * 0.5, 0.15 + (rnd() - 0.5) * 0.3], life: 7 + rnd() * 3, size: 0.35, sizeEnd: 2.2, color: [0.55, 0.55, 0.57, 0.34], colorEnd: [0.66, 0.66, 0.68, 0], shape: 'dot', drag: 0.12, fadeIn: 0.12 });
            }
          }
        }
      }
    },
  };
  return sky;
}
