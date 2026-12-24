// 天气（renderer.weather）：结构上钉住三件事——蒙皮的人不积雪也不查遮挡；没有天气时整段不算；粒子里只有从天上落的才查遮挡
import { describe, expect, it } from 'vitest';
import { FRAME, FRAME_FLOATS, POINT_SHADOW_MAX, PARTICLE_SHADER, meshShader } from './shaders';
import { fitShadow } from './shadow';

const main = (skinned: boolean, mask = false): string => meshShader({ pass: 'main', kind: 'pbr', skinned, mask });

describe('天气', () => {
  it('不蒙皮的 PBR 材质才有积雪、淋湿那一段，而且包在开关里', () => {
    const still = main(false);
    const at = still.indexOf('if (frame.weather.x + frame.weather.y > 0.0)');
    expect(at).toBeGreaterThan(0);
    expect(still.indexOf('skyOpen(in.worldPos')).toBeGreaterThan(at);
    expect(main(true)).not.toContain('skyOpen(in.worldPos');
    expect(main(false, true)).toContain('let card = 0.5;');
  });

  it('粒子：只有标了 fromSky 的查天空遮挡图', () => {
    expect(PARTICLE_SHADER).toContain('if (in.params.y > 7.0) { a *= skyOpen(in.worldPos); }');
  });

  it('帧 uniform 放得下遮挡图的矩阵和天气', () => {
    expect(FRAME.weather).toBe(FRAME.skyMat + 16);
    expect(FRAME.skylight).toBe(FRAME.weather + 4);
    expect(FRAME.skylight + 12).toBe(FRAME.fxInfo);
    expect(FRAME.fxInfo + 4).toBe(FRAME.pointShadowInfo);
    expect(FRAME.pointShadow + 4 * POINT_SHADOW_MAX).toBe(FRAME.skyShape);
    expect(FRAME.skyShape + 4).toBe(FRAME.wet);
    expect(FRAME.wet + 4).toBe(FRAME.haze);
    expect(FRAME.haze + 12).toBe(FRAME_FLOATS);
  });

  it('遮挡图正着往下看：高的东西深度小（挡在前面），框外的不算', () => {
    const fit = fitShadow({
      invViewProj: new Float32Array(16), cameraPos: [10, 2, -5], lightDir: [0, 1, 0], resolution: 1024, maxDistance: 1, casterHeight: 0, backExtend: 120,
      bounds: { min: [-38, -22, -53], max: [58, 26, 43] },
    });
    const at = (x: number, y: number, z: number): [number, number, number] => {
      const m = fit.shadowMat;
      return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
    };
    const roof = at(10, 6, -5), floor = at(10, 0, -5);
    expect(roof[2]).toBeLessThan(floor[2]);
    expect(roof[0]).toBeCloseTo(floor[0], 5);
    expect(floor[0]).toBeGreaterThan(0.4);
    expect(floor[0]).toBeLessThan(0.6);
    expect(at(300, 0, -5)[0] < 0 || at(300, 0, -5)[0] > 1).toBe(true);
  });
});

describe('潮气', () => {
  it('雨后的积水（pools 缺省 0 不走）：只在三面贴图、给了 dampPools 的料上积，蒙皮的、抠洞的没有', () => {
    expect(main(false)).toContain('frame.wet.y > 0.0 && dampK > 0.02');
    expect(main(true)).not.toContain('frame.wet.y');
    expect(main(false, true)).not.toContain('frame.wet.y');
  });
  it('包在开关里（damp 缺省 0 不走），只有不蒙皮、不抠洞的 PBR 才有', () => {
    expect(main(false)).toContain('if (frame.wet.x > 0.0)');
    expect(main(true)).not.toContain('frame.wet.x');
    expect(main(false, true)).not.toContain('frame.wet.x');
  });
});
