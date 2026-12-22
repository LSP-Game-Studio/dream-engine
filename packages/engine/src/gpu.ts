export interface GpuContext {
  readonly adapter: GPUAdapter;
  readonly device: GPUDevice;
  readonly context: GPUCanvasContext;
  readonly format: GPUTextureFormat;
  readonly canvas: HTMLCanvasElement;
}

export class WebGpuUnavailableError extends Error {}

const MAX_LIMITS = [
  'maxStorageBufferBindingSize',
  'maxBufferSize',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
  'maxStorageBuffersPerShaderStage',
] as const;

/** createGpuContext 的可选项。都不给时和以前完全一样。 */
export interface GpuContextOptions {
  /**
   * 把缓冲区和计算着色器的几项上限要到适配器给得出的最大值（缺省是规范的保底值：单个存储缓冲最多绑 128 MB）。
   * 给同一个设备上还要跑大块计算（比如一个神经网络）的宿主用；引擎自己用不到。
   */
  maxLimits?: boolean;
  /** 另外要的特性；适配器没有的跳过，不报错。 */
  features?: readonly GPUFeatureName[];
  /** 画布纹理另外要的用途（比如 COPY_SRC：让宿主把画好的一帧拷走）。 */
  canvasUsage?: GPUTextureUsageFlags;
}

/** 申请 WebGPU 设备并配置画布。只支持 WebGPU，没有 WebGL 回退。 */
export async function createGpuContext(canvas: HTMLCanvasElement, options: GpuContextOptions = {}): Promise<GpuContext> {
  if (!('gpu' in navigator)) {
    throw new WebGpuUnavailableError('当前浏览器不支持 WebGPU');
  }
  // Windows 上 Chrome 忽略 powerPreference 并在控制台警告一次（crbug.com/369219127）：那里不传，
  // 控制台才能做到零警告；别的平台照旧要独显
  const windows = typeof navigator.userAgent === 'string' && /Windows/i.test(navigator.userAgent);
  const adapter = await navigator.gpu.requestAdapter(windows ? {} : { powerPreference: 'high-performance' });
  if (!adapter) {
    throw new WebGpuUnavailableError('拿不到显卡适配器');
  }
  // 有就要：GPU 计时（engine-perf 页、帧时间面板用）。没有也能跑。
  const requiredFeatures: GPUFeatureName[] = [];
  if (adapter.features.has('timestamp-query')) requiredFeatures.push('timestamp-query');
  // 有就要：紧凑的 HDR 渲染目标（RendererOptions.compactHdr 用；不开那个选项时这一项没有任何影响）
  if (adapter.features.has('rg11b10ufloat-renderable')) requiredFeatures.push('rg11b10ufloat-renderable');
  // 有就要：压缩贴图（RendererOptions.compressTextures 用；桌面是 BC，手机是 ASTC）
  if (adapter.features.has('texture-compression-bc')) requiredFeatures.push('texture-compression-bc');
  if (adapter.features.has('texture-compression-astc')) requiredFeatures.push('texture-compression-astc');
  for (const f of options.features ?? []) if (adapter.features.has(f) && !requiredFeatures.includes(f)) requiredFeatures.push(f);
  const requiredLimits: Record<string, number> = {};
  if (options.maxLimits === true) {
    for (const k of MAX_LIMITS) requiredLimits[k] = adapter.limits[k];
  }
  const device = await adapter.requestDevice({ requiredFeatures, requiredLimits });
  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new WebGpuUnavailableError('画布拿不到 webgpu 上下文');
  }
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format,
    alphaMode: 'opaque',
    ...(options.canvasUsage !== undefined ? { usage: GPUTextureUsage.RENDER_ATTACHMENT | options.canvasUsage } : {}),
  });
  return { adapter, device, context, format, canvas };
}
