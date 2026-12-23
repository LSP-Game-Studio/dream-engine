// 现场合成声音的底子：一个声卡、一条总线（带限幅），两样基本的声音——音（tone）和噪声（noise）。没有音频文件。
// 浏览器要等人按过键、点过鼠标才许出声：之前调用不报错、只是没声。
// 建声卡要二三十毫秒：载入的时候先 prepare() 建好（停着，不出声），第一次按键那一帧就不会顿。没先建的，第一次用到时才建。
// 音量的数是照总线 0.55 调的：0.05 轻，0.2 清楚，0.5 重。想静音或调大小：拿 open() 的第二个（总线）改 gain。
let ctx: AudioContext | null = null;
let bus: GainNode | null = null;

/** 先把声卡建好，不出声；多调几次没关系。没有声卡（测试里）是 null */
export function prepare(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  if (!ctx) {
    ctx = new AudioContext();
    bus = ctx.createGain();
    bus.gain.value = 0.55;
    const limit = ctx.createDynamicsCompressor();
    bus.connect(limit).connect(ctx.destination);
  }
  return ctx;
}
/** 声卡和总线；没有声卡（测试里）是 null。人按过键、点过鼠标之后才真出声 */
export function open(): [AudioContext, GainNode] | null {
  const c = prepare();
  if (!c) return null;
  if (c.state === 'suspended') void c.resume();
  return [c, bus!];
}

export function tone(f: number, gain: number, attack: number, decay: number, at = 0, type: OscillatorType = 'sine', bend = 1): void {
  const o = open();
  if (!o) return;
  const [c, out] = o, t = c.currentTime + at;
  const osc = c.createOscillator(), g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(f, t);
  if (bend !== 1) osc.frequency.exponentialRampToValueAtTime(f * bend, t + decay);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  osc.connect(g).connect(out);
  osc.start(t);
  osc.stop(t + attack + decay + 0.05);
}

let hiss: AudioBuffer | null = null;
export function noise(f: number, q: number, gain: number, attack: number, decay: number, at = 0, type: BiquadFilterType = 'bandpass'): void {
  const o = open();
  if (!o) return;
  const [c, out] = o, t = c.currentTime + at;
  if (!hiss) {
    hiss = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = hiss.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = c.createBufferSource(), flt = c.createBiquadFilter(), g = c.createGain();
  src.buffer = hiss;
  src.loop = true;
  flt.type = type;
  flt.frequency.value = f;
  flt.Q.value = q;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  src.connect(flt).connect(g).connect(out);
  src.start(t, Math.random());
  src.stop(t + attack + decay + 0.05);
}
