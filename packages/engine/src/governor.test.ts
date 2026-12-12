// 动态分辨率（governor.ts）：喂帧间隔、主线程时间、显卡时间，看比例怎么走。
// 用一个假的显卡：这一帧的显卡时间 = 满分辨率时的毫秒数 × 比例²（像素数），帧间隔 = 它往上取到屏幕刷新的整数倍。
import { describe, expect, it } from 'vitest';
import { GOVERNOR, ResolutionGovernor, createGovernor } from './governor';

/** 跑 seconds 秒：fullMs = 满分辨率时显卡一帧多少毫秒（可以随时间变）；hz = 屏幕刷新率；隔四帧给一次显卡时间 */
function run(
  g: ResolutionGovernor,
  seconds: number,
  fullMs: number | ((t: number) => number),
  o: { hz?: number; cpu?: number; gpu?: boolean; hitchEvery?: number } = {},
): number[] {
  const vs = 1000 / (o.hz ?? 60);
  const changes: number[] = [];
  let t = 0;
  let n = 0;
  while (t < seconds * 1000) {
    const full = typeof fullMs === 'number' ? fullMs : fullMs(t / 1000);
    const gpu = full * g.scale * g.scale;
    const cpu = o.cpu ?? 2;
    // 垂直同步：这一帧要等到显卡和主线程都好了之后的下一个刷新
    let dt = Math.max(1, Math.ceil(Math.max(gpu, cpu) / vs - 1e-9)) * vs;
    n++;
    if (o.hitchEvery !== undefined && n % o.hitchEvery === 0) dt += 90;
    const gpuMs = o.gpu !== false && n % 4 === 0 ? gpu + 1.5 : null;
    g.step(dt, gpuMs, cpu);
    if (g.changed) changes.push(g.scale);
    t += dt;
  }
  return changes;
}

describe('动态分辨率', () => {
  it('撑得住的机器：比例一直是 1，一次都不动（高刷屏也不追 120）', () => {
    for (const hz of [60, 120, 144]) {
      const g = createGovernor();
      expect(run(g, 120, 9, { hz })).toEqual([]);
      expect(g.scale).toBe(1);
    }
  });

  it('满分辨率一帧 28 毫秒：几秒之内降到撑得住 60 帧的比例，然后稳住不抖', () => {
    const g = createGovernor();
    const changes = run(g, 20, 28);
    // 28 × s² ≤ 16.7 → s ≤ 0.77：降两档（0.84、0.7056）
    expect(changes).toEqual([0.84, 0.84 * 0.84]);
    expect(28 * g.scale * g.scale).toBeLessThan(16.7);
    // 再跑十分钟：没有余量（显卡 13.9 毫秒 > 目标的一半），不往上试
    expect(run(g, 600, 28)).toEqual([]);
    expect(g.state()).toMatchObject({ downs: 2, ups: 0 });
    expect(g.interval).toBeCloseTo(1000 / 60, 3);
    expect(g.gpu).toBeCloseTo(28 * g.scale * g.scale + 1.5, 3);
  });

  it('step 返回此刻的比例', () => {
    const g = createGovernor({ window: 2, downWindows: 1 });
    expect(g.step(50, 40)).toBe(1);
    expect(g.step(50, 40)).toBeCloseTo(0.84, 9);
    expect(g.changed).toBe(true);
    expect(g.step(50, 40)).toBeCloseTo(0.84, 9);
    expect(g.changed).toBe(false);
  });

  it('慢得多的机器：一路降到下限就停', () => {
    const g = createGovernor();
    run(g, 60, 120);
    expect(g.scale).toBe(GOVERNOR.minScale);
    const d = g.downs;
    run(g, 60, 120);
    expect(g.downs).toBe(d);
  });

  it('重的场面过去了（有余量）：一档一档慢慢升回 1', () => {
    const g = createGovernor();
    run(g, 20, 30);
    expect(g.scale).toBeLessThan(0.75);
    const changes = run(g, 120, 6);
    expect(changes.length).toBeGreaterThan(0);
    for (let i = 1; i < changes.length; i++) expect(changes[i]!).toBeGreaterThan(changes[i - 1]!);
    expect(g.scale).toBe(1);
    expect(g.ups).toBeGreaterThanOrEqual(3);
  });

  it('没有显卡时间（只看间隔）：升上去掉帧就退回原来的比例，下一次隔得更久才再试', () => {
    const g = createGovernor();
    // 满分辨率 21 毫秒：0.84 时 14.8 毫秒（撑得住），0.913 时 17.5 毫秒（掉帧）
    expect(run(g, 5, 21, { gpu: false })).toEqual([0.84]);
    const later = run(g, 600, 21, { gpu: false });
    const ups = later.filter((s) => s > 0.85);
    const backs = later.filter((s) => Math.abs(s - 0.84) < 1e-9);
    expect(ups.length).toBeGreaterThan(0);
    expect(backs.length).toBe(ups.length);
    // 十分钟里试的次数很少：不是每几秒抖一次
    expect(ups.length).toBeLessThanOrEqual(5);
    expect(g.scale).toBeCloseTo(0.84, 9);
  });

  it('主线程慢（占满一帧）：降分辨率没用，不降', () => {
    const g = createGovernor();
    expect(run(g, 30, 5, { cpu: 30 })).toEqual([]);
    expect(g.scale).toBe(1);
  });

  it('屏幕是 30Hz：间隔 33 毫秒但显卡只画了几毫秒，不降', () => {
    const g = createGovernor();
    expect(run(g, 30, 6, { hz: 30 })).toEqual([]);
    expect(g.scale).toBe(1);
  });

  it('单帧的卡顿（每两秒一次 90 毫秒）不算掉帧', () => {
    const g = createGovernor();
    expect(run(g, 60, 8, { hitchEvery: 120 })).toEqual([]);
  });

  it('切到后台回来（一帧隔了几秒）：这个窗口作废', () => {
    const g = createGovernor();
    for (let k = 0; k < 20; k++) {
      for (let i = 0; i < 30; i++) g.step(40, 30, 2);
      g.step(5000, null, 2);
      expect(g.changed).toBe(false);
    }
    expect(g.scale).toBe(1);
  });

  it('关掉：喂什么都不动；reset 回到 1', () => {
    const g = createGovernor();
    g.enabled = false;
    expect(run(g, 30, 60)).toEqual([]);
    g.enabled = true;
    run(g, 30, 60);
    expect(g.scale).toBeLessThan(1);
    g.reset();
    expect(g.scale).toBe(1);
  });

  it('同样的输入出同样的结果', () => {
    const a = createGovernor();
    const b = createGovernor();
    const full = (t: number): number => 18 + 14 * Math.sin(t * 0.21) ** 2;
    expect(run(a, 300, full)).toEqual(run(b, 300, full));
    expect(a.state()).toEqual(b.state());
  });
});
