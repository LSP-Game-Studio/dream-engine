// 环境声：风、树叶、鸟、虫、蛙、水、人声、雨、远雷，加上脚步和马蹄。全是现场合成的，没有音频文件。
// mixOf() 只算"现在这儿该有什么、多响"（纯函数，测试查它）；createAmbience() 管那几条一直响着的声音（循环的噪声）
// 和隔一阵来一下的声音（鸟叫、蛙鸣、自己加的打更鸡鸣），另带背景音乐（music.ts）。
//
// 用法：
//   const amb = createAmbience({ calls: [{ rate: (e) => (e.hour > 4.6 && e.hour < 7 ? 1 : 0), every: [9, 26], play: sfx.rooster }] });
//   每帧：amb.update(dt, () => ({ hour, weather, festival: false, town: 0, trees: 0.6, water: 0, people: 0, indoors: 0, height: 0 }));
//   一脚落地：footstep('grass', 1);
import { type Mood, type Music, createMusic } from './music';
import { noise, open, tone } from './synth';

export interface Env {
  hour: number;
  weather: 'clear' | 'cloudy' | 'rain' | 'snow' | 'fog' | string;
  /** 过节：换热闹的曲子，虫声退下去 */
  festival: boolean;
  /** 城里 0..1 */
  town: number;
  /** 身边的树多密 0..1 */
  trees: number;
  /** 离水多近 0..1（1 = 就在水边） */
  water: number;
  /** 附近有多少人（个） */
  people: number;
  /** 头顶遮了几成 0..1 */
  indoors: number;
  /** 离地多高（米） */
  height: number;
}
export interface Mix {
  wind: number; leaves: number; birds: number; insects: number; frogs: number; water: number; crowd: number; rain: number; music: Mood;
}
const clamp = (v: number): number => Math.min(1, Math.max(0, v));
const ramp = (a: number, b: number, v: number): number => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

export function mixOf(e: Env): Mix {
  const day = ramp(5, 6.5, e.hour) * (1 - ramp(18.5, 20, e.hour)), night = 1 - day;
  const wet = e.weather === 'rain', snow = e.weather === 'snow', calm = wet || snow ? 0.12 : e.weather === 'fog' ? 0.5 : 1;
  const open = 1 - 0.7 * e.indoors, low = 1 - ramp(20, 90, e.height);
  const dawn = Math.exp(-(((e.hour - 6.6) / 1.4) ** 2));
  return {
    wind: open * (0.16 + 0.24 * (1 - e.town) + (wet ? 0.15 : snow ? 0.22 : 0) + 0.5 * ramp(15, 120, e.height)),
    leaves: open * low * e.trees * (snow ? 0.15 : 0.5),
    birds: day * calm * low * (0.25 + 0.75 * e.trees) * (0.6 + 0.8 * dawn) * (1 - 0.5 * e.town),
    insects: night * calm * low * (snow ? 0 : 1) * (0.25 + 0.75 * (1 - e.town)) * (0.5 + 0.5 * e.trees) * (e.festival ? 0.3 : 1),
    frogs: night * (snow ? 0 : wet ? 0.8 : 0.6) * low * e.water * (1 - 0.6 * e.town),
    water: low * e.water * 0.7,
    crowd: low * (1 - 0.35 * e.indoors) * clamp(e.people / 34) ** 0.7 * (e.festival && night > 0.5 ? 1 : 0.7),
    rain: wet ? 0.75 - 0.35 * e.indoors : 0,
    music: e.festival && night > 0.5 && e.town > 0.5 ? 'festival' : wet || snow ? 'rain' : night > 0.5 ? 'night' : e.town > 0.5 ? 'day' : 'wild',
  };
}

