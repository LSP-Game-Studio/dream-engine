// 逐根发丝的 GPU 一侧：每份发丝一个顶点缓冲、一个 uniform；主遍里在不透明的东西之后画，写深度，
// 多重采样时按比例盖住一部分采样点（细过一个像素的发丝；挑哪几个见 StrandLook.coverage），单采样时按抖动丢像素。没加发丝时什么都不画。
// 给了 StrandLook.merge 的，远了只画索引里头上几成、每根加粗（prepare 每帧按离镜头多远定）。
// 阴影遍里也画一次（朝着光摊开），头发的影子落在脸、脖子、衣服和它自己靠里的那几层上。
// 会动的头发：顶点带骨头号和权重（第二个顶点缓冲），骨头矩阵在 uniform 里，每帧 setBones。
import type { Pipelines } from './pipelines';
import { DEPTH_FORMAT, SHADOW_FORMAT } from './settings';
import { STRANDS_SHADER, STRANDS_SHADOW_SHADER } from './shaders';
import { STRAND_BONES, STRAND_BONE_OFFSET, STRAND_FLOATS, STRAND_VERTEX_FLOATS, STRAND_WIDEN_INDEX, STRAND_COMPACT_STRIDE, buildStrandMesh, compactStrands, packStrandLook, strandHold, strandShare } from './strands';
import type { StrandLook, StrandSet } from './strands';

/** uniform 里放受击闪的那一格（more2.w） */
const STRAND_FLASH_INDEX = 35;

export class Strands {
  readonly data = new Float32Array(STRAND_FLOATS);
  visible = true;
  /** 投不投影子 */
  castShadow = true;
  /** 这一帧画多少个索引 */
  drawn: number;
  private merge = 0;
  /** 这会儿画几根 */
  private shown = 0;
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
    /** 每根几个索引；中间那一点（没动过的空间里） */
    private readonly each: number,
    private readonly middle: readonly [number, number, number],
    /** 索引排匀了没有：没排的不能只画头上几成 */
    private readonly spread: boolean,
  ) {
    this.drawn = indexCount;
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

  /** @internal 每帧画之前：按离镜头多远定画几成 */
  prepare(eye: ArrayLike<number>, pixel: number): void {
    if (this.merge <= 0) return;
    const m = this.data, c = this.middle;
    const at = (a: number): number => m[a]! * c[0] + m[4 + a]! * c[1] + m[8 + a]! * c[2] + m[12 + a]! - eye[a]!;
    const share = strandShare(Math.max(m[19]!, m[23]!), this.merge, Math.hypot(at(0), at(1), at(2)), pixel);
    const want = Math.max(1, Math.ceil(this.strandCount * share)), n = share === 1 ? want : strandHold(this.shown, want);
    if (n === this.shown) return;
    this.shown = n;
    this.drawn = n * this.each;
    m[STRAND_WIDEN_INDEX] = this.strandCount / n;
    this.device.queue.writeBuffer(this.uniform, STRAND_WIDEN_INDEX * 4, m, STRAND_WIDEN_INDEX, 1);
  }

  setLook(o: StrandLook): void {
    const flash = this.data[STRAND_FLASH_INDEX]!;
    packStrandLook(this.data, o);
    this.data[STRAND_FLASH_INDEX] = flash;
    this.merge = this.spread ? Math.max(0, o.merge ?? 0) : 0;
    this.drawn = this.indexCount;
    this.shown = 0;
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
    const spread = (look.merge ?? 0) > 0, m = buildStrandMesh(set, spread), middle: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < set.positions.length; i++) middle[i % 3] = middle[i % 3]! + (set.positions[i]! * 3) / set.positions.length;
    const points = (this.pipes.compact ? compactStrands(m.vertices) : m.vertices) as Float32Array<ArrayBuffer>;
    const vertices = device.createBuffer({ label: 'strands-v', size: points.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertices, 0, points);
    const indices = device.createBuffer({ label: 'strands-i', size: m.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(indices, 0, m.indices);
    const skin = device.createBuffer({ label: 'strands-skin', size: m.skin.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(skin, 0, m.skin);
    const uniform = device.createBuffer({ label: 'strands-u', size: STRAND_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const group = device.createBindGroup({ label: 'strands', layout: this.bindLayout(), entries: [{ binding: 0, resource: { buffer: uniform } }] });
    const s = new Strands(this, device, vertices, indices, skin, m.indices.length, m.strands, uniform, group, (set.pointsPerStrand - 1) * 6, middle, spread);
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

  /** 头一份发丝加进来时编两条：主遍、阴影遍 */
  private ensurePipeline(): void {
    if (this.building) return;
    this.building = true;
    const samples = this.pipes.formats.samples;
    const module = this.pipes.shaderModule('strands', STRANDS_SHADER);
    const constants: Record<string, number> = { A2C: samples > 1 ? 1 : 0 };
    const F = STRAND_VERTEX_FLOATS * 4;
    const buffers: GPUVertexBufferLayout[] = [
      this.pipes.compact
        ? {
            arrayStride: STRAND_COMPACT_STRIDE,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'snorm16x4' },
              { shaderLocation: 2, offset: 20, format: 'snorm8x4' },
              { shaderLocation: 3, offset: 24, format: 'float16x4' },
            ],
          }
        : {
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
    this.buildShadow(buffers);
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

  private buildShadow(buffers: GPUVertexBufferLayout[]): void {
    const module = this.pipes.shaderModule('strands-shadow', STRANDS_SHADOW_SHADER);
    this.pipes.buildPipeline(
      'strands-shadow',
      {
        label: 'strands-shadow',
        layout: this.device.createPipelineLayout({ label: 'strands-shadow', bindGroupLayouts: [this.pipes.layouts.frameShadow, this.bindLayout()] }),
        vertex: { module, entryPoint: 'vs', buffers },
        fragment: { module, entryPoint: 'fs', targets: [] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: SHADOW_FORMAT, depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.5 },
      },
      (p) => (this.shadowPipeline = p),
    );
  }

  /** 每帧开画之前调：eye 是镜头，pixel 是一米外每像素占多少米（frame.lightDir.w） */
  prepare(eye: ArrayLike<number>, pixel: number): void {
    for (const s of this.list) if (s.visible) s.prepare(eye, pixel);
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
      pass.drawIndexed(s.drawn);
      n++;
    }
    return n;
  }
}
