// 背景音乐：现场编、现场合成，没有音频文件。
// 音色三样：琴（拨弦，Karplus-Strong）、箫（正弦加气声、慢慢起、带颤）、小鼓和铜铃（过节）。
// 调子用五声音阶（宫商角徵羽）。旋律是一句一句的：起句上行、承句绕着走、转句到最高、合句落回宫音；句间留白，
// 琴的低音在句头垫一下。白天是琴，夜里琴带箫，野外多箫少琴，过节快一倍、有鼓点。
// compose() 只排谱（纯函数，测试查它），createMusic() 负责弹。

export type Mood = 'day' | 'night' | 'wild' | 'festival' | 'rain';
export interface Note {
  /** 第几秒 */
  t: number;
  /** MIDI 音高 */
  pitch: number;
  /** 多长（秒） */
  dur: number;
  /** 多重 0..1 */
  vel: number;
  voice: 'qin' | 'xiao' | 'pipa' | 'drum' | 'chime';
}
/** 五声音阶：离宫音几个半音 */
export const SCALE = [0, 2, 4, 7, 9] as const;
const MOODS: Record<Mood, { root: number; beat: number; rest: number; xiao: number; lead: Note['voice']; drum: boolean }> = {
  day: { root: 62, beat: 0.62, rest: 7, xiao: 0.25, lead: 'qin', drum: false },
  night: { root: 57, beat: 0.8, rest: 9, xiao: 0.6, lead: 'qin', drum: false },
  wild: { root: 60, beat: 0.78, rest: 10, xiao: 0.85, lead: 'qin', drum: false },
  rain: { root: 55, beat: 0.86, rest: 9, xiao: 0.35, lead: 'qin', drum: false },
  festival: { root: 62, beat: 0.27, rest: 1.6, xiao: 0.5, lead: 'pipa', drum: true },
};
/** 五声音阶上的第几级 → 音高 */
export const degree = (root: number, d: number): number => root + 12 * Math.floor(d / 5) + SCALE[((d % 5) + 5) % 5]!;

/** 一段曲子：四句。返回按时间排好的音符和总长 */
export function compose(mood: Mood, seed: number): { notes: Note[]; seconds: number } {
  let sd = (seed ^ 0x9e3779b9) >>> 0 || 1;
  const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
  const m = MOODS[mood], notes: Note[] = [];
  // 节奏型（几拍）：散一点的慢曲、密一点的过节
  const slow = [[2, 1, 1, 2, 2], [3, 1, 2, 2], [1.5, 0.5, 1, 1, 4], [2, 2, 1, 1, 2]], quick = [[1, 1, 2, 1, 1, 2], [1, 0.5, 0.5, 1, 1, 2, 2], [2, 1, 1, 1, 1, 2], [1, 1, 1, 1, 2, 2]];
  const beats = m.drum ? quick : slow;
  const shape = [[0, 4], [2, 5], [5, 8], [4, 0]] as const; // 起承转合：每句从第几级走到第几级
  const motif = beats[Math.floor(rnd() * beats.length)]!;
  let t = 0;
  for (const [i, [from, to]] of (shape as readonly (readonly [number, number])[]).entries()) {
    const rhythm = i === 2 ? beats[Math.floor(rnd() * beats.length)]! : motif;
    const total = rhythm.reduce((a, b) => a + b, 0);
    const start = t;
    let at = 0, d: number = from;
    rhythm.forEach((len, k) => {
      const last = k === rhythm.length - 1;
      const goal = from + ((to - from) * (k + 1)) / rhythm.length;
      d = last ? to : Math.round(goal + (rnd() - 0.5) * 2.4);
      const human = m.drum ? 0 : (rnd() - 0.5) * 0.07;
      const on = Math.max(start, start + at * m.beat + human);
      notes.push({ t: on, pitch: degree(m.root, d), dur: len * m.beat * (last ? 1.9 : 1.25), vel: 0.55 + 0.3 * rnd() + (k === 0 ? 0.12 : 0), voice: m.lead });
      // 句尾有时上方轻轻应一个泛音
      if (last && !m.drum && rnd() < 0.6) notes.push({ t: on + m.beat * 0.9, pitch: degree(m.root, d + 5), dur: 2, vel: 0.22, voice: 'qin' });
      at += len;
    });
    // 句头低音
    notes.push({ t: start, pitch: degree(m.root, i === 3 ? 0 : i === 2 ? 3 : 0) - (m.drum ? 12 : 24), dur: total * m.beat, vel: 0.5, voice: m.lead });
    // 箫：跟着这句的骨干音拉长音
    if (rnd() < m.xiao) {
      const half = (total * m.beat) / 2;
      notes.push({ t: start + m.beat * 0.5, pitch: degree(m.root, from + (i === 2 ? 0 : 5)), dur: half * 1.05, vel: 0.5, voice: 'xiao' });
      notes.push({ t: start + m.beat * 0.5 + half, pitch: degree(m.root, to + (i === 2 ? 0 : 5)), dur: half * 1.3, vel: 0.42, voice: 'xiao' });
    }
    if (m.drum) for (let b = 0; b < total; b++) {
      notes.push({ t: start + b * m.beat, pitch: b % 4 === 0 ? 43 : 50, dur: 0.2, vel: b % 4 === 0 ? 0.8 : 0.35 + 0.15 * rnd(), voice: 'drum' });
      if (b % 8 === 4) notes.push({ t: start + b * m.beat, pitch: 91, dur: 0.6, vel: 0.3, voice: 'chime' });
    }
    t = start + total * m.beat + (m.drum ? 0 : m.beat * (1.2 + rnd()));
  }
  notes.sort((a, b) => a.t - b.t);
  return { notes, seconds: t + m.rest * (0.8 + 0.5 * rnd()) };
}

