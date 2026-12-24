// 画质档：让手机和平板上的 3D 场景降到显卡撑得住的程度。界面层不受这里管（它按画布、按设备像素画）。
// 纯逻辑：不 import 渲染器，不用 DOM 和 GPU 的类型；窗口、地址参数、渲染器都按形状传进来（Renderer 满足 QualityRenderer），
// 所以能在 Node 里单测。动态分辨率的判断在 governor.ts。
//
// 设备（detectDevice / deviceClass）：
//   desktop  主要的指针不是粗的（matchMedia('(pointer: coarse)') 不成立，或者读不到）
//   phone    粗指针，视口的短边 < 600 CSS 像素
//   tablet   粗指针，视口的短边 ≥ 600 CSS 像素
//   自动选档：phone → low，tablet → mid，desktop → high
//
// 三档（PROFILES）。档里的数都是"上限"或"乘数"，只往下压游戏自己设的值，从不往上抬：
//              像素预算   像素比上限  阴影图边长  阴影取样  泛光   暗角  AO  SSR  体积光  主遍采样  紧凑 HDR  动态分辨率
//   high       不封顶     不封顶      游戏的      游戏的    游戏的  游戏的  ×1  ×1   ×1      4（缺省）  否         否
//   mid        1.0M       2           ≤ 1024      ≤ 3 × 3   关     游戏的  ×0  ×0   ×0      1          是         是
//   low        0.6M       2           ≤ 1024      1 次      关     关      ×0  ×0   ×0      1          是         是
//   high 什么都不动：桌面自动选到 high 时，建渲染器的选项是空的、applyQuality 一次也不写渲染器，画面和不用画质档时逐像素相同。
//   AO（10 次取样）、SSR（28 步光线步进）、体积光（16 步）都是合成遍里每个像素的固定开销，强度 > 0 时才跑；
//   乘数只有 0 和 1 有意义（强度小一点开销不变），中档也全关：平板的像素预算更大，这几样的开销跟着像素数涨。
//
// 3D 的像素比（sceneRatio）：sr 给了用它；否则 min(设备像素比, 游戏的 maxPixelRatio, 档的上限, √(预算 ÷ CSS 像素数))，
//   最低 0.5（游戏自己设得更低就按游戏的）。例：932 × 430 CSS 像素、设备像素比 3、预算 0.6M → √(0.6M ÷ 400760) ≈ 1.22。
//   动态分辨率的比例（0–1）再乘上去，最低 MIN_DYNAMIC_RATIO（再低字和线都糊了，宁可掉帧）。
//
// 地址参数式的覆盖（qualityOverrides 从 URLSearchParams 之类的东西里读；引擎自己不读 location）：
//   q=low|mid|high（auto 或不给 = 按设备）· sr=<像素比>（固定 3D 像素比，同时关掉动态分辨率）·
//   rt=compact|full（硬切渲染目标：compact = 1 采样 + 紧凑 HDR，full = 4 采样 + rgba16float）· dr=0（不做动态分辨率）·
//   taa=<放大倍数>（开时间抗锯齿，1 = 不放大）| taa=0（关）
//
// 创建时和运行时两部分：
//   rendererOptionsFor(p)  samples / compactHdr / maxPixelRatio，展开进 Renderer.create 的选项；只给和引擎缺省不同的，high 给 {}。
//                          这两样创建之后不能改（管线跟着它编），之后换档也不变
//   applyQuality(r, p, …)  像素比、阴影（开关 / 边长 / 取样）、泛光、暗角、AO、SSR、体积光、描边、时间抗锯齿（档里给了才动）。只动这几样。
//
// applyQuality 怎么记住游戏自己的值（"基调"）：每个渲染器记两份——游戏的值（base）和上一次写进去的值（wrote）。
//   每次套之前先读渲染器：哪一项和上一次写进去的不一样，就是游戏这期间自己改过（换场景设了新的 ao、调了泛光），
//   把它当成游戏的新值；然后按档算出要写的值写进去（读回来记成 wrote：渲染器会夹取值）。档回到 high 时写回游戏的值，
//   然后忘掉这个渲染器（之后不再碰它）。所以每帧调、窗口变了调、换档调都安全，也不会拿记着的旧值盖掉游戏刚写的新值。
//   测不出来的一种：游戏写的新值恰好等于画质档写进去的值（低档把泛光写成 0，游戏这时也设 0）——这时用 qualityBase(r)
//   直接改记着的游戏的值。
//
// 手机、平板上开时间抗锯齿的参考数（一个动作游戏用的，不是缺省；自己的场景要自己量）。用 createQuality 的 profiles 给：
//   low   安卓手机 { scenePixelBudget: 0.45e6, taa: 1.4 }（在 Pixel 9a 上量的）；iPhone { scenePixelBudget: 0.56e6, taa: 1.65 }，放大到 2 倍多手机明显更烫
//   mid   iPad     { scenePixelBudget: 1.5e6, taa: 1.55 }（照 A14 的平板量的数往 M2 推算的），再配 governor: { minScale: 0.7 } 让慢的自己降
//   是不是苹果的触屏设备用 device.ts 的 isAppleTouch 认（iPad 自称 Mac）。
//
// 一步到位（createQuality）：
//   const q = createQuality(window, new URLSearchParams(location.search));
//   const r = await Renderer.create(gpu, { ...q.options, onError });
//   每帧，render 之前：q.frame(r, cssWidth, cssHeight, frameMs);  render 之后（可选，给动态分辨率显卡时间）：q.rendered(r);

