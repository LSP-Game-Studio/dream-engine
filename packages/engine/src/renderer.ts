// 渲染器：前向渲染、卡通明暗、两种描边、正交阴影图（一张，或者由近到远几张级联）、4×MSAA + HDR 后处理、最小特效。
//
// 一帧的流程：
//   1. 阴影遍       —— 深度图，静态 + 蒙皮投影体（shadow.cascades > 1 时每张级联一遍，画进阴影图数组的各层）
//   2. 主遍         —— 4×MSAA，输出 HDR 颜色 + G 缓冲（视图法线 xy, 1/深度, 物体 id）。顺序：
//                      场景（不算角色的静态实例）→ 剪影（登记过的角色被场景挡住的部分，深度取"大于"、不写深度）
//                      → 角色（蒙皮实例、标了外壳描边的、登记了剪影的）→ 淡出中的实例 → 外壳描边
//                      → 地面标记（做深度测试、不写深度、不写 G 缓冲）→ 残影。点光在这一遍的卡通明暗里算
//   3. 合成遍       —— 已解析的颜色上叠边缘检测墨线，然后画拖尾、光束和粒子（对 G 缓冲手动做深度测试）
//   4. 泛光         —— 开着时：取 HDR 亮部，逐级缩小再放大（几个小遍）
//   5. 最终遍       —— 叠泛光、色调映射、调色、暗角，写到画布；然后在画布上直接画头顶血条和伤害数字（不被调色压）
//
// 这个文件是总管：拿着全部状态，按上面的顺序把一帧串起来。拆出去的部分：
//   settings.ts 设置项 · stats.ts 读数和热身的账 · mesh.ts 材质和网格 · instance.ts 实例 · pipelines.ts 布局和管线 ·
//   targets.ts 渲染目标 · batches.ts 批次、剔除、按批次绘制 · frame.ts 帧 uniform · fxgpu.ts 特效和地面标记的缓冲与贴图 ·
//   watergpu.ts 水面 · overlaygpu.ts 贴图标签、屏幕形状、界面层的同步
import { compileJobs, createCompileQueue } from './compile';
import { CloudSeaGpu, type CloudSea, defaultCloudSea } from './cloudsea';
import type { MaterialData, MeshData, ModelData, TextureData, Vec3 } from '@dream/format';
import { WorldBarSystem } from './bars';
import { BatchSet } from './batches';
import { LabelSystem } from './labels';
import { SpriteGpu } from './spritegpu';
import { SpriteSystem } from './sprites';
import { ShapeSystem } from './shapes';
import { BeamSystem } from './beams';
import { StrandsGpu } from './strandsgpu';
import { TopDownCamera } from './camera';
import { DEBRIS_MATERIALS, DEBRIS_VARIANTS, DebrisSystem, debrisMesh } from './debris';
import type { DebrisKind } from './debris';
import { DecalSystem } from './decals';
import { PALETTE } from './color';
import { extractFrustumPlanes, sphereInFrustum } from './cull';
import { AfterImageSystem, packFlat } from './flat';
import { FloatTextSystem } from './floattext';
import { writeFrameUniforms, type FrameUniforms } from './frame';
import { ParticleSystem, TrailSystem } from './fx';
import { FxAtlas } from './fxatlas';
import type { FxTextureSet } from './fxatlas';
import { FxGpu } from './fxgpu';
import { FxMeshSystem } from './fxmesh';
import { StrokeSystem } from './strokes';
import { DISTORT_INSTANCE_FLOATS, DISTORT_MAX, DistortSystem } from './distort';
import { GradePulse } from './gradepulse';
import { UiLayer } from './ui';
import type { GpuContext } from './gpu';
import { InstanceList } from './instance-list';
import { Instance, SkinnedInstance } from './instance';
import type { GhostPalette, InstanceOptions, SkinnedInstanceOptions } from './instance';
import { LIGHT_GRID_FLOATS, PointLightSystem } from './lights';
import { GroundMarkSystem } from './marks';
import { Material, Mesh, isPbrMaterial, omittedUses } from './mesh';
import type { MaterialOptions, MeshPart, Model, SplatOptions, Texture } from './mesh';
import { OverlayGpu } from './overlaygpu';
import { Pipelines } from './pipelines';
import type { MeshCombo } from './pipelines';
import { MARK_GRID, sampleTerrain } from './terrain';
import type { TerrainGrid } from './terrain';
import { isKtx2 } from './ktx2';
import { GpuTexEncoder, blockChainBytes, type GpuBlock } from './texgpu';
import type { BlockCaps } from './ktx2';
import { bytesOf, compactMesh, hashBytes, packMesh, shortIndices, type PackedMesh } from './meshpack';
import { MipGenerator, SKIN_STRIDE, blockBytes, maxJointIndex, textureBytes, uploadBlocks, uploadPixels, uploadRgbaLevels, uploadTexture } from './resources';
import { TextureCompressor, defaultWorkerCount, pickBlockFormat } from './texcompress';
import type { TexWorkerLike } from './texcompress';
import type { TexResult } from './texjob';
import { DirtyBlocks } from './dirty';
import { Skylight, defaultSkylight } from './skylight';
import type { SkylightSettings } from './skylight';
import { MAX_MATERIAL_KINDS, SHADOW_FORMAT, pickTargetFormats, defaultEnv, defaultFog, defaultHaze, defaultLight, defaultOutline, defaultPost, defaultShadow, defaultToon } from './settings';
import type { BloomSettings, EnvSettings, FogSettings, HazeSettings, LightSettings, MaterialKind, MeshFeature, OutlineSettings, PostSettings, RendererOptions, ShadowSettings, TargetFormats, ToonSettings } from './settings';
import { packHalfRgba } from './envmap';
import type { EnvMapData } from './envmap';
import { MAX_SHADOW_CASCADES, copyFit, fitDrift, fitShadow, fitShadowCascades, type ShadowFit } from './shadow';
import { createQuality } from './quality';
import type { QualityController, WindowLike } from './quality';
import { WarmCounter, createRenderStats } from './stats';
import type { RenderStats, WarmEvent } from './stats';
import { sheerLayer } from './sheer';
import { createTargets, decalLayers, mirrorLayer, occlusionLayer, type Targets } from './targets';
import { WaterState } from './water';
import type { WaterSurface } from './water';
import { WaterGpu } from './watergpu';
import { MotionGpu } from './motion';
import type { DirtyRanges } from './motion';
import { TaaGpu, defaultTaa, offsetProjection, taaJitter } from './taa';
import type { TaaSettings } from './taa';
import { POINT_SHADOW_FACES, POINT_SHADOW_MAX, PointShadowGpu, pointDepth, pointFaceMatrix, pointGuard } from './pointshadow';
import { BAR_INSTANCE_FLOATS, FRAME, FRAME_FLOATS, TRAMPLE_MAX, LIGHT_GRID_U32, MAX_POINT_LIGHTS, POINT_LIGHT_FLOATS, INSTANCE_FLOATS, OVERLAY_FLOATS, PARTICLE_INSTANCE_FLOATS, POST_FLOATS, TEXT_INSTANCE_FLOATS } from './shaders';

const FLAG_HULL = 1;
const FLAG_RIM = 2;
/** 边缘检测不写法线 */
const FLAG_NO_NORMAL_EDGE = 4;
/** 边缘检测不描内部的深度边 */
const FLAG_NO_DEPTH_EDGE = 8;
/** 不印投影贴花（角色） */
const FLAG_NO_DECAL = 16;

/** 隔几帧才画的阴影图：取景挪了超过半边长的这个比例就提前重画（取景自带约 4% 的余量） */
const SHADOW_DRIFT = 0.03;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** 按遍量显卡时间（RendererOptions.passTiming）时一帧最多量几遍：阴影、主遍、合成、扭曲、最终 + 泛光的各级 */
const MAX_TIMED_PASSES = 24;

/** 几处共用的一张贴图（创建选项 shareTextures） */
interface SharedTexture {
  readonly key: string;
  users: number;
  readonly texture: Promise<Texture>;
}

export class Renderer {
  readonly device: GPUDevice;
  readonly camera = new TopDownCamera();
  readonly trails = new TrailSystem();
  readonly particles: ParticleSystem;
  /** 地面标记：预警圈、环、扇形、矩形、落点 */
  readonly marks = new GroundMarkSystem();
  /** 投影贴花：血、焦痕、裂纹、霜，贴得住坡、台阶和石头，不印到角色身上。写实画面用（见 decals.ts）。一个都没有时不花任何东西 */
  readonly decals = new DecalSystem();
  /** 特效网格：半球、圆柱、圆锥、螺旋带、月牙、平环（菲涅尔 × 滚动的纹 × 侵蚀），见 fxmesh.ts。一个都没有时不花任何东西 */
  readonly fxMeshes = new FxMeshSystem();
  /** 网格碎块：崩开的石头、木条、铁片、骨头，会弹会滚、躺一阵沉进地里，见 debris.ts。一块都没有时不花任何东西 */
  readonly debris = new DebrisSystem({
    builtin: (kind) => this.debrisMeshes(kind),
    spawn: (mesh, o) => this.addStatic(mesh, o),
    ground: (x, z) => (this.terrain !== null ? sampleTerrain(this.terrain, x, z) : 0),
  });
  private readonly builtinDebris = new Map<DebrisKind, Mesh[]>();
  private debrisMeshes(kind: DebrisKind): Mesh[] {
    let list = this.builtinDebris.get(kind);
    if (list === undefined) {
      const m = DEBRIS_MATERIALS[kind];
      const material = this.createMaterial({ name: `debris-${kind}`, kind: 'pbr', baseColor: [m.baseColor[0], m.baseColor[1], m.baseColor[2], 1], roughness: m.roughness, metallic: m.metallic, outline: false });
      list = Array.from({ length: DEBRIS_VARIANTS }, (_, i) => this.createMesh(debrisMesh(kind, i), [material]));
      this.builtinDebris.set(kind, list);
    }
    return list;
  }
  /** @internal 写进 frame.fxInfo 的四个数 */
  readonly fxInfo = new Float32Array(4);
  /** @internal 写进 frame.wet.z：画面里最近的那件薄料多深（米） */
  sheerDepth = 0;
  /** 伤害数字。用之前先 setFont（可选）和 setGlyphs */
  readonly floatText = new FloatTextSystem();
  /** 头顶血条 */
  readonly bars = new WorldBarSystem();
  /** 贴图标签（头顶的名字、状态字、台词气泡……）：2D 画布画进图集，最终遍一次画完 */
  readonly labels = new LabelSystem();
  /** 场景里的图片精灵（2D / 2.5D 的棋子、立绘）：图集 + 分层的四边形，画在合成遍里、特效下面。见 sprites.ts */
  readonly sprites = new SpriteSystem();
  /** 屏幕形状（触屏的锁定圈、瞄准线、瞄准点）：解析的椭圆、虚线条，最终遍的最上面画 */
  readonly shapes = new ShapeSystem();
  /**
   * 界面层（docs/架构.md §8.1）：每帧 ui.submit(界面.draw())，渲染器在最终遍的最上面一次绘制画完整层界面；
   * 按画布像素画（不随 3D 的渲染分辨率变）。图标图集用 ui.setSprites 给
   */
  readonly ui = new UiLayer();
  /** 点光：火盆、命中闪光 */
  readonly lights = new PointLightSystem();
  /**
   * 水面（water.ts）：外观 water.look、画质档 water.quality、时钟 water.time、每帧的涟漪 water.beginRipples() / ripple(…)。
   * 哪一片水由 setWater(…) 给（场景建好地形时设，拿掉时设 null）
   */
  readonly water = new WaterState();
  /** 风：材质的 sway / flutter 照着它摆（草、灌木、树叶）。direction 是风往哪边吹（x、z），strength 0 = 没风（缺省），1 = 和风，2 以上是大风 */
  readonly wind: { direction: [number, number]; strength: number } = { direction: [1, 0], strength: 0 };
  /**
   * 天气：snow 积雪、wet 淋湿（都是 0..1，缺省 0 = 不算）。所有不蒙皮的 PBR 材质照着变：朝天的面盖上雪，露天的面发暗发亮、平地上积水。
   * 屋檐底下和屋里不落：镜头周围 shelter 米以内从正上方画一张深度图（占阴影图数组里多出来的一层，镜头挪开几米或者隔几十帧才重画一次），
   * 0 = 不画，处处当敞着。要开着阴影才有
   */
  /**
   * damp：潮气 0..1（缺省 0），和 wet 不是一回事——阴天、有雾、挨着水的地方石头和土颜色沉一点、有一层薄薄的水光，没有水洼也没有雨点；
   * 屋里、洞里是干的（看得到多少天由 skylight 定，没开就处处潮）。不用画深度图，比 wet 便宜
   */
  /** snowTone：雪的底色乘几（1 = 新雪；夜里的脏雪给 0.3 上下，越低越不匀，露出底下的土色） */
  /** hollows：雨水只积在洼里 0..1（缺省 0 = 平地上一大片一大片的）：1 = 小块、只在平得没有坡的硬地上，草皮上不积，从上往下看是黑的 */
  /**
   * pools：雨停了、地还没干 0..1（缺省 0）：没有雨点，平的硬地洼处存着一小汪一小汪的水，映着天和灯；潮的地面（damp）另外映一点亮着的东西。
   * 映灯、映窗要开着 post.ssr；看不到天的地方没有水（由 skylight 定）
   */
  readonly weather: { snow: number; wet: number; shelter: number; snowTone: number; damp: number; hollows: number; pools: number } = { snow: 0, wet: 0, shelter: 48, snowTone: 1, damp: 0, hollows: 0, pools: 0 };
  /**
   * 天光（skylight.ts）：环境光按每个地方看得到多少天来算，晒着的地面往旁边反光。strength 0（缺省）= 不算。
   * 用的就是天气那张从正上方画的深度图，所以要开着阴影才有；会动的东西不挡
   */
  readonly skylight: SkylightSettings = defaultSkylight();
  /** 时间抗锯齿（taa.ts）：缺省关，运行时随时可以开关 */
  readonly taa: TaaSettings = defaultTaa();
  /** 云海：铺在两个高度之间的一层厚云，看得透、飞得进（cloudsea.ts）。缺省关 */
  readonly clouds: CloudSea = defaultCloudSea();
  /** 只画这段高度里的东西（世界 y，米）：一整层看不透的云、水面、楼板把世界隔成两半时，看不见的那一半画面和影子都不画。缺省不限 */
  readonly band = { low: -Infinity, high: Infinity };
  private cloudTime = 0;
  private cloudGpu: CloudSeaGpu | null = null;
  /** 把草木推开的东西（走在草里的人）：脚下的位置和半径（米；0 = 没有，缺省）。只有带 sway 的材质认 */
  readonly pusher: { position: Vec3; radius: number } = { position: [0, 0, 0], radius: 0 };
  /**
   * 踩过的地方：TRAMPLE_MAX（12）处，每处四个数——x, y, z（脚下）和压倒几成（0..1；0 = 没有）。
   * 带 sway 的材质（草）在这些地方伏倒；调用方自己往里写、自己让它随时间淡掉。要从头挨着排，遇到 0 着色器就不往后看了
   */
  readonly trample = new Float32Array(TRAMPLE_MAX * 4);
  /** 泛光。缺省关（strength = 0） */
  readonly bloom: BloomSettings = { strength: 0, threshold: 1, knee: 0.5 };
  /** 光束：两点之间朝向相机的带子（指力、剑气） */
  readonly beams = new BeamSystem();
  /** 笔触（M5 特效优化 E2）：一次性的贴图带子——弧形斩痕、冲击环、沿线的一笔 */
  readonly strokes = new StrokeSystem();
  /** 屏幕扭曲（M5 特效优化 E4）：冲击波、热浪——不画颜色，只把后面的画面推一下。没有扭曲精灵的帧不花任何东西 */
  readonly distort = new DistortSystem();
  /** 调色脉冲（M5 特效优化 E5）：失色的一瞬、蓄势时压暗、一帧的提亮——在一小段时间里推一下后处理的饱和、曝光、暗角 */
  readonly grade = new GradePulse();
  /** 特效贴图的格子表（M5 特效优化 E1）：fx.cell(名字) → 编号；贴图用 setFxTextures 设 */
  readonly fx = new FxAtlas();
  /**
   * 剪影：登记过的实例，被场景（不算角色的静态实例）挡住的那部分用平涂色的网点画出来。
   * set(实例, 线性 rgb, 不透明度 0–1)；不透明度 0 = 取消登记；实例删掉登记自动失效。
   * 遮挡物 = 不是蒙皮、不是外壳描边的静态实例（InstanceOptions.occluder 可以显式指定）。
   * 被别的角色挡住、被淡出中的摆件挡住都不出剪影——除非 over = true（M3a 收尾追加，给主角用）：
   * 这样的实例排在所有角色之后画，被别的角色（包括淡出中的）挡住的部分也出剪影。做法和代价见 drawBatches（batches.ts）上面的注释
   */
  readonly silhouettes = {
    set: (instance: Instance, color: Vec3, opacity: number, over = false): void => this.setSilhouette(instance, color, opacity, over),
  };
  /** 残影：把一个蒙皮实例此刻的姿势定格一份，单色平涂、淡出后自己消失。上限 ghosts.max 个（按实例），超了丢最旧的 */
  readonly ghosts: AfterImageSystem<SkinnedInstance, SkinnedInstance> = new AfterImageSystem<SkinnedInstance, SkinnedInstance>({
    clone: (source) => this.cloneGhost(source),
    paint: (ghost, color, opacity) => this.paintFlat(ghost, color, opacity),
    release: (ghost) => this.releaseGhost(ghost),
  });
  /**
   * 上面这些打成一包，形状就是客户端要的引擎端口
   * （marks / floatText / bars / lights / bloom，M3a 加 silhouettes / ghosts / beams），可以直接交过去
   */
  readonly gfx = {
    marks: this.marks,
    decals: this.decals,
    fxMeshes: this.fxMeshes,
    debris: this.debris,
    floatText: this.floatText,
    bars: this.bars,
    labels: this.labels,
    shapes: this.shapes,
    lights: this.lights,
    bloom: this.bloom,
    silhouettes: this.silhouettes,
    ghosts: this.ghosts,
    beams: this.beams,
    strokes: this.strokes,
    distort: this.distort,
    grade: this.grade,
    fx: this.fx,
    ui: this.ui,
  };

