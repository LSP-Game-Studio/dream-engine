// 帧循环：两个时钟。游戏时钟受顿帧和变速影响；特效时钟不受（粒子、震屏、白闪照常走）。
// 另外统计帧间隔和回调耗时，按需打印。
//
// 帧率封顶（maxFps，缺省不限）：高刷屏上画到一百多帧，人看不太出来，显卡却一直跑满、发烫。
//   只按屏幕刷新的整数倍隔着画（frameStride），帧和帧隔得一样匀；向下取整，宁可多画也不掉到上限以下：
//   封 60 时 90 Hz 画 90 帧、144 Hz 画 72 帧、165 Hz 画 82 帧、175 Hz 画 87 帧、240 Hz 画 60 帧。
//   隔掉的那几次不叫回调、不走时钟、不进统计，dt 是离上一次真画的时间。
//   刷新周期是量出来的（浏览器不给），开头一百次刷新里还不知道，照每次都画；之后一直重估，换屏、进省电模式都跟得上。
//   和动态分辨率（governor.ts）一起用、又封在 60 以下时，把它的 target 也改成 1000 / maxFps，不然它会当成掉帧去降分辨率。

export interface FrameClock {
  /** 游戏时钟，秒 */
  time: number;
  /** 这一帧游戏时钟走了多少（顿帧期间为 0） */
  dt: number;
  /** 特效时钟，秒 */
  fxTime: number;
  fxDt: number;
  frame: number;
  /** 游戏时钟的速率（慢镜 = 0.5）。不影响特效时钟 */
  timeScale: number;
  /** 顿帧：游戏时钟暂停这么多秒（按特效时钟计）。重复调用取较长的 */
  hitStop(seconds: number): void;
  /** 顿帧还剩多少秒 */
  readonly hitStopLeft: number;
}

export interface FrameTimings {
  fps: number;
  /** 帧间隔的平均值，毫秒 */
  frameMs: number;
  /** 帧间隔的 99 分位，毫秒（最近 N 帧） */
  p99Ms: number;
  /** 回调（更新 + 提交渲染命令）的平均耗时，毫秒 */
  cpuMs: number;
  cpuP99Ms: number;
  /** 统计了多少帧 */
  samples: number;
}

export interface FrameLoop {
  readonly clock: FrameClock;
  start(): void;
  stop(): void;
  readonly running: boolean;
  /** 最近若干帧的统计 */
  timings(): FrameTimings;
  /** 一行文字：帧率、CPU 毫秒、GPU 毫秒（传进来的话） */
  report(gpuMs?: number | null): string;
  /** 清空统计（预热后调一次） */
  resetTimings(): void;
  /** 最多画多少帧/秒（设置里的帧率选项随时可以改）；Infinity = 不限。写进 0、负数、NaN 都当不限 */
  maxFps: number;
}

export interface FrameLoopOptions {
  /** 单帧时间上限，秒。切后台回来时不至于一步走很远 */
  maxDt?: number;
  /** 统计窗口的帧数 */
  window?: number;
  /** 最多画多少帧/秒，见文件头；缺省不限 */
  maxFps?: number;
}

/**
 * 屏幕每刷新几次画一帧：整数，向下取整（画出来的不低于 fps）。留百分之二的余量：59.94、119.88 Hz 这类差一点的屏按 60、120 算。
 * 余量按比例给，不能给固定的零点几次：隔得越多允许掉得越狠，175 Hz 会隔三次、只剩 58 帧。
 * refreshMs = 刷新周期，毫秒；还不知道（0）、或者 fps 不限（Infinity）时是 1
 */
export function frameStride(refreshMs: number, fps: number): number {
  if (!(refreshMs > 0) || !(fps > 0) || !Number.isFinite(fps)) return 1;
  return Math.max(1, Math.floor((1000 / refreshMs / fps) * 1.02));
}

/** 估刷新周期用多少次间隔 */
const REFRESH_SAMPLES = 100;

/**
 * 屏幕多久刷新一次：一批间隔取平均，漏掉过刷新的（比偏短那一半的平均长出一半以上）不算。
 * 不能只挑偏短的：时间戳有抖动、或者只到整毫秒时会偏短，170 Hz 会被当成 180 Hz，隔多了就掉到上限以下。
 * 整批平均则前一个长、后一个短，正好抵掉
 */
function estimateRefresh(gaps: Float64Array): number {
  gaps.sort();
  const half = gaps.length >> 1;
  let sum = 0;
  for (let i = 0; i < half; i++) sum += gaps[i]!;
  const limit = (sum / half) * 1.5;
  let n = half;
  for (; n < gaps.length && gaps[n]! < limit; n++) sum += gaps[n]!;
  return sum / n;
}

