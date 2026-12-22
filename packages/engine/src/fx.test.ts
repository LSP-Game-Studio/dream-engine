import { describe, expect, it } from 'vitest';
import { ParticleSystem, TrailSystem } from './fx';
import { createClock } from './loop';
import { PARTICLE_INSTANCE_FLOATS, RIBBON_VERTEX_FLOATS } from './shaders';

describe('TrailSystem', () => {
  it('不足两个采样时不出几何', () => {
    const sys = new TrailSystem();
    const t = sys.create();
    expect(sys.build().vertexCount).toBe(0);
    t.push([0, 0, 0], [0, 1, 0]);
    expect(sys.build().vertexCount).toBe(0);
  });

  it('n 个采样、细分 k 段：出 (n-1)·k 个四边形', () => {
    const sys = new TrailSystem();
    const t = sys.create({ subdivisions: 4, lifetime: 1 });
    for (let i = 0; i < 5; i++) {
      t.push([i, 0, 0], [i, 1, 0]);
      sys.update(0.05);
    }
    const { data, vertexCount } = sys.build();
    expect(vertexCount).toBe(4 * 4 * 6);
    // 最后一个顶点是最新截面的刀尖：刚喂完又走了 0.05 秒，u = 0.05；v = 1
    const o = (vertexCount - 1) * RIBBON_VERTEX_FLOATS;
    expect(data[o]).toBeCloseTo(4, 4);
    expect(data[o + 3]).toBeCloseTo(0.05, 4);
    expect(data[o + 4]).toBe(1);
  });

  it('超过寿命的采样被丢掉，尾巴收拢到刀尖', () => {
    const sys = new TrailSystem();
    const t = sys.create({ lifetime: 0.2, taper: 1, subdivisions: 1 });
    t.push([0, 0, 0], [0, 1, 0]);
    sys.update(0.15);
    t.push([1, 0, 0], [1, 1, 0]);
    sys.update(0.04);
    // 第一个采样年龄 0.19，u = 0.95：刀根被拉到离刀尖 5% 处
    const { data } = sys.build();
    expect(data[1]).toBeCloseTo(0.95, 3);
    sys.update(0.02);
    expect(t.samples.length).toBe(1);
  });

  it('采样对象循环用：超出 maxSamples、过期、clear 之后再喂，留着的还是最近喂的那几个，数据不串', () => {
    const sys = new TrailSystem();
    const t = sys.create({ lifetime: 10, maxSamples: 4 });
    for (let i = 0; i < 9; i++) t.push([i, 0, 0], [i, 1, 0], i * 0.01);
    expect(t.samples.map((s) => s.bx)).toEqual([5, 6, 7, 8]);
    expect(t.samples.map((s) => s.age)).toEqual([0.05, 0.06, 0.07, 0.08]);
    // 被挤掉的对象回到了手里：再喂的时候拿的是旧对象，但留在表里的每一个都是各自的对象
    expect(new Set(t.samples).size).toBe(4);
    t.clear();
    expect(t.samples.length).toBe(0);
    t.push([20, 0, 0], [20, 1, 0]);
    t.push([21, 0, 0], [21, 2, 0]);
    expect(t.samples.map((s) => [s.bx, s.ty, s.age])).toEqual([
      [20, 1, 0],
      [21, 2, 0],
    ]);
    // 过期的丢掉之后再喂
    sys.update(11);
    expect(t.samples.length).toBe(0);
    t.push([30, 0, 0], [30, 1, 0]);
    expect(t.samples.length).toBe(1);
    expect(t.samples[0]!.bx).toBe(30);
    expect(t.samples[0]!.age).toBe(0);
  });

  it('顶点数据和逐顶点的参考写法逐位相同（位置、uv、颜色、不透明度、加色、种子、样式）', () => {
    const sys = new TrailSystem();
    const a = sys.create({ subdivisions: 3, lifetime: 0.5, taper: 0.4, color: [0.2, 0.5, 0.9], intensity: 1.7, opacity: 0.8, additive: 0.25 });
    const b = sys.create({ subdivisions: 1, lifetime: 0.3 });
    let seed = 11;
    const rnd = (): number => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
    for (let i = 0; i < 7; i++) {
      a.push([rnd(), rnd(), rnd()], [rnd() + 1, rnd() + 1, rnd()]);
      if (i % 2 === 0) b.push([rnd(), 0, rnd()], [rnd(), 1, rnd()]);
      sys.update(0.03);
    }
    const { data, vertexCount } = sys.build();
    // 参考写法：照带状网格的定义一个顶点一个顶点地填
    const expected = new Float32Array(vertexCount * RIBBON_VERTEX_FLOATS);
    let count = 0;
    const cat = (p0: number, p1: number, p2: number, p3: number, f: number): number => {
      const f2 = f * f;
      const f3 = f2 * f;
      return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 + (3 * p1 - p0 - 3 * p2 + p3) * f3);
    };
    for (const t of [a, b]) {
      const s = t.samples;
      const n = s.length;
      const put = (x: number, y: number, z: number, u: number, v: number): void => {
        // 后四个数是贴图带的附加（芯色、侵蚀）：不带贴图的刀光芯色 = 颜色、侵蚀 0
        const c = [t.color[0] * t.intensity, t.color[1] * t.intensity, t.color[2] * t.intensity];
        expected.set([x, y, z, u, v, ...c, t.opacity, t.additive, t.seed, 0, 0, ...c, 0], count * RIBBON_VERTEX_FLOATS);
        count++;
      };
      let prev: number[] | null = null;
      for (let i = 0; i < n - 1; i++) {
        const s0 = s[Math.max(i - 1, 0)]!;
        const s1 = s[i]!;
        const s2 = s[i + 1]!;
        const s3 = s[Math.min(i + 2, n - 1)]!;
        for (let k = 0; k <= (i === n - 2 ? t.subdivisions : t.subdivisions - 1); k++) {
          const f = k / t.subdivisions;
          let bx = cat(s0.bx, s1.bx, s2.bx, s3.bx, f);
          let by = cat(s0.by, s1.by, s2.by, s3.by, f);
          let bz = cat(s0.bz, s1.bz, s2.bz, s3.bz, f);
          const tx = cat(s0.tx, s1.tx, s2.tx, s3.tx, f);
          const ty = cat(s0.ty, s1.ty, s2.ty, s3.ty, f);
          const tz = cat(s0.tz, s1.tz, s2.tz, s3.tz, f);
          const u = Math.min(1, Math.max(0, (s1.age + (s2.age - s1.age) * f) / t.lifetime));
          const tp = t.taper * u;
          bx += (tx - bx) * tp;
          by += (ty - by) * tp;
          bz += (tz - bz) * tp;
          if (prev !== null) {
            const [pbx, pby, pbz, ptx, pty, ptz, pu] = prev as [number, number, number, number, number, number, number];
            put(pbx, pby, pbz, pu, 0);
            put(ptx, pty, ptz, pu, 1);
            put(bx, by, bz, u, 0);
            put(bx, by, bz, u, 0);
            put(ptx, pty, ptz, pu, 1);
            put(tx, ty, tz, u, 1);
          }
          prev = [bx, by, bz, tx, ty, tz, u];
        }
      }
    }
    expect(count).toBe(vertexCount);
    expect(vertexCount).toBeGreaterThan(30);
    expect(Array.from(data.subarray(0, vertexCount * RIBBON_VERTEX_FLOATS))).toEqual(Array.from(expected));
  });

  it('remove 之后不再出几何', () => {
    const sys = new TrailSystem();
    const t = sys.create();
    t.push([0, 0, 0], [0, 1, 0]);
    t.push([1, 0, 0], [1, 1, 0]);
    expect(sys.build().vertexCount).toBeGreaterThan(0);
    t.remove();
    sys.update(0);
    expect(sys.trails.length).toBe(0);
    expect(sys.build().vertexCount).toBe(0);
  });
});

