// 渲染器的设置项：描边方式、材质种类、灯光 / 卡通明暗 / 描边 / 阴影 / 雾 / 后处理 / 泛光的参数和它们的缺省值、建渲染器时的选项，
// 以及渲染目标用的几种格式。只有类型、常量和缺省值，不碰 GPU。
import type { TaaSettings } from './taa';
import type { QualityTweak } from './quality';
import type { Vec3 } from '@dream/format';
import { hexToSrgb } from './color';
import type { MeshKind } from './shaders';

/** 描边方式。mixed：实例自己标 hull 的走外壳，其余走边缘检测（角色外壳 + 场景边缘检测） */
export type OutlineMode = 'none' | 'hull' | 'edge' | 'mixed';
/** 网格材质种类 */
export type MaterialKind = MeshKind;
/** 材质种类硬上限（计划 §3.3）。网格材质现有 toon、ground、pbr、pbr3（带远层的是 pbr3far）、splat（见 shaders.ts 的 MeshKind） */
export const MAX_MATERIAL_KINDS = 10;

// 渲染目标的格式（HDR 颜色和 G 缓冲、深度、阴影图）和主遍的 MSAA 采样数
export const HDR_FORMAT: GPUTextureFormat = 'rgba16float';
export const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';
/** 屏幕扭曲的偏移缓冲：两个通道的半精度浮点（有正有负、能混合、能线性取样） */
/** 投影贴花叠料的三张目标 */
export const DECAL_LAYER_FORMAT: GPUTextureFormat = 'rgba16float';
export const DISTORT_FORMAT: GPUTextureFormat = 'rg16float';
/** 局部曝光小图的格式：对数亮度有负的，要带符号的浮点 */
export const LOCAL_FORMAT: GPUTextureFormat = 'rgba16float';
export const SHADOW_FORMAT: GPUTextureFormat = 'depth32float';
export const SAMPLES = 4;
/** 紧凑的 HDR 格式：每像素 4 字节（rgba16float 是 8），没有 alpha、没有负数。要设备功能 rg11b10ufloat-renderable 才能当渲染目标 */
export const COMPACT_HDR_FORMAT: GPUTextureFormat = 'rg11b10ufloat';

/**
 * 这个渲染器的渲染目标用什么格式、主遍几个采样（创建时定，之后不变：管线跟着它编）。
 *   缺省（4 采样、全 rgba16float）每像素约 104 字节：三张 4 采样的目标 80 + 解析出来的颜色、G 缓冲、合成结果各 8；
 *   1 采样 + 紧凑格式约 20 字节：颜色 4 + G 缓冲 8 + 深度 4 + 合成结果 4。手机的显存和带宽主要省在这里
 */
export interface TargetFormats {
  /** 主遍的多重采样数。1 = 不做多重采样：镂空和淡出改成按屏幕抖点丢像素，最终遍做 FXAA */
  samples: 1 | 4;
  /** 主遍的颜色目标（4 采样时连同解析出来的那张）。4 采样时一定是 rgba16float：alpha-to-coverage 要 alpha 通道 */
  color: GPUTextureFormat;
  /** 合成结果和泛光的各级 */
  composite: GPUTextureFormat;
  /** G 缓冲（视图法线 xy、1/深度、物体 id 或反射的量）：四路都要、要浮点精度，不换 */
  gbuf: GPUTextureFormat;
}

/**
 * 按创建选项和设备的能力定渲染目标的格式。compactRenderable = 设备开了 rg11b10ufloat-renderable（没开就退回 rgba16float，画面不变只是多占显存）。
 * 什么都不给 = 原来的那一套，画面逐像素不变
 */
export function pickTargetFormats(o: { samples?: number; compactHdr?: boolean }, compactRenderable: boolean): TargetFormats {
  const samples = o.samples === 1 ? 1 : 4;
  const compact = o.compactHdr === true && compactRenderable;
  return {
    samples,
    color: compact && samples === 1 ? COMPACT_HDR_FORMAT : HDR_FORMAT,
    composite: compact ? COMPACT_HDR_FORMAT : HDR_FORMAT,
    gbuf: HDR_FORMAT,
  };
}

const FORMAT_BYTES: Partial<Record<GPUTextureFormat, number>> = { rgba16float: 8, rg11b10ufloat: 4, depth24plus: 4, depth32float: 4 };

