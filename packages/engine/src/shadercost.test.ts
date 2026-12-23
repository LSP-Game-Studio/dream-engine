// 着色器里"结果反正乘 0 的不算"的那几处（2026-12-02 性能）：写法在、缺省的设置和原来一样。
// 着色器真的编不编得过由浏览器里的端到端验（Node 里没有 WGSL 编译器）；这里只钉住结构，免得以后改着改着又变回无条件地算。
import { describe, expect, it } from 'vitest';
import { defaultShadow } from './settings';
import { FINAL_SHADER, meshShader } from './shaders';

/** 取出 from 开头到下一个顶层 "\n}\n" 的那一段 */
function block(src: string, from: string): string {
  const a = src.indexOf(from);
  expect(a, `找不到 ${from}`).toBeGreaterThanOrEqual(0);
  const b = src.indexOf('\n}\n', a);
  return src.slice(a, b);
}

describe('着色器：强度为 0 的不算', () => {
  const ground = meshShader({ pass: 'main', kind: 'ground', skinned: false, mask: false });
  const toon = meshShader({ pass: 'main', kind: 'toon', skinned: false, mask: false });

  it('地面的花纹：晕染、干笔、纸纹各按材质里的强度进分支，噪声都在分支里面', () => {
    const tone = block(ground, 'fn groundTone(uv: vec2f, px: f32, k: vec3f)');
    const wash = tone.indexOf('if (k.x != 0.0)');
    const dry = tone.indexOf('if (k.y != 0.0)');
    const grain = tone.indexOf('if (k.z != 0.0 && grainFade > 0.0)');
    expect(wash).toBeGreaterThan(0);
    expect(dry).toBeGreaterThan(wash);
    expect(grain).toBeGreaterThan(dry);
    // 第一处噪声在晕染的分支之后：分支外面没有无条件的噪声
    const firstNoise = Math.min(...['fbm2(', 'vnoise2('].map((f) => tone.indexOf(f)).filter((i) => i >= 0));
    expect(firstNoise).toBeGreaterThan(wash);
    // 两次 fbm2（晕染、干笔的那一片）、三次 vnoise2（干笔两层、纸纹）：没多没少
    expect(tone.split('fbm2(').length - 1).toBe(2);
    expect(tone.split('vnoise2(').length - 1).toBe(3);
    // 强度从材质的 params2.yzw 传进去
    expect(ground).toContain('let k = material.params2.yzw;');
    expect(ground.split('groundTone(').length - 1).toBe(4);
  });

  it('卡通明暗的笔触：平面上、或者基调里关了笔触时不算那两次三维噪声', () => {
    for (const src of [toon, ground]) {
      const at = src.indexOf('if (curved > 0.0 && frame.shadowParams.z != 0.0)');
      expect(at).toBeGreaterThan(0);
      const noise = src.indexOf('vnoise3(in.localPos * 9.0)');
      expect(noise).toBeGreaterThan(at);
      expect(src).toContain('var brush = 0.0;');
    }
  });

  it('受影面的阴影：核的半径来自帧 uniform（缺省 3 × 3），除数跟着核的大小', () => {
    // 取样在 shadowTaps 里（级联：一张图取一次，交界处两张各取一次）；只有一张时 shadowVisibility 只调它一次
    const sh = block(toon, 'fn shadowTaps(sp: ShadowPick)');
    const vis = block(toon, 'fn shadowVisibility(worldPos: vec3f, n: vec3f)');
    expect(vis.indexOf('var v = shadowTaps(sp);')).toBeGreaterThan(0);
    expect(vis.indexOf('if (sp.fade < 1.0)')).toBeGreaterThan(vis.indexOf('var v = shadowTaps(sp);'));
    expect(vis.split('shadowTaps(').length - 1).toBe(2);
    expect(defaultShadow().cascades).toBe(1);
    expect(sh).toContain('let r = i32(frame.hurtColor.w);');
    expect(sh).toContain('for (var y = -r; y <= r; y++)');
    expect(sh).toContain('let side = f32(2 * r + 1);');
    expect(sh).toContain('sum / (side * side)');
    expect(defaultShadow().taps).toBe(9);
  });

  it('PBR 的软影：缺省取 12 次；取 4 次的那一档在进循环之前就返回，点都落在单位圆里', () => {
    const disk = block(meshShader({ pass: 'main', kind: 'pbr', skinned: false, mask: false }), 'fn shadowDisk(sp: ShadowPick, fragPos: vec2f)');
    expect(defaultShadow().softTaps).toBe(12);
    const few = disk.slice(disk.indexOf('if (frame.ambientGround.w > 1.5)'), disk.indexOf('for (var i = 0; i < 12; i++)'));
    const pts = [...few.matchAll(/ax \* (-?[\d.]+) \+ ay \* (-?[\d.]+)/g)].map((m) => Math.hypot(Number(m[1]), Number(m[2])));
    expect(pts).toHaveLength(4);
    expect(Math.max(...pts)).toBeLessThan(1);
    expect(few).toContain('return sum * 0.25;');
    expect(few).not.toContain('cos(');
  });

  it('最终遍：泛光关着不取样，纸纹关着不算噪声', () => {
    expect(FINAL_SHADER).toContain('if (post.misc.y > 0.0) { c += textureSampleLevel(bloomTex');
    const paper = FINAL_SHADER.indexOf('if (post.misc.x != 0.0)');
    expect(paper).toBeGreaterThan(0);
    expect(FINAL_SHADER.indexOf('vnoise2(in.pos.xy')).toBeGreaterThan(paper);
    expect(FINAL_SHADER.split('textureSampleLevel(bloomTex').length - 1).toBe(1);
  });
});