const hz = (pitch: number): number => 440 * 2 ** ((pitch - 69) / 12);
const plucks = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
/** 拨弦：一小段噪声在一根"弦"里来回跑，每一趟磨平一点。琴暗而长，琵琶亮而短 */
export function pluck(c: BaseAudioContext, pitch: number, kind: 'qin' | 'pipa'): AudioBuffer {
  let bank = plucks.get(c);
  if (!bank) plucks.set(c, (bank = new Map()));
  const key = `${kind}${pitch}`;
  const had = bank.get(key);
  if (had) return had;
  const rate = c.sampleRate, f = hz(pitch), secs = kind === 'qin' ? 5 : 1.6, n = Math.floor(rate * secs);
  const buf = c.createBuffer(1, n, rate), out = buf.getChannelData(0);
  // 一圈 = 弦长 N + 1 格，减去提前读的 frac，加上磨平那一下自带的延迟；三样凑成正好一个周期，高音才不偏低
  const period = rate / f - (kind === 'qin' ? 0.48 : 0.38), N = Math.ceil(period) - 1, frac = N + 1 - period;
  const line = new Float32Array(N + 1);
  let sd = pitch * 7919 + 13, soft = 0;
  // 拨的那一下有多亮：琴暗、琵琶亮；低音弦粗，更暗，不然嗡嗡地带毛刺
  const damp = kind === 'qin' ? 0.22 * Math.min(1, Math.max(0.2, f / 260)) : 0.75;
  for (let i = 0; i <= N; i++) {
    sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0;
    soft += damp * ((sd / 2147483648 - 1) - soft);
    line[i] = soft;
  }
  // 拨在弦长的七分之一处：那几个泛音没有
  const at = Math.max(1, Math.floor(N / 7)), src = line.slice();
  for (let i = 0; i <= N; i++) line[i] = src[i]! - 0.85 * src[(i + at) % (N + 1)]!;
  const keep = 0.5 ** (1 / (f * (kind === 'qin' ? 1.15 : 0.28)));
  let p = 0, prev = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    const a = line[p]!, b = line[(p + 1) % (N + 1)]!, x = a + (b - a) * frac;
    const y = keep * (kind === 'qin' ? 0.52 * x + 0.48 * prev : 0.62 * x + 0.38 * prev);
    prev = x;
    line[p] = y;
    p = (p + 1) % (N + 1);
    out[i] = x;
    peak = Math.max(peak, Math.abs(x));
  }
  for (let i = 0; i < n; i++) out[i] = (out[i]! / (peak || 1)) * Math.min(1, (n - i) / (rate * 0.4));
  bank.set(key, buf);
  return buf;
}

