// 材质、网格和上传好的模型：GPU 句柄加上合批要用的那点信息。由 Renderer.createMaterial / createMesh / uploadModel 建。
// 材质和网格共用一个 id 计数（批次的键和排序用），所以放在同一个文件里。
import type { AlphaMode, AssetSource, Bounds, ClipData, Rgba, SkeletonData, Vec3 } from '@dream/format';
import { packFar, type FarSurface } from './farsurface';
import type { MaterialKind, MeshFeature } from './settings';
import { MATERIAL_FLOATS, SPLAT_FLOATS } from './shaders';

export interface Texture {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  /** 还没到（Renderer.deferTextures）：现在的 texture、view 是占位的白图，这个 promise 完了才是真的。用它的材质会自己换上 */
  readonly pending?: Promise<void> | undefined;
}

export interface MaterialOptions {
  name?: string;
  kind?: MaterialKind;
  baseColor?: Rgba;
  texture?: Texture | null;
  alphaMode?: AlphaMode;
  alphaCutoff?: number;
  /**
   * 贴花：贴图的透明度当混合的比例（污渍、青苔、水洼压在地面上，地面的纹理还透得出来）。排在不透明的东西之后画，
   * 不写深度、不写法线缓冲（环境遮蔽和反射读到的还是底下的地面），深度往镜头这边偏一点，贴着地也不闪。不投影子
   */
  decal?: boolean;
  /**
   * 薄料（纱、绡、薄绸）：真的半透明，透得见身后的东西——衣裳、山、云、天。true = 全用缺省。只有 kind 'pbr' 认，建的时候定，之后不能切换。
   * 正对着看一层遮住几成 = baseColor 的 a × 贴图的 a × 顶点色的 a（都不给就是 1，看着是不透明的）。
   * 几层叠着和画的先后无关（sheer.ts），网格不用排序；蒙皮的、不蒙皮的、每帧改写顶点的都行。不描外壳线，alphaMode、decal 不管用
   */
  sheer?: boolean | Sheer;
  doubleSided?: boolean;
  /** 是否画外壳描边 */
  outline?: boolean;
  outlineWidth?: number;
  unlit?: boolean;
  castShadow?: boolean;
  /** 地面材质：晕染的第二色（线性） */
  color2?: Vec3;
  /** 地面材质：花纹缩放，越大花纹越碎 */
  patternScale?: number;
  /** 地面材质：晕染 / 干笔 / 纸纹强度 0..1 */
  wash?: number;
  stroke?: number;
  grain?: number;
  /**
   * 三向投影（pbr3）远看的那一层：一铺一两百米的整面崖，底色、法线、遮蔽一起上，石头的颜色也按像素算（见 farsurface.ts）。
   * 缺省没有。给了以后底色 = baseColor × 顶点色 × 贴图相对它平均色的倍数（baseColor 就是石头的反照率），detailFar 不用了；只管不蒙皮的网格
   */
  far?: FarSurface;
  /** 三向投影（pbr3）：第二层纹理的凹凸有多强、远处换成多大的密度（见 MaterialPbr 的同名项） */
  macroNormal?: number;
  detailFar?: number;
  /** 三向投影（pbr3）：贴脸看的第三层纹理、青苔、水渍（见 MaterialPbr 的同名项） */
  nearScale?: number;
  nearStrength?: number;
  moss?: number;
  mossColor?: Vec3;
  mossScale?: number;
  streaks?: number;
  /** 石面的高低、几个一米、潮气往洼里聚；灯罩的当中亮、乘顶点色：见 MaterialPbr */
  relief?: number;
  reliefScale?: number;
  dampPools?: number;
  wholeWalls?: boolean;
  glowCore?: number;
  glowTint?: number;
  glowPatch?: number;
  glowPatchSize?: number;
  /** PBR 材质（kind = pbr）：粗糙度 0..1（缺省 0.5）、金属度 0..1（缺省 0） */
  roughness?: number;
  metallic?: number;
  /** PBR 材质：非金属正对着看时的反射率（缺省 0.04；清漆、宝石高一些） */
  specular?: number;
  /** PBR 材质：自发光（线性 rgb，直接加在结果上） */
  emissive?: Vec3;
  /** PBR 材质：环境反射的倍数（缺省 1） */
  envScale?: number;
  /**
   * 法线贴图（线性，切线空间，rgb = xyz × 0.5 + 0.5；红朝 +u、绿朝 +v）和它的强度（缺省 1）。
   * PBR 材质一直用；卡通材质（kind 'toon'）给了它也用（2026-12 起）：明暗的色阶照着贴图里的法线算，衣褶、甲片的边出得来。不给就和以前一样
   */
  normalTexture?: Texture | null;
  normalStrength?: number;
  /** PBR 材质：遮蔽（r）、粗糙度（g）、金属度（b）的贴图（线性），乘在材质的数上 */
  ormTexture?: Texture | null;
  /** pbr3（三向投影）：贴图在世界里每米铺几遍（缺省 1） */
  worldScale?: number;
  /**
   * PBR 材质：屏幕空间反射的量（缺省 0 = 不反射；要开着 r.post.ssr）。实际映出多少还要乘 (1 − 粗糙度)² 和菲涅耳项，
   * 所以粗糙度贴图里光滑的地方（水洼）才映得出东西；非金属正对着看只有百分之几，想要明显的倒影给 2–4
   */
  reflect?: number;
  /** PBR 材质：布料的绒面、发丝的高光（见 MaterialPbr；都缺省 0 = 不算） */
  sheen?: number;
  sheenRoughness?: number;
  hair?: number;
  hairShift?: number;
  hairFlow?: 'down' | 'uv';
  /** PBR 材质：细节纹理和皮肤的透光（见 MaterialPbr；都缺省不算） */
  detail?: MaterialDetail;
  detailScale?: number;
  detailStrength?: number;
  subsurface?: number;
  /** 按噪声分层、随风摆、细抖：见 MaterialPbr 里同名的几项 */
  layerNoise?: number;
  sway?: number;
  swayBy?: 'height' | 'v';
  flutter?: number;
  /** 树叶、草的卡片：背面也用网格自己给的法线（见 MaterialPbr；只有 pbr 认，缺省 false）。和 hairFlow 占同一格，true 盖过它 */
  roundNormals?: boolean;
}