describe('ParticleSystem', () => {
  it('到寿命就消失，重力生效', () => {
    const ps = new ParticleSystem(8);
    ps.emit({ position: [0, 1, 0], velocity: [1, 0, 0], life: 0.5, size: 0.1, color: [1, 1, 1, 1], gravity: 10 });
    ps.update(0.1);
    const { data, count } = ps.build();
    expect(count).toBe(1);
    expect(data[0]).toBeCloseTo(0.1, 5);
    expect(data[1]).toBeCloseTo(0.9, 5);
    // 归一化年龄 0.2，透明度从 1 线性降到 0
    expect(data[7]).toBeCloseTo(0.8, 5);
    expect(data[15]).toBeCloseTo(0.2, 5);
    ps.update(0.5);
    expect(ps.count).toBe(0);
  });

  it('容量满了不再生成，也不越界', () => {
    const ps = new ParticleSystem(4);
    ps.burst({ position: [0, 0, 0], count: 10, speed: [1, 2], life: [1, 1], size: [0.1, 0.2], color: [1, 1, 1, 1] });
    expect(ps.count).toBe(4);
    expect(ps.build().data.length).toBe(4 * PARTICLE_INSTANCE_FLOATS);
  });

  it('同一个种子喷出同样的粒子', () => {
    const run = (): number[] => {
      const ps = new ParticleSystem(16);
      ps.seed(42);
      ps.burst({ position: [0, 0, 0], count: 6, speed: [1, 3], life: [1, 2], size: [0.1, 0.2], color: [1, 1, 1, 1], spread: 0.5 });
      ps.update(0.1);
      return Array.from(ps.build().data.subarray(0, 6 * PARTICLE_INSTANCE_FLOATS));
    };
    expect(run()).toEqual(run());
  });

  it('喷射锥：spread 很小时速度方向贴着主方向', () => {
    const ps = new ParticleSystem(32);
    ps.burst({ position: [0, 0, 0], count: 20, direction: [0, 0, 2], spread: 0.05, speed: [1, 1], life: [1, 1], size: [0.1, 0.1], color: [1, 1, 1, 1] });
    const { data, count } = ps.build();
    for (let i = 0; i < count; i++) expect(data[i * PARTICLE_INSTANCE_FLOATS + 10]).toBeGreaterThan(0.99);
  });
});