/** 把一个音排到 when 时刻（声卡的钟） */
export function sound(c: BaseAudioContext, out: AudioNode, note: Omit<Note, 't'>, when: number): void {
  const g = c.createGain();
  g.connect(out);
  if (note.voice === 'qin' || note.voice === 'pipa') {
    const s = c.createBufferSource();
    s.buffer = pluck(c, note.pitch, note.voice);
    // 吟：琴弦按着轻轻揉，音高起了以后有一点点颤
    if (note.voice === 'qin' && note.dur > 1.4) {
      const lfo = c.createOscillator(), depth = c.createGain();
      lfo.frequency.value = 4.6;
      depth.gain.setValueAtTime(0, when);
      depth.gain.linearRampToValueAtTime(9, when + 0.7);
      depth.gain.linearRampToValueAtTime(0, when + Math.max(1, note.dur));
      lfo.connect(depth).connect(s.detune);
      lfo.start(when);
      lfo.stop(when + 5);
    }
    g.gain.value = note.vel * (note.voice === 'qin' ? 0.5 : 0.3);
    s.connect(g);
    s.start(when);
    return;
  }
  if (note.voice === 'xiao') {
    const f = hz(note.pitch), end = when + note.dur;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(note.vel * 0.16, when + Math.min(0.45, note.dur * 0.35));
    g.gain.setValueAtTime(note.vel * 0.16, Math.max(when + 0.46, end - 0.5));
    g.gain.linearRampToValueAtTime(0.0001, end);
    const vib = c.createOscillator(), depth = c.createGain();
    vib.frequency.value = 4.9;
    depth.gain.setValueAtTime(0, when);
    depth.gain.linearRampToValueAtTime(11, when + Math.min(1, note.dur * 0.7));
    vib.connect(depth);
    for (const [k, a] of [[1, 1], [2, 0.22], [3, 0.09], [4, 0.03]] as const) {
      const o = c.createOscillator(), q = c.createGain();
      o.frequency.value = f * k;
      o.detune.setValueAtTime(-28, when);
      o.detune.linearRampToValueAtTime(0, when + 0.16);
      depth.connect(o.detune);
      q.gain.value = a;
      o.connect(q).connect(g);
      o.start(when);
      o.stop(end + 0.05);
    }
    vib.start(when);
    vib.stop(end + 0.05);
    return;
  }
  const o = c.createOscillator(), f = hz(note.pitch), long = note.voice === 'chime' ? 1.4 : 0.26;
  o.type = 'sine';
  o.frequency.setValueAtTime(note.voice === 'drum' ? f * 1.7 : f, when);
  if (note.voice === 'drum') o.frequency.exponentialRampToValueAtTime(f * 0.8, when + 0.12);
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(note.vel * (note.voice === 'drum' ? 0.4 : 0.05), when + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, when + long);
  o.connect(g);
  o.start(when);
  o.stop(when + long + 0.05);
}

/** 一间屋子大小的回响（噪声按指数衰减），琴和箫有了它才不干 */
export function hall(c: BaseAudioContext, seconds = 2.6): ConvolverNode {
  const n = Math.floor(c.sampleRate * seconds), b = c.createBuffer(2, n, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let low = 0, sd = 77 + ch * 991;
    for (let i = 0; i < n; i++) {
      sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0;
      low += 0.35 * (sd / 2147483648 - 1 - low);
      d[i] = low * Math.exp((-5.5 * i) / n);
    }
  }
  const v = c.createConvolver();
  v.buffer = b;
  return v;
}

export interface Music {
  /** 每帧：现在是什么心境；false = 停在这一段弹完 */
  update(mood: Mood, on: boolean): void;
}
export function createMusic(c: AudioContext, out: AudioNode): Music {
  const dry = c.createGain(), wet = c.createGain(), room = hall(c);
  dry.gain.value = 0.75;
  wet.gain.value = 0.5;
  dry.connect(out);
  dry.connect(room).connect(wet).connect(out);
  let queue: Note[] = [], origin = 0, until = c.currentTime + 2.5, seed = Math.floor(c.currentTime * 1000) + new Date().getDate();
  let playing: Mood | null = null;
  return {
    update(mood, on) {
      const now = c.currentTime;
      if (!on) { queue = []; until = Math.max(until, now + 1); return; }
      // 换了心境（天黑了、开始过节了）：剩下没弹的不弹了，歇两秒接新的
      if (playing && playing !== mood) { queue = []; until = Math.min(until, now + 2); playing = null; }
      if (now >= until) {
        const p = compose(mood, seed++);
        queue = p.notes;
        origin = now + 0.15;
        until = origin + p.seconds;
        playing = mood;
      }
      while (queue.length && origin + queue[0]!.t < now + 0.25) {
        const n = queue.shift()!;
        sound(c, dry, n, Math.max(now, origin + n.t));
      }
    },
  };
}