/** 一个像素的渲染目标占多少字节（不算泛光的各级：它们加起来约三分之一张合成结果）。读数和测试用 */
export function targetBytesPerPixel(f: TargetFormats): number {
  const b = (x: GPUTextureFormat): number => FORMAT_BYTES[x] ?? 8;
  const main = (b(f.color) + b(f.gbuf) + b(DEPTH_FORMAT)) * f.samples;
  // 4 采样时另有解析出来的颜色和 G 缓冲；1 采样时主遍直接画在这两张上
  const resolved = f.samples > 1 ? b(f.color) + b(f.gbuf) : 0;
  return main + resolved + b(f.composite);
}

export interface LightSettings {
  /** 指向光源的方向（不必归一化） */
  direction: Vec3;
  color: Vec3;
  /** 半球环境光：法线朝上时的颜色 */
  ambientSky: Vec3;
  /** 半球环境光：法线朝下时的颜色 */
  ambientGround: Vec3;
}

/** PBR 材质（kind = pbr）的环境：没有环境贴图，反射按解析式给——上下半球用环境光的两个颜色，另加一块朝主光方向的柔光箱 */
export interface EnvSettings {
  /** 环境反射的总强度 */
  intensity: number;
  /** 柔光箱的反射强度（乘主光的颜色）；0 = 没有 */
  lamp: number;
  /** 柔光箱的张角（半角，度） */
  lampSize: number;
  /**
   * 有环境贴图时，漫反射的环境光有多少取自贴图最糊的那一级（其余还是半球的两个颜色）。0..1，缺省 0.5。
   * 环境里有很亮的灯、而这盏灯已经当主光算过一遍的场景（室内）要调低，不然等于把灯算了两次
   */
  diffuse: number;
  /**
   * 环境反射按能量守恒的算法（Karis 的解析近似，带自遮挡）。缺省 false = 原来的近似式：粗糙的面斜着看会镶一圈白边，
   * 写实的户外场景要打开
   */
  conserve: boolean;
}

export interface ToonSettings {
  /** 明暗档数 */
  bands: 2 | 3;
  /** N·L 低于它是暗部 */
  shadowThreshold: number;
  /** N·L 高于它是亮部（三档时） */
  midThreshold: number;
  /** 中间档拿到多少直射光 0..1 */
  midLevel: number;
  /** 档间软边宽度（N·L 单位） */
  softness: number;
  /** 明暗分界线的笔触起伏幅度（N·L 单位）。0 = 干净的分界线 */
  brush: number;
  /** 顶点 AO 压暗的强度 0..1 */
  aoStrength: number;
  rimColor: Vec3;
  rimStrength: number;
  /** 边缘光从 1 - N·V 的多少开始 */
  rimStart: number;
  rimSoftness: number;
  /** 受击闪的颜色（可以 > 1）。实例 flash 为正时用：打中目标的暖金 */
  flashColor: Vec3;
  /** 挨打闪的颜色。实例 flash 为负时用：朱砂 */
  hurtColor: Vec3;
  /** flash = ±1 时向闪色混多少 0..1。不到 1：保住目标的明暗和墨线，纸色地面上不会闪成一个白洞 */
  flashStrength: number;
  /** 溶解边缘的余烬色（可以 > 1） */
  dissolveColor: Vec3;
  dissolveEdge: number;
  /** 溶解噪声的空间频率（每米） */
  dissolveScale: number;
}

