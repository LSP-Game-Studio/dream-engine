// 管线：绑定组布局、着色器模块、网格管线的缓存（按遍、着色器变体、顶点布局、剔除面）、固定的那几条管线（后处理、特效、叠层、泛光）。
// 管线都是异步编的：编好之前对应的字段是 null，渲染器跳过那一样不画。
import { createCompileQueue, type CompileQueue } from './compile';
import type { GpuContext } from './gpu';
import { vertexLayout } from './resources';
import { DISTORT_INSTANCE_FLOATS } from './distort';
import { FX_MESH_VERTEX_FLOATS } from './fxmesh';
import { DECAL_INSTANCE_FLOATS, DECAL_LIGHT_SHADER, DECAL_SHADER, FX_MESH_INSTANCE_FLOATS, FX_MESH_SHADER, MARK_LATE_SHADER } from './fxshaders';
import { DECAL_LAYER_FORMAT, DEPTH_FORMAT, DISTORT_FORMAT, LOCAL_FORMAT, SHADOW_FORMAT } from './settings';
import type { MeshFeature, TargetFormats } from './settings';
import {
  BAR_INSTANCE_FLOATS,
  BAR_SHADER,
  BLOOM_SHADER,
  COMPOSITE_SHADER,
  OCCLUSION_SHADER,
  DISTORT_SHADER,
  FINAL_SHADER,
  LABEL_INSTANCE_FLOATS,
  LABEL_SHADER,
  MARK_INSTANCE_FLOATS,
  MARK_SHADER,
  PARTICLE_INSTANCE_FLOATS,
  PARTICLE_SHADER,
  RIBBON_SHADER,
  RIBBON_VERTEX_FLOATS,
  SHAPE_INSTANCE_FLOATS,
  SHAPE_SHADER,
  SKY_FILL_SHADER,
  SPRITE_INSTANCE_FLOATS,
  SPRITE_SHADER,
  TEXT_INSTANCE_FLOATS,
  TEXT_SHADER,
  UI_INSTANCE_FLOATS,
  UI_SHADER,
  meshShader,
  type MeshKind,
  type MeshPass,
} from './shaders';
import { SHEER_BLEND_SHADER, SHEER_TARGETS } from './sheer';
import type { RenderStats, WarmCounter } from './stats';

export interface PipelineEntry {
  id: number;
  pipeline: GPURenderPipeline | null;
}

/** 网格管线的一种组合（材质种类、蒙皮、镂空、双面）：warm 照它把各遍的管线都建好 */
export interface MeshCombo {
  kind: MeshKind;
  skinned: boolean;
  mask: boolean;
  doubleSided: boolean;
}

/** 全部的绑定组布局 */
export interface Layouts {
  frameMain: GPUBindGroupLayout;
  frameShadow: GPUBindGroupLayout;
  material: GPUBindGroupLayout;
  /** 带远层的 pbr3（farsurface.ts）主遍的第 1 组：material 那几样 + 两套整面崖 + 参数。别的遍还是绑 material */
  materialFar: GPUBindGroupLayout;
  /** splat 材质（多层地形）的第 1 组 */
  splat: GPUBindGroupLayout;
  instance: GPUBindGroupLayout;
  skin: GPUBindGroupLayout;
  post: GPUBindGroupLayout;
  fx: GPUBindGroupLayout;
  /** 贴花第二遍的第 2 组：叠好的三张料 */
  decalLayers: GPUBindGroupLayout;
  fxTex: GPUBindGroupLayout;
  /** 图片精灵的第 2 组：图集贴图 + 采样器 */
  spriteTex: GPUBindGroupLayout;
  /** 最终遍的第 2 组：屏幕扭曲的偏移缓冲 */
  distort: GPUBindGroupLayout;
  overlay: GPUBindGroupLayout;
  bloom: GPUBindGroupLayout;
  terrain: GPUBindGroupLayout;
  ui: GPUBindGroupLayout;
}

export class Pipelines {
  readonly layouts: Layouts;
  private readonly pipelineLayouts = new Map<string, GPUPipelineLayout>();
  private readonly modules = new Map<string, GPUShaderModule>();
  private readonly pipelines = new Map<string, PipelineEntry>();
  private pending: Promise<unknown>[] = [];

