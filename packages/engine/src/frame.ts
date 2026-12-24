// 帧 uniform：每帧把相机、灯光、卡通明暗、雾、描边、阴影、点光打包进帧 uniform（主遍一份、阴影遍一份），
// 后处理和泛光的参数、屏幕叠层（伤害数字、血条）的参数各打包进自己的 uniform，写进缓冲。布局见 shaders.ts 的 FRAME / POST / OVERLAY。
import type { Skylight, SkylightSettings } from './skylight';
import type { Vec3 } from '@dream/format';
import type { WorldBarSystem } from './bars';
import type { TopDownCamera } from './camera';
import { linearToSrgb } from './color';
import { FLOAT_TEXT_DRAG } from './floattext';
import type { FloatTextSystem } from './floattext';
import type { GpuContext } from './gpu';
import { LIGHT_GRID_FLOATS, packLightGrid } from './lights';
import type { PointLightSystem } from './lights';
import { edgeContourUniform, edgeInnerUniform, outlineFarUniform } from './outline';
import type { BloomSettings, EnvSettings, FogSettings, HazeSettings, LightSettings, OutlineMode, OutlineSettings, PostSettings, ShadowSettings, TargetFormats, ToonSettings } from './settings';
import { FRAME, OVERLAY, POINT_LIGHT_FLOATS, POST, SHADOW_CASCADES, TRAMPLE_MAX } from './shaders';
import type { ShadowFit } from './shadow';
import type { RenderStats } from './stats';
import type { Targets } from './targets';
import { offsetProjection } from './taa';

const OUTLINE_MODE_INDEX: Readonly<Record<OutlineMode, number>> = { none: 0, hull: 1, edge: 2, mixed: 3 };

/** 各个 uniform 的 CPU 副本和缓冲（渲染器建好交过来） */
export interface FrameUniforms {
  readonly frameData: Float32Array<ArrayBuffer>;
  readonly frameBuffer: GPUBuffer;
  /** 点光：这一帧生效的灯（MAX_POINT_LIGHTS × POINT_LIGHT_FLOATS）、上一次传上去的那一份、存储缓冲 */
  readonly lightData: Float32Array<ArrayBuffer>;
  readonly lightSent: Float32Array<ArrayBuffer>;
  readonly lightBuffer: GPUBuffer;
  /** 点光的分格：每格的条目 + 下标表（LIGHT_GRID_U32 个 u32）、存储缓冲 */
  readonly lightGridData: Uint32Array<ArrayBuffer>;
  readonly lightGridBuffer: GPUBuffer;
  /** 上一次分格时的盏数（−1 = 还没分过）、是不是不分格、分格写进帧 uniform 的那几个数 */
  readonly lightState: { count: number; all: boolean; grid: Float32Array };
  /** 阴影遍的帧 uniform：每张级联一份（viewProj 是那一张的） */
  readonly shadowFrameBuffers: readonly GPUBuffer[];
  readonly postData: Float32Array<ArrayBuffer>;
  readonly postBuffer: GPUBuffer;
  readonly bloomData: Float32Array<ArrayBuffer>;
  readonly bloomBuffer: GPUBuffer;
  readonly overlayData: Float32Array<ArrayBuffer>;
  readonly overlayBuffer: GPUBuffer;
}

/** 打包时要读的设置和子系统：都是 Renderer 上公开的字段，把渲染器自己传进来就行 */
export interface FrameSource {
  /** 渲染目标的格式和采样数（1 采样时最终遍做 FXAA） */
  targetFormats: TargetFormats;
  readonly gpu: GpuContext;
  readonly camera: TopDownCamera;
  readonly light: LightSettings;
  readonly env: EnvSettings;
  readonly toon: ToonSettings;
  readonly outline: OutlineSettings;
  readonly shadow: ShadowSettings;
  readonly fog: FogSettings;
  readonly haze: HazeSettings;
  readonly post: PostSettings;
  readonly bloom: BloomSettings;
  readonly wind: { direction: [number, number]; strength: number };
  readonly weather: { snow: number; wet: number; hollows: number; damp: number; pools: number };
  readonly pusher: { position: Vec3; radius: number };
  readonly trample: Float32Array;
  /** 调色脉冲这一帧的量（gradepulse.ts）：乘在曝光、饱和度上的倍数，加在暗角强度上的量 */
  readonly localActive: boolean;
  /** 遮蔽这一帧是不是单独一遍算好的（post.aoMode = 'ambient'） */
  readonly occlusionActive: boolean;
  readonly grade: { readonly exposure: number; readonly saturation: number; readonly vignette: number };
  readonly edgeTint: { color: Vec3; strength: number };
  readonly lights: PointLightSystem;
  readonly floatText: FloatTextSystem;
  readonly bars: WorldBarSystem;
  readonly stats: RenderStats;
  /** 环境贴图的 mip 级数；没设环境是 0 */
  readonly envMips: number;
  readonly skylight: SkylightSettings;
  /** 写进 frame.fxInfo 的四个数（渲染器每帧填：x = 有没有投影贴花） */
  readonly fxInfo: Float32Array;
  /** 写进 frame.pointShadowInfo / pointShadow 的数（渲染器每帧填） */
  readonly pointShadowData: Float32Array;
  /** 画面里最近的那件薄料多深（米；没有是 0）：sheer.ts 按它定几层之间的权重 */
  readonly sheerDepth: number;
}

