// 薄料（材质的 sheer）：选项怎么落到 uniform、着色器里多了什么、缺省那一套一个字没多、每一遍画不画它。不碰显卡。
// 着色器编不编得过、叠起来好不好看，由陈列页 ?page=sheer 在浏览器里看
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BatchSet, type Kind } from './batches';
import type { Instance } from './instance';
import { InstanceList } from './instance-list';
import { Material, packSheer } from './mesh';
import type { MaterialOptions, Mesh, Texture } from './mesh';
import type { Pipelines } from './pipelines';
import { INSTANCE_FLOATS, MATERIAL_FLOATS, meshShader } from './shaders';
import { SHEER_BLEND_SHADER, SHEER_FNS, SHEER_SHADOW, SHEER_TARGETS, sheerCover, sheerPower } from './sheer';
import type { RenderStats } from './stats';

beforeAll(() => void vi.stubGlobal('GPUBufferUsage', { UNIFORM: 1, COPY_DST: 2 }));
afterAll(() => void vi.unstubAllGlobals());

const device = { createBuffer: () => ({}), createBindGroup: () => ({}), queue: { writeBuffer: () => undefined } } as unknown as GPUDevice;
const white = { view: {} } as unknown as Texture;
const make = (o: MaterialOptions): Material => new Material(device, {} as GPUBindGroupLayout, {} as GPUSampler, white, o);

describe('薄料的材质', () => {
  it('缺省关；打开时三个数有缺省值，给出格的夹回来，没给的不动', () => {
    expect(make({ kind: 'pbr' }).sheer).toBe(false);
    expect(make({ kind: 'pbr', sheer: false }).sheer).toBe(false);
    const m = make({ kind: 'pbr', sheer: true });
    expect(m.sheer).toBe(true);
    expect([...m.data.subarray(40, 44)]).toEqual([1, 0.5, 0.5, 0]);
    expect([...make({ kind: 'pbr', sheer: { glow: 0.25 } }).data.subarray(40, 43)]).toEqual([1, 0.25, 0.5]);
    m.setSheer({ grazing: 7, shadow: -1 });
    expect([...m.data.subarray(40, 43)]).toEqual([1, 0.5, 0]);
    expect([...packSheer(new Float32Array(MATERIAL_FLOATS), {})].every((v) => v === 0)).toBe(true);
  });

  it('只有 pbr 认它；镂空、贴花、外壳描边和它一起给时不管用；没开的材质 setSheer 什么都不改', () => {
    for (const kind of ['toon', 'pbr3', 'ground'] as const) expect(make({ kind, sheer: true } as MaterialOptions).sheer).toBe(false);
    const m = make({ kind: 'pbr', sheer: true, alphaMode: 'mask', decal: true, outline: true });
    expect([m.mask, m.decal, m.outline]).toEqual([false, false, false]);
    const plain = make({ kind: 'pbr' }), before = [...plain.data];
    plain.setSheer({ glow: 1 });
    expect([...plain.data]).toEqual(before);
  });
});

describe('薄料的式子', () => {
  it('遮住几成：正对着看就是给的数，越斜越密，不出 0..1；全透还是全透，不透还是不透；grazing 0 哪边看都一样', () => {
    for (const a of [0.1, 0.35, 0.8]) {
      expect(sheerCover(a, 1, 1)).toBeCloseTo(a, 6);
      let last = a;
      for (const c of [0.8, 0.5, 0.3, 0.16, 0.01]) {
        const h = sheerCover(a, c, 1);
        expect(h).toBeGreaterThanOrEqual(last - 1e-9);
        expect(h).toBeLessThanOrEqual(1);
        expect(sheerCover(a, -c, 1)).toBe(h); // 双面：背面看一样
        expect(sheerCover(a, c, 0)).toBeCloseTo(a, 6);
        last = h;
      }
    }
    expect(sheerCover(0, 0.2, 1)).toBe(0);
    expect(sheerCover(1, 0.2, 1)).toBe(1);
  });

  it('权重：近的总比远的重，几厘米就分得开；再远也收得住，几十层累加不冲出半精度', () => {
    let last = -Infinity;
    for (let x = -200; x <= 200; x += 0.05) {
      const p = sheerPower(x);
      expect(p).toBeGreaterThan(last);
      expect(Math.abs(p)).toBeLessThan(8);
      last = p;
    }
    expect(2 ** (sheerPower(0.05) - sheerPower(0))).toBeGreaterThan(2);
    // 颜色最多 32 × 权重 2^8 ÷ 近乎不透：一层的颜色加得进 65504
    expect(32 * 2 ** 8).toBeLessThan(65504 / 4);
  });

  it('几层的颜色和先后无关；一样的颜色叠多少层还是那个颜色；底下的透过来 = 各层透过来的乘积', () => {
    const layers = [{ c: 0.8, a: 0.3, x: 0.1 }, { c: 0.2, a: 0.5, x: -0.02 }, { c: 0.5, a: 0.4, x: -0.3 }];
    const over = (list: typeof layers, base: number): number => {
      let sum = 0, w = 0, through = 1;
      for (const l of list) {
        const k = l.a * 2 ** sheerPower(l.x);
        sum += l.c * k;
        w += k;
        through *= 1 - l.a;
      }
      return (sum / w) * (1 - through) + base * through;
    };
    const [a, b, c] = layers as [(typeof layers)[0], (typeof layers)[0], (typeof layers)[0]];
    for (const p of [[a, c, b], [b, a, c], [c, b, a]]) expect(over(p, 0.9)).toBeCloseTo(over(layers, 0.9), 12);
    expect(over(layers.map((l) => ({ ...l, c: 0.6 })), 0.6)).toBeCloseTo(0.6, 12);
  });
});

