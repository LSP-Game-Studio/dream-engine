// 帧循环：两个时钟。游戏时钟受顿帧和变速影响；特效时钟不受（粒子、震屏、白闪照常走）。
// 另外统计帧间隔和回调耗时，按需打印。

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
}

export interface FrameLoopOptions {
  /** 单帧时间上限，秒。切后台回来时不至于一步走很远 */
  maxDt?: number;
  /** 统计窗口的帧数 */
  window?: number;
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

  const tick = (now: number): void => {
    if (!running) return;
    handle = requestAnimationFrame(tick);
    if (last === 0) {
      last = now;
      return;
    }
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
  };
}