import { ResolutionGovernor } from './governor';
import type { GovernorConfig } from './governor';
import type { OutlineMode } from './settings';
import type { TaaSettings } from './taa';

export type QualityLevel = 'low' | 'mid' | 'high';
export type DeviceClass = 'phone' | 'tablet' | 'desktop';

export interface DeviceInfo {
  /** 主要的指针是粗的（触屏） */
  coarse: boolean;
  /** 视口的 CSS 尺寸 */
  cssWidth: number;
  cssHeight: number;
  dpr: number;
}

/** 合成遍里按档开关的几样：暗角开 / 关；AO、SSR、体积光是乘在游戏自己的强度上的数（0–1） */
export interface QualityPost {
  vignette: boolean;
  ao: number;
  ssr: number;
  volumetric: number;
}

export interface QualityProfile {
  level: QualityLevel;
  /** 3D 渲染目标最多多少像素（Infinity = 不封顶） */
  scenePixelBudget: number;
  /** 3D 像素比的上限（Infinity = 不封顶，按游戏的 maxPixelRatio） */
  maxSceneRatio: number;
  /** 固定的 3D 像素比（sr= 给的）；null = 按预算算 */
  fixedSceneRatio: number | null;
  /** 阴影图边长的上限（Infinity = 游戏的；0 = 关阴影） */
  shadowSize: number;
  /** 卡通材质、地面的受影面取几次阴影图的上限：9 = 游戏的（缺省 3 × 3），1 = 只取一次 */
  shadowTaps: 1 | 9;
  /** 开不开泛光（开 = 游戏自己的强度） */
  bloom: boolean;
  post: QualityPost;
  /** 描边方式；null = 游戏自己设的（三档缺省都是 null，游戏可以用 createQuality 的 profiles 改某一档） */
  outline: OutlineMode | null;
  /**
   * 时间抗锯齿（taa.ts）：放大几倍（1–2），0 = 关；null = 游戏自己设的（三档缺省都是 null）。
   * 手机上 3D 的分辨率压得低、远处细的东西一动就闪，给 1.4 左右
   */
  taa: number | null;
  /** 主遍的采样数（创建时定） */
  samples: 1 | 4;
  /** HDR 中间目标用紧凑格式（创建时定） */
  compactHdr: boolean;
  /** 做不做动态分辨率 */
  dynamic: boolean;
  /** 怎么选出来的："auto:phone"、"q=mid"、"auto:phone sr=1 dr=0"…… */
  source: string;
}

