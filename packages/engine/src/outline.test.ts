import { describe, expect, it } from 'vitest';
import { edgeContourUniform, edgeInnerUniform, innerOpacity, lineAt, minWidthPx, outlineFarUniform, outlineScale, spanAt } from './outline';
import type { OutlineFarSettings } from './outline';
import { COMPOSITE_SHADER, meshShader } from './shaders';

const FAR: OutlineFarSettings = {
  refSpan: 11,
  falloff: 1,
  minWidth: 1,
  hullMinScale: 0.6,
  innerFadeStart: 0.9,
  innerFadeEnd: 0.55,
  normalOpacity: 1,
  depthOpacity: 1,
  contourDepth: 0.025,
  contourNormal: 0.95,
};
const OFF: OutlineFarSettings = { ...FAR, refSpan: 0 };
const FOV = (30 * Math.PI) / 180;

describe('outlineScale（描边的远近比例）', () => {
  it('视野不超过参考时是 1：近处线宽原样', () => {
    expect(outlineScale(11, 1, 5)).toBe(1);
    expect(outlineScale(11, 1, 11)).toBe(1);
  });

  it('拉远之后按 (参考 / 视野)^指数 变细；指数 1 时线在世界里等宽（视野翻倍，线宽减半）', () => {
    expect(outlineScale(11, 1, 22)).toBeCloseTo(0.5, 6);
    expect(outlineScale(11, 1, 44)).toBeCloseTo(0.25, 6);
    expect(outlineScale(11, 0.8, 22)).toBeCloseTo(Math.pow(0.5, 0.8), 6);
  });

  it('连续、单调：镜头一点点拉远，比例一点点变，没有跳变', () => {
    let prev = 1;
    for (let d = 5; d <= 80; d += 0.05) {
      const s = outlineScale(11, 0.8, spanAt(d, FOV));
      expect(s).toBeLessThanOrEqual(prev + 1e-12);
      expect(prev - s).toBeLessThan(0.01);
      prev = s;
    }
  });

  it('refSpan 为 0：不随远近变', () => {
    expect(outlineScale(0, 1, 1000)).toBe(1);
  });

  it('spanAt：30° 视场、20 米深处整幅画面高约 10.7 米', () => {
    expect(spanAt(20, FOV)).toBeCloseTo(10.718, 2);
  });
});

describe('最细线宽和像素比', () => {
  it('1 个物理像素换成渲染像素，至少 1 个渲染像素', () => {
    // 桌面 1 倍屏，按 1 倍渲染：1 渲染像素
    expect(minWidthPx(1, 900, 900, 1)).toBe(1);
    // 3 倍屏按 1.33 倍渲染（低档）：1 物理像素 = 0.44 渲染像素 → 夹到 1
    expect(minWidthPx(1, 523, 393, 3)).toBe(1);
    // 2 倍屏按 2 倍渲染、下限 2 物理像素：2 渲染像素
    expect(minWidthPx(2, 1800, 900, 2)).toBeCloseTo(2, 6);
    // 量不到 CSS 尺寸时按 1 渲染像素 = 1 物理像素
    expect(minWidthPx(1.5, 900, -1, 2)).toBeCloseTo(1.5, 6);
  });

  it('线宽按画面高度的比例给：换像素比 / 换画质档，线占画面的比例不变，只有下限按像素', () => {
    // 同一个画面，1 倍渲染（900 高）和 2 倍渲染（1800 高）：基准线宽 = 2.2 × 高 ÷ 1080
    const base1 = (2.2 * 900) / 1080;
    const base2 = (2.2 * 1800) / 1080;
    const s = outlineScale(11, 1, 18);
    const a = lineAt(base1, s, minWidthPx(1, 900, 900, 1));
    const b = lineAt(base2, s, minWidthPx(1, 1800, 900, 2));
    expect(a.width / 900).toBeCloseTo(b.width / 1800, 6);
    expect(a.opacity).toBe(1);
    expect(b.opacity).toBe(1);
  });
});

describe('lineAt（细到下限就停在下限，差的换成不透明度）', () => {
  it('下限以上原样', () => {
    expect(lineAt(2, 0.75, 1)).toEqual({ width: 1.5, opacity: 1 });
  });
  it('下限以下：宽度停在下限，不透明度 = 算出来的宽 ÷ 下限（墨量守恒）', () => {
    const l = lineAt(2, 0.25, 1);
    expect(l.width).toBe(1);
    expect(l.opacity).toBeCloseTo(0.5, 6);
  });
  it('在下限处连续', () => {
    const below = lineAt(2, 0.4999, 1);
    const above = lineAt(2, 0.5001, 1);
    expect(Math.abs(below.width * below.opacity - above.width * above.opacity)).toBeLessThan(1e-3);
  });
});

describe('内部线淡出', () => {
  it('比例在开始以上全不透明，淡没以下为 0，中间平滑', () => {
    expect(innerOpacity(FAR, 1)).toBe(1);
    expect(innerOpacity(FAR, 0.9)).toBe(1);
    expect(innerOpacity(FAR, 0.55)).toBe(0);
    expect(innerOpacity(FAR, 0.3)).toBe(0);
    const mid = innerOpacity(FAR, 0.725);
    expect(mid).toBeGreaterThan(0.4);
    expect(mid).toBeLessThan(0.6);
  });

  it('refSpan 为 0 时不淡（和原来逐像素相同）', () => {
    expect(innerOpacity(OFF, 0)).toBe(1);
    expect(edgeInnerUniform(OFF)).toEqual([1, 1, -1, -2]);
  });

  it('开始不大于淡没时夹开，不出 0 除', () => {
    const [, , start, end] = edgeInnerUniform({ ...FAR, innerFadeStart: 0.4, innerFadeEnd: 0.5 });
    expect(start).toBeGreaterThan(end);
  });
});

describe('uniform 打包', () => {
  it('outlineFar：关的时候是 [0, 1, 0, 1]——着色器里比例恒为 1、没有下限、外壳线比例不夹', () => {
    expect(outlineFarUniform(OFF, 900, 900, 1)).toEqual([0, 1, 0, 1]);
  });
  it('outlineFar：开的时候带参考视野、指数、渲染像素的下限、外壳线的最小比例', () => {
    expect(outlineFarUniform(FAR, 900, 900, 1)).toEqual([11, 1, 1, 0.6]);
  });
  it('edgeContour：负数和非数夹成 0（= 关）', () => {
    expect(edgeContourUniform(FAR)).toEqual([0.025, 0.95]);
    expect(edgeContourUniform({ ...FAR, contourDepth: -1, contourNormal: Number.NaN })).toEqual([0, 0]);
  });
});

describe('着色器里用的是同一套', () => {
  it('合成遍和外壳遍都调 outlineScale，合成遍读 edgeInner / edgeContour', () => {
    expect(COMPOSITE_SHADER).toContain('outlineScale(');
    expect(COMPOSITE_SHADER).toContain('post.edgeInner');
    expect(COMPOSITE_SHADER).toContain('post.edgeContour');
    const hull = meshShader({ pass: 'outline', kind: 'toon', skinned: true, mask: false });
    expect(hull).toContain('outlineScale(');
    expect(hull).toContain('frame.outlineFar');
  });
});
