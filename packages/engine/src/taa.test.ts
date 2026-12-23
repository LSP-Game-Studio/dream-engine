import { describe, expect, it } from 'vitest';
import { applyQuality, isInert, pickQuality, qualityOverrides } from './quality';
import type { QualityTarget } from './quality';
import { TAA_OUT_SHADER, TAA_SHADER, moversShader } from './shaders';
import { defaultTaa, jitterLength, offsetProjection, taaJitter } from './taa';

const phone = { coarse: true, cssWidth: 924, cssHeight: 412, dpr: 2.6 };
const desktop = { coarse: false, cssWidth: 1920, cssHeight: 1080, dpr: 1 };

describe('时间抗锯齿', () => {
  it('缺省关', () => {
    expect(defaultTaa().enabled).toBe(false);
    expect(isInert(pickQuality(desktop))).toBe(true);
  });

  it('错位落在一个像素里、一轮平均下来不偏、放大时一轮更长', () => {
    for (const up of [1, 1.5, 2]) {
      const n = jitterLength(up);
      let x = 0;
      let y = 0;
      const seen = new Set<string>();
      for (let i = 0; i < n; i++) {
        const j = taaJitter(i, up);
        expect(Math.abs(j[0])).toBeLessThanOrEqual(0.5);
        expect(Math.abs(j[1])).toBeLessThanOrEqual(0.5);
        x += j[0] / n;
        y += j[1] / n;
        seen.add(j.join());
      }
      expect(seen.size).toBe(n);
      expect(Math.abs(x)).toBeLessThan(0.08);
      expect(Math.abs(y)).toBeLessThan(0.08);
      expect(taaJitter(n, up)).toEqual(taaJitter(0, up));
    }
    expect(jitterLength(2)).toBeGreaterThan(jitterLength(1));
  });

  it('错开的投影：画面上正好平移那么多像素，深度不变', () => {
    // 随手一个带透视的矩阵（列主序）
    const m = new Float32Array([1.2, 0.1, 0.2, 0.3, -0.2, 1.7, 0.1, -0.4, 0.3, 0.2, 0.9, -0.8, 0.5, -0.3, 0.6, 4]);
    const n = new Float32Array(20);
    n.set(m, 4);
    offsetProjection(n, 4, 0.25, -0.4, 800, 450);
    const at = (q: Float32Array, o: number, p: number[]): number[] => {
      const c = [0, 1, 2, 3].map((r) => q[o + r]! * p[0]! + q[o + 4 + r]! * p[1]! + q[o + 8 + r]! * p[2]! + q[o + 12 + r]!);
      return [((c[0]! / c[3]!) * 0.5 + 0.5) * 800, (0.5 - (c[1]! / c[3]!) * 0.5) * 450, c[2]! / c[3]!];
    };
    for (const p of [[0, 0, 0], [1, -0.5, 0.3], [-0.7, 0.8, -1.2]]) {
      const a = at(m, 0, p);
      const b = at(n, 4, p);
      expect(b[0]! - a[0]!).toBeCloseTo(0.25, 2);
      expect(b[1]! - a[1]!).toBeCloseTo(-0.4, 2);
      expect(b[2]!).toBeCloseTo(a[2]!, 5);
    }
  });

  it('动了的东西的着色器：从运动矢量那份改出来的几处都改到了', () => {
    for (const skinned of [false, true]) {
      const code = moversShader(skinned);
      expect(code).toContain('raster: mat4x4f');
      expect(code).toContain('out.clip = motion.raster *');
      expect(code).toContain('out.now = motion.viewProj *');
      expect(code).toContain('in.clip.w');
      expect(code.includes('all(p[0] == q[0])')).toBe(!skinned);
    }
    expect(TAA_SHADER).toContain('fn fs');
    expect(TAA_OUT_SHADER).toContain('fn fs');
  });

  it('画质档：只有游戏或地址参数给了才开，换回高档还原', () => {
    const r: QualityTarget = {
      maxPixelRatio: 2,
      shadow: { enabled: true, resolution: 2048, taps: 9 },
      bloom: { strength: 1 },
      post: { vignette: 1, ao: 1, ssr: 1, volumetric: 1 },
      outline: { mode: 'none' },
      taa: defaultTaa(),
    };
    applyQuality(r, pickQuality(phone), 924, 412, { dpr: 2.6 });
    expect(r.taa!.enabled).toBe(false);
    applyQuality(r, pickQuality(phone, {}, { low: { taa: 1.4 } }), 924, 412, { dpr: 2.6 });
    expect(r.taa).toMatchObject({ enabled: true, upscale: 1.4 });
    applyQuality(r, pickQuality(desktop), 1920, 1080, { dpr: 1 });
    expect(r.taa!.enabled).toBe(false);
    const p = new URLSearchParams('taa=1.5');
    expect(pickQuality(desktop, qualityOverrides(p)).taa).toBe(1.5);
    expect(isInert(pickQuality(desktop, qualityOverrides(p)))).toBe(false);
    expect(pickQuality(phone, qualityOverrides(new URLSearchParams('taa=0')), { low: { taa: 1.4 } }).taa).toBe(0);
  });
});