/** 一档里游戏可以改的部分（createQuality / pickQuality 的 profiles） */
export type QualityTweak = Partial<Omit<QualityProfile, 'level' | 'source' | 'fixedSceneRatio' | 'post'>> & { post?: Partial<QualityPost> };

type ProfileBase = Omit<QualityProfile, 'source' | 'fixedSceneRatio'>;

export const PROFILES: Readonly<Record<QualityLevel, Readonly<ProfileBase>>> = {
  high: {
    level: 'high',
    scenePixelBudget: Infinity,
    maxSceneRatio: Infinity,
    shadowSize: Infinity,
    shadowTaps: 9,
    bloom: true,
    post: { vignette: true, ao: 1, ssr: 1, volumetric: 1 },
    outline: null,
    taa: null,
    samples: 4,
    compactHdr: false,
    dynamic: false,
  },
  mid: {
    level: 'mid',
    scenePixelBudget: 1.0e6,
    maxSceneRatio: 2,
    shadowSize: 1024,
    shadowTaps: 9,
    bloom: false,
    post: { vignette: true, ao: 0, ssr: 0, volumetric: 0 },
    outline: null,
    taa: null,
    samples: 1,
    compactHdr: true,
    dynamic: true,
  },
  low: {
    level: 'low',
    scenePixelBudget: 0.6e6,
    maxSceneRatio: 2,
    shadowSize: 1024,
    shadowTaps: 1,
    bloom: false,
    // 暗角不关：它在最终遍里只是几步算术，关了省不下什么；有的游戏拿它当视野的边界（圈外是黑的），关了画面的意思就变了
    post: { vignette: true, ao: 0, ssr: 0, volumetric: 0 },
    outline: null,
    taa: null,
    samples: 1,
    compactHdr: true,
    dynamic: true,
  },
};

/** 动态分辨率把像素比最低压到多少 */
export const MIN_DYNAMIC_RATIO = 0.4;
/** 按预算算出来的像素比最低多少（游戏自己设得更低时按游戏的） */
export const MIN_SCENE_RATIO = 0.5;
/** 短边小于它（CSS 像素）的触屏设备算手机 */
export const PHONE_SHORT_SIDE = 600;

/** 窗口里画质档读的那几样（浏览器的 window 满足） */
export interface WindowLike {
  matchMedia?: (query: string) => { matches: boolean };
  innerWidth?: number;
  innerHeight?: number;
  devicePixelRatio?: number;
}

/** 读窗口：粗指针、视口、像素比。读不到的当桌面（1280 × 720，像素比 1） */
export function detectDevice(w: WindowLike): DeviceInfo {
  let coarse = false;
  try {
    coarse = w.matchMedia?.('(pointer: coarse)').matches ?? false;
  } catch {
    coarse = false;
  }
  return { coarse, cssWidth: w.innerWidth ?? 1280, cssHeight: w.innerHeight ?? 720, dpr: w.devicePixelRatio || 1 };
}

export function deviceClass(d: DeviceInfo): DeviceClass {
  if (!d.coarse) return 'desktop';
  return Math.min(d.cssWidth, d.cssHeight) < PHONE_SHORT_SIDE ? 'phone' : 'tablet';
}

const AUTO: Record<DeviceClass, QualityLevel> = { phone: 'low', tablet: 'mid', desktop: 'high' };

/** 覆盖：q 强制某一档（null = 按设备）、sr 固定像素比、rt 硬切渲染目标、dr = false 关动态分辨率 */
export interface QualityOverrides {
  q?: QualityLevel | null;
  sr?: number | null;
  rt?: 'compact' | 'full' | null;
  dr?: boolean | null;
  taa?: number | null;
}

