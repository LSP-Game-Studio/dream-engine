// 一天里的光：给钟点和天气，算出太阳（夜里是月亮）的方向和颜色、天色、环境光、雾、曝光。
// 纯函数、不碰渲染器：同样的输入永远同样的输出。sky.ts 拿它去设引擎；只想要其中几样的也可以自己用。
// 数是照 AgX 曲线（r.post.tonemap = 'agx'）调的：换电影式曲线时 exposure 乘 0.6 上下。

type V3 = [number, number, number];
export type Weather = 'clear' | 'cloudy' | 'fog' | 'rain' | 'snow';
export const WEATHERS: readonly Weather[] = ['clear', 'cloudy', 'fog', 'rain', 'snow'];

export interface DaylightInput {
  /** 0–24，6 点日出、18 点日落 */
  hour: number;
  weather: Weather;
  /** 头顶被树冠遮住多少 0..1（密林里）：天光压暗，只剩透下来的日光；光柱加重 */
  canopy?: number;
  /** 镜头离地多高（米）：升到高空往下看时远处的雾淡一些 */
  altitude?: number;
  /** 夜里曝光往上提多少（缺省 0.9；满街灯火的夜里给 0.3，不然灯都过曝） */
  nightLift?: number;
  /**
   * 白天有云时天和远雾的亮度乘几（缺省 1）。隔着薄云的天是整个画面最亮的一大片，比它照亮的地面亮得多；缺省的数里天和朝上的白墙差不多亮，
   * 要天压过白石头的写实画面给 1.5–3。只动天和雾的颜色，照到地上的环境光不跟着变
   */
  glow?: number;
  /**
   * 蓝调时刻（缺省 0 = 没有，1 = 全有）：太阳贴着地平线前后各一个来小时，直射光没了、整个天还亮着蓝——天是最亮的一大片，墙和人脸看得清，
   * 灯已经显得出暖。不给时太阳一落地面就跟着黑下去；阴天尤其：云把霞色和余晖都盖住了，傍晚六点已经和半夜一样
   */
  blueHour?: number;
}
export interface Daylight {
  /** 白天、夜里的程度 0..1（两个加起来是 1）；贴着地平线（朝霞晚霞）的程度；云盖了几成 */
  day: number;
  night: number;
  low: number;
  cloud: number;
  /** 太阳有多高：正午 1，日出日落 0，夜里负 */
  up: number;
  /** 从地面指向太阳、月亮 */
  sun: V3;
  moon: V3;
  /** 主光（太阳或月亮） */
  direction: V3;
  color: V3;
  ambientSky: V3;
  ambientGround: V3;
  zenith: V3;
  horizon: V3;
  /** 天空贴图下半球的颜色 */
  below: V3;
  fog: { color: V3; start: number; end: number; opacity: number; heightBottom: number; heightTop: number; heightFar: number; heightAmount: number };
  exposure: number;
  bloom: { strength: number; threshold: number };
  stars: number;
  /** 光柱有多浓 */
  shafts: number;
  /** 天和云的亮度乘了几（见 DaylightInput.glow；晴天、夜里总是 1） */
  glow: number;
  /** 蓝调时刻的程度 0..1（见 DaylightInput.blueHour；没开总是 0） */
  blue: number;
}

const mix = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const ss = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const norm = (v: V3): V3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const CLOUD: Record<Weather, number> = { clear: 0, cloudy: 0.8, fog: 0.55, rain: 1, snow: 0.9 };
const FOG: Record<Weather, V3> = { clear: [300, 6500, 0.6], cloudy: [500, 7000, 0.7], fog: [14, 620, 0.95], rain: [90, 2400, 0.88], snow: [110, 2600, 0.84] };

