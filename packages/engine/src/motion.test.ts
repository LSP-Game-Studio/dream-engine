import { describe, expect, it } from 'vitest';
import { invert4, multiply4 } from './motion';
import { motionBackgroundShader, motionShader } from './shaders';

describe('运动矢量用的矩阵', () => {
  it('求逆再乘回去是单位阵', () => {
    // 一个透视乘视图的样子：有平移、有 w 行
    const m = new Float32Array([1.2, 0.1, 0, 0, -0.2, 1.7, 0.3, 0, 0.1, -0.4, -1.01, -1, 0.5, -1.2, 3.8, 4]);
    const inv = new Float32Array(16);
    expect(invert4(inv, m)).toBe(true);
    const out = new Float32Array(16);
    multiply4(out, m, inv);
    for (let i = 0; i < 16; i++) expect(out[i]).toBeCloseTo(i % 5 === 0 ? 1 : 0, 5);
  });
  it('不可逆的矩阵不动输出', () => {
    const out = new Float32Array(16).fill(7);
    expect(invert4(out, new Float32Array(16))).toBe(false);
    expect(out[0]).toBe(7);
  });
  it('相机没动时背景的重投影是单位阵', () => {
    const vp = new Float32Array([1.2, 0.1, 0, 0, -0.2, 1.7, 0.3, 0, 0.1, -0.4, -1.01, -1, 0.5, -1.2, 3.8, 4]);
    const inv = new Float32Array(16);
    invert4(inv, vp);
    const re = new Float32Array(16);
    multiply4(re, vp, inv);
    expect(re[12]).toBeCloseTo(0, 5);
    expect(re[0]).toBeCloseTo(1, 5);
  });
});

describe('运动矢量的着色器', () => {
  it('蒙皮的那一份读上一帧的骨骼，不蒙皮的不读', () => {
    expect(motionShader(true)).toContain('prevJoints[base + in.joints.x]');
    expect(motionShader(false)).not.toContain('prevJoints[base');
    expect(motionBackgroundShader()).toContain('motion.reproject');
  });
});