/**
 * splat（kind = 'splat'，Renderer.createSplatMaterial 建）：一整块地用一个材质，最多 8 种料，每种料的量画在控制图里。
 * 贴图怎么排见 shaders.ts 的 SPLAT_STRUCT。网格要是世界坐标朝上的地面（贴图按世界 x、z 铺），陡坡自动换成崖料从侧面投影
 */
export interface SplatOptions {
  name?: string;
  /** 每层一种料：rgb 底色（sRGB）、a 高度 */
  albedo: GPUTextureView;
  /** 每层一种料：rg 法线、b 粗糙度、a 遮蔽（线性） */
  surface: GPUTextureView;
  /** 三张控制图（线性 rgba8）。C：积水、湿、深浅（0.5 不变）、雪 */
  controlA: Texture;
  controlB: Texture;
  controlC: Texture;
  /** 控制图盖住的地：[最小 x, 最小 z, 宽, 深] 米 */
  rect: readonly [number, number, number, number];
  /** 每种料几米铺一遍 */
  metres: readonly number[];
  /** 每种料的明暗倍数，缺省 1 */
  tint?: readonly number[];
  /** 陡坡用第几种料（−1 = 不换）、法线的 y 低于多少算陡（缺省 0.72） */
  cliff?: number;
  cliffY?: number;
  /** 料的交界多软（缺省 0.22；越小越硬） */
  blend?: number;
  /** 大尺度深浅的量（缺省 0.6） */
  macro?: number;
  /** 交界噪声每米几格（缺省 1.7） */
  bite?: number;
  /** 水洼把底色压暗多少（缺省 0.7） */
  poolDark?: number;
  normalStrength?: number;
  baseColor?: Rgba;
}
/** 把 SplatOptions 里的数排进 uniform（纯函数） */
export function packSplat(o: Pick<SplatOptions, 'rect' | 'metres' | 'tint' | 'cliff' | 'cliffY' | 'blend' | 'macro' | 'bite' | 'poolDark'>): Float32Array<ArrayBuffer> {
  const d = new Float32Array(SPLAT_FLOATS);
  d.set([o.rect[0], o.rect[1], 1 / o.rect[2], 1 / o.rect[3]], 0);
  for (let i = 0; i < 8; i++) {
    d[4 + i] = 1 / (o.metres[i] ?? 2);
    d[12 + i] = o.tint?.[i] ?? 1;
  }
  d.set([o.cliff ?? -1, o.cliffY ?? 0.72, o.blend ?? 0.22, o.macro ?? 0.6], 20);
  d.set([o.bite ?? 1.7, o.poolDark ?? 0.7, 0, 0], 24);
  return d;
}

/** 细节纹理的种类：表面在贴图分辨率以下的小起伏，着色器里现算（不占贴图） */
export type MaterialDetail = 'none' | 'weave' | 'twill' | 'leather' | 'skin';
const DETAIL_INDEX: Record<MaterialDetail, number> = { none: 0, weave: 1, twill: 2, leather: 3, skin: 4 };

