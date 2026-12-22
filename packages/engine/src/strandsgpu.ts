// 逐根发丝的 GPU 一侧：每份发丝一个顶点缓冲、一个 uniform；主遍里在不透明的东西之后画，写深度，
// 多重采样时按比例随机盖住一部分采样点（细过一个像素的发丝），单采样时按抖动丢像素。没加发丝时什么都不画。
// 阴影遍里也画一次（朝着光摊开），头发的影子落在脸、脖子、衣服和它自己靠里的那几层上。
// 会动的头发：顶点带骨头号和权重（第二个顶点缓冲），骨头矩阵在 uniform 里，每帧 setBones。
import type { Pipelines } from './pipelines';
import { DEPTH_FORMAT, SHADOW_FORMAT } from './settings';
import { STRANDS_SHADER, STRANDS_SHADOW_SHADER } from './shaders';
import { STRAND_BONES, STRAND_BONE_OFFSET, STRAND_FLOATS, STRAND_VERTEX_FLOATS, buildStrandMesh, packStrandLook } from './strands';
import type { StrandLook, StrandSet } from './strands';

/** uniform 里放受击闪的那一格（more2.w） */
const STRAND_FLASH_INDEX = 35;

export class Strands {
  readonly data = new Float32Array(STRAND_FLOATS);
  visible = true;
  /** 投不投影子 */
  castShadow = true;
  /** @internal */
  constructor(
    private readonly owner: StrandsGpu,
    private readonly device: GPUDevice,
    readonly vertices: GPUBuffer,
    readonly indices: GPUBuffer,
    readonly skin: GPUBuffer,
    readonly indexCount: number,
    readonly strandCount: number,
    readonly uniform: GPUBuffer,
    readonly group: GPUBindGroup,
  ) {
    this.data.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
    for (let b = 0; b < STRAND_BONES; b++) this.data.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], STRAND_BONE_OFFSET + b * 16);
  }

  /** 这份发丝的世界矩阵（列主序 16 个数）：通常是头骨的世界矩阵乘上它静止时的逆 */
  setMatrix(m: ArrayLike<number>): void {
    this.data.set(m as ArrayLike<number>, 0);
    this.device.queue.writeBuffer(this.uniform, 0, this.data, 0, 16);
  }

  /**
   * 骨头的矩阵（列主序，每根 16 个数，从 0 号起；最多 STRAND_BONES 根，多的不要）："静止 → 现在"，
   * 和发丝的点在同一个空间里（乘在 model 矩阵之前）。0 号通常留作单位矩阵（贴着头皮的那一段）。
   */
  setBones(m: ArrayLike<number>): void {
    const n = Math.min(m.length, STRAND_BONES * 16);
    for (let i = 0; i < n; i++) this.data[STRAND_BONE_OFFSET + i] = m[i]!;
    this.device.queue.writeBuffer(this.uniform, STRAND_BONE_OFFSET * 4, this.data, STRAND_BONE_OFFSET, n);
  }

  /**
   * 受击闪：和蒙皮实例的 flash 同一个口径（正 = 打中的闪色 frame.flashColor，负 = 挨打的闪色 frame.hurtColor，0 = 不闪）。
   * 头发换成发丝之后，整个人闪的时候头不会留一块黑
   */
  get flash(): number {
    return this.data[STRAND_FLASH_INDEX]!;
  }
  set flash(v: number) {
    if (this.data[STRAND_FLASH_INDEX] === v) return;
    this.data[STRAND_FLASH_INDEX] = v;
    this.device.queue.writeBuffer(this.uniform, STRAND_FLASH_INDEX * 4, this.data, STRAND_FLASH_INDEX, 1);
  }

  setLook(o: StrandLook): void {
    const flash = this.data[STRAND_FLASH_INDEX]!;
    packStrandLook(this.data, o);
    this.data[STRAND_FLASH_INDEX] = flash;
    this.device.queue.writeBuffer(this.uniform, 0, this.data);
  }

  remove(): void {
    this.owner.drop(this);
    this.vertices.destroy();
    this.indices.destroy();
    this.skin.destroy();
    this.uniform.destroy();
  }
}

export class StrandsGpu {
  private layout: GPUBindGroupLayout | null = null;
  private pipeline: GPURenderPipeline | null = null;
  private shadowPipeline: GPURenderPipeline | null = null;
  private building = false;
  private readonly list: Strands[] = [];

