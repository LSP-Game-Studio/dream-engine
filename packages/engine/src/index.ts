// @dream/engine：WebGPU 渲染器。只管画，不知道游戏规则。
//
// 最小用法：
//   const gpu = await createGpuContext(canvas);
//   const r = await Renderer.create(gpu, { onError: (m) => console.error(m) });
//   r.addGroundPlane();
//   const model = await r.uploadModel(modelData);            // ModelData 来自 @dream/format
//   const prop = r.addStatic(model.meshes[0], { matrix });   // 静态实例，同（网格, 材质）自动合批
//   const hero = r.addSkinned(heroModel.meshes[0], { jointCount: heroModel.skeleton.joints.length });
//   await r.ready();                                         // 等管线编译完
//   每帧：
//     hero.setMatrix(world); hero.setPalette(jointMatrices); // 16 × 关节数，已乘逆绑定
//     r.camera.target = [x, 0, z];
//     r.updateFx(clock.fxDt);                                // 拖尾、粒子、标记淡入淡出、伤害数字、闪光
//     r.render(clock.fxTime);
//
// 薄切片新增的五样（挂在 Renderer 上；r.gfx 把它们打成一包，形状就是客户端的 EnginePorts）：
//   r.marks.add({ kind: 'circle', x, y, radius }, { color: PALETTE.cinnabar, pattern: 'telegraph' })
//       → GroundMark：.fill（0–1 填充进度）/ .opacity / setShape() / fadeOut(秒) / remove()
//       形状 circle / ring / cone / rect，样式 telegraph / zone / path / target（落点）。(x, y) 是逻辑坐标 = 世界 (x, 0, y)
//   await r.floatText.setFont('"Source Han Serif CN"');     // 字体由调用方加载好再传名字
//   await r.floatText.setGlyphs('0123456789暴闪');          // 登记要用的字，烘进图集
//   r.floatText.spawn({ text: '暴 1234', position, color, size: 0.03, style: 'crit', life: 0.9, velocity: [0, 0.12] })
//   const bar = r.bars.add({ width: 0.06, height: 0.006, color, elite: true });
//       每帧 bar.setAnchor(x, y, z); bar.set(当前值, 拖影, 护盾); bar.visible = …
//   const fire = r.lights.add({ position, color, intensity, radius });  r.lights.flash({ …, life: 0.15 });
//       最多 r.lights.max（16）盏同时生效，超了丢掉离相机注视点最远的
//   r.bloom.strength = 0.6;  r.bloom.threshold = 1;         // 泛光缺省关（strength = 0）
//
// M3a 新增的四样（前三样也在 r.gfx 里）：
//   r.silhouettes.set(instance, PALETTE.cinnabar, 0.5)      // 被场景挡住的部分画成平涂色的网点；不透明度 0 = 取消
//       只有"不算角色的静态实例"算遮挡物：蒙皮实例、outline: 'hull' 的静态实例（手里的兵器）、淡出中的摆件都不算
//   r.ghosts.spawn(skinnedInstance, { color, opacity: 0.6, life: 0.35 })   // 残影：定格此刻的姿势，淡出后自己消失；上限 r.ghosts.max
//   const beam = r.beams.add({ color, width: 0.3, pattern: 'flow' }); beam.set(x0, y0, z0, x1, y1, z1); beam.remove();
//   r.beams.flash(from, to, { color, width: 0.4, life: 0.25 })              // 一次性的光束
//   r.marks.add(shape, { color, pattern: 'zone', motif: 'pool' })           // 区域的纹样：pool / swirl / aura（r.marks.motifs）
//
// M3b 新增的两样（性能）：
//   r.maxPixelRatio = 1;                                    // 像素比上限，运行时可改，下一帧重建渲染目标（设置面板的"渲染分辨率"）；
//                                                           // 小于 1 = 降分辨率渲染再由浏览器拉伸。建渲染器时的 RendererOptions.maxPixelRatio 是它的初值（缺省 2）
//   r.stats.gpuSampleMs / r.stats.gpuSamples                // 显卡帧时间的原始值和读回的次数（r.stats.gpuMs 是平滑过的，量 99 分位要用原始值）
// 300 个角色同屏的压测页：apps/gallery/src/pages/m3b-stress.ts（引擎单独的压测还是 engine-perf.ts）。
//
// 测试页：apps/gallery/src/pages/engine-static.ts、engine-skinned.ts、engine-perf.ts、slice-engine.ts、m3a-engine.ts。
// 测试用的程序化几何在 '@dream/engine/testkit'。