/**
 * 模型文件里的这个材质是不是按物理参数做的（带遮蔽粗糙金属贴图，或写了粗糙度、金属度）：uploadModel 据此在 pbr 和 toon 之间选。
 * 只带法线贴图的不算（2026-12 起）：那是卡通画法的材质带了法线贴图。资产管线出的 pbr 材质一定写着粗糙度和金属度
 */
export function isPbrMaterial(m: { normalTexture?: number; ormTexture?: number; roughness?: number; metallic?: number }): boolean {
  return m.ormTexture !== undefined || m.roughness !== undefined || m.metallic !== undefined;
}

/** PBR 参数（Material.setPbr）。没给的不动 */
export interface MaterialPbr {
  roughness?: number;
  metallic?: number;
  specular?: number;
  emissive?: Vec3;
  envScale?: number;
  /** 屏幕空间反射的量（见 MaterialOptions.reflect） */
  reflect?: number;
  /** 布料的绒面：量（缺省 0 = 不算）和它的粗糙度（缺省 0.5；越小那圈光越贴边） */
  sheen?: number;
  sheenRoughness?: number;
  /** 发丝的高光：量（缺省 0 = 不算）和沿发丝挪多少（缺省 0.05；正的往发梢） */
  hair?: number;
  hairShift?: number;
  /** 发丝的方向怎么取：'down'（缺省）= 往下垂在表面上的那一份；'uv' = 贴图坐标 v 增大的方向（发片、发束的 uv 顺着发丝摆时用） */
  hairFlow?: 'down' | 'uv';
  /**
   * 细节纹理：哪一种（缺省 'none'）、一个贴图坐标单位里铺几格（= 每米几格 × 这个网格一个贴图坐标单位是几米）、强度（缺省 1）。
   * 细节纹理只有 'pbr' 这一种画法认。三向投影的 pbr3 把 detailScale / detailStrength 当成"大尺度的深浅"：
   * 同一张贴图按 detailScale 倍的密度（比如 0.12 = 放大八倍）再取一遍、调制底色，远看不是一格格重复的花纹。一格小到不足两个像素时自己淡出
   */
  detail?: MaterialDetail;
  detailScale?: number;
  detailStrength?: number;
  /**
   * 大尺度的凹凸（只有 pbr3 认；缺省 0 = 不算）：法线贴图和遮蔽按 detailScale 倍的密度再取一遍，叠上去的强度。
   * 山崖这种大东西，网格出不了几米一级的层理和裂缝，远看全靠它。要 detailScale > 0
   */
  macroNormal?: number;
  /**
   * 远处第二层纹理改用这个密度（只有 pbr3 认；缺省 0 = 远近一样）：detailScale 是几倍密的细纹时，隔远了缩成一片灰、没有用了，
   * 换成比贴图本身还大的（比如 0.17）——远山上看不出一格格重复。换的那一段两样都淡到没有，看不见接缝；每个像素还是只多取一遍
   */
  detailFar?: number;
  /**
   * 贴脸看的第三层纹理（只有 pbr3 认；缺省 0 = 没有）：同一张贴图按 worldScale 的 nearScale 倍再铺一遍，十几米以内才淡进来，
   * 颜色和凹凸一起加，强度 nearStrength（缺省 0.6）。一张图管一整面崖的时候用
   */
  nearScale?: number;
  nearStrength?: number;
  /** 青苔（只有 pbr3 认；缺省 0 = 没有，1 = 朝上的面差不多盖满）、颜色（线性）、一片多大（每米几格噪声，缺省 0.9）：长在朝上的面和缝里 */
  moss?: number;
  mossColor?: Vec3;
  mossScale?: number;
  /** 往下挂的黑水渍（只有 pbr3 认；缺省 0 = 没有，1 = 很重）：竖着一道道，只在陡的面上 */
  streaks?: number;
  /**
   * 石面自己的高低（只有 pbr3 认；缺省 0 = 没有），米：凿痕、踩出来的洼，一两掌宽一个——贴图只有细纹时，一块石头近看才不是平的一片麻点。
   * 0.01–0.03；reliefScale = 每米几个（缺省 4）
   */
  relief?: number;
  reliefScale?: number;
  /** 潮气（renderer.weather.damp）往洼里聚几成（只有 pbr3 认；缺省 0 = 匀匀一层）：洼处光亮、凸处半干、立面只沉颜色。要和 relief 一起用 */
  dampPools?: number;
  /**
   * 立面顺着墙的朝向整张投，不拆成两个轴各投一半（只有 pbr3 认；缺省 false）：砌的石块、台阶这种平的面用——斜着摆时花纹不拉长、不叠影。
   * 圆的、起伏大的（山崖）别开：朝向每 22.5° 换一档，换的地方有接缝。不和 nearScale、macroNormal 同用
   */
  wholeWalls?: boolean;
  /** 自发光当中亮、边上暗（只有 pbr 认；缺省 0 = 匀的）：灯笼、灯罩——火在里头，正对着眼睛的地方最亮。负的（到 −1）反过来，斜着的面和边棱亮：晶石、冰 */
  glowCore?: number;
  /** 自发光乘几成顶点色（只有 pbr 认；缺省 0）：灯罩上画的篾、两头的暗 */
  glowTint?: number;
  /** 自发光一片亮一片暗几成（只有 pbr 认；缺省 0 = 匀的）：窗纸后头这儿一盏灯、那儿一个柜子，不是一整块发光板 */
  glowPatch?: number;
  /** 上面那一片片多大（米，缺省 1.6）；按世界坐标 */
  glowPatchSize?: number;
  /** 皮肤的透光：明暗交界往暗处渗一截、偏红（缺省 0 = 不算；皮肤用 0.6 上下） */
  subsurface?: number;
  /**
   * 按噪声分层（只有 pbr3 认；缺省 0 = 不分）：每米几格噪声。几种料共用一张网格、各建一个网格各画一份，
   * 顶点的 uv 写这种料在 0..1 里占的一段 [u, v)（各种料的段首尾相接、加起来是 [0, 1)），噪声落在这一段里的像素归它——
   * 料和料的交界是噪声的形状。最后一种料的 v 要大于 1（比如 2），不然噪声正好是 1 的像素没人画
   */
  layerNoise?: number;
  /** 随风摆（缺省 0 = 不动）：风强 1 时，离模型自己的地面每高一米往风向偏多少米；要 r.wind.strength > 0 才动 */
  sway?: number;
  /** 摆多少看什么：'height'（缺省）= 顶点在模型里的 y；'v' = 贴图坐标（v = 1 是根，越往上摆得越多；顶点直接摆在世界坐标里的草片用） */
  swayBy?: 'height' | 'v';
  /** 细碎的抖动：每高一米来回抖多少米（叶子、草尖各抖各的） */
  flutter?: number;
  /**
   * 树叶、草的卡片：网格自己给了整团的法线（从树冠中心往外），从背面看也用这一份，不翻面。
   * 不开的话露着背面的卡片法线朝里，和旁边的一明一暗，树冠像一片片折纸。和 hairFlow 占同一格，两样不同时用
   */
  roundNormals?: boolean;
}