  readonly light: LightSettings = defaultLight();
  /** PBR 材质的环境反射（kind = pbr 才读） */
  readonly env: EnvSettings = defaultEnv();

  readonly toon: ToonSettings = defaultToon();

  readonly outline: OutlineSettings = defaultOutline();

  readonly shadow: ShadowSettings = defaultShadow();

  /**
   * 不透明的批次大致由近到远画，镂空的排在后头（缺省 false = 按管线、材质排）。远的先画了、近的又盖上去，被盖掉的那些光照就白算了；
   * 由近到远画，它们在深度测试时就去掉。画面不变（两个面正好叠在一起、谁先画谁赢的地方除外）。层层叠叠的大场景开着合算
   */
  nearFirst = false;

  readonly fog: FogSettings = defaultFog();
  /** 空气透视：远山一层层淡进天里（settings.ts 的 HazeSettings；缺省关） */
  readonly haze: HazeSettings = defaultHaze();

  readonly post: PostSettings = defaultPost();

  /**
   * 四边的色晕（挨打的朱砂边）：color 是显示空间（sRGB 0–1）的颜色，strength 0–1（0 = 关）。在最终遍里按到画面边缘的距离混，
   * 画在血条、伤害数字、贴图标签的下面。原来是 HUD 里一块全屏半透明的 DOM（低血时常驻一个全屏合成层，后面的 HUD 块被它压着连锁成层）
   */
  readonly edgeTint: { color: Vec3; strength: number } = { color: [195 / 255, 39 / 255, 43 / 255], strength: 0 };

  /** 清屏色（线性）。null 时跟随雾色 */
  background: Vec3 | null = null;

  readonly stats: RenderStats = createRenderStats();

  // ---- 热身的计数（stats 的 newPipelines … uploadTotal、warmLog） ----
  private readonly warmCounter = new WarmCounter(this.stats);
  /** 上传过的网格用到的管线组合（键 → 组合）：warm() 照它建齐各遍 */
  private readonly combos = new Map<string, MeshCombo>();

  /** 最近的建管线、传大贴图的记录（新的在后，最多 96 条）：真机回传时对"卡的那一刻在干什么"（perf().warm） */
  warmLog(): readonly WarmEvent[] {
    return this.warmCounter.events();
  }

  /** 最近一次报错，没有为 null */
  lastError: string | null = null;

  // ---- 实例与关节的 CPU 副本（Instance 直接写）----
  /** @internal */
  instanceData = new Float32Array(256 * INSTANCE_FLOATS);
  /** @internal */
  spheres = new Float32Array(256 * 4);
  /** @internal */
  jointData = new Float32Array(1024 * 16);

  /** @internal */ instanceU32 = new Uint32Array(this.instanceData.buffer);
  private instanceCapacity = 256;
  private slotHigh = 0;
  private readonly freeSlots: number[] = [];
  /** @internal 场上的实例 */
  readonly instances = new InstanceList();
  private readonly instDirty = new DirtyBlocks();

  private jointCapacity = 1024;
  private jointHigh = 0;
  private readonly freeJoints = new Map<number, number[]>();
  /** 被别的实例借着的关节块：起始下标 → 几个实例借着、主人是不是已经删了（删了的等最后一个借的人走了再回收） */
  private readonly sharedJoints = new Map<number, { refs: number; count: number; orphan: boolean }>();
  private readonly jointDirty = new DirtyBlocks();
  /** 关节矩阵每写一次加一：两次定格之间没人写过关节矩阵，才能共用同一份拷贝 */
  private jointWrites = 0;
  private ghostShare: { writes: number; source: number; palette: GhostPalette } | null = null;

  private visibleData = new Uint32Array(1024);

  private readonly options: Required<Omit<RendererOptions, 'onError' | 'onLost' | 'compileJobs' | 'quality' | 'qualityParams' | 'qualityProfiles'>>;
  /** 画质档的管家（RendererOptions.quality 给了才有）：每帧开头按设备档位和帧时间调渲染器的那几样，见 quality.ts */
  private qualityControl: QualityController | null = null;
  /** 上一次 render() 开始的时刻（给画质档的动态分辨率算帧间隔）；还没画过为 -1 */
  private lastRenderAt = -1;
  /** 渲染目标实际用的格式和主遍的采样数（创建选项 samples / compactHdr 加上设备的能力定的；settings.ts 的 targetBytesPerPixel 能算每像素占多少） */
  readonly targetFormats: TargetFormats;
  /**
   * 贴图压缩（创建选项 compressTextures 开着、设备支持时有）：.format 是用的块格式（桌面 bc7、手机 astc4x4），
   * .stats 是压了几张、几张是从本地缓存取的、几张没压成退回了老路、后台线程花了多久。没开或者设备不支持 = null
   */
  readonly textureCompressor: TextureCompressor | null = null;
  /** 在显卡上现压的那一路（compressTextures: 'gpu' 而且设备支持 BC 时有） */
  private texEncoder: GpuTexEncoder | null = null;
  /** KTX2 贴图转码用的线程（开了贴图压缩时就是 textureCompressor）和这台设备支持的块格式 */
  private readonly ktx2Workers: TextureCompressor;
  private readonly blockCaps: BlockCaps;
  private readonly onError: ((message: string) => void) | undefined;
  private readonly kinds: string[] = [];

  // ---- GPU 对象 ----
  private readonly pipes: Pipelines;
  private readonly batches: BatchSet;
  private readonly fxGpu: FxGpu;
  private readonly waterGpu: WaterGpu;
  /** 逐根的发丝（strands.ts）：strands.add(发丝, 外观) 加一份，返回的句柄每帧 setMatrix。没加时什么都不画 */
  readonly strands: StrandsGpu;
  private readonly overlays: OverlayGpu;
  private readonly spriteGpu: SpriteGpu;

  private readonly mips: MipGenerator;
  private readonly materialSampler: GPUSampler;
  private readonly linearSampler: GPUSampler;
  private readonly shadowSampler: GPUSampler;
  private readonly whiteTexture: Texture;
  private readonly flatNormalTexture: Texture;
  private readonly defaultMaterial: Material;

  /** 帧、后处理、泛光、屏幕叠层的 uniform：CPU 副本和缓冲（frame.ts 每帧写） */
  private readonly uniforms: FrameUniforms;
  private instanceBuffer!: GPUBuffer;
  private readonly motion: MotionGpu | null;
  /** 时间抗锯齿（taa.ts）用的：历史帧和两遍后处理、只画动了的东西的运动矢量遍。头一次开才建 */
  private taaGpu: TaaGpu | null = null;
  private movers: MotionGpu | null = null;
  /** 这一帧上传过的段（字节）：运动矢量遍只拷这些 */
  private readonly uploaded: DirtyRanges = { instances: [], joints: [] };
  private taaLive = false;
  private readonly raster = new Float32Array(16);
  /** @internal 第几次 render：实例改变换时记在它的摆法上（batches.ts 的 Kind.movedAt） */
  motionClock = 0;
  private visibleBuffer!: GPUBuffer;
  private jointBuffer!: GPUBuffer;
  private instanceGroup!: GPUBindGroup;
  private skinGroup!: GPUBindGroup;
  private frameMainGroup!: GPUBindGroup;
  /** 相机没错开、分辨率按输出的那一份帧 uniform（时间抗锯齿开着时特效和最终遍用；没开过是 null） */
  private steadyBuffer: GPUBuffer | null = null;
  private steadyGroup: GPUBindGroup | null = null;
  private envTexture: GPUTexture;
  private envView: GPUTextureView;
  private readonly envSampler: GPUSampler;
  /** 环境贴图的 mip 级数；没设环境是 0（反射走解析式） */
  envMips = 0;
  /** 阴影遍的帧绑定组：每张级联一个 */
  private readonly frameShadowGroups: GPUBindGroup[];
  private shadowTexture!: GPUTexture;
  /** 整个数组（采样用）和每一层（阴影遍往里画） */
  private shadowView!: GPUTextureView;
  private shadowLayerViews: GPUTextureView[] = [];
  private shadowResolution = 0;
  private shadowLayers = 0;
  /** 这一帧用了几张级联 */
  private cascadeCount = 1;
  private targets: Targets | null = null;

  private textBuffer: GPUBuffer;
  private textCapacity = 1024;
  /** 缓冲重建过，下一次要整个重传 */
  private textStale = false;
  private barBuffer: GPUBuffer;
  private distortBuffer: GPUBuffer;
  private barCapacity = 64;
  private barStale = false;
  private overlayGroup!: GPUBindGroup;
  private readonly atlasSampler: GPUSampler;
  private atlasTexture: GPUTexture | null = null;
  private atlasVersion = 0;
  /** 这一帧泛光是不是真的在跑 */
  private bloomActive = false;
  /** @internal 这一帧做不做局部曝光 */
  localActive = false;
  /** @internal 遮蔽这一帧是不是单独一遍算（post.aoMode = 'ambient'） */
  occlusionActive = false;

  private readonly camPlanes = new Float32Array(24);
  /** 各张级联的光源视锥平面（每张 24 个数） */
  private readonly lightPlanes = new Float32Array(24 * (MAX_SHADOW_CASCADES + 1 + POINT_SHADOW_MAX * POINT_SHADOW_FACES));
  /** @internal 写进 frame.pointShadowInfo / pointShadow 的数 */
  readonly pointShadowData = new Float32Array(4 + POINT_SHADOW_MAX * 4);
  private readonly pointShadows: PointShadowGpu;
  private readonly pointMats = Array.from({ length: POINT_SHADOW_MAX * POINT_SHADOW_FACES }, () => new Float32Array(16));
  private readonly pointSpheres = new Float32Array(POINT_SHADOW_MAX * 4);
  private readonly leastCaster = new Float32Array(MAX_SHADOW_CASCADES + 1);
  /** 天空遮挡图（weather）：上次画的取景、当时镜头的位置、过了几帧、画在第几层（−1 = 没有这一层） */
  private skyFit: ShadowFit = { viewProj: new Float32Array(IDENTITY), shadowMat: new Float32Array(IDENTITY), radius: 0, texel: 0 };
  private readonly skyAt: Vec3 = [1e9, 0, 0];
  private skyAge = 1e9;
  private skyLayer = -1;
  /** 天光的那块贴图（开了才建）和没开时绑的空贴图 */
  private skyVolume: Skylight | null = null;
  private readonly noSkylight: GPUTextureView;
  private readonly fits: ShadowFit[] = Array.from({ length: MAX_SHADOW_CASCADES }, () => ({
    viewProj: new Float32Array(IDENTITY),
    shadowMat: new Float32Array(IDENTITY),
    radius: 0,
    texel: 1,
  }));
  private readonly fitRadii = new Float32Array(MAX_SHADOW_CASCADES);
  /** 这一帧各张级联该有的取景。fits 是阴影图里实际画着的那份：隔几帧才重画的（shadow.refresh），两份会差几帧 */
  private readonly wantFits: ShadowFit[] = Array.from({ length: MAX_SHADOW_CASCADES }, () => ({ viewProj: new Float32Array(16), shadowMat: new Float32Array(16), radius: 0, texel: 0 }));
  /** 这一帧哪几张级联不重画（按位） */
  private shadowSkip = 0;
  private shadowFrame = 0;

  private querySet: GPUQuerySet | null = null;
  private queryResolve: GPUBuffer | null = null;
  private queryRead: GPUBuffer | null = null;
  private queryBusy = false;
  private gpuMsSmooth: number | null = null;

