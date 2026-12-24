// 渲染目标：主遍的 MSAA 颜色 / G 缓冲 / 深度，解析后的 HDR 颜色和 G 缓冲，合成结果，泛光的各级，连同读它们的绑定组。
// 渲染分辨率变了整套重建（Renderer.syncSize）。
import type { Layouts } from './pipelines';
import { DECAL_LAYER_FORMAT, DEPTH_FORMAT, DISTORT_FORMAT, LOCAL_FORMAT } from './settings';
import type { TargetFormats } from './settings';
import type { SheerLayer } from './sheer';

/** 泛光最多缩小几级（每级边长减半） */
const BLOOM_LEVELS = 5;

export interface Targets {
  width: number;
  height: number;
  /** 主遍画在哪：4 采样时是三张多重采样的目标（画完解析到 hdr / gbuf）；1 采样时 msaaColor / msaaGbuf 就是 hdr / gbuf 本身 */
  msaaColor: GPUTextureView;
  msaaGbuf: GPUTextureView;
  msaaDepth: GPUTextureView;
  hdr: GPUTextureView;
  gbuf: GPUTextureView;
  composite: GPUTextureView;
  /** 合成结果、泛光、扭曲、局部曝光、特效按它（缺省和 width / height 一样；时间抗锯齿放大时更大） */
  outWidth: number;
  outHeight: number;
  /** 时间抗锯齿开着时合成遍画在这里（渲染分辨率），解析完才铺进 composite；没开是 null */
  shaded: GPUTextureView | null;
  textures: GPUTexture[];
  compositeGroup: GPUBindGroup;
  finalGroup: GPUBindGroup;
  fxGroup: GPUBindGroup;
  /** 投影贴花叠料的三张和读它们的绑定组：头一次有贴花时才建（decalLayers） */
  decals: { views: GPUTextureView[]; group: GPUBindGroup } | null;
  /** 屏幕扭曲的偏移缓冲（半分辨率、两个通道）和最终遍读它的绑定组 */
  distort: GPUTextureView;
  distortGroup: GPUBindGroup;
  /** 泛光的各级：第 0 级是半分辨率，往后每级减半 */
  bloom: GPUTextureView[];
  /** 取亮部：合成结果 → 第 0 级 */
  bloomPrefilterGroup: GPUBindGroup;
  /** bloomSources[i]：以第 i 级为输入的绑定组（缩小到 i + 1 级、放大到 i − 1 级时用） */
  bloomSources: GPUBindGroup[];
  /** 半分辨率的遮蔽和合成遍读它的绑定组：头一次用 aoMode 'ambient' 时才建（occlusionLayer）；之前是 1 × 1 的占位，合成遍不读 */
  occlusion: GPUTextureView | null;
  occlusionGroup: GPUBindGroup;
  /** 半分辨率的倒影（雨后的地，weather.pools）和合成遍读它的绑定组：头一次用到才建（mirrorLayer）；之前是 1 × 1 的占位 */
  mirror: GPUTextureView | null;
  mirrorGroup: GPUBindGroup;
  /** 薄料那一遍的目标（sheer.ts）：头一次有薄料在画面里才建 */
  sheer: SheerLayer | null;
  /** 局部曝光的两张小图（八分之一）和三遍各自的输入 */
  local: [GPUTextureView, GPUTextureView];
  localSources: GPUBindGroup[];
}

