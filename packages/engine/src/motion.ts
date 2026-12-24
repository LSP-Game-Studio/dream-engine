// 运动矢量：每个像素上一帧在屏幕上的哪里。给时间上要用到上一帧画面的后处理用（重投影、时间上的降噪）。
// 做法：多画一遍不透明的网格，顶点着色器里各算一次这一帧和上一帧的位置（上一帧的实例变换、骨骼矩阵、相机各留一份）。
// 缺省不开（RendererOptions.motionVectors）；不开时这个文件里的东西一样都不建。
//
// 这一版没有覆盖的：逐根的发丝、粒子、水面、半透明的东西——它们所在的像素记的是身后不透明表面（或者背景）的运动。

import type { BatchSet } from './batches';
import type { Layouts as PipelineLayouts } from './pipelines';
import { vertexLayout } from './resources';
import { motionBackgroundShader, motionShader, moversShader } from './shaders';
import type { VertexForm } from './shaders';

/** rg：这个像素上一帧在哪（uv 的偏移，y 向下：上一帧的 uv = 这一帧的 uv + rg）；b：这个值可不可信（第一帧、缓冲刚重建时是 0） */
export const MOTION_FORMAT: GPUTextureFormat = 'rgba16float';
const MOTION_DEPTH: GPUTextureFormat = 'depth32float';
const UNIFORM_FLOATS = 16 * 4 + 4;

/** 一帧里动过的缓冲段（起点、长度，字节），给 movers 模式只拷动过的 */
export interface DirtyRanges {
  instances: number[];
  joints: number[];
}

export class MotionGpu {
  private readonly layout: GPUBindGroupLayout;
  private readonly uniform: GPUBuffer;
  private readonly data = new Float32Array(UNIFORM_FLOATS);
  private readonly prevViewProj = new Float32Array(16);
  private readonly staticPipe: GPURenderPipeline;
  private readonly skinnedPipe: GPURenderPipeline;
  private readonly backgroundPipe: GPURenderPipeline | null;
  private texture: GPUTexture | null = null;
  private depth: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private prevInstances: GPUBuffer | null = null;
  private prevJoints: GPUBuffer | null = null;
  private group: GPUBindGroup | null = null;
  private last: { instances: GPUBuffer; joints: GPUBuffer } | null = null;
  private readonly lastViewProj = new Float32Array(16);
  /**
   * 参照帧由外面定：开着时每帧画完不再自动把"这一帧"记成参照，运动矢量一直相对上一次 latch() 的那一帧。
   * 给不是每帧都取画面的后处理用（隔几帧取一次时，要的是相对上次取走那一帧的位移，不是相对上一帧的）
   */
  hold = false;
  /** 上一帧的那几份是不是这一帧能用的（第一帧、缓冲重建之后的那一帧不能） */
  private valid = false;
  /** 这一帧的运动矢量（画完这一帧之后可读）。没画过是 null */
  view: GPUTextureView | null = null;