/** 从地址参数读覆盖：q=low|mid|high|auto、sr=<数>、rt=compact|full、dr=0。认不得的值当没给 */
export function qualityOverrides(params: { get(name: string): string | null }): QualityOverrides {
  const o: QualityOverrides = {};
  const q = params.get('q');
  if (q === 'low' || q === 'mid' || q === 'high') o.q = q;
  const srText = params.get('sr');
  const sr = srText !== null && srText !== '' ? Number(srText) : NaN;
  if (Number.isFinite(sr) && sr > 0) o.sr = sr;
  const rt = params.get('rt');
  if (rt === 'compact' || rt === 'full') o.rt = rt;
  if (params.get('dr') === '0') o.dr = false;
  const taaText = params.get('taa');
  const taa = taaText !== null && taaText !== '' ? Number(taaText) : NaN;
  if (Number.isFinite(taa) && taa >= 0) o.taa = taa;
  return o;
}

/** 选一档：没有 q 时按设备自动；profiles 是游戏对某几档的改动 */
export function pickQuality(d: DeviceInfo, o: QualityOverrides = {}, profiles: Partial<Record<QualityLevel, QualityTweak>> = {}): QualityProfile {
  const forced = o.q === 'low' || o.q === 'mid' || o.q === 'high' ? o.q : null;
  const cls = deviceClass(d);
  const level = forced ?? AUTO[cls];
  const base = PROFILES[level];
  const tweak = profiles[level] ?? {};
  const p: QualityProfile = {
    ...base,
    ...tweak,
    level,
    post: { ...base.post, ...tweak.post },
    fixedSceneRatio: null,
    source: forced !== null ? `q=${forced}` : `auto:${cls}`,
  };
  if (o.sr !== undefined && o.sr !== null && Number.isFinite(o.sr) && o.sr > 0) {
    p.fixedSceneRatio = Math.min(4, Math.max(0.25, o.sr));
    p.dynamic = false;
    p.source += ` sr=${p.fixedSceneRatio}`;
  }
  if (o.rt === 'compact' || o.rt === 'full') {
    p.samples = o.rt === 'compact' ? 1 : 4;
    p.compactHdr = o.rt === 'compact';
    p.source += ` rt=${o.rt}`;
  }
  if (o.dr === false) {
    p.dynamic = false;
    p.source += ' dr=0';
  }
  if (o.taa !== undefined && o.taa !== null) {
    p.taa = o.taa;
    p.source += ` taa=${o.taa}`;
  }
  return p;
}

/** 这一档运行时什么都不动（high、没给 sr、描边不改）：applyQuality 不写渲染器 */
export function isInert(p: QualityProfile): boolean {
  return (
    p.fixedSceneRatio === null &&
    !Number.isFinite(p.scenePixelBudget) &&
    !Number.isFinite(p.maxSceneRatio) &&
    !Number.isFinite(p.shadowSize) &&
    p.shadowTaps === 9 &&
    p.bloom &&
    p.post.vignette &&
    p.post.ao >= 1 &&
    p.post.ssr >= 1 &&
    p.post.volumetric >= 1 &&
    p.outline === null &&
    p.taa === null
  );
}

/** 建渲染器时要给的那几样（只给和引擎缺省不同的：samples 缺省 4、compactHdr 缺省 false、maxPixelRatio 缺省 2） */
export interface QualityRendererOptions {
  samples?: 1 | 4;
  compactHdr?: boolean;
  maxPixelRatio?: number;
}

export function rendererOptionsFor(p: QualityProfile): QualityRendererOptions {
  const o: QualityRendererOptions = {};
  if (p.samples === 1) o.samples = 1;
  if (p.compactHdr) o.compactHdr = true;
  if (p.fixedSceneRatio !== null) o.maxPixelRatio = p.fixedSceneRatio;
  else if (Number.isFinite(p.maxSceneRatio) && p.maxSceneRatio !== 2) o.maxPixelRatio = p.maxSceneRatio;
  return o;
}

/**
 * 3D 的像素比。gameMax = 游戏自己的 maxPixelRatio（缺省不封顶）；scale = 动态分辨率的比例（0–1，档里做动态分辨率时才乘）
 */