/** 把 PBR 参数写进材质 uniform 的 CPU 副本（纯函数，单测用）：自发光 → color2.rgb，粗糙度、金属度、反射率、环境倍数 → params2，屏幕空间反射的量 → params3.z */
export function packPbr(data: Float32Array, o: MaterialPbr): Float32Array {
  if (o.emissive !== undefined) data.set(o.emissive, 4);
  if (o.roughness !== undefined) data[12] = Math.min(1, Math.max(0, o.roughness));
  if (o.metallic !== undefined) data[13] = Math.min(1, Math.max(0, o.metallic));
  if (o.specular !== undefined) data[14] = Math.max(0, o.specular);
  if (o.envScale !== undefined) data[15] = Math.max(0, o.envScale);
  if (o.reflect !== undefined) data[18] = Math.max(0, o.reflect);
  if (o.sheen !== undefined) data[20] = Math.max(0, o.sheen);
  if (o.sheenRoughness !== undefined) data[21] = Math.min(1, Math.max(0, o.sheenRoughness));
  if (o.hair !== undefined) data[22] = Math.max(0, o.hair);
  if (o.hairShift !== undefined) data[23] = o.hairShift;
  if (o.hairFlow !== undefined) data[24] = o.hairFlow === 'uv' ? 1 : 0;
  if (o.roundNormals !== undefined) data[24] = o.roundNormals ? 2 : 0;
  if (o.detail !== undefined) {
    data[25] = DETAIL_INDEX[o.detail];
    if (data[27] === 0 && o.detailStrength === undefined) data[27] = 1;
  }
  // 和 hairFlow 占同一格：pbr3 没有发丝
  if (o.detailFar !== undefined) data[24] = Math.min(1, Math.max(0, o.detailFar));
  // 和 detail 占同一格：pbr3 不认 detail，pbr 不认 macroNormal
  if (o.macroNormal !== undefined) data[25] = Math.max(0, o.macroNormal);
  if (o.detailScale !== undefined) data[26] = Math.max(0, o.detailScale);
  if (o.detailStrength !== undefined) data[27] = Math.max(0, o.detailStrength);
  if (o.subsurface !== undefined) data[28] = Math.max(0, o.subsurface);
  if (o.layerNoise !== undefined) data[29] = Math.max(0, o.layerNoise);
  if (o.sway !== undefined) data[30] = Math.max(0, o.sway) * (o.swayBy === 'v' ? -1 : 1);
  if (o.flutter !== undefined) data[31] = Math.max(0, o.flutter);
  if (o.nearScale !== undefined) data[32] = Math.max(0, o.nearScale);
  if (o.nearStrength !== undefined) data[33] = Math.max(0, o.nearStrength);
  if (o.moss !== undefined) data[34] = Math.max(0, o.moss);
  if (o.streaks !== undefined) data[35] = Math.min(1, Math.max(0, o.streaks));
  if (o.mossColor !== undefined) data.set(o.mossColor, 36);
  if (o.mossScale !== undefined) data[39] = Math.max(0, o.mossScale);
  // 和 nearScale、nearStrength 占同一格：pbr 没有近层，pbr3 不认灯罩
  if (o.glowCore !== undefined) data[32] = Math.min(1, Math.max(-1, o.glowCore));
  if (o.glowTint !== undefined) data[33] = Math.min(1, Math.max(0, o.glowTint));
  // 和 moss、streaks 占同一格
  if (o.glowPatch !== undefined) data[34] = Math.min(1, Math.max(0, o.glowPatch));
  if (o.glowPatchSize !== undefined) data[35] = 1 / Math.max(0.05, o.glowPatchSize);
  if (o.relief !== undefined) data[40] = Math.max(0, o.relief);
  if (o.reliefScale !== undefined) data[41] = Math.max(0, o.reliefScale);
  if (o.dampPools !== undefined) data[42] = Math.min(1, Math.max(0, o.dampPools));
  if (o.wholeWalls !== undefined) data[43] = o.wholeWalls ? 1 : 0;
  return data;
}