type Loop = 'wind' | 'leaves' | 'insects' | 'water' | 'crowd' | 'rain';
/** 一段能首尾相接的声音（秒数、怎么算每个采样） */
function loopOf(c: BaseAudioContext, seconds: number, fill: (d: Float32Array, rate: number, rnd: () => number) => void): AudioBuffer {
  const rate = 22050, n = Math.floor(rate * seconds), lap = Math.floor(rate * 0.6);
  const raw = new Float32Array(n + lap);
  let sd = 20231;
  fill(raw, rate, () => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296));
  const b = c.createBuffer(1, n, rate), d = b.getChannelData(0);
  let peak = 1e-6;
  for (let i = 0; i < n; i++) {
    // 开头和结尾后面多出来的那一截叠着过渡，循环的接缝听不出来
    const k = i < lap ? i / lap : 1;
    d[i] = i < lap ? raw[i]! * Math.sqrt(k) + raw[n + i]! * Math.sqrt(1 - k) : raw[i]!;
    peak = Math.max(peak, Math.abs(d[i]!));
  }
  for (let i = 0; i < n; i++) d[i] = d[i]! / peak;
  return b;
}
const FILL: Record<Loop, { seconds: number; gain: number; fill(d: Float32Array, rate: number, rnd: () => number): void }> = {
  // 风：很低的噪声，一阵强一阵弱
  wind: { seconds: 14, gain: 0.5, fill(d, rate, rnd) {
    let a = 0, b = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / rate, gust = 0.55 + 0.25 * Math.sin((t * 2 * Math.PI) / 7) + 0.2 * Math.sin((t * 2 * Math.PI * 3) / 14 + 1.3);
      const cut = 0.02 + 0.035 * gust;
      a += cut * (rnd() * 2 - 1 - a);
      b += cut * (a - b);
      d[i] = b * gust;
    }
  } },
  // 树叶：高一些的沙沙声，碎的
  leaves: { seconds: 11, gain: 0.16, fill(d, rate, rnd) {
    let low = 0, soft = 0, e = 0, want = 0.3;
    for (let i = 0; i < d.length; i++) {
      if (i % 700 === 0) want = 0.25 + 0.75 * rnd() * (0.6 + 0.4 * Math.sin((i / rate) * 1.142));
      e += 0.0009 * (want - e);
      const x = rnd() * 2 - 1;
      low += 0.2 * (x - low);
      soft += 0.45 * (x - low - soft); // 最尖的那一截磨掉，不刺耳
      d[i] = soft * e;
    }
  } },
  // 虫：三四只各有各的拍子，一串一串的短音
  insects: { seconds: 12, gain: 0.07, fill(d, rate) {
    for (const [f, per, pulses, amp, off] of [[4300, 0.92, 3, 1, 0], [4720, 1.31, 5, 0.6, 0.4], [3900, 0.6, 2, 0.45, 0.21], [5200, 2.4, 14, 0.35, 0.9]] as const)
      for (let i = 0; i < d.length; i++) {
        const t = i / rate + off, k = t % per, w = 0.034, p = Math.floor(k / w);
        if (p < pulses) d[i]! += amp * Math.sin(2 * Math.PI * f * t) * Math.sin((Math.PI * (k - p * w)) / w) ** 2;
      }
  } },
  // 水：轻轻的底噪上一粒一粒的水泡（往上滑的短正弦）
  water: { seconds: 10, gain: 0.2, fill(d, rate, rnd) {
    let a = 0, b = 0;
    for (let i = 0; i < d.length; i++) {
      const x = rnd() * 2 - 1;
      a += 0.16 * (x - a);
      b += 0.03 * (x - b);
      d[i] = (a - b) * 0.22;
    }
    for (let q = 0; q < 330; q++) {
      const s = Math.floor(rnd() * d.length), f = 380 + 1100 * rnd() ** 2, len = Math.floor(rate * (0.02 + 0.05 * rnd())), amp = 0.12 + 0.5 * rnd() ** 3;
      let ph = 0;
      for (let i = 0; i < len && s + i < d.length; i++) {
        const u = i / len;
        ph += (2 * Math.PI * f * (1 + 0.5 * u)) / rate;
        d[s + i]! += amp * Math.sin(ph) * Math.exp(-4 * u) * Math.min(1, u * 20);
      }
    }
  } },
  // 人声：十几个人各说各的，听得出是人在说话、听不出说什么（锯齿波过两个共振峰，按音节开合）
  crowd: { seconds: 13, gain: 0.24, fill(d, rate, rnd) {
    for (let v = 0; v < 15; v++) {
      const high = rnd() < 0.4, base = high ? 190 + 60 * rnd() : 105 + 40 * rnd(), amp = 0.35 + 0.65 * rnd();
      let ph = rnd(), i = Math.floor(rnd() * rate * 1.5);
      const z = [0, 0, 0, 0];
      while (i < d.length) {
        // 一句话几个字，说完停一停
        const words = 3 + Math.floor(rnd() * 7);
        for (let w = 0; w < words && i < d.length; w++) {
          const len = Math.floor(rate * (0.13 + 0.12 * rnd())), f0 = base * (0.88 + 0.3 * rnd()), slide = 0.88 + 0.24 * rnd();
          const F = [300 + 520 * rnd(), 900 + 1300 * rnd()], R = 0.965;
          for (let k = 0; k < len && i < d.length; k++, i++) {
            const u = k / len;
            ph = (ph + (f0 * (1 + (slide - 1) * u)) / rate) % 1;
            const x = (2 * ph - 1) * 0.25 + (rnd() * 2 - 1) * 0.05;
            let y = 0;
            for (let q = 0; q < 2; q++) {
              const o = x + 2 * R * Math.cos((2 * Math.PI * F[q]!) / rate) * z[q * 2]! - R * R * z[q * 2 + 1]!;
              z[q * 2 + 1] = z[q * 2]!;
              z[q * 2] = o;
              y += o * (q ? 0.45 : 1);
            }
            d[i]! += y * amp * Math.sin(Math.PI * Math.min(1, u * 1.02)) ** 0.7 * 0.05;
          }
        }
        i += Math.floor(rate * (0.4 + 1.8 * rnd()));
      }
    }
  } },
  // 雨：密的沙声，上面零星的雨点打在瓦上、石头上
  rain: { seconds: 9, gain: 0.3, fill(d, rate, rnd) {
    let low = 0;
    for (let i = 0; i < d.length; i++) {
      const x = rnd() * 2 - 1;
      low += 0.22 * (x - low);
      d[i] = (x - low * 0.8) * 0.2;
    }
    for (let q = 0; q < 1500; q++) {
      const s = Math.floor(rnd() * d.length), f = 900 + 2600 * rnd(), len = Math.floor(rate * 0.012), amp = 0.6 * rnd() ** 3;
      for (let i = 0; i < len && s + i < d.length; i++) d[s + i]! += amp * Math.sin((2 * Math.PI * f * i) / rate) * Math.exp((-6 * i) / len);
    }
  } },
};
/** 某一条循环的声音（自检时也拿它离线渲染） */
export const loopBuffer = (c: BaseAudioContext, k: Loop): AudioBuffer => loopOf(c, FILL[k].seconds, FILL[k].fill);

