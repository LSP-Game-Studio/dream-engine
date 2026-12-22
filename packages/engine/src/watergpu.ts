// 水面的 GPU 一侧。外观、画质档、网格怎么铺是 water.ts 的事（纯数学）；这里照它建资源、编管线、每帧传 uniform，画由渲染器在主遍里画。
import type { Pipelines } from './pipelines';
import { DEPTH_FORMAT } from './settings';
import { WATER_SHADER } from './shaders';
import type { WarmCounter } from './stats';
import { WATER_FLOATS, WATER_TIERS, buildWaterMesh, packWaterField } from './water';
import type { WaterQuality, WaterState, WaterSurface } from './water';

/** 换下来的水留几片（WaterGpu.standby） */
export const WATER_STANDBY = 2;

export class WaterGpu {
  // ---- 水面（water.ts）：网格、场的贴图、uniform、每档一条管线 ----
  private waterLayout: GPUBindGroupLayout | null = null;
  private waterPipelineLayout: GPUPipelineLayout | null = null;
  private readonly waterPipelines = new Map<string, { pipeline: GPURenderPipeline | null }>();
  /** 上一条画过的管线：换档时新管线编好之前照旧用它 */
  private waterLast: GPURenderPipeline | null = null;
  waterVertices: GPUBuffer | null = null;
  waterIndices: GPUBuffer | null = null;
  waterIndexCount = 0;
  private waterTexture: GPUTexture | null = null;
  private waterUniform: GPUBuffer | null = null;
  waterGroup: GPUBindGroup | null = null;
  private readonly waterData = new Float32Array(WATER_FLOATS);
  private waterSampler: GPUSampler | null = null;

  constructor(
    private readonly device: GPUDevice,
    private readonly water: WaterState,
    private readonly pipes: Pipelines,
    private readonly warm: WarmCounter,
  ) {}

  /**
   * 换下来的最近几片水（最多 WATER_STANDBY 片）：网格、场的贴图、绑定组留着，同一个对象再换回来不用重建、不用重传
   * （两片水来回切：战场 ↔ 营地、关卡 ↔ 据点。建一片大水面的网格 + 打包半精度贴图要几十到上百毫秒，来回切时每次都是一帧卡顿）。
   * 显存多占至多这么多片；超出的按换下来的先后丢掉
   */
  private readonly standby = new Map<WaterSurface, { vb: GPUBuffer; ib: GPUBuffer; count: number; tex: GPUTexture; group: GPUBindGroup }>();