/**
 * 这个材质用到了哪几样被 omit 掉的功能（RendererOptions.omit；纯函数）。读材质 uniform 的 CPU 副本，
 * 和 shaders.ts 主遍里 when(…) 的那几个条件一一对应：改了那边要改这边。weather 不是材质的参数，不在这里
 */
export function omittedUses(kind: MaterialKind, data: Float32Array, omit: ReadonlySet<MeshFeature>): MeshFeature[] {
  const out: MeshFeature[] = [];
  if (omit.size === 0 || (kind !== 'pbr' && kind !== 'pbr3' && kind !== 'pbr3far' && kind !== 'splat')) return out;
  const use = (feature: MeshFeature, on: boolean): void => {
    if (on && omit.has(feature)) out.push(feature);
  };
  use('layers', (kind === 'pbr3' || kind === 'pbr3far') && data[29]! > 0);
  use('detail', kind === 'pbr' && data[25]! > 0.5);
  // 不受光的材质不走下面这几段
  if (data[10]! >= 0.5) return out;
  use('sheen', data[20]! > 0);
  use('hair', data[22]! > 0);
  use('mirror', data[18]! > 0);
  // roundNormals 的 subsurface 是树叶的透光，走另一条路，omit 不碰它
  use('skin', data[28]! > 0 && data[24]! < 1.5);
  return out;
}

/** 薄料的几个数（MaterialOptions.sheer、Material.setSheer） */
export interface Sheer {
  /** 斜着看变密几成：0 = 哪边看都一样，1（缺省）= 视线斜穿过去走得长，褶的侧面、轮廓自己变密 */
  grazing?: number;
  /** 光从背面照过来时透过来几成，0..1，缺省 0.5 */
  glow?: number;
  /** 投的影子有不透明的几成浓：0（不投）..1，缺省 0.5。按阴影图的纹素隔着点投，实际只分四档（0.25 / 0.5 / 0.75 / 1，取最近的） */
  shadow?: number;
}

/** 把薄料的数写进材质 uniform 的 CPU 副本（纯函数，单测用）：params9.xyz。没给的不动 */
export function packSheer(data: Float32Array, o: Sheer): Float32Array {
  if (o.grazing !== undefined) data[40] = Math.min(1, Math.max(0, o.grazing));
  if (o.glow !== undefined) data[41] = Math.min(1, Math.max(0, o.glow));
  if (o.shadow !== undefined) data[42] = Math.min(1, Math.max(0, o.shadow));
  return data;
}

/** 材质修正（Material.setShading）：lift 写进 params.w，rim 写进 color2.a */
export interface MaterialShading {
  lift?: number;
  rim?: number;
}