export interface OutlineSettings {
  mode: OutlineMode;
  /** 外壳线宽，1080p 下的像素数；按画布高度等比缩放 */
  width: number;
  /** 新建实例的默认墨色 */
  color: Vec3;
  /** 外壳线宽的粗细起伏 0..1（毛笔感） */
  wobble: number;
  /** 边缘检测线宽，1080p 下的像素数 */
  edgeWidth: number;
  /** 边缘检测线宽的粗细起伏 0..1 */
  edgeWobble: number;
  /** 边缘检测：1/深度 二阶差分的相对阈值 */
  depthThreshold: number;
  /** 边缘检测：相邻法线 xy 之差的阈值 */
  normalThreshold: number;
  /** 边缘检测的总强度，也就是物体 id 边（外轮廓、物体和物体之间）的强度 */
  edgeOpacity: number;
  /** 法线边（物体内部的折线）的强度，乘在 edgeOpacity 上 */
  normalOpacity: number;
  /** 深度边（物体自己挡住自己的地方）的强度，乘在 edgeOpacity 上 */
  depthOpacity: number;
  /**
   * 远近（两种描边都管）。width / edgeWidth 是"画面高度的 1/1080"——和设备像素比、3D 渲染分辨率无关，降画质不会让线变粗；
   * 远近再乘一个比例：物体所在深度上整幅画面高度对应 span 米，span ≤ refSpan 时比例为 1（近处线宽原样），
   * 拉远之后比例 = (refSpan / span)^falloff——falloff 为 1 时线在世界里等宽，和物体一起按比例变小。
   * refSpan = 0：不随远近变（武侠梦原来的行为）
   */
  refSpan: number;
  falloff: number;
  /** 最细的线宽（物理像素）；按比例算出来比它细时线宽停在这里、改成按比例降不透明度。至少 1 个渲染像素 */
  minWidth: number;
  /** 外壳描边（角色）的远近比例最低到多少：兵种的强调色描边远看要认得出颜色，不跟场景一起细下去。0 = 和场景同一个比例 */
  hullMinScale: number;
  /** 内部线（法线边、深度边）随远近比例先淡掉：比例从 innerFadeStart 降到 innerFadeEnd 时 1 → 0。refSpan = 0 时不起作用 */
  innerFadeStart: number;
  innerFadeEnd: number;
  /**
   * 深度边里断得够深的（1/深度 的相对断开超过它）算外轮廓，不跟内部线一起淡：合并成一个网格的景物（一片树林是一个实例）
   * 前后相压的地方 id 相同，只有深度断开。0 = 深度边全算内部线
   */
  contourDepth: number;
  /**
   * 法线边里法线差（视图空间法线 xy 之差的长度，0..2）超过它的算外轮廓：相互穿插的两个物体交界处深度连续、只有法线突变。
   * 低多边形自己的折痕差得少（二十面体细分一次的相邻面约 0.7）。0 = 法线边全算内部线
   */
  contourNormal: number;
}

export interface ShadowSettings {
  enabled: boolean;
  /** 阴影图边长。改了之后下一帧重建 */
  resolution: number;
  /** 视线离地太远时按这个距离截断，米 */
  maxDistance: number;
  /** 画面内投影体的最大高度，米 */
  casterHeight: number;
  /** 朝光源方向多收多远的画面外投影体，米 */
  backExtend: number;
  /** 影子边缘软度：0.5 = PCF 原样，越小越硬 */
  softness: number;
  /** 受影点沿法线偏移多少个纹素，防自阴影条纹 */
  normalBias: number;
  /** PBR 材质的影子边缘：软边的半径，纹素 */
  softRadius: number;
  /**
   * PBR 材质的软影每个像素取几次阴影图：12（缺省）或 4。4 次的噪点多一些，开着时间抗锯齿时几帧一平均就看不出来——
   * 像素着色吃紧的手机用。卡通材质、地面的归 taps 管
   */
  softTaps: 4 | 12;
  /**
   * 卡通材质、地面的受影面取几次阴影图：9 = 3 × 3（缺省），1 = 只取一次（硬件的 2 × 2 比较；影子的边硬一点，
   * 整个画面的受影像素少取八次——手机的低档）。水面另有自己的档（water.quality），PBR 的软影不受它管
   */
  taps: 1 | 9;
  /**
   * 阴影图取景的范围（世界坐标的盒子）。缺省 null = 贴合相机看得见的那块地面（俯视的游戏）；
   * 场景有界（一张球台、一座擂台）又要压低镜头看的时候给盒子：阴影图一直包住整个盒子，精度不随镜头变
   */
  bounds: { min: Vec3; max: Vec3 } | null;
  /**
   * 级联：由近到远几张阴影图（每张都是 resolution 见方）。缺省 1 = 一张，和原来一样。
   * 2…4：近处的图小而细、远处的图大而粗——压低镜头站在街上时脚边的影子清楚，几百米外也还有影子（把 maxDistance 放到要的那么远）；
   * 高空俯视一座城时几张图全用在看得见的那一片上。代价：阴影遍画几次（每张各自剔除），显存是几倍。给了 bounds 时不分（一张）
   */
  cascades: 1 | 2 | 3 | 4;
  /**
   * 级联的取景贴着什么：'ground'（缺省）= 看得见的那块地面（y = 0）和上面 casterHeight 以内的东西，平地上的城、战场用；
   * 'view' = 每张只包住视锥的那一段，地面在多高都行（casterHeight 不用）——山上山下差几百米的场景用，近处那张才细得下来。
   * 画面外的高处靠 backExtend 收：给到最高和最低的落差除以光的高度角的正弦。一张（cascades 1）、给了 bounds 时不起作用
   */
  cascadeFit: 'ground' | 'view';
  /** 级联的分界怎么取：0 = 按距离均分，1 = 按比例分（每张是上一张的同一个倍数）。缺省 0.8；越大近处越细、最远那张越粗 */
  cascadeLambda: number;
  /** 两张级联交界的地方混多宽：占前一张图边长的比例（0 = 不混，硬切）。缺省 0.1 */
  cascadeBlend: number;
  /**
   * 每张级联隔几帧重画一次，由近到远：[1, 1, 2, 4] = 第三张隔一帧、第四张四帧一次。没给的那几张、空表（缺省）= 每帧都画。
   * 跳过的那几帧接着用上次画的图（连同当时的取景，静止的影子不会错位），远处走动的人影子一顿一顿的，几十米外看不出来；
   * 镜头转得急、挪得远，上次那张盖不住了就提前重画。省的是远处那几张的剔除、绘制和显卡时间
   */
  refresh: readonly number[];
  /** 投影体的包围球半径小于这张阴影图的几个像素就不画进去（0 = 都画）：几百米外的坛子筐子在远处那张里只占一两个像素，形状却是全套的。缺省 0 */
  minCasterTexels: number;
  /**
   * 林下的光斑（0…1，缺省 0 = 没有）：PBR 材质的影子里按这个量漏进一片片碎光，沿光的方向投下来、慢慢晃。
   * 树冠画得密实时阴影图里一点光都漏不下来，靠它补；人在林子里时开，出来就关
   */
  dapple: number;
  /** 云影（0…1，缺省 0 = 没有）：PBR 材质的日光里一大片一大片地暗下去这么多，几百米一团，顺着风慢慢挪 */
  clouds: number;
}