  /** 换一片水（Renderer.setWater） */
  setWater(surface: WaterSurface | null): void {
    if (surface === this.water.surface) return;
    const device = this.device;
    const cur = this.water.surface;
    if (cur !== null && this.waterVertices !== null && this.waterIndices !== null && this.waterTexture !== null && this.waterGroup !== null) {
      this.standby.delete(cur);
      this.standby.set(cur, { vb: this.waterVertices, ib: this.waterIndices, count: this.waterIndexCount, tex: this.waterTexture, group: this.waterGroup });
      while (this.standby.size > WATER_STANDBY) {
        const [k, v] = this.standby.entries().next().value!;
        v.vb.destroy();
        v.ib.destroy();
        v.tex.destroy();
        this.standby.delete(k);
      }
    } else {
      this.waterVertices?.destroy();
      this.waterIndices?.destroy();
      this.waterTexture?.destroy();
    }
    this.waterVertices = null;
    this.waterIndices = null;
    this.waterTexture = null;
    this.waterGroup = null;
    this.waterIndexCount = 0;
    this.water.surface = surface;
    if (surface === null) return;
    const kept = this.standby.get(surface);
    if (kept !== undefined) {
      this.standby.delete(surface);
      this.waterVertices = kept.vb;
      this.waterIndices = kept.ib;
      this.waterIndexCount = kept.count;
      this.waterTexture = kept.tex;
      this.waterGroup = kept.group;
      this.waterPipeline(this.water.quality);
      return;
    }
    const f = surface.field;
    if (f.cols < 2 || f.rows < 2 || f.data.length < f.cols * f.rows * 4) throw new Error('水域场的尺寸不对');
    const mesh = buildWaterMesh(surface);
    const vb = device.createBuffer({ label: 'water vertices', size: mesh.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vb, 0, mesh.vertices as Float32Array<ArrayBuffer>);
    const ib = device.createBuffer({ label: 'water indices', size: mesh.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(ib, 0, mesh.indices as Uint32Array<ArrayBuffer>);
    const tex = device.createTexture({ label: 'water-field', size: [f.cols, f.rows], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: tex }, packWaterField(f) as Uint16Array<ArrayBuffer>, { bytesPerRow: f.cols * 8, rowsPerImage: f.rows }, [f.cols, f.rows]);
    this.warm.noteUpload('water-field', f.cols * f.rows * 8);
    this.waterVertices = vb;
    this.waterIndices = ib;
    this.waterIndexCount = mesh.indices.length;
    this.waterTexture = tex;
    this.waterUniform ??= device.createBuffer({ label: 'water', size: WATER_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.waterSampler ??= device.createSampler({ label: 'water-field', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.waterGroup = device.createBindGroup({
      label: 'water',
      layout: this.waterBindLayout(),
      entries: [
        { binding: 0, resource: { buffer: this.waterUniform } },
        { binding: 1, resource: tex.createView() },
        { binding: 2, resource: this.waterSampler },
      ],
    });
    this.waterPipeline(this.water.quality);
  }

  private waterBindLayout(): GPUBindGroupLayout {
    const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    this.waterLayout ??= this.device.createBindGroupLayout({
      label: 'water',
      entries: [
        { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
        { binding: 1, visibility: VF, texture: { sampleType: 'float' } },
        { binding: 2, visibility: VF, sampler: { type: 'filtering' } },
      ],
    });
    return this.waterLayout;
  }

  /** 这一档的水面管线（第一次要的时候异步编；编好之前返回 null） */
  waterPipeline(q: WaterQuality, mirror = false): GPURenderPipeline | null {
    const key = mirror ? `${q}:mirror` : q;
    const have = this.waterPipelines.get(key);
    if (have !== undefined) return have.pipeline;
    const entry: { pipeline: GPURenderPipeline | null } = { pipeline: null };
    this.waterPipelines.set(key, entry);
    const tier = WATER_TIERS[q];
    this.waterPipelineLayout ??= this.device.createPipelineLayout({ label: 'water', bindGroupLayouts: [this.pipes.layouts.frameMain, this.waterBindLayout()] });
    const module = this.pipes.shaderModule('water', WATER_SHADER);
    const constants: Record<string, number> = { DETAIL: tier.detail, CAUSTICS: tier.caustics ? 1 : 0, GLINTS: tier.glints ? 1 : 0, MAX_RIPPLES: tier.ripples, SHADOW_TAPS: tier.shadowTaps, MIRROR: mirror ? 1 : 0 };
    this.pipes.buildPipeline(
      `water:${key}`,
      {
        label: `water:${key}`,
        layout: this.waterPipelineLayout,
        vertex: { module, entryPoint: 'vs', constants, buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
        fragment: {
          module,
          entryPoint: 'fs',
          constants,
          targets: [
            { format: this.pipes.formats.color, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } },
            // G 缓冲：法线、深度保持水下的东西（水面切开的地方一写就会被边缘检测描成墨线）；物体 id 乘 (1 − 水的不透明度)：
            // 不透明的水底下不描边（地面网格的边、水下的坡）
            // mirror（接屏幕空间反射）：水面把自己的法线、深度、反射的量整格写进去
            mirror ? { format: this.pipes.formats.gbuf } : { format: this.pipes.formats.gbuf, blend: { color: { srcFactor: 'zero', dstFactor: 'one' }, alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' } } },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        // 做深度测试、不写深度：水下的地面、角色的腿先画好，水按透明度盖上去；水面之后的地面标记照样画在上面
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
        multisample: { count: this.pipes.formats.samples },
      },
      (p) => (entry.pipeline = p),
    );
    return null;
  }

  /** 每帧画之前调：返回这一帧画水面用的管线（没有水、关了、一条都还没编好时为 null），有的话把 uniform 传上去 */
  prepare(time: number): GPURenderPipeline | null {
    // 水面：这一档的管线（编好之前用上一条），uniform 每帧打包（时钟、涨落、涟漪在变）
    let waterPipe: GPURenderPipeline | null = null;
    if (this.water.surface !== null && this.water.enabled && this.waterGroup !== null && this.waterUniform !== null) {
      waterPipe = this.waterPipeline(this.water.quality, this.water.mirror) ?? this.waterLast;
      if (waterPipe !== null) {
        this.waterLast = waterPipe;
        this.device.queue.writeBuffer(this.waterUniform, 0, this.water.pack(this.waterData, this.water.time ?? time));
      }
    }
    return waterPipe;
  }
}