/** 把材质修正写进材质 uniform 的 CPU 副本（纯函数，单测用）：lift → params.w（≥ 0），rim → color2.a（≥ 0）。没给的不动 */
export function packShading(data: Float32Array, o: MaterialShading): Float32Array {
  if (o.lift !== undefined) data[11] = Math.max(0, o.lift);
  if (o.rim !== undefined) data[7] = Math.max(0, o.rim);
  return data;
}

let nextId = 1;

export class Material {
  readonly id = nextId++;
  readonly name: string;
  readonly kind: MaterialKind;
  readonly mask: boolean;
  readonly decal: boolean;
  /** 薄料：不在主遍里画，另有一遍（sheer.ts） */
  readonly sheer: boolean;
  readonly doubleSided: boolean;
  outline: boolean;
  castShadow: boolean;
  /** @internal */
  readonly data = new Float32Array(MATERIAL_FLOATS);
  /** @internal */
  readonly buffer: GPUBuffer;
  /** @internal */
  bindGroup: GPUBindGroup;
  /** @internal 主遍绑的那一组：有远层的多几张图，别的材质和 bindGroup 是同一个 */
  mainGroup: GPUBindGroup;

  /** @internal */
  constructor(
    private readonly device: GPUDevice,
    layout: GPUBindGroupLayout,
    sampler: GPUSampler,
    white: Texture,
    o: MaterialOptions,
    flatNormal: Texture = white,
    splat?: SplatOptions & { controlSampler: GPUSampler },
    /** 建的时候、每次 setPbr 之后叫一次（渲染器拿它查有没有用到 omit 掉的功能） */
    private readonly check?: ((m: Material) => void) | undefined,
    farLayout?: GPUBindGroupLayout,
  ) {
    this.name = o.name ?? 'material';
    const kind = o.kind ?? 'toon';
    this.kind = kind === 'pbr3' && o.far && farLayout ? 'pbr3far' : kind;
    this.sheer = kind === 'pbr' && (o.sheer ?? false) !== false;
    this.mask = o.alphaMode === 'mask' && !this.sheer;
    this.decal = (o.decal ?? false) && !this.sheer;
    this.doubleSided = o.doubleSided ?? false;
    this.outline = (o.outline ?? true) && !this.sheer;
    this.castShadow = (o.castShadow ?? true) && !this.decal;
    const base = o.baseColor ?? [1, 1, 1, 1];
    const c2 = o.color2 ?? [base[0] * 0.8, base[1] * 0.8, base[2] * 0.8];
    this.data.set(base, 0);
    this.data.set([c2[0], c2[1], c2[2], 1], 4);
    this.data.set([o.alphaCutoff ?? 0.5, o.outlineWidth ?? 1, o.unlit ? 1 : 0, 0], 8);
    this.data.set([o.patternScale ?? 1, o.wash ?? 1, o.stroke ?? 0.35, o.grain ?? 0.12], 12);
    // PBR：同一块 uniform 换一种读法（见 shaders.ts 主遍的 pbr 分支）
    // 最后一格：卡通材质用不用法线贴图（给了 normalTexture 才用；缺省 0，着色器里那一段不走，画面和没有这个功能时一样）
    this.data.set([o.normalStrength ?? 1, o.worldScale ?? 1, 0, this.kind === 'toon' && o.normalTexture ? 1 : 0], 16);
    if (kind === 'pbr' || kind === 'pbr3' || kind === 'splat') packPbr(this.data, { emissive: o.emissive ?? [0, 0, 0], roughness: o.roughness ?? 0.5, metallic: o.metallic ?? 0, specular: o.specular ?? 0.04, envScale: o.envScale ?? 1, reflect: o.reflect ?? 0, sheen: o.sheen ?? 0, sheenRoughness: o.sheenRoughness ?? 0.5, hair: o.hair ?? 0, hairShift: o.hairShift ?? 0.05, hairFlow: o.hairFlow ?? 'down', detail: o.detail ?? 'none', detailScale: o.detailScale ?? 0, detailStrength: o.detailStrength ?? 1, macroNormal: kind === 'pbr3' ? (o.macroNormal ?? 0) : undefined, detailFar: kind === 'pbr3' ? (o.detailFar ?? 0) : undefined, subsurface: o.subsurface ?? 0, layerNoise: o.layerNoise ?? 0, sway: o.sway ?? 0, swayBy: o.swayBy ?? 'height', flutter: o.flutter ?? 0, ...(kind === 'pbr3' ? { nearScale: o.nearScale ?? 0, nearStrength: o.nearStrength ?? 0.6, moss: o.moss ?? 0, streaks: o.streaks ?? 0, mossColor: o.mossColor ?? [0.03, 0.04, 0.012], mossScale: o.mossScale ?? 0.9, relief: o.relief ?? 0, reliefScale: o.reliefScale ?? 4, dampPools: o.dampPools ?? 0, wholeWalls: o.wholeWalls ?? false } : kind === 'pbr' ? { glowCore: o.glowCore ?? 0, glowTint: o.glowTint ?? 0, glowPatch: o.glowPatch ?? 0, glowPatchSize: o.glowPatchSize ?? 1.6 } : {}), ...(kind === 'pbr' && o.roundNormals ? { roundNormals: true } : {}) });
    if (this.sheer) packSheer(this.data, { grazing: 1, glow: 0.5, shadow: 0.5, ...(typeof o.sheer === 'object' ? o.sheer : {}) });
    check?.(this);
    this.buffer = device.createBuffer({
      label: `material ${this.name}`,
      size: MATERIAL_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.buffer, 0, this.data);
    if (splat) {
      const params = packSplat(splat);
      const pb = device.createBuffer({ label: `splat ${this.name}`, size: params.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(pb, 0, params);
      this.bindGroup = device.createBindGroup({
        label: `splat ${this.name}`,
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.buffer } },
          { binding: 1, resource: splat.albedo },
          { binding: 2, resource: sampler },
          { binding: 3, resource: splat.surface },
          { binding: 4, resource: splat.controlA.view },
          { binding: 5, resource: splat.controlB.view },
          { binding: 6, resource: splat.controlC.view },
          { binding: 7, resource: { buffer: pb } },
          { binding: 8, resource: splat.controlSampler },
        ],
      });
      this.mainGroup = this.bindGroup;
      return;
    }
    const bind = (): GPUBindGroup => device.createBindGroup({
      label: `material ${this.name}`,
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.buffer } },
        { binding: 1, resource: (o.texture ?? white).view },
        { binding: 2, resource: sampler },
        { binding: 3, resource: (o.normalTexture ?? flatNormal).view },
        { binding: 4, resource: (o.ormTexture ?? white).view },
      ],
    });
    this.bindGroup = bind();
    const far = this.kind === 'pbr3far' ? o.far! : null, two = far?.second ?? far;
    let bindMain = (): GPUBindGroup => this.bindGroup;
    if (far && two) {
      const params = packFar(far), pb = device.createBuffer({ label: `far ${this.name}`, size: params.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(pb, 0, params);
      bindMain = () => device.createBindGroup({
        label: `material-far ${this.name}`,
        layout: farLayout!,
        entries: [
          { binding: 0, resource: { buffer: this.buffer } },
          { binding: 2, resource: sampler },
          ...[o.texture ?? white, o.normalTexture ?? flatNormal, o.ormTexture ?? white].map((t, i) => ({ binding: [1, 3, 4][i]!, resource: t.view })),
          ...[far.texture, far.normalTexture, far.ormTexture, two.texture, two.normalTexture, two.ormTexture].map((t, i) => ({ binding: 5 + i, resource: t.view })),
          { binding: 11, resource: { buffer: pb } },
        ],
      });
    }
    this.mainGroup = bindMain();
    // 贴图后到的：先用占位的，都到了换一次
    const late = [o.texture, o.normalTexture, o.ormTexture, ...(far && two ? [far.texture, far.normalTexture, far.ormTexture, two.texture, two.normalTexture, two.ormTexture] : [])].flatMap((t) => (t?.pending ? [t.pending] : []));
    if (late.length > 0) void Promise.all(late).then(() => {
      this.bindGroup = bind();
      this.mainGroup = bindMain();
    });
  }

  /** 改 PBR 参数（只对 kind = pbr 的材质有意义） */
  setPbr(o: MaterialPbr): void {
    packPbr(this.data, o);
    this.device.queue.writeBuffer(this.buffer, 0, this.data);
    this.check?.(this);
  }

  /** 改薄料的几个数（建的时候给了 sheer 的才有意义；透不透由那时候定） */
  setSheer(o: Sheer): void {
    if (!this.sheer) return;
    packSheer(this.data, o);
    this.device.queue.writeBuffer(this.buffer, 0, this.data);
  }

  /** 改法线贴图的强度（1 = 贴图里是多少就是多少，0 = 等于没有；PBR 材质和带法线贴图的卡通材质用） */
  setNormalStrength(strength: number): void {
    this.data[16] = Math.max(0, strength);
    this.device.queue.writeBuffer(this.buffer, 0, this.data);
  }

  /** 改底色（线性 rgba） */
  setBaseColor(c: Rgba): void {
    this.data.set(c, 0);
    this.device.queue.writeBuffer(this.buffer, 0, this.data);
  }

  /**
   * （追加 2026-11-30）材质修正：底色里烘了明暗的贴图（生成的角色）在卡通光下发暗发浑。
   * lift = 暗部提亮（底色的亮度按 L^(1/(1+lift)) 抬、三个通道同乘，色相不变；0 不动、白不变）；rim = 这个材质的边缘光倍数（1 不动）。只影响主遍的卡通明暗
   */
  setShading(o: MaterialShading): void {
    packShading(this.data, o);
    this.device.queue.writeBuffer(this.buffer, 0, this.data);
  }

  /** 改地面材质的参数 */
  setGround(o: { color2?: Vec3; patternScale?: number; wash?: number; stroke?: number; grain?: number }): void {
    if (o.color2) this.data.set(o.color2, 4);
    if (o.patternScale !== undefined) this.data[12] = o.patternScale;
    if (o.wash !== undefined) this.data[13] = o.wash;
    if (o.stroke !== undefined) this.data[14] = o.stroke;
    if (o.grain !== undefined) this.data[15] = o.grain;
    this.device.queue.writeBuffer(this.buffer, 0, this.data);
  }
}