export interface FogSettings {
  color: Vec3;
  /** 距离雾：从多远开始、到多远最浓，米 */
  start: number;
  end: number;
  /** 高度雾：y 低于 heightBottom 最浓，高于 heightTop 没有 */
  heightBottom: number;
  heightTop: number;
  /** 高度雾离镜头多远（米）才到最浓：早晨贴着地的薄雾，脚边清、远处一层层的。0（缺省）= 不看距离，处处一样浓 */
  heightFar: number;
  /** heightFar > 0 时高度雾的浓度 0..1 */
  heightAmount: number;
  /** 最大浓度 0..1 */
  opacity: number;
}

/**
 * 空气透视（renderer.haze）：几公里外的山一层比一层淡、一层比一层蓝，化进背后的天里。和雾（fog）各算各的，叠在雾后头。
 * 颜色取环境贴图在那个方向的天边（朝着太阳暖、背着太阳冷，跟着钟点天气走），所以要先 setEnvironment；没有环境贴图时不画。缺省关（amount = 0）
 */
export interface HazeSettings {
  /** 最多盖住几成 0..1；0 = 关 */
  amount: number;
  /** 从多远起（米）：近处一点不蒙 */
  start: number;
  /** 起点再往外多远，淡掉六成（米，空气最浓的那一层里） */
  distance: number;
  /** 这个高度以下空气一样浓，往上变稀（世界高度，米）；每升 thin 米，浓度剩三成七 */
  base: number;
  thin: number;
  /** 乘在天色上：1 = 正好是背后的天，小于 1 = 比天暗一点，远山还显得出影子 */
  tint: Vec3;
  /** 蓝光散得比红光快多少 0..1：0 = 灰的雾，1 = 半远的山明显发蓝 */
  blue: number;
}

