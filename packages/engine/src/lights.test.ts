import { describe, expect, it } from 'vitest';
import { PointLightSystem, packLightGrid } from './lights';
import { FRAME, FRAME_FLOATS, LIGHT_GRID_CELLS, MAX_POINT_LIGHTS, POINT_LIGHT_FLOATS } from './shaders';

const WARM: [number, number, number] = [1, 0.5, 0.25];

describe('PointLightSystem', () => {
  it('帧 uniform 里留的位置正好放得下上限那么多盏灯', () => {
    // 灯后面是分格：原点和每米几格（一个 vec4），再是每格的掩码
    expect(FRAME.lights + MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS).toBe(FRAME.lightGrid);
    expect(FRAME.lightGrid + 4).toBe(FRAME.lightCells);
    expect(FRAME.lightCells + LIGHT_GRID_CELLS).toBe(FRAME_FLOATS);
    // 掩码数组在 16 字节的边界上（array<vec4u> 的对齐）
    expect((FRAME.lightCells * 4) % 16).toBe(0);
    // 点光数组紧跟在最后一个 vec4（PBR 的环境参数）后面
    expect(FRAME.env + 4).toBe(FRAME.lights);
    expect(FRAME.outlineFar + 4).toBe(FRAME.env);
    expect(new PointLightSystem().max).toBe(MAX_POINT_LIGHTS);
    expect(MAX_POINT_LIGHTS).toBeGreaterThanOrEqual(8);
  });

  it('pack：位置、半径、颜色 × 亮度', () => {
    const sys = new PointLightSystem();
    const l = sys.add({ position: [1, 2, 3], color: WARM, intensity: 2, radius: 6 });
    const out = new Float32Array(32);
    expect(sys.pack([0, 0, 0], out, 8)).toBe(1);
    expect(Array.from(out.subarray(8, 16))).toEqual([1, 2, 3, 6, 2, 1, 0.5, 0]);
    l.setPosition(4, 5, 6);
    l.intensity = 0.5;
    sys.strength = 2;
    sys.pack([0, 0, 0], out, 0);
    expect(Array.from(out.subarray(0, 7))).toEqual([4, 5, 6, 6, 1, 0.5, 0.25]);
  });

  it('亮度为 0、半径为 0 的灯不占名额；remove 之后不再出现', () => {
    const sys = new PointLightSystem();
    const a = sys.add({ position: [0, 1, 0], color: WARM, intensity: 0, radius: 5 });
    sys.add({ position: [0, 1, 0], color: WARM, intensity: 1, radius: 0 });
    const c = sys.add({ position: [0, 1, 0], color: WARM, intensity: 1, radius: 5 });
    const out = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(1);
    a.intensity = 1;
    expect(sys.pack([0, 0, 0], out, 0)).toBe(2);
    c.remove();
    c.remove();
    expect(sys.pack([0, 0, 0], out, 0)).toBe(1);
    expect(sys.count).toBe(2);
  });

  it('闪光按 (1 − 年龄 / 寿命)² 衰减，到寿命自己消失', () => {
    const sys = new PointLightSystem();
    sys.flash({ position: [0, 1, 0], color: [1, 1, 1], intensity: 4, radius: 5, life: 0.2 });
    const out = new Float32Array(16);
    sys.pack([0, 0, 0], out, 0);
    expect(out[4]).toBeCloseTo(4, 5);
    sys.update(0.1);
    sys.pack([0, 0, 0], out, 0);
    expect(out[4]).toBeCloseTo(1, 5);
    sys.update(0.05);
    sys.pack([0, 0, 0], out, 0);
    expect(out[4]).toBeCloseTo(0.25, 5);
    sys.update(0.06);
    expect(sys.count).toBe(0);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(0);
  });

  it('常驻的灯不随 update 衰减', () => {
    const sys = new PointLightSystem();
    sys.add({ position: [0, 1, 0], color: [1, 1, 1], intensity: 1.5, radius: 5 });
    for (let i = 0; i < 600; i++) sys.update(1 / 60);
    const out = new Float32Array(8);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(1);
    expect(out[4]).toBeCloseTo(1.5, 6);
  });

  it('超过上限：按"到注视点的距离 − 半径"留下最近的，结果从近到远', () => {
    const sys = new PointLightSystem();
    // 40 盏沿 x 轴排开，乱序加入
    const xs = Array.from({ length: 40 }, (_, i) => ((i * 17) % 40) * 3);
    for (const x of xs) sys.add({ position: [x, 0, 0], color: WARM, intensity: 1, radius: 2 });
    const out = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    const n = sys.pack([30, 0, 0], out, 0);
    expect(n).toBe(MAX_POINT_LIGHTS);
    const picked = Array.from({ length: n }, (_, i) => out[i * POINT_LIGHT_FLOATS]!);
    const expected = xs
      .slice()
      .sort((a, b) => Math.abs(a - 30) - Math.abs(b - 30) || xs.indexOf(a) - xs.indexOf(b))
      .slice(0, MAX_POINT_LIGHTS);
    expect(picked.slice().sort((a, b) => a - b)).toEqual(expected.slice().sort((a, b) => a - b));
    for (let i = 1; i < n; i++) expect(Math.abs(picked[i]! - 30)).toBeGreaterThanOrEqual(Math.abs(picked[i - 1]! - 30));
    expect(sys.count).toBe(40);
  });

  it('半径大的灯离得远也排得上：比的是光照得到的边缘', () => {
    const sys = new PointLightSystem();
    for (let i = 0; i < MAX_POINT_LIGHTS; i++) sys.add({ position: [10 + i, 0, 0], color: WARM, intensity: 1, radius: 1 });
    sys.add({ position: [40, 0, 0], color: [0, 0, 9], intensity: 1, radius: 35 });
    const out = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(MAX_POINT_LIGHTS);
    // 那盏大灯的得分是 40 − 35 = 5，排第一
    expect(out[0]).toBe(40);
    expect(out[6]).toBe(9);
  });
});