describe('时钟', () => {
  it('顿帧只停游戏时钟，特效时钟照走', () => {
    const c = createClock();
    c.advance(0.016);
    c.hitStop(0.05);
    c.advance(0.016);
    c.advance(0.016);
    expect(c.dt).toBe(0);
    expect(c.time).toBeCloseTo(0.016, 6);
    expect(c.fxTime).toBeCloseTo(0.048, 6);
    // 顿帧在一帧中间结束：这一帧剩下的时间游戏时钟照走
    c.advance(0.03);
    expect(c.dt).toBeCloseTo(0.012, 6);
    expect(c.hitStopLeft).toBe(0);
  });

  it('timeScale 只影响游戏时钟', () => {
    const c = createClock();
    c.timeScale = 0.5;
    c.advance(0.1);
    expect(c.time).toBeCloseTo(0.05, 6);
    expect(c.fxTime).toBeCloseTo(0.1, 6);
  });
});

describe('受光粒子和三档颜色', () => {
  const F = PARTICLE_INSTANCE_FLOATS;
  it('不写新字段：受光 0、软边用缺省、芯色照旧', () => {
    const ps = new ParticleSystem(4);
    ps.emit({ position: [0, 0, 0], life: 1, size: 1, color: [1, 1, 1, 1] });
    const { data } = ps.build();
    expect(data[24]).toBe(0);
    expect(data[25]).toBe(-1);
    expect(data[26]).toBe(0);
  });
  it('中间一档：在 midAt 处正好是 colorMid，两头是 color / colorEnd', () => {
    const ps = new ParticleSystem(4);
    ps.emit({ position: [0, 0, 0], life: 1, size: 1, color: [0, 0, 0, 0], colorMid: [1, 0.5, 0.25, 0.8], midAt: 0.25, colorEnd: [0, 1, 0, 0] });
    ps.update(0.125);
    expect(ps.build().data[4]).toBeCloseTo(0.5, 5);
    ps.update(0.125);
    const { data } = ps.build();
    expect(data[4]).toBeCloseTo(1, 5);
    expect(data[7]).toBeCloseTo(0.8, 5);
    ps.update(0.375);
    expect(ps.build().data[5]).toBeCloseTo(0.75, 4);
  });
  it('芯色在 coreLife 处凉成底色，发光跟着没', () => {
    const ps = new ParticleSystem(4);
    ps.emit({ position: [0, 0, 0], life: 1, size: 1, color: [0.1, 0.1, 0.1, 1], core: [8, 4, 1], coreLife: 0.5, lit: 1 });
    ps.update(0.25);
    let d = ps.build().data;
    expect(d[20]).toBeCloseTo(4.05, 4);
    expect(d[26]).toBeCloseTo(0.5, 5);
    ps.update(0.5);
    d = ps.build().data;
    expect(d[20]).toBeCloseTo(0.1, 5);
    expect(d[26]).toBe(0);
  });
  it('sorted：由远到近排，一个不丢；不开就按池子的次序', () => {
    const ps = new ParticleSystem(300, 5);
    for (let i = 0; i < 300; i++) ps.emit({ position: [0, 0, ps.random() * 50], life: 1, size: 1, color: [i, 0, 0, 1] });
    const plain = Array.from({ length: 300 }, (_, i) => ps.build([0, 0, -1]).data[i * F + 4]);
    expect(plain).toEqual(Array.from({ length: 300 }, (_, i) => i));
    ps.sorted = true;
    const { data } = ps.build([0, 0, -1]);
    for (let i = 1; i < 300; i++) expect(data[i * F + 2]!).toBeLessThanOrEqual(data[(i - 1) * F + 2]! + 50 / 500);
    expect(new Set(Array.from({ length: 300 }, (_, i) => data[i * F + 4])).size).toBe(300);
  });
});
