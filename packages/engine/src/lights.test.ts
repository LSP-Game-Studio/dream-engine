import { describe, expect, it } from 'vitest';
import { PointLightSystem } from './lights';
import { FRAME, FRAME_FLOATS, MAX_POINT_LIGHTS, POINT_LIGHT_FLOATS } from './shaders';

const WARM: [number, number, number] = [1, 0.5, 0.25];

describe('PointLightSystem', () => {
  it('帧 uniform 里留的位置正好放得下上限那么多盏灯', () => {
    expect(FRAME.lights + MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS).toBe(FRAME_FLOATS);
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