/**
 * 写这一帧的 uniform。L 是归一化的光源方向，fits 的前 cascades 个 / shadowResolution 是这一帧各张阴影图的取景和边长，
 * clientH 是画布的 CSS 高度，bloomActive 是这一帧泛光跑不跑。顺手把生效的点光盏数记进 stats.pointLights
 */
export function writeFrameUniforms(
  queue: GPUQueue,
  u: FrameUniforms,
  s: FrameSource,
  L: Vec3,
  time: number,
  shadowOn: boolean,
  targets: Targets,
  fits: readonly ShadowFit[],
  cascades: number,
  shadowResolution: number,
  clientH: number,
  bloomActive: boolean,
  distortScale: number,
  /** 天空遮挡图的取景和它在阴影图数组里的第几层；没有是 null */
  sky: { fit: ShadowFit; layer: number } | null = null,
  /** 天光的那块贴图；没开是 null */
  skylight: Skylight | null = null,
  /** 时间抗锯齿：这一帧画面错开几个渲染像素；没开是 null */
  jitter: readonly [number, number] | null = null,
): void {
  const f = u.frameData;
  const cam = s.camera;
  const { toon, fog, outline, light, post } = s;
  if (skylight && sky) skylight.write(f, s.skylight);
  else {
    f[FRAME.skylight + 5] = 0;
    f.set([1, 0, 0], FRAME.skyShape);
  }
  // 垫的天（SKY_FILL_SHADER）：和合成遍画的天一样亮
  f[FRAME.skylight + 11] = s.envMips > 0.5 ? Math.max(0, s.post.sky) : 0;
  f[FRAME.skyShape + 3] = Math.min(1, Math.max(0, s.weather.hollows));
  const resScale = targets.height / 1080;
  f.set(cam.viewProj, FRAME.viewProj);
  f.set(cam.view, FRAME.view);
  f.set(cam.proj, FRAME.proj);
  if (jitter) {
    offsetProjection(f, FRAME.viewProj, jitter[0], jitter[1], targets.width, targets.height);
    offsetProjection(f, FRAME.proj, jitter[0], jitter[1], targets.width, targets.height);
  }
  f.set(cam.invView, FRAME.invView);
  const fit = fits[0]!;
  f.set(fit.shadowMat, FRAME.shadowMat);
  // 级联：各张的矩阵、法线偏移、软边半径的倍数（纹素比第一张大几倍就缩几倍，最少留一个纹素）。只有一张时第 0 项就是原来的那些数
  const softRadius = Math.max(s.shadow.softRadius, 1e-3);
  for (let i = 0; i < SHADOW_CASCADES; i++) {
    const c = fits[Math.min(i, cascades - 1)]!;
    f.set(c.shadowMat, FRAME.cascadeMats + i * 16);
    f[FRAME.cascadeBias + i] = c.texel * s.shadow.normalBias;
    f[FRAME.cascadeSoft + i] = i === 0 ? 1 : Math.min(1, Math.max(fit.texel / c.texel, 1 / softRadius));
  }
  if (sky) f.set(sky.fit.shadowMat, FRAME.skyMat);
  put4(f, FRAME.weather, Math.min(1, Math.max(0, s.weather.snow)), Math.min(1, Math.max(0, s.weather.wet)), sky ? sky.layer : -1, sky ? 0.3 / (sky.fit.radius * 2) : 0);
  put4(f, FRAME.cascadeInfo, cascades, cascades > 1 ? Math.min(0.45, Math.max(0, s.shadow.cascadeBlend)) : 0, s.fog.heightAmount, Math.min(1, Math.max(0, s.shadow.dapple)));
  put4(f, FRAME.cameraPos, cam.position[0]!, cam.position[1]!, cam.position[2]!, time);
  put4(f, FRAME.viewport, targets.width, targets.height, 1 / targets.width, 1 / targets.height);
  put4(f, FRAME.lightDir, L[0], L[1], L[2], 2 / (cam.proj[5]! * targets.height));
  const three = toon.bands === 3;
  put4(f, FRAME.lightColor, light.color[0], light.color[1], light.color[2], three ? toon.midLevel : 1);
  put4(f, FRAME.ambientSky, light.ambientSky[0], light.ambientSky[1], light.ambientSky[2], toon.aoStrength);
  put4(f, FRAME.ambientGround, light.ambientGround[0], light.ambientGround[1], light.ambientGround[2], shadowOn ? (s.shadow.softTaps === 4 ? 2 : 1) : 0);
  put4(f, FRAME.ramp, toon.shadowThreshold, three ? Math.max(toon.midThreshold, toon.shadowThreshold) : toon.shadowThreshold, Math.max(toon.softness, 1e-4), Math.min(Math.max(s.shadow.softness, 0.02), 0.5));
  put4(f, FRAME.rim, toon.rimColor[0] * toon.rimStrength, toon.rimColor[1] * toon.rimStrength, toon.rimColor[2] * toon.rimStrength, toon.rimStart);
  {
    const wl = Math.hypot(s.wind.direction[0], s.wind.direction[1]) || 1;
    put4(f, FRAME.wind, s.wind.direction[0] / wl, s.wind.direction[1] / wl, Math.max(0, s.wind.strength), Math.max(0, s.fog.heightFar));
    put4(f, FRAME.pusher, s.pusher.position[0], s.pusher.position[1], s.pusher.position[2], Math.max(0, s.pusher.radius));
    f.set(s.trample.subarray(0, TRAMPLE_MAX * 4), FRAME.trample);
  }
  put4(f, FRAME.fogColor, fog.color[0], fog.color[1], fog.color[2], fog.opacity);
  put4(f, FRAME.fogParams, fog.start, Math.max(fog.end, fog.start + 1e-3), fog.heightBottom, Math.max(fog.heightTop, fog.heightBottom + 1e-3));
  {
    const h = s.haze, on = h.amount > 0 && s.envMips > 0;
    put4(f, FRAME.haze, on ? Math.min(1, h.amount) : 0, Math.max(0, h.start), 1 / Math.max(1, h.distance), h.base);
    put4(f, FRAME.haze + 4, h.tint[0] * post.sky, h.tint[1] * post.sky, h.tint[2] * post.sky, 1 / Math.max(1, h.thin));
    put4(f, FRAME.haze + 8, 1 - 0.35 * h.blue, 1, 1 + 0.45 * h.blue, Math.min(1, Math.max(0, s.shadow.clouds)));
  }
  put4(f, FRAME.flashColor, toon.flashColor[0], toon.flashColor[1], toon.flashColor[2], Math.max(toon.rimSoftness, 1e-3));
  put4(f, FRAME.dissolveColor, toon.dissolveColor[0], toon.dissolveColor[1], toon.dissolveColor[2], Math.max(toon.dissolveEdge, 1e-3));
  const modeIndex = OUTLINE_MODE_INDEX[outline.mode];
  put4(f, FRAME.outline, outline.width * resScale, outline.wobble, modeIndex, toon.dissolveScale);
  put4(f, FRAME.shadowParams, 1 / shadowResolution, fit.texel * s.shadow.normalBias, toon.brush, toon.flashStrength);
  // w：受影面的影子核的半径（3 × 3 = 1，只取一次 = 0）
  put4(f, FRAME.hurtColor, toon.hurtColor[0], toon.hurtColor[1], toon.hurtColor[2], s.shadow.taps === 1 ? 0 : 1);
  // 描边的远近（outline.ts）：最细线宽按物理像素给，这里换成渲染像素
  const far = outlineFarUniform(outline, targets.height, clientH, globalThis.devicePixelRatio || 1);
  put4(f, FRAME.outlineFar, far[0], far[1], far[2], far[3]);
  put4(f, FRAME.env, s.env.intensity, s.env.lamp, Math.cos((Math.min(89, Math.max(1, s.env.lampSize)) * Math.PI) / 180), s.shadow.softRadius);
  // 点光：超过上限时留下离注视点近的。和上一次传上去的比：一个数都没变就不传；位置、半径、盏数没变就不重新分格
  // （灯笼只是忽明忽暗时只传颜色；镜头走动而选中的灯没变时什么都不用做）
  const lightCount = s.lights.pack(cam.target, u.lightData, 0);
  const ls = u.lightState;
  const lightAll = !s.lights.grid;
  let lightsChanged = false;
  let regrid = lightCount !== ls.count || lightAll !== ls.all;
  {
    const now = u.lightData;
    const sent = u.lightSent;
    const n = lightCount * POINT_LIGHT_FLOATS;
    for (let i = 0; i < n; i++) {
      if (now[i] === sent[i]) continue;
      lightsChanged = true;
      if ((i & 7) < 4) regrid = true;
      sent[i] = now[i]!;
    }
    if (lightsChanged) queue.writeBuffer(u.lightBuffer, 0, now, 0, n);
  }
  if (regrid) {
    // 分格：每个像素只算照得到它那一格的灯
    const used = packLightGrid(u.lightData, lightCount, ls.grid, 0, u.lightGridData, lightAll);
    if (used > 0) queue.writeBuffer(u.lightGridBuffer, 0, u.lightGridData, 0, used);
    ls.count = lightCount;
    ls.all = lightAll;
  }
  for (let i = 0; i < LIGHT_GRID_FLOATS; i++) f[FRAME.lightGrid + i] = ls.grid[i]!;
  f[FRAME.lightGridSize + 2] = Math.min(1, Math.max(0, s.lights.grazing));
  f[FRAME.lightInfo] = lightCount;
  f[FRAME.lightInfo + 1] = s.envMips;
  f[FRAME.lightInfo + 2] = Math.min(1, Math.max(0, s.env.diffuse));
  f[FRAME.lightInfo + 3] = s.env.conserve ? 1 : 0;
  s.stats.pointLights = lightCount;
  f.set(s.fxInfo, FRAME.fxInfo);
  put4(f, FRAME.wet, Math.min(1, Math.max(0, s.weather.damp)), Math.min(1, Math.max(0, s.weather.pools)), s.sheerDepth, 0);
  f.set(s.pointShadowData, FRAME.pointShadowInfo);
  queue.writeBuffer(u.frameBuffer, 0, f);
  if (shadowOn) {
    // 阴影遍用同一份数据，只把 viewProj 换成光源的（每张级联一份）
    for (let i = 0; i < cascades; i++) {
      f.set(fits[i]!.viewProj, FRAME.viewProj);
      queue.writeBuffer(u.shadowFrameBuffers[i]!, 0, f);
    }
  }

  const p = u.postData;
  const edgeOn = outline.mode === 'edge' || outline.mode === 'mixed';
  put4(p, POST.edge, outline.edgeWidth * resScale, outline.depthThreshold, outline.normalThreshold, edgeOn ? outline.edgeOpacity : 0);
  put4(p, POST.ink, outline.color[0], outline.color[1], outline.color[2], outline.edgeWobble);
  // 调色脉冲（失色、压暗、提亮）乘在场景的曝光、饱和度上；没有脉冲时是 1 和 0，和原来逐位相同
  const pulse = s.grade;
  put4(p, POST.grade, post.exposure * pulse.exposure, post.contrast, post.saturation * pulse.saturation, post.palette);
  put4(p, POST.levelsLow, post.levelsLow[0], post.levelsLow[1], post.levelsLow[2], 0);
  put4(p, POST.levelsHigh, post.levelsHigh[0], post.levelsHigh[1], post.levelsHigh[2], 0);
  put4(p, POST.vignetteColor, post.vignetteColor[0], post.vignetteColor[1], post.vignetteColor[2], 0);
  // w：最终遍做不做 FXAA（主遍不做多重采样时）
  put4(p, POST.vignette, Math.min(1, post.vignette + pulse.vignette), post.vignetteInner, Math.max(post.vignetteOuter, post.vignetteInner + 1e-3), s.targetFormats.samples === 1 && !jitter ? 1 : 0);
  // 泛光各级叠在一起，除以级数：强度 1 ≈ 把模糊后的亮部原样加回去一份
  const bloomOn = bloomActive && targets.bloom.length > 0;
  const keepOn = Number.isFinite(post.keepWidth) && post.keepWidth > 0;
  put4(p, POST.misc, post.paper, bloomOn ? s.bloom.strength / targets.bloom.length : 0, keepOn ? post.keepSaturation : 0, post.tonemap === 'agx' ? 2 : post.tonemap === 'filmic' ? 1 : 0);
  // 留色：半宽的余弦（夹到 0.17 以上 ≈ 80 度以内：0 留给"关"）
  put4(p, POST.ao, post.ao, post.aoRadius, post.aoDistance, Math.min(1, Math.max(0, post.contact)));
  put4(p, POST.sky, post.sky, Number.isFinite(distortScale) ? Math.max(0, distortScale) : 0, Math.max(0, post.stars), Math.max(1, post.aoStep));
  put4(p, POST.volume, post.volumetric, post.volumetricDistance, Math.min(0.95, Math.max(0, post.volumetricForward)), post.volumetricTop);
  put4(p, POST.ssr, post.ssr, Math.max(0.1, post.ssrDistance), Math.max(0.01, post.ssrThickness), Math.max(0, post.aoFine));
  put4(p, POST.local, s.localActive ? Math.min(1, Math.max(0, post.localShadows)) : 0, s.localActive ? Math.min(1, Math.max(0, post.localHighlights)) : 0, Math.max(0.1, post.localMax), Math.max(0.01, post.aoFineRadius));
  put4(p, POST.occlusion, s.occlusionActive ? 1 : 0, Math.min(1, Math.max(0, post.aoDirect)), 0, 0);
  put4(p, POST.keep, post.keepColor[0], post.keepColor[1], post.keepColor[2], keepOn ? Math.max(0.17, Math.cos((Math.min(80, post.keepWidth) * Math.PI) / 180)) : 0);
  const tint = s.edgeTint;
  put4(p, POST.edgeTint, tint.color[0], tint.color[1], tint.color[2], Number.isFinite(tint.strength) ? Math.min(1, Math.max(0, tint.strength)) : 0);
  const inner = edgeInnerUniform(outline);
  put4(p, POST.edgeInner, inner[0], inner[1], inner[2], inner[3]);
  const contour = edgeContourUniform(outline);
  put4(p, POST.edgeContour, contour[0], contour[1], 0, 0);
  queue.writeBuffer(u.postBuffer, 0, p);
  if (bloomOn) {
    const b = u.bloomData;
    b[0] = s.bloom.threshold;
    b[1] = s.bloom.knee;
    queue.writeBuffer(u.bloomBuffer, 0, b);
  }

  // 屏幕叠层（伤害数字、血条）：画在最终遍，颜色先转到显示空间
  const o = u.overlayData;
  o[OVERLAY.misc] = s.floatText.time;
  o[OVERLAY.misc + 1] = FLOAT_TEXT_DRAG;
  writeDisplayColor(o, s.floatText.inkColor, OVERLAY.ink);
  writeDisplayColor(o, s.floatText.rimColor, OVERLAY.rim);
  writeDisplayColor(o, s.bars.backColor, OVERLAY.barBack);
  writeDisplayColor(o, s.bars.lagColor, OVERLAY.barLag);
  writeDisplayColor(o, s.bars.shieldColor, OVERLAY.barShield);
  writeDisplayColor(o, s.bars.frameColor, OVERLAY.barFrame);
  // 叠层按画布（交换链）的像素画：3D 降分辨率时它们照样按原生分辨率
  const sw = Math.max(1, s.gpu.canvas.width);
  const sh = Math.max(1, s.gpu.canvas.height);
  o[OVERLAY.screen] = sw;
  o[OVERLAY.screen + 1] = sh;
  o[OVERLAY.screen + 2] = 1 / sw;
  o[OVERLAY.screen + 3] = 1 / sh;
  queue.writeBuffer(u.overlayBuffer, 0, o);
}

/** 线性颜色 → 显示空间，写进叠层 uniform 的第 at 个数起 */
function writeDisplayColor(o: Float32Array, c: Vec3, at: number): void {
  o[at] = linearToSrgb(Math.min(1, Math.max(0, c[0])));
  o[at + 1] = linearToSrgb(Math.min(1, Math.max(0, c[1])));
  o[at + 2] = linearToSrgb(Math.min(1, Math.max(0, c[2])));
  o[at + 3] = 1;
}

/** 往 uniform 数组里写四个数（每帧二十几处：不用 set([…])，免得每处建一个临时数组） */
function put4(f: Float32Array, at: number, a: number, b: number, c: number, d: number): void {
  f[at] = a;
  f[at + 1] = b;
  f[at + 2] = c;
  f[at + 3] = d;
}