export interface PostSettings {
  exposure: number;
  /** 色调映射：soft = 0.75 以下原样、以上软夹（卡通的画面，缺省）；filmic = 电影式（PBR 的画面，高光慢慢卷到白） */
  tonemap: 'soft' | 'filmic' | 'agx';
  /** 屏幕空间的环境遮蔽：强度（0 = 关，缺省；写实的画面 0.6–1）、半径（米）、离相机多远之外不算（米） */
  ao: number;
  aoRadius: number;
  aoDistance: number;
  /**
   * 遮蔽里用深度现算法线时，左右上下各跨几个像素（缺省 1）。G 缓冲的深度是半精度的，相对精度约 1/2048；镜头拉得很长（视角小、离得远）时
   * 一级深度比一个像素盖的地面还宽，跨 1 个像素算出来的法线是乱的，平地上会出一道道横纹——这种镜头给 6–10。
   * 大于 1 时另外按一级深度的大小放过一点高差
   */
  aoStep: number;
  /**
   * 近处再加一圈小半径的遮蔽：衣褶、领口、器物的缝、门窗的线脚——大半径那一圈看不见这些。强度（0 = 关，缺省；0.5–1）和半径（米）。
   * 要 ao 也开着才算；离相机 16 米外淡出
   */
  aoFine: number;
  aoFineRadius: number;
  /**
   * 遮蔽怎么用。'full'（缺省）= 乘在整个颜色上，每个像素现算、不糊，和原来逐像素相同；
   * 'ambient' = 半分辨率单独算一遍、按深度糊过，只压环境光那一份（太阳、灯直接照着的地方不发灰），接触阴影也只压主光那一份——
   * 噪点没了，强度可以给得比 'full' 高
   */
  aoMode: 'full' | 'ambient';
  /** aoMode 'ambient' 时直射光也压几成 0..1（缺省 0.15：细缝里太阳本来也进不去） */
  aoDirect: number;
  /**
   * 接触阴影：受主光的面上，贴身的小东西（缸、石墩、草丛、脚）挡出来的那一圈影子，阴影贴图分辨率够不着的那部分。
   * 在屏幕空间里朝主光走半米左右；强度 0..1（0 = 关，缺省；晴天 0.6–0.8，阴天小一些）。只能看见屏幕里的东西
   */
  contact: number;
  /** 天空：把环境贴图（r.setEnvironment）画在没有东西的像素上，这是它的亮度；0 = 不画，留清屏色（缺省） */
  sky: number;
  /**
   * 天的边（缺省 false）：树梢、绳子这种只盖住几个采样点的，剩下的采样点补上天的颜色，不混清屏色——不然衬着亮天是一圈暗点子。
   * 要 sky > 0 和多重采样；多画一遍没盖到的地方
   */
  skyEdges: boolean;
  /** 星星：叠在天空上的亮度（0 = 没有）。逐像素算出来的小点，不受环境贴图分辨率的限制；天空亮的地方（云、月亮边上）看不见。要 sky > 0 */
  stars: number;
  /**
   * 体积光：被主光照亮的雾，柱子和人挡出一道道光柱（要开着阴影）。强度（0 = 关，缺省）、最远算到多远（米）、
   * 前向散射的偏向（0 = 各方向一样亮，0.6–0.8 = 逆光时才明显）、雾顶的高度（米；0 = 不随高度变薄）
   */
  volumetric: number;
  volumetricDistance: number;
  volumetricForward: number;
  volumetricTop: number;
  /**
   * 屏幕空间反射：光滑的面（材质的 reflect > 0）映出画面里的东西——湿的石板映出站在上面的人和火光。
   * 强度（0 = 关，缺省）、反射线最远走多远（米）、画面里的东西当多厚（米：太小会漏，太大会把后面的东西也当成打中）。
   * 只能映出屏幕上看得见的；和边缘检测的描边（outline.mode = edge / mixed）不能同时用
   */
  ssr: number;
  ssrDistance: number;
  ssrThickness: number;
  /**
   * 局部曝光：把画面拆成大块的明暗和细节，只压大块明暗的反差——檐下、马厩里看得清，外面的天和白墙也不冲。
   * localShadows / localHighlights：中灰以下 / 以上的反差压掉多少（0 = 不动，缺省；0.3–0.5 自然，1 = 全压平）；
   * localMax：最多提亮或压暗几档。都是 0 时那几遍小图不跑，画面逐像素相同
   */
  localShadows: number;
  localHighlights: number;
  localMax: number;
  contrast: number;
  saturation: number;
  /** 色板重映射强度 0..1：把输出的黑白两端压到 levelsLow / levelsHigh */
  palette: number;
  /** 显示空间颜色：最暗处落到这里（墨） */
  levelsLow: Vec3;
  /** 显示空间颜色：最亮处落到这里（玉白） */
  levelsHigh: Vec3;
  vignette: number;
  vignetteInner: number;
  vignetteOuter: number;
  /** 显示空间颜色 */
  vignetteColor: Vec3;
  /** 宣纸纤维纹的强度（屏幕空间），0 = 关 */
  paper: number;
  /**
   * 留色（M5 彩蛋"黑白只留朱砂"）：去饱和时放过一种色相——色相离 keepColor 不到 keepWidth 度、又够鲜艳的像素，
   * 饱和度用 keepSaturation 代替 saturation。keepWidth 为 0（缺省）= 关，画面和没有这一项时逐像素相同
   */
  keepColor: Vec3;
  /** 色相的半宽（度，0..80）；0 = 关 */
  keepWidth: number;
  /** 留下来的那一片的饱和度（缺省 1 = 原样） */
  keepSaturation: number;
}

export interface BloomSettings {
  /** 强度；0 = 关（不跑泛光那几遍，画面和没有泛光时逐像素相同）。火和刀光发亮的程度：0.5–0.8 */
  strength: number;
  /** HDR 亮度（rgb 里最大的分量）超过它的部分才泛光。受光的宣纸地面约 0.6，刀光、火星、闪色在 1.5 以上 */
  threshold: number;
  /** 软膝：阈值下面这么宽的一段平滑过渡，刚过线的东西不会突然冒光 */
  knee: number;
}

