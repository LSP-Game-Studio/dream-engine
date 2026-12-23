// 环境声：风、树叶、鸟、虫、蛙、水、人声、雨、远雷，加上脚步和马蹄。全是现场合成的，没有音频文件。
// mixOf() 只算"现在这儿该有什么、多响"（纯函数，测试查它）；createAmbience() 管那几条一直响着的声音（循环的噪声）
// 和隔一阵来一下的声音（鸟叫、蛙鸣、自己加的打更鸡鸣），另带背景音乐（music.ts）。
//
// 用法：
//   const amb = createAmbience({ calls: [{ rate: (e) => (e.hour > 4.6 && e.hour < 7 ? 1 : 0), every: [9, 26], play: sfx.rooster }] });
//   每帧：amb.update(dt, () => ({ hour, weather, festival: false, town: 0, trees: 0.6, water: 0, people: 0, indoors: 0, height: 0 }));
//   一脚落地：footstep('grass', 1);
import { later, toBuffer } from './later';
import { type Mood, type Music, createMusic } from './music';
import { noise, open, prepare, tone } from './synth';
import { LOOPS, LOOP_RATE, type Loop, loopWave } from './waves';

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

/** 某一条循环的声音（自检时也拿它离线渲染） */
export const loopBuffer = (c: BaseAudioContext, k: Loop): AudioBuffer => toBuffer(c, [loopWave(k)], LOOP_RATE);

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
  prepare(); // 趁载入把声卡建好，第一次按键那一帧不顿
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
        // 循环的声音用得着才做：后台线程算好了再接上，一条要算几十到一百多毫秒，当场算画面会顿一下
        for (let i = building.length - 1; i >= 0; i--) {
          const k = building[i]!;
          if (mix[k] <= 0.01) continue;
          building.splice(i, 1);
          void later({ what: 'loop', loop: k }).then((w) => {
            const s = c.createBufferSource(), g = c.createGain();
            s.buffer = toBuffer(c, w, LOOP_RATE);
            s.loop = true;
            g.gain.value = 0;
            s.connect(g).connect(out);
            s.start();
            loops.set(k, g);
          });
        }
        for (const [k, g] of loops) g.gain.setTargetAtTime(listen === 'off' ? 0 : mix[k] * LOOPS[k].gain, c.currentTime, 0.7);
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