export { createGpuContext, WebGpuUnavailableError } from './gpu';
export type { GpuContextOptions } from './gpu';
export type { GpuContext } from './gpu';

export { Renderer } from './renderer';
export { Material, Mesh, packPbr, packShading, packSplat } from './mesh';
export type { FarSheet, FarSurface } from './farsurface';
export type { SplatOptions } from './mesh';
export type { MaterialDetail, MaterialPbr } from './mesh';
export type { MaterialOptions, MaterialShading, MeshPart, Model, Sheer, Texture } from './mesh';
export { Instance, SkinnedInstance } from './instance';
export type { InstanceOptions, SkinnedInstanceOptions } from './instance';
export { defaultSkylight } from './skylight';
export { WAKE_POINTS, defaultCloudSea } from './cloudsea';
export type { CloudSea } from './cloudsea';
export { defaultCloudBanks } from './cloudbanks';
export type { CloudBank, CloudBanks } from './cloudbanks';
export type { SkylightSettings } from './skylight';
export { COMPACT_HDR_FORMAT, MAX_MATERIAL_KINDS, pickTargetFormats, targetBytesPerPixel } from './settings';
export type { MeshFeature, TargetFormats } from './settings';
export type {
  BloomSettings,
  FogSettings,
  HazeSettings,
  EnvSettings,
  LightSettings,
  MaterialKind,
  OutlineMode,
  OutlineSettings,
  PostSettings,
  RendererOptions,
  ShadowSettings,
  ToonSettings,
} from './settings';
export type { RenderStats, WarmEvent } from './stats';
export type { MeshCombo } from './pipelines';

export { TopDownCamera } from './camera';
export type { Ray, ScreenPoint } from './camera';
export { attachCameraControls } from './controls';
export type { CameraControlOptions } from './controls';

export { Trail, TrailSystem, ParticleSystem } from './fx';
export type { BurstOptions, ParticleFace, ParticleShape, ParticleSpawn, TrailOptions } from './fx';
// M5 特效优化：特效贴图的格子表、笔触（贴图带子）
export { FxAtlas, fxMips } from './fxatlas';
export type { FxCellSpec, FxTextureSet } from './fxatlas';
export { StrokeSystem } from './strokes';
export { POINT_SHADOW_MAX } from './pointshadow';
export type { PointShadowSettings } from './lights';
export { DEBRIS_KINDS, DEBRIS_VARIANTS, DebrisSystem, debrisMesh } from './debris';
export type { DebrisKind, DebrisOptions } from './debris';
export { FX_MESH_EDGES, FX_MESH_SHAPES, FxMesh, FxMeshSystem, sampleCurve } from './fxmesh';
export type { FxCurve, FxMeshOptions, FxMeshShape } from './fxmesh';
export { Decal, DecalSystem } from './decals';
export type { DecalOptions, DecalPattern } from './decals';
export { DISTORT_MAX, DistortSystem } from './distort';
export type { DistortOptions, Distortion } from './distort';
export { GradePulse } from './gradepulse';
export type { GradeKind, GradePulseOptions } from './gradepulse';
export type { ArcOptions, LineOptions, StrokeStyle } from './strokes';
export { FX_MAX_CELLS } from './shaders';