export function daylight(o: DaylightInput): Daylight {
  const w = o.weather, cn = o.canopy ?? 0, altitude = o.altitude ?? 0;
  const h = ((o.hour % 24) + 24) % 24;
  const a = ((h - 6) / 12) * Math.PI;
  const up = Math.sin(a);
  const day = ss(-0.1, 0.22, up);
  const low = Math.exp(-up * up * 28) * ss(-0.2, 0, up);
  const cloud = CLOUD[w];
  const sun = norm([Math.cos(a) * 0.85, Math.max(0.03, up), 0.4]);
  const moon = norm([-Math.cos(a) * 0.5, 0.72, -0.35]);
  const sunColor = mul(mix([5.4, 2.5, 1.0], [3.5, 3.2, 2.7], ss(0.04, 0.42, up)), day * (1 - cloud * 0.88));
  const night = 1 - day;
  // 太阳刚落下的那一阵天光还盖着月光：月亮投不出影子（不然亮处蓝、影子里映着霞色发暗红，像地上一滩水渍）
  const moonColor = mul([0.11, 0.15, 0.25], night * (1 - cloud * 0.7) * ss(0.06, 0.26, -up));
  const grey: V3 = mul([0.5, 0.53, 0.58], 0.06 + 0.94 * day);
  let zenith = mix([0.004, 0.008, 0.024], [0.2, 0.4, 0.9], day);
  let horizon = mix(mix([0.016, 0.024, 0.05], [0.8, 0.88, 1.0], day), [0.98, 0.42, 0.17], low * 0.9 * (1 - cloud));
  // 太阳贴着地平线：天整个暗下来，头顶发蓝发紫，霞色才显得出来
  zenith = mix(zenith, [0.1, 0.13, 0.33], low * 0.7 * (1 - cloud));
  horizon = mul(horizon, 1 - 0.3 * low * (1 - cloud));
  zenith = mix(zenith, mul(grey, 0.8), cloud);
  horizon = mix(horizon, grey, cloud);
  const glow = 1 + ((o.glow ?? 1) - 1) * cloud * day;
  zenith = mul(zenith, glow);
  horizon = mul(horizon, glow);
  // 林下：天光剩一半，偏绿（叶子滤过的）；地面反上来的光也少
  const under = mix([1, 1, 1], [0.66, 0.74, 0.5], cn);
  const amb = mul(mix([0.014, 0.022, 0.05], [0.34, 0.42, 0.58], day), 1 + cloud * 0.25);
  // 日落后的余晖：整个天顶发蓝，均匀地照下来
  const after = low * night * (1 - cloud);
  for (let k = 0; k < 3; k++) amb[k]! += [0.085, 0.1, 0.17][k]! * after;
  const [f0, f1, fo] = FOG[w];
  // 远处罩的是天的颜色（偏蓝），不是地平线那一圈的白
  let fog = mul(mix(horizon, zenith, 0.4 * (1 - cloud)), 0.9);
  // 傍晚地面暗下来，远处那层霭也跟着暗、带一点紫——不然整片发白，比照着太阳的墙还亮
  if (h > 12) fog = mix(fog, mul([0.46, 0.33, 0.34], 0.35 + 0.65 * day), low * 0.75 * (1 - cloud));
  if (cn > 0) fog = mix(mul(horizon, 0.9), mul([0.5, 0.62, 0.45], 0.25 + 0.75 * day), cn * 0.8);
  // 贴地的薄雾：清早最重，傍晚薄薄一层，雾天厚、阴雨天也有一点；树梢和屋脊从雾里露出来，一层淡过一层
  // 蓝调时刻：天光一样样往一片匀匀的蓝上挪。太阳高过十五度、低过二十几度就没有了；越往夜里走越暗，和夜色接上
  const blue = Math.min(1, Math.max(0, o.blueHour ?? 0)) * ss(0.26, 0.03, up) * ss(-0.52, -0.24, up), ground = mul(mix([0.006, 0.007, 0.01], [0.16, 0.14, 0.11], day), 1 - 0.6 * cn);
  const exposure = 1.6 * ((w === 'snow' ? 0.9 - 0.13 * day : 0.9) + night * (o.nightLift ?? 0.9) + cn * 0.25 * day), color: V3 = [sunColor[0] + moonColor[0], sunColor[1] + moonColor[1], sunColor[2] + moonColor[2]];
  if (blue > 0) {
    const level = 0.42 + 0.58 * ss(-0.42, 0.06, up), to = (a: V3, b: V3, k: number): void => a.forEach((_, i) => (a[i] = a[i]! + (b[i]! * level - a[i]!) * k * blue));
    // 晴天的西边还留着霞，只把头顶压成深蓝；有云时整片天一个颜色
    to(zenith, [0.13, 0.19, 0.31], 0.55 + 0.45 * cloud);
    to(horizon, [0.24, 0.31, 0.43], 0.25 + 0.75 * cloud);
    to(amb, [0.16, 0.215, 0.32], 1);
    to(ground, [0.05, 0.056, 0.07], 1);
    to(fog, [0.125, 0.165, 0.24], 0.5 + 0.5 * cloud);
    // 云后头那点霞光染在影子的边上发褐：收掉
    to(color, [0, 0, 0], 0.85 * cloud);
  }
  const dawn = Math.exp(-(((h - 6.9) / 1.5) ** 2)) + 0.2 * Math.exp(-(((h - 18.6) / 0.9) ** 2));
  return {
    day, night, low, cloud, up, sun, moon,
    direction: day > 0.03 ? sun : moon,
    color,
    ambientSky: [amb[0] * under[0], amb[1] * under[1], amb[2] * under[2]],
    ambientGround: ground,
    zenith,
    horizon,
    below: mul(mix([0.02, 0.022, 0.028], [0.3, 0.27, 0.22], day), 1 - cloud * 0.45),
    fog: {
      color: fog,
      start: f0 * (1 - 0.9 * cn),
      end: f1 * (1 - 0.86 * cn),
      opacity: fo * (1 - (w === 'clear' || w === 'cloudy' ? 0.7 : w === 'fog' ? 0.35 : 0.72) * ss(90, 600, altitude)) * (1 - 0.6 * cn * (w === 'fog' ? 0 : 1)),
      heightBottom: -3,
      heightTop: w === 'fog' ? 17 : 13,
      heightFar: w === 'fog' ? 110 : 170,
      heightAmount: (w === 'fog' ? 0.82 : w === 'rain' ? 0.4 : w === 'snow' ? 0.25 : Math.min(0.8, dawn * (w === 'cloudy' ? 0.6 : 0.95))) * (1 - 0.55 * ss(120, 900, altitude)) * (1 - cn * 0.6),
    },
    exposure: exposure + (2.35 - exposure) * blue,
    bloom: { strength: 0.1 + night * 0.16, threshold: 1.5 - night * 0.3 },
    stars: night > 0.6 ? night * (1 - cloud) * 1.1 : 0,
    // 白天太阳高的时候空气是透的（不然逆光那一侧整片发白，像起了雾）：光柱只在太阳贴着地平线时和林子里才明显
    shafts: w === 'clear' ? 0.002 + low * (h < 12 ? 0.03 : 0.008) + cn * 0.05 * day : 0,
    glow,
    blue,
  };
}
