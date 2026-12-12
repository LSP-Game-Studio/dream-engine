// 画质档（quality.ts）：设备分类、三档、覆盖、像素比、套到一个假渲染器上（只有画质档管的那几样）。
import { describe, expect, it } from 'vitest';
import {
  MIN_DYNAMIC_RATIO,
  PROFILES,
  applyQuality,
  createQuality,
  detectDevice,
  deviceClass,
  isInert,
  pickQuality,
  qualityBase,
  qualityOverrides,
  rendererOptionsFor,
  sceneRatio,
  type QualityRenderer,
} from './quality';

import type { Renderer } from './renderer';

// 类型检查：引擎的 Renderer 能直接交给 applyQuality / q.frame
export const rendererFitsQuality = (r: Renderer): QualityRenderer => r;

const phone = { coarse: true, cssWidth: 932, cssHeight: 430, dpr: 3 };
const tablet = { coarse: true, cssWidth: 1180, cssHeight: 820, dpr: 2 };
const desk = { coarse: false, cssWidth: 1600, cssHeight: 900, dpr: 1 };

/** 假渲染器：和 Renderer 一样夹 maxPixelRatio（0.25–4）；缺省值照引擎的缺省，游戏的基调另给 */
function fake(o: { bloom?: number; ao?: number; ssr?: number; volumetric?: number; vignette?: number; max?: number } = {}): QualityRenderer & { writes: number } {
  let mpr = o.max ?? 2;
  const r = {
    writes: 0,
    get maxPixelRatio() {
      return mpr;
    },
    set maxPixelRatio(v: number) {
      r.writes++;
      mpr = Math.min(4, Math.max(0.25, v));
    },
    shadow: { enabled: true, resolution: 2048, taps: 9 as 1 | 9 },
    bloom: { strength: o.bloom ?? 0.6 },
    post: { vignette: o.vignette ?? 0.32, ao: o.ao ?? 0.8, ssr: o.ssr ?? 0.5, volumetric: o.volumetric ?? 0.3 },
    outline: { mode: 'mixed' as const as 'none' | 'hull' | 'edge' | 'mixed' },
  };
  return r;
}

const win = (d: { coarse: boolean; cssWidth: number; cssHeight: number; dpr: number }) => ({
  matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' && d.coarse }),
  innerWidth: d.cssWidth,
  innerHeight: d.cssHeight,
  devicePixelRatio: d.dpr,
});

const params = (s: string) => new URLSearchParams(s);

describe('设备', () => {
  it('粗指针 + 短边 < 600 = 手机，粗指针 + 短边 ≥ 600 = 平板，其余桌面；读不到的当桌面', () => {
    expect(deviceClass(phone)).toBe('phone');
    expect(deviceClass({ ...phone, cssWidth: 430, cssHeight: 932 })).toBe('phone');
    expect(deviceClass(tablet)).toBe('tablet');
    expect(deviceClass({ ...tablet, cssHeight: 600 })).toBe('tablet');
    expect(deviceClass(desk)).toBe('desktop');
    expect(detectDevice(win(phone))).toEqual(phone);
    expect(deviceClass(detectDevice({}))).toBe('desktop');
    const throwing = { matchMedia: () => { throw new Error('x'); } };
    expect(detectDevice(throwing).coarse).toBe(false);
  });
});

