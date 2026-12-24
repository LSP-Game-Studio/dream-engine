// 渲染器创建选项和上传模型的几处接线（假的设备，不画）：排队编译、设备丢失、omit 填错的提示、uploadModel 的 outline / meshes、roundNormals
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshData, ModelData } from '@dream/format';
import type { GpuContext } from './gpu';
import { Material, omittedUses } from './mesh';
import type { Texture } from './mesh';
import { Renderer } from './renderer';
import type { MeshFeature, RendererOptions } from './settings';
import { MATERIAL_FLOATS } from './shaders';

/** 假设备：该有的方法都有，返回空壳。编管线记下先后、同时有几条；fail 可以让某条编不成 */
function fake(o: { fail?: (label: string, times: number) => Error | null } = {}) {
  const log = { order: [] as string[], busy: 0, most: 0, scopes: 0, buffers: [] as string[] };
  let lose: (info: { reason: string; message: string }) => void = () => undefined;
  const times = new Map<string, number>();
  const shell = (d: { label?: string } = {}) => ({ label: d.label ?? '', createView: () => ({}), destroy: () => undefined, getMappedRange: () => new ArrayBuffer(1 << 20), unmap: () => undefined, mapAsync: async () => undefined, getCompilationInfo: async () => ({ messages: [] }) });
  const pass = { setPipeline: () => undefined, setBindGroup: () => undefined, draw: () => undefined, dispatchWorkgroups: () => undefined, end: () => undefined };
  const compile = async (d: { label?: string }): Promise<{ label: string; getBindGroupLayout(): object }> => {
    const label = d.label ?? '';
    const n = (times.get(label) ?? 0) + 1;
    times.set(label, n);
    log.order.push(label);
    log.most = Math.max(log.most, ++log.busy);
    await Promise.resolve();
    await Promise.resolve();
    log.busy--;
    const e = o.fail?.(label, n);
    if (e) throw e;
    return { label, getBindGroupLayout: () => ({}) };
  };
  const device = {
    features: new Set<string>(),
    limits: {},
    lost: new Promise((r) => (lose = r)),
    addEventListener: () => undefined,
    queue: { writeBuffer: () => undefined, writeTexture: () => undefined, submit: () => undefined },
    createBuffer: (d: { label?: string }) => {
      log.buffers.push(d.label ?? '');
      return shell(d);
    },
    createTexture: (d: { label?: string; size: number[] }) => ({ ...shell(d), width: d.size[0], height: d.size[1] ?? 1, mipLevelCount: 1 }),
    createSampler: shell,
    createShaderModule: shell,
    createBindGroup: shell,
    createBindGroupLayout: shell,
    createPipelineLayout: shell,
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createCommandEncoder: () => ({ beginRenderPass: () => pass, beginComputePass: () => pass, copyTextureToBuffer: () => undefined, finish: () => ({}) }),
    createRenderPipelineAsync: compile,
    createComputePipelineAsync: compile,
    pushErrorScope: () => void log.scopes++,
    popErrorScope: async () => {
      log.scopes--;
      return null;
    },
  };
  const gpu = { device, format: 'bgra8unorm', canvas: { width: 1, height: 1 }, context: {}, adapter: {} } as unknown as GpuContext;
  return { gpu, log, device: device as unknown as GPUDevice, lose: (reason: string) => lose({ reason, message: '说明' }) };
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const triangle = (name: string): MeshData => ({
  name,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  submeshes: [{ start: 0, count: 3, material: 0 }],
  bounds: { min: [0, 0, 0], max: [1, 1, 0] },
});
const modelMaterial = (name: string, outline: boolean): ModelData['materials'][number] => ({ name, baseColor: [1, 1, 1, 1], alphaMode: 'opaque', alphaCutoff: 0.5, doubleSided: false, outline, outlineWidth: 1, unlit: false }) as ModelData['materials'][number];
const model = (): ModelData => ({ name: '箱子', source: {} as ModelData['source'], meshes: [triangle('箱盖'), triangle('箱身')], materials: [modelMaterial('木', true), modelMaterial('铁', false)], textures: [], clips: [] });

let errors: ReturnType<typeof vi.spyOn>;
let warns: ReturnType<typeof vi.spyOn>;
beforeAll(() => {
  // Node 里没有 WebGPU 的常量
  const flags = (...names: string[]): Record<string, number> => Object.fromEntries(names.map((n, i) => [n, 1 << i]));
  const g = globalThis as Record<string, unknown>;
  g.GPUBufferUsage ??= flags('MAP_READ', 'MAP_WRITE', 'COPY_SRC', 'COPY_DST', 'INDEX', 'VERTEX', 'UNIFORM', 'STORAGE', 'INDIRECT', 'QUERY_RESOLVE');
  g.GPUTextureUsage ??= flags('COPY_SRC', 'COPY_DST', 'TEXTURE_BINDING', 'STORAGE_BINDING', 'RENDER_ATTACHMENT');
  g.GPUMapMode ??= { READ: 1, WRITE: 2 };
  g.GPUShaderStage ??= flags('VERTEX', 'FRAGMENT', 'COMPUTE');
});
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());
const create = (f: ReturnType<typeof fake>, o: RendererOptions = {}): Promise<Renderer> => Renderer.create(f.gpu, o);

