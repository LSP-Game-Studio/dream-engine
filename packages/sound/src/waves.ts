// 声音的波形：循环的环境声、拨弦、回响。全是纯计算（不碰声卡），后台线程里算（later.ts），测试也直接查。
// 人声那条要算四百多万个采样，放在画面那条线程上会卡一百多毫秒。

/** 循环的环境声用的采样率 */
export const LOOP_RATE = 22050;
export type Loop = 'wind' | 'leaves' | 'insects' | 'water' | 'crowd' | 'rain';
export const LOOPS: Record<Loop, { seconds: number; gain: number; fill(d: Float32Array, rate: number, rnd: () => number): void }> = {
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

/** 某一条循环的声音：首尾相接，最响处是 1 */
export function loopWave(k: Loop): Float32Array<ArrayBuffer> {
  const { seconds, fill } = LOOPS[k], rate = LOOP_RATE, n = Math.floor(rate * seconds), lap = Math.floor(rate * 0.6);
  const raw = new Float32Array(n + lap), d = new Float32Array(n);
  let sd = 20231;
  fill(raw, rate, () => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296));
  let peak = 1e-6;
  for (let i = 0; i < n; i++) {
    // 开头和结尾后面多出来的那一截叠着过渡，循环的接缝听不出来
    const k = i < lap ? i / lap : 1;
    d[i] = i < lap ? raw[i]! * Math.sqrt(k) + raw[n + i]! * Math.sqrt(1 - k) : raw[i]!;
    peak = Math.max(peak, Math.abs(d[i]!));
  }
  for (let i = 0; i < n; i++) d[i] = d[i]! / peak;
  return d;
}

/** 拨弦：一小段噪声在一根"弦"里来回跑，每一趟磨平一点。琴暗而长，琵琶亮而短 */
export function pluckWave(rate: number, pitch: number, kind: 'qin' | 'pipa'): Float32Array<ArrayBuffer> {
  const f = 440 * 2 ** ((pitch - 69) / 12), secs = kind === 'qin' ? 5 : 1.6, n = Math.floor(rate * secs);
  const out = new Float32Array(n);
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
  return out;
}

/** 一间屋子大小的回响（噪声按指数衰减）的一个声道 */
export function hallWave(rate: number, seconds: number, ch: number): Float32Array<ArrayBuffer> {
  const n = Math.floor(rate * seconds), d = new Float32Array(n);
  let low = 0, sd = 77 + ch * 991;
  for (let i = 0; i < n; i++) {
    sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0;
    low += 0.35 * (sd / 2147483648 - 1 - low);
    d[i] = low * Math.exp((-5.5 * i) / n);
  }
  return d;
}

/** 要算什么（后台线程收的就是它） */
export type Job = { what: 'loop'; loop: Loop } | { what: 'pluck'; rate: number; pitch: number; kind: 'qin' | 'pipa' } | { what: 'hall'; rate: number; seconds: number };
/** 每个声道一条 */
export function runWave(j: Job): Float32Array<ArrayBuffer>[] {
  if (j.what === 'loop') return [loopWave(j.loop)];
  if (j.what === 'pluck') return [pluckWave(j.rate, j.pitch, j.kind)];
  return [0, 1].map((ch) => hallWave(j.rate, j.seconds, ch));
}