  // 固定的几条管线（createFixedPipelines 建）：编好之前是 null
  compositePipeline: GPURenderPipeline | null = null;
  finalPipeline: GPURenderPipeline | null = null;
  ribbonPipeline: GPURenderPipeline | null = null;
  particlePipeline: GPURenderPipeline | null = null;
  spritePipeline: GPURenderPipeline | null = null;
  distortPipeline: GPURenderPipeline | null = null;
  markPipeline: GPURenderPipeline | null = null;
  /** 标记的后画版（有投影贴花的帧用）和投影贴花 */
  markLatePipeline: GPURenderPipeline | null = null;
  decalPipeline: GPURenderPipeline | null = null;
  /** 贴花的第二遍：叠好的料算一次光照 */
  decalLightPipeline: GPURenderPipeline | null = null;
  /** 特效网格（fxmesh.ts） */
  fxMeshPipeline: GPURenderPipeline | null = null;
  textPipeline: GPURenderPipeline | null = null;
  barPipeline: GPURenderPipeline | null = null;
  labelPipeline: GPURenderPipeline | null = null;
  shapePipeline: GPURenderPipeline | null = null;
  uiPipeline: GPURenderPipeline | null = null;
  bloomPrefilterPipeline: GPURenderPipeline | null = null;
  bloomDownPipeline: GPURenderPipeline | null = null;
  bloomUpPipeline: GPURenderPipeline | null = null;
  /** 局部曝光的三遍小图：缩小取对数、横着糊、竖着糊 */
  readonly localPipelines: (GPURenderPipeline | null)[] = [null, null, null];

  /** 遮蔽单独一遍（post.aoMode = 'ambient'） */
  occlusionPipeline: GPURenderPipeline | null = null;
  mirrorPipeline: GPURenderPipeline | null = null;
  skyFillPipeline: GPURenderPipeline | null = null;
  sheerPipeline: GPURenderPipeline | null = null;

  private readonly device: GPUDevice;