export { GROUND_LAYER, GROUND_MARK_BOSS, GROUND_MARK_MOTIFS, GroundMark, GroundMarkSystem } from './marks';
export type { GroundMarkBoss, GroundMarkMotif, GroundMarkOptions, GroundMarkPattern, GroundShape } from './marks';
export { Beam, BeamSystem, boltPath } from './beams';
export type { BeamOptions, BeamPattern, BoltOptions } from './beams';
export { AfterImageSystem, packFlat, unpackFlat } from './flat';
export type { AfterImageHost, AfterImageOptions } from './flat';
export { FLOAT_TEXT_DRAG, FloatTextSystem, atlasLayout, canvasRasterizer } from './floattext';
export type { AtlasLayout, FloatTextSpawn, GlyphAtlas, GlyphCell, GlyphRasterizer, RasterizedGlyphs } from './floattext';
export { WorldBar, WorldBarSystem } from './bars';
export type { WorldBarOptions } from './bars';
// 2026-11 手机性能：贴图标签（头顶那一层交给显卡画：2D 画布画进图集，最终遍一次实例化画完）
export { LabelLayer, LabelSprite, LabelSystem } from './labels';
export type { LabelDraw, LabelPainter } from './labels';
export { SPRITE_MAX, SpriteImage, SpriteLayer, SpriteSystem } from './sprites';
export type { SpriteDraw, SpriteInstance, SpriteLayerOptions, SpritePainter, SpriteSource } from './sprites';
// 界面层（docs/架构.md §8.1）：@dream/ui 的绘制清单在最终遍一次画完。
//   r.ui.setSprites({ width, height, image })   // 图标图集
//   每帧 r.ui.submit(ui.draw()); r.render(t);    // 清单 version 没变就不重传实例
export { UI_FIELDS, UiLayer } from './ui';
export type { UiDrawListLike, UiLayerStats, UiPaintLike, UiSpriteSheet } from './ui';
export { buildSdf, canvasCoverage, uiGlyphLayout } from './uiglyphs';
export type { UiGlyphAtlasSpec, UiGlyphCoverage } from './uiglyphs';
export { UI_INSTANCE_FLOATS } from './shaders';
export { ShapeLayer, ShapeSystem } from './shapes';
export type { EllipseShape, LineShape, ShapeColor } from './shapes';
export { PointLight, PointLightSystem } from './lights';
export type { PointLightOptions } from './lights';
export { MAX_POINT_LIGHTS } from './shaders';

// 手机画质档和动态分辨率（纯逻辑；桌面自动选到 high 时什么都不动）：
//   const q = createQuality(window, new URLSearchParams(location.search));
//   const r = await Renderer.create(gpu, { ...q.options, onError });
//   每帧 render 之前 q.frame(r, cssWidth, cssHeight, frameMs)；之后（可选）q.rendered(r)
export {
  MIN_DYNAMIC_RATIO,
  MIN_SCENE_RATIO,
  PHONE_SHORT_SIDE,
  PROFILES,
  applyQuality,
  createQuality,
  detectDevice,
  deviceClass,
  isInert,
  pickQuality,
  qualityBase,
  qualityOverrides,
  rendererOptionsFor,
  sceneRatio,
} from './quality';
export type {
  ApplyQualityOptions,
  CreateQualityOptions,
  DeviceClass,
  DeviceInfo,
  QualityController,
  QualityLevel,
  QualityLook,
  QualityOverrides,
  QualityPost,
  QualityProfile,
  QualityRenderer,
  QualityRendererOptions,
  QualityTarget,
  QualityTweak,
  WindowLike,
} from './quality';
export { GOVERNOR, ResolutionGovernor, createGovernor } from './governor';
export type { GovernorConfig, GovernorState } from './governor';

export { createClock, createFrameLoop, frameStride } from './loop';
export type { FrameClock, FrameLoop, FrameLoopOptions, FrameTimings } from './loop';