/** 贴花叠料的目标：没有就建，跟着这一套渲染目标一起销毁 */
export function decalLayers(device: GPUDevice, layouts: Layouts, t: Targets): NonNullable<Targets['decals']> {
  if (t.decals !== null) return t.decals;
  const views = ['decal-base', 'decal-surface', 'decal-emissive'].map((label) => {
    const tex = device.createTexture({ label, size: [t.width, t.height], format: DECAL_LAYER_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    t.textures.push(tex);
    return tex.createView();
  });
  return (t.decals = { views, group: device.createBindGroup({ label: 'decal-layers', layout: layouts.decalLayers, entries: views.map((resource, binding) => ({ binding, resource })) }) });
}

/** 遮蔽遍的目标：没有就建 */
export function occlusionLayer(device: GPUDevice, layouts: Layouts, t: Targets): GPUTextureView {
  if (t.occlusion !== null) return t.occlusion;
  const tex = device.createTexture({ label: 'occlusion', size: [(t.width + 1) >> 1, (t.height + 1) >> 1], format: LOCAL_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  t.textures.push(tex);
  t.occlusion = tex.createView();
  t.occlusionGroup = device.createBindGroup({ label: 'occlusion', layout: layouts.fx, entries: [{ binding: 0, resource: t.occlusion }] });
  return t.occlusion;
}

/** 倒影遍的目标：没有就建 */
export function mirrorLayer(device: GPUDevice, layouts: Layouts, t: Targets): GPUTextureView {
  if (t.mirror !== null) return t.mirror;
  const tex = device.createTexture({ label: 'mirror', size: [(t.width + 1) >> 1, (t.height + 1) >> 1], format: LOCAL_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  t.textures.push(tex);
  t.mirror = tex.createView();
  t.mirrorGroup = device.createBindGroup({ label: 'mirror', layout: layouts.fx, entries: [{ binding: 0, resource: t.mirror }] });
  return t.mirror;
}

/** 按 w × h 建一整套渲染目标。旧的那一套由调用方先销毁（Targets.textures） */
export function createTargets(
  device: GPUDevice,
  layouts: Layouts,
  linearSampler: GPUSampler,
  postBuffer: GPUBuffer,
  bloomBuffer: GPUBuffer,
  w: number,
  h: number,
  formats: TargetFormats,
  /** 时间抗锯齿开着：输出多大 */
  temporal: { width: number; height: number } | null = null,
): Targets {
  const outW = temporal?.width ?? w;
  const outH = temporal?.height ?? h;
  const make = (label: string, format: GPUTextureFormat, sampleCount: number): GPUTexture =>
    device.createTexture({
      label,
      size: [w, h],
      format,
      sampleCount,
      usage:
        sampleCount > 1
          ? GPUTextureUsage.RENDER_ATTACHMENT
          : GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  const multi = formats.samples > 1;
  const hdr = make('hdr', formats.color, 1);
  const gbuf = make('gbuf', formats.gbuf, 1);
  // 1 采样：主遍直接画在 hdr / gbuf 上，不另建多重采样的那两张
  const msaaColor = multi ? make('msaa-color', formats.color, formats.samples) : null;
  const msaaGbuf = multi ? make('msaa-gbuf', formats.gbuf, formats.samples) : null;
  const msaaDepth = make(multi ? 'msaa-depth' : 'depth', DEPTH_FORMAT, formats.samples);
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
  const composite = device.createTexture({ label: 'composite', size: [outW, outH], format: formats.composite, usage });
  const shaded = temporal ? make('shaded', formats.composite, 1) : null;
  const distort = device.createTexture({
    label: 'distort',
    size: [Math.max(1, outW >> 1), Math.max(1, outH >> 1)],
    format: DISTORT_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const distortView = distort.createView();
  const noOcclusion = device.createTexture({ label: 'occlusion-none', size: [1, 1], format: LOCAL_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING });
  const hdrView = hdr.createView();
  const gbufView = gbuf.createView();
  const compositeView = composite.createView();
  const postGroup = (label: string, color: GPUTextureView, second: GPUTextureView): GPUBindGroup =>
    device.createBindGroup({
      label,
      layout: layouts.post,
      entries: [
        { binding: 0, resource: color },
        { binding: 1, resource: second },
        { binding: 2, resource: linearSampler },
        { binding: 3, resource: { buffer: postBuffer } },
      ],
    });
  // 泛光的各级：半分辨率起，每级减半；太小的级不要
  const bloomTextures: GPUTexture[] = [];
  const bloomViews: GPUTextureView[] = [];
  let bw = outW;
  let bh = outH;
  for (let i = 0; i < BLOOM_LEVELS; i++) {
    bw = Math.max(1, bw >> 1);
    bh = Math.max(1, bh >> 1);
    if (i > 0 && Math.min(bw, bh) < 4) break;
    const t = device.createTexture({
      label: `bloom-${i}`,
      size: [bw, bh],
      format: formats.composite,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    bloomTextures.push(t);
    bloomViews.push(t.createView());
  }
  const bloomGroup = (label: string, view: GPUTextureView): GPUBindGroup =>
    device.createBindGroup({
      label,
      layout: layouts.bloom,
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: linearSampler },
        { binding: 2, resource: { buffer: bloomBuffer } },
      ],
    });
  const localTextures = [0, 1].map((i) =>
    device.createTexture({ label: `local-${i}`, size: [Math.max(1, outW >> 3), Math.max(1, outH >> 3)], format: LOCAL_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }),
  );
  const local: [GPUTextureView, GPUTextureView] = [localTextures[0]!.createView(), localTextures[1]!.createView()];
  return {
    width: w,
    height: h,
    msaaColor: msaaColor !== null ? msaaColor.createView() : hdrView,
    msaaGbuf: msaaGbuf !== null ? msaaGbuf.createView() : gbufView,
    msaaDepth: msaaDepth.createView(),
    hdr: hdrView,
    gbuf: gbufView,
    composite: compositeView,
    outWidth: outW,
    outHeight: outH,
    shaded: shaded !== null ? shaded.createView() : null,
    textures: [...(msaaColor !== null ? [msaaColor] : []), ...(msaaGbuf !== null ? [msaaGbuf] : []), msaaDepth, hdr, gbuf, composite, ...(shaded !== null ? [shaded] : []), distort, noOcclusion, ...bloomTextures, ...localTextures],
    compositeGroup: postGroup('composite', hdrView, gbufView),
    // 最终遍的第二张贴图是泛光的第 0 级（没开泛光时它是全黑的，强度也是 0）
    finalGroup: postGroup('final', compositeView, bloomViews[0]!),
    fxGroup: device.createBindGroup({
      label: 'fx',
      layout: layouts.fx,
      entries: [{ binding: 0, resource: gbufView }],
    }),
    decals: null,
    distort: distortView,
    distortGroup: device.createBindGroup({ label: 'distort', layout: layouts.distort, entries: [{ binding: 0, resource: distortView }, { binding: 1, resource: local[0] }] }),
    occlusion: null,
    occlusionGroup: device.createBindGroup({ label: 'occlusion-none', layout: layouts.fx, entries: [{ binding: 0, resource: noOcclusion.createView() }] }),
    mirror: null,
    mirrorGroup: device.createBindGroup({ label: 'mirror-none', layout: layouts.fx, entries: [{ binding: 0, resource: noOcclusion.createView() }] }),
    sheer: null,
    bloom: bloomViews,
    bloomPrefilterGroup: bloomGroup('bloom-prefilter', compositeView),
    bloomSources: bloomViews.map((v, i) => bloomGroup(`bloom-${i}`, v)),
    local,
    localSources: [bloomGroup('local-down', compositeView), bloomGroup('local-h', local[0]), bloomGroup('local-v', local[1])],
  };
}