class Clock implements FrameClock {
  time = 0;
  dt = 0;
  fxTime = 0;
  fxDt = 0;
  frame = 0;
  timeScale = 1;
  private stop = 0;

  hitStop(seconds: number): void {
    if (seconds > this.stop) this.stop = seconds;
  }

  get hitStopLeft(): number {
    return this.stop;
  }

  /** 按真实时间推进一帧 */
  advance(realDt: number): void {
    this.fxDt = realDt;
    this.fxTime += realDt;
    // 顿帧只吃掉这一帧里它占的那一段，剩下的时间游戏时钟照走
    const frozen = Math.min(this.stop, realDt);
    this.stop -= frozen;
    this.dt = (realDt - frozen) * this.timeScale;
    this.time += this.dt;
    this.frame++;
  }
}

/** 建一个时钟，不绑 requestAnimationFrame（测试、截图里手动 advance 用） */
export function createClock(): FrameClock & { advance(realDt: number): void } {
  return new Clock();
}

export function createFrameLoop(callback: (clock: FrameClock) => void, options: FrameLoopOptions = {}): FrameLoop {
  const maxDt = options.maxDt ?? 0.1;
  const size = options.window ?? 240;
  const clock = new Clock();
  const intervals = new Float32Array(size);
  const cpu = new Float32Array(size);
  let count = 0;
  let cursor = 0;
  let last = 0;
  let handle = 0;
  let running = false;
  let maxFps = Infinity;
  const setMaxFps = (v: number): void => {
    maxFps = v > 0 ? v : Infinity;
  };
  setMaxFps(options.maxFps ?? Infinity);
  // 封顶用的：上一次刷新的时间（画没画都记）、攒着的刷新间隔、估出来的刷新周期（0 = 还不知道）
  let seen = 0;
  const gaps = new Float64Array(REFRESH_SAMPLES);
  let gapCount = 0;
  let refresh = 0;

  /** 封了顶时，这一次刷新要不要画 */
  const due = (now: number): boolean => {
    gaps[gapCount++] = now - seen;
    if (gapCount === REFRESH_SAMPLES) {
      refresh = estimateRefresh(gaps);
      gapCount = 0;
    }
    const stride = frameStride(refresh, maxFps);
    // 按离上一次画过去了几个刷新周期算，不数回调的次数：一帧画久了、中间漏掉的刷新也算数，不会再多等一次。半个周期是给抖动的余量
    return stride === 1 || now - last > (stride - 0.5) * refresh;
  };

  const tick = (now: number): void => {
    if (!running) return;
    handle = requestAnimationFrame(tick);
    if (last === 0) {
      last = seen = now;
      return;
    }
    const draw = maxFps === Infinity || due(now);
    seen = now;
    if (!draw) return;
    const interval = now - last;
    last = now;
    clock.advance(Math.min(interval / 1000, maxDt));
    const t0 = performance.now();
    callback(clock);
    cpu[cursor] = performance.now() - t0;
    intervals[cursor] = interval;
    cursor = (cursor + 1) % size;
    if (count < size) count++;
  };

  const timings = (): FrameTimings => {
    if (count === 0) return { fps: 0, frameMs: 0, p99Ms: 0, cpuMs: 0, cpuP99Ms: 0, samples: 0 };
    const a = Array.from(intervals.subarray(0, count)).sort((x, y) => x - y);
    const c = Array.from(cpu.subarray(0, count)).sort((x, y) => x - y);
    const mean = (v: number[]): number => v.reduce((s, x) => s + x, 0) / v.length;
    const p99 = (v: number[]): number => v[Math.min(v.length - 1, Math.floor(v.length * 0.99))]!;
    const frameMs = mean(a);
    return { fps: 1000 / frameMs, frameMs, p99Ms: p99(a), cpuMs: mean(c), cpuP99Ms: p99(c), samples: count };
  };

  return {
    clock,
    get running() {
      return running;
    },
    start() {
      if (running) return;
      running = true;
      last = 0;
      handle = requestAnimationFrame(tick);
    },
    stop() {
      running = false;
      cancelAnimationFrame(handle);
    },
    timings,
    report(gpuMs) {
      const t = timings();
      const gpu = gpuMs === undefined || gpuMs === null ? 'GPU 计时不可用' : `GPU ${gpuMs.toFixed(2)} ms`;
      return `${t.fps.toFixed(0)} fps · 帧间隔 ${t.frameMs.toFixed(2)} ms（p99 ${t.p99Ms.toFixed(2)}）· CPU ${t.cpuMs.toFixed(2)} ms（p99 ${t.cpuP99Ms.toFixed(2)}）· ${gpu}`;
    },
    resetTimings() {
      count = 0;
      cursor = 0;
    },
    get maxFps() {
      return maxFps;
    },
    set maxFps(v) {
      setMaxFps(v);
    },
  };
}