describe('选档和覆盖', () => {
  it('按设备自动：手机 low、平板 mid、桌面 high', () => {
    expect(pickQuality(phone)).toMatchObject({ level: 'low', source: 'auto:phone', shadowSize: 1024, shadowTaps: 1, bloom: false, samples: 1, compactHdr: true });
    expect(pickQuality(tablet)).toMatchObject({ level: 'mid', source: 'auto:tablet' });
    expect(pickQuality(desk)).toMatchObject({ level: 'high', source: 'auto:desktop' });
  });

  it('地址参数：q、sr、rt、dr；认不得的当没给', () => {
    expect(qualityOverrides(params('q=low&sr=1.5&rt=full&dr=0'))).toEqual({ q: 'low', sr: 1.5, rt: 'full', dr: false });
    expect(qualityOverrides(params('q=auto&sr=abc&rt=x&dr=1'))).toEqual({});
    expect(pickQuality(phone, { q: 'high' }).level).toBe('high');
    expect(pickQuality(desk, qualityOverrides(params('q=low'))).source).toBe('q=low');
    const p = pickQuality(phone, qualityOverrides(params('sr=1.5&rt=full&dr=0')));
    expect(p).toMatchObject({ fixedSceneRatio: 1.5, dynamic: false, samples: 4, compactHdr: false, source: 'auto:phone sr=1.5 rt=full dr=0' });
    expect(sceneRatio(p, 932, 430, 3)).toBe(1.5);
    expect(pickQuality(phone, { sr: 99 }).fixedSceneRatio).toBe(4);
  });

  it('游戏可以改某一档（描边、动态分辨率……）', () => {
    const p = pickQuality(phone, {}, { low: { outline: 'none', post: { ao: 1 } } });
    expect(p.outline).toBe('none');
    expect(p.post).toEqual({ vignette: true, ao: 1, ssr: 0, volumetric: 0 });
    expect(PROFILES.low.post.ao).toBe(0);
  });

  it('建渲染器的选项：只给和引擎缺省不同的；high 给 {}', () => {
    expect(rendererOptionsFor(pickQuality(desk))).toEqual({});
    expect(rendererOptionsFor(pickQuality(phone))).toEqual({ samples: 1, compactHdr: true });
    expect(rendererOptionsFor(pickQuality(tablet))).toEqual({ samples: 1, compactHdr: true });
    expect(rendererOptionsFor(pickQuality(desk, { rt: 'compact' }))).toEqual({ samples: 1, compactHdr: true });
    expect(rendererOptionsFor(pickQuality(phone, { rt: 'full', sr: 1 }))).toEqual({ maxPixelRatio: 1 });
  });
});

describe('像素比', () => {
  it('手机 932 × 430、像素比 3、预算 0.6M → 约 1.22；桌面不封顶（到设备像素比和游戏的上限为止）', () => {
    const r = sceneRatio(pickQuality(phone), 932, 430, 3);
    expect(r).toBeCloseTo(Math.sqrt(0.6e6 / (932 * 430)), 9);
    expect(r).toBeCloseTo(1.22, 2);
    expect(Math.round(932 * r) * Math.round(430 * r)).toBeLessThanOrEqual(0.61e6);
    expect(sceneRatio(pickQuality(desk), 1600, 900, 1)).toBe(1);
    expect(sceneRatio(pickQuality(desk), 1600, 900, 3, 1, 2)).toBe(2);
    // 平板 1180 × 820、像素比 2、预算 1M → √(1M ÷ 967600) ≈ 1.017
    expect(sceneRatio(pickQuality(tablet), 1180, 820, 2)).toBeCloseTo(Math.sqrt(1e6 / (1180 * 820)), 9);
  });

  it('动态分辨率的比例乘上去，最低 MIN_DYNAMIC_RATIO；关了动态或固定像素比时不起作用', () => {
    const p = pickQuality(phone);
    const base = sceneRatio(p, 932, 430, 3);
    expect(sceneRatio(p, 932, 430, 3, 0.84)).toBeCloseTo(base * 0.84, 9);
    expect(sceneRatio(p, 932, 430, 3, 0.1)).toBe(MIN_DYNAMIC_RATIO);
    expect(sceneRatio(p, 932, 430, 3, 1.5)).toBe(base);
    expect(sceneRatio(pickQuality(phone, { dr: false }), 932, 430, 3, 0.5)).toBe(base);
    expect(sceneRatio(pickQuality(phone, { sr: 1.5 }), 932, 430, 3, 0.5)).toBe(1.5);
  });
});