export function sceneRatio(p: QualityProfile, cssWidth: number, cssHeight: number, dpr: number, scale = 1, gameMax = Infinity): number {
  if (p.fixedSceneRatio !== null) return p.fixedSceneRatio;
  const top = Math.min(dpr > 0 ? dpr : 1, gameMax);
  const css = Math.max(1, cssWidth) * Math.max(1, cssHeight);
  const byBudget = Number.isFinite(p.scenePixelBudget) ? Math.sqrt(p.scenePixelBudget / css) : Infinity;
  const base = Math.max(Math.min(MIN_SCENE_RATIO, top), Math.min(top, p.maxSceneRatio, byBudget));
  if (!p.dynamic || !(scale < 1)) return base;
  return Math.max(Math.min(base, MIN_DYNAMIC_RATIO), base * Math.max(0, scale));
}

/** 渲染器上画质档管的那几样（按形状；@dream/engine 的 Renderer 满足） */
export interface QualityTarget {
  maxPixelRatio: number;
  shadow: { enabled: boolean; resolution: number; taps: 1 | 9 };
  bloom: { strength: number };
  post: { vignette: number; ao: number; ssr: number; volumetric: number };
  outline: { mode: OutlineMode };
  taa?: TaaSettings;
}

/** 游戏自己的值（画质档压之前的） */
export interface QualityLook {
  maxPixelRatio: number;
  shadowEnabled: boolean;
  shadowResolution: number;
  shadowTaps: 1 | 9;
  bloom: number;
  vignette: number;
  ao: number;
  ssr: number;
  volumetric: number;
  outline: OutlineMode;
  /** 放大几倍，0 = 关 */
  taa: number;
}

function readLook(r: QualityTarget): QualityLook {
  return {
    maxPixelRatio: r.maxPixelRatio,
    shadowEnabled: r.shadow.enabled,
    shadowResolution: r.shadow.resolution,
    shadowTaps: r.shadow.taps,
    bloom: r.bloom.strength,
    vignette: r.post.vignette,
    ao: r.post.ao,
    ssr: r.post.ssr,
    volumetric: r.post.volumetric,
    outline: r.outline.mode,
    taa: r.taa?.enabled ? r.taa.upscale : 0,
  };
}

/** 只写和现在不一样的（同样的值不重复写：阴影图边长之类写了会让渲染器去比） */
function writeLook(r: QualityTarget, v: QualityLook): void {
  if (r.maxPixelRatio !== v.maxPixelRatio) r.maxPixelRatio = v.maxPixelRatio;
  if (r.shadow.enabled !== v.shadowEnabled) r.shadow.enabled = v.shadowEnabled;
  if (r.shadow.resolution !== v.shadowResolution) r.shadow.resolution = v.shadowResolution;
  if (r.shadow.taps !== v.shadowTaps) r.shadow.taps = v.shadowTaps;
  if (r.bloom.strength !== v.bloom) r.bloom.strength = v.bloom;
  if (r.post.vignette !== v.vignette) r.post.vignette = v.vignette;
  if (r.post.ao !== v.ao) r.post.ao = v.ao;
  if (r.post.ssr !== v.ssr) r.post.ssr = v.ssr;
  if (r.post.volumetric !== v.volumetric) r.post.volumetric = v.volumetric;
  if (r.outline.mode !== v.outline) r.outline.mode = v.outline;
  if (r.taa && (r.taa.enabled ? r.taa.upscale : 0) !== v.taa) {
    r.taa.enabled = v.taa > 0;
    if (v.taa > 0) r.taa.upscale = v.taa;
  }
}

interface LookState {
  base: QualityLook;
  wrote: QualityLook;
}

const LOOKS = new WeakMap<object, LookState>();

/** 画质档记着的这个渲染器上游戏自己的值（可以直接改）；还没套过或者已经回到 high = null */
export function qualityBase(r: QualityTarget): QualityLook | null {
  return LOOKS.get(r)?.base ?? null;
}

const clamp01 = (x: number): number => (x > 0 ? Math.min(1, x) : 0);