  constructor(
    private readonly device: GPUDevice,
    private readonly pipes: Pipelines,
  ) {}

  get count(): number {
    return this.list.length;
  }

  private bindLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'strands',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    return this.layout;
  }

  add(set: StrandSet, look: StrandLook = {}): Strands {
    const device = this.device;
    const m = buildStrandMesh(set);
    const vertices = device.createBuffer({ label: 'strands-v', size: m.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertices, 0, m.vertices);
    const indices = device.createBuffer({ label: 'strands-i', size: m.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(indices, 0, m.indices);
    const skin = device.createBuffer({ label: 'strands-skin', size: m.skin.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(skin, 0, m.skin);
    const uniform = device.createBuffer({ label: 'strands-u', size: STRAND_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const group = device.createBindGroup({ label: 'strands', layout: this.bindLayout(), entries: [{ binding: 0, resource: { buffer: uniform } }] });
    const s = new Strands(this, device, vertices, indices, skin, m.indices.length, m.strands, uniform, group);
    s.setLook(look);
    this.list.push(s);
    this.ensurePipeline();
    return s;
  }

  /** @internal */
  drop(s: Strands): void {
    const i = this.list.indexOf(s);
    if (i >= 0) this.list.splice(i, 1);
  }

  private ensurePipeline(): void {
    if (this.pipeline !== null || this.building) return;
    this.building = true;
    const samples = this.pipes.formats.samples;
    const module = this.pipes.shaderModule('strands', STRANDS_SHADER);
    const constants: Record<string, number> = { A2C: samples > 1 ? 1 : 0 };
    const F = STRAND_VERTEX_FLOATS * 4;
    const buffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: F,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x3' },
          { shaderLocation: 3, offset: 36, format: 'float32x4' },
        ],
      },
      {
        arrayStride: 8,
        attributes: [
          { shaderLocation: 4, offset: 0, format: 'uint8x4' },
          { shaderLocation: 5, offset: 4, format: 'unorm8x4' },
        ],
      },
    ];
    const shadowModule = this.pipes.shaderModule('strands-shadow', STRANDS_SHADOW_SHADER);
    this.pipes.buildPipeline(
      'strands-shadow',
      {
        label: 'strands-shadow',
        layout: this.device.createPipelineLayout({ label: 'strands-shadow', bindGroupLayouts: [this.pipes.layouts.frameShadow, this.bindLayout()] }),
        vertex: { module: shadowModule, entryPoint: 'vs', buffers },
        fragment: { module: shadowModule, entryPoint: 'fs', targets: [] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: SHADOW_FORMAT, depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.5 },
      },
      (p) => (this.shadowPipeline = p),
    );
    this.pipes.buildPipeline(
      'strands',
      {
        label: 'strands',
        layout: this.device.createPipelineLayout({ label: 'strands', bindGroupLayouts: [this.pipes.layouts.frameMain, this.bindLayout()] }),
        vertex: {
          module,
          entryPoint: 'vs',
          constants,
          buffers,
        },
        fragment: {
          module,
          entryPoint: 'fs',
          constants,
          targets: [
            { format: this.pipes.formats.color },
            // G 缓冲也写（法线、视深）：后期的天空和体积光按视深认物体，不写的话超出头皮轮廓的发丝会被当成天空
            { format: this.pipes.formats.gbuf },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
        multisample: { count: samples },
      },
      (p) => (this.pipeline = p),
    );
  }

  /** 主遍里调（第 0 组已经是这一帧的那组）。返回画了几次 */
  draw(pass: GPURenderPassEncoder): number {
    return this.drawWith(pass, this.pipeline, false);
  }

  /** 阴影遍里调（第 0 组已经是阴影遍的那组）。返回画了几次 */
  drawShadow(pass: GPURenderPassEncoder): number {
    return this.drawWith(pass, this.shadowPipeline, true);
  }

  private drawWith(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline | null, shadow: boolean): number {
    if (pipeline === null || this.list.length === 0) return 0;
    let n = 0;
    for (const s of this.list) {
      if (!s.visible || (shadow && !s.castShadow)) continue;
      if (n === 0) pass.setPipeline(pipeline);
      pass.setBindGroup(1, s.group);
      pass.setVertexBuffer(0, s.vertices);
      pass.setVertexBuffer(1, s.skin);
      pass.setIndexBuffer(s.indices, 'uint32');
      pass.drawIndexed(s.indexCount);
      n++;
    }
    return n;
  }
}