describe('排队编译接进渲染器', () => {
  it('compileJobs 1：固定的管线一条一条编，先后不变；不限时一起编', async () => {
    const one = fake();
    const r = await create(one, { compileJobs: 1 });
    const all = fake();
    await create(all, { compileJobs: Infinity });
    expect(one.log.most).toBe(1);
    expect(all.log.most).toBe(all.log.order.length);
    expect(all.log.order.length).toBeGreaterThan(10);
    expect(one.log.order).toEqual(all.log.order);
    expect([one.log.scopes, all.log.scopes]).toEqual([0, 0]);
    expect(r.stats.pendingPipelines).toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it('没轮到的也算在 pendingPipelines 里，ready() 等得到它们', async () => {
    const f = fake();
    const r = await create(f, { compileJobs: 1 });
    r.createMesh(triangle('块'), [r.createMaterial({ kind: 'pbr' })]);
    const made = r.warm();
    expect(made).toBeGreaterThan(2);
    expect(r.stats.pendingPipelines).toBe(made);
    await r.ready();
    expect(r.stats.pendingPipelines).toBe(0);
    expect(f.log.most).toBe(1);
  });

  it('云海的管线（渲染的、计算的）和网格的排同一条队；编不成的说清是哪一条', async () => {
    const f = fake();
    const r = await create(f, { compileJobs: 1 });
    r.clouds.enabled = true;
    r.createMesh(triangle('块'));
    r.warm();
    await r.ready();
    expect(f.log.order).toEqual(expect.arrayContaining(['cloud-noise', 'cloud-march', 'cloud-blend']));
    expect(f.log.most).toBe(1);
    const bad = await create(fake({ fail: (label) => (label === 'cloud-march' ? new Error('写错了') : null) }));
    bad.clouds.enabled = true;
    await expect(bad.ready()).rejects.toThrow('管线 cloud-march 创建失败：写错了');
  });

  it('断一次的那条重编成功，不报错；真编不成的报一次，说清是哪一条', async () => {
    const onError = vi.fn();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => (queueMicrotask(fn), 0)) as unknown as typeof setTimeout);
    const f = fake({ fail: (label, n) => (label === 'final' && n === 1 ? new Error('XPC_ERROR_CONNECTION_INTERRUPTED') : label === 'bar' ? new Error('写错了') : null) });
    await create(f, { compileJobs: 1, onError });
    expect(f.log.order.filter((l) => l === 'final')).toHaveLength(2);
    expect(onError.mock.calls).toEqual([['管线 bar 创建失败：写错了']]);
  });
});