export interface ApplyQualityOptions {
  /** 设备像素比；缺省读 globalThis.devicePixelRatio，读不到当 1 */
  dpr?: number;
  /** 动态分辨率的比例（0–1，缺省 1） */
  scale?: number;
}

/**
 * 套一档。返回写进去的 3D 像素比；这一档什么都不动（isInert）时返回 null。
 * 每帧、窗口变了、换档时都可以调；只动画质档管的那几样，游戏期间自己改的值会被认出来当成新的基调（见文件头）
 */
export function applyQuality(r: QualityTarget, p: QualityProfile, cssWidth: number, cssHeight: number, opts: ApplyQualityOptions = {}): number | null {
  const scale = p.dynamic && opts.scale !== undefined && opts.scale < 1 ? opts.scale : 1;
  const inert = isInert(p) && scale >= 1;
  let s = LOOKS.get(r);
  if (s === undefined) {
    if (inert) return null;
    const now = readLook(r);
    s = { base: now, wrote: { ...now } };
    LOOKS.set(r, s);
  } else {
    // 和上一次写进去的不一样的：游戏这期间自己改过，当成它的新值
    const now = readLook(r);
    const b = s.base as unknown as Record<string, unknown>;
    const w = s.wrote as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(now)) if (v !== w[k]) b[k] = v;
  }
  const b = s.base;
  if (inert) {
    writeLook(r, b);
    LOOKS.delete(r);
    return null;
  }
  const dpr = opts.dpr ?? ((globalThis as { devicePixelRatio?: number }).devicePixelRatio || 1);
  const ratio = sceneRatio(p, cssWidth, cssHeight, dpr, scale, b.maxPixelRatio);
  // 没有哪一项上限压到它（和游戏的一样大）：写回游戏的值，渲染器自己再和设备像素比取小
  const top = Math.min(dpr > 0 ? dpr : 1, b.maxPixelRatio);
  const shadowOn = b.shadowEnabled && p.shadowSize > 0;
  writeLook(r, {
    maxPixelRatio: p.fixedSceneRatio === null && ratio >= top - 1e-9 ? b.maxPixelRatio : ratio,
    shadowEnabled: shadowOn,
    shadowResolution: p.shadowSize > 0 ? Math.min(b.shadowResolution, p.shadowSize) : b.shadowResolution,
    shadowTaps: p.shadowTaps === 1 ? 1 : b.shadowTaps,
    bloom: p.bloom ? b.bloom : 0,
    vignette: p.post.vignette ? b.vignette : 0,
    ao: b.ao * clamp01(p.post.ao),
    ssr: b.ssr * clamp01(p.post.ssr),
    volumetric: b.volumetric * clamp01(p.post.volumetric),
    outline: p.outline ?? b.outline,
    taa: p.taa ?? b.taa,
  });
  s.wrote = readLook(r);
  return r.maxPixelRatio;
}

/** createQuality 要的渲染器（按形状；Renderer 满足）：画质档那几样，加上读数和显卡队列（给动态分辨率显卡时间） */
export interface QualityRenderer extends QualityTarget {
  readonly stats?: { gpuSampleMs: number | null; gpuSamples: number; cpuMs: number };
  readonly device?: { readonly queue: { onSubmittedWorkDone(): Promise<unknown> } };
}

export interface CreateQualityOptions {
  /** 游戏对某几档的改动（比如低档关描边：{ low: { outline: 'none' } }） */
  profiles?: Partial<Record<QualityLevel, QualityTweak>>;
  /** 动态分辨率的参数（governor.ts 的 GOVERNOR） */
  governor?: Partial<GovernorConfig>;
  /** 毫秒时钟（只用来量"提交到显卡画完"的延迟）；缺省 performance.now */
  now?: () => number;
}

