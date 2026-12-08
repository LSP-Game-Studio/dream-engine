import { describe, expect, it } from 'vitest';
import { buildEnvMap, cubeDir, equirectEnv, packHalfRgba, skyEnv, studioEnv, toHalf } from './envmap';

describe('环境贴图', () => {
  it('六个面的中心正对六个轴', () => {
    expect([0, 1, 2, 3, 4, 5].map((f) => cubeDir(f, 0, 0).map((v) => v + 0))).toEqual([
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]);
  });

  it('相邻两个面在公共的棱上给出同一个方向', () => {
    // +X 面的右边（u = 1）是 −Z 的方向；−Z 面的左边（u = −1）是 +X 的方向：同一条棱
    const a = cubeDir(0, 1, 0.3);
    const b = cubeDir(5, -1, 0.3);
    expect(a).toEqual(b);
    // +Y 面的下边（v = 1）和 +Z 面的上边（v = −1）
    expect(cubeDir(2, 0.4, 1)).toEqual(cubeDir(4, 0.4, -1));
  });

  it('mip 链一直到 1×1，每一级是上一级的平均；常数环境每一级都是那个常数', () => {
    const env = buildEnvMap(8, () => [0.5, 1, 2]);
    expect(env.levels.map((l) => l[0]!.length / 3)).toEqual([64, 16, 4, 1]);
    for (const level of env.levels) for (const face of level) expect([face[0], face[1], face[2]]).toEqual([0.5, 1, 2]);
    const up = buildEnvMap(4, (_x, y) => [y > 0 ? 1 : 0, 0, 0]);
    // 最糊的一级：朝上的面全亮、朝下的面全黑、侧面一半
    const last = up.levels[up.levels.length - 1]!;
    expect([last[2]![0], last[3]![0]]).toEqual([1, 0]);
    expect(last[0]![0]).toBeCloseTo(0.5, 6);
  });

  it('边长不是 2 的幂时报错', () => {
    expect(() => buildEnvMap(6, () => [0, 0, 0])).toThrow();
  });

  it('室内环境：正对着灯是亮的，偏开就是墙的颜色，朝下是地板', () => {
    const env = studioEnv({ walls: [0.1, 0.1, 0.1], floor: [0, 0.2, 0], lamps: [{ dir: [0, 1, 0], color: [10, 10, 10], size: 20 }] });
    expect(env(0, 1, 0)[0]).toBeCloseTo(10.1, 5);
    expect(env(1, 0.2, 0)).toEqual([0.1, 0.1, 0.1]);
    expect(env(0, -1, 0)).toEqual([0, 0.2, 0]);
  });

  it('室外环境：天顶、地面、太阳', () => {
    const env = skyEnv({ zenith: [0.1, 0.2, 0.8], horizon: [0.6, 0.7, 0.9], ground: [0.2, 0.15, 0.1], sunDir: [0, 1, 1], sunColor: [20, 20, 20] });
    expect(env(0, 1, 0)[2]).toBeCloseTo(0.8, 2);
    env(0, -1, 0).forEach((v, i) => expect(v).toBeCloseTo([0.2, 0.15, 0.1][i]!, 6));
    expect(env(0, Math.SQRT1_2, Math.SQRT1_2)[0]).toBeGreaterThan(15);
  });

  it('全景图：图的正中对着 +Z，接近白的像素被抬成高光', () => {
    // 4×2 的图：全黑，只有正中偏右那一格是白的
    const px = new Uint8Array(4 * 2 * 4);
    px.set([255, 255, 255, 255], (0 * 4 + 2) * 4);
    const env = equirectEnv(px, 4, 2, { highlight: 6 });
    expect(env(0.3, 0.5, 0.8)[0]).toBeCloseTo(6, 5);
    expect(env(0, 0.5, -1)[0]).toBe(0);
  });

  it('半精度：常见的值、很小的值、超出范围夹到最大', () => {
    expect(toHalf(0)).toBe(0);
    expect(toHalf(1)).toBe(0x3c00);
    expect(toHalf(0.5)).toBe(0x3800);
    expect(toHalf(2)).toBe(0x4000);
    expect(toHalf(65504)).toBe(0x7bff);
    expect(toHalf(1e9)).toBe(0x7bff);
    expect(toHalf(-1)).toBe(0xbc00);
    expect(toHalf(1e-10)).toBe(0);
    // 尾数进位进到指数：1.99999 四舍五入到 2
    expect(toHalf(1.99999)).toBe(0x4000);
    expect(Array.from(packHalfRgba(new Float32Array([1, 0.5, -3])))).toEqual([0x3c00, 0x3800, 0, 0x3c00]);
  });
});