export type Ground = 'grass' | 'dirt' | 'stone' | 'wood' | 'tile' | 'water' | 'snow';
/** 一脚下去：什么地面、多重（走 0.6，跑 1） */
export function footstep(ground: Ground, weight: number, hoof = false): void {
  const v = 0.8 + 0.4 * Math.random(), g = weight * v;
  if (hoof) {
    // 马蹄：石头上脆、土上闷
    const hard = ground === 'stone' || ground === 'tile' || ground === 'wood';
    tone((hard ? 620 : 150) * v, (hard ? 0.13 : 0.24) * g, 0.001, hard ? 0.05 : 0.09, 0, hard ? 'triangle' : 'sine', 0.6);
    noise(hard ? 1700 : 380, 1, 0.12 * g, 0.001, 0.05);
    return;
  }
  if (ground === 'grass') noise(2300 * v, 0.6, 0.05 * g, 0.02, 0.1);
  else if (ground === 'snow') { noise(1300 * v, 1.4, 0.07 * g, 0.015, 0.11); noise(2600 * v, 2, 0.03 * g, 0.02, 0.06, 0.05); }
  else if (ground === 'water') { noise(900 * v, 0.7, 0.14 * g, 0.01, 0.2); tone(520 * v, 0.03 * g, 0.004, 0.08, 0.04, 'sine', 1.5); }
  else if (ground === 'wood') { tone(170 * v, 0.13 * g, 0.002, 0.08, 0, 'sine', 0.7); noise(620, 1.6, 0.07 * g, 0.002, 0.05); }
  else if (ground === 'stone' || ground === 'tile') { noise(1500 * v, 1.1, 0.055 * g, 0.002, 0.045); tone((ground === 'tile' ? 900 : 230) * v, 0.035 * g, 0.001, 0.04); }
  else noise(760 * v, 0.8, 0.07 * g, 0.006, 0.075);
}

