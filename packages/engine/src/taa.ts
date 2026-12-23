// 时间抗锯齿：每帧把相机错开不到一个像素，把前面几帧的画面按运动挪到现在的位置叠起来。
// 多重采样只管得了三角形的边；这里连高光、法线贴图、镂空、天空交界和远处比像素还细的瓦片栏杆一起管，动起来也不闪。
// 还能顺便放大：3D 用低分辨率渲染，历史帧用高分辨率攒（TaaSettings.upscale），比直接拉伸清楚。
//
// 缺省不开（renderer.taa.enabled = false）；不开时这个文件里的东西一样都不建，画面逐像素不变。运行时随时可以开关。
//
// 在一帧里的位置：合成遍（遮蔽、反射、天空、雾、体积光）之后、特效（精灵、刀光、粒子）之前。
//   · 天空和轮廓的交界在合成遍里才有，所以不能放在合成遍前面；
//   · 刀光、粒子没有运动矢量，进了历史帧就拖影，所以画在解析完的画面上：它们不错位、不拖影，也不进历史。
//   · 伤害数字、血条、标签、界面照旧画在最终遍，用没错开的相机，不会抖。
//
// 位移从哪来：静止的东西由深度和前后两帧的相机反推；只有动了的（蒙皮的角色、这一帧改过变换的实例）才多画一遍
// （motion.ts 的 movers 模式）。所以几万个不动的房子和树不多花一次绘制。
// 没有单独位移的：风吹的草木、逐根的发丝、水面、地面标记——按不动的算，差的那一点由邻域裁剪收住。
import { invert4, multiply4 } from './motion';
import { TAA_OUT_SHADER, TAA_SHADER } from './shaders';

export interface TaaSettings {
  /** 缺省 false */
  enabled: boolean;
  /** 新的一帧占几成（0.02–1）。小 = 更稳、更干净，动起来更容易糊；缺省 0.12 */
  blend: number;
  /** 输出时锐化多少（0 = 不锐化）。叠帧会软一点，这里补回来。缺省 0.35 */
  sharpness: number;
  /** 历史帧离这一帧邻域的均值最多几倍标准差。小 = 拖影少、更爱闪；大反过来。缺省 1.1 */
  clip: number;
  /**
   * 放大几倍（1–2，边长）：3D 按原来的分辨率渲染，历史帧、特效、泛光按放大后的分辨率。结果不超过画布。缺省 1。
   * 手机上 3D 降了分辨率时用（1.3–1.6）；多出来的开销只在后处理和特效，场景一个像素都不多画
   */
  upscale: number;
  /**
   * 贴图取清楚几档（mip 偏移，0 = 不偏）。每个像素叠了好几次取样，按单次取样挑的层级会偏软。缺省 -0.25；桌面可以给到 -0.7。
   * 手机上贵：多层混合的地面偏 1 档，Pixel 9a 的主遍从 12 毫秒涨到 21；手机别超过 -0.3（不多花），拿 upscale 补清楚
   */
  mipBias: number;
}

export function defaultTaa(): TaaSettings {
  return { enabled: false, blend: 0.12, sharpness: 0.35, clip: 1.1, upscale: 1, mipBias: -0.25 };
}

/** 历史帧的格式。不跟着紧凑 HDR 走：rg11b10 只有 5–6 位尾数，一帧帧叠会停在半路、颜色发黄 */
export const TAA_FORMAT: GPUTextureFormat = 'rgba16float';

function halton(i: number, base: number): number {
  let f = 1;
  let r = 0;
  for (let n = i; n > 0; n = Math.floor(n / base)) {
    f /= base;
    r += f * (n % base);
  }
  return r;
}

/** 错位的一轮有几帧：放大时要铺满更多的小格 */
export function jitterLength(upscale: number): number {
  return Math.min(32, Math.max(8, Math.round(8 * upscale * upscale)));
}

/** 第 frame 帧错开多少（渲染像素，−0.5–0.5，x 向右、y 向下） */
export function taaJitter(frame: number, upscale = 1): [number, number] {
  const i = (frame % jitterLength(upscale)) + 1;
  return [halton(i, 2) - 0.5, halton(i, 3) - 0.5];
}

/** 把投影（或者 视图 × 投影）矩阵的画面平移 (x, y) 个像素（y 向下）。列主序，就地改 */
export function offsetProjection(m: Float32Array, at: number, x: number, y: number, width: number, height: number): void {
  const sx = (2 * x) / width;
  const sy = (-2 * y) / height;
  for (let c = 0; c < 4; c++) {
    const w = m[at + c * 4 + 3]!;
    m[at + c * 4] = m[at + c * 4]! + sx * w;
    m[at + c * 4 + 1] = m[at + c * 4 + 1]! + sy * w;
  }
}

const UNIFORM_FLOATS = 16 + 4 * 4;

interface History {
  texture: GPUTexture;
  view: GPUTextureView;
  width: number;
  height: number;
}