/**
 * 主遍里可以整段不编的功能（RendererOptions.omit）：
 *   weather 雪、淋湿、积水（r.weather 和 splat 的 controlC）· layers pbr3 按噪声分层 · detail 细节纹理 · sheen 绒面 ·
 *   hair 发丝高光 · mirror 屏幕空间反射的量 · skin 皮肤的透光（树叶的不算）
 */
export type MeshFeature = 'weather' | 'layers' | 'detail' | 'sheen' | 'hair' | 'mirror' | 'skin';

export interface RendererOptions {
  /** 出错时回调（着色器编译、管线、验证错误、设备丢失）。缺省只打到控制台 */
  onError?: (message: string) => void;
  /**
   * 显卡设备丢失时回调（驱动重启、显存不够、系统收走了显卡），一次。给了它，这件事就交给它办（存进度、重新载入页面），不再叫 onError，
   * 控制台照样记一条。宿主自己 device.destroy() 的（reason 是 destroyed）不叫它。不给 = 走 onError，提示刷新页面
   */
  onLost?: (info: { reason: string; message: string }) => void;
  /**
   * 同时最多编几条管线（compile.ts）。'auto'（缺省）= 苹果的触屏设备一条一条编，别的不限。苹果手机和平板的编译进程很小，
   * 几条大的一起编会挤断它，断了的那几条画不出来；只改编的先后，画面不变
   */
  compileJobs?: number | 'auto';
  /** 每帧包一层验证错误作用域。开发期开着 */
  debug?: boolean;
  /** 每帧按 CSS 尺寸 × 像素比同步画布大小 */
  autoResize?: boolean;
  /** 3D 的渲染分辨率：渲染目标 = CSS 尺寸 × min(设备像素比, 它)。缺省 2 */
  maxPixelRatio?: number;
  /**
   * 画布（交换链）的像素比上限：画布 = CSS 尺寸 × min(设备像素比, max(它, maxPixelRatio))。血条、伤害数字、贴图标签按画布的分辨率画，
   * 3D 降分辨率时最终遍把场景放大上来、这几样照样清楚（2026-11 界面渲染优化）。缺省 2
   */
  maxOverlayRatio?: number;
  maxParticles?: number;
  /**
   * 主遍的多重采样数：4（缺省）或 1。1 = 不做多重采样，最终遍改做 FXAA，镂空和淡出按屏幕抖点丢像素——
   * 渲染目标每像素从约 104 字节降到 36（再开 compactHdr 是 20），手机上省显存也省带宽；线和镂空的边不如 4 采样干净。
   * 创建时定，之后不能改（管线跟着它编）；读 renderer.targetFormats 看实际用的
   */
  samples?: 1 | 4;
  /** 材质贴图的各向异性过滤几倍（1–16，缺省 4）：斜着看的路面、崖面糊不糊看它；写实的近景给 8 */
  anisotropy?: number;
  /**
   * HDR 的中间目标用紧凑格式 rg11b10ufloat（每像素 4 字节，缺省的 rgba16float 是 8）。设备没有 rg11b10ufloat-renderable 时自动退回，
   * 画面不变。4 采样时只有合成结果和泛光用它（主遍的颜色目标要 alpha 通道做 alpha-to-coverage）；1 采样时主遍的颜色也用。
   * 精度比半精度浮点低（红绿 6 位尾数、蓝 5 位）：很暗的大片渐变可能看得出色阶。缺省 false
   */
  compactHdr?: boolean;
  /**
   * 阴影遍和外壳描边遍用一份精简的顶点（缺省开）。这两遍只读位置、描边法线和蒙皮：建网格时把这几样完全相同的顶点并成一个，
   * 另存一份顶点和索引（并完还剩七成五以上的网格不存）。平面着色的程序化网格每个面各有自己的顶点，并完只剩三分之一上下。
   * 画出来逐像素相同（三角形和每个角的位置都没变）；多占一点显存。false = 不建，这两遍照旧用完整的顶点（对照用）
   */
  depthStreams?: boolean;
  /**
   * 多画一遍运动矢量（每个像素上一帧在屏幕上的哪里），放在 Renderer.motionView 里给宿主的后处理用。
   * 引擎自己不用它；开了每帧多一遍不透明网格的绘制和两次缓冲拷贝。缺省 false：不开时什么都不建，画面和耗时不变
   */
  motionVectors?: boolean;
  /**
   * 模型的贴图（createTexture / createTextureFromPixelsAsync）压成显卡的块格式再上传：桌面 BC7、手机 ASTC 4×4，显存是 RGBA8 的四分之一。
   * 下载的还是原来的图片；解图和压缩在后台线程里做（texcompress.ts），压好的记在本地（IndexedDB），下次启动直接取。
   * 设备两种格式都不支持、后台线程起不来、图的尺寸不是 4 的倍数时那张贴图照老路不压，画面一样。缺省 false。
   * 'gpu' = 在显卡上现压（texgpu.ts）：快得多，不占处理器、不记本地缓存；法线贴图（createTexture 说了是法线的、模型里当法线用的）压成 BC5，
   * 比 BC7 准一倍。只有支持 BC 的设备（桌面）走这一路，只支持 ASTC 的照 true 办，都不支持的不压
   */
  compressTextures?: boolean | 'gpu';
  /**
   * 显卡帧时间按遍拆开量（stats.gpuPassMs：阴影、主遍、合成、泛光、扭曲、最终各多少毫秒）。要设备支持 timestamp-query。
   * 查"显卡的时间花在哪一遍"时开；画面不变，每遍多写两个时间戳。缺省 false（只量整帧）
   */
  passTiming?: boolean;
  /**
   * 这个游戏从来不用的材质功能：主遍的着色器里不编它们。强度为 0 时本来就不跑，但整段代码（连同里面的 discard）留在着色器里照样有代价——
   * 平板上（iPad Air 4）一帧省 2–3 毫秒。只填真的不用的：填了又去用，那一样不出效果（材质上用到时控制台里报一次；
   * weather 跟着 r.weather 走、不是材质的参数，不报）。创建时定，之后不能改。缺省一样不少
   */
  omit?: readonly MeshFeature[];
  /**
   * 多重采样时，法线和顶点色在三角形真正盖住的那一点上取，不在像素当中取（缺省 false）。几毫米宽的棱隔着几十上百米时，
   * 像素当中落在三角形外头，颜色外推成负的、成倍的，栏杆、檐口上一排黑点白点——远处有很多细的写实模型时打开；轮廓上的像素会和原来差一点点
   */
  centroid?: boolean;
  /**
   * 顶点用紧凑的格式存（缺省 false）：一个顶点 64 → 36 字节，阴影遍和描边遍的精简顶点 64 → 16 字节。位置和贴图坐标照旧是 32 位浮点；
   * 法线 16 位、描边法线 8 位、遮蔽 16 位、顶点色半精度。画面差在一两个色阶以内，网格多的场景显存省一半以上。
   * 在后台线程里打包的网格（packMesh / packForTransfer）也给 compact: true，主线程就不用再压一遍。逐根的发丝跟着用紧凑的（52 → 32 字节）
   */
  compactVertices?: boolean;
  /**
   * 内容一样的贴图只传一份（缺省 false）：几个地方各自读同一个模型、几种树共用一张树皮时，createTexture / uploadModel 给的是同一个对象。
   * 开了以后别自己 destroy 这样得来的贴图——可能还有别人在用
   */
  shareTextures?: boolean;
  /** 时间抗锯齿一开始的设置（taa.ts）；之后改 renderer.taa。缺省关 */
  taa?: Partial<TaaSettings>;
  /**
   * 画质档由渲染器自己管（quality.ts）：'auto' 按设备选——手机低档、平板中档、桌面高档（高档什么都不改，画面和不写这一项逐像素相同）；
   * 也可以直接点名 'low' | 'mid' | 'high'。低、中档：主遍不做多重采样、紧凑的渲染目标、3D 的分辨率按像素预算封顶并跟着帧时间调、
   * 阴影降档、关泛光和合成遍里逐像素的那几样（环境遮蔽、屏幕空间反射、体积光）——都只往下调游戏自己设的值。
   * 写了它之后 samples / compactHdr 不用再给（给了以调用方的为准）。不写 = 不管画质，和原来一样。
   * 要自己掌握时机的游戏不写这一项，直接用 createQuality（见 quality.ts 的文件头）
   */
  quality?: 'auto' | 'low' | 'mid' | 'high';
  /** quality 的地址参数覆盖（q= sr= rt= dr=，见 quality.ts 的 qualityOverrides）：一般传 new URLSearchParams(location.search)。不给 = 不认覆盖 */
  qualityParams?: { get(name: string): string | null };
  /** quality 各档里这个游戏要改的地方（见 quality.ts 的 QualityTweak）：比如低档的像素预算给大一点 { low: { scenePixelBudget: 0.9e6 } } */
  qualityProfiles?: Partial<Record<'low' | 'mid' | 'high', QualityTweak>>;
}

