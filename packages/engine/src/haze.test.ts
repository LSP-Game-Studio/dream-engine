// 空气透视（renderer.haze）：缺省是关的，关着时一个数也不改；网格、水、云海用的是同一段
import { describe, expect, it } from 'vitest';
import { defaultHaze } from './settings';
import { HAZE, WATER_SHADER, meshShader } from './shaders';

describe('空气透视', () => {
  it('缺省不开；关着、没有环境贴图时原样还回去', () => {
    expect(defaultHaze().amount).toBe(0);
    const body = HAZE.slice(HAZE.indexOf('fn hazed('));
    expect(body.indexOf('return c;')).toBeGreaterThan(0);
    expect(body.indexOf('return c;')).toBeLessThan(body.indexOf('hazeKeep('));
    expect(body).toContain('frame.lightInfo.y < 0.5');
  });
  it('不透明的网格和水面都接上了，写深度的、投影子的不带', () => {
    const main = meshShader({ pass: 'main', kind: 'pbr', skinned: false, mask: false });
    expect(main).toContain('fn hazed(');
    expect(main.split('hazed(').length).toBeGreaterThan(2);
    expect(WATER_SHADER.split('hazeKeep(').length).toBeGreaterThan(3);
    expect(meshShader({ pass: 'shadow', kind: 'pbr', skinned: false, mask: false })).not.toContain('fn hazed(');
  });
});