describe('onLost', () => {
  it('没给：照旧走 onError', async () => {
    const f = fake();
    const onError = vi.fn();
    await create(f, { onError });
    f.lose('unknown');
    await flush();
    expect(onError.mock.calls).toEqual([['显卡设备丢失（unknown）：说明。请刷新页面。']]);
  });

  it('给了：交给它，不再叫 onError，控制台照样有一条', async () => {
    const f = fake();
    const onError = vi.fn();
    const onLost = vi.fn();
    const r = await create(f, { onError, onLost });
    f.lose('unknown');
    await flush();
    expect(onLost.mock.calls).toEqual([[{ reason: 'unknown', message: '说明' }]]);
    expect(onError).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(r.lastError).toContain('显卡设备丢失');
  });

  it('自己 destroy 的不叫 onLost，和没给时一样', async () => {
    const f = fake();
    const onError = vi.fn();
    const onLost = vi.fn();
    await create(f, { onError, onLost });
    f.lose('destroyed');
    await flush();
    expect(onLost).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('omit 填错的提示', () => {
  it('建材质、setPbr 用到时各报一次，同一样只报一次', async () => {
    const r = await create(fake(), { omit: ['sheen', 'hair', 'weather'] });
    r.createMaterial({ name: '石', kind: 'pbr', reflect: 1, subsurface: 0.5 });
    expect(warns).not.toHaveBeenCalled();
    const cloth = r.createMaterial({ name: '布', kind: 'pbr', sheen: 0.5 });
    r.createMaterial({ name: '绸', kind: 'pbr', sheen: 0.5 });
    expect(warns).toHaveBeenCalledTimes(1);
    expect(warns.mock.calls[0]![0]).toContain('材质 布 用了 sheen');
    cloth.setPbr({ hair: 1 });
    cloth.setPbr({ hair: 0.5 });
    expect(warns).toHaveBeenCalledTimes(2);
    expect(warns.mock.calls[1]![0]).toContain('用了 hair');
  });

  it('没有 omit 就不查', async () => {
    const r = await create(fake());
    r.createMaterial({ kind: 'pbr', sheen: 1, hair: 1, reflect: 1, subsurface: 1, detail: 'skin' });
    expect(warns).not.toHaveBeenCalled();
  });

  it('omittedUses：只认着色器里真会走到的那几段', () => {
    const all = new Set<MeshFeature>(['weather', 'layers', 'detail', 'sheen', 'hair', 'mirror', 'skin']);
    const data = (at: Record<number, number>): Float32Array => {
      const d = new Float32Array(MATERIAL_FLOATS);
      for (const [i, v] of Object.entries(at)) d[Number(i)] = v;
      return d;
    };
    const every = data({ 18: 1, 20: 1, 22: 1, 25: 2, 28: 1, 29: 1 });
    expect(omittedUses('pbr', every, all)).toEqual(['detail', 'sheen', 'hair', 'mirror', 'skin']);
    // pbr3：25 号是 macroNormal，不是细节纹理
    expect(omittedUses('pbr3', every, all)).toEqual(['layers', 'sheen', 'hair', 'mirror', 'skin']);
    expect(omittedUses('toon', every, all)).toEqual([]);
    expect(omittedUses('pbr', every, new Set())).toEqual([]);
    // 树叶（roundNormals）的透光不归 skin 管
    expect(omittedUses('pbr', data({ 24: 2, 28: 1 }), all)).toEqual([]);
    // 不受光的材质走不到那几段
    expect(omittedUses('pbr', data({ 10: 1, 20: 1 }), all)).toEqual([]);
  });
});

describe('uploadModel 的 outline / meshes', () => {
  it('不给：描边照材质自己写的，网格都建', async () => {
    const r = await create(fake());
    const m = await r.uploadModel(model());
    expect(m.materials.map((x) => x.outline)).toEqual([true, false]);
    expect(m.meshes.map((x) => x.name)).toEqual(['箱盖', '箱身']);
  });

  it('outline: false 全都不描边；meshes: false 不建网格也不建它们的缓冲，材质照建', async () => {
    const f = fake();
    const r = await create(f);
    const m = await r.uploadModel(model(), { outline: false, meshes: false });
    expect(m.materials.map((x) => x.outline)).toEqual([false, false]);
    expect(m.meshes).toEqual([]);
    expect(f.log.buffers.filter((b) => b.startsWith('箱'))).toEqual([]);
    expect(f.log.buffers).toContain('material 木');
  });
});

describe('MaterialOptions.roundNormals', () => {
  const white = { view: {} } as Texture;
  const bytes = (o: ConstructorParameters<typeof Material>[4]): number[] => [...new Material(fake().device, {} as GPUBindGroupLayout, {} as GPUSampler, white, o).data];

  it('没给、给 false：每个数都和原来一样，发流那一格还在', () => {
    const base = bytes({ kind: 'pbr', hairFlow: 'uv', roughness: 0.3 });
    expect(base[24]).toBe(1);
    expect(bytes({ kind: 'pbr', hairFlow: 'uv', roughness: 0.3, roundNormals: false })).toEqual(base);
  });

  it('给了只改那一格，和建完再 setPbr 一样', () => {
    const base = bytes({ kind: 'pbr' });
    expect(base[24]).toBe(0);
    const want = base.slice();
    want[24] = 2;
    expect(bytes({ kind: 'pbr', roundNormals: true })).toEqual(want);
    const later = new Material(fake().device, {} as GPUBindGroupLayout, {} as GPUSampler, white, { kind: 'pbr' });
    later.setPbr({ roundNormals: true });
    expect([...later.data]).toEqual(want);
  });

  it('pbr3、toon 不认：那一格在 pbr3 里是 detailFar', () => {
    expect(bytes({ kind: 'pbr3', detailFar: 0.25, roundNormals: true })[24]).toBe(0.25);
    expect(bytes({ kind: 'toon', roundNormals: true })).toEqual(bytes({ kind: 'toon' }));
  });
});

describe('几处共用的贴图（shareTextures）', () => {
  const data = (n: number, name = `图${n}`) => ({ name, mimeType: 'image/png' as const, bytes: new Uint8Array([n, 2, 3, 4]), srgb: true });
  /** 顶掉解码：每传一张给一个假的，记下拆了几回；fail 里的名字传不成 */
  const setup = async (share = true) => {
    const r = await create(fake(), { shareTextures: share }), sent: { name: string; gone: number }[] = [], fail = new Set<string>();
    (r as unknown as { makeTexture(d: { name: string }): Promise<Texture> }).makeTexture = async (d) => {
      await Promise.resolve();
      if (fail.has(d.name)) throw new Error('坏图');
      const one = { name: d.name, gone: 0 };
      sent.push(one);
      return { texture: { destroy: () => void one.gone++ }, view: {} } as unknown as Texture;
    };
    return { r, sent, fail };
  };
  it('两家要同样的内容：先不用的那家还掉，另一家的还在；都还了才拆，再要就重新传', async () => {
    const { r, sent } = await setup(), a = await r.createTexture(data(1, '甲')), b = await r.createTexture(data(1, '乙'));
    expect(a).toBe(b);
    r.releaseTexture(a);
    expect(sent.map((q) => q.gone)).toEqual([0]);
    const c = await r.createTexture(data(1));
    expect(c).toBe(b);
    r.releaseTexture(b);
    r.releaseTexture(c);
    expect(sent.map((q) => q.gone)).toEqual([1]);
    const d = await r.createTexture(data(1));
    expect(d).not.toBe(a);
    expect(sent.map((q) => q.gone)).toEqual([1, 0]);
  });
  it('没开共用：各是各的，还一次就拆', async () => {
    const { r, sent } = await setup(false), a = await r.createTexture(data(1)), b = await r.createTexture(data(1));
    r.releaseTexture(a);
    expect([a === b, sent.map((q) => q.gone)]).toEqual([false, [1, 0]]);
  });
  it('没传成的不记着，下回重来', async () => {
    const { r, fail } = await setup();
    fail.add('甲');
    await expect(r.createTexture(data(1, '甲'))).rejects.toThrow('坏图');
    await expect(r.createTexture(data(1, '乙'))).resolves.toBeTruthy();
  });
  it('还没到就不要了：到了再拆，占位的白图不动', async () => {
    const { r, sent, fail } = await setup(), white = vi.spyOn((r as unknown as { whiteTexture: Texture }).whiteTexture.texture, 'destroy');
    r.deferTextures = true;
    fail.add('坏');
    const a = await r.createTexture(data(1, '好')), b = await r.createTexture(data(2, '坏'));
    r.releaseTexture(a);
    r.releaseTexture(b);
    await r.texturesSettled();
    await flush();
    expect([sent, white.mock.calls.length]).toEqual([[{ name: '好', gone: 1 }], 0]);
  });
});