// ---- 缺省值（Renderer 的 light / toon / outline / shadow / fog / post 的初值）：每次调用给一份新的，各个渲染器互不影响 ----

export function defaultLight(): LightSettings {
  return {
    direction: [-0.5, 0.78, 0.42],
    color: [0.7, 0.65, 0.55],
    ambientSky: [0.45, 0.49, 0.58],
    ambientGround: [0.36, 0.34, 0.35],
  };
}

export function defaultEnv(): EnvSettings {
  return { intensity: 1, lamp: 1.2, lampSize: 24, diffuse: 0.5, conserve: false };
}

export function defaultToon(): ToonSettings {
  return {
    bands: 3,
    shadowThreshold: 0.05,
    midThreshold: 0.6,
    midLevel: 0.45,
    softness: 0.012,
    brush: 0.1,
    aoStrength: 0.75,
    rimColor: [1.0, 0.96, 0.88],
    rimStrength: 0.45,
    rimStart: 0.62,
    rimSoftness: 0.06,
    // 玉白带一点金，比纸色地面亮得多：闪的那一帧在地面上跳得出来
    flashColor: [2.0, 1.8, 1.3],
    hurtColor: [1.5, 0.3, 0.2],
    flashStrength: 0.62,
    dissolveColor: [2.0, 0.55, 0.12],
    dissolveEdge: 0.022,
    dissolveScale: 3.2,
  };
}

