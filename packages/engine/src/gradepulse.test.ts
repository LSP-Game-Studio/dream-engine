import { describe, expect, it } from 'vitest';
import { GRADE_TUNING, GradePulse, gradeEnvelope } from './gradepulse';

describe('调色脉冲（GradePulse）', () => {
  it('没有脉冲：倍数是 1、暗角不加', () => {
    const g = new GradePulse();
    expect([g.exposure, g.saturation, g.vignette]).toEqual([1, 1, 0]);
    g.update(0.1);
    expect([g.exposure, g.saturation, g.vignette]).toEqual([1, 1, 0]);
  });

  it('失色：很快降到三成，再先快后慢地回来，到寿命就没了', () => {
    const g = new GradePulse();
    g.pulse({ kind: 'drain', life: 0.4 });
    expect(g.saturation).toBe(1);
    g.update(GRADE_TUNING.attack);
    expect(g.saturation).toBeCloseTo(GRADE_TUNING.drainSaturation);
    expect(g.exposure).toBe(1);
    g.update(0.2);
    expect(g.saturation).toBeGreaterThan(GRADE_TUNING.drainSaturation);
    expect(g.saturation).toBeLessThan(1);
    g.update(0.3);
    expect(g.saturation).toBe(1);
    expect(g.count).toBe(0);
  });

  it('提亮一出现就在最亮；压暗同时降曝光、加暗角，强度按比例', () => {
    const g = new GradePulse();
    g.pulse({ kind: 'flash', life: 0.2 });
    expect(g.exposure).toBeCloseTo(1 + GRADE_TUNING.flashExposure);
    g.update(0.1);
    expect(g.exposure).toBeCloseTo(1 + GRADE_TUNING.flashExposure * 0.25);
    g.clear();
    g.pulse({ kind: 'dim', life: 1, strength: 0.5 });
    g.update(GRADE_TUNING.attack);
    expect(g.exposure).toBeCloseTo(1 + (GRADE_TUNING.dimExposure - 1) * 0.5);
    expect(g.vignette).toBeCloseTo(GRADE_TUNING.dimVignette * 0.5);
  });

  it('同时只有此刻最强的那个起作用；整体强度为 0 就是关；寿命、强度不对的不收', () => {
    const g = new GradePulse();
    g.pulse({ kind: 'drain', life: 1, strength: 0.4 });
    g.pulse({ kind: 'flash', life: 1, strength: 1 });
    expect(g.exposure).toBeGreaterThan(1);
    expect(g.saturation).toBe(1);
    g.scale = 0;
    g.update(0.01);
    expect([g.exposure, g.saturation, g.vignette]).toEqual([1, 1, 0]);
    g.scale = 1;
    g.pulse({ kind: 'drain', life: 0, strength: 1 });
    g.pulse({ kind: 'drain', life: 1, strength: 0 });
    expect(g.count).toBe(2);
    expect(gradeEnvelope('drain', 2, 1)).toBe(0);
  });
});
