// 帧循环的帧率封顶：隔几次刷新画一帧、刷新周期估得准不准、时钟和统计不受隔帧影响；不封顶时每次刷新都画。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFrameLoop, frameStride } from './loop';

/** 假的 requestAnimationFrame：手动给时间戳 */
function fakeScreen() {
  let pending: ((now: number) => void) | null = null;
  vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => ((pending = cb), 1));
  vi.stubGlobal('cancelAnimationFrame', () => (pending = null));
  let t = 1000;
  return {
    get now() {
      return t;
    },
    /** 过 ms 毫秒来一次刷新；round = 时间戳取整毫秒的浏览器 */
    refresh(ms: number, round = false) {
      t += ms;
      const cb = pending;
      pending = null;
      cb?.(round ? Math.floor(t) : t);
    },
    /** hz 的屏幕走 seconds 秒 */
    run(hz: number, seconds: number, round = false) {
      for (let i = 0; i < Math.round(hz * seconds); i++) this.refresh(1000 / hz, round);
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('frameStride', () => {
  it('整数、向下取整：封 60 时哪种屏都不低于 60 帧', () => {
    const strides = [60, 75, 90, 100, 120, 144, 165, 170, 175, 180, 240, 360].map((hz) => frameStride(1000 / hz, 60));
    expect(strides).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 4, 6]);
  });
  it('差一点到整倍的屏按整倍算', () => {
    expect(frameStride(1000 / 59.94, 60)).toBe(1);
    expect(frameStride(1000 / 119.88, 60)).toBe(2);
    expect(frameStride(1000 / 59.94, 30)).toBe(2);
  });
  it('各种屏、各种上限：掉到上限以下最多百分之二', () => {
    for (let hz = 50; hz <= 500; hz++) {
      for (const cap of [30, 40, 60, 90, 120]) {
        const fps = hz / frameStride(1000 / hz, cap);
        expect(fps, `${hz} Hz 封 ${cap}`).toBeGreaterThanOrEqual(Math.min(hz, cap / 1.0201));
      }
    }
  });
  it('周期还不知道、上限不限或给错的：每次都画', () => {
    expect(frameStride(0, 60)).toBe(1);
    expect(frameStride(NaN, 60)).toBe(1);
    expect(frameStride(7, Infinity)).toBe(1);
    expect(frameStride(7, 0)).toBe(1);
  });
});

describe('FrameLoop.maxFps', () => {
  /** 先走两秒让它估出刷新周期，再数一秒画了几帧 */
  const drawnPerSecond = (hz: number, maxFps: number | undefined, round = false): number => {
    const screen = fakeScreen();
    let n = 0;
    const loop = createFrameLoop(() => n++, maxFps === undefined ? {} : { maxFps });
    loop.start();
    screen.run(hz, 2, round);
    n = 0;
    screen.run(hz, 1, round);
    return n;
  };

  it('不给：每次刷新都画', () => {
    expect(drawnPerSecond(144, undefined)).toBe(144);
  });

  it('封 60：90 Hz 画 90 帧，144 画 72，240 画 60', () => {
    expect(drawnPerSecond(60, 60)).toBe(60);
    expect(drawnPerSecond(90, 60)).toBe(90);
    expect(drawnPerSecond(144, 60)).toBe(72);
    expect(drawnPerSecond(240, 60)).toBe(60);
  });

  it('时间戳只到整毫秒的浏览器上，各种屏也都不低于 60 帧', () => {
    for (const hz of [60, 75, 90, 100, 120, 144, 165, 170, 175, 180, 240]) {
      const n = drawnPerSecond(hz, 60, true);
      expect(n, `${hz} Hz`).toBeGreaterThanOrEqual(59);
      expect(n, `${hz} Hz`).toBeLessThan(120);
    }
  });

  it('时间戳前后抖一毫秒以内：不会多隔一次，掉到 60 以下', () => {
    // 固定的一串伪随机数，每次跑都一样
    let seed = 1;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const ms of [0.3, 0.5, 1]) {
      for (const [hz, fps] of [[144, 72], [165, 82.5], [170, 85], [175, 87.5]] as const) {
        const screen = fakeScreen();
        let n = 0;
        const loop = createFrameLoop(() => n++, { maxFps: 60 });
        loop.start();
        let at = 0;
        const run = (seconds: number): void => {
          for (let i = 0; i < hz * seconds; i++) {
            const next = 1000 / hz + (random() * 2 - 1) * ms;
            screen.refresh(next - at); // at = 上一次偏了多少：抖动不累积
            at = next - 1000 / hz;
          }
        };
        run(2);
        n = 0;
        run(10);
        expect(Math.abs(n / 10 - fps), `${hz} Hz ±${ms} 毫秒：${n / 10} 帧`).toBeLessThan(2);
      }
    }
  });

  it('隔掉的帧不丢时间：特效时钟走的等于真实时间，读数是画出来的帧', () => {
    const screen = fakeScreen();
    const loop = createFrameLoop(() => {}, { maxFps: 60 });
    loop.start();
    screen.refresh(1000 / 144); // 第一次只记时间
    const t0 = screen.now;
    screen.run(144, 2);
    loop.resetTimings();
    screen.run(144, 2);
    expect(Math.abs(loop.clock.fxTime - (screen.now - t0) / 1000)).toBeLessThan(0.008);
    expect(loop.timings().fps).toBeCloseTo(72, 3);
  });

  it('一帧画久了、漏掉一次刷新：下一次就画，不再多等', () => {
    const screen = fakeScreen();
    let n = 0;
    const loop = createFrameLoop(() => n++, { maxFps: 60 });
    loop.start();
    screen.run(120, 2);
    n = 0;
    for (let i = 0; i < 30; i++) screen.refresh(1000 / 60);
    expect(n).toBe(30);
  });

  it('偶尔卡一下不影响估出来的周期；换了屏会重估', () => {
    const screen = fakeScreen();
    let n = 0;
    const loop = createFrameLoop(() => n++, { maxFps: 60 });
    loop.start();
    for (let i = 0; i < 300; i++) screen.refresh(i % 5 === 0 ? 60 : 1000 / 144);
    n = 0;
    screen.run(144, 1);
    expect(n).toBe(72);
    screen.run(60, 4);
    n = 0;
    screen.run(60, 1);
    expect(n).toBe(60);
  });

  it('运行时能改；给错的数当不限', () => {
    const screen = fakeScreen();
    let n = 0;
    const loop = createFrameLoop(() => n++);
    expect(loop.maxFps).toBe(Infinity);
    loop.start();
    screen.run(120, 1);
    loop.maxFps = 30;
    screen.run(120, 2);
    n = 0;
    screen.run(120, 1);
    expect(n).toBe(30);
    loop.maxFps = NaN;
    expect(loop.maxFps).toBe(Infinity);
    n = 0;
    screen.run(120, 1);
    expect(n).toBe(120);
  });

  it('停了再开：停着的那段时间不算进来', () => {
    const screen = fakeScreen();
    const loop = createFrameLoop(() => {}, { maxFps: 60 });
    loop.start();
    screen.run(120, 2);
    loop.stop();
    const before = loop.clock.fxTime;
    screen.refresh(5000);
    loop.start();
    screen.refresh(1000 / 120);
    screen.run(120, 0.1);
    expect(loop.clock.fxTime - before).toBeLessThan(0.11);
  });
});
