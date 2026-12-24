import { describe, expect, it } from 'vitest';
import { FAR_FLOATS, FAR_STRUCT, packFar } from './farsurface';
import { meshShader, type MeshKind, type MeshPass } from './shaders';

const main = (kind: MeshKind, pass: MeshPass = 'main'): string => meshShader({ pass, kind, skinned: false, mask: false });

describe('石头远看的那一层（MaterialOptions.far）', () => {
  it('没给的材质一条指令、一个绑定都不多：远层的东西只在 pbr3far 里', () => {
    for (const kind of ['toon', 'ground', 'pbr', 'pbr3', 'splat'] as const) {
      const src = main(kind);
      for (const w of ['farBaseA', 'farPlane', '@binding(11)', 'far.scale']) expect(src, `${kind} 里有 ${w}`).not.toContain(w);
    }
    expect(main('pbr3far')).toContain('farPlane(second');
  });

  it('远层照旧带着 pbr3 的那几样：分层、天气、苔；自己的取样代替原来的三向投影', () => {
    const src = main('pbr3far');
    for (const w of ['if (ln < in.uvAo.x || ln >= in.uvAo.y) { discard; }', 'snowK', 'material.params7.z > 0.0']) expect(src).toContain(w);
    expect(src).not.toContain('textureSample(baseTex, baseSampler, uvx)');
    // 循环、分支里一律显式给梯度或级数：隐式导数在不统一的控制流里不许用
    const loop = src.slice(src.indexOf('fn farSheet'), src.indexOf('fn facePlane'));
    expect(loop).not.toMatch(/textureSample\(/);
  });

  it('绑定从 5 到 11，不重号；片元里的贴图连同帧那一组不到规范保底的 16 张', () => {
    const nums = [...FAR_STRUCT.matchAll(/@group\(1\) @binding\((\d+)\)/g)].map((m) => +m[1]!);
    expect(nums).toEqual([5, 6, 7, 8, 9, 10, 11]);
    const src = main('pbr3far');
    expect([...src.matchAll(/^@group\(\d\) @binding\(\d+\) var \w+: texture_/gm)].length).toBeLessThanOrEqual(16);
  });

  it('参数：排得下、缺省值、越界的夹住；没有第二张时它占 0 成', () => {
    const d = packFar({ metres: 200 });
    expect(d.length).toBe(FAR_FLOATS);
    expect(FAR_FLOATS * 4 % 16).toBe(0);
    expect(d[0]).toBeCloseTo(1 / 200);
    expect(d[1]).toBeCloseTo(1 / 200);
    expect(d[8]).toBe(0);
    // 颜色的几样缺省都不上
    expect([d[15], d[19], d[23], d[27]]).toEqual([0, 0, 0, 0]);
    // 淡完的距离总比开始淡的大：着色器里要拿它俩的比取对数
    const e = packFar({ metres: 100, blend: [0.2, 0.1], cavity: 3 });
    expect(e[5]!).toBeGreaterThan(e[4]!);
    expect(e[7]).toBe(1);
  });

  it('起伏、沟、迎风面：缺省上下起伏全留、迎风面不上；方向归一，量夹在 0..1', () => {
    const d = packFar({ metres: 200 });
    expect(d[31]).toBe(1);
    expect([d[32], d[33], d[34], d[35]]).toEqual([1, 0, 0, 0.5]);
    const e = packFar({ metres: 200, grain: 0.25, groove: 4, bleach: [-3, 4, 2] });
    expect(e[31]).toBeCloseTo(0.25);
    expect(e[32]).toBeCloseTo(-0.6);
    expect(e[33]).toBeCloseTo(0.8);
    expect([e[34], e[35]]).toEqual([1, 1]);
    // 没有方向也不出 NaN
    expect([...packFar({ metres: 200, bleach: [0, 0, 1] })].every(Number.isFinite)).toBe(true);
    const src = main('pbr3far');
    for (const w of ['slope.y *= far.straw.w', 'far.lie.w', 'if (far.lie.z > 0.0)']) expect(src).toContain(w);
  });
});