describe('套到渲染器上', () => {
  it('桌面（high）什么都不写', () => {
    const r = fake();
    const before = JSON.stringify(r);
    expect(isInert(pickQuality(desk))).toBe(true);
    expect(applyQuality(r, pickQuality(desk), 1600, 900, { dpr: 1 })).toBeNull();
    expect(applyQuality(r, pickQuality(desk), 1600, 900, { dpr: 2 })).toBeNull();
    expect(JSON.stringify(r)).toBe(before);
    expect(r.writes).toBe(0);
    expect(qualityBase(r)).toBeNull();
  });

  it('低档：像素比、阴影、泛光、暗角、AO / SSR / 体积光；回到 high 全部还原，之后不再碰', () => {
    const r = fake();
    const ratio = applyQuality(r, pickQuality(phone), 932, 430, { dpr: 3 });
    expect(ratio).toBeCloseTo(1.2236, 3);
    expect(r).toMatchObject({ shadow: { enabled: true, resolution: 1024, taps: 1 }, bloom: { strength: 0 }, post: { vignette: 0.32, ao: 0, ssr: 0, volumetric: 0 }, outline: { mode: 'mixed' } });
    applyQuality(r, pickQuality(tablet), 1180, 820, { dpr: 2 });
    expect(r).toMatchObject({ shadow: { resolution: 1024, taps: 9 }, bloom: { strength: 0 }, post: { vignette: 0.32, ao: 0 } });
    expect(applyQuality(r, pickQuality(desk), 1600, 900, { dpr: 1 })).toBeNull();
    expect(r).toMatchObject({ maxPixelRatio: 2, shadow: { enabled: true, resolution: 2048, taps: 9 }, bloom: { strength: 0.6 }, post: { vignette: 0.32, ao: 0.8, ssr: 0.5, volumetric: 0.3 } });
    expect(qualityBase(r)).toBeNull();
  });

  it('游戏期间自己改的值（换场景设了新的 ao、调了泛光）当成新的基调，不拿记着的旧值盖掉', () => {
    const r = fake();
    const low = pickQuality(phone);
    applyQuality(r, low, 932, 430, { dpr: 3 });
    // 低档下游戏写了新的值：下一次套还是压掉，回到高档时还原成新的值
    r.post.ao = 1.2;
    r.bloom.strength = 0.9;
    r.shadow.resolution = 4096;
    applyQuality(r, low, 932, 430, { dpr: 3 });
    expect(r.post.ao).toBe(0);
    expect(r.bloom.strength).toBe(0);
    expect(r.shadow.resolution).toBe(1024);
    expect(qualityBase(r)).toMatchObject({ ao: 1.2, bloom: 0.9, shadowResolution: 4096 });
    applyQuality(r, pickQuality(desk), 1600, 900, { dpr: 1 });
    expect(r.post.ao).toBe(1.2);
    expect(r.bloom.strength).toBe(0.9);
    expect(r.shadow.resolution).toBe(4096);
    // 游戏关了阴影：低档不会替它打开
    const r2 = fake();
    applyQuality(r2, low, 932, 430, { dpr: 3 });
    r2.shadow.enabled = false;
    applyQuality(r2, low, 932, 430, { dpr: 3 });
    expect(r2.shadow.enabled).toBe(false);
  });

  it('中档的乘数是游戏的值 × 比例；档里的描边盖过游戏的，回去时还原', () => {
    const r = fake();
    const mid = pickQuality(tablet, {}, { mid: { post: { volumetric: 0.5 }, outline: 'hull' } });
    applyQuality(r, mid, 1180, 820, { dpr: 2 });
    expect(r.post.volumetric).toBeCloseTo(0.15, 9);
    expect(r.outline.mode).toBe('hull');
    applyQuality(r, pickQuality(desk), 1600, 900, { dpr: 1 });
    expect(r.outline.mode).toBe('mixed');
    expect(r.post.volumetric).toBe(0.3);
  });

  it('游戏的 maxPixelRatio 是上限：预算压不到它时写回游戏的值', () => {
    const r = fake({ max: 1 });
    // 平板 1180 × 820：预算给 1.017，游戏的 1 更小 → 写回 1
    applyQuality(r, pickQuality(tablet), 1180, 820, { dpr: 2 });
    expect(r.maxPixelRatio).toBe(1);
    // 动态分辨率降一档：1 × 0.84
    applyQuality(r, pickQuality(tablet), 1180, 820, { dpr: 2, scale: 0.84 });
    expect(r.maxPixelRatio).toBeCloseTo(0.84, 9);
  });
});