export interface MeshPart {
  start: number;
  count: number;
  /** 默认材质 */
  material: Material;
}

export class Mesh {
  readonly id = nextId++;
  /** @internal 模型空间的包围球（球心 xyz、半径）：建网格时算一次，实例每次写世界矩阵时直接用 */
  readonly sphere: Float64Array;
  /** @internal */
  constructor(
    readonly name: string,
    /** @internal */ readonly vertexBuffer: GPUBuffer,
    /** @internal */ readonly skinBuffer: GPUBuffer | null,
    /** @internal */ readonly indexBuffer: GPUBuffer,
    readonly parts: MeshPart[],
    readonly bounds: Bounds,
    readonly vertexCount: number,
    readonly indexCount: number,
    /** 蒙皮网格引用到的关节数（最大下标 + 1）；静态网格为 0 */
    readonly jointCount: number,
    /**
     * @internal 阴影遍和外壳描边遍用的精简顶点（resources.ts 的 depthStream）：同一套顶点格式、同样多的索引、同样的 submesh 分段，
     * 只是位置 / 描边法线 / 蒙皮都相同的顶点并成了一个。null = 没有（并不掉多少，或者创建选项关了），这两遍照旧用上面那一份
     */
    readonly depth: { vertexBuffer: GPUBuffer; skinBuffer: GPUBuffer | null; indexBuffer: GPUBuffer; indexFormat: GPUIndexFormat; vertexCount: number } | null = null,
    /** @internal 索引一个占几位：顶点不到 65536 个的用 16 位 */
    readonly indexFormat: GPUIndexFormat = 'uint32',
  ) {
    const cx = (bounds.min[0] + bounds.max[0]) * 0.5;
    const cy = (bounds.min[1] + bounds.max[1]) * 0.5;
    const cz = (bounds.min[2] + bounds.max[2]) * 0.5;
    this.sphere = new Float64Array([cx, cy, cz, Math.hypot(bounds.max[0] - cx, bounds.max[1] - cy, bounds.max[2] - cz)]);
  }