export interface QualityController {
  readonly device: DeviceInfo;
  readonly deviceClass: DeviceClass;
  readonly profile: QualityProfile;
  /** 展开进 Renderer.create 的选项（桌面自动选到 high 时是 {}） */
  readonly options: QualityRendererOptions;
  readonly governor: ResolutionGovernor;
  /** 上一次写进去的 3D 像素比；没动渲染器 = null */
  readonly ratio: number | null;
  /**
   * 每帧 render 之前调：喂动态分辨率（frameMs = 离上一帧的毫秒；gpuMs / cpuMs 不给时用 q.rendered 量到的、渲染器读数里的），
   * 再套画质档。返回写进去的 3D 像素比，没动渲染器 = null
   */
  frame(r: QualityRenderer, cssWidth: number, cssHeight: number, frameMs?: number, gpuMs?: number | null, cpuMs?: number): number | null;
  /** render 之后调（可选）：没有 timestamp-query 时，隔四帧量一次"提交到显卡画完"的延迟，给动态分辨率当显卡时间 */
  rendered(r: QualityRenderer): void;
  /** 换档（设置里的画质选项）："auto" = 按设备。创建时定的那两样不变 */
  use(level: QualityLevel | 'auto'): void;
  /** 一行读数："low auto:phone · 3D ×1.22" */
  label(): string;
}

/** 一步到位：读设备、读覆盖、选档、带一个动态分辨率的调节器。见文件头的用法 */
export function createQuality(w: WindowLike, params: { get(name: string): string | null } | null = null, options: CreateQualityOptions = {}): QualityController {
  const device = detectDevice(w);
  const cls = deviceClass(device);
  const overrides = params === null ? {} : qualityOverrides(params);
  const profiles = options.profiles ?? {};
  const governor = new ResolutionGovernor(options.governor);
  const now = options.now ?? ((): number => globalThis.performance.now());
  let profile = pickQuality(device, overrides, profiles);
  governor.enabled = profile.dynamic;
  const creation = rendererOptionsFor(profile);
  let ratio: number | null = null;
  let probe: number | null = null;
  let inflight = false;
  let frames = 0;
  let seenSamples = -1;

  return {
    device,
    deviceClass: cls,
    get profile() {
      return profile;
    },
    options: creation,
    governor,
    get ratio() {
      return ratio;
    },
    frame(r, cssWidth, cssHeight, frameMs, gpuMs, cpuMs) {
      if (profile.dynamic && frameMs !== undefined) {
        let gpu: number | null = gpuMs ?? null;
        const st = r.stats;
        if (gpu === null && probe !== null) {
          gpu = probe;
          probe = null;
        }
        if (gpu === null && st !== undefined && st.gpuSampleMs !== null && st.gpuSamples !== seenSamples) {
          gpu = st.gpuSampleMs;
          seenSamples = st.gpuSamples;
        }
        governor.step(frameMs, gpu, cpuMs ?? st?.cpuMs ?? 0);
      }
      ratio = applyQuality(r, profile, cssWidth, cssHeight, { dpr: w.devicePixelRatio || 1, scale: profile.dynamic ? governor.scale : 1 });
      return ratio;
    },
    rendered(r) {
      if (!profile.dynamic || inflight || r.device === undefined) return;
      // 有 timestamp-query 的设备读数里就有显卡时间，不用量
      if (r.stats !== undefined && r.stats.gpuSamples > 0) return;
      if ((frames++ & 3) !== 0) return;
      const t = now();
      inflight = true;
      void r.device.queue.onSubmittedWorkDone().then(
        () => {
          probe = now() - t;
          inflight = false;
        },
        () => {
          inflight = false;
        },
      );
    },
    use(level) {
      profile = pickQuality(device, { ...overrides, q: level === 'auto' ? null : level }, profiles);
      governor.reset();
      governor.enabled = profile.dynamic;
    },
    label() {
      const res = ratio === null ? 'off' : `3D ×${ratio.toFixed(2)}`;
      const dyn = profile.dynamic && governor.scale < 1 ? ` (dr ×${governor.scale.toFixed(2)})` : '';
      return `${profile.level} ${profile.source} · ${res}${dyn}`;
    },
  };
}