function bird(): void {
  const o = open();
  if (!o) return;
  const [c, out] = o, pan = c.createStereoPanner(), g = c.createGain(), t0 = c.currentTime + 0.05;
  pan.pan.value = Math.random() * 1.6 - 0.8;
  g.connect(pan).connect(out);
  const kind = Math.random(), base = 2300 + 2200 * Math.random(), loud = 0.012 + 0.03 * Math.random();
  const n = kind < 0.4 ? 2 + Math.floor(Math.random() * 3) : kind < 0.75 ? 5 + Math.floor(Math.random() * 6) : 2;
  const gap = kind < 0.4 ? 0.19 : kind < 0.75 ? 0.075 : 0.34, long = kind < 0.4 ? 0.11 : kind < 0.75 ? 0.05 : 0.26;
  const osc = c.createOscillator();
  g.gain.setValueAtTime(0, t0);
  for (let i = 0; i < n; i++) {
    const t = t0 + i * gap * (0.9 + 0.2 * Math.random());
    // 三种叫法：两三声往下滑的、一串碎的、"布——谷"
    const f = kind >= 0.75 ? (i ? 610 : 760) : base * (1 + 0.12 * Math.random());
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.linearRampToValueAtTime(kind < 0.4 ? f * 0.72 : kind < 0.75 ? f * 1.25 : f * 0.97, t + long);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(kind >= 0.75 ? loud * 1.3 : loud, t + long * 0.3);
    g.gain.linearRampToValueAtTime(0.0001, t + long);
  }
  osc.connect(g);
  osc.start(t0);
  osc.stop(t0 + n * gap * 1.15 + long + 0.1);
}
function frog(): void {
  const f = 420 + 260 * Math.random(), g = 0.012 + 0.02 * Math.random();
  for (let i = 0, n = 2 + Math.floor(Math.random() * 4); i < n; i++) for (let k = 0; k < 4; k++) tone(f * (1 + 0.02 * k), g, 0.004, 0.022, i * 0.26 + k * 0.03, 'square', 0.9);
}
function thunder(): void {
  noise(70, 0.5, 0.5, 0.25, 3.4, 0, 'lowpass');
  noise(130, 0.4, 0.28, 0.05, 1.3, 0.3, 'lowpass');
}

export type Listen = 'all' | 'nature' | 'off';
export interface Ambience {
  update(dt: number, env: () => Env): void;
  /** 换下一档，返回换到了哪档 */
  cycle(): Listen;
  readonly listen: Listen;
}
export const LISTEN_LABEL: Record<Listen, string> = { all: '声音：音乐和环境声', nature: '声音：只有环境声', off: '声音：关' };