  get skinned(): boolean {
    return this.skinBuffer !== null;
  }

  /**
   * 同一份几何换一套材质（按 submesh 的顺序给）：顶点和索引的显存是共用的，不再传一份——亮着的灯和灭了的灯、几种颜色的旗。
   * 共用显存的几个网格只要 destroy 其中一个，另外的也就不能用了
   */
  withMaterials(pick: (material: Material, index: number) => Material): Mesh {
    return new Mesh(this.name, this.vertexBuffer, this.skinBuffer, this.indexBuffer, this.parts.map((p, i) => ({ ...p, material: pick(p.material, i) })), this.bounds, this.vertexCount, this.indexCount, this.jointCount, this.depth, this.indexFormat);
  }

  /**
   * 释放这个网格的显存。给运行时反复重建的网格用（捏脸：每改一次滑杆建一个新网格）。
   * 调用前把用它的实例都 remove 掉；之后这个对象不能再用。贴图和材质不归网格管，不受影响
   */
  destroy(): void {
    this.vertexBuffer.destroy();
    this.skinBuffer?.destroy();
    this.indexBuffer.destroy();
    this.depth?.vertexBuffer.destroy();
    this.depth?.skinBuffer?.destroy();
    this.depth?.indexBuffer.destroy();
  }
}

/** uploadModel 的结果：GPU 句柄 + 原样带回的骨架和片段 */
export interface Model {
  name: string;
  source: AssetSource;
  meshes: Mesh[];
  materials: Material[];
  textures: Texture[];
  skeleton?: SkeletonData;
  clips: ClipData[];
}