/** 历史帧和两遍后处理。渲染器头一次开 TAA 时建 */
export class TaaGpu {
  private readonly uniform: GPUBuffer;
  private readonly data = new Float32Array(UNIFORM_FLOATS);
  private readonly layout: GPUBindGroupLayout;
  private readonly outLayout: GPUBindGroupLayout;
  private readonly resolvePipe: GPURenderPipeline;
  private readonly outPipe: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  /** 两张轮着用。尺寸变了只重建这一帧要写的那张：另一张按 uv 接着读，动态分辨率换档时不会一下子全丢 */
  private readonly history: [History | null, History | null] = [null, null];
  private write = 0;
  private valid = false;
  private readonly prevViewProj = new Float32Array(16);
  private readonly inverse = new Float32Array(16);
  /** 这一帧是第几帧（错位的序号） */
  frame = 0;

  constructor(
    private readonly device: GPUDevice,
    outFormat: GPUTextureFormat,
  ) {
    const tex = (binding: number, filterable: boolean): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: filterable ? 'float' : 'unfilterable-float' } });
    this.layout = device.createBindGroupLayout({
      label: 'taa',
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }, tex(1, true), tex(2, true), tex(3, true), tex(4, true), { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: {} }],
    });
    this.outLayout = device.createBindGroupLayout({
      label: 'taa-out',
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }, tex(1, true)],
    });
    this.uniform = device.createBuffer({ label: 'taa', size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sampler = device.createSampler({ label: 'taa', magFilter: 'linear', minFilter: 'linear' });
    const pipe = (label: string, code: string, layout: GPUBindGroupLayout, format: GPUTextureFormat): GPURenderPipeline => {
      const module = device.createShaderModule({ label, code });
      return device.createRenderPipeline({ label, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format }] } });
    };
    this.resolvePipe = pipe('taa', TAA_SHADER, this.layout, TAA_FORMAT);
    this.outPipe = pipe('taa-out', TAA_OUT_SHADER, this.outLayout, outFormat);
  }

  /** 丢掉历史（切镜头、传送之后调：不调也会自己收敛，只是头几帧可能看得到旧画面的影子） */
  reset(): void {
    this.valid = false;
  }

  /**
   * 解析：shaded 是合成遍的结果（渲染分辨率），motion 是动了的东西的位移（motion.ts 的 movers）。
   * jitter 是这一帧错开的像素；viewProj、proj 都是没错开的
   */
  resolve(
    encoder: GPUCommandEncoder,
    o: { shaded: GPUTextureView; gbuf: GPUTextureView; motion: GPUTextureView; width: number; height: number; outWidth: number; outHeight: number; viewProj: Float32Array; proj: Float32Array; jitter: readonly [number, number]; settings: TaaSettings },
    timestampWrites?: GPURenderPassTimestampWrites,
  ): void {
    const d = this.data;
    const { settings: s } = o;
    const into = this.target(o.outWidth, o.outHeight);
    const from = this.history[1 - this.write];
    const usable = this.valid && from !== null && invert4(this.inverse, o.viewProj);
    if (usable) multiply4(d, this.prevViewProj, this.inverse);
    else d.fill(0, 0, 16);
    d[16] = o.jitter[0];
    d[17] = o.jitter[1];
    d[18] = Math.min(1, Math.max(0.02, s.blend));
    d[19] = usable ? 1 : 0;
    d[20] = o.width;
    d[21] = o.height;
    d[22] = o.outWidth;
    d[23] = o.outHeight;
    // 视线深度 → 裁剪坐标的 z：z = −proj[10] · 深度 + proj[14]
    d[24] = -o.proj[10]!;
    d[25] = o.proj[14]!;
    d[26] = Math.max(0.1, s.clip);
    d[27] = Math.max(0, s.sharpness);
    d[28] = from?.width ?? o.outWidth;
    d[29] = from?.height ?? o.outHeight;
    d[30] = o.outWidth / o.width;
    d[31] = 0;
    this.device.queue.writeBuffer(this.uniform, 0, d);
    const group = this.device.createBindGroup({
      label: 'taa',
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: o.shaded },
        { binding: 2, resource: o.gbuf },
        { binding: 3, resource: from?.view ?? o.shaded },
        { binding: 4, resource: o.motion },
        { binding: 5, resource: this.sampler },
      ],
    });
    const pass = encoder.beginRenderPass({ label: 'taa', colorAttachments: [{ view: into.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }], ...(timestampWrites ? { timestampWrites } : {}) });
    pass.setPipeline(this.resolvePipe);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    this.prevViewProj.set(o.viewProj);
    this.valid = true;
    this.frame++;
  }

  /** 把刚解析好的画面（锐化一下）铺进合成结果；特效接着在同一遍里画。画完换手：下一帧拿它当历史 */
  output(pass: GPURenderPassEncoder): void {
    const h = this.history[this.write]!;
    pass.setPipeline(this.outPipe);
    pass.setBindGroup(0, this.device.createBindGroup({ label: 'taa-out', layout: this.outLayout, entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: h.view }] }));
    pass.draw(3);
    this.write = 1 - this.write;
  }

  private target(width: number, height: number): History {
    const now = this.history[this.write];
    if (now && now.width === width && now.height === height) return now;
    now?.texture.destroy();
    const texture = this.device.createTexture({ label: `taa-history-${this.write}`, size: [width, height], format: TAA_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    return (this.history[this.write] = { texture, view: texture.createView(), width, height });
  }

  destroy(): void {
    for (const h of this.history) h?.texture.destroy();
    this.uniform.destroy();
  }
}