describe('createQuality', () => {
  it('桌面：建渲染器的选项是空的，frame 不写渲染器', () => {
    const q = createQuality(win(desk), params(''));
    expect(q.options).toEqual({});
    expect(q.profile.level).toBe('high');
    const r = fake();
    const before = JSON.stringify(r);
    for (let i = 0; i < 200; i++) expect(q.frame(r, 1600, 900, 40)).toBeNull();
    expect(JSON.stringify(r)).toBe(before);
    expect(r.writes).toBe(0);
    expect(q.label()).toBe('high auto:desktop · off');
  });

  it('手机：1 采样 + 紧凑 HDR；frame 按预算写像素比；动态分辨率按掉帧降', () => {
    const q = createQuality(win(phone), params(''));
    expect(q.options).toEqual({ samples: 1, compactHdr: true });
    const r = fake();
    expect(q.frame(r, 932, 430, 16.7)).toBeCloseTo(1.2236, 3);
    expect(q.label()).toBe('low auto:phone · 3D ×1.22');
    // 持续掉帧、显卡时间长：降
    for (let i = 0; i < 45 * 3; i++) q.frame(r, 932, 430, 33.3, 30, 2);
    expect(q.governor.scale).toBeCloseTo(0.84, 9);
    expect(r.maxPixelRatio).toBeCloseTo(1.2236 * 0.84, 3);
  });

  it('q=auto 在桌面不动；q=low 在桌面生效；use 换档会还原', () => {
    expect(createQuality(win(desk), params('q=auto')).options).toEqual({});
    const q = createQuality(win(desk), params('q=low'));
    expect(q.options).toEqual({ samples: 1, compactHdr: true });
    const r = fake();
    q.frame(r, 1600, 900);
    expect(r.bloom.strength).toBe(0);
    // 1600 × 900、像素比 1：预算 0.6M → √(0.6M ÷ 1.44M) ≈ 0.645
    expect(r.maxPixelRatio).toBeCloseTo(Math.sqrt(0.6e6 / 1.44e6), 9);
    q.use('high');
    expect(q.frame(r, 1600, 900)).toBeNull();
    expect(r).toMatchObject({ maxPixelRatio: 2, bloom: { strength: 0.6 }, post: { ao: 0.8 } });
  });

  it('rendered：没有 timestamp-query 时隔四帧量一次提交到画完的延迟，下一帧喂给动态分辨率', async () => {
    let clock = 0;
    const q = createQuality(win(phone), params(''), { now: () => clock, governor: { window: 4, downWindows: 1 } });
    let resolve: () => void = () => undefined;
    const r = Object.assign(fake(), {
      stats: { gpuSampleMs: null, gpuSamples: 0, cpuMs: 1 },
      device: { queue: { onSubmittedWorkDone: () => new Promise<void>((ok) => (resolve = ok)) } },
    });
    q.frame(r, 932, 430, 33.3);
    q.rendered(r);
    clock = 30;
    resolve();
    await Promise.resolve();
    for (let i = 0; i < 3; i++) q.frame(r, 932, 430, 33.3);
    expect(q.governor.gpu).toBe(30);
    expect(q.governor.scale).toBeCloseTo(0.84, 9);
  });
});