describe('点光的分格', () => {
  const N = 16;
  /** 着色器里查格子的那几步（单精度） */
  const maskAt = (out: Float32Array, grid: number, cells: Uint32Array, x: number, z: number): number => {
    const gx = Math.fround(Math.fround(Math.fround(x) - out[grid]!) * out[grid + 2]!);
    const gz = Math.fround(Math.fround(Math.fround(z) - out[grid + 1]!) * out[grid + 3]!);
    if (gx < 0 || gz < 0 || gx >= N || gz >= N) return 0;
    return cells[Math.floor(gz) * N + Math.floor(gx)]!;
  };
  /** 可重复的随机数 */
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  it('照得到一个点的灯都在那一格的掩码里（随机的灯和点；不漏）', () => {
    const rand = rng(7);
    for (let round = 0; round < 40; round++) {
      const count = 1 + Math.floor(rand() * 16);
      const out = new Float32Array(16 * POINT_LIGHT_FLOATS + 4);
      const cells = new Uint32Array(N * N);
      for (let i = 0; i < count; i++) {
        const o = i * POINT_LIGHT_FLOATS;
        out[o] = (rand() - 0.5) * 60;
        out[o + 1] = rand() * 4;
        out[o + 2] = (rand() - 0.5) * 60;
        out[o + 3] = 0.5 + rand() * 9;
      }
      packLightGrid(out, 0, count, 16 * POINT_LIGHT_FLOATS, cells);
      for (let k = 0; k < 400; k++) {
        const x = (rand() - 0.5) * 90;
        const y = rand() * 6 - 1;
        const z = (rand() - 0.5) * 90;
        const mask = maskAt(out, 16 * POINT_LIGHT_FLOATS, cells, x, z);
        for (let i = 0; i < count; i++) {
          const o = i * POINT_LIGHT_FLOATS;
          const d = Math.hypot(out[o]! - x, out[o + 1]! - y, out[o + 2]! - z);
          if (d < out[o + 3]!) expect((mask >>> i) & 1, `第 ${round} 轮第 ${i} 盏`).toBe(1);
        }
      }
    }
  });

  it('离得远的灯不在掩码里（真的省了：两盏隔得很远的灯，各自脚下只有自己）', () => {
    const out = new Float32Array(16 * POINT_LIGHT_FLOATS + 4);
    const cells = new Uint32Array(N * N);
    out.set([-20, 1, 0, 3], 0);
    out.set([20, 1, 0, 3], POINT_LIGHT_FLOATS);
    packLightGrid(out, 0, 2, 16 * POINT_LIGHT_FLOATS, cells);
    expect(maskAt(out, 16 * POINT_LIGHT_FLOATS, cells, -20, 0)).toBe(1);
    expect(maskAt(out, 16 * POINT_LIGHT_FLOATS, cells, 20, 0)).toBe(2);
    expect(maskAt(out, 16 * POINT_LIGHT_FLOATS, cells, 0, 0)).toBe(0);
    // 格子外面：哪盏都照不到
    expect(maskAt(out, 16 * POINT_LIGHT_FLOATS, cells, 100, 0)).toBe(0);
  });

  it('没有灯：掩码全 0；不分格（all）：每个像素都是全部的灯', () => {
    const out = new Float32Array(16 * POINT_LIGHT_FLOATS + 4);
    const cells = new Uint32Array(N * N).fill(9);
    packLightGrid(out, 0, 0, 16 * POINT_LIGHT_FLOATS, cells);
    expect(cells.every((c) => c === 0)).toBe(true);
    expect(maskAt(out, 16 * POINT_LIGHT_FLOATS, cells, 3, 4)).toBe(0);
    out.set([5, 1, 5, 2], 0);
    out.set([-5, 1, -5, 2], POINT_LIGHT_FLOATS);
    out.set([0, 1, 9, 2], 2 * POINT_LIGHT_FLOATS);
    packLightGrid(out, 0, 3, 16 * POINT_LIGHT_FLOATS, cells, true);
    for (const [x, z] of [[0, 0], [500, -500], [5, 5]] as const) expect(maskAt(out, 16 * POINT_LIGHT_FLOATS, cells, x, z)).toBe(0b111);
  });
});