  private constructor(
    readonly gpu: GpuContext,
    options: RendererOptions,
  ) {
    const device = gpu.device;
    this.device = device;
    this.onError = options.onError;
    Object.assign(this.taa, options.taa);
    this.options = {
      debug: options.debug ?? true,
      autoResize: options.autoResize ?? true,
      maxPixelRatio: options.maxPixelRatio ?? 2,
      maxOverlayRatio: options.maxOverlayRatio ?? 2,
      maxParticles: options.maxParticles ?? 4096,
      samples: options.samples === 1 ? 1 : 4,
      anisotropy: Math.min(16, Math.max(1, Math.floor(options.anisotropy ?? 4))),
      compactHdr: options.compactHdr ?? false,
      compressTextures: options.compressTextures ?? false,
      depthStreams: options.depthStreams ?? true,
      motionVectors: options.motionVectors ?? false,
      passTiming: options.passTiming ?? false,
      omit: options.omit ?? [],
      centroid: options.centroid ?? false,
      compactVertices: options.compactVertices ?? false,
      shareTextures: options.shareTextures ?? false,
      taa: this.taa,
    };
    const onGpu = this.options.compressTextures === 'gpu' && device.features.has('texture-compression-bc');
    if (onGpu) this.texEncoder = new GpuTexEncoder(device, (key) => this.warmCounter.notePipeline(key));
    const blockFormat = this.options.compressTextures && !onGpu ? pickBlockFormat(device.features) : null;
    // 后台线程用到才起（第一张贴图来的时候）
    const spawn = (): TexWorkerLike => new Worker(new URL('./texworker.ts', import.meta.url), { type: 'module' }) as unknown as TexWorkerLike;
    if (blockFormat !== null) this.textureCompressor = new TextureCompressor(blockFormat, spawn, defaultWorkerCount(globalThis.navigator?.hardwareConcurrency), true);
    // KTX2 贴图的转码用同一种线程；开了贴图压缩就共用那几个，没开的另起（第一张 KTX2 贴图来的时候才有线程）
    this.ktx2Workers = this.textureCompressor ?? new TextureCompressor('bc7', spawn, defaultWorkerCount(globalThis.navigator?.hardwareConcurrency), false);
    this.blockCaps = { astc: device.features.has('texture-compression-astc'), bc: device.features.has('texture-compression-bc') };
    this.targetFormats = pickTargetFormats(this.options, device.features.has('rg11b10ufloat-renderable'));
    this.particles = new ParticleSystem(this.options.maxParticles);
    for (const k of ['toon', 'ground', 'pbr', 'pbr3', 'pbr3far', 'splat', 'ribbon', 'particle', 'mark', 'overlay']) this.registerKind(k);

    device.addEventListener('uncapturederror', (e) => {
      this.reportError(`WebGPU 错误：${(e as GPUUncapturedErrorEvent).error.message}`);
    });
    void device.lost.then((info) => {
      // 宿主接了 onLost：交给它（自己 destroy 的不算丢失）
      if (options.onLost && info.reason !== 'destroyed') {
        this.lastError = `显卡设备丢失（${info.reason || '未知原因'}）：${info.message}`;
        console.error(`[engine] ${this.lastError}`);
        options.onLost({ reason: info.reason || 'unknown', message: info.message });
        return;
      }
      // 切片期间不做重建：提示并整页重载（计划 §3.3）
      this.reportError(`显卡设备丢失（${info.reason || '未知原因'}）：${info.message}。请刷新页面。`);
    });

    this.pipes = new Pipelines(gpu, this.stats, this.warmCounter, (message) => this.reportError(message), this.targetFormats, new Set(this.options.omit), this.options.centroid, this.options.compactVertices, createCompileQueue({ jobs: compileJobs(options.compileJobs) }));
    if (this.options.omit.length > 0) this.checkOmit = this.omitChecker(new Set(this.options.omit));
    this.batches = new BatchSet(this.pipes, this.stats, this.outline);
    this.waterGpu = new WaterGpu(device, this.water, this.pipes, this.warmCounter);
    this.strands = new StrandsGpu(device, this.pipes);
    this.motion = this.options.motionVectors ? new MotionGpu(device, this.pipes.layouts, false, this.options.compactVertices ? 'compact' : 'full') : null;

    this.mips = new MipGenerator(device, (format) => this.warmCounter.notePipeline(`mip ${format}`));
    this.materialSampler = device.createSampler({
      label: 'material',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: this.options.anisotropy,
    });
    this.linearSampler = device.createSampler({ label: 'linear', magFilter: 'linear', minFilter: 'linear' });
    this.atlasSampler = device.createSampler({
      label: 'glyph-atlas',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    this.shadowSampler = device.createSampler({
      label: 'shadow',
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.envSampler = device.createSampler({ label: 'env', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    this.envTexture = device.createTexture({ label: 'env-none', size: [1, 1, 6], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.envView = this.envTexture.createView({ dimension: 'cube' });
    this.noSkylight = device.createTexture({ label: 'skylight-none', size: [1, 1, 1], dimension: '3d', format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING }).createView({ dimension: '3d' });
    this.pointShadows = new PointShadowGpu(device, this.pipes.layouts.frameShadow);
    const white = uploadPixels(device, this.mips, new Uint8Array([255, 255, 255, 255]), 1, 1, true, 'white');
    this.whiteTexture = { texture: white, view: white.createView() };
    const flat = uploadPixels(device, this.mips, new Uint8Array([128, 128, 255, 255]), 1, 1, false, 'flat-normal');
    this.flatNormalTexture = { texture: flat, view: flat.createView() };

    const frameBuffer = device.createBuffer({
      label: 'frame',
      size: FRAME_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const shadowFrameBuffers = Array.from({ length: MAX_SHADOW_CASCADES + 1 }, (_, i) =>
      device.createBuffer({
        label: `frame-shadow-${i}`,
        size: FRAME_FLOATS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }),
    );
    const postBuffer = device.createBuffer({
      label: 'post',
      size: POST_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.frameShadowGroups = shadowFrameBuffers.map((buffer, i) =>
      device.createBindGroup({
        label: `frame-shadow-${i}`,
        layout: this.pipes.layouts.frameShadow,
        entries: [{ binding: 0, resource: { buffer } }],
      }),
    );
    // 带子、粒子、地面标记的缓冲，地形高度图，特效贴图
    this.fxGpu = new FxGpu(device, this.pipes.layouts, this.warmCounter, this.fx, this.options.maxParticles);

    const instanceBuffer = (label: string, floats: number): GPUBuffer =>
      device.createBuffer({ label, size: floats * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.textBuffer = instanceBuffer('float-text', this.textCapacity * TEXT_INSTANCE_FLOATS);
    this.barBuffer = instanceBuffer('bars', this.barCapacity * BAR_INSTANCE_FLOATS);
    this.distortBuffer = instanceBuffer('distort', DISTORT_MAX * DISTORT_INSTANCE_FLOATS);
    const overlayBuffer = device.createBuffer({
      label: 'overlay',
      size: OVERLAY_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bloomBuffer = device.createBuffer({
      label: 'bloom',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const frameData = new Float32Array(FRAME_FLOATS);
    this.uniforms = {
      frameData,
      frameBuffer,
      lightData: new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS),
      lightSent: new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS),
      lightBuffer: device.createBuffer({ label: 'point-lights', size: MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
      lightGridData: new Uint32Array(LIGHT_GRID_U32),
      lightGridBuffer: device.createBuffer({ label: 'point-light-grid', size: LIGHT_GRID_U32 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
      lightState: { count: -1, all: false, grid: new Float32Array(LIGHT_GRID_FLOATS) },
      shadowFrameBuffers,
      postData: new Float32Array(POST_FLOATS),
      postBuffer,
      bloomData: new Float32Array(4),
      bloomBuffer,
      overlayData: new Float32Array(OVERLAY_FLOATS),
      overlayBuffer,
    };
    this.overlays = new OverlayGpu(gpu, this.pipes.layouts, this.linearSampler, overlayBuffer, this.warmCounter, this.labels, this.shapes, this.ui);
    this.createOverlayGroup();
    this.spriteGpu = new SpriteGpu(device, this.pipes.layouts, this.warmCounter, this.sprites);

    this.createInstanceBuffers();
    this.createJointBuffer();
    this.ensureShadowMap();
    this.defaultMaterial = this.createMaterial({ name: 'default' });

    if (device.features.has('timestamp-query')) {
      // 只量整帧：两个时间戳（第一遍的开头、最后一遍的结尾）。按遍量（passTiming）：每遍一对，最多 MAX_TIMED_PASSES 遍
      const count = this.options.passTiming ? MAX_TIMED_PASSES * 2 : 2;
      this.querySet = device.createQuerySet({ type: 'timestamp', count });
      this.queryResolve = device.createBuffer({
        size: count * 8,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.queryRead = device.createBuffer({ size: count * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
  }

  /** 建渲染器并预编译固定管线（后处理、特效）。网格管线在第一次用到时异步编译，见 ready() */
  static async create(gpu: GpuContext, options: RendererOptions = {}): Promise<Renderer> {
    // 量帧时间的工具（tools/shot/perf.mjs --options）在页面载入之前放一份 window.__rendererOptions：盖在调用方给的选项上面，
    // 不改游戏的代码就能拿同一个场景对比两套选项（多重采样开和关……）。正常打开时没有这个变量，什么都不变
    const over = (globalThis as { __rendererOptions?: Partial<RendererOptions> }).__rendererOptions;
    let opts = over !== undefined && over !== null && typeof over === 'object' ? { ...options, ...over } : options;
    // 画质档：创建时定的那两样（采样数、紧凑格式）由档位给，调用方明写了的以调用方为准
    let quality: QualityController | null = null;
    const w = (globalThis as { window?: WindowLike }).window;
    if (opts.quality !== undefined && w !== undefined) {
      const level = opts.quality;
      const given = opts.qualityParams ?? null;
      // 点名的档位当成 q=<档> 的覆盖；别的覆盖（sr= rt= dr=）照认
      const params = level === 'auto' ? given : { get: (name: string): string | null => (name === 'q' ? level : given?.get(name) ?? null) };
      quality = createQuality(w, params, opts.qualityProfiles !== undefined ? { profiles: opts.qualityProfiles } : {});
      opts = { ...quality.options, ...opts };
    }
    const r = new Renderer(gpu, opts);
    r.qualityControl = quality;
    await r.pipes.createFixedPipelines();
    // 量帧时间的工具（tools/shot/perf.mjs）每帧读 window.__stats()：页面自己没给的话，第一个建出来的渲染器替它给——
    // 任何用这个引擎的页面（包括已经上线的）都量得到渲染器的读数。只读，不影响画面
    const g = globalThis as { window?: unknown; __stats?: () => RenderStats };
    if (g.window !== undefined && g.__stats === undefined) g.__stats = () => r.stats;
    return r;
  }

  // ------------------------------------------------------------------ 资源

  /** 登记一个材质种类。超过硬上限直接抛错：加新种类之前先想想能不能并进已有的 */
  registerKind(name: string): void {
    if (this.kinds.includes(name)) return;
    if (this.kinds.length >= MAX_MATERIAL_KINDS) {
      throw new Error(`材质种类已到上限 ${MAX_MATERIAL_KINDS}：${this.kinds.join('、')}，不能再加 ${name}`);
    }
    this.kinds.push(name);
  }

  /**
   * 贴图后到：开着的时候 createTexture（还有 uploadModel 里的贴图）不等解码、转码，马上给一张占位的，真的到了材质自己换上。
   * 进场时用：贴图在后台线程里转着，这边同时建网格、摆东西，不用干等。露出画面之前等一下 texturesSettled()，不然会看到白的。
   * 开着的时候贴图坏了不抛错，只在控制台报一声、留着白图
   */
  deferTextures = false;
  private readonly lateTextures = new Set<Promise<void>>();
  /** 等后到的贴图都到齐 */
  async texturesSettled(): Promise<void> {
    while (this.lateTextures.size > 0) await Promise.all([...this.lateTextures]);
  }

  /**
   * use = 'normal'：这是一张法线贴图（开着显卡上的贴图压缩时换一种更准的块；没开时说不说都一样）。
   * 创建选项 shareTextures 开着时，内容和用法都一样的只传一份，返回的是同一个对象：不用了要交给 releaseTexture，别直接 texture.destroy()——别人可能正用着
   */
  createTexture(data: TextureData, use?: 'normal'): Promise<Texture> {
    if (!this.options.shareTextures) return this.lateTexture(data, use);
    const key = `${data.bytes.length}:${hashBytes(data.bytes)}:${data.srgb ? 1 : 0}:${use ?? ''}`;
    let one = this.shared.get(key);
    if (one === undefined) {
      const made: SharedTexture = { key, users: 0, texture: this.lateTexture(data, use) };
      this.shared.set(key, (one = made));
      made.texture.then((t) => void this.sharedBy.set(t, made), () => this.unshare(made)); // 没传成的不记着：下回要能重来
    }
    one.users++;
    return one.texture;
  }
  private readonly shared = new Map<string, SharedTexture>();
  private readonly sharedBy = new WeakMap<Texture, SharedTexture>();
  private unshare(one: SharedTexture): void {
    if (this.shared.get(one.key) === one) this.shared.delete(one.key);
  }
  /**
   * 不用了的贴图还给显卡。shareTextures 开着时，createTexture（createTextures、uploadModel 也是）给过几次就要还几次，最后一次才真的拆；
   * 拆了以后再要同样的内容会重新传。先把用它的材质、网格从场景里拿掉再还。还没到的（deferTextures）等到了再拆
   */
  releaseTexture(t: Texture): void {
    const one = this.sharedBy.get(t);
    if (one !== undefined) {
      if (--one.users > 0) return;
      this.unshare(one);
    }
    const drop = (): void => {
      if (t.texture !== this.whiteTexture.texture) t.texture.destroy(); // 没传成的留着公用的白图
    };
    if (t.pending) void t.pending.then(drop);
    else drop();
  }
  private async lateTexture(data: TextureData, use?: 'normal'): Promise<Texture> {
    if (!this.deferTextures) return this.makeTexture(data, use);
    const late: { texture: GPUTexture; view: GPUTextureView; pending: Promise<void> | undefined } = { texture: this.whiteTexture.texture, view: this.whiteTexture.view, pending: undefined };
    const pending = this.makeTexture(data, use)
      .then(
        (t) => void ((late.texture = t.texture), (late.view = t.view)),
        (e: unknown) => console.warn(`贴图 ${data.name} 没能用上`, e),
      )
      .then(() => {
        late.pending = undefined;
        this.lateTextures.delete(pending);
      });
    late.pending = pending;
    this.lateTextures.add(pending);
    return late;
  }

  /** 一个模型的贴图都传上去，次序同 model.textures；哪几张是法线看材质怎么引用 */
  createTextures(model: Pick<ModelData, 'textures' | 'materials'>): Promise<Texture[]> {
    const normals = new Set(model.materials.map((m) => m.normalTexture));
    return Promise.all(model.textures.map((t, i) => this.createTexture(t, normals.has(i) ? 'normal' : undefined)));
  }

  private async makeTexture(data: TextureData, use?: 'normal'): Promise<Texture> {
    // KTX2（资产工具的 --ktx2 出的）：后台线程里按设备支持的格式转码，直接传块；不走解图、现压那一路
    if (data.mimeType === 'image/ktx2' || isKtx2(data.bytes)) {
      const r = await this.ktx2Workers.transcodeKtx2(data.bytes, this.blockCaps);
      if (r === null || r.format === undefined) throw new Error(`KTX2 贴图 ${data.name} 转不出来：${this.ktx2Workers.stats.lastFailure ?? '后台线程没起来'}`);
      const srgb = data.srgb;
      const texture = r.format === 'rgba8' ? uploadRgbaLevels(this.device, r.levels, srgb, data.name) : uploadBlocks(this.device, r.levels, r.format, srgb, data.name);
      this.warmCounter.noteUpload(data.name, blockBytes(r.levels));
      return { texture, view: texture.createView() };
    }
    const c = this.textureCompressor;
    if (c !== null) {
      const packed = this.uploadPacked(await c.encodeImage(data.bytes, data.mimeType, data.srgb), data.srgb, data.name);
      if (packed !== null) return packed;
    }
    const texture = await uploadTexture(this.device, this.mips, data, this.texEncoder !== null);
    const blocks = this.encodeOnGpu(texture, use === 'normal' ? 'bc5' : 'bc7', data.srgb);
    if (blocks !== null) return blocks;
    this.warmCounter.noteUpload(data.name, textureBytes(texture.width, texture.height, 4, texture.mipLevelCount > 1));
    return { texture, view: texture.createView() };
  }

  /**
   * 从 RGBA8 像素建贴图（程序化贴图、测试用）。
   * pack：创建选项 compressTextures 是 'gpu' 时当场在显卡上压成块，显存是原来的四分之一；'normal' = 这是法线贴图，换一种更准的块。
   * 之后还要自己往里写（滚动的水、会改的图）的不要给。没开压缩、宽高不是 4 的倍数的，给了也和不给一样
   */
  createTextureFromPixels(pixels: Uint8Array, width: number, height: number, srgb = true, pack: boolean | 'normal' = false): Texture {
    if (pack !== false && this.texEncoder !== null && GpuTexEncoder.fits(width, height)) return this.encodeOnGpu(uploadPixels(this.device, this.mips, pixels, width, height, srgb, 'pixels', true), pack === 'normal' ? 'bc5' : 'bc7', srgb)!;
    const texture = uploadPixels(this.device, this.mips, pixels, width, height, srgb);
    this.warmCounter.noteUpload('pixels', textureBytes(width, height, 4, true));
    return { texture, view: texture.createView() };
  }

  /**
   * 从 RGBA8 像素建贴图，开着贴图压缩时压成块格式（程序化烘出来的大贴图用这个省显存）；没开、压不了时和 createTextureFromPixels 一样。
   * 像素会被拷一份送去后台线程，调用方的那份不动
   */
  async createTextureFromPixelsAsync(pixels: Uint8Array, width: number, height: number, srgb = true): Promise<Texture> {
    const c = this.textureCompressor;
    if (c !== null) {
      const packed = this.uploadPacked(await c.encodePixels(pixels, width, height, srgb), srgb, 'pixels');
      if (packed !== null) return packed;
    }
    if (this.texEncoder !== null && GpuTexEncoder.fits(width, height)) return this.encodeOnGpu(uploadPixels(this.device, this.mips, pixels, width, height, srgb, 'pixels', true), 'bc7', srgb)!;
    return this.createTextureFromPixels(pixels, width, height, srgb);
  }

  /** 显卡上现压：压得了就把原来那张丢掉、返回压好的；没开、尺寸不对返回 null */
  private encodeOnGpu(texture: GPUTexture, kind: GpuBlock, srgb: boolean): Texture | null {
    if (this.texEncoder === null || !GpuTexEncoder.fits(texture.width, texture.height)) return null;
    const packed = this.texEncoder.encode(texture, kind, srgb);
    texture.destroy();
    this.warmCounter.noteUpload(texture.label, blockChainBytes(packed.width, packed.height, packed.mipLevelCount));
    return { texture: packed, view: packed.createView() };
  }

  /** 压好的 mip 链 → 压缩贴图；没压成（null）返回 null */
  private uploadPacked(result: TexResult | null, srgb: boolean, label: string): Texture | null {
    const c = this.textureCompressor;
    if (result === null || c === null) return null;
    const texture = uploadBlocks(this.device, result.levels, c.format, srgb, label);
    this.warmCounter.noteUpload(label, blockBytes(result.levels));
    return { texture, view: texture.createView() };
  }

  createMaterial(o: MaterialOptions = {}): Material {
    return new Material(this.device, this.pipes.layouts.material, this.materialSampler, this.whiteTexture, o, this.flatNormalTexture, undefined, this.checkOmit, this.pipes.layouts.materialFar);
  }

  /** 材质用到了创建选项 omit 掉的功能：那一样不出效果，画面上又看不出为什么，每样在控制台报一次。没有 omit 时是 undefined，不查 */
  private checkOmit: ((m: Material) => void) | undefined;
  private omitChecker(omit: ReadonlySet<MeshFeature>): (m: Material) => void {
    const left = new Set(omit);
    return (m) => {
      for (const feature of omittedUses(m.kind, m.data, left)) {
        left.delete(feature);
        console.warn(`[engine] 材质 ${m.name} 用了 ${feature}，可是创建渲染器时的 omit 里写着它：这一样不会出效果。要用就把它从 omit 里去掉（同一样只报这一次）`);
      }
    };
  }

  /**
   * 贴图数组：几张同样大小的 RGBA8（splat 材质的一种料一层），带 mip。每层的像素行优先、第一行在上
   */
  createTextureArray(layers: readonly Uint8Array[], size: number, srgb: boolean): Texture {
    const device = this.device;
    const format: GPUTextureFormat = srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
    const levels = Math.floor(Math.log2(size)) + 1;
    const texture = device.createTexture({ label: 'array', size: [size, size, Math.max(1, layers.length)], format, mipLevelCount: levels, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    // mip 用单张贴图那一套生成再拷进来：生成器只认单层的贴图
    layers.forEach((px, z) => {
      const one = device.createTexture({ size: [size, size], format, mipLevelCount: levels, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT });
      device.queue.writeTexture({ texture: one }, px as Uint8Array<ArrayBuffer>, { bytesPerRow: size * 4 }, [size, size]);
      this.mips.generate(one);
      const enc = device.createCommandEncoder({ label: 'array-copy' });
      for (let l = 0; l < levels; l++) enc.copyTextureToTexture({ texture: one, mipLevel: l }, { texture, mipLevel: l, origin: [0, 0, z] }, [Math.max(1, size >> l), Math.max(1, size >> l)]);
      device.queue.submit([enc.finish()]);
      one.destroy();
    });
    this.warmCounter.noteUpload('array', textureBytes(size, size, 4, true) * layers.length);
    return { texture, view: texture.createView({ dimension: '2d-array' }) };
  }

  /** 多层地形的材质（见 SplatOptions）。不投影子：要挡光的山崖用摆件 */
  createSplatMaterial(o: SplatOptions): Material {
    this.controlSampler ??= this.device.createSampler({ label: 'splat-control', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    const base: MaterialOptions = { name: o.name ?? 'splat', kind: 'splat', baseColor: o.baseColor ?? [1, 1, 1, 1], roughness: 1, metallic: 1, normalStrength: o.normalStrength ?? 1, outline: false, castShadow: false };
    return new Material(this.device, this.pipes.layouts.splat, this.materialSampler, this.whiteTexture, base, this.flatNormalTexture, { ...o, controlSampler: this.controlSampler }, this.checkOmit);
  }
  private controlSampler: GPUSampler | null = null;

  /**
   * 上传一个网格。materials 是材质表，按 submesh.material 下标取；缺省全用默认白色卡通材质。
   * packed：顶点已经打包好了（meshpack.ts 的 packMesh，多半是在 Worker 里做的），这里直接上传。
   * depth = false：不做阴影遍的精简顶点——明知这个网格不投影（地面、贴花）时省一份显存和打包的时间；真投了影也不会错，只是用完整的那份顶点。
   */
  createMesh(data: MeshData, materials?: Material[], o: { packed?: PackedMesh; depth?: boolean } = {}): Mesh {
    const device = this.device;
    const raw = o.packed ?? packMesh(data, { depth: this.options.depthStreams && o.depth !== false });
    if (raw.compact && !this.options.compactVertices) throw new Error(`网格 ${data.name} 是按紧凑的顶点打包的，渲染器没开 compactVertices`);
    const packed = this.options.compactVertices ? compactMesh(raw) : raw;
    const vertices = packed.vertices;
    // 建的时候就映射着写进去。载入时一口气传几百个网格，走 queue.writeBuffer 会排在贴图后头等显卡进程，主线程干等几秒
    const filled = (label: string, from: ArrayBuffer | Float32Array | Uint32Array | Uint16Array, usage: number, least = 0): GPUBuffer => {
      const b = device.createBuffer({ label: `${data.name} ${label}`, size: Math.max(Math.ceil(from.byteLength / 4) * 4, least), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
      new Uint8Array(b.getMappedRange()).set(bytesOf(from));
      b.unmap();
      return b;
    };
    const vertexBuffer = filled('vertices', vertices, GPUBufferUsage.VERTEX), indices = shortIndices(data.indices, data.positions.length / 3), indexBuffer = filled('indices', indices, GPUBufferUsage.INDEX);
    let skinBuffer: GPUBuffer | null = null;
    let jointCount = 0;
    if (packed.skin) {
      const skin = packed.skin;
      skinBuffer = filled('skin', skin, GPUBufferUsage.VERTEX, SKIN_STRIDE);
      jointCount = maxJointIndex(data);
    }
    const parts: MeshPart[] = data.submeshes.map((s) => ({
      start: s.start,
      count: s.count,
      material: materials?.[s.material] ?? this.defaultMaterial,
    }));
    // 记下这个网格要用的管线组合（warm 照它建齐；不在这里建——没调 warm 时和原来一样，第一次画到才建）
    for (const part of parts) {
      const m = part.material;
      const combo: MeshCombo = { kind: m.kind, skinned: skinBuffer !== null, mask: m.mask, doubleSided: m.doubleSided };
      const key = `${combo.kind}:${combo.skinned ? 1 : 0}:${combo.mask ? 1 : 0}:${combo.doubleSided ? 1 : 0}`;
      if (!this.combos.has(key)) this.combos.set(key, combo);
    }
    // 阴影遍、外壳描边遍用的精简顶点（settings 的 depthStreams；并不掉多少时 packMesh 给 null）
    let depth: Mesh['depth'] = null;
    if (this.options.depthStreams) {
      const d = packed.depth;
      if (d !== null) {
        const dv = filled('depth vertices', d.vertices, GPUBufferUsage.VERTEX), short = shortIndices(d.indices, d.count), di = filled('depth indices', short, GPUBufferUsage.INDEX);
        const ds = d.skin === null ? null : filled('depth skin', d.skin, GPUBufferUsage.VERTEX, SKIN_STRIDE);
        depth = { vertexBuffer: dv, skinBuffer: ds, indexBuffer: di, indexFormat: short.BYTES_PER_ELEMENT === 2 ? 'uint16' : 'uint32', vertexCount: d.count };
      }
    }
    return new Mesh(
      data.name,
      vertexBuffer,
      skinBuffer,
      indexBuffer,
      parts,
      data.bounds,
      data.positions.length / 3,
      data.indices.length,
      jointCount,
      depth,
      indices.BYTES_PER_ELEMENT === 2 ? 'uint16' : 'uint32',
    );
  }

  /**
   * 上传整个 ModelData：解码贴图（带 mip）、建材质、建网格。
   * materialKind 可以把某些材质指定成地面材质（地形网格用）；不指定时，带法线 / 遮蔽粗糙金属贴图或粗糙度、金属度的材质走 pbr，别的走 toon。
   * outline: false = 全都不画外壳描边（不给就照材质自己写的）；meshes: false = 只要贴图和材质，不建网格（model.meshes 是空的）——
   * 网格要先改一改、合一合再自己 createMesh 时用。
   */
  async uploadModel(
    model: ModelData,
    opts: { materialKind?: (m: MaterialData, index: number) => MaterialKind; outline?: false; meshes?: false } = {},
  ): Promise<Model> {
    const textures = await this.createTextures(model);
    const pick = (i: number | undefined): Texture | null => (i !== undefined ? (textures[i] ?? null) : null);
    const materials = model.materials.map((m, i) =>
      this.createMaterial({
        name: m.name,
        kind: opts.materialKind?.(m, i) ?? (isPbrMaterial(m) ? 'pbr' : 'toon'),
        baseColor: m.baseColor,
        texture: pick(m.texture),
        normalTexture: pick(m.normalTexture),
        ormTexture: pick(m.ormTexture),
        // 有遮蔽粗糙金属贴图却没写系数：系数当 1（贴图说了算）
        ...(m.roughness !== undefined ? { roughness: m.roughness } : m.ormTexture !== undefined ? { roughness: 1 } : {}),
        ...(m.metallic !== undefined ? { metallic: m.metallic } : m.ormTexture !== undefined ? { metallic: 1 } : {}),
        alphaMode: m.alphaMode,
        alphaCutoff: m.alphaCutoff,
        doubleSided: m.doubleSided,
        outline: opts.outline ?? m.outline,
        outlineWidth: m.outlineWidth,
        unlit: m.unlit,
      }),
    );
    const meshes = opts.meshes === false ? [] : model.meshes.map((m) => this.createMesh(m, materials));
    const out: Model = { name: model.name, source: model.source, meshes, materials, textures, clips: model.clips };
    if (model.skeleton) out.skeleton = model.skeleton;
    return out;
  }

  // ------------------------------------------------------------------ 实例

  /** 加一个静态实例。同（网格, 材质）的实例自动合批 */
  addStatic(mesh: Mesh, o: InstanceOptions = {}): Instance {
    const slot = this.allocSlot();
    const inst = new Instance(this, mesh, slot, o, false);
    this.initInstance(inst, o, 0, false);
    return inst;
  }

  /** 加一个蒙皮实例。每帧用 setPalette 写关节矩阵、setMatrix 写世界矩阵 */
  addSkinned(mesh: Mesh, o: SkinnedInstanceOptions = {}): SkinnedInstance {
    if (!mesh.skinned) throw new Error(`网格 ${mesh.name} 没有蒙皮数据，不能 addSkinned`);
    const share = o.sharePaletteWith;
    const jointCount = share ? share.jointCount : Math.max(o.jointCount ?? mesh.jointCount, 1);
    if (jointCount < mesh.jointCount) {
      throw new Error(`网格 ${mesh.name} 引用到第 ${mesh.jointCount - 1} 号关节，jointCount 只有 ${jointCount}`);
    }
    const jointOffset = share ? share.jointOffset : this.allocJoints(jointCount);
    const slot = this.allocSlot();
    const inst = new SkinnedInstance(this, mesh, slot, o, jointCount, jointOffset, !share);
    if (!share) {
      // 先填单位阵，没来得及喂调色板时至少是静止姿势
      for (let j = 0; j < jointCount; j++) this.jointData.set(IDENTITY, (jointOffset + j) * 16);
      this.markJointsDirty(jointOffset, jointCount);
    }
    this.initInstance(inst, o, jointOffset, true);
    if (share) this.borrowJoints(jointOffset, jointCount);
    return inst;
  }

  private borrowJoints(offset: number, count: number): void {
    const e = this.sharedJoints.get(offset);
    if (e) e.refs++;
    else this.sharedJoints.set(offset, { refs: 1, count, orphan: false });
  }

  private returnJoints(offset: number): void {
    const e = this.sharedJoints.get(offset);
    if (!e) return;
    if (--e.refs > 0) return;
    this.sharedJoints.delete(offset);
    if (e.orphan) this.releaseJoints(offset, e.count);
  }

  private releaseJoints(offset: number, count: number): void {
    let list = this.freeJoints.get(count);
    if (!list) this.freeJoints.set(count, (list = []));
    list.push(offset);
  }

  /** @internal SkinnedInstance.usePalette */
  sharePalette(inst: SkinnedInstance, source: SkinnedInstance): void {
    if (inst.removed || source.removed || source.renderer !== this) throw new Error('usePalette：实例已经删了，或者不是同一个渲染器的');
    if (inst.ownsPalette || inst.ghost !== null) throw new Error('usePalette：只有建的时候就借调色板（sharePaletteWith）的实例能换');
    if (source.jointCount !== inst.jointCount) throw new Error(`usePalette：关节数不一样（${inst.jointCount} 和 ${source.jointCount}）`);
    if (source.jointOffset === inst.jointOffset) return;
    // 先借新的再还旧的：旧的那一块可能正好等着这一个走了回收
    this.borrowJoints(source.jointOffset, source.jointCount);
    this.returnJoints(inst.jointOffset);
    inst.jointOffset = source.jointOffset;
    this.instanceU32[inst.slot * INSTANCE_FLOATS + 28] = source.jointOffset;
    this.markInstanceDirty(inst.slot);
  }

  /**
   * 加一块水平地面（y = 0，中心在原点）：宣纸水墨花纹，受影不投影，算作地形。
   * 要改颜色或花纹，拿返回的 material 调 setBaseColor / setGround。
   */
  addGroundPlane(o: { size?: number; color?: Vec3; color2?: Vec3; patternScale?: number } = {}): { instance: Instance; material: Material } {
    const size = o.size ?? 400;
    const h = size / 2;
    const color = o.color ?? [0.52, 0.47, 0.37];
    const opts: MaterialOptions = {
      name: 'ground',
      kind: 'ground',
      baseColor: [color[0], color[1], color[2], 1],
      outline: false,
      castShadow: false,
    };
    if (o.color2) opts.color2 = o.color2;
    if (o.patternScale !== undefined) opts.patternScale = o.patternScale;
    const material = this.createMaterial(opts);
    const mesh = this.createMesh(
      {
        name: 'ground-plane',
        positions: new Float32Array([-h, 0, h, h, 0, h, h, 0, -h, -h, 0, -h]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        submeshes: [{ start: 0, count: 6, material: 0 }],
        bounds: { min: [-h, 0, -h], max: [h, 0, h] },
      },
      [material],
    );
    return { instance: this.addStatic(mesh, { castShadow: false, terrain: true }), material };
  }

  /** 场景里的实例数 */
  get instanceCount(): number {
    return this.instances.length;
  }

  /** @internal */
  removeInstance(inst: Instance): void {
    if (inst.removed) return;
    inst.removed = true;
    this.instances.remove(inst);
    this.batches.releaseKind(inst.kind);
    this.freeSlots.push(inst.slot);
    if (inst instanceof SkinnedInstance) {
      if (inst.ownsPalette) {
        // 还有人借着这一块：先不回收（回收了会被别的实例拿去写，借的人画出别人的姿势），等最后一个借的人走
        const e = this.sharedJoints.get(inst.jointOffset);
        if (e) e.orphan = true;
        else this.releaseJoints(inst.jointOffset, inst.jointCount);
      } else if (inst.ghost === null) {
        this.returnJoints(inst.jointOffset);
      }
    }
  }

  /** @internal */
  markInstanceDirty(slot: number): void {
    this.instDirty.mark(slot);
  }

  /** @internal */
  markJointsDirty(offset: number, count: number): void {
    this.jointWrites++;
    this.jointDirty.mark(offset, count);
  }

  private initInstance(inst: Instance, o: InstanceOptions, jointOffset: number, skinned: boolean): void {
    const slot = inst.slot;
    const base = slot * INSTANCE_FLOATS;
    const d = this.instanceData;
    const tint = o.tint ?? [1, 1, 1];
    const oc = o.outlineColor ?? this.outline.color;
    d[base + 16] = tint[0];
    d[base + 17] = tint[1];
    d[base + 18] = tint[2];
    d[base + 19] = 1;
    d[base + 20] = oc[0];
    d[base + 21] = oc[1];
    d[base + 22] = oc[2];
    d[base + 23] = o.outlineWidth ?? 1;
    d[base + 24] = 0;
    d[base + 25] = 0;
    d[base + 26] = 1;
    // 物体 id：相邻槽位的 id 差得远，边缘检测好分辨
    d[base + 27] = o.terrain ? 0.05 : 0.1 + ((slot * 0.61803398875) % 1) * 0.9;
    const hull = (o.outline ?? (skinned ? 'hull' : 'edge')) === 'hull';
    const rim = o.rim ?? skinned;
    inst.occluder = o.occluder ?? !(skinned || hull);
    inst.late = !inst.occluder;
    this.instanceU32[base + 28] = jointOffset;
    this.instanceU32[base + 29] = (hull ? FLAG_HULL : 0) | (rim ? FLAG_RIM : 0) | (o.edgeDetail === 'depth' || o.edgeDetail === 'outline' ? FLAG_NO_NORMAL_EDGE : 0) | (o.edgeDetail === 'outline' ? FLAG_NO_DEPTH_EDGE : 0) | ((o.decals ?? !skinned) ? 0 : FLAG_NO_DECAL);
    this.instanceU32[base + 30] = 0;
    this.instanceU32[base + 31] = 0;
    inst.setMatrix(o.matrix ?? IDENTITY);

    inst.kind = this.batches.retainKind(inst.mesh, o.materials, hull);
    this.instances.add(inst);
  }

  // ------------------------------------------------------------------ 剪影与残影

  private setSilhouette(inst: Instance, color: Vec3, opacity: number, over: boolean): void {
    if (inst.removed || inst.renderer !== this || inst.ghost) return;
    const on = opacity > 0;
    this.paintFlat(inst, color, on ? opacity : 0);
    inst.silhouette = on;
    inst.silhouetteOver = on && over;
    inst.late = on || !inst.occluder;
    this.instances.mark(inst);
  }

  /** 写实例的平涂色（剪影、残影共用 misc.z） */
  private paintFlat(inst: Instance, color: Vec3, opacity: number): void {
    this.instanceU32[inst.slot * INSTANCE_FLOATS + 30] = packFlat(color, opacity);
    this.markInstanceDirty(inst.slot);
  }

  /** 把一个蒙皮实例此刻的世界矩阵和关节矩阵拷一份，建成残影实例（和源实例进同样的批次） */
  private cloneGhost(source: SkinnedInstance): SkinnedInstance | null {
    if (!(source instanceof SkinnedInstance) || source.removed || source.renderer !== this) return null;
    const count = source.jointCount;
    const share = this.ghostShare;
    let palette: GhostPalette;
    if (share && share.writes === this.jointWrites && share.source === source.jointOffset && share.palette.refs > 0) {
      // 同一个角色拆成的几个蒙皮网格挨着定格：姿势是同一份，不用再拷
      palette = share.palette;
      palette.refs++;
    } else {
      // 先分配再拷：分配可能换掉整个数组
      const offset = this.allocJoints(count);
      this.jointData.copyWithin(offset * 16, source.jointOffset * 16, (source.jointOffset + count) * 16);
      this.markJointsDirty(offset, count);
      palette = { offset, count, refs: 1 };
      this.ghostShare = { writes: this.jointWrites, source: source.jointOffset, palette };
    }
    const slot = this.allocSlot();
    const ghost = new SkinnedInstance(this, source.mesh, slot, { castShadow: false, boundsScale: source.boundsScale }, count, palette.offset, false);
    ghost.ghost = palette;
    const base = slot * INSTANCE_FLOATS;
    const d = this.instanceData;
    d.copyWithin(base, source.slot * INSTANCE_FLOATS, (source.slot + 1) * INSTANCE_FLOATS);
    // 不带源实例的受击闪、溶解、淡出
    d[base + 24] = 0;
    d[base + 25] = 0;
    d[base + 26] = 1;
    this.instanceU32[base + 28] = palette.offset;
    this.instanceU32[base + 30] = 0;
    this.spheres.copyWithin(slot * 4, source.slot * 4, source.slot * 4 + 4);
    this.markInstanceDirty(slot);
    ghost.kind = source.kind;
    ghost.kind.refs++;
    this.instances.add(ghost);
    return ghost;
  }

  private releaseGhost(ghost: SkinnedInstance): void {
    const palette = ghost.ghost;
    if (ghost.removed || !palette) return;
    this.removeInstance(ghost);
    if (--palette.refs <= 0) {
      let list = this.freeJoints.get(palette.count);
      if (!list) this.freeJoints.set(palette.count, (list = []));
      list.push(palette.offset);
    }
  }

  private allocSlot(): number {
    const free = this.freeSlots.pop();
    if (free !== undefined) return free;
    if (this.slotHigh >= this.instanceCapacity) {
      this.instanceCapacity *= 2;
      const grown = new Float32Array(this.instanceCapacity * INSTANCE_FLOATS);
      grown.set(this.instanceData);
      this.instanceData = grown;
      this.instanceU32 = new Uint32Array(grown.buffer);
      const spheres = new Float32Array(this.instanceCapacity * 4);
      spheres.set(this.spheres);
      this.spheres = spheres;
      this.instanceBuffer.destroy();
      this.createInstanceBuffers();
    }
    return this.slotHigh++;
  }

  /** 云海在这一点有多浓 0..1（云关着、噪声还没好时是 0）：玩法用，和画出来的是同一片云 */
  cloudDensity(x: number, y: number, z: number): number {
    return this.clouds.enabled && this.clouds.opacity > 0 && this.cloudGpu ? this.cloudGpu.density(this.clouds, this.cloudTime, x, y, z) : 0;
  }
  private needClouds(): CloudSeaGpu {
    return (this.cloudGpu ??= new CloudSeaGpu(this.device, this.pipes.layouts, this.targetFormats.composite, this.pipes.compile));
  }

  private allocJoints(count: number): number {
    const free = this.freeJoints.get(count)?.pop();
    if (free !== undefined) return free;
    if (this.jointHigh + count > this.jointCapacity) {
      while (this.jointHigh + count > this.jointCapacity) this.jointCapacity *= 2;
      const grown = new Float32Array(this.jointCapacity * 16);
      grown.set(this.jointData);
      this.jointData = grown;
      this.jointBuffer.destroy();
      this.createJointBuffer();
    }
    const offset = this.jointHigh;
    this.jointHigh += count;
    return offset;
  }

  private createInstanceBuffers(): void {
    this.instanceBuffer = this.device.createBuffer({
      label: 'instances',
      size: this.instanceCapacity * INSTANCE_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.instDirty.mark(0, Math.max(this.slotHigh, 1));
    if (!this.visibleBuffer) this.createVisibleBuffer();
    else this.createInstanceGroup();
  }

  private createVisibleBuffer(): void {
    this.visibleBuffer?.destroy();
    this.visibleBuffer = this.device.createBuffer({
      label: 'visible-slots',
      size: this.visibleData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.createInstanceGroup();
  }

  /**
   * 这一帧的运动矢量（RendererOptions.motionVectors 开了、并且画过一帧之后才有）：rg 是这个像素上一帧在哪
   *（uv 的偏移，y 向下），b 是这个值可不可信。和画布同样大小，rgba16float
   */
  get motionView(): GPUTextureView | null {
    return this.motion?.view ?? null;
  }

  /** 运动矢量的参照帧由外面定（见 MotionGpu.hold）：开着时相对上一次 latchMotion() 的那一帧，不开时相对上一帧 */
  set motionHold(on: boolean) {
    if (this.motion) this.motion.hold = on;
  }

  /** 把刚画完的这一帧记成运动矢量的参照帧。render() 之后、下一次 render() 之前调 */
  latchMotion(): void {
    this.motion?.latch(this.device);
  }

  private createInstanceGroup(): void {
    this.instanceGroup = this.device.createBindGroup({
      label: 'instances',
      layout: this.pipes.layouts.instance,
      entries: [
        { binding: 0, resource: { buffer: this.instanceBuffer } },
        { binding: 1, resource: { buffer: this.visibleBuffer } },
      ],
    });
  }

  private createJointBuffer(): void {
    this.jointBuffer = this.device.createBuffer({
      label: 'joints',
      size: this.jointCapacity * 64,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.skinGroup = this.device.createBindGroup({
      label: 'skin',
      layout: this.pipes.layouts.skin,
      entries: [{ binding: 0, resource: { buffer: this.jointBuffer } }],
    });
    this.jointDirty.mark(0, Math.max(this.jointHigh, 1));
  }

  private ensureShadowMap(): void {
    const res = this.shadow.resolution;
    // 级联：几张就几层（给了 bounds 时不分）。张数或者边长变了才重建
    const layers = this.shadow.bounds ? 1 : Math.min(MAX_SHADOW_CASCADES, Math.max(1, Math.floor(this.shadow.cascades) || 1));
    const w = this.weather;
    const light = this.skylight.strength > 0;
    if (light && !this.skyVolume) {
      this.skyVolume = new Skylight(this.device);
      this.skyAge = 1e9;
      this.bindFrameMain();
    }
    const sky = ((w.snow > 0 || w.wet > 0) && w.shelter > 0) || light;
    if (res === this.shadowResolution && layers === this.shadowLayers && sky === this.skyLayer >= 0) return;
    this.skyLayer = sky ? layers : -1;
    this.skyAge = 1e9;
    this.shadowTexture?.destroy();
    this.shadowResolution = res;
    // 张数变了：各张的取景从头取（半径不沿用上一帧的）
    if (layers !== this.shadowLayers) for (let i = 0; i < MAX_SHADOW_CASCADES; i++) this.wantFits[i]!.radius = 0;
    // 新的图是空的：每张都要重画
    for (let i = 0; i < MAX_SHADOW_CASCADES; i++) this.fits[i]!.radius = 0;
    this.shadowLayers = layers;
    this.shadowTexture = this.device.createTexture({
      label: 'shadow-map',
      size: [res, res, layers + (sky ? 1 : 0)],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowView = this.shadowTexture.createView({ dimension: '2d-array' });
    this.shadowLayerViews = Array.from({ length: layers + (sky ? 1 : 0) }, (_, i) => this.shadowTexture.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }));
    this.bindFrameMain();
  }

  /** 主遍的帧绑定组：帧 uniform、阴影图、环境贴图。阴影图重建或者换环境时重新绑 */
  private bindFrameMain(): void {
    this.frameMainGroup = this.frameGroup(this.uniforms.frameBuffer);
    this.steadyGroup = this.steadyBuffer ? this.frameGroup(this.steadyBuffer) : null;
  }

  private frameGroup(buffer: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'frame-main',
      layout: this.pipes.layouts.frameMain,
      entries: [
        { binding: 0, resource: { buffer } },
        { binding: 1, resource: this.shadowView },
        { binding: 2, resource: this.shadowSampler },
        { binding: 3, resource: this.envView },
        { binding: 4, resource: this.envSampler },
        { binding: 5, resource: { buffer: this.uniforms.lightBuffer } },
        { binding: 6, resource: { buffer: this.uniforms.lightGridBuffer } },
        { binding: 7, resource: this.skyVolume?.view ?? this.noSkylight },
        { binding: 8, resource: this.pointShadows.view },
      ],
    });
  }

  /**
   * 环境贴图：PBR 材质反射的"周围"（envmap.ts 的 buildEnvMap 烘出来的）。null = 没有，反射走解析式（两个半球色 + 柔光箱）。
   * 强度还是 r.env.intensity
   */
  setEnvironment(env: EnvMapData | null): void {
    const device = this.device;
    this.envTexture.destroy();
    if (env === null) {
      this.envTexture = device.createTexture({ label: 'env-none', size: [1, 1, 6], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.envMips = 0;
    } else {
      this.envTexture = device.createTexture({
        label: 'env',
        size: [env.size, env.size, 6],
        format: 'rgba16float',
        mipLevelCount: env.levels.length,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      env.levels.forEach((faces, level) => {
        const s = env.size >> level;
        faces.forEach((rgb, face) => {
          device.queue.writeTexture({ texture: this.envTexture, mipLevel: level, origin: [0, 0, face] }, packHalfRgba(rgb), { bytesPerRow: s * 8, rowsPerImage: s }, [s, s, 1]);
        });
      });
      this.envMips = env.levels.length;
    }
    this.envView = this.envTexture.createView({ dimension: 'cube' });
    this.bindFrameMain();
  }

  /**
   * 地形高度图（客户端设计 §22）：地面标记按它贴地（细分成 MARK_GRID × MARK_GRID 的网格、顶点着色器取高）。
   * null = 平地（缺省）。换一张图就重新上传；同一个对象再设一次什么都不做
   */
  setTerrain(grid: TerrainGrid | null): void {
    this.fxGpu.setTerrain(grid);
  }

  /** 现在的地形高度图（没有为 null） */
  get terrain(): TerrainGrid | null {
    return this.fxGpu.terrainGrid;
  }

  /**
   * 特效贴图（M5 特效优化 E1）：一张单通道的贴图数组和它的格子表。设了之后 renderer.fx.cell(名字) 给出格子编号，
   * 粒子的 sprite、笔触的 sprite、贴花的 sprite 用它。null = 没有贴图（缺省）：编号一律 −1，画面是原来的解析形状。
   * mip 在 CPU 上现算（每层一次 2 × 2 平均），size 要是 2 的幂
   */
  setFxTextures(set: FxTextureSet | null): void {
    this.fxGpu.setFxTextures(set);
  }

  /**
   * 水面（water.ts）：给一片水（场 + 水面高度），建网格、传场的贴图（rgba16float）；null = 拿掉水面。
   * 同一个对象再设一次什么都不做。画质档、外观、时钟、涟漪改 renderer.water 上的字段
   */
  setWater(surface: WaterSurface | null): void {
    this.waterGpu.setWater(surface);
  }

  private createOverlayGroup(): void {
    this.overlayGroup = this.device.createBindGroup({
      label: 'overlay',
      layout: this.pipes.layouts.overlay,
      entries: [
        { binding: 0, resource: { buffer: this.uniforms.overlayBuffer } },
        { binding: 1, resource: this.atlasTexture ? this.atlasTexture.createView() : this.whiteTexture.view },
        { binding: 2, resource: this.atlasSampler },
      ],
    });
  }

  /** 伤害数字的图集换过（登记了新字、换了字体）就重新上传 */
  private syncAtlas(): void {
    const ft = this.floatText;
    if (ft.atlasVersion === this.atlasVersion || !ft.atlas) return;
    this.atlasVersion = ft.atlasVersion;
    this.atlasTexture?.destroy();
    this.atlasTexture = uploadPixels(this.device, this.mips, ft.atlas.pixels, ft.atlas.width, ft.atlas.height, false, 'glyph-atlas');
    this.warmCounter.noteUpload('glyph-atlas', textureBytes(ft.atlas.width, ft.atlas.height, 4, true));
    this.createOverlayGroup();
  }

  // ------------------------------------------------------------------ 管线

  private reportError(message: string): void {
    this.lastError = message;
    console.error(`[engine] ${message}`);
    this.onError?.(message);
  }

  /**
   * 等所有在编译的管线就绪。加完实例、截图或开始计时之前调一次；
   * 不等也能画，只是没编好的批次会晚几帧出现。
   */
  async ready(): Promise<void> {
    if (this.clouds.enabled) await Promise.all([this.needClouds().ready, this.clouds.banks?.list.length ? this.needClouds().needBanks(this.clouds.banks) : null]);
    return this.pipes.ready();
  }

  /**
   * 热身（2026-11-20：手机首进卡顿）：把上传过的网格（和 extra 里另给的组合）会用到的每一遍的管线现在就建好——
   * 主遍、淡出遍、阴影、描边、剪影、蒙皮的残影；不等第一次画到某个组合（新的敌人、第一次冲刺的残影、第一次被挡住的剪影）
   * 时才现编（Safari 在显卡进程里编，编的那一帧卡）。已经建过的不重建。返回新建了几条；等它们编完用 ready()。
   * 不画任何东西，画面不变
   */
  warm(extra: readonly MeshCombo[] = []): number {
    const before = this.stats.pipelines;
    for (const c of [...this.combos.values(), ...extra]) {
      this.pipes.meshPipeline('main', c.kind, c.skinned, c.mask, c.doubleSided);
      this.pipes.meshPipeline('main', c.kind, c.skinned, c.mask, c.doubleSided, false);
      this.pipes.meshPipeline('shadow', 'toon', c.skinned, c.mask, c.doubleSided);
      this.pipes.meshPipeline('outline', 'toon', c.skinned, false, false);
      // 精简顶点的那两条（没开 compactVertices 时和上面是同一条，不另建）
      if (!c.mask) this.pipes.meshPipeline('shadow', 'toon', c.skinned, false, c.doubleSided, true, false, true);
      this.pipes.meshPipeline('outline', 'toon', c.skinned, false, false, true, false, true);
      this.pipes.meshPipeline('silhouette', 'toon', c.skinned, c.mask, c.doubleSided);
      if (c.skinned) this.pipes.meshPipeline('ghost', 'toon', true, c.mask, c.doubleSided);
    }
    // 水面：有水时把这一档的管线也建好
    if (this.water.surface !== null) this.waterGpu.waterPipeline(this.water.quality);
    return this.stats.pipelines - before;
  }

  /** 上传过的网格用到的管线组合（热身、调试用） */
  meshCombos(): MeshCombo[] {
    return [...this.combos.values()];
  }

  /**
   * 热身时真画一次几条固定管线（2026-11-20）：在相机注视点放两颗粒子（解析形状、特效贴图各一颗）、一段拖尾、一道光束、
   * 一块地面标记、一个伤害数字（场上还没有数字时）——全都不透明度 0（数字除外：它只在加载图盖着时出），寿命极短。
   * 第一次画到它们的那一帧（编着色器的变体、长缓冲）在加载图下面过掉，不落在游戏里。
   * 返回收尾函数：拿掉拖尾、光束、标记和数字；粒子下一次走特效时钟就没了（透明的，没走也不出画）
   */
  warmFx(): () => void {
    const t = this.camera.target;
    const x = t[0] ?? 0;
    const y = (t[1] ?? 0) + 0.5;
    const z = t[2] ?? 0;
    const clear: [number, number, number, number] = [0, 0, 0, 0];
    const sprite = this.fx.ready ? 0 : -1;
    this.particles.emit({ position: [x, y, z], life: 0.001, size: 0.01, color: clear, colorEnd: clear, priority: 3 });
    this.particles.emit({ position: [x, y, z], life: 0.001, size: 0.01, color: clear, colorEnd: clear, sprite, priority: 3 });
    const trail = this.trails.create({ lifetime: 0.05, opacity: 0, color: [0, 0, 0], ...(sprite >= 0 ? { sprite } : {}) });
    trail.push([x, y, z], [x + 0.1, y, z]);
    trail.push([x, y, z + 0.05], [x + 0.1, y, z + 0.05]);
    const beam = this.beams.add({ color: [0, 0, 0], width: 0.01, opacity: 0 });
    beam.set(x, y, z, x + 0.1, y, z);
    const mark = this.marks.add({ kind: 'circle', x, y: z, radius: 0.05 }, { color: [0, 0, 0], pattern: 'telegraph', opacity: 0, fadeIn: 0 });
    const text = this.floatText;
    const digit = '0123456789'.split('').find((c) => text.has(c));
    const spawnedText = digit !== undefined && text.count === 0;
    if (spawnedText) text.spawn({ text: digit, position: [x, y, z], color: [0, 0, 0], size: 0.001, style: 'normal', life: 0.001, velocity: [0, 0] });
    return () => {
      trail.remove();
      beam.remove();
      mark.remove();
      if (spawnedText) text.clear();
    };
  }

  // ------------------------------------------------------------------ 画面尺寸

  /** 画布的像素尺寸变了就重建渲染目标。render() 里会自动调 */
  /**
   * 画布的 CSS 尺寸（clientWidth / clientHeight）。有 ResizeObserver 时记在它的回调里读的值（回调在排版之后跑，读它不逼排版）——
   * render 在表现模块改完一帧的 DOM 之后才跑，这时直接读 clientWidth 会逼浏览器当场重排一次（手机性能：每帧一次强制排版）。
   * 尺寸变了的那一帧晚一帧跟上（画布的 CSS 照样拉伸）。没有 ResizeObserver（Node 的测试）照旧每帧直接读
   */
  private clientW = -1;
  private clientH = -1;
  private sizeWatch: ResizeObserver | null | undefined;
  private clientSize(): void {
    const canvas = this.gpu.canvas;
    if (this.sizeWatch === undefined) {
      this.sizeWatch = null;
      if (typeof ResizeObserver === 'function' && typeof canvas.addEventListener === 'function') {
        this.sizeWatch = new ResizeObserver(() => {
          this.clientW = canvas.clientWidth;
          this.clientH = canvas.clientHeight;
        });
        this.sizeWatch.observe(canvas);
      }
    }
    if (this.sizeWatch === null || this.clientW < 0) {
      this.clientW = canvas.clientWidth;
      this.clientH = canvas.clientHeight;
    }
  }

  private syncSize(): void {
    const canvas = this.gpu.canvas;
    this.clientSize();
    const cw = this.clientW;
    const ch = this.clientH;
    // 画布（交换链）和 3D 的渲染目标分开定尺寸：画布按界面的像素比（血条、数字、标签在最终遍里按它画），
    // 渲染目标按 3D 的渲染分辨率（maxPixelRatio）；两者一样大时和原来逐像素相同
    let w = Math.max(1, canvas.width);
    let h = Math.max(1, canvas.height);
    if (this.options.autoResize && cw > 0 && ch > 0) {
      const device = globalThis.devicePixelRatio || 1;
      const sceneRatio = Math.min(device, this.options.maxPixelRatio);
      const canvasRatio = Math.min(device, Math.max(this.options.maxOverlayRatio, this.options.maxPixelRatio));
      const max = this.device.limits.maxTextureDimension2D;
      const cwPx = Math.min(Math.max(1, Math.floor(cw * canvasRatio)), max);
      const chPx = Math.min(Math.max(1, Math.floor(ch * canvasRatio)), max);
      if (canvas.width !== cwPx || canvas.height !== chPx) {
        canvas.width = cwPx;
        canvas.height = chPx;
      }
      w = sceneRatio >= canvasRatio ? cwPx : Math.min(cwPx, Math.max(1, Math.floor(cw * sceneRatio)));
      h = sceneRatio >= canvasRatio ? chPx : Math.min(chPx, Math.max(1, Math.floor(ch * sceneRatio)));
    }
    // 贴图标签按画布像素画：像素比 = 画布像素 ÷ CSS 像素
    if (cw > 0) this.labels.ratio = Math.round((Math.max(1, canvas.width) / cw) * 1000) / 1000;
    this.shapes.ratio = this.labels.ratio;
    this.sprites.ratio = this.labels.ratio;
    this.ui.ratio = this.labels.ratio;
    // 时间抗锯齿：输出 = 渲染分辨率 × upscale，不超过画布
    const taa = this.taa.enabled;
    const up = taa ? Math.min(2, Math.max(1, this.taa.upscale || 1)) : 1;
    const outW = up > 1 ? Math.max(w, Math.min(canvas.width, Math.round(w * up))) : w;
    const outH = up > 1 ? Math.max(h, Math.min(canvas.height, Math.round(h * up))) : h;
    const now = this.targets;
    if (now && now.width === w && now.height === h && now.outWidth === outW && now.outHeight === outH && (now.shaded !== null) === taa) return;
    if (now) for (const t of now.textures) t.destroy();
    this.targets = createTargets(this.device, this.pipes.layouts, this.linearSampler, this.uniforms.postBuffer, this.uniforms.bloomBuffer, w, h, this.targetFormats, taa ? { width: outW, height: outH } : null);
  }

  /**
   * 像素比上限：画布像素 = CSS 尺寸 × min(设备像素比, 上限)。运行时可改，下一帧按新尺寸重建渲染目标
   * （设置面板的"渲染分辨率"用它；小于 1 = 降分辨率渲染再由浏览器拉伸）。取值夹在 0.25–4；只在 autoResize 开着时起作用
   */
  get maxPixelRatio(): number {
    return this.options.maxPixelRatio;
  }
  set maxPixelRatio(v: number) {
    if (!Number.isFinite(v)) return;
    this.options.maxPixelRatio = Math.min(4, Math.max(0.25, v));
  }

  /** 画布（界面那几样：血条、数字、贴图标签）的像素比上限；见 RendererOptions.maxOverlayRatio。取值夹在 0.25–4 */
  get maxOverlayRatio(): number {
    return this.options.maxOverlayRatio;
  }
  set maxOverlayRatio(v: number) {
    if (!Number.isFinite(v)) return;
    this.options.maxOverlayRatio = Math.min(4, Math.max(0.25, v));
  }

  /** 画布（交换链）的像素尺寸：界面那几样按它画；3D 的渲染目标见 size */
  get canvasSize(): { width: number; height: number } {
    return { width: Math.max(1, this.gpu.canvas.width), height: Math.max(1, this.gpu.canvas.height) };
  }

  /** 当前渲染目标的像素尺寸 */
  get size(): { width: number; height: number } {
    return { width: this.targets?.width ?? this.gpu.canvas.width, height: this.targets?.height ?? this.gpu.canvas.height };
  }

  // ------------------------------------------------------------------ 每帧

  /** 推进拖尾、粒子、地面标记的淡入淡出、伤害数字、闪光和一次性光束的衰减、残影的淡出。dt 用特效时钟（顿帧时照常走） */
  updateFx(dt: number): void {
    this.trails.update(dt);
    this.particles.update(dt);
    this.marks.update(dt);
    this.decals.update(dt);
    this.fxMeshes.update(dt);
    this.debris.update(dt);
    this.floatText.update(dt);
    this.lights.update(dt);
    this.beams.update(dt);
    this.strokes.update(dt);
    this.distort.update(dt);
    this.grade.update(dt);
    this.ghosts.update(dt);
  }

  /**
   * 画一帧。time 是特效时钟的当前秒数（只影响着色器里随时间变的东西）。
   * 相机、灯光、各项设置直接改 renderer.camera / light / toon / outline / shadow / fog / post，下一帧生效。
   */
  render(time = 0): void {
    const t0 = performance.now();
    const device = this.device;
    const pipes = this.pipes;
    const fxGpu = this.fxGpu;
    const overlays = this.overlays;
    // 画质档（RendererOptions.quality）：按档位和上一帧的帧间隔调 3D 的分辨率、阴影、后处理——在定渲染目标的尺寸之前
    if (this.qualityControl !== null) {
      this.clientSize();
      const frameMs = this.lastRenderAt >= 0 ? t0 - this.lastRenderAt : undefined;
      if (this.clientW > 0 && this.clientH > 0) this.qualityControl.frame(this, this.clientW, this.clientH, frameMs);
    }
    this.lastRenderAt = t0;
    this.syncSize();
    const targets = this.targets!;
    if (!pipes.compositePipeline || !pipes.finalPipeline) return;

    this.camera.update(targets.width / targets.height);
    extractFrustumPlanes(this.camera.viewProj, this.camPlanes);

    const shadowOn = this.shadow.enabled;
    const L = normalize(this.light.direction);
    if (shadowOn) {
      this.ensureShadowMap();
      for (let i = 0; i < MAX_SHADOW_CASCADES; i++) this.fitRadii[i] = this.wantFits[i]!.radius;
      this.cascadeCount = fitShadowCascades(
        {
          invViewProj: this.camera.invViewProj,
          cameraPos: this.camera.position,
          lightDir: L,
          resolution: this.shadowResolution,
          maxDistance: this.shadow.maxDistance,
          casterHeight: this.shadow.casterHeight,
          backExtend: this.shadow.backExtend,
          bounds: this.shadow.bounds,
          cascades: this.shadowLayers,
          lambda: this.shadow.cascadeLambda,
          fit: this.shadow.cascadeFit,
          prevRadii: this.fitRadii,
        },
        this.wantFits,
      );
      // 这一帧没用上的那几张：半径清零，下次用上时重新取
      for (let i = this.cascadeCount; i < MAX_SHADOW_CASCADES; i++) this.wantFits[i]!.radius = this.fits[i]!.radius = 0;
      // 隔几帧才画的：没轮到、上次那张又还盖得住，就接着用（各张错开，不挤在同一帧）
      this.shadowSkip = 0;
      this.shadowFrame++;
      for (let i = 0; i < this.cascadeCount; i++) {
        const every = Math.floor(this.shadow.refresh[i] ?? 1);
        if (every > 1 && this.shadowFrame % every !== i % every && fitDrift(this.fits[i]!, this.wantFits[i]!) < SHADOW_DRIFT) this.shadowSkip |= 1 << i;
        else copyFit(this.wantFits[i]!, this.fits[i]!);
      }
      for (let i = 0; i < this.cascadeCount; i++) extractFrustumPlanes(this.fits[i]!.viewProj, this.lightPlanes.subarray(i * 24, i * 24 + 24));
    }

    // 天空遮挡图：镜头挪开几米、或者隔了几十帧（房子换了精细的模型）才重画
    let skyDraw = false;
    if (shadowOn && this.skyLayer >= 0) {
      const p = this.camera.position;
      const R = Math.max(this.weather.shelter, this.skylight.strength > 0 ? this.skylight.range + 8 : 0);
      if (++this.skyAge > 50 || Math.hypot(p[0]! - this.skyAt[0], p[1]! - this.skyAt[1], p[2]! - this.skyAt[2]) > R * 0.15) {
        skyDraw = true;
        this.skyAge = 0;
        this.skyAt[0] = p[0]!;
        this.skyAt[1] = p[1]!;
        this.skyAt[2] = p[2]!;
        const box = { min: [p[0]! - R, p[1]! - 24, p[2]! - R] as Vec3, max: [p[0]! + R, p[1]! + 24, p[2]! + R] as Vec3 };
        this.skyFit = fitShadow({ invViewProj: this.camera.invViewProj, cameraPos: p, lightDir: [0, 1, 0], resolution: this.shadowResolution, maxDistance: 1, casterHeight: 0, backExtend: 120, bounds: box }, this.skyFit);
        extractFrustumPlanes(this.skyFit.viewProj, this.lightPlanes.subarray(this.cascadeCount * 24, this.cascadeCount * 24 + 24));
      }
    }

    this.localActive = (this.post.localShadows > 0 || this.post.localHighlights > 0) && pipes.localPipelines.every((p) => p !== null);
    this.occlusionActive = this.post.aoMode === 'ambient' && (this.post.ao > 0 || this.post.contact > 0) && pipes.needOcclusion();
    this.bloomActive =
      this.bloom.strength > 0 &&
      pipes.bloomPrefilterPipeline !== null &&
      pipes.bloomDownPipeline !== null &&
      pipes.bloomUpPipeline !== null;
    // 点光投影：挑灯、六面的取景接在主光的级联（和天空遮挡图）后面，一起剔除
    const pointLights = this.lights.selectShadows(this.camera.target, (x, y, z, r) => sphereInFrustum(this.camPlanes, x, y, z, r));
    const pointAt = shadowOn ? this.cascadeCount + (skyDraw ? 1 : 0) : 0;
    this.fitPointShadows(pointLights, pointAt);
    this.cull(shadowOn, skyDraw, pointAt, pointLights);
    this.uploadScene();
    // 薄料（材质的 sheer）：画面里有、管线编好了才多一遍
    const sheerOn = this.batches.sheerDepth >= 0 && pipes.needSheer();
    this.sheerDepth = sheerOn ? this.batches.sheerDepth + this.camera.near : 0;
    // 投影贴花：看得见的打包；管线头一次用到才编
    const decals = this.decals.count > 0 ? this.decals.build(this.camPlanes) : null;
    if (decals !== null) pipes.needDecals();
    const decalCount = decals !== null && pipes.decalPipeline !== null && pipes.decalLightPipeline !== null && pipes.markLatePipeline !== null ? decals.count : 0;
    if (decals !== null && decalCount > 0) fxGpu.uploadDecals(decals);
    this.fxInfo[0] = decalCount > 0 ? 1 : 0;
    this.fxInfo[1] = this.weather.snowTone;
    // 屏幕扭曲：有扭曲精灵（而且管线编好了）才画那一遍；没有的帧最终遍不取偏移缓冲
    const distortBuilt = this.distort.active && pipes.distortPipeline !== null ? this.distort.build() : null;
    const distortCount = distortBuilt?.count ?? 0;
    const distortOn = distortCount > 0;
    if (distortBuilt !== null && distortOn) device.queue.writeBuffer(this.distortBuffer, 0, distortBuilt.data as Float32Array<ArrayBuffer>, 0, distortCount * DISTORT_INSTANCE_FLOATS);
    // 时间抗锯齿：这一帧的相机错开不到一个像素
    const jitter = this.beginTaa(targets);
    this.fxInfo[2] = jitter ? 5.588238 * (this.taaGpu!.frame % 64) : 0;
    this.fxInfo[3] = jitter ? this.taa.mipBias : 0;
    writeFrameUniforms(device.queue, this.uniforms, this, L, time, shadowOn, targets, this.fits, shadowOn ? this.cascadeCount : 1, this.shadowResolution, this.clientH, this.bloomActive, distortOn ? this.distort.scale : 0, shadowOn && this.skyLayer >= 0 ? { fit: this.skyFit, layer: this.skyLayer } : null, this.skylight.strength > 0 ? this.skyVolume : null, jitter);
    if (jitter) this.writeSteady(targets);
    this.strands.prepare(this.camera.position, this.uniforms.frameData[FRAME.lightDir + 3]!);
    for (let i = 0; i < pointLights * POINT_SHADOW_FACES; i++) {
      this.uniforms.frameData.set(this.pointMats[i]!, FRAME.viewProj);
      device.queue.writeBuffer(this.pointShadows.frames[i]!, 0, this.uniforms.frameData);
    }
    if (skyDraw) {
      this.uniforms.frameData.set(this.skyFit.viewProj, FRAME.viewProj);
      device.queue.writeBuffer(this.uniforms.shadowFrameBuffers[MAX_SHADOW_CASCADES]!, 0, this.uniforms.frameData);
    }

    // 拖尾和光束是同一种带状几何，接在同一个顶点缓冲里一次画完
    const trail = this.trails.build();
    const beam = this.beams.build(this.camera.position);
    const stroke = this.strokes.build(this.camera.position, time);
    const ribbonVertices = trail.vertexCount + beam.vertexCount + stroke.vertexCount;
    if (ribbonVertices > 0) fxGpu.uploadRibbons(trail, beam, stroke, ribbonVertices);
    const parts = this.particles.build(this.camera.position);
    if (parts.count > 0) {
      device.queue.writeBuffer(fxGpu.particleBuffer, 0, parts.data as Float32Array<ArrayBuffer>, 0, parts.count * PARTICLE_INSTANCE_FLOATS);
    }

    const meshes = this.fxMeshes.count > 0 ? this.fxMeshes.build() : null;
    if (meshes !== null) pipes.needFxMesh();
    const meshCount = meshes !== null && pipes.fxMeshPipeline !== null ? meshes.count : 0;
    if (meshes !== null && meshCount > 0) fxGpu.uploadFxMeshes(meshes);

    const marks = this.marks.build();
    if (marks.count > 0) fxGpu.uploadMarks(marks);
    // 伤害数字和血条的实例数据只在变了的时候传（数字的动画在顶点着色器里按年龄算）
    this.syncAtlas();
    const text = this.floatText.build();
    if (text.count > this.textCapacity) {
      while (text.count > this.textCapacity) this.textCapacity *= 2;
      this.textBuffer.destroy();
      this.textBuffer = device.createBuffer({
        label: 'float-text',
        size: this.textCapacity * TEXT_INSTANCE_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.textStale = true;
    }
    if ((text.dirty || this.textStale) && text.count > 0) {
      device.queue.writeBuffer(this.textBuffer, 0, text.data as Float32Array<ArrayBuffer>, 0, text.count * TEXT_INSTANCE_FLOATS);
      this.textStale = false;
    }
    const bars = this.bars.build();
    if (bars.count > this.barCapacity) {
      while (bars.count > this.barCapacity) this.barCapacity *= 2;
      this.barBuffer.destroy();
      this.barBuffer = device.createBuffer({
        label: 'bars',
        size: this.barCapacity * BAR_INSTANCE_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.barStale = true;
    }
    if ((bars.dirty || this.barStale) && bars.count > 0) {
      device.queue.writeBuffer(this.barBuffer, 0, bars.data as Float32Array<ArrayBuffer>, 0, bars.count * BAR_INSTANCE_FLOATS);
      this.barStale = false;
    }

    const waterGpu = this.waterGpu;
    const waterPipe = waterGpu.prepare(time);

    const spriteCount = this.spriteGpu.sync();
    const labels = overlays.syncLabels();
    const shapes = overlays.syncShapes();
    const uiT0 = performance.now();
    const uiCount = overlays.syncUi();
    let uiMs = performance.now() - uiT0;

    const stats = this.stats;
    stats.drawCalls = 0;
    stats.triangles = 0;
    stats.waterTriangles = 0;
    stats.particles = parts.count;
    stats.trailVertices = trail.vertexCount;
    stats.beams = beam.beams;
    stats.strokes = stroke.strokes;
    stats.distorts = distortOn ? distortCount : 0;
    stats.ribbonVertices = ribbonVertices;
    stats.decals = this.marks.decals;
    {
      // 粒子的过度绘制：面积（平方米）× 每米多少像素的平方 ÷ 屏幕的像素数
      const cam = this.camera;
      const dist = Math.hypot(cam.position[0]! - cam.target[0]!, cam.position[1]! - cam.target[1]!, cam.position[2]! - cam.target[2]!) || 1;
      const pxPerMeter = targets.height / (2 * dist * Math.tan(cam.fov / 2));
      stats.particleOverdraw = (this.particles.area * pxPerMeter * pxPerMeter) / Math.max(1, targets.width * targets.height);
    }
    stats.marks = marks.count;
    stats.projected = decalCount;
    stats.fxMeshes = meshCount;
    stats.floatGlyphs = text.count;
    stats.bars = this.bars.count;
    stats.labels = labels;
    stats.sprites = spriteCount;
    // 热身的读数：上一次 render 以来（含这一帧里刚建的）
    this.warmCounter.endFrame();

    if (this.options.debug) device.pushErrorScope('validation');
    const encoder = device.createCommandEncoder({ label: 'frame' });
    const timing = this.querySet && !this.queryBusy ? this.querySet : null;
    let firstPass = true;
    // 按遍量时：这一帧第 i 个带时间戳的遍叫什么（读回来时按名字加起来）
    const passNames: string[] = [];
    const perPass = timing !== null && this.options.passTiming;
    const stamp = (isLast: boolean, name: string): GPURenderPassTimestampWrites | undefined => {
      if (!timing) return undefined;
      if (perPass) {
        // 每遍一对；超出的遍不量（最后一遍总要量：它的结尾是整帧的结尾）
        if (passNames.length >= MAX_TIMED_PASSES - 1 && !isLast) return undefined;
        const i = passNames.length;
        passNames.push(name);
        return { querySet: timing, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 };
      }
      const w: GPURenderPassTimestampWrites = { querySet: timing };
      if (firstPass) w.beginningOfPassWriteIndex = 0;
      if (isLast) w.endOfPassWriteIndex = 1;
      const use = firstPass || isLast;
      firstPass = false;
      return use ? w : undefined;
    };

    // 1. 阴影遍
    // 级联：每张一遍（各自的光源矩阵、各自剔除出来的投影体）。这一帧没用上的层也清掉（深度 1 = 照得到），免得留着旧的影子
    for (let c = 0; shadowOn && c < this.shadowLayers; c++) {
      if (c < this.cascadeCount && (this.shadowSkip & (1 << c)) !== 0) continue; // 接着用上次画的
      const ts = stamp(false, c === 0 ? 'shadow' : `shadow${c}`);
      const pass = encoder.beginRenderPass({
        label: 'shadow',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowLayerViews[c]!,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
        ...(ts ? { timestampWrites: ts } : {}),
      });
      if (c < this.cascadeCount) {
        pass.setBindGroup(0, this.frameShadowGroups[c]!);
        pass.setBindGroup(2, this.instanceGroup);
        pass.setBindGroup(3, this.skinGroup);
        this.batches.drawBatches(pass, 'shadow', c);
        stats.drawCalls += this.strands.drawShadow(pass);
      }
      pass.end();
    }
    if (skyDraw) {
      const pass = encoder.beginRenderPass({
        label: 'sky-shelter',
        colorAttachments: [],
        depthStencilAttachment: { view: this.shadowLayerViews[this.skyLayer]!, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      pass.setBindGroup(0, this.frameShadowGroups[MAX_SHADOW_CASCADES]!);
      pass.setBindGroup(2, this.instanceGroup);
      pass.setBindGroup(3, this.skinGroup);
      this.batches.drawBatches(pass, 'shadow', this.cascadeCount);
      pass.end();
    }
    // 点光投影：每盏六面。空着的名额不画（没有灯指着它）
    for (let i = 0; i < pointLights * POINT_SHADOW_FACES; i++) {
      if (this.lights.slots[Math.floor(i / POINT_SHADOW_FACES)]!.light === null) continue;
      // 按遍量时每盏只量最后一面（遍数有上限）；整帧的时间不受影响
      const ts = !perPass || i % POINT_SHADOW_FACES === POINT_SHADOW_FACES - 1 ? stamp(false, 'point-shadow') : undefined;
      const pass = encoder.beginRenderPass({
        label: 'point-shadow',
        colorAttachments: [],
        depthStencilAttachment: { view: this.pointShadows.layers[i]!, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, this.pointShadows.groups[i]!);
      pass.setBindGroup(2, this.instanceGroup);
      pass.setBindGroup(3, this.skinGroup);
      this.batches.drawBatches(pass, 'shadow', pointAt + i);
      stats.drawCalls += this.strands.drawShadow(pass);
      pass.end();
    }
    stats.shadowDraws = stats.drawCalls;
    if (skyDraw && this.skyVolume && this.skylight.strength > 0) this.skyVolume.update(encoder, this.shadowView, this.skyLayer, this.skyFit.shadowMat, this.skyAt, this.skylight.range, L);

    // 2. 主遍
    {
      const bg = this.background ?? this.fog.color;
      const ts = stamp(false, 'main');
      // 4 采样：画在多重采样的目标上、画完解析到 hdr / gbuf，多重采样的那两张不留；1 采样：直接画在 hdr / gbuf 上（msaaColor / msaaGbuf 就是它们）
      const multi = this.targetFormats.samples > 1;
      const pass = encoder.beginRenderPass({
        label: 'main',
        colorAttachments: [
          {
            view: targets.msaaColor,
            ...(multi ? { resolveTarget: targets.hdr } : {}),
            clearValue: [bg[0], bg[1], bg[2], 1],
            loadOp: 'clear',
            storeOp: multi ? 'discard' : 'store',
          },
          {
            view: targets.msaaGbuf,
            ...(multi ? { resolveTarget: targets.gbuf } : {}),
            clearValue: [0, 0, 0, 0],
            loadOp: 'clear',
            storeOp: multi ? 'discard' : 'store',
          },
        ],
        depthStencilAttachment: {
          view: targets.msaaDepth,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          // 薄料那一遍还要和它比
          depthStoreOp: sheerOn ? 'store' : 'discard',
        },
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, this.frameMainGroup);
      pass.setBindGroup(2, this.instanceGroup);
      pass.setBindGroup(3, this.skinGroup);
      // 场景 → 剪影 → 角色 → 淡出中的：画剪影的那一刻深度缓冲里只有场景
      this.batches.drawBatches(pass, 'main');
      if (stats.silhouettes > 0) this.batches.drawBatches(pass, 'silhouette');
      this.batches.drawBatches(pass, 'late');
      this.batches.drawBatches(pass, 'fade');
      // 主角：别的角色都进了深度缓冲之后再画它的剪影和本体——被人堆埋住时也看得见自己
      if (stats.silhouettesOver > 0) {
        this.batches.drawBatches(pass, 'silhouetteTop');
        this.batches.drawBatches(pass, 'top');
      }
      if (this.outline.mode === 'hull' || this.outline.mode === 'mixed') this.batches.drawBatches(pass, 'outline');
      // 天：补在没盖到的采样点上，边上才混得对（要混的东西——发丝、水——之前）
      if (multi && this.post.skyEdges && this.post.sky > 0 && this.envMips > 0.5 && pipes.needSkyFill()) {
        pass.setPipeline(pipes.skyFillPipeline!);
        pass.draw(3);
        stats.drawCalls++;
      }
      // 逐根的发丝：不透明的东西之后（深度已经有了头和身体），写深度
      if (this.strands.count > 0) {
        stats.drawCalls += this.strands.draw(pass);
        pass.setBindGroup(2, this.instanceGroup);
        pass.setBindGroup(3, this.skinGroup);
      }
      // 水面：不透明的东西、角色和外壳描边之后（水下的那一截按透明度盖住），地面标记之前（标记画在水面上面）
      if (waterPipe !== null && waterGpu.waterGroup !== null && waterGpu.waterVertices !== null && waterGpu.waterIndices !== null) {
        pass.setPipeline(waterPipe);
        pass.setBindGroup(1, waterGpu.waterGroup);
        pass.setVertexBuffer(0, waterGpu.waterVertices);
        pass.setIndexBuffer(waterGpu.waterIndices, 'uint32');
        pass.drawIndexed(waterGpu.waterIndexCount);
        stats.drawCalls++;
        stats.waterTriangles = waterGpu.waterIndexCount / 3;
      }
      // 地面标记：在不透明物体和外壳描边之后，贴地、半透明
      if (marks.count > 0 && pipes.markPipeline && decalCount === 0) {
        pass.setPipeline(pipes.markPipeline);
        pass.setVertexBuffer(0, fxGpu.markBuffer);
        pass.setBindGroup(1, fxGpu.terrainGroup);
        pass.setBindGroup(2, fxGpu.fxTexGroup);
        const n = fxGpu.terrainGrid !== null ? MARK_GRID : 1;
        pass.draw(6 * n * n, marks.count);
        stats.drawCalls++;
        // 第 2 组还给实例数据：后面的残影还要画网格
        pass.setBindGroup(2, this.instanceGroup);
      }
      // 残影：最后画（不写深度，要排在地面标记之后，不然标记会盖到它身上）
      if (stats.ghosts > 0) this.batches.drawBatches(pass, 'ghost');
      pass.end();
    }

    // 2a. 薄料：累加到自己的两张目标上，合成遍里铺完天和云再盖（sheer.ts）
    stats.sheers = 0;
    const sheer = sheerOn ? sheerLayer(this.device, pipes.layouts, targets, this.targetFormats) : null;
    if (sheer !== null) {
      const ts = stamp(false, 'sheer'), before = stats.drawCalls;
      const pass = encoder.beginRenderPass({
        label: 'sheer',
        colorAttachments: sheer.color,
        depthStencilAttachment: { view: targets.msaaDepth, depthReadOnly: true },
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, this.frameMainGroup);
      pass.setBindGroup(2, this.instanceGroup);
      pass.setBindGroup(3, this.skinGroup);
      this.batches.drawBatches(pass, 'sheer');
      pass.end();
      stats.sheers = stats.drawCalls - before;
    }

    // 2b. 投影贴花：盖在解析好的 HDR 颜色上（读 G 缓冲），合成遍的遮蔽、反射、体积光照常算在它上面。
    // 地面标记这时排到贴花后面画：血不能盖住预警圈
    if (decalCount > 0) {
      // 先把料叠好（底色、法线和粗糙度、自发光），再整屏算一次光照：叠多少层，光照都只算一次
      const layers = decalLayers(this.device, pipes.layouts, targets);
      const stack = stamp(false, 'decal-stack');
      const fill = encoder.beginRenderPass({
        label: 'decal-stack',
        colorAttachments: layers.views.map((view) => ({ view, loadOp: 'clear' as const, storeOp: 'store' as const, clearValue: [0, 0, 0, 0] })),
        ...(stack ? { timestampWrites: stack } : {}),
      });
      fill.setBindGroup(0, this.frameMainGroup);
      fill.setBindGroup(1, targets.fxGroup);
      fill.setBindGroup(2, fxGpu.fxTexGroup);
      fill.setPipeline(pipes.decalPipeline!);
      fill.setVertexBuffer(0, fxGpu.decalBuffer);
      fill.draw(36, decalCount);
      fill.end();
      const ts = stamp(false, 'decals');
      const pass = encoder.beginRenderPass({
        label: 'decals',
        colorAttachments: [{ view: targets.hdr, loadOp: 'load', storeOp: 'store' }],
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, this.frameMainGroup);
      pass.setBindGroup(1, targets.fxGroup);
      pass.setBindGroup(2, layers.group);
      pass.setPipeline(pipes.decalLightPipeline!);
      pass.draw(3);
      stats.drawCalls += 2;
      if (marks.count > 0) {
        pass.setPipeline(pipes.markLatePipeline!);
        pass.setVertexBuffer(0, fxGpu.markBuffer);
        pass.setBindGroup(1, fxGpu.terrainGroup);
        pass.setBindGroup(2, fxGpu.fxTexGroup);
        pass.setBindGroup(3, targets.fxGroup);
        const n = fxGpu.terrainGrid !== null ? MARK_GRID : 1;
        pass.draw(6 * n * n, marks.count);
        stats.drawCalls++;
      }
      pass.end();
    }

    // 3a. 云海（缺省关）：半分辨率走一遍，合成遍里叠上去
    this.cloudTime = time;
    const cloudsOn =
      this.clouds.enabled &&
      this.clouds.opacity > 0 &&
      this.needClouds().march(encoder, this.clouds, time, this.frameMainGroup, targets.gbuf, targets.width, targets.height, perPass ? stamp(false, 'clouds') : undefined);
    if (cloudsOn) stats.drawCalls++;

    // 3 之前. 遮蔽单独一遍（缺省不走）：半分辨率，合成遍里按深度糊着用
    if (this.occlusionActive) {
      const ts = stamp(false, 'occlusion');
      const pass = encoder.beginRenderPass({
        label: 'occlusion',
        colorAttachments: [{ view: occlusionLayer(this.device, pipes.layouts, targets), loadOp: 'clear', storeOp: 'store', clearValue: [1, 0, 0, 1] }],
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, this.frameMainGroup);
      pass.setBindGroup(1, targets.compositeGroup);
      pass.setPipeline(pipes.occlusionPipeline!);
      pass.draw(3);
      pass.end();
      stats.drawCalls++;
    }

    // 3 之前. 雨后地面的倒影单独一遍（weather.pools，缺省不走）：半分辨率，合成遍里糊着用
    if (this.weather.pools > 0 && this.post.ssr > 0 && pipes.needMirror()) {
      const ts = stamp(false, 'mirror');
      const pass = encoder.beginRenderPass({
        label: 'mirror',
        colorAttachments: [{ view: mirrorLayer(this.device, pipes.layouts, targets), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, this.frameMainGroup);
      pass.setBindGroup(1, targets.compositeGroup);
      pass.setPipeline(pipes.mirrorPipeline!);
      pass.draw(3);
      pass.end();
      stats.drawCalls++;
    }

    // 3. 合成遍：边缘检测墨线 + 特效
    // 开着时间抗锯齿时拆成两截：合成先画在 shaded 上 → 解析（taa.ts）→ 铺进 composite 再画特效
    const late = jitter ? this.steadyGroup! : this.frameMainGroup;
    {
      const ts = stamp(false, 'composite');
      let pass = encoder.beginRenderPass({
        label: 'composite',
        colorAttachments: [{ view: jitter ? targets.shaded! : targets.composite, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, this.frameMainGroup);
      pass.setBindGroup(1, targets.compositeGroup);
      pass.setBindGroup(2, targets.occlusionGroup);
      pass.setBindGroup(3, targets.mirrorGroup);
      pass.setPipeline(pipes.compositePipeline);
      pass.draw(3);
      stats.drawCalls++;
      if (cloudsOn) {
        this.cloudGpu!.blend(pass);
        stats.drawCalls++;
      }
      // 薄料：天、云、体积光都铺好了，盖上去；时间抗锯齿、泛光算在它后面
      if (sheer !== null) {
        pass.setPipeline(pipes.sheerPipeline!);
        pass.setBindGroup(1, sheer.group);
        pass.draw(3);
        stats.drawCalls++;
      }
      if (jitter) {
        pass.end();
        const cam = this.camera;
        const movers = this.movers!;
        this.raster.set(cam.viewProj);
        offsetProjection(this.raster, 0, jitter[0], jitter[1], targets.width, targets.height);
        movers.draw(encoder, targets.width, targets.height, cam.viewProj, this.instanceBuffer, this.jointBuffer, this.batches, this.instanceGroup, this.skinGroup, { raster: this.raster, clock: this.motionClock, dirty: this.uploaded }, perPass ? stamp(false, 'movers') : undefined);
        this.taaGpu!.resolve(
          encoder,
          { shaded: targets.shaded!, gbuf: targets.gbuf, motion: movers.view!, width: targets.width, height: targets.height, outWidth: targets.outWidth, outHeight: targets.outHeight, viewProj: cam.viewProj, proj: cam.proj, jitter, settings: this.taa },
          perPass ? stamp(false, 'taa') : undefined,
        );
        const fxTs = perPass ? stamp(false, 'effects') : undefined;
        pass = encoder.beginRenderPass({
          label: 'effects',
          colorAttachments: [{ view: targets.composite, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
          ...(fxTs ? { timestampWrites: fxTs } : {}),
        });
        this.taaGpu!.output(pass);
        pass.setBindGroup(0, late);
        stats.drawCalls += 2;
      }
      // 图片精灵：在带状特效和粒子下面
      if (spriteCount > 0 && pipes.spritePipeline && this.spriteGpu.group && this.spriteGpu.buffer) {
        pass.setPipeline(pipes.spritePipeline);
        pass.setBindGroup(1, targets.fxGroup);
        pass.setBindGroup(2, this.spriteGpu.group);
        pass.setVertexBuffer(0, this.spriteGpu.buffer);
        pass.draw(4, spriteCount);
        stats.drawCalls++;
      }
      if (ribbonVertices > 0 && pipes.ribbonPipeline) {
        pass.setPipeline(pipes.ribbonPipeline);
        pass.setBindGroup(1, targets.fxGroup);
        pass.setBindGroup(2, fxGpu.fxTexGroup);
        pass.setVertexBuffer(0, fxGpu.ribbonBuffer);
        pass.draw(ribbonVertices);
        stats.drawCalls++;
      }
      // 特效网格：带子之后、粒子之前（罩子里的火星盖在罩子上面）
      if (meshes !== null && meshCount > 0 && fxGpu.meshShapes !== null) {
        pass.setPipeline(pipes.fxMeshPipeline!);
        pass.setBindGroup(1, targets.fxGroup);
        pass.setBindGroup(2, fxGpu.fxTexGroup);
        pass.setVertexBuffer(0, fxGpu.meshShapes.vertices);
        pass.setVertexBuffer(1, fxGpu.meshBuffer);
        pass.setIndexBuffer(fxGpu.meshShapes.indices, 'uint32');
        for (const b of meshes.batches) {
          if (b.count === 0) continue;
          const range = fxGpu.meshShapes.ranges[b.shape]!;
          pass.drawIndexed(range.count, b.count, range.start, 0, b.first);
          stats.drawCalls++;
        }
      }
      if (parts.count > 0 && pipes.particlePipeline) {
        pass.setPipeline(pipes.particlePipeline);
        pass.setBindGroup(1, targets.fxGroup);
        pass.setBindGroup(2, fxGpu.fxTexGroup);
        pass.setVertexBuffer(0, fxGpu.particleBuffer);
        pass.draw(4, parts.count);
        stats.drawCalls++;
      }
      pass.end();
    }

    // 4. 泛光：取亮部缩到一半 → 逐级缩小 → 逐级放大加回去，结果留在第 0 级
    if (this.bloomActive) {
      const levels = targets.bloom;
      const blit = (target: GPUTextureView, pipeline: GPURenderPipeline, source: GPUBindGroup, load: boolean): void => {
        const ts = perPass ? stamp(false, 'bloom') : undefined;
        const pass = encoder.beginRenderPass({
          label: 'bloom',
          colorAttachments: [{ view: target, loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
          ...(ts ? { timestampWrites: ts } : {}),
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, source);
        pass.draw(3);
        pass.end();
        stats.drawCalls++;
      };
      blit(levels[0]!, pipes.bloomPrefilterPipeline!, targets.bloomPrefilterGroup, false);
      for (let i = 1; i < levels.length; i++) blit(levels[i]!, pipes.bloomDownPipeline!, targets.bloomSources[i - 1]!, false);
      for (let i = levels.length - 2; i >= 0; i--) blit(levels[i]!, pipes.bloomUpPipeline!, targets.bloomSources[i + 1]!, true);
    }

    // 4a. 局部曝光：缩到八分之一取对数亮度 → 横竖各糊一遍，结果留在第 0 张
    if (this.localActive) {
      const P = pipes.localPipelines, into = [0, 1, 0] as const;
      for (let i = 0; i < 3; i++) {
        const ts = perPass ? stamp(false, 'local') : undefined;
        const pass = encoder.beginRenderPass({
          label: 'local',
          colorAttachments: [{ view: targets.local[into[i]!], loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
          ...(ts ? { timestampWrites: ts } : {}),
        });
        pass.setPipeline(P[i]!);
        pass.setBindGroup(0, targets.localSources[i]!);
        pass.draw(3);
        pass.end();
        stats.drawCalls++;
      }
    }

    // 4b. 屏幕扭曲：有扭曲精灵的帧才画（半分辨率的偏移缓冲，一次绘制）
    if (distortOn) {
      const ts = perPass ? stamp(false, 'distort') : undefined;
      const pass = encoder.beginRenderPass({
        label: 'distort',
        colorAttachments: [{ view: targets.distort, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setPipeline(pipes.distortPipeline!);
      pass.setBindGroup(0, late);
      pass.setVertexBuffer(0, this.distortBuffer);
      pass.draw(4, distortCount);
      pass.end();
      stats.drawCalls++;
    }

    // 运动矢量（缺省不开）：给宿主的后处理用，引擎自己的画面不读它
    if (this.motion) {
      this.motion.draw(encoder, targets.width, targets.height, this.camera.viewProj, this.instanceBuffer, this.jointBuffer, this.batches, this.instanceGroup, this.skinGroup);
    }

    // 5. 最终遍
    {
      const ts = stamp(true, 'final');
      const pass = encoder.beginRenderPass({
        label: 'final',
        colorAttachments: [
          { view: this.gpu.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
        ],
        ...(ts ? { timestampWrites: ts } : {}),
      });
      pass.setBindGroup(0, late);
      pass.setBindGroup(1, targets.finalGroup);
      pass.setBindGroup(2, targets.distortGroup);
      pass.setPipeline(pipes.finalPipeline);
      pass.draw(3);
      stats.drawCalls++;
      // 屏幕叠层：直接画在画布上（显示空间），先血条后数字
      if (bars.count > 0 && pipes.barPipeline) {
        pass.setPipeline(pipes.barPipeline);
        pass.setBindGroup(1, this.overlayGroup);
        pass.setVertexBuffer(0, this.barBuffer);
        pass.draw(4, bars.count);
        stats.drawCalls++;
      }
      if (text.count > 0 && pipes.textPipeline && this.atlasTexture) {
        pass.setPipeline(pipes.textPipeline);
        pass.setBindGroup(1, this.overlayGroup);
        pass.setVertexBuffer(0, this.textBuffer);
        pass.draw(4, text.count);
        stats.drawCalls++;
      }
      // 贴图标签（头顶的名字、状态字、台词气泡）：原来是 DOM，盖在整块画布上面——画在最上面
      if (labels > 0 && pipes.labelPipeline && overlays.labelGroup && overlays.labelBuffer) {
        pass.setPipeline(pipes.labelPipeline);
        pass.setBindGroup(1, overlays.labelGroup);
        pass.setVertexBuffer(0, overlays.labelBuffer);
        pass.draw(4, labels);
        stats.drawCalls++;
      }
      // 屏幕形状（触屏的锁定圈、瞄准指示）：原来是盖在一切画布内容上面的 DOM——画在最上面
      if (shapes > 0 && pipes.shapePipeline && overlays.shapeBuffer) {
        pass.setPipeline(pipes.shapePipeline);
        pass.setBindGroup(1, this.overlayGroup);
        pass.setVertexBuffer(0, overlays.shapeBuffer);
        pass.draw(4, shapes);
        stats.drawCalls++;
      }
      // 界面层：整层一次绘制，画在一切之上（HUD、面板、提示）
      const uiE0 = performance.now();
      this.ui.stats.drawCalls = 0;
      if (uiCount > 0 && pipes.uiPipeline && overlays.uiGroup && overlays.uiBuffer) {
        pass.setPipeline(pipes.uiPipeline);
        pass.setBindGroup(0, overlays.uiGroup);
        pass.setVertexBuffer(0, overlays.uiBuffer);
        pass.draw(4, uiCount);
        stats.drawCalls++;
        this.ui.stats.drawCalls = 1;
      }
      uiMs += performance.now() - uiE0;
      pass.end();
    }
    this.ui.stats.cpuMs = uiMs;

    if (timing && this.queryResolve && this.queryRead) {
      const queries = perPass ? passNames.length * 2 : 2;
      encoder.resolveQuerySet(timing, 0, queries, this.queryResolve, 0);
      encoder.copyBufferToBuffer(this.queryResolve, 0, this.queryRead, 0, queries * 8);
    }
    device.queue.submit([encoder.finish()]);
    if (timing && this.queryRead) this.readTiming(this.queryRead, perPass ? passNames : null);
    if (this.options.debug) {
      void device.popErrorScope().then((e) => {
        if (e) this.reportError(`帧验证错误：${e.message}`);
      });
    }
    this.motionClock++;
    this.qualityControl?.rendered(this);
    stats.cpuMs = performance.now() - t0;
  }

  /** 画质档现在是哪一档、3D 的像素比是多少（RendererOptions.quality 给了才有；调试的读数上标出来用） */
  get quality(): { level: string; source: string; ratio: number | null; label: string } | null {
    const q = this.qualityControl;
    return q === null ? null : { level: q.profile.level, source: q.profile.source, ratio: q.ratio, label: q.label() };
  }

  /** passes：按遍量时这一帧各遍的名字（第 i 遍的时间戳在第 2i、2i+1 个）；只量整帧时为 null（时间戳在第 0、1 个） */
  private readTiming(buffer: GPUBuffer, passes: string[] | null): void {
    this.queryBusy = true;
    const count = passes === null ? 2 : passes.length * 2;
    buffer.mapAsync(GPUMapMode.READ, 0, count * 8).then(
      () => {
        const t = new BigInt64Array(buffer.getMappedRange(0, count * 8));
        const ns = Number(t[count - 1]! - t[0]!);
        let perPass: Record<string, number> | null = null;
        if (passes !== null) {
          // 一遍的时间 = 它的结尾 − 上一遍的结尾（第一遍从自己的开头算）。不用"结尾 − 自己的开头"：分块渲染的显卡（手机）上，
          // 各遍开头的时间戳在命令被读到时就写了、都挤在帧的开头，只有结尾的时间戳等这一遍真的画完才写（Pixel 9a 上量过）。
          // 这样各遍加起来正好是整帧；上一遍收尾的活（多重采样的解析、写回）会算在下一遍头上
          perPass = {};
          let prev = t[0]!;
          for (let i = 0; i < passes.length; i++) {
            const end = t[i * 2 + 1]!;
            const d = Number(end - prev);
            // 个别驱动偶尔给出倒着的一对：那一遍这一次不算
            if (d >= 0 && d < 1e9) perPass[passes[i]!] = (perPass[passes[i]!] ?? 0) + d / 1e6;
            if (end > prev) prev = end;
          }
        }
        buffer.unmap();
        this.queryBusy = false;
        if (ns > 0 && ns < 1e9) {
          if (perPass !== null) this.stats.gpuPassMs = perPass;
          const ms = ns / 1e6;
          this.gpuMsSmooth = this.gpuMsSmooth === null ? ms : this.gpuMsSmooth * 0.9 + ms * 0.1;
          this.stats.gpuMs = this.gpuMsSmooth;
          this.stats.gpuSampleMs = ms;
          this.stats.gpuSamples++;
        }
      },
      () => {
        this.queryBusy = false;
      },
    );
  }

  /** 点光投影这一帧的取景：各面的矩阵、视锥平面（从第 at 张起写）、进帧 uniform 的数。lights = 用了几个名额 */
  private fitPointShadows(lights: number, at: number): void {
    const data = this.pointShadowData;
    if (lights === 0) {
      if (data[0] !== 0) data.fill(0);
      return;
    }
    const s = this.lights.shadows;
    const res = Math.min(4096, Math.max(16, Math.round(s.resolution)));
    if (this.pointShadows.ensure(Math.min(POINT_SHADOW_MAX, Math.floor(s.count)), res)) this.bindFrameMain();
    const guard = pointGuard(res);
    data[0] = guard;
    data[1] = Math.max(0, s.softness);
    data[2] = Math.max(1, Math.round(s.taps));
    for (let i = 0; i < lights; i++) {
      const { light, weight } = this.lights.slots[i]!;
      const q = i * 4;
      const near = light === null ? 1 : Math.max(0.02, light.shadowNear);
      this.pointSpheres[q + 3] = light === null ? 0 : light.radius;
      const [a, b] = pointDepth(near, Math.max(light?.radius ?? 2, near * 1.5));
      data[4 + q] = a;
      data[5 + q] = b;
      data[6 + q] = weight;
      // 法线偏移：一两个纹素，加上圆盘在斜面上探到自己的那一段
      data[7 + q] = (2 / res) * 1.8 + data[1] * 0.6;
      if (light === null) continue;
      this.pointSpheres[q] = light.x;
      this.pointSpheres[q + 1] = light.y;
      this.pointSpheres[q + 2] = light.z;
      for (let f = 0; f < POINT_SHADOW_FACES; f++) {
        const k = i * POINT_SHADOW_FACES + f;
        pointFaceMatrix(this.pointMats[k]!, [light.x, light.y, light.z], f, near, Math.max(light.radius, near * 1.5), guard);
        extractFrustumPlanes(this.pointMats[k]!, this.lightPlanes.subarray((at + k) * 24, (at + k) * 24 + 24));
      }
    }
  }

  /** 逐实例视锥剔除，把可见槽位分发到各批次（batches.ts），再把可见表传上去 */
  private cull(shadowOn: boolean, sky: boolean, pointAt: number, pointLights: number): void {
    let least: Float32Array | null = null;
    if (shadowOn && this.shadow.minCasterTexels > 0) {
      least = this.leastCaster;
      for (let c = 0; c < this.cascadeCount; c++) least[c] = this.fits[c]!.texel * this.shadow.minCasterTexels;
    }
    const total = this.batches.cull(this.instances, this.spheres, this.instanceData, this.camPlanes, this.lightPlanes, pointAt + pointLights * POINT_SHADOW_FACES, this.reserveVisible, sky ? this.cascadeCount : -1, pointLights > 0 ? pointAt : undefined, this.pointSpheres, least, shadowOn ? this.shadowSkip : 0, this.band.low, this.band.high);
    if (total > 0) this.device.queue.writeBuffer(this.visibleBuffer, 0, this.visibleData, 0, total);
    this.batches.orderNear(this.nearFirst, this.visibleData, this.spheres, this.camera.position);
  }

  /** 可见表至少要 total 格：不够就加大（缓冲和绑定组跟着重建）。剔除时由 batches.ts 调 */
  private readonly reserveVisible = (total: number): Uint32Array => {
    if (total > this.visibleData.length) {
      let cap = this.visibleData.length;
      while (cap < total) cap *= 2;
      this.visibleData = new Uint32Array(cap);
      this.createVisibleBuffer();
    }
    return this.visibleData;
  };

  private uploadScene(): void {
    const q = this.device.queue;
    const { instances, joints } = this.uploaded;
    instances.length = joints.length = 0;
    this.instDirty.flush(this.slotHigh, (first, n) => {
      q.writeBuffer(this.instanceBuffer, first * INSTANCE_FLOATS * 4, this.instanceData, first * INSTANCE_FLOATS, n * INSTANCE_FLOATS);
      instances.push(first * INSTANCE_FLOATS * 4, n * INSTANCE_FLOATS * 4);
    });
    this.jointDirty.flush(this.jointHigh, (first, n) => {
      q.writeBuffer(this.jointBuffer, first * 64, this.jointData, first * 16, n * 16);
      joints.push(first * 64, n * 64);
    });
  }

  /** 时间抗锯齿开着：备好要用的，返回这一帧错开几个渲染像素。没开返回 null，什么都不建 */
  private beginTaa(targets: Targets): readonly [number, number] | null {
    if (targets.shaded === null) {
      this.taaLive = false;
      return null;
    }
    this.taaGpu ??= new TaaGpu(this.device, this.targetFormats.composite);
    this.movers ??= new MotionGpu(this.device, this.pipes.layouts, true, this.options.compactVertices ? 'compact' : 'full');
    if (!this.taaLive) {
      // 刚打开（或者关了一阵又打开）：上一帧的那几份都是旧的
      this.taaGpu.reset();
      this.movers.invalidate();
      this.taaLive = true;
    }
    if (this.steadyBuffer === null) {
      this.steadyBuffer = this.device.createBuffer({ label: 'frame-steady', size: this.uniforms.frameData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.steadyGroup = this.frameGroup(this.steadyBuffer);
    }
    return taaJitter(this.taaGpu.frame, targets.outWidth / targets.width);
  }

  /** 特效和最终遍用的帧 uniform：相机没错开、分辨率是输出的、抖点的图案不动。接着 writeFrameUniforms 调（借用它填好的那一份） */
  private writeSteady(targets: Targets): void {
    const f = this.uniforms.frameData;
    const cam = this.camera;
    f.set(cam.viewProj, FRAME.viewProj);
    f.set(cam.proj, FRAME.proj);
    f[FRAME.viewport] = targets.outWidth;
    f[FRAME.viewport + 1] = targets.outHeight;
    f[FRAME.viewport + 2] = 1 / targets.outWidth;
    f[FRAME.viewport + 3] = 1 / targets.outHeight;
    f[FRAME.lightDir + 3] = 2 / (cam.proj[5]! * targets.outHeight);
    f[FRAME.fxInfo + 2] = 0;
    f[FRAME.fxInfo + 3] = 0;
    this.device.queue.writeBuffer(this.steadyBuffer!, 0, f);
  }

  /** 时间抗锯齿丢掉历史帧：切镜头、把人传送走之后调，头几帧就不会透出旧画面 */
  resetTaa(): void {
    this.taaGpu?.reset();
  }
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** 色板里的墨色（给外部设描边色时参考） */
export const INK: Vec3 = PALETTE.ink;
