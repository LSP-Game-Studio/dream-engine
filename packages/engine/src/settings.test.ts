// 渲染目标的格式怎么定（创建选项 + 设备能力）、每像素占多少字节。
import { describe, expect, it } from 'vitest';
import { COMPACT_HDR_FORMAT, HDR_FORMAT, defaultPost, pickTargetFormats, targetBytesPerPixel } from './settings';
import { defaultSkylight } from './skylight';
import { meshShader } from './shaders';

describe('pickTargetFormats', () => {
  it('什么都不给就是原来的那一套：4 采样、全 rgba16float', () => {
    const f = pickTargetFormats({}, true);
    expect(f).toEqual({ samples: 4, color: HDR_FORMAT, composite: HDR_FORMAT, gbuf: HDR_FORMAT });
    // 三张 4 采样的目标 (8 + 8 + 4) × 4 = 80，解析出来的颜色和 G 缓冲 16，合成结果 8
    expect(targetBytesPerPixel(f)).toBe(104);
  });

  it('1 采样：不另建多重采样的目标', () => {
    const f = pickTargetFormats({ samples: 1 }, true);
    expect(f.samples).toBe(1);
    expect(f.color).toBe(HDR_FORMAT);
    expect(targetBytesPerPixel(f)).toBe(8 + 8 + 4 + 8);
  });

  it('1 采样 + 紧凑格式：颜色和合成结果都是 rg11b10ufloat，每像素 20 字节', () => {
    const f = pickTargetFormats({ samples: 1, compactHdr: true }, true);
    expect(f).toEqual({ samples: 1, color: COMPACT_HDR_FORMAT, composite: COMPACT_HDR_FORMAT, gbuf: HDR_FORMAT });
    expect(targetBytesPerPixel(f)).toBe(20);
  });

  it('4 采样 + 紧凑格式：主遍的颜色留着 alpha 通道（alpha-to-coverage 要），只有合成结果和泛光换', () => {
    const f = pickTargetFormats({ samples: 4, compactHdr: true }, true);
    expect(f.color).toBe(HDR_FORMAT);
    expect(f.composite).toBe(COMPACT_HDR_FORMAT);
    expect(targetBytesPerPixel(f)).toBe(100);
  });

  it('设备不支持把 rg11b10ufloat 当渲染目标：退回 rgba16float', () => {
    expect(pickTargetFormats({ samples: 1, compactHdr: true }, false)).toEqual({ samples: 1, color: HDR_FORMAT, composite: HDR_FORMAT, gbuf: HDR_FORMAT });
  });

  it('采样数只认 1 和 4：别的数当 4', () => {
    expect(pickTargetFormats({ samples: 2 }, true).samples).toBe(4);
    expect(pickTargetFormats({ samples: 0 }, true).samples).toBe(4);
  });
});

describe('meshShader 的 coverage', () => {
  const passes = ['main', 'outline', 'silhouette', 'ghost'] as const;
  it('缺省（a2c）的着色器和不给这一项时逐字相同，里面没有按抖点丢像素的那一句', () => {
    for (const pass of passes) {
      const base = meshShader({ pass, kind: 'toon', skinned: false, mask: true });
      expect(meshShader({ pass, kind: 'toon', skinned: false, mask: true, coverage: 'a2c' })).toBe(base);
      expect(base).not.toContain('out.color.a <= ign(in.clip.xy)');
    }
  });

  it('discard：往主遍写颜色的每一种着色器都在写完 out.color 之后按抖点丢', () => {
    for (const pass of passes) {
      for (const kind of ['toon', 'ground', 'pbr'] as const) {
        const code = meshShader({ pass, kind, skinned: pass !== 'main', mask: false, coverage: 'discard' });
        const at = code.indexOf('if (out.color.a < (f32((cx ^ cy) * 2u + cy) + 0.5) * 0.25) { discard; }');
        expect(at, `${pass}:${kind}`).toBeGreaterThan(code.lastIndexOf('out.color = '));
      }
    }
  });

  it('discard 的外壳描边：溶解和淡出按抖点丢，线细到下限后的变淡留在 alpha 里交给混合', () => {
    const code = meshShader({ pass: 'outline', kind: 'toon', skinned: true, mask: false, coverage: 'discard' });
    expect(code).toContain('out.color = vec4f(c, cov.x);');
    expect(code.indexOf('out.color.a = in.fade;')).toBeGreaterThan(code.indexOf('{ discard; }'));
    expect(meshShader({ pass: 'outline', kind: 'toon', skinned: true, mask: false })).toContain('out.color = vec4f(c, cov.x * in.fade);');
  });

  it('omit：缺省逐字不变；填了的那几样条件写死成 false，不透明的主遍里一个 discard 都不剩', () => {
    const all = new Set(['weather', 'layers', 'detail', 'sheen', 'hair', 'mirror', 'skin'] as const);
    for (const kind of ['pbr', 'pbr3', 'splat'] as const) {
      const base = meshShader({ pass: 'main', kind, skinned: false, mask: false });
      expect(meshShader({ pass: 'main', kind, skinned: false, mask: false, omit: new Set() })).toBe(base);
      expect(base).toContain('frame.weather.x + frame.weather.y > 0.0');
      const lean = meshShader({ pass: 'main', kind, skinned: false, mask: false, omit: all });
      for (const gone of ['frame.weather.x + frame.weather.y > 0.0', 'if (material.params4.x', 'if (material.params4.z', 'if (mirror > 0.0)', 'material.params6.x > 0.0 && !leaf)']) expect(lean, `${kind} ${gone}`).not.toContain(gone);
      expect(lean.slice(lean.indexOf('fn fs(')).replace(/if \(false\) \{\n(?:    \/\/.*\n)?    let l[yp][\s\S]*?discard; \}\n  \}/, '')).not.toContain('discard');
    }
    // 树叶的透光是另一条路，不跟着皮肤那一样走
    expect(meshShader({ pass: 'main', kind: 'pbr', skinned: false, mask: true, omit: all })).toContain('let leaf = material.params5.x > 1.5');
  });

  it('阴影遍不受影响', () => {
    expect(meshShader({ pass: 'shadow', kind: 'toon', skinned: false, mask: true, coverage: 'discard' })).toBe(meshShader({ pass: 'shadow', kind: 'toon', skinned: false, mask: true }));
  });
});

describe('缺省画面不变', () => {
  it('遮蔽照旧乘在整个颜色上、接触阴影关着、天光和顶点遮蔽照旧相乘', () => {
    const p = defaultPost();
    expect(p.aoMode).toBe('full');
    expect(p.contact).toBe(0);
    expect(defaultSkylight()).toMatchObject({ overlap: 0, side: 1, lean: 0, mirror: 0 });
  });
});
