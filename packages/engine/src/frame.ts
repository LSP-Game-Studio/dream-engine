// 帧 uniform：每帧把相机、灯光、卡通明暗、雾、描边、阴影、点光打包进帧 uniform（主遍一份、阴影遍一份），
// 后处理和泛光的参数、屏幕叠层（伤害数字、血条）的参数各打包进自己的 uniform，写进缓冲。布局见 shaders.ts 的 FRAME / POST / OVERLAY。
import type { Vec3 } from '@dream/format';
import type { WorldBarSystem } from './bars';
import type { TopDownCamera } from './camera';
import { linearToSrgb } from './color';
import { FLOAT_TEXT_DRAG } from './floattext';
import type { FloatTextSystem } from './floattext';
import type { GpuContext } from './gpu';
import { packLightGrid } from './lights';
import type { PointLightSystem } from './lights';
import { edgeContourUniform, edgeInnerUniform, outlineFarUniform } from './outline';
import type { BloomSettings, EnvSettings, FogSettings, LightSettings, OutlineMode, OutlineSettings, PostSettings, ShadowSettings, TargetFormats, ToonSettings } from './settings';
import { FRAME, OVERLAY, POST } from './shaders';
import type { ShadowFit } from './shadow';
import type { RenderStats } from './stats';
import type { Targets } from './targets';

const OUTLINE_MODE_INDEX: Readonly<Record<OutlineMode, number>> = { none: 0, hull: 1, edge: 2, mixed: 3 };

/** 各个 uniform 的 CPU 副本和缓冲（渲染器建好交过来） */
export interface FrameUniforms {
  readonly frameData: Float32Array<ArrayBuffer>;
  /** frameData 里点光分格的那一段（每格一个位掩码），按 u32 看的同一块内存 */
  readonly lightCells: Uint32Array<ArrayBuffer>;
  readonly frameBuffer: GPUBuffer;
  readonly shadowFrameBuffer: GPUBuffer;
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
  readonly post: PostSettings;
  readonly bloom: BloomSettings;
  /** 调色脉冲这一帧的量（gradepulse.ts）：乘在曝光、饱和度上的倍数，加在暗角强度上的量 */
  readonly grade: { readonly exposure: number; readonly saturation: number; readonly vignette: number };
  readonly edgeTint: { color: Vec3; strength: number };
  readonly lights: PointLightSystem;
  readonly floatText: FloatTextSystem;
  readonly bars: WorldBarSystem;
  readonly stats: RenderStats;
  /** 环境贴图的 mip 级数；没设环境是 0 */
  readonly envMips: number;
}

/**
 * 写这一帧的 uniform。L 是归一化的光源方向，fit / shadowResolution 是这一帧阴影图的取景和边长，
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
  fit: ShadowFit,
  shadowResolution: number,
  clientH: number,
  bloomActive: boolean,
  distortScale: number,
): void {
  const f = u.frameData;
  const cam = s.camera;
  const { toon, fog, outline, light, post } = s;
  const resScale = targets.height / 1080;
  f.set(cam.viewProj, FRAME.viewProj);
  f.set(cam.view, FRAME.view);
  f.set(cam.proj, FRAME.proj);
  f.set(cam.invView, FRAME.invView);
  f.set(fit.shadowMat, FRAME.shadowMat);
  put4(f, FRAME.cameraPos, cam.position[0]!, cam.position[1]!, cam.position[2]!, time);
  put4(f, FRAME.viewport, targets.width, targets.height, 1 / targets.width, 1 / targets.height);
  put4(f, FRAME.lightDir, L[0], L[1], L[2], 2 / (cam.proj[5]! * targets.height));
  const three = toon.bands === 3;
  put4(f, FRAME.lightColor, light.color[0], light.color[1], light.color[2], three ? toon.midLevel : 1);
  put4(f, FRAME.ambientSky, light.ambientSky[0], light.ambientSky[1], light.ambientSky[2], toon.aoStrength);
  put4(f, FRAME.ambientGround, light.ambientGround[0], light.ambientGround[1], light.ambientGround[2], shadowOn ? 1 : 0);
  put4(f, FRAME.ramp, toon.shadowThreshold, three ? Math.max(toon.midThreshold, toon.shadowThreshold) : toon.shadowThreshold, Math.max(toon.softness, 1e-4), Math.min(Math.max(s.shadow.softness, 0.02), 0.5));
  put4(f, FRAME.rim, toon.rimColor[0] * toon.rimStrength, toon.rimColor[1] * toon.rimStrength, toon.rimColor[2] * toon.rimStrength, toon.rimStart);
  put4(f, FRAME.fogColor, fog.color[0], fog.color[1], fog.color[2], fog.opacity);
  put4(f, FRAME.fogParams, fog.start, Math.max(fog.end, fog.start + 1e-3), fog.heightBottom, Math.max(fog.heightTop, fog.heightBottom + 1e-3));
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
  // 点光：超过上限时留下离注视点近的
  const lightCount = s.lights.pack(cam.target, f, FRAME.lights);
  // 分格：每个像素只算照得到它那一格的灯（掩码是 u32，和浮点数共用这块缓冲）
  packLightGrid(f, FRAME.lights, lightCount, FRAME.lightGrid, u.lightCells, !s.lights.grid);
  f[FRAME.lightInfo] = lightCount;
  f[FRAME.lightInfo + 1] = s.envMips;
  f[FRAME.lightInfo + 2] = Math.min(1, Math.max(0, s.env.diffuse));
  s.stats.pointLights = lightCount;
  queue.writeBuffer(u.frameBuffer, 0, f);
  if (shadowOn) {
    // 阴影遍用同一份数据，只把 viewProj 换成光源的
    f.set(fit.viewProj, FRAME.viewProj);
    queue.writeBuffer(u.shadowFrameBuffer, 0, f);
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
  put4(p, POST.vignette, Math.min(1, post.vignette + pulse.vignette), post.vignetteInner, Math.max(post.vignetteOuter, post.vignetteInner + 1e-3), s.targetFormats.samples === 1 ? 1 : 0);
  // 泛光各级叠在一起，除以级数：强度 1 ≈ 把模糊后的亮部原样加回去一份
  const bloomOn = bloomActive && targets.bloom.length > 0;
  const keepOn = Number.isFinite(post.keepWidth) && post.keepWidth > 0;
  put4(p, POST.misc, post.paper, bloomOn ? s.bloom.strength / targets.bloom.length : 0, keepOn ? post.keepSaturation : 0, post.tonemap === 'filmic' ? 1 : 0);
  // 留色：半宽的余弦（夹到 0.17 以上 ≈ 80 度以内：0 留给"关"）
  put4(p, POST.ao, post.ao, post.aoRadius, post.aoDistance, 0);
  put4(p, POST.sky, post.sky, Number.isFinite(distortScale) ? Math.max(0, distortScale) : 0, 0, 0);
  put4(p, POST.volume, post.volumetric, post.volumetricDistance, Math.min(0.95, Math.max(0, post.volumetricForward)), post.volumetricTop);
  put4(p, POST.ssr, post.ssr, Math.max(0.1, post.ssrDistance), Math.max(0.01, post.ssrThickness), 0);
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