describe('薄料的着色器', () => {
  const sheer = meshShader({ pass: 'main', kind: 'pbr', skinned: true, mask: false, sheer: true, coverage: 'a2c' });

  it('打开时：颜色 × 权重累加，遮住几成写另一张，不写法线深度；双面、受灯、受雾', () => {
    expect(sheer).toContain(SHEER_FNS);
    expect(sheer).toContain('reveal: f32');
    expect(sheer).not.toContain('gbuf');
    expect(sheer).toContain('sheerLamps(');
    expect(sheer).toContain('fogAmount(in.worldPos)');
    expect(meshShader({ pass: 'shadow', kind: 'toon', skinned: true, mask: false, sheer: true })).toContain(SHEER_SHADOW);
  });

  it('没开时：主遍、阴影遍里一个字都没有', () => {
    for (const pass of ['main', 'shadow', 'outline', 'silhouette', 'ghost'] as const) {
      for (const kind of ['toon', 'pbr', 'pbr3', 'ground'] as const) {
        const src = meshShader({ pass, kind, skinned: false, mask: false });
        expect(src).toBe(meshShader({ pass, kind, skinned: false, mask: false, sheer: false }));
        expect(/sheerWeight|sheerCover|sheerLamps|weave = /.test(src)).toBe(false);
      }
    }
  });

  it('混合：累加那张加、另一张乘；盖上去时没有薄料的像素不碰', () => {
    expect(SHEER_TARGETS.map((t) => [t.blend!.color.srcFactor, t.blend!.color.dstFactor])).toEqual([['one', 'one'], ['zero', 'one-minus-src']]);
    expect(SHEER_BLEND_SHADER).toContain('if (through >= 0.999) { discard; }');
  });
});

describe('薄料的批次', () => {
  function stage(sheer: boolean, shadow = 0.5) {
    const asked: unknown[][] = [];
    const pipes = { formats: { samples: 4 }, meshPipeline: (...k: unknown[]) => (asked.push(k), { id: asked.length, pipeline: { of: k } }) } as unknown as Pipelines;
    const set = new BatchSet(pipes, { drawCalls: 0, triangles: 0 } as RenderStats, { mode: 'mixed' } as never), list = new InstanceList();
    const cloth = make({ kind: 'pbr', sheer: sheer ? { shadow } : false }), solid = make({ kind: 'pbr' });
    const spheres = new Float32Array(4 * 4), data = new Float32Array(4 * INSTANCE_FLOATS);
    // 四件：不透明的；薄的在 6 米（角色）、在 3 米（淡出中）；一件薄的藏着
    [solid, cloth, cloth, cloth].forEach((material, slot) => {
      const mesh = { id: slot, skinned: true, depth: null, parts: [{ start: slot * 10, count: 3, material }] } as unknown as Mesh;
      const t = { at: -1, slot, mesh, materials: [material], visible: slot < 3, castShadow: true, views: 0xff, late: slot === 1, mover: true, silhouette: false, silhouetteOver: false, ghost: null, fade: slot === 2 ? 0.5 : 1, dissolve: 0, plain: false, kind: null as unknown as Kind };
      t.kind = set.retainKind(mesh, undefined, false);
      spheres.set([0, 0, [9, 6, 3, 1][slot]!, 0.5], slot * 4);
      data[slot * INSTANCE_FLOATS + 26] = t.fade;
      list.add(t as unknown as Instance);
    });
    // 六个面只留一个近裁剪面（z ≥ 0），别的都装得下
    const cam = new Float32Array(24);
    for (let i = 0; i < 6; i++) cam.set(i === 4 ? [0, 0, 1, 0] : [0, 0, 0, 1e3], i * 4);
    let table = new Uint32Array(0);
    set.cull(list, spheres, data, cam, cam, 1, (n) => (table = new Uint32Array(n)));
    const drawn = (which: Parameters<BatchSet['drawBatches']>[1]): number[] => {
      const out: number[] = [];
      set.drawBatches({ setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, drawIndexed: (_: number, n: number, __: number, ___: number, first: number) => out.push(...table.subarray(first, first + n)) } as unknown as GPURenderPassEncoder, which);
      return out.sort();
    };
    return { set, drawn, asked };
  }

  it('只在自己那一遍里画一次（角色的、淡出中的都算），主遍的几列里没有；最近的那件多深给得对', () => {
    const w = stage(true);
    expect(w.drawn('sheer')).toEqual([1, 2]);
    expect([...w.drawn('main'), ...w.drawn('late'), ...w.drawn('fade'), ...w.drawn('top')]).toEqual([0]);
    expect(w.set.sheerDepth).toBe(3);
  });

  it('影子照投；shadow 给 0 时不投', () => {
    expect(stage(true).drawn('shadow')).toEqual([0, 1, 2]);
    expect(stage(true, 0).drawn('shadow')).toEqual([0]);
  });

  it('一件薄料都没有：那一遍是空的，也不要薄料的管线', () => {
    const w = stage(false);
    expect(w.drawn('sheer')).toEqual([]);
    expect(w.set.sheerDepth).toBe(-1);
    expect(w.asked.some((k) => k[8] === true)).toBe(false);
  });
});