export { PALETTE, hexToLinear, hexToSrgb, linearToSrgb, mixColor, srgbToLinear } from './color';
export { extractFrustumPlanes, sphereInFrustum } from './cull';
export { MAX_SHADOW_CASCADES, cascadeSplits, fitShadow, fitShadowCascades } from './shadow';
// 程序化贴图：高度图 → 法线贴图，三张灰度 → 遮蔽 / 粗糙度 / 金属度贴图
export { normalFromHeight, packOrm } from './texgen';
// PBR 的环境贴图：r.setEnvironment(buildEnvMap(64, studioEnv({ … })))
export { buildEnvMap, cubeDir, equirectEnv, packHalfRgba, skyEnv, studioEnv, toHalf } from './envmap';
export type { EnvFn, EnvMapData, EquirectEnvOptions, SkyEnvOptions, StudioEnvOptions } from './envmap';
// 2026-11-30 描边的远近：r.outline.refSpan / falloff / minWidth / innerFadeStart / innerFadeEnd / normalOpacity / depthOpacity / hullMinScale / contourDepth / contourNormal
export { edgeContourUniform, edgeInnerUniform, innerOpacity, lineAt, minWidthPx, outlineFarUniform, outlineScale, spanAt } from './outline';
export { MARK_GRID, MARK_TERRAIN_LIFT, sampleTerrain } from './terrain';
// 2026-11-30 水面：r.setWater({ field, level })、r.water.look / quality / time、每帧 r.water.beginRipples() + ripple(…)
export { DEFAULT_WATER_LOOK, MAX_RIPPLES, WATER_TIERS, WAVES, WaterState, buildWaterField, buildWaterMesh, sampleWaterField, tideOffset, waveAtten, waveField } from './water';
export type { WaterField, WaterLook, WaterQuality, WaterSurface, WaterTier } from './water';
export { STRAND_BONES, STRAND_BONE_OFFSET, STRAND_FLOATS, STRAND_VERTEX_FLOATS, buildStrandMesh, packStrandLook } from './strands';
export type { StrandLook, StrandSet } from './strands';
export { Strands, StrandsGpu } from './strandsgpu';
export type { TerrainGrid } from './terrain';
export type { ShadowCascadeInput, ShadowFit, ShadowFitInput } from './shadow';

// 贴图的块压缩（自己写的 BC7 / ASTC 4×4 编码器；压缩贴图的上传在 Renderer 里，见 RendererOptions.compressTextures）
export { BLOCK_BYTES, decodeAstc4x4, decodeBc7, encodeAstc4x4, encodeBc7, encodeMipChain, halve, psnr, usesAlpha } from './texcodec';
export type { BlockFormat, EncodedLevel } from './texcodec';
export { TextureCompressor, defaultWorkerCount, pickBlockFormat } from './texcompress';
export { GpuTexEncoder, type GpuBlock } from './texgpu';
export type { CompressStats, TexWorkerLike } from './texcompress';
export { CODEC_VERSION, cacheKey, fingerprint, runJob } from './texjob';
export type { CachedTex, TexEnv, TexJob, TexResult } from './texjob';
export { blockBytes, blockTextureFormat } from './resources';
export { MOTION_FORMAT } from './motion';
export { defaultTaa } from './taa';
export type { TaaSettings } from './taa';

// 图片字节上的小工具：编 PNG、给透明处垫底色、贴图取色
export { bleedAlpha, bleedPixels, colorSampler, encodePng } from './pixels';
export { compactMesh, packForTransfer, packMesh, packedBuffers, type PackedForTransfer, type PackedMesh } from './meshpack';
// 后台线程的一次性任务、出错留底和显卡断开后的重新载入不从这里出：走子路径 @dream/engine/jobs、@dream/engine/boot（线程里、建渲染器之前用，不带上渲染器）
// 着色器排队编译（RendererOptions.compileJobs）；宿主自己另编管线时也可以排
export { compileJobs, createCompileQueue } from './compile';
export type { CompileQueue, CompileQueueOptions } from './compile';
export { isAppleTouch } from './device';
export type { NavigatorLike } from './device';