/** 自己加的、隔一阵来一下的声音 */
export interface Call {
  /** 现在该不该有、多勤：0 没有，1 按 every 的间隔 */
  rate(env: Env): number;
  /** 隔几秒来一次（范围） */
  every: readonly [number, number];
  play(): void;
  /** 第一次等多久（秒，缺省 every 的小头） */
  first?: number;
}
export interface AmbienceOptions {
  /** 把声音的档位记在 localStorage 的哪个名字下（缺省 'sound'；同一个域名下有几个游戏时各起各的） */
  key?: string;
  calls?: readonly Call[];
  /** 要不要背景音乐（缺省要） */
  music?: boolean;
}

export function createAmbience(opt: AmbienceOptions = {}): Ambience {
  const KEY = opt.key ?? 'sound';
  let listen: Listen = 'all';
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'nature' || v === 'off') listen = v;
  } catch { /* 不让存就每次从头 */ }
  let armed = false, music: Music | null = null, due = 0, mix: Mix | null = null;
  const loops = new Map<Loop, GainNode>();
  const wait = { bird: 1, frog: 2, thunder: 14 };
  const calls = (opt.calls ?? []).map((c) => ({ ...c, wait: c.first ?? c.every[0] }));
  let env: Env | null = null;
  // 浏览器要人动过手才许出声
  const arm = (): void => {
    if (armed) return;
    armed = true;
    window.removeEventListener('keydown', arm);
    window.removeEventListener('pointerdown', arm);
  };
  window.addEventListener('keydown', arm);
  window.addEventListener('pointerdown', arm);
  document.addEventListener('visibilitychange', () => {
    if (!armed) return;
    const o = open();
    if (o && document.hidden) void o[0].suspend();
  });
  const building: Loop[] = ['wind', 'leaves', 'water', 'insects', 'rain', 'crowd'];
  return {
    get listen() { return listen; },
    cycle() {
      listen = listen === 'all' ? 'nature' : listen === 'nature' ? 'off' : 'all';
      try { localStorage.setItem(KEY, listen); } catch { /* 同上 */ }
      return listen;
    },
    update(dt, ask) {
      if (!armed || document.hidden) return;
      const o = open();
      if (!o) return;
      const [c, out] = o;
      due -= dt;
      if (due <= 0 || !mix) {
        due = 0.3;
        env = ask();
        mix = mixOf(env);
        // 循环的声音一次做一条（做一条十几到几十毫秒，别挤在一帧里），用得着的先做
        const next = building.findIndex((k) => mix![k] > 0.01);
        if (next >= 0) {
          const k = building.splice(next, 1)[0]!, s = c.createBufferSource(), g = c.createGain();
          s.buffer = loopBuffer(c, k);
          s.loop = true;
          g.gain.value = 0;
          s.connect(g).connect(out);
          s.start();
          loops.set(k, g);
        }
        for (const [k, g] of loops) g.gain.setTargetAtTime(listen === 'off' ? 0 : mix[k] * FILL[k].gain, c.currentTime, 0.7);
      }
      if (opt.music !== false) {
        music ??= createMusic(c, out);
        music.update(mix.music, listen === 'all');
      }
      if (listen === 'off' || !env) return;
      const every = (k: keyof typeof wait, rate: number, lo: number, hi: number, play: () => void): void => {
        if (rate <= 0.02) return;
        wait[k] -= dt * rate;
        if (wait[k] > 0) return;
        wait[k] = lo + (hi - lo) * Math.random();
        play();
      };
      every('bird', mix.birds, 0.5, 3.4, bird);
      every('frog', mix.frogs, 0.6, 3, frog);
      every('thunder', env.weather === 'rain' ? 1 : 0, 18, 55, thunder);
      for (const q of calls) {
        const rate = q.rate(env);
        if (rate <= 0.02) continue;
        q.wait -= dt * rate;
        if (q.wait > 0) continue;
        q.wait = q.every[0] + (q.every[1] - q.every[0]) * Math.random();
        q.play();
      }
    },
  };
}