  constructor(
    private readonly gpu: GpuContext,
    private readonly stats: RenderStats,
    private readonly warm: WarmCounter,
    private readonly reportError: (message: string) => void,
    /** 渲染目标的格式和主遍的采样数（创建时定）：主遍、合成遍、泛光的管线都照它编 */
    readonly formats: TargetFormats,
    /** 主遍的着色器里不编的功能（创建选项 omit） */
    private readonly omit: ReadonlySet<MeshFeature> = new Set(),
    private readonly centroid = false,
    /** 顶点用紧凑的那种存（创建选项 compactVertices） */
    readonly compact = false,
    /** 编译的队（compile.ts）：同时编几条由它管。缺省不限 */
    readonly compile: CompileQueue = createCompileQueue(),
  ) {
    const device = gpu.device;
    this.device = device;
    const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const F = GPUShaderStage.FRAGMENT;
    this.layouts = {
      frameMain: device.createBindGroupLayout({
        label: 'frame-main',
        entries: [
          { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
          // 阴影图：一个数组，每层一张级联（只有一张时是一层）
          { binding: 1, visibility: F, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
          { binding: 2, visibility: F, sampler: { type: 'comparison' } },
          // 环境贴图（PBR 的反射）。没设环境时绑一张 1×1 的黑图
          { binding: 3, visibility: F, texture: { sampleType: 'float', viewDimension: 'cube' } },
          { binding: 4, visibility: F, sampler: { type: 'filtering' } },
          // 点光：这一帧生效的灯、分格（每格的条目 + 下标表）。片元阶段加上实例数据一共三块存储缓冲，在规范的保底值（8）以内
          { binding: 5, visibility: F, buffer: { type: 'read-only-storage' } },
          { binding: 6, visibility: F, buffer: { type: 'read-only-storage' } },
          // 天光（skylight.ts）。没开时绑一张 1×1×1 的
          { binding: 7, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
          // 点光投影（pointshadow.ts）。没开时绑一张 1×1 的
          { binding: 8, visibility: F, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        ],
      }),
      frameShadow: device.createBindGroupLayout({
        label: 'frame-shadow',
        entries: [{ binding: 0, visibility: VF, buffer: { type: 'uniform' } }],
      }),
      material: device.createBindGroupLayout({
        label: 'material',
        entries: [
          { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
          { binding: 1, visibility: F, texture: { sampleType: 'float' } },
          { binding: 2, visibility: F, sampler: { type: 'filtering' } },
          // PBR：法线贴图、遮蔽 / 粗糙度 / 金属度贴图（没给时绑平的法线和一张白的）
          { binding: 3, visibility: F, texture: { sampleType: 'float' } },
          { binding: 4, visibility: F, texture: { sampleType: 'float' } },
        ],
      }),
      materialFar: device.createBindGroupLayout({
        label: 'material-far',
        entries: [
          { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
          { binding: 2, visibility: F, sampler: { type: 'filtering' } },
          ...[1, 3, 4, 5, 6, 7, 8, 9, 10].map((binding) => ({ binding, visibility: F, texture: { sampleType: 'float' as const } })),
          { binding: 11, visibility: F, buffer: { type: 'uniform' } },
        ],
      }),
      splat: device.createBindGroupLayout({
        label: 'splat',
        entries: [
          { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
          { binding: 1, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
          { binding: 2, visibility: F, sampler: { type: 'filtering' } },
          { binding: 3, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
          { binding: 4, visibility: F, texture: { sampleType: 'float' } },
          { binding: 5, visibility: F, texture: { sampleType: 'float' } },
          { binding: 6, visibility: F, texture: { sampleType: 'float' } },
          { binding: 7, visibility: F, buffer: { type: 'uniform' } },
          { binding: 8, visibility: F, sampler: { type: 'filtering' } },
        ],
      }),
      instance: device.createBindGroupLayout({
        label: 'instance',
        entries: [
          { binding: 0, visibility: VF, buffer: { type: 'read-only-storage' } },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      }),
      skin: device.createBindGroupLayout({
        label: 'skin',
        entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }],
      }),
      post: device.createBindGroupLayout({
        label: 'post',
        entries: [
          { binding: 0, visibility: F, texture: { sampleType: 'float' } },
          { binding: 1, visibility: F, texture: { sampleType: 'float' } },
          { binding: 2, visibility: F, sampler: { type: 'filtering' } },
          { binding: 3, visibility: F, buffer: { type: 'uniform' } },
        ],
      }),
      fx: device.createBindGroupLayout({
        label: 'fx',
        entries: [{ binding: 0, visibility: F, texture: { sampleType: 'float' } }],
      }),
      decalLayers: device.createBindGroupLayout({
        label: 'decal-layers',
        entries: [0, 1, 2].map((binding) => ({ binding, visibility: F, texture: { sampleType: 'unfilterable-float' as const } })),
      }),
      distort: device.createBindGroupLayout({
        label: 'distort',
        // 最终遍读的两张小图：屏幕扭曲的偏移、局部曝光的均值
        entries: [
          { binding: 0, visibility: F, texture: { sampleType: 'float' } },
          { binding: 1, visibility: F, texture: { sampleType: 'float' } },
        ],
      }),
      overlay: device.createBindGroupLayout({
        label: 'overlay',
        entries: [
          { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
          { binding: 1, visibility: VF, texture: { sampleType: 'float' } },
          { binding: 2, visibility: F, sampler: { type: 'filtering' } },
        ],
      }),
      fxTex: device.createBindGroupLayout({
        label: 'fx-tex',
        entries: [
          { binding: 0, visibility: VF, texture: { sampleType: 'float', viewDimension: '2d-array' } },
          { binding: 1, visibility: F, sampler: { type: 'filtering' } },
          { binding: 2, visibility: VF, buffer: { type: 'uniform' } },
        ],
      }),
      spriteTex: device.createBindGroupLayout({
        label: 'sprite-tex',
        entries: [
          { binding: 0, visibility: F, texture: { sampleType: 'float' } },
          { binding: 1, visibility: F, sampler: { type: 'filtering' } },
        ],
      }),
      terrain: device.createBindGroupLayout({
        label: 'terrain',
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'unfilterable-float' } },
        ],
      }),
      bloom: device.createBindGroupLayout({
        label: 'bloom',
        entries: [
          { binding: 0, visibility: F, texture: { sampleType: 'float' } },
          { binding: 1, visibility: F, sampler: { type: 'filtering' } },
          { binding: 2, visibility: F, buffer: { type: 'uniform' } },
        ],
      }),
      // 界面层：uniform、小图图集、字形距离场、界面图集、采样器、小图位置表
      ui: device.createBindGroupLayout({
        label: 'ui',
        entries: [
          { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
          { binding: 1, visibility: VF, texture: { sampleType: 'float' } },
          { binding: 2, visibility: VF, texture: { sampleType: 'float' } },
          { binding: 3, visibility: VF, texture: { sampleType: 'float' } },
          { binding: 4, visibility: F, sampler: { type: 'filtering' } },
          { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      }),
    };
  }

  shaderModule(key: string, code: string): GPUShaderModule {
    let m = this.modules.get(key);
    if (m) return m;
    m = this.device.createShaderModule({ label: key, code });
    this.modules.set(key, m);
    this.pending.push(
      m.getCompilationInfo().then((info) => {
        const errors = info.messages.filter((x) => x.type === 'error');
        if (errors.length > 0) {
          const lines = code.split('\n');
          const text = errors
            .map((e) => `${e.lineNum}:${e.linePos} ${e.message}\n    ${lines[e.lineNum - 1] ?? ''}`)
            .join('\n');
          this.reportError(`着色器 ${key} 编译失败：\n${text}`);
        }
      }),
    );
    return m;
  }

  private pipelineLayout(pass: MeshPass, skinned: boolean, own?: 'splat' | 'materialFar'): GPUPipelineLayout {
    const key = `${pass === 'shadow' ? 'shadow' : 'main'}:${skinned ? 1 : 0}${own ? `:${own}` : ''}`;
    let l = this.pipelineLayouts.get(key);
    if (l) return l;
    const L = this.layouts;
    const groups = [pass === 'shadow' ? L.frameShadow : L.frameMain, L[own ?? 'material'], L.instance];
    if (skinned) groups.push(L.skin);
    l = this.device.createPipelineLayout({ label: key, bindGroupLayouts: groups });
    this.pipelineLayouts.set(key, l);
    return l;
  }

  /** 管线缓存：键 =（遍, 着色器变体, 顶点布局, 剔除面） */
  meshPipeline(
    pass: MeshPass,
    kind: MeshKind,
    skinned: boolean,
    mask: boolean,
    doubleSided: boolean,
    writeGbuf = true,
    decal = false,
    /** 画的是精简顶点（Mesh.depth）的那一条。没开 compactVertices 时精简顶点和完整的同一种格式，就是同一条 */
    slim = false,
    /** 薄料：主遍的换成累加的那一条（sheer.ts），阴影遍的隔着点投 */
    sheer = false,
  ): PipelineEntry {
    const F = this.formats, form = !this.compact ? 'full' : slim ? 'slim' : 'compact';
    if (sheer && pass === 'main') this.needSheer();
    // 1 采样时不透明的、写法线缓冲的那一条（主遍的 main / late / top）里不留 discard：手机和平板的显卡靠"先剔掉被挡住的像素"省力，
    // 着色器里只要有 discard，这一招对它就不管用，被挡住的墙和地面照样算一遍光（iPad Air 4 上一帧多 5.5 毫秒）。
    // 淡出、溶解中的实例另走 fade 那一列（batches.ts），那一条照旧按抖点丢
    const whole = pass === 'main' && !mask && !decal && !sheer && writeGbuf && F.samples === 1;
    const variant = `${pass}:${kind}:${skinned ? 'skinned' : 'static'}:${mask ? 'mask' : 'opaque'}${decal ? ':soft' : ''}${sheer ? ':sheer' : ''}${whole ? ':whole' : ''}${form === 'slim' ? ':slim' : ''}`;
    // 4 采样：透明度转覆盖率（镂空、溶解、淡出、细线）；1 采样没有这一招，着色器里改成按屏幕抖点丢像素
    const multisample: GPUMultisampleState = F.samples > 1 ? { count: F.samples, alphaToCoverageEnabled: true } : { count: 1 };
    const key = `${variant}:${doubleSided ? 'two-sided' : 'one-sided'}${writeGbuf ? '' : ':no-gbuf'}${decal ? ':decal' : ''}`;
    const existing = this.pipelines.get(key);
    if (existing) return existing;
    const entry: PipelineEntry = { id: this.pipelines.size, pipeline: null };
    this.pipelines.set(key, entry);

    const module = this.shaderModule(variant, meshShader({ pass, kind, skinned, mask, soft: decal, sheer, coverage: decal || sheer || whole || F.samples > 1 ? 'a2c' : 'discard', omit: this.omit, centroid: this.centroid, form }));
    const buffers = vertexLayout(form, skinned);
    const layout = this.pipelineLayout(pass, skinned, kind === 'splat' ? 'splat' : kind === 'pbr3far' ? 'materialFar' : undefined);
    let desc: GPURenderPipelineDescriptor;
    if (pass === 'shadow') {
      desc = {
        label: key,
        layout,
        vertex: { module, entryPoint: 'vs', buffers },
        fragment: { module, entryPoint: 'fs', targets: [] },
        primitive: { topology: 'triangle-list', cullMode: doubleSided ? 'none' : 'back', frontFace: 'ccw' },
        depthStencil: {
          format: SHADOW_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'less',
          depthBias: 2,
          depthBiasSlopeScale: 2.5,
        },
      };
    } else if (pass === 'outline') {
      desc = {
        label: key,
        layout,
        vertex: { module, entryPoint: 'vs', buffers },
        fragment: {
          module,
          entryPoint: 'fs',
          // 1 采样：线细到下限之后的"变淡"走混合（着色器把它放在 alpha 里；4 采样时是透明度转覆盖率，解析出来是同一个结果）。
          // 外壳线在所有不透明的东西之后画（renderer.ts 的主遍顺序），混的就是它身后的画面
          targets: [
            F.samples > 1
              ? { format: F.color }
              : { format: F.color, blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } },
            { format: F.gbuf, writeMask: 0 },
          ],
        },
        // 外壳法：只画背面，沿平滑法线外扩
        primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
        // 不能加斜率偏移：贴着轮廓的背面几乎和视线平行，斜率偏移会把线推到地面后面去
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
        multisample,
      };
    } else if (pass === 'silhouette' || pass === 'ghost') {
      desc = {
        label: key,
        layout,
        vertex: { module, entryPoint: 'vs', buffers },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: F.color }, { format: F.gbuf, writeMask: 0 }],
        },
        primitive: { topology: 'triangle-list', cullMode: doubleSided ? 'none' : 'back', frontFace: 'ccw' },
        // 剪影：只在比已经画好的场景更靠后的地方出；残影：照常被前面的东西挡住。都不写深度
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: pass === 'silhouette' ? 'greater' : 'less' },
        multisample,
      };
    } else if (sheer) {
      desc = {
        label: key,
        layout,
        vertex: { module, entryPoint: 'vs', buffers },
        fragment: { module, entryPoint: 'fs', targets: SHEER_TARGETS },
        primitive: { topology: 'triangle-list', cullMode: doubleSided ? 'none' : 'back', frontFace: 'ccw' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
        multisample: { count: F.samples },
      };
    } else if (decal) {
      // 贴花：按透明度混在已经画好的地面上；不写深度和法线缓冲，深度往镜头偏一点（贴着地不闪）
      desc = {
        label: key,
        layout,
        vertex: { module, entryPoint: 'vs', buffers },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [
            { format: F.color, blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } },
            { format: F.gbuf, writeMask: 0 },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: doubleSided ? 'none' : 'back', frontFace: 'ccw' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less', depthBias: -6, depthBiasSlopeScale: -1.5 },
        multisample: { count: F.samples },
      };
    } else {
      desc = {
        label: key,
        layout,
        vertex: { module, entryPoint: 'vs', buffers },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: F.color }, writeGbuf ? { format: F.gbuf } : { format: F.gbuf, writeMask: 0 }],
        },
        primitive: { topology: 'triangle-list', cullMode: doubleSided ? 'none' : 'back', frontFace: 'ccw' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
        multisample,
      };
    }
    this.buildPipeline(key, desc, (p) => (entry.pipeline = p));
    return entry;
  }

  buildPipeline(key: string, desc: GPURenderPipelineDescriptor, done: (p: GPURenderPipeline) => void): void {
    this.warm.notePipeline(key);
    // 从交进队里算起：还没轮到的也算"在编"
    this.stats.pendingPipelines++;
    const settle = (): void => void this.stats.pendingPipelines--;
    // 三句在轮到时一起同步执行；断了重编的话只看最后一次的错误作用域
    let checked: Promise<GPUError | null> = Promise.resolve(null);
    const created = this.compile
      .run(() => {
        this.device.pushErrorScope('validation');
        const made = this.device.createRenderPipelineAsync(desc);
        checked = this.device.popErrorScope();
        checked.catch(() => undefined); // 出错由下面的 scope 报，这里只是不让它在编完之前先算成没人接的
        return made;
      })
      .then(
        (p) => {
          settle();
          done(p);
        },
        (e: unknown) => {
          settle();
          this.reportError(`管线 ${key} 创建失败：${e instanceof Error ? e.message : String(e)}`);
        },
      );
    const scope = created
      .then(() => checked)
      .then((e) => {
        if (e) this.reportError(`管线 ${key} 验证错误：${e.message}`);
      });
    this.pending.push(created, scope);
  }

  async createFixedPipelines(): Promise<void> {
    const L = this.layouts;
    const F = this.formats;
    const postLayout = this.device.createPipelineLayout({ label: 'post', bindGroupLayouts: [L.frameMain, L.post] });
    const fxLayout = this.device.createPipelineLayout({ label: 'fx', bindGroupLayouts: [L.frameMain, L.fx, L.fxTex] });
    const composite = this.shaderModule('composite', COMPOSITE_SHADER);
    const finalLayout = this.device.createPipelineLayout({ label: 'final', bindGroupLayouts: [L.frameMain, L.post, L.distort] });
    const final = this.shaderModule('final', FINAL_SHADER);
    const distort = this.shaderModule('distort', DISTORT_SHADER);
    const ribbon = this.shaderModule('ribbon', RIBBON_SHADER);
    const particle = this.shaderModule('particle', PARTICLE_SHADER);
    // 预乘 alpha：a = 0 时就是纯加色，一条管线同时管半透明和加色
    const blend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    };
    this.buildPipeline(
      'composite',
      {
        label: 'composite',
        layout: this.device.createPipelineLayout({ label: 'composite', bindGroupLayouts: [L.frameMain, L.post, L.fx, L.fx] }),
        vertex: { module: composite, entryPoint: 'vs' },
        fragment: { module: composite, entryPoint: 'fs', targets: [{ format: F.composite }] },
      },
      (p) => (this.compositePipeline = p),
    );
    this.buildPipeline(
      'final',
      {
        label: 'final',
        layout: finalLayout,
        vertex: { module: final, entryPoint: 'vs' },
        fragment: { module: final, entryPoint: 'fs', targets: [{ format: this.gpu.format }] },
      },
      (p) => (this.finalPipeline = p),
    );
    this.buildPipeline(
      'ribbon',
      {
        label: 'ribbon',
        layout: fxLayout,
        vertex: {
          module: ribbon,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: RIBBON_VERTEX_FLOATS * 4,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x2' },
                { shaderLocation: 2, offset: 20, format: 'float32x4' },
                { shaderLocation: 3, offset: 36, format: 'float32x4' },
                { shaderLocation: 4, offset: 52, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: { module: ribbon, entryPoint: 'fs', targets: [{ format: F.composite, blend }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      },
      (p) => (this.ribbonPipeline = p),
    );
    this.buildPipeline(
      'particle',
      {
        label: 'particle',
        layout: fxLayout,
        vertex: {
          module: particle,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: PARTICLE_INSTANCE_FLOATS * 4,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
                { shaderLocation: 2, offset: 32, format: 'float32x4' },
                { shaderLocation: 3, offset: 48, format: 'float32x4' },
                { shaderLocation: 4, offset: 64, format: 'float32x4' },
                { shaderLocation: 5, offset: 80, format: 'float32x4' },
                { shaderLocation: 6, offset: 96, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: { module: particle, entryPoint: 'fs', targets: [{ format: F.composite, blend }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.particlePipeline = p),
    );
    // 图片精灵：每个实例一个四边形，和粒子一样预乘输出（一条管线管半透明和加色）
    this.buildPipeline(
      'sprite',
      {
        label: 'sprite',
        layout: this.device.createPipelineLayout({ label: 'sprite', bindGroupLayouts: [L.frameMain, L.fx, L.spriteTex] }),
        vertex: {
          module: this.shaderModule('sprite', SPRITE_SHADER),
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: SPRITE_INSTANCE_FLOATS * 4,
              stepMode: 'instance',
              attributes: [0, 1, 2, 3, 4, 5, 6].map((i) => ({ shaderLocation: i, offset: i * 16, format: 'float32x4' as const })),
            },
          ],
        },
        fragment: { module: this.shaderModule('sprite', SPRITE_SHADER), entryPoint: 'fs', targets: [{ format: F.composite, blend }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.spritePipeline = p),
    );
    // 屏幕扭曲：扭曲精灵加色画进偏移缓冲（两个通道）
    this.buildPipeline(
      'distort',
      {
        label: 'distort',
        layout: this.device.createPipelineLayout({ label: 'distort', bindGroupLayouts: [L.frameMain] }),
        vertex: {
          module: distort,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: DISTORT_INSTANCE_FLOATS * 4,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
                { shaderLocation: 2, offset: 32, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module: distort,
          entryPoint: 'fs',
          targets: [{ format: DISTORT_FORMAT, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } }],
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.distortPipeline = p),
    );

    // 每实例一行 vec4 的四边形（地面标记、伤害数字、血条共用这种顶点布局）
    const quadInstances = (floats: number): GPUVertexBufferLayout => ({
      arrayStride: floats * 4,
      stepMode: 'instance',
      attributes: Array.from({ length: floats / 4 }, (_, i) => ({
        shaderLocation: i,
        offset: i * 16,
        format: 'float32x4' as const,
      })),
    });
    const mark = this.shaderModule('mark', MARK_SHADER);
    this.buildPipeline(
      'mark',
      {
        label: 'mark',
        layout: this.device.createPipelineLayout({ label: 'mark', bindGroupLayouts: [L.frameMain, L.terrain, L.fxTex] }),
        vertex: { module: mark, entryPoint: 'vs', buffers: [quadInstances(MARK_INSTANCE_FLOATS)] },
        fragment: {
          module: mark,
          entryPoint: 'fs',
          targets: [{ format: F.color, blend }, { format: F.gbuf, writeMask: 0 }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        // 做深度测试、不写深度：角色和摆件挡住标记，标记不挡任何东西
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
        multisample: { count: F.samples },
      },
      (p) => (this.markPipeline = p),
    );
    this.meshFxPipelines = () => {
      const module = this.shaderModule('fx-mesh', FX_MESH_SHADER);
      this.buildPipeline(
        'fx-mesh',
        {
          label: 'fx-mesh',
          layout: fxLayout,
          vertex: {
            module,
            entryPoint: 'vs',
            buffers: [
              {
                arrayStride: FX_MESH_VERTEX_FLOATS * 4,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x3' },
                  { shaderLocation: 2, offset: 24, format: 'float32x2' },
                ],
              },
              {
                arrayStride: FX_MESH_INSTANCE_FLOATS * 4,
                stepMode: 'instance',
                attributes: Array.from({ length: FX_MESH_INSTANCE_FLOATS / 4 }, (_, i) => ({ shaderLocation: i + 3, offset: i * 16, format: 'float32x4' as const })),
              },
            ],
          },
          fragment: { module, entryPoint: 'fs', targets: [{ format: F.composite, blend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        },
        (p) => (this.fxMeshPipeline = p),
      );
    };
    this.fxPipelines = () => {
      // 投影贴花和标记的后画版：头一次有贴花时才编（不用的游戏一条都不多）
      const decal = this.shaderModule('decal', DECAL_SHADER);
      this.buildPipeline(
        'decal',
        {
          label: 'decal',
          layout: fxLayout,
          vertex: { module: decal, entryPoint: 'vs', buffers: [quadInstances(DECAL_INSTANCE_FLOATS)] },
          fragment: { module: decal, entryPoint: 'fs', targets: [0, 1, 2].map(() => ({ format: DECAL_LAYER_FORMAT, blend })) },
          // 只画盒子的背面：镜头在盒子里也看得见，每个像素只算一次
          primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
        },
        (p) => (this.decalPipeline = p),
      );
      const lit = this.shaderModule('decal-light', DECAL_LIGHT_SHADER);
      this.buildPipeline(
        'decal-light',
        {
          label: 'decal-light',
          layout: this.device.createPipelineLayout({ label: 'decal-light', bindGroupLayouts: [L.frameMain, L.fx, L.decalLayers] }),
          vertex: { module: lit, entryPoint: 'vs' },
          fragment: { module: lit, entryPoint: 'fs', targets: [{ format: F.color, blend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        },
        (p) => (this.decalLightPipeline = p),
      );
      const late = this.shaderModule('mark-late', MARK_LATE_SHADER);
      this.buildPipeline(
        'mark-late',
        {
          label: 'mark-late',
          layout: this.device.createPipelineLayout({ label: 'mark-late', bindGroupLayouts: [L.frameMain, L.terrain, L.fxTex, L.fx] }),
          vertex: { module: late, entryPoint: 'vs', buffers: [quadInstances(MARK_INSTANCE_FLOATS)] },
          fragment: { module: late, entryPoint: 'fs', targets: [{ format: F.color, blend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        },
        (p) => (this.markLatePipeline = p),
      );
    };
    const overlayLayout = this.device.createPipelineLayout({ label: 'overlay', bindGroupLayouts: [L.frameMain, L.overlay] });
    const text = this.shaderModule('float-text', TEXT_SHADER);
    this.buildPipeline(
      'float-text',
      {
        label: 'float-text',
        layout: overlayLayout,
        vertex: { module: text, entryPoint: 'vs', buffers: [quadInstances(TEXT_INSTANCE_FLOATS)] },
        fragment: { module: text, entryPoint: 'fs', targets: [{ format: this.gpu.format, blend }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.textPipeline = p),
    );
    const bar = this.shaderModule('bar', BAR_SHADER);
    this.buildPipeline(
      'bar',
      {
        label: 'bar',
        layout: overlayLayout,
        vertex: { module: bar, entryPoint: 'vs', buffers: [quadInstances(BAR_INSTANCE_FLOATS)] },
        fragment: { module: bar, entryPoint: 'fs', targets: [{ format: this.gpu.format, blend }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.barPipeline = p),
    );
    const label = this.shaderModule('label', LABEL_SHADER);
    this.buildPipeline(
      'label',
      {
        label: 'label',
        layout: overlayLayout,
        vertex: { module: label, entryPoint: 'vs', buffers: [quadInstances(LABEL_INSTANCE_FLOATS)] },
        fragment: { module: label, entryPoint: 'fs', targets: [{ format: this.gpu.format, blend }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.labelPipeline = p),
    );
    const shape = this.shaderModule('shape', SHAPE_SHADER);
    this.buildPipeline(
      'shape',
      {
        label: 'shape',
        layout: overlayLayout,
        vertex: { module: shape, entryPoint: 'vs', buffers: [quadInstances(SHAPE_INSTANCE_FLOATS)] },
        fragment: { module: shape, entryPoint: 'fs', targets: [{ format: this.gpu.format, blend }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.shapePipeline = p),
    );
    const uiModule = this.shaderModule('ui', UI_SHADER);
    this.buildPipeline(
      'ui',
      {
        label: 'ui',
        layout: this.device.createPipelineLayout({ label: 'ui', bindGroupLayouts: [L.ui] }),
        vertex: { module: uiModule, entryPoint: 'vs', buffers: [quadInstances(UI_INSTANCE_FLOATS)] },
        fragment: { module: uiModule, entryPoint: 'fs', targets: [{ format: this.gpu.format, blend }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      (p) => (this.uiPipeline = p),
    );
    const bloomLayout =this.device.createPipelineLayout({ label: 'bloom', bindGroupLayouts: [L.bloom] });
    const bloom = this.shaderModule('bloom', BLOOM_SHADER);
    const bloomPipeline = (key: string, entryPoint: string, additive: boolean, done: (p: GPURenderPipeline) => void, format: GPUTextureFormat = F.composite): void => {
      const target: GPUColorTargetState = additive
        ? {
            format: F.composite,
            blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } },
          }
        : { format };
      this.buildPipeline(
        key,
        {
          label: key,
          layout: bloomLayout,
          vertex: { module: bloom, entryPoint: 'vs' },
          fragment: { module: bloom, entryPoint, targets: [target] },
        },
        done,
      );
    };
    bloomPipeline('bloom-prefilter', 'fsPrefilter', false, (p) => (this.bloomPrefilterPipeline = p));
    bloomPipeline('bloom-down', 'fsDown', false, (p) => (this.bloomDownPipeline = p));
    bloomPipeline('bloom-up', 'fsUp', true, (p) => (this.bloomUpPipeline = p));
    for (const [i, entry] of ['fsLocal', 'fsLocalH', 'fsLocalV'].entries()) bloomPipeline(`local-${i}`, entry, false, (p) => (this.localPipelines[i] = p), LOCAL_FORMAT);
    await this.ready();
  }

  private meshFxPipelines: (() => void) | null = null;
  /** 特效网格的管线：头一次有特效网格时才编 */
  needFxMesh(): void {
    this.meshFxPipelines?.();
    this.meshFxPipelines = null;
  }
  private fxPipelines: (() => void) | null = null;
  /** 遮蔽单独一遍的管线：头一次用到才编；编好了没有 */
  needOcclusion(): boolean {
    if (!this.occlusionAsked) {
      this.occlusionAsked = true;
      const module = this.shaderModule('occlusion', OCCLUSION_SHADER);
      this.buildPipeline(
        'occlusion',
        {
          label: 'occlusion',
          layout: this.device.createPipelineLayout({ label: 'occlusion', bindGroupLayouts: [this.layouts.frameMain, this.layouts.post] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format: LOCAL_FORMAT }] },
        },
        (p) => (this.occlusionPipeline = p),
      );
    }
    return this.occlusionPipeline !== null;
  }
  private occlusionAsked = false;
  /** 雨后地面的倒影单独一遍（weather.pools）：头一次用到才编；没编好时合成遍自己走一条反射线 */
  needMirror(): boolean {
    if (!this.mirrorAsked) {
      this.mirrorAsked = true;
      const module = this.shaderModule('composite', COMPOSITE_SHADER);
      this.buildPipeline(
        'mirror',
        {
          label: 'mirror',
          layout: this.device.createPipelineLayout({ label: 'mirror', bindGroupLayouts: [this.layouts.frameMain, this.layouts.post] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fsMirror', targets: [{ format: LOCAL_FORMAT }] },
        },
        (p) => (this.mirrorPipeline = p),
      );
    }
    return this.mirrorPipeline !== null;
  }
  private mirrorAsked = false;
  /** 薄料盖到画面上的那一步（sheer.ts）：头一次有薄料时才编 */
  needSheer(): boolean {
    if (!this.sheerAsked) {
      this.sheerAsked = true;
      const module = this.shaderModule('sheer-blend', SHEER_BLEND_SHADER);
      this.buildPipeline(
        'sheer-blend',
        {
          label: 'sheer-blend',
          layout: this.device.createPipelineLayout({ label: 'sheer-blend', bindGroupLayouts: [this.layouts.frameMain, this.layouts.distort] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format: this.formats.composite, blend: { color: { srcFactor: 'one', dstFactor: 'src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }] },
          primitive: { topology: 'triangle-list' },
        },
        (p) => (this.sheerPipeline = p),
      );
    }
    return this.sheerPipeline !== null;
  }
  private sheerAsked = false;
  /** 主遍里垫的天（SKY_FILL_SHADER）：头一次画天才编；没编好就先不垫 */
  needSkyFill(): boolean {
    if (!this.skyFillAsked) {
      this.skyFillAsked = true;
      const module = this.shaderModule('sky-fill', SKY_FILL_SHADER), F = this.formats;
      this.buildPipeline(
        'sky-fill',
        {
          label: 'sky-fill',
          layout: this.device.createPipelineLayout({ label: 'sky-fill', bindGroupLayouts: [this.layouts.frameMain] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format: F.color }, { format: F.gbuf, writeMask: 0 }] },
          primitive: { topology: 'triangle-list' },
          depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
          multisample: { count: F.samples },
        },
        (p) => (this.skyFillPipeline = p),
      );
    }
    return this.skyFillPipeline !== null;
  }
  private skyFillAsked = false;
  /** 投影贴花要用的管线：没建过就开始建（异步，编好之前不画） */
  needDecals(): void {
    this.fxPipelines?.();
    this.fxPipelines = null;
  }

  /** 等所有在编译的管线就绪（Renderer.ready 调它） */
  async ready(): Promise<void> {
    while (this.pending.length > 0) {
      const p = this.pending;
      this.pending = [];
      await Promise.all(p);
    }
  }
}