  constructor(
    private readonly device: GPUDevice,
    layouts: PipelineLayouts,
    /**
     * 只画动了的东西（时间抗锯齿用，见 shaders.ts 的 moversShader）：不画背景，没动的批次不画，上一帧的缓冲只拷动过的段。
     * 没画到的像素是 0，由用的人拿深度反推
     */
    private readonly movers = false,
    /** 顶点怎么存（创建选项 compactVertices） */
    form: VertexForm = 'full',
  ) {
    this.layout = device.createBindGroupLayout({
      label: 'motion',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.uniform = device.createBuffer({ label: 'motion', size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const pipe = (skinned: boolean): GPURenderPipeline => {
      const module = device.createShaderModule({ label: `motion:${skinned ? 'skinned' : 'static'}`, code: movers ? moversShader(skinned, form) : motionShader(skinned, form) });
      const groups = [this.layout, layouts.material, layouts.instance];
      if (skinned) groups.push(layouts.skin);
      return device.createRenderPipeline({
        label: `motion:${skinned ? 'skinned' : 'static'}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: groups }),
        vertex: { module, entryPoint: 'vs', buffers: vertexLayout(form, skinned) },
        fragment: { module, entryPoint: 'fs', targets: [{ format: MOTION_FORMAT }] },
        // 不剔除：双面的料子不另编一条，多画的背面被深度挡掉
        primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
        depthStencil: { format: MOTION_DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
      });
    };
    this.staticPipe = pipe(false);
    this.skinnedPipe = pipe(true);
    if (movers) {
      this.backgroundPipe = null;
      return;
    }
    const background = device.createShaderModule({ label: 'motion:background', code: motionBackgroundShader() });
    this.backgroundPipe = device.createRenderPipeline({
      label: 'motion:background',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module: background, entryPoint: 'vs' },
      fragment: { module: background, entryPoint: 'fs', targets: [{ format: MOTION_FORMAT }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: MOTION_DEPTH, depthWriteEnabled: false, depthCompare: 'always' },
    });
  }

  /** 这一帧的那一遍。instances / joints 是这一帧已经上传好的缓冲（要有 COPY_SRC）；viewProj 是这一帧的相机 */
  draw(
    encoder: GPUCommandEncoder,
    width: number,
    height: number,
    viewProj: Float32Array,
    instances: GPUBuffer,
    joints: GPUBuffer,
    batches: BatchSet,
    instanceGroup: GPUBindGroup,
    skinGroup: GPUBindGroup,
    /** movers 模式：错开了的视图投影（和主遍光栅化到同一批像素）、这一帧的序号、这一帧上传过的段 */
    sparse: { raster: Float32Array; clock: number; dirty: DirtyRanges } | null = null,
    timestampWrites?: GPURenderPassTimestampWrites,
  ): void {
    const device = this.device;
    if (!this.texture || this.texture.width !== width || this.texture.height !== height) {
      this.texture?.destroy();
      this.depth?.destroy();
      this.texture = device.createTexture({ label: 'motion', size: [width, height], format: MOTION_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      this.depth = device.createTexture({ label: 'motion-depth', size: [width, height], format: MOTION_DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      this.view = this.texture.createView();
      this.depthView = this.depth.createView();
      this.valid = false;
    }
    if (!this.prevInstances || this.prevInstances.size !== instances.size || !this.prevJoints || this.prevJoints.size !== joints.size) {
      this.prevInstances?.destroy();
      this.prevJoints?.destroy();
      this.prevInstances = device.createBuffer({ label: 'motion-prev-instances', size: instances.size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.prevJoints = device.createBuffer({ label: 'motion-prev-joints', size: joints.size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.group = device.createBindGroup({
        label: 'motion',
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: this.uniform } },
          { binding: 1, resource: { buffer: this.prevInstances } },
          { binding: 2, resource: { buffer: this.prevJoints } },
        ],
      });
      this.valid = false;
    }
    const d = this.data;
    d.set(viewProj, 0);
    d.set(this.valid ? this.prevViewProj : viewProj, 16);
    // 背景（没画到东西的像素）：这一帧的裁剪坐标 → 上一帧的裁剪坐标
    if (!invert4(INVERSE, viewProj)) INVERSE.set(IDENTITY4);
    multiply4(REPROJECT, this.valid ? this.prevViewProj : viewProj, INVERSE);
    d.set(REPROJECT, 32);
    d[48] = this.valid ? 1 : 0;
    d.set(sparse?.raster ?? viewProj, 52);
    device.queue.writeBuffer(this.uniform, 0, d);

    const pass = encoder.beginRenderPass({
      label: 'motion',
      colorAttachments: [{ view: this.view!, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
      depthStencilAttachment: { view: this.depthView!, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      ...(timestampWrites ? { timestampWrites } : {}),
    });
    pass.setBindGroup(0, this.group!);
    if (this.backgroundPipe) {
      pass.setPipeline(this.backgroundPipe);
      pass.draw(3);
    }
    pass.setBindGroup(2, instanceGroup);
    pass.setBindGroup(3, skinGroup);
    batches.drawMotion(pass, this.staticPipe, this.skinnedPipe, sparse ? sparse.clock : undefined);
    pass.end();

    this.last = { instances, joints };
    this.lastViewProj.set(viewProj);
    // 这一帧的留给下一帧（参照帧由外面定的时候，只有第一帧自己记）
    if (this.valid && sparse && !this.hold) {
      const copy = (from: GPUBuffer, to: GPUBuffer, r: number[]): void => {
        for (let i = 0; i < r.length; i += 2) encoder.copyBufferToBuffer(from, r[i]!, to, r[i]!, r[i + 1]!);
      };
      copy(instances, this.prevInstances!, sparse.dirty.instances);
      copy(joints, this.prevJoints!, sparse.dirty.joints);
      this.prevViewProj.set(viewProj);
    } else if (!this.hold || !this.valid) {
      encoder.copyBufferToBuffer(instances, 0, this.prevInstances!, 0, instances.size);
      encoder.copyBufferToBuffer(joints, 0, this.prevJoints!, 0, joints.size);
      this.prevViewProj.set(viewProj);
      this.valid = true;
    }
  }

  /** 把刚画完的这一帧记成参照帧（hold 开着时用）。要在下一帧开始写实例和骨骼之前调 */
  latch(device: GPUDevice): void {
    const last = this.last;
    if (!last || !this.prevInstances || !this.prevJoints || this.prevInstances.size !== last.instances.size || this.prevJoints.size !== last.joints.size) return;
    const encoder = device.createCommandEncoder({ label: 'motion-latch' });
    encoder.copyBufferToBuffer(last.instances, 0, this.prevInstances, 0, last.instances.size);
    encoder.copyBufferToBuffer(last.joints, 0, this.prevJoints, 0, last.joints.size);
    device.queue.submit([encoder.finish()]);
    this.prevViewProj.set(this.lastViewProj);
  }

  /** 上一帧的不能用了（这一帧没画、隔了几帧才再画）：下一次整份重拷 */
  invalidate(): void {
    this.valid = false;
  }

  destroy(): void {
    this.texture?.destroy();
    this.depth?.destroy();
    this.prevInstances?.destroy();
    this.prevJoints?.destroy();
    this.uniform.destroy();
  }
}

const IDENTITY4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const INVERSE = new Float32Array(16);
const REPROJECT = new Float32Array(16);

/** out = a × b（列主序） */
export function multiply4(out: Float32Array, a: ArrayLike<number>, b: ArrayLike<number>): void {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
    }
  }
}

/** 一般的 4×4 求逆。不可逆时返回 false、out 不动 */
export function invert4(out: Float32Array, m: ArrayLike<number>): boolean {
  const a00 = m[0]!, a01 = m[1]!, a02 = m[2]!, a03 = m[3]!, a10 = m[4]!, a11 = m[5]!, a12 = m[6]!, a13 = m[7]!;
  const a20 = m[8]!, a21 = m[9]!, a22 = m[10]!, a23 = m[11]!, a30 = m[12]!, a31 = m[13]!, a32 = m[14]!, a33 = m[15]!;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!(Math.abs(det) > 1e-30)) return false;
  const k = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * k;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * k;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * k;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * k;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * k;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * k;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * k;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * k;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * k;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * k;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * k;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * k;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * k;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * k;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * k;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * k;
  return true;
}