export function defaultOutline(): OutlineSettings {
  return {
    mode: 'mixed',
    width: 3.2,
    color: [0.016, 0.011, 0.009],
    wobble: 0.3,
    edgeWidth: 2.6,
    edgeWobble: 0.35,
    depthThreshold: 0.008,
    normalThreshold: 0.42,
    edgeOpacity: 0.92,
    normalOpacity: 1,
    depthOpacity: 1,
    // 缺省不随远近变：和原来逐像素相同
    refSpan: 0,
    falloff: 1,
    minWidth: 1,
    hullMinScale: 0,
    innerFadeStart: 0.75,
    innerFadeEnd: 0.4,
    contourDepth: 0.03,
    contourNormal: 0,
  };
}

export function defaultShadow(): ShadowSettings {
  return {
    enabled: true,
    resolution: 2048,
    maxDistance: 70,
    casterHeight: 6,
    backExtend: 40,
    softness: 0.22,
    normalBias: 1.5,
    softRadius: 1.6,
    softTaps: 12,
    taps: 9,
    bounds: null,
    cascades: 1,
    cascadeFit: 'ground',
    cascadeLambda: 0.8,
    cascadeBlend: 0.1,
    refresh: [],
    minCasterTexels: 0,
    dapple: 0,
    clouds: 0,
  };
}

export function defaultFog(): FogSettings {
  return {
    color: [0.36, 0.42, 0.4],
    start: 34,
    end: 90,
    heightBottom: -14,
    heightTop: -2,
    heightFar: 0,
    heightAmount: 1,
    opacity: 0.85,
  };
}

export function defaultHaze(): HazeSettings {
  return { amount: 0, start: 400, distance: 3000, base: 0, thin: 1000, tint: [1, 1, 1], blue: 0.5 };
}

export function defaultPost(): PostSettings {
  return {
    exposure: 1,
    tonemap: 'soft',
    ao: 0,
    aoRadius: 0.5,
    aoDistance: 60,
    aoStep: 1,
    aoFine: 0,
    aoFineRadius: 0.14,
    aoMode: 'full',
    aoDirect: 0.15,
    contact: 0,
    sky: 0,
    skyEdges: false,
    stars: 0,
    volumetric: 0,
    volumetricDistance: 40,
    volumetricForward: 0.6,
    volumetricTop: 0,
    ssr: 0,
    ssrDistance: 14,
    ssrThickness: 0.4,
    localShadows: 0,
    localHighlights: 0,
    localMax: 2,
    contrast: 1.04,
    saturation: 0.96,
    palette: 0.8,
    levelsLow: [0.105, 0.095, 0.09],
    levelsHigh: hexToSrgb('#F4F1E6'),
    vignette: 0.32,
    vignetteInner: 0.45,
    vignetteOuter: 1.05,
    vignetteColor: [0.13, 0.115, 0.105],
    paper: 0.05,
    keepColor: hexToSrgb('#C8402B'),
    keepWidth: 0,
    keepSaturation: 1,
  };
}
