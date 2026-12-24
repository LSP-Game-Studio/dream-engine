import { FAR_COLOR, FAR_SAMPLE, FAR_STRUCT } from './farsurface';
import { STRAND_BONES } from './strands';
import type { MeshFeature } from './settings';
import { SHEER_FNS, SHEER_SHADOW } from './sheer';
import { MAX_RIPPLES, WAVES } from './water';

// 全部 WGSL。着色器变体靠字符串拼接：按（遍, 材质种类, 是否蒙皮, 是否透明裁剪）生成源码。
// 绑定组约定（最多 4 组）：
//   0 = 帧（相机、灯光、雾、阴影图）   1 = 材质（或后处理的输入贴图）
//   2 = 实例（实例数据 + 可见下标）     3 = 蒙皮（关节矩阵）

/**
 * 网格的遍：main 主遍、shadow 阴影遍、outline 外壳描边；
 * silhouette 被场景挡住的部分画平涂的网点（深度取"大于"）；ghost 残影（平涂、抖点式半透明）。
 * 后两个共用一份平涂着色器，颜色和不透明度取实例的 misc.z（打包的 rgba，见 flat.ts）。
 */
export type MeshPass = 'main' | 'shadow' | 'outline' | 'silhouette' | 'ghost';
/**
 * toon 卡通明暗；ground 水墨地面；pbr 金属度 / 粗糙度的物理着色（台面、球、写实的场景），贴图按网格的 uv 铺；
 * pbr3 同样的物理着色，贴图按世界坐标三个方向投影（程序化的地面、石头、墙：没有像样的 uv 也能铺贴图）；
 * pbr3far = pbr3 加上远看的那一层（farsurface.ts）：给了 MaterialOptions.far 的 pbr3 材质自己换成它，不用点名
 */
export type MeshKind = 'toon' | 'ground' | 'pbr' | 'pbr3' | 'pbr3far' | 'splat';

export interface MeshShaderOptions {
  pass: MeshPass;
  kind: MeshKind;
  skinned: boolean;
  mask: boolean;
  /** 贴花：贴图的透明度原样输出（给混合用），不按门槛削成硬边。只有 pbr / pbr3 认 */
  soft?: boolean;
  /** 薄料（sheer.ts）：主遍换成往 accum / reveal 两张目标上累加，阴影遍隔着点投。只有 pbr 认 */
  sheer?: boolean;
  /**
   * 主遍里透明度怎么变成"画不画"：'a2c'（缺省）= 交给 4 采样的 alpha-to-coverage；
   * 'discard' = 主遍只有 1 个采样时用，按屏幕上的抖点丢像素（透明度 = 留下的比例），边上的噪点由最终遍的 FXAA 抹
   */
  coverage?: 'a2c' | 'discard';
  /** 这几样不编进主遍的着色器（创建选项 omit，见 settings.ts）。缺省一样不少 */
  omit?: ReadonlySet<MeshFeature>;
  /** 法线和顶点色在三角形盖住的那一点上取（创建选项 centroid） */
  centroid?: boolean;
  /** 顶点怎么存（缺省 full） */
  form?: VertexForm;
}

/** 同时生效的点光个数上限（一块存储缓冲里的数组；一场灯会的量） */
export const MAX_POINT_LIGHTS = 2048;
/** 每盏点光的浮点数个数：位置 xyz + 半径, 颜色（已乘亮度）+ 未用 */
export const POINT_LIGHT_FLOATS = 8;

/**
 * 点光的分格（lights.ts 的 packLightGrid）：把灯照得到的那一块地面（世界 x、z）切成格子，每边最多 LIGHT_GRID 格；
 * 每格一个条目（起点 << LIGHT_CELL_COUNT_BITS | 盏数）指着下标表里的一段——照得到这一格的那几盏灯的下标。
 * 像素只算自己那一格的灯，不用把所有的灯都过一遍。条目和下标表在同一块 u32 的存储缓冲里：条目在前，下标表紧跟在后面。
 */
export const LIGHT_GRID = 128;
export const LIGHT_GRID_CELLS = LIGHT_GRID * LIGHT_GRID;
/** 条目的低几位是盏数（放得下 MAX_POINT_LIGHTS），其余是起点 */
export const LIGHT_CELL_COUNT_BITS = 12;
/** 分格那块缓冲的长度（u32 的个数）：格子的条目 + 下标表（平均每盏灯盖 48 格的量；放不下时 packLightGrid 把格子放大） */
export const LIGHT_GRID_U32 = LIGHT_GRID_CELLS + MAX_POINT_LIGHTS * 48;

/** Frame 结构体占多少个 4 字节（mat4 / vec4，没有对齐空洞） */
export const FRAME_FLOATS = 244 + 4 * 12 + 16 + 4 + 12 + 4 + 20 + 4 + 4 + 12;
/** 同时投影的点光最多几盏（pointshadow.ts） */
export const POINT_SHADOW_MAX = 4;
/** 踩过的地方最多记几处（frame.trample） */
export const TRAMPLE_MAX = 12;
/** 阴影的级联最多几张（shadow.ts 的 MAX_SHADOW_CASCADES 是同一个数） */
export const SHADOW_CASCADES = 4;
/** 各字段在 Float32Array 里的起始下标，和下面的 WGSL 一一对应 */
export const FRAME = {
  viewProj: 0,
  view: 16,
  proj: 32,
  invView: 48,
  shadowMat: 64,
  cameraPos: 80,
  viewport: 84,
  lightDir: 88,
  lightColor: 92,
  ambientSky: 96,
  ambientGround: 100,
  ramp: 104,
  rim: 108,
  fogColor: 112,
  fogParams: 116,
  flashColor: 120,
  dissolveColor: 124,
  outline: 128,
  shadowParams: 132,
  hurtColor: 136,
  lightInfo: 140,
  outlineFar: 144,
  env: 148,
  /** 点光的分格（lights.ts 的 LIGHT_GRID_FLOATS 个数）：原点的世界 x、z，每米几格（x、z） */
  lightGrid: 152,
  /** x、z 方向各几格，两个未用 */
  lightGridSize: 156,
  /** 阴影的级联：SHADOW_CASCADES 个"世界 → 阴影图 (u, v, 深度)"的矩阵（第 0 个和 shadowMat 一样） */
  cascadeMats: 160,
  /** 用了几张, 交界处混多宽（占图边长的比例）, 两个未用 */
  cascadeInfo: 224,
  /** 各张的法线偏移（米） */
  cascadeBias: 228,
  /** 各张的软边半径的倍数（PBR 的软影：远处的图纹素大，半径按比例缩，软边在世界里差不多一样宽） */
  cascadeSoft: 232,
  /** 风（材质的 sway 用）：风向的 x、z（单位向量）, 强度（0 = 没风）, 高度雾离镜头多远才到最浓 */
  wind: 236,
  /** 把草木推开的东西（走在草里的人）：xyz 脚下的位置, w 半径（米，0 = 没有） */
  pusher: 240,
  /** 踩过的地方（草被压倒、慢慢起来）：TRAMPLE_MAX 个 xyz 位置 + w 压倒几成（0 = 没有；按顺序排，遇到 0 就是到头了） */
  trample: 244,
  /** 天空遮挡图：世界 → (u, v, 深度)。从正上方往下看的一张深度图，雪和雨落不落得到这一点 */
  skyMat: 292,
  /** 积雪 0..1, 淋湿 0..1, 天空遮挡图在阴影图数组的第几层（−1 = 没有）, 取样的半径（uv） */
  weather: 308,
  /** 天光（skylight.ts）：贴图盖住的最小角 xyz、水平边长；高, 几成（0 = 没有）, 看不到天的地方留几成, 未用；晒着的地面反出来的颜色, 垫的天有多亮（SKY_FILL_SHADER） */
  skylight: 312,
  /** 这一帧有没有投影贴花（1 = 有：不印贴花的实例在 G 缓冲第四路写记号）, 雪的底色乘几, 抖点的图案挪多少（taa.ts）, 未用 */
  fxInfo: 324,
  /** 点光投影：半视野的正切, 软边（影子边缘的半径 / 到灯的距离）, 取几次, 未用 */
  pointShadowInfo: 328,
  /** 投影的那几盏：深度 = x + y / 距离, 影子有多浓（换灯时淡入淡出）, 每米法线偏移 */
  pointShadow: 332,
  /** 天光的形状：立着的面留几成（1 = 不管）, 朝敞的那边再偏多少, 反射也按那个方向看不看得到天, 雨天的水只积在洼里（0 = 老样子，1 = 是） */
  skyShape: 348,
  /** 雨前雨后（renderer.weather 的 damp、pools）：潮气 0..1, 雨停了洼里还存着几成水；最近的那件薄料离镜头多深（米，sheer.ts 定权重用；没有是 0）, 未用 */
  wet: 352,
  /** 空气透视（renderer.haze）：最多盖住几成（0 = 没有）, 从多远起（米）, 1 / 淡掉六成要多远, 从多高起往上变稀；颜色的倍数 rgb, 1 / 往上多高稀到三成七；红绿蓝各淡得多快, 未用 */
  haze: 356,
} as const;

export const FRAME_STRUCT = /* wgsl */ `
struct PointLightData {
  posRadius: vec4f,        // xyz 位置, w 半径（米）
  color: vec4f,            // rgb 颜色 × 亮度, a 投影的话是第几盏（从 1 起），0 = 不投影，−1 = 补光（不投影、不打高光）
};
struct Frame {
  viewProj: mat4x4f,
  view: mat4x4f,
  proj: mat4x4f,
  invView: mat4x4f,
  shadowMat: mat4x4f,      // 世界 → 阴影图 (u, v, 深度)
  cameraPos: vec4f,        // xyz 相机位置, w 特效时钟（秒）
  viewport: vec4f,         // 宽, 高, 1/宽, 1/高
  lightDir: vec4f,         // xyz 指向光源, w 每像素在单位距离处的世界尺寸
  lightColor: vec4f,       // rgb, w 中间档亮度
  ambientSky: vec4f,       // rgb, w 顶点 AO 强度
  ambientGround: vec4f,    // rgb, w 阴影开关（0 关，1 开，2 = 开着、PBR 的软影只取 4 次）
  ramp: vec4f,             // 暗/中分界, 中/亮分界, 软边宽度, 阴影边缘软度
  rim: vec4f,              // rgb 边缘光（已乘强度）, w 起点
  fogColor: vec4f,         // rgb, w 最大浓度
  fogParams: vec4f,        // 距离起, 距离止, 高度下沿, 高度上沿
  flashColor: vec4f,       // rgb 受击白闪色, w 边缘光软边
  dissolveColor: vec4f,    // rgb 溶解边缘色, w 边缘宽度
  outline: vec4f,          // 外壳线宽（像素）, 线宽抖动, 描边模式(0无 1外壳 2边缘检测 3混合), 溶解噪声缩放
  shadowParams: vec4f,     // 纹素 uv 尺寸, 法线偏移（米）, 笔触起伏幅度, 受击闪色的最大混合量
  hurtColor: vec4f,        // rgb 挨打闪色（实例 flash 为负时用）, w 受影面的影子核的半径（1 = 3 × 3，0 = 只取一次）
  lightInfo: vec4f,        // x 生效的点光盏数, y 环境贴图的 mip 级数（0 = 没有环境贴图，反射走解析式）, z 漫反射环境光取自环境贴图的比例, w 环境反射按能量守恒的算法（0 / 1）
  outlineFar: vec4f,       // 描边的远近：参考视野高度（米，0 = 不随远近变）, 衰减指数, 最细线宽（渲染像素）, 外壳线的最小比例
  env: vec4f,              // PBR：环境反射强度, 顶灯（柔光箱）的反射强度, 顶灯张角的余弦, 阴影的软边半径（纹素）
  lightGrid: vec4f,        // 点光的分格：xy 格子原点的世界 x、z, zw 每米几格（x、z）
  lightGridSize: vec4f,    // x、z 方向各几格（0 = 没有灯）, 掠射的高光收几成（lights.grazing）, 未用
  cascadeMats: array<mat4x4f, ${SHADOW_CASCADES}>, // 阴影的级联：世界 → 第 i 张阴影图 (u, v, 深度)；只有一张时就是 shadowMat
  cascadeInfo: vec4f,      // 用了几张, 交界处混多宽（占图边长的比例）, 贴地薄雾的浓度（wind.w > 0 时用）, 林下光斑的量
  cascadeBias: vec4f,      // 各张的法线偏移（米）
  cascadeSoft: vec4f,      // 各张的软边半径的倍数（PBR 的软影）
  wind: vec4f,             // 风向 x、z, 强度, 高度雾离镜头多远才到最浓（米，0 = 不看距离）
  pusher: vec4f,           // 推开草木的东西：xyz 脚下, w 半径（0 = 没有）
  trample: array<vec4f, 12>, // 踩过的地方：xyz 位置, w 压倒几成（0 = 到头了）
  skyMat: mat4x4f,         // 天空遮挡图：世界 → (u, v, 深度)
  weather: vec4f,          // 积雪, 淋湿, 天空遮挡图是第几层（−1 = 没有）, 取样半径（uv）
  skyBox: vec4f,           // 天光：贴图盖住的最小角, 水平边长
  skyLook: vec4f,          // 天光：高, 几成（0 = 没有）, 看不到天的地方留几成, 顶点里烘的遮蔽和它算不算同一回事（0 = 相乘，1 = 取暗的那个）
  skyBounce: vec4f,        // 天光：晒着的地面反出来的颜色；w 主遍里垫在没盖满的像素底下的天有多亮（0 = 不垫）
  fxInfo: vec4f,           // x 这一帧有没有投影贴花, y 雪的底色乘几, z 抖点的图案挪多少（时间抗锯齿开着时每帧不同，不开是 0）, w 贴图取清楚几档（mip 偏移，负 = 清楚；不开时间抗锯齿是 0）
  pointShadowInfo: vec4f,  // 点光投影：半视野的正切, 软边, 取几次, 未用
  pointShadow: array<vec4f, ${POINT_SHADOW_MAX}>, // 深度 = x + y / 距离, 影子有多浓, 每米法线偏移
  skyShape: vec4f,         // 立着的面天光留几成（1 = 不管）, 朝敞的那边再偏多少, 反射按方向看不看得到天, 雨水只积在洼里
  wet: vec4f,              // 潮气 0..1, 雨停了洼里还存着几成水, 最近的那件薄料多深（米）, 未用
  haze: vec4f,             // 空气透视：最多几成（0 = 没有）, 从多远起, 1 / 多远, 从多高起往上变稀
  hazeTint: vec4f,         // 颜色的倍数, 1 / 往上多高稀到三成七
  hazeThin: vec4f,         // 红绿蓝各淡得多快, 未用
};
@group(0) @binding(0) var<uniform> frame: Frame;
/**
 * 描边的远近比例（外壳遍和合成遍共用）：视图深度 depth 处整幅画面高度对应 span = depth × 2 / proj[1][1] 米；
 * span 不超过参考视野时是 1（近处线宽不变），拉远之后乘 (参考 / span)^衰减指数——指数为 1 时线在世界里等宽，跟着物体一起变小
 */
fn outlineScale(depth: f32) -> f32 {
  if (frame.outlineFar.x <= 0.0) { return 1.0; }
  let span = max(depth, 1e-4) * 2.0 / frame.proj[1][1];
  return min(1.0, pow(frame.outlineFar.x / span, frame.outlineFar.y));
}
`;

export const SHADOW_BINDINGS = /* wgsl */ `
@group(0) @binding(1) var shadowMap: texture_depth_2d_array;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
@group(0) @binding(3) var envMap: texture_cube<f32>;
@group(0) @binding(4) var envSampler: sampler;
// 点光：这一帧生效的灯；分格（每格的条目 + 下标表，见 LIGHT_GRID）
@group(0) @binding(5) var<storage, read> pointLightData: array<PointLightData>;
@group(0) @binding(6) var<storage, read> lightGridData: array<u32>;
@group(0) @binding(7) var skylightTex: texture_3d<f32>;
/**
 * 天光（skylight.ts）：x = 环境光留几成（看得到多少天，朝敞的那边多一点）, yzw = 旁边晒着的地面反过来的光。
 * 往外、往上挪开一格再取：墙里、地底下的点算出来是 0，混进来墙根会凭空黑一圈。贴图外面当是开阔处
 */
fn skylightAt(p: vec3f, n: vec3f) -> vec4f {
  if (frame.skyLook.y <= 0.0) { return vec4f(1.0, 0.0, 0.0, 0.0); }
  let q = (p + n * 0.9 + vec3f(0.0, 0.75, 0.0) - frame.skyBox.xyz) / vec3f(frame.skyBox.w, frame.skyLook.x, frame.skyBox.w);
  let e = min(min(min(q.x, 1.0 - q.x), min(q.z, 1.0 - q.z)) * 8.0, min(q.y, 1.0 - q.y) * 12.0);
  let s = mix(vec4f(0.85, 0.7, 0.0, 0.0), textureSampleLevel(skylightTex, envSampler, clamp(q, vec3f(0.0), vec3f(1.0)), 0.0), saturate(e));
  let side = sqrt(max(1.0 - n.y * n.y, 0.0));
  let vis = saturate(s.x + (0.9 + frame.skyShape.y) * side * dot(n.xz, s.zw));
  let keep = mix(1.0, mix(frame.skyLook.z, 1.0, vis), frame.skyLook.y);
  // 地面在下面：越朝下的面收到得越多，立着的墙收一半，朝天的面还有对面墙上反过来的一点
  let up = saturate(frame.lightDir.y);
  return vec4f(keep, frame.skyBounce.rgb * frame.lightColor.rgb * (up * s.y * (0.55 - 0.45 * n.y) * frame.skyLook.y));
}
/**
 * 天光从顶上来（skylight.side < 1）：阴天头顶的云最亮、天边暗，立着的面、朝下的面收到的比半球色算出来的少。
 * 朝天的面不变——台阶的踏面亮、立面沉下去，形体才分得开
 */
fn skyTilt(n: vec3f) -> f32 {
  if (frame.skyShape.x == 1.0) { return 1.0; }
  return mix(1.0, frame.skyShape.x, saturate(1.0 - n.y));
}
/** 一个点落在哪张阴影图上 */
struct ShadowPick {
  uv: vec2f,
  depth: f32,
  layer: i32,   // 第几张；−1 = 哪张都不在（当作照得到）
  fade: f32,    // 离这张图的边还有多远：1 = 在里面，往 0 走 = 到边了，该往下一张混（最后一张总是 1）
};
/**
 * 选阴影图：从第 first 张起由细到粗，取第一张包住这个点的。点先沿法线 n 挪开那一张的偏移量（纹素越大挪得越多）。
 * 只有一张时（缺省）就是原来的那一次矩阵乘法和越界判断。
 */
fn shadowPick(worldPos: vec3f, n: vec3f, first: i32) -> ShadowPick {
  var out: ShadowPick;
  out.layer = -1;
  out.fade = 1.0;
  let count = i32(frame.cascadeInfo.x);
  for (var i = first; i < count; i++) {
    let sp = frame.cascadeMats[i] * vec4f(worldPos + n * frame.cascadeBias[i], 1.0);
    if (sp.x <= 0.0 || sp.x >= 1.0 || sp.y <= 0.0 || sp.y >= 1.0 || sp.z >= 1.0) { continue; }
    out.uv = sp.xy;
    out.depth = sp.z;
    out.layer = i;
    if (i + 1 < count && frame.cascadeInfo.y > 0.0) {
      let edge = min(min(sp.x, 1.0 - sp.x), min(sp.y, 1.0 - sp.y));
      out.fade = saturate(edge / frame.cascadeInfo.y);
    }
    break;
  }
  return out;
}
/** 头顶有多敞：1 = 雪和雨直接落得到，0 = 在屋檐底下、屋里。图外面（远处）一律当敞着 */
fn skyOpen(p: vec3f) -> f32 {
  if (frame.weather.z < 0.0) { return 1.0; }
  let sp = (frame.skyMat * vec4f(p, 1.0)).xyz;
  if (sp.x <= 0.01 || sp.x >= 0.99 || sp.y <= 0.01 || sp.y >= 0.99 || sp.z >= 1.0 || sp.z <= 0.0) { return 1.0; }
  let layer = i32(frame.weather.z);
  let r = frame.weather.w;
  var open = textureSampleCompareLevel(shadowMap, shadowSampler, sp.xy, layer, sp.z);
  open += textureSampleCompareLevel(shadowMap, shadowSampler, sp.xy + vec2f(r, r * 0.4), layer, sp.z);
  open += textureSampleCompareLevel(shadowMap, shadowSampler, sp.xy + vec2f(-r * 0.4, r), layer, sp.z);
  open += textureSampleCompareLevel(shadowMap, shadowSampler, sp.xy + vec2f(-r, -r * 0.4), layer, sp.z);
  open += textureSampleCompareLevel(shadowMap, shadowSampler, sp.xy + vec2f(r * 0.4, -r), layer, sp.z);
  return open * 0.2;
}
/** 这个位置所在的那一格照得到哪几盏灯：返回 (下标表里的起点, 盏数)。在格子外面 = 0 盏 */
fn lightCell(worldPos: vec3f) -> vec2u {
  let g = (worldPos.xz - frame.lightGrid.xy) * frame.lightGrid.zw;
  if (g.x < 0.0 || g.y < 0.0 || g.x >= frame.lightGridSize.x || g.y >= frame.lightGridSize.y) { return vec2u(0u); }
  let c = lightGridData[u32(g.y) * u32(frame.lightGridSize.x) + u32(g.x)];
  return vec2u(c >> ${LIGHT_CELL_COUNT_BITS}u, c & ${(1 << LIGHT_CELL_COUNT_BITS) - 1}u);
}
/** 收拢的灯（PointLight.focus，存在 color.w 的小数里）：窗函数之外再按平方反比往下掉，灯跟前一汪亮、几步外就暗。x = d² / r² */
fn lampFocus(w: f32, x: f32) -> f32 {
  return select(1.0, 1.0 / (1.0 + 125.0 * fract(w) * x), w > 0.0);
}
`;

/** 材质 uniform 的浮点数个数 */
export const MATERIAL_FLOATS = 44;

const MATERIAL_STRUCT = /* wgsl */ `
struct Material {
  baseColor: vec4f,
  color2: vec4f,     // 地面：第二色（晕染的另一头）；a = 边缘光倍数（缺省 1）
  params: vec4f,     // 裁剪阈值, 描边宽度系数, 不受光, 暗部提亮 lift（缺省 0）
  params2: vec4f,    // 地面：花纹缩放, 晕染强度, 干笔强度, 纸纹强度。PBR：粗糙度, 金属度, 非金属的反射率, 环境反射的倍数
  params3: vec4f,    // 法线贴图的强度（PBR 和开了法线贴图的卡通）, 贴图在世界里铺多密（每米几遍；pbr3 用）, 屏幕空间反射的量（0 = 不反射）, 卡通材质用不用法线贴图（1 = 用）
  params4: vec4f,    // PBR（都缺省 0 = 不算，画面和没有这几项时一样）：布料绒面的量, 绒面的粗糙度, 发丝高光的量, 发丝高光沿发丝挪多少
  params5: vec4f,    // PBR：发丝的方向怎么取（0 = 往下垂在表面上的那一份；1 = 贴图坐标 v 增大的方向，发片、发束按这个摆 uv）, 其余未用；细节纹理（表面的小起伏，着色器里现算）：哪一种（0 = 没有, 1 平纹, 2 斜纹, 3 皮纹, 4 毛孔）, 一个贴图坐标单位里铺几格, 强度
  params6: vec4f,    // PBR：皮肤透光的量（0 = 不算）, 按噪声分层的格子密度（每米几格；0 = 不分，pbr3 用）, 随风摆的量（0 = 不摆）, 细碎抖动的量
  params7: vec4f,    // pbr3（都缺省 0 = 不算）：贴脸看的第三层纹理铺几倍密、多强, 青苔多少, 往下挂的水渍多深。pbr（缺省 0 = 不算）：自发光当中亮、边上暗的量, 自发光乘几成顶点色, 一片亮一片暗几成, 每米几片
  params8: vec4f,    // pbr3：青苔的颜色（线性）, 青苔一片多大（每米几格）
  params9: vec4f,    // pbr3（缺省 0 = 不算）：石面自己的高低有多少（米）, 每米几个起伏, 潮气往洼里聚几成, 立面整张投（1 = 是）。薄料（sheer）：斜着看变密几成, 迎光透过来几成, 影子几成浓, 未用
};
@group(1) @binding(0) var<uniform> material: Material;
@group(1) @binding(1) var baseTex: texture_2d<f32>;
@group(1) @binding(2) var baseSampler: sampler;
@group(1) @binding(3) var normalTex: texture_2d<f32>;
@group(1) @binding(4) var ormTex: texture_2d<f32>;
/** 法线贴图取出来的颜色 → 切线空间的法线。只存了 xy 的（BC5，texgpu.ts）蓝通道是零，z 由单位长补回来；三个通道都有的原样 */
fn tangentNormal(s: vec4f) -> vec3f {
  let n = s.xyz * 2.0 - 1.0;
  return select(n, vec3f(n.xy, sqrt(saturate(1.0 - dot(n.xy, n.xy)))), s.z == 0.0);
}
`;

/** splat（多层地形）的参数：几个数。见 mesh.ts 的 SplatOptions */
export const SPLAT_FLOATS = 28;
/** 一块地形最多几种料 */
export const SPLAT_LAYERS = 8;

/**
 * splat 的绑定（代替 baseTex / normalTex / ormTex 那几张）：两个贴图数组（每层一种料）+ 三张控制图（铺满整块地）。
 *   splatAlbedo   rgb 底色（sRGB）, a 高度（0..1；料和料交界处高的压住低的）
 *   splatSurface  rg 法线 xy, b 粗糙度, a 遮蔽
 *   controlA / B  第 0–3 / 4–7 种料的量
 *   controlC      r 积水（0.5 = 正好漫到石头缝，1 = 全淹）, g 湿, b 深浅（0.5 = 不变）, a 雪
 */
const SPLAT_STRUCT = /* wgsl */ `
struct Splat {
  rect: vec4f,      // 控制图盖住的地：最小角 x、z，1 / 宽、1 / 深
  scale: array<vec4f, 2>,   // 每种料每米铺几遍
  tint: array<vec4f, 2>,    // 每种料的明暗倍数
  misc: vec4f,      // 陡坡用第几种料（< 0 = 没有）, 陡坡从法线 y 多少开始, 交界的软硬（米数似的小数：越小越硬）, 大尺度深浅的量
  misc2: vec4f,     // 交界处噪声咬得多碎, 水洼的颜色压暗多少, 未用, 未用
};
@group(1) @binding(0) var<uniform> material: Material;
@group(1) @binding(1) var splatAlbedo: texture_2d_array<f32>;
@group(1) @binding(2) var baseSampler: sampler;
@group(1) @binding(3) var splatSurface: texture_2d_array<f32>;
@group(1) @binding(4) var controlA: texture_2d<f32>;
@group(1) @binding(5) var controlB: texture_2d<f32>;
@group(1) @binding(6) var controlC: texture_2d<f32>;
@group(1) @binding(7) var<uniform> splat: Splat;
@group(1) @binding(8) var controlSampler: sampler;
`;

/** 平涂色（剪影、残影）打包时 rgb 的量程：线性颜色 0..4，开方后各占 8 位 */
export const FLAT_COLOR_RANGE = 4;
/** 剪影：角色要比遮挡物靠后多少米才算被挡 */
export const SILHOUETTE_MARGIN = 0.18;
/** 剪影网点的周期（1080p 下的像素数） */
export const SILHOUETTE_PERIOD = 5;

/** 实例自带的溶解边缘色、受击闪色的量程（线性，可以带 HDR） */
export const FX_COLOR_RANGE = 8;

/** 每实例数据的浮点数个数（128 字节） */
export const INSTANCE_FLOATS = 32;

const INSTANCE_STRUCT = /* wgsl */ `
struct Instance {
  world: mat4x4f,
  tint: vec4f,       // rgb 染色（相乘）
  outline: vec4f,    // rgb 描边色, a 线宽系数
  fx: vec4f,         // 白闪, 溶解进度, 淡出(1 = 不透明), 物体 id (0..1)
  misc: vec4u,       // 关节矩阵起始下标, 标志位(1 = 外壳描边, 2 = 边缘光, 4 / 8 见边缘检测, 16 = 不印投影贴花), 平涂色（剪影 / 残影：打包的 rgba，见 flat.ts）, 这个实例自己的溶解边缘色（低 16 位）和受击闪色（高 16 位），见 fxColor；0 = 用全局的
};
/** 实例自带的特效颜色：最高位 1 = 有，下面 rgb 各 5 位、开方编码、量程 0…${FX_COLOR_RANGE}（flat.ts 的 packFxColor）；没有就用 base */
fn fxColor(bits: u32, base: vec3f) -> vec3f {
  if ((bits & 0x8000u) == 0u) { return base; }
  let c = vec3f(f32(bits & 31u), f32((bits >> 5u) & 31u), f32((bits >> 10u) & 31u)) / 31.0;
  return c * c * ${FX_COLOR_RANGE}.0;
}
@group(2) @binding(0) var<storage, read> instances: array<Instance>;
@group(2) @binding(1) var<storage, read> visibleSlots: array<u32>;
`;

const SKIN_BINDINGS = /* wgsl */ `
@group(3) @binding(0) var<storage, read> jointMats: array<mat4x4f>;
`;

/** 雪的底色乘几：r.weather.snowTone；低于 1 时一块深一块浅（踩过、化过、落了灰） */
const SNOW_TONE = (p: string): string => `(frame.fxInfo.y * mix(1.0, 0.5 + 0.75 * vnoise2(${p} * 0.37 + 4.0) + 0.3 * vnoise2(${p} * 2.3), 1.0 - frame.fxInfo.y))`;

export const NOISE = /* wgsl */ `
fn hash21(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
fn hash31(p: vec3f) -> f32 {
  var p3 = fract(p * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
fn vnoise2(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2f(1.0, 0.0)), u.x),
             mix(hash21(i + vec2f(0.0, 1.0)), hash21(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn vnoise3(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = mix(mix(hash31(i), hash31(i + vec3f(1.0, 0.0, 0.0)), u.x),
              mix(hash31(i + vec3f(0.0, 1.0, 0.0)), hash31(i + vec3f(1.0, 1.0, 0.0)), u.x), u.y);
  let b = mix(mix(hash31(i + vec3f(0.0, 0.0, 1.0)), hash31(i + vec3f(1.0, 0.0, 1.0)), u.x),
              mix(hash31(i + vec3f(0.0, 1.0, 1.0)), hash31(i + vec3f(1.0, 1.0, 1.0)), u.x), u.y);
  return mix(a, b, u.z);
}
/** 值噪声连同它的坡度：x = 值（和 vnoise3 一样）, yzw = 对 p 的导数 */
fn vnoise3d(p: vec3f) -> vec4f {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = hash31(i);
  let b = hash31(i + vec3f(1.0, 0.0, 0.0));
  let c = hash31(i + vec3f(0.0, 1.0, 0.0));
  let d = hash31(i + vec3f(1.0, 1.0, 0.0));
  let e = hash31(i + vec3f(0.0, 0.0, 1.0));
  let g = hash31(i + vec3f(1.0, 0.0, 1.0));
  let h = hash31(i + vec3f(0.0, 1.0, 1.0));
  let k = hash31(i + vec3f(1.0, 1.0, 1.0));
  let y0 = mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  let y1 = mix(mix(e, g, u.x), mix(h, k, u.x), u.y);
  let gx = mix(mix(b - a, d - c, u.y), mix(g - e, k - h, u.y), u.z);
  let gy = mix(mix(c - a, d - b, u.x), mix(h - e, k - g, u.x), u.z);
  return vec4f(mix(y0, y1, u.z), du * vec3f(gx, gy, y1 - y0));
}
fn fbm2(p: vec2f) -> f32 {
  var a = 0.5;
  var s = 0.0;
  var q = p;
  for (var i = 0; i < 4; i++) {
    s += a * vnoise2(q);
    q = mat2x2f(1.6, 1.2, -1.2, 1.6) * q;
    a *= 0.5;
  }
  return s / 0.9375;
}
/** 屏幕空间抖动（interleaved gradient noise），0..1 */
fn ign(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}
`;

export const FOG = /* wgsl */ `
fn fogAmount(worldPos: vec3f) -> f32 {
  let d = distance(worldPos, frame.cameraPos.xyz);
  let fd = smoothstep(frame.fogParams.x, frame.fogParams.y, d);
  var top = frame.fogParams.w;
  var near = 1.0;
  if (frame.wind.w > 0.0) {
    // 贴地的薄雾：离镜头 wind.w 米才到最浓（脚边是清的），上沿一团团地起伏、慢慢漂
    let t = frame.cameraPos.w;
    top += (top - frame.fogParams.z) * 0.22 * (sin(worldPos.x * 0.023 + worldPos.z * 0.011 + t * 0.05) + sin(worldPos.z * 0.031 - worldPos.x * 0.013 - t * 0.037));
    near = smoothstep(frame.wind.w * 0.08, frame.wind.w, d) * frame.cascadeInfo.z;
  }
  let fh = (1.0 - smoothstep(frame.fogParams.z, max(top, frame.fogParams.z + 1e-3), worldPos.y)) * near;
  return (1.0 - (1.0 - fd) * (1.0 - fh)) * frame.fogColor.w;
}
`;

/**
 * 空气透视（renderer.haze）：几公里外的山一层淡过一层、一层蓝过一层，最后化进它背后那一片天里——颜色就取环境贴图在那个方向的天边，
 * 朝着太阳是暖的、背着是冷的，换钟点、换天气跟着变。空气往上变稀：山脚化掉了，山尖还清楚。沿视线的浓度是现成的积分，不用一步步走
 */
export const HAZE = /* wgsl */ `
/** 这个方向上，空气厚到看不透时是什么颜色 */
fn hazeAir(dir: vec3f) -> vec3f {
  let d = normalize(vec3f(dir.x, max(dir.y, 0.05), dir.z));
  return min(textureSampleLevel(envMap, envSampler, d, max(frame.lightInfo.y - 6.0, 0.0)).rgb, vec3f(4.0)) * frame.hazeTint.rgb;
}
/** 从镜头到 p，三种颜色各透过来几成 */
fn hazeKeep(p: vec3f) -> vec3f {
  let a = max(frame.cameraPos.y - frame.haze.w, 0.0) * frame.hazeTint.w;
  let b = max(p.y - frame.haze.w, 0.0) * frame.hazeTint.w;
  let e = b - a;
  let dense = select((exp(-a) - exp(-b)) / select(e, 1.0, abs(e) < 1e-3), exp(-0.5 * (a + b)), abs(e) < 1e-3);
  let far = max(distance(p, frame.cameraPos.xyz) - frame.haze.y, 0.0) * frame.haze.z;
  // 开头一段走平方：从起点往外是慢慢淡起来的，近处的墙上看不见一道界线
  let od = far * far / (far + 0.25) * dense;
  return mix(vec3f(1.0), exp(-od * frame.hazeThin.rgb), frame.haze.x);
}
fn hazed(c: vec3f, p: vec3f) -> vec3f {
  if (frame.haze.x <= 0.0 || frame.lightInfo.y < 0.5) { return c; }
  let k = hazeKeep(p);
  if (k.b > 0.998) { return c; }
  return c * k + hazeAir(normalize(p - frame.cameraPos.xyz)) * (vec3f(1.0) - k);
}
`;

const SWAY = /* wgsl */ `
/**
 * 随风摆（材质的 sway > 0 才动）：顶点离自己模型的地面越高摆得越多（草根、树根不动）。
 * 一阵一阵的风顺着风向扫过去，再加一点各摆各的细抖；走在草里的人（frame.pusher）把身边两米五以下的往外压倒。
 */
fn swayPos(world: vec4f, local: vec3f, uv: vec2f) -> vec4f {
  let amt = abs(material.params6.z);
  if (amt <= 0.0) { return world; }
  let t = frame.cameraPos.w;
  // 离根多高：缺省看模型自己的 y；sway 记成负数的（swayBy = 'v'）看贴图坐标——v = 1 是根，往上每 0.1 算 6 厘米（世界坐标直接摆好的草片用）
  let h = select(max(local.y, 0.0), saturate(1.0 - uv.y) * 0.6, material.params6.z < 0.0);
  let dir = frame.wind.xy;
  let st = frame.wind.z;
  let gust = vnoise2(world.xz * 0.045 - dir * (t * 0.9));
  let wave = sin(dot(world.xz, dir) * 0.35 - t * 1.7 + gust * 6.0) * 0.5 + 0.5;
  let bend = (0.2 + 0.8 * gust * wave) * st * amt;
  let fl = material.params6.w * st;
  let jit = vec2f(sin(t * 5.3 + world.x * 3.1 + world.z * 1.7), sin(t * 4.1 + world.z * 2.9 - world.x * 1.3)) * fl;
  var off = (dir * bend + jit) * h;
  var drop = dot(off, off) * 0.5 / max(h, 0.05);
  let pr = frame.pusher.w;
  if (pr > 0.0 && h < 2.5) {
    let d = world.xz - frame.pusher.xz;
    let dist = length(d);
    let k = (1.0 - smoothstep(pr * 0.3, pr, dist)) * (1.0 - smoothstep(0.6, 1.6, abs(world.y - h - frame.pusher.y))) * (1.0 - smoothstep(1.5, 2.5, h));
    off += d / max(dist, 0.05) * (k * h * 0.9);
    drop += k * h * 0.55;
  }
  // 踩过的地方：草伏在地上，过一阵才起来（r.trample）
  if (h < 2.5) {
    for (var i = 0; i < 12; i++) {
      let tr = frame.trample[i];
      if (tr.w <= 0.0) { break; }
      let d = world.xz - tr.xz;
      let dist = length(d);
      let k = tr.w * (1.0 - smoothstep(0.35, 0.95, dist)) * (1.0 - smoothstep(0.6, 1.6, abs(world.y - h - tr.y)));
      off += d / max(dist, 0.05) * (k * h * 0.5);
      drop += k * h * 0.7;
    }
  }
  return vec4f(world.x + off.x, world.y - min(drop, h * 0.8), world.z + off.y, world.w);
}
`;

/**
 * 顶点怎么存（meshpack.ts）：full = 每样都是 32 位浮点；compact = 创建选项 compactVertices 的那种；
 * slim = 紧凑时阴影遍、描边遍的精简顶点，只有位置和描边法线（别的按缺省值补）。着色器后头都用同一个 VertexIn，差别只在入口拆包的那一步
 */
export type VertexForm = 'full' | 'compact' | 'slim';
const vsHead = (form: VertexForm): string => (form === 'full' ? 'fn vs(in: VertexIn) -> VsOut {' : 'fn vs(raw: VertexRaw) -> VsOut {\n  let in = unpackVertex(raw);');
function vertexIn(skinned: boolean, form: VertexForm = 'full'): string {
  const at = (n: number): string => (form === 'full' ? `@location(${n}) ` : '');
  const skin = (own: boolean): string => (skinned ? `${own ? '@location(5) ' : ''}joints: vec4u,\n  ${own ? '@location(6) ' : ''}weights: vec4f,` : '');
  return /* wgsl */ `
struct VertexIn {
  ${form === 'full' ? '@builtin(instance_index) ' : ''}instanceIndex: u32,
  ${at(0)}position: vec3f,
  ${at(1)}normal: vec3f,
  ${at(2)}outlineNormal: vec3f,
  ${at(3)}color: vec4f,
  ${at(4)}uvAo: vec3f,
  ${skin(form === 'full')}
};
${
  form === 'full'
    ? ''
    : `struct VertexRaw {
  @builtin(instance_index) instanceIndex: u32,
  @location(0) position: vec3f,
  ${form === 'slim' ? '' : '@location(1) normalAo: vec4f,\n  @location(3) color: vec4f,\n  @location(4) uv: vec2f,'}
  @location(2) outline: vec2f,
  ${skin(true)}
};
/** 八面体展开的单位向量（meshpack.ts 的 oct） */
fn octDecode(e: vec2f) -> vec3f {
  var n = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0);
  n.y += select(t, -t, n.y >= 0.0);
  return normalize(n);
}
fn unpackVertex(raw: VertexRaw) -> VertexIn {
  var v: VertexIn;
  v.instanceIndex = raw.instanceIndex;
  v.position = raw.position;
  v.outlineNormal = octDecode(raw.outline);
  ${form === 'slim' ? 'v.normal = v.outlineNormal;\n  v.color = vec4f(1.0);\n  v.uvAo = vec3f(0.0, 0.0, 1.0);' : 'v.normal = octDecode(raw.normalAo.xy);\n  v.color = raw.color;\n  v.uvAo = vec3f(raw.uv, raw.normalAo.z * 2.0);'}
  ${skinned ? 'v.joints = raw.joints;\n  v.weights = raw.weights;' : ''}
  return v;
}`
}

fn modelMatrix(in: VertexIn, slot: u32) -> mat4x4f {
  ${
    skinned
      ? `let base = instances[slot].misc.x;
  let skin = jointMats[base + in.joints.x] * in.weights.x
           + jointMats[base + in.joints.y] * in.weights.y
           + jointMats[base + in.joints.z] * in.weights.z
           + jointMats[base + in.joints.w] * in.weights.w;
  return instances[slot].world * skin;`
      : 'return instances[slot].world;'
  }
}

/** 用伴随矩阵变换法线：非均匀缩放也正确 */
fn transformNormal(m: mat4x4f, n: vec3f) -> vec3f {
  let c0 = m[0].xyz;
  let c1 = m[1].xyz;
  let c2 = m[2].xyz;
  let r = cross(c1, c2) * n.x + cross(c2, c0) * n.y + cross(c0, c1) * n.z;
  return normalize(r * sign(dot(c0, cross(c1, c2))));
}
`;
}

/** 溶解和淡出共用的覆盖率计算。返回 (alpha, 溶解边缘发光量) */
const COVERAGE = /* wgsl */ `
fn dissolveField(localPos: vec3f, slot: u32) -> f32 {
  let p = localPos * frame.outline.w + vec3f(f32(slot % 61u) * 1.37);
  return vnoise3(p) * 0.6 + vnoise3(p * 2.3 + 7.1) * 0.4;
}
fn coverage(localPos: vec3f, slot: u32, fragPos: vec2f) -> vec2f {
  let fx = instances[slot].fx;
  var alpha = 1.0;
  var glow = 0.0;
  if (fx.y > 0.0) {
    let d = dissolveField(localPos, slot) - mix(0.12, 0.9, fx.y);
    alpha = saturate(d * 60.0 + 0.5);
    glow = 1.0 - smoothstep(0.0, frame.dissolveColor.w, d);
  }
  if (fx.z < 1.0) {
    // 4×MSAA 的 alpha-to-coverage 只有 5 档，加屏幕抖动补出更多层次
    alpha *= saturate(fx.z + (ign(fragPos + frame.fxInfo.z) - 0.5) * 0.25);
  }
  return vec2f(alpha, glow);
}
`;

const GROUND_FN = /* wgsl */ `
/**
 * 宣纸水墨地面花纹。返回 (晕染档位 0..1, 干笔 0..1, 纸纹 -0.5..0.5)。px = 一个像素对应的 uv 跨度。
 * k = 材质里三样的强度（晕染, 干笔, 纸纹）：强度为 0 的那一路不算（结果反正要乘 0）——地面铺满整个画面，
 * 这三路加起来是十一次值噪声；只开一两样的材质（海边的沙地只要晕染和细颗粒）省掉一大半。远到淡没了的也不算
 */
fn groundTone(uv: vec2f, px: f32, k: vec3f) -> vec3f {
  var tone = 0.0;
  var dry = 0.0;
  var grain = 0.0;
  if (k.x != 0.0) {
    // 大块晕染：低频噪声切成三档，档与档之间留一条软边，像水渍
    let wash = fbm2(uv * 0.11 + vec2f(3.1, 7.7));
    tone = 0.5 * smoothstep(0.40, 0.47, wash) + 0.5 * smoothstep(0.55, 0.62, wash);
  }
  if (k.y != 0.0) {
    // 干笔：朝一个方向拉长的噪声，只在局部出现
    let ruv = mat2x2f(0.94, 0.34, -0.34, 0.94) * uv;
    let fadeA = saturate(1.0 - px * 7.0 * 1.2);
    let fadeB = saturate(1.0 - px * 19.0 * 1.2);
    var streak = 0.0;
    if (fadeA > 0.0) { streak += vnoise2(vec2f(ruv.x * 0.45, ruv.y * 7.0)) * 0.6 * fadeA; }
    if (fadeB > 0.0) { streak += vnoise2(vec2f(ruv.x * 1.3 + 5.0, ruv.y * 19.0)) * 0.4 * fadeB; }
    // 两层都淡没了（远处）：干笔是 0，那一片在哪也不用算了
    if (streak > 0.5) { dry = smoothstep(0.5, 0.8, streak) * smoothstep(0.42, 0.7, fbm2(uv * 0.21 + vec2f(11.0, 2.0))); }
  }
  // 纸纤维：高频细颗粒，远了就淡掉免得闪
  let grainFade = saturate(1.0 - px * 31.0 * 1.2);
  if (k.z != 0.0 && grainFade > 0.0) { grain = (vnoise2(uv * 31.0) - 0.5) * grainFade; }
  return vec3f(tone, dry, grain);
}
fn groundAlbedo(base: vec3f, worldPos: vec3f, n: vec3f, px: f32) -> vec3f {
  let s = material.params2.x;
  var w = pow(abs(n), vec3f(4.0));
  w = w / (w.x + w.y + w.z);
  var t = vec3f(0.0);
  let k = material.params2.yzw;
  if (w.y > 0.01) { t += w.y * groundTone(worldPos.xz * s, px * s, k); }
  if (w.x > 0.01) { t += w.x * groundTone(worldPos.zy * s, px * s, k); }
  if (w.z > 0.01) { t += w.z * groundTone(worldPos.xy * s, px * s, k); }
  var c = mix(base, base * material.color2.rgb / max(material.baseColor.rgb, vec3f(0.001)), t.x * material.params2.y);
  c *= 1.0 - t.y * material.params2.z;
  c *= 1.0 + t.z * material.params2.w;
  return c;
}
`;

export const LIGHTING = /* wgsl */ `
/** 在选好的那张阴影图上取 PCF：照得到的比例 0…1 */
fn shadowTaps(sp: ShadowPick) -> f32 {
  let t = frame.shadowParams.x;
  // 取几次：hurtColor.w = 核的半径（1 = 3 × 3，缺省；0 = 只取一次，靠硬件的 2 × 2 比较出软边——手机的低档）
  let r = i32(frame.hurtColor.w);
  var sum = 0.0;
  for (var y = -r; y <= r; y++) {
    for (var x = -r; x <= r; x++) {
      sum += textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv + vec2f(f32(x), f32(y)) * t, sp.layer, sp.depth);
    }
  }
  let side = f32(2 * r + 1);
  return sum / (side * side);
}
fn shadowVisibility(worldPos: vec3f, n: vec3f) -> f32 {
  if (frame.ambientGround.w < 0.5) { return 1.0; }
  let sp = shadowPick(worldPos, n, 0);
  if (sp.layer < 0) { return 1.0; }
  var v = shadowTaps(sp);
  // 级联：到了这张图的边上，往下一张混（只有一张时 fade 总是 1，不进来）
  if (sp.fade < 1.0) {
    let next = shadowPick(worldPos, n, sp.layer + 1);
    if (next.layer >= 0) { v = mix(shadowTaps(next), v, sp.fade); }
  }
  // PCF 的灰阶再收紧，得到干净但不锯齿的卡通影子边
  let s = frame.ramp.w;
  return smoothstep(0.5 - s, 0.5 + s, v);
}

struct Shade {
  color: vec3f,
  lit: f32,
};

/** 卡通明暗：暗 / 中 / 亮三档，档间软边；半球环境光；阴影把受光压回暗档 */
fn toonShade(albedo: vec3f, n: vec3f, worldPos: vec3f, ao: f32, ndlWidth: f32, brush: f32) -> Shade {
  let ndl = dot(n, frame.lightDir.xyz) + brush * frame.shadowParams.z;
  let vis = shadowVisibility(worldPos, n);
  let soft = max(frame.ramp.z, ndlWidth);
  let s1 = smoothstep(frame.ramp.x - soft, frame.ramp.x + soft, ndl) * vis;
  let s2 = smoothstep(frame.ramp.y - soft, frame.ramp.y + soft, ndl) * vis;
  let mid = frame.lightColor.w;
  let ramp = mid * s1 + (1.0 - mid) * s2;
  let hemi = mix(frame.ambientGround.rgb, frame.ambientSky.rgb, n.y * 0.5 + 0.5);
  var c = albedo * (hemi + frame.lightColor.rgb * ramp);
  c *= mix(1.0, ao, frame.ambientSky.w);
  var out: Shade;
  out.color = c;
  out.lit = s1;
  return out;
}

/** 点光投影（pointshadow.ts）：第 盏 × 6 + 面 层。没开时是 1 × 1 的一层，不会去取 */
@group(0) @binding(8) var pointShadowMap: texture_depth_2d_array;
/** 软影的圆盘转多少（0..1）：片元入口按屏幕位置设一次，不设就是 0 */
var<private> lightJitter: f32 = 0.0;
/** 从灯往外的方向 q 上取一次：落在哪一面、哪个 uv，比深度 */
fn pointShadowTap(slot: u32, q: vec3f) -> f32 {
  let a = abs(q);
  var m = a.x;
  var face = 0u;
  var ru = vec2f(q.z, q.y);
  if (a.x >= a.y && a.x >= a.z) {
    if (q.x < 0.0) { face = 1u; ru.x = -q.z; }
  } else if (a.y >= a.z) {
    m = a.y;
    face = select(3u, 2u, q.y > 0.0);
    ru = vec2f(select(-q.x, q.x, q.y > 0.0), q.z);
  } else {
    m = a.z;
    face = select(5u, 4u, q.z > 0.0);
    ru = vec2f(select(q.x, -q.x, q.z > 0.0), q.y);
  }
  let s = frame.pointShadow[slot];
  let uv = ru / (m * frame.pointShadowInfo.x) * vec2f(0.5, -0.5) + 0.5;
  return textureSampleCompareLevel(pointShadowMap, shadowSampler, uv, i32(slot * 6u + face), s.x + s.y / max(m, 1e-3));
}
/**
 * 这盏灯照不照得到 p：1 = 照得到。shadow 是灯的 color.w（第几盏，从 1 起），d 是从 p 指向灯的向量。
 * 圆盘的半径按到灯的距离放大：离得越远影子越虚
 */
fn pointShadow(shadow: f32, d: vec3f, n: vec3f) -> f32 {
  let slot = u32(shadow - 0.5);
  let s = frame.pointShadow[slot];
  let dist = length(d);
  let q = n * (dist * s.w * (1.0 - 0.75 * saturate(dot(n, d) / max(dist, 1e-4)))) - d;
  let soft = frame.pointShadowInfo.y * dist;
  let dir = q / max(dist, 1e-4);
  let t = normalize(cross(dir, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(dir.y) > 0.9)));
  let b = cross(dir, t);
  let count = max(i32(frame.pointShadowInfo.z), 1);
  var sum = 0.0;
  for (var i = 0; i < count; i++) {
    let fi = f32(i) + 0.5;
    let th = fi * 2.3999632 + lightJitter * 6.2831853;
    let r = sqrt(fi / f32(count)) * soft;
    sum += pointShadowTap(slot, q + t * (cos(th) * r) + b * (sin(th) * r));
  }
  return mix(1.0, sum / f32(count), s.z);
}

/**
 * 点光的总和（还没乘底色）。登记了投影的灯（color.w > 0）乘上影子。
 * 衰减是窗函数 (1 − (d/r)²)²：到半径处正好为 0，贴近光源也不发散。
 * 朝向项切成一档软边：角色朝火的一面整片提亮、背面不亮，地面上是一圈柔和的光晕，不出硬环。
 */
fn pointLights(n: vec3f, worldPos: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  // 只算照得到这一格的灯（照不到的灯本来也是加 0，结果不变）；按下标从小到大
  let cell = lightCell(worldPos);
  for (var j = 0u; j < cell.y; j++) {
    let l = pointLightData[lightGridData[cell.x + j]];
    let d = l.posRadius.xyz - worldPos;
    let d2 = dot(d, d);
    let k = saturate(1.0 - d2 / (l.posRadius.w * l.posRadius.w));
    let ndl = dot(n, d) * inverseSqrt(max(d2, 1e-6));
    var vis = 1.0;
    if (l.color.w > 0.5 && k > 0.0 && ndl > -0.05) { vis = pointShadow(l.color.w, d, n); }
    sum += l.color.rgb * (k * k * lampFocus(l.color.w, 1.0 - k) * smoothstep(-0.05, 0.3, ndl)) * vis;
  }
  return sum;
}

// ───────── PBR（kind = pbr 的主遍用）─────────

fn dappleNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let h = vec4f(0.0, 1.0, 57.0, 58.0) + i.x + i.y * 57.0;
  let r = fract(sin(h * 0.12731 + 4.1) * 4371.853);
  return mix(mix(r.x, r.y, u.x), mix(r.z, r.w, u.x), u.y);
}
/** 林下的光斑：大处一片一片（树冠的缝），片里是一颗颗圆的碎光；沿着光的方向投，叶子动它就跟着晃。远处的收成均匀的一点亮 */
fn dapple(pos: vec3f) -> f32 {
  let l = frame.lightDir.xyz;
  let t = frame.cameraPos.w;
  var p = pos.xz - l.xz / max(l.y, 0.25) * pos.y;
  p += vec2f(sin(t * 0.8 + p.y * 0.35), cos(t * 0.63 + p.x * 0.4)) * 0.05 * (1.0 + frame.wind.z);
  let gap = smoothstep(0.42, 0.68, dappleNoise(p * 0.21 + 3.7) * 0.65 + dappleNoise(p * 0.57) * 0.35);
  let spot = smoothstep(0.5, 0.7, dappleNoise(p * 2.1) * 0.62 + dappleNoise(p * 4.7 + 9.1) * 0.38);
  let far = smoothstep(22.0, 70.0, distance(pos, frame.cameraPos.xyz));
  return gap * mix(spot, 0.3, far);
}

/** 云影：几百米一团，边是虚的，沿着光的方向投下来 */
fn cloudShade(pos: vec3f) -> f32 {
  let l = frame.lightDir.xyz;
  let p = (pos.xz - l.xz / max(l.y, 0.25) * pos.y) * 0.0044 + frame.wind.xy * frame.cameraPos.w * 0.012;
  return smoothstep(0.42, 0.6, dappleNoise(p + 40.0) * 0.7 + dappleNoise(p * 2.7 + 11.0) * 0.3);
}
/** 柔和的影子：12 个点（shadow.softTaps = 4 时 4 个）的圆盘采样，每个像素把圆盘转一个角度（转角来自屏幕噪声），半径 frame.env.w 个纹素 */
fn shadowSoft(worldPos: vec3f, n: vec3f, fragPos: vec2f) -> f32 {
  if (frame.ambientGround.w < 0.5) { return 1.0; }
  let sp = shadowPick(worldPos, n, 0);
  if (sp.layer < 0) { return 1.0; }
  var v = shadowDisk(sp, fragPos);
  // 级联：到了这张图的边上，往下一张混（只有一张时 fade 总是 1，不进来）
  if (sp.fade < 1.0) {
    let next = shadowPick(worldPos, n, sp.layer + 1);
    if (next.layer >= 0) { v = mix(shadowDisk(next, fragPos), v, sp.fade); }
  }
  if (frame.cascadeInfo.w > 0.0) { v = max(v, dapple(worldPos) * frame.cascadeInfo.w); }
  if (frame.hazeThin.w > 0.0) { v *= 1.0 - frame.hazeThin.w * cloudShade(worldPos); }
  return v;
}
/** 在选好的那张阴影图上取圆盘的 12 个点；省的那一档取 4 个，排布一样，角度先算好（循环里不算三角函数） */
fn shadowDisk(sp: ShadowPick, fragPos: vec2f) -> f32 {
  let r = frame.shadowParams.x * frame.env.w * frame.cascadeSoft[sp.layer];
  let a = ign(fragPos + frame.fxInfo.z) * 6.2831853;
  let rot = vec2f(cos(a), sin(a));
  var sum = 0.0;
  if (frame.ambientGround.w > 1.5) {
    let ax = rot * r;
    let ay = vec2f(-rot.y, rot.x) * r;
    sum += textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv + ax * 0.12812 + ay * 0.32952, sp.layer, sp.depth);
    sum += textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv + ax * -0.54917 + ay * -0.27096, sp.layer, sp.depth);
    sum += textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv + ax * 0.75906 + ay * -0.22097, sp.layer, sp.depth);
    sum += textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv + ax * -0.48565 + ay * 0.79947, sp.layer, sp.depth);
    return sum * 0.25;
  }
  for (var i = 0; i < 12; i++) {
    // 向日葵排布：半径按 sqrt 走，角度按黄金角走
    let fi = f32(i) + 0.5;
    let rad = sqrt(fi / 12.0);
    let th = fi * 2.3999632;
    let o = vec2f(cos(th), sin(th)) * rad;
    let q = vec2f(o.x * rot.x - o.y * rot.y, o.x * rot.y + o.y * rot.x) * r;
    sum += textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv + q, sp.layer, sp.depth);
  }
  return sum / 12.0;
}

/** GGX 高光加兰伯特漫反射，已经乘了 N·L；返回的还没乘光的颜色。edge = 掠射角的反射率收到几成 */
fn pbrLobe(n: vec3f, v: vec3f, l: vec3f, rough: f32, f0: vec3f, diffuse: vec3f, edge: f32) -> vec3f {
  let nl = saturate(dot(n, l));
  if (nl <= 0.0) { return vec3f(0.0); }
  let h = normalize(v + l);
  let nv = max(dot(n, v), 1e-4);
  let nh = saturate(dot(n, h));
  let vh = saturate(dot(v, h));
  let a = rough * rough;
  let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  let ndf = a2 / (3.14159265 * d * d);
  // Smith 可见性（相关高度的近似式）
  let vis = 0.5 / max(nl * (nv * (1.0 - a) + a) + nv * (nl * (1.0 - a) + a), 1e-4);
  // 掠射角的反射率：反射率给到 0.02 以下的（泥土、草、干叶子）按比例收掉，和环境反射一个算法——不然朝着低日头看，草坡白成一片
  let f90 = saturate(50.0 * max(f0.r, max(f0.g, f0.b))) * edge;
  let fr = f0 + max(vec3f(f90) - f0, vec3f(0.0)) * pow(1.0 - vh, 5.0);
  // 高光夹一个上限：很光滑的面上一个像素的高光能到几千，泛光和抗锯齿都受不了
  let spec = min(fr * (ndf * vis), vec3f(24.0));
  // 这个引擎里光的颜色是"照在白色漫反射面上的亮度"（已经含了 π），所以漫反射不除 π，高光乘 π
  return (diffuse * (vec3f(1.0) - fr) + spec * 3.14159265) * nl;
}
fn pbrDirect(n: vec3f, v: vec3f, l: vec3f, rough: f32, f0: vec3f, diffuse: vec3f) -> vec3f {
  return pbrLobe(n, v, l, rough, f0, diffuse, 1.0);
}

/**
 * 细节纹理：表面在贴图分辨率以下的小起伏（布的经纬、皮的纹、皮肤的毛孔），按贴图坐标现算一个 0..1 的高度，
 * 片元里用它的屏幕导数把法线掰一掰、凹处压暗一点。都是连续的函数（格子边上不跳），离远了由调用处淡出。
 *   1 平纹：经、纬各是一排圆棱，一上一下交替     2 斜纹：三上一下错位，出斜的棱
 *   3 皮纹：不规则的小块，块与块之间是沟           4 毛孔：更浅的小块，掺一点噪声
 */
fn detailHash2(p: vec2f) -> vec2f {
  let q = vec2f(dot(p, vec2f(127.1, 311.7)), dot(p, vec2f(269.5, 183.3)));
  return fract(sin(q) * 43758.5453);
}
fn detailCells(p: vec2f) -> f32 {
  // 到最近两个格点的距离之差：格子中间大、交界处是 0
  let c = floor(p);
  let f = p - c;
  var d1 = 8.0;
  var d2 = 8.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let g = vec2f(f32(x), f32(y));
      let r = g + detailHash2(c + g) - f;
      let d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
  }
  return sqrt(d2) - sqrt(d1);
}
fn detailHeight(p: vec2f, kind: f32) -> f32 {
  let pi = 3.14159265;
  if (kind < 2.5) {
    let su = sin(pi * p.x);
    let sv = sin(pi * p.y);
    let period = select(1.0, 1.5, kind > 1.5);
    let warp = su * su * (0.5 + 0.5 * cos(pi * (p.y + floor(p.x)) / period));
    let weft = sv * sv * (0.5 + 0.5 * cos(pi * (p.x + floor(p.y)) / period + pi));
    return max(warp, weft);
  }
  let cells = detailCells(p);
  if (kind < 3.5) { return smoothstep(0.0, 0.3, cells); }
  return mix(smoothstep(0.0, 0.45, cells), 0.5 + 0.5 * sin(p.x * 2.3 + sin(p.y * 1.7) * 2.0), 0.25);
}

/**
 * 布料的绒面（Charlie 分布，Estevez & Kulla 2017 的写法）：迎着光斜着看时边上泛一圈柔光，正对着看几乎没有。
 * 已经乘了 N·L 和 π（光的颜色在这个引擎里含了 π）；返回的还没乘光的颜色和绒面的量
 */
fn sheenDirect(n: vec3f, v: vec3f, l: vec3f, rough: f32) -> f32 {
  let nl = saturate(dot(n, l));
  if (nl <= 0.0) { return 0.0; }
  let nv = max(dot(n, v), 1e-4);
  let nh = saturate(dot(n, normalize(v + l)));
  let inv = 1.0 / max(rough * rough, 0.01);
  let d = (2.0 + inv) * pow(max(1.0 - nh * nh, 0.0), inv * 0.5) * 0.5;
  return min(d / (4.0 * (nl + nv - nl * nv)), 4.0) * nl;
}

/**
 * 发丝的高光（Kajiya-Kay 两瓣）：t 是发丝的方向。第一瓣是白的、窄，往发梢挪一点；第二瓣带发色、宽，往发根挪——
 * 头上那一圈"天使环"。已经乘了 π 和朝光的那一面的遮挡；返回 x = 第一瓣, y = 第二瓣，还没乘光的颜色
 */
fn hairDirect(n: vec3f, t: vec3f, v: vec3f, l: vec3f, rough: f32, shift: f32) -> vec2f {
  let wrap = saturate(dot(n, l) * 0.75 + 0.25);
  if (wrap <= 0.0) { return vec2f(0.0); }
  let h = normalize(v + l);
  let t1 = normalize(t + n * shift);
  let t2 = normalize(t - n * (shift + 0.1));
  let th1 = dot(t1, h);
  let th2 = dot(t2, h);
  // 瓣要窄：宽了整头都蒙一层灰白，看着是油的（2026-12 对着截图调的；粗糙度 0.55 时第一瓣的指数约 90）
  let e = 8.0 / max(rough * rough * rough * rough, 1e-3);
  let s1 = pow(sqrt(max(1.0 - th1 * th1, 0.0)), e);
  let s2 = pow(sqrt(max(1.0 - th2 * th2, 0.0)), e * 0.25);
  return vec2f(s1, s2 * 0.5) * wrap;
}

/**
 * 环境的反射（没有环境贴图，按解析式给）：上下两个半球的颜色，表面越粗糙交界越糊；
 * 再加一块朝着主光方向的柔光箱——亮面的球上那块方方的高光就是它。粗糙的表面上它摊开、变暗
 */
fn envRadiance(r: vec3f, rough: f32) -> vec3f {
  if (frame.lightInfo.y > 0.5) {
    // 有环境贴图：越粗糙取越糊的一级
    return textureSampleLevel(envMap, envSampler, r, rough * (frame.lightInfo.y - 1.0)).rgb * frame.env.x;
  }
  let blur = mix(0.03, 1.0, rough);
  let t = smoothstep(-blur, blur, r.y);
  var c = mix(frame.ambientGround.rgb, frame.ambientSky.rgb, t);
  let lamp = dot(r, frame.lightDir.xyz);
  let edge = mix(0.01, 0.5, rough);
  let k = smoothstep(frame.env.z - edge, frame.env.z + edge, lamp);
  c += frame.lightColor.rgb * (frame.env.y * k * (1.0 - 0.85 * rough));
  return c * frame.env.x;
}

/** 点光：和主光同一套 BRDF，衰减照卡通那边的窗函数 */
fn pbrPointLights(n: vec3f, v: vec3f, worldPos: vec3f, rough: f32, f0: vec3f, diffuse: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  // 掠射的高光收住（lights.grazing，缺省 0 = 不收）：贴着面看过去，法线贴图会把一部分像素的法线拧到背着眼睛的那一侧：N·V 夹成零，掠射的高光一下顶到上限，
  // 相邻的像素非亮即黑，整片地面像撒了沙子。先把这些法线掰回到略微朝着眼睛
  let calm = frame.lightGridSize.z;
  let nv = dot(n, v);
  let m = select(n, normalize(n + v * (0.12 - nv)), nv < 0.12 && calm > 0.0);
  // 灯多半贴着地、挨着墙，光和眼睛常常对着掠过去：糙的面上小坎一个挡一个，那一圈反光收掉，只有磨光的、湿的才留着
  let dull = mix(1.0, (1.0 - rough * rough) * (1.0 - rough * rough), calm);
  let cell = lightCell(worldPos);
  for (var j = 0u; j < cell.y; j++) {
    let l = pointLightData[lightGridData[cell.x + j]];
    let d = l.posRadius.xyz - worldPos;
    let d2 = dot(d, d);
    let k = saturate(1.0 - d2 / (l.posRadius.w * l.posRadius.w));
    if (k <= 0.0) { continue; }
    var vis = 1.0;
    if (l.color.w > 0.5 && dot(n, d) > 0.0) { vis = pointShadow(l.color.w, d, n); }
    let dir = d * inverseSqrt(max(d2, 1e-6));
    if (l.color.w < -0.5) { sum += diffuse * saturate(dot(n, dir)) * l.color.rgb * (k * k); continue; }
    sum += pbrLobe(m, v, dir, rough, f0, diffuse, dull) * l.color.rgb * (k * k * lampFocus(l.color.w, 1.0 - k)) * vis;
  }
  return sum;
}
/** 雨点打在积水上荡开的圈：返回水面歪了多少（x、z）。两层大小不同的格子，一格里隔一阵落一滴 */
fn rainRings(p: vec2f, t: f32) -> vec2f {
  var sum = vec2f(0.0);
  for (var i = 0; i < 2; i++) {
    let q = p * (2.6 + 1.7 * f32(i)) + f32(i) * 5.3;
    let c = floor(q);
    let h = hash21(c + f32(i) * 17.0);
    let beat = t * (0.7 + 0.5 * h) + h * 7.0;
    let age = fract(beat);
    let d = q - c - 0.5 - (vec2f(hash21(c + floor(beat) * 0.37), hash21(c.yx + 9.1 + floor(beat) * 0.53)) - 0.5) * 0.5;
    let l = max(length(d), 0.02);
    let off = l - age * 0.42;
    sum += d / l * sin(off * 42.0) * exp(-off * off * 260.0) * (1.0 - age) * (1.0 - smoothstep(0.34, 0.5, l));
  }
  return sum * 0.16;
}
/**
 * 湿地上拖长的灯影：水膜起伏不平，一盏灯映成竖着的一长条——左右只有灯那么宽，远近拉得很开。只算收拢的灯（focus）。
 * dir − r = 灯的方向和镜面反射方向差多少，拆成横着的一份和竖着的一份，两份各按各的宽度衰减
 */
fn wetStreaks(n: vec3f, v: vec3f, worldPos: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  let cell = lightCell(worldPos);
  let r = reflect(-v, n);
  let side = normalize(vec3f(v.z, 0.0, -v.x) + vec3f(1e-4, 0.0, 0.0));
  for (var j = 0u; j < cell.y; j++) {
    let l = pointLightData[lightGridData[cell.x + j]];
    if (l.color.w <= 0.0) { continue; }
    let d = l.posRadius.xyz - worldPos;
    let d2 = dot(d, d);
    let k = saturate(1.0 - d2 / (l.posRadius.w * l.posRadius.w));
    if (k <= 0.0 || d.y <= 0.0) { continue; }
    let far = sqrt(d2);
    let off = d / far - r;
    let a = dot(off, side);
    let wide = 0.02 + 0.13 / max(far, 0.5);
    sum += l.color.rgb * (k * exp(-0.5 * a * a / (wide * wide) - 0.5 * max(dot(off, off) - a * a, 0.0) / 0.09));
  }
  return sum;
}
`;

const MOTION_UNIFORM = /* wgsl */ `
struct Motion {
  viewProj: mat4x4f,
  prevViewProj: mat4x4f,
  reproject: mat4x4f,     // 这一帧的裁剪坐标 → 上一帧的裁剪坐标（背景用）
  info: vec4f,            // x：上一帧的数据可不可用
};
@group(0) @binding(0) var<uniform> motion: Motion;
`;

/** 运动矢量遍（motion.ts）：这一帧和上一帧各算一次顶点的位置，片元里相减 */
export function motionShader(skinned: boolean, form: VertexForm = 'full'): string {
  return /* wgsl */ `${MOTION_UNIFORM}${INSTANCE_STRUCT}${skinned ? SKIN_BINDINGS : ''}${vertexIn(skinned, form)}
@group(0) @binding(1) var<storage, read> prevInstances: array<Instance>;
@group(0) @binding(2) var<storage, read> prevJoints: array<mat4x4f>;
struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) now: vec4f,
  @location(1) before: vec4f,
};
@vertex
${vsHead(form)}
  let slot = visibleSlots[in.instanceIndex];
  let local = vec4f(in.position, 1.0);
  ${
    skinned
      ? `let base = prevInstances[slot].misc.x;
  let skin = prevJoints[base + in.joints.x] * in.weights.x
           + prevJoints[base + in.joints.y] * in.weights.y
           + prevJoints[base + in.joints.z] * in.weights.z
           + prevJoints[base + in.joints.w] * in.weights.w;
  let prevModel = prevInstances[slot].world * skin;`
      : 'let prevModel = prevInstances[slot].world;'
  }
  var out: VsOut;
  out.clip = motion.viewProj * (modelMatrix(in, slot) * local);
  out.now = out.clip;
  out.before = motion.prevViewProj * (prevModel * local);
  return out;
}
@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let a = in.now.xy / in.now.w;
  let b = in.before.xy / in.before.w;
  return vec4f((b - a) * vec2f(0.5, -0.5), motion.info.x, 1.0);
}
`;
}

/**
 * 只画动了的（时间抗锯齿用，motion.ts 的 movers）：rg 同上，b = 上一帧可用，a = 1 / 深度（和 G 缓冲比，看这个像素是不是它）。
 * 按错开了的相机光栅化（和主遍同一批像素），位移按没错开的算。世界矩阵和上一帧一样的静态实例收成一个点，不出像素
 */
export function moversShader(skinned: boolean, form: VertexForm = 'full'): string {
  return motionShader(skinned, form)
    .replace('info: vec4f,', 'info: vec4f,\n  raster: mat4x4f,')
    .replace('out.clip = motion.viewProj *', 'out.now = motion.viewProj *')
    .replace(
      'out.now = out.clip;',
      `out.clip = motion.raster * (modelMatrix(in, slot) * local);${skinned ? '' : `
  let p = prevInstances[slot].world; let q = instances[slot].world;
  if (all(p[0] == q[0]) && all(p[1] == q[1]) && all(p[2] == q[2]) && all(p[3] == q[3])) { out.clip = vec4f(2.0, 2.0, 2.0, 1.0); }`}`,
    )
    .replace('return vec4f((b - a) * vec2f(0.5, -0.5), motion.info.x, 1.0);', 'let ok = in.before.w > 1e-4;\n  return vec4f(select(vec2f(0.0), (b - a) * vec2f(0.5, -0.5), ok), select(0.0, motion.info.x, ok), in.clip.w);');
}

/** 运动矢量遍的背景：没画到东西的像素按"无穷远的点只跟着相机转"算 */
export function motionBackgroundShader(): string {
  return /* wgsl */ `${MOTION_UNIFORM}
struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) ndc: vec2f,
};
@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var out: VsOut;
  out.clip = vec4f(p, 1.0, 1.0);
  out.ndc = p;
  return out;
}
@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let before = motion.reproject * vec4f(in.ndc, 1.0, 1.0);
  let b = before.xy / before.w;
  return vec4f((b - in.ndc) * vec2f(0.5, -0.5), select(0.0, motion.info.x, before.w > 0.0), 1.0);
}
`;
}

/** 网格着色器：主遍（卡通 / 地面）、阴影遍、外壳描边遍 */
export function meshShader(options: MeshShaderOptions): string {
  // 远层只换掉取样、多一段颜色，其余照 pbr3
  // 薄料的天气、潮气照贴花那样算（soft）
  const far = options.kind === 'pbr3far', o: MeshShaderOptions = far ? { ...options, kind: 'pbr3' } : options.sheer ? { ...options, soft: true } : options;
  const isMain = o.pass === 'main';
  // 主光照不照得到：薄料背着光的那面也要（透光），只算一次；别的用到时现算
  const sun = o.sheer ? 'sunK' : 'shadowSoft(in.worldPos, n, in.clip.xy)';
  // 1 采样：没有 alpha-to-coverage，自己按抖点丢（放在写完 out.color 之后）。
  // 门槛是 2 × 2 的有序抖动（0.125 / 0.375 / 0.625 / 0.875），和 4 采样的 alpha-to-coverage 一样是 5 档：
  // 不透明度 ≥ 0.875 的一个像素都不丢（贴图边缘、接近不透明的料子不起麻点），半透明的是规整的小格子、最终遍的 FXAA 抹得匀。
  // 原来用逐像素的白噪声当门槛：0.9 的不透明度也丢掉一成像素，整个人身上一层颗粒（Pixel 9a 上武侠梦的城镇看得很清楚）
  // 不要的功能把条件写死成 false：编译器整段去掉（连同里面的 discard），运行时的判断去不掉
  const when = (feature: MeshFeature, cond: string): string => (o.omit?.has(feature) ? 'false' : cond);
  const clip =
    o.coverage === 'discard'
      ? '\n  {\n    let cx = u32(in.clip.x) & 1u;\n    let cy = u32(in.clip.y) & 1u;\n    if (out.color.a < (f32((cx ^ cy) * 2u + cy) + 0.5) * 0.25) { discard; }\n  }'
      : '';
  const head = `${FRAME_STRUCT}${isMain ? SHADOW_BINDINGS : ''}${o.kind === 'splat' ? MATERIAL_STRUCT.slice(0, MATERIAL_STRUCT.indexOf('@group(1)')) + SPLAT_STRUCT : MATERIAL_STRUCT}${far ? FAR_STRUCT : ''}${INSTANCE_STRUCT}${
    o.skinned ? SKIN_BINDINGS : ''
  }${NOISE}${SWAY}${vertexIn(o.skinned, o.form)}${COVERAGE}`;

  if (o.pass === 'shadow') {
    return /* wgsl */ `${head}
struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) localPos: vec3f,
  @location(2) alpha: f32,
  @location(3) @interpolate(flat) slot: u32,
};
@vertex
${vsHead(o.form ?? 'full')}
  let slot = visibleSlots[in.instanceIndex];
  let model = modelMatrix(in, slot);
  var out: VsOut;
  out.clip = frame.viewProj * swayPos(model * vec4f(in.position, 1.0), in.position, in.uvAo.xy);
  out.uv = in.uvAo.xy;
  out.localPos = in.position;
  out.alpha = in.color.a;
  out.slot = slot;
  return out;
}
@fragment
fn fs(in: VsOut) {
  ${
    o.mask
      ? `let a = textureSample(baseTex, baseSampler, in.uv).a * in.alpha * material.baseColor.a;
  if (a < material.params.x) { discard; }`
      : o.sheer
        ? SHEER_SHADOW
        : ''
  }
  let fx = instances[in.slot].fx;
  if (fx.y > 0.0) {
    if (dissolveField(in.localPos, in.slot) < mix(0.12, 0.9, fx.y)) { discard; }
  }
}
`;
  }

  if (o.pass === 'outline') {
    return /* wgsl */ `${head}${FOG}
struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) localPos: vec3f,
  @location(2) @interpolate(flat) slot: u32,
  @location(3) @interpolate(flat) fade: f32,
};
@vertex
${vsHead(o.form ?? 'full')}
  let slot = visibleSlots[in.instanceIndex];
  let model = modelMatrix(in, slot);
  let world = model * vec4f(in.position, 1.0);
  let wn = transformNormal(model, in.outlineNormal);
  var viewPos = (frame.view * world).xyz;
  let vn = (frame.view * vec4f(wn, 0.0)).xyz;
  // 只取法线里垂直于视线的分量：轮廓处长度为 1，透视下也准
  let ray = normalize(viewPos);
  let side = vn - ray * dot(vn, ray);
  // 线宽带一点随物体空间变化的粗细起伏，像毛笔线
  let wob = 1.0 + frame.outline.y * (vnoise3(in.position * 2.7 + vec3f(f32(slot % 17u))) - 0.5) * 2.0;
  // 远近：按实例原点的深度取一个比例（整个物体同一个线宽，不随顶点深浅变）；细到下限就停在下限、改降不透明度
  let originDepth = -(frame.view * vec4f(instances[slot].world[3].xyz, 1.0)).z;
  // 外壳线（角色、兵种的强调色）的比例不低于 outlineFar.w：一群小怪远看时线细了，颜色还认得出
  let far = frame.outline.x * material.params.y * instances[slot].outline.a * max(outlineScale(originDepth), frame.outlineFar.w);
  let minPx = frame.outlineFar.z;
  let widthPx = max(far, minPx) * wob;
  // 屏幕空间等宽：按深度换算成视图空间位移
  viewPos += side * (widthPx * frame.lightDir.w * -viewPos.z);
  var out: VsOut;
  out.clip = frame.proj * vec4f(viewPos, 1.0);
  out.worldPos = world.xyz;
  out.localPos = in.position;
  out.slot = slot;
  out.fade = select(1.0, far / minPx, far < minPx);
  return out;
}
struct FsOut {
  @location(0) color: vec4f,
  @location(1) gbuf: vec4f,
};
@fragment
fn fs(in: VsOut) -> FsOut {
  let cov = coverage(in.localPos, in.slot, in.clip.xy);
  let ink = instances[in.slot].outline.rgb;
  let c = mix(ink, frame.fogColor.rgb, fogAmount(in.worldPos));
  var out: FsOut;
  // fade < 1：线细到下限之后按比例变淡（透明度转覆盖率，4 倍多重采样下是几档网点，比 1 像素的实线轻）
  ${
    o.coverage === 'discard'
      ? `// 1 采样：溶解、淡出照旧按抖点丢（和本体丢的是同一批像素，本体的窟窿里不露线）；
  // 变淡的那一截不能也拿去抖——1 像素宽的线按 2 × 2 的格子丢，剩下的是一串断点（降了分辨率的手机上一群小兵身上全是）。
  // 这条管线在 1 采样时开了混合（pipelines.ts），变淡交给混合：和 4 采样解析出来的是同一个结果
  out.color = vec4f(c, cov.x);${clip}
  out.color.a = in.fade;`
      : 'out.color = vec4f(c, cov.x * in.fade);'
  }
  out.gbuf = vec4f(0.0);
  return out;
}
`;
  }

  if (o.pass === 'silhouette' || o.pass === 'ghost') {
    const sil = o.pass === 'silhouette';
    return /* wgsl */ `${head}${FOG}
/** 解开实例里打包的平涂色：rgb 各 8 位（开方编码，量程 0..${FLAT_COLOR_RANGE}），a 8 位 */
fn flatColor(packed: u32) -> vec4f {
  let v = vec4f(f32(packed & 255u), f32((packed >> 8u) & 255u), f32((packed >> 16u) & 255u), f32(packed >> 24u)) / 255.0;
  return vec4f(v.rgb * v.rgb * ${FLAT_COLOR_RANGE.toFixed(1)}, v.a);
}
struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) uv: vec2f,
  @location(2) alpha: f32,
  @location(3) localPos: vec3f,
  @location(4) @interpolate(flat) slot: u32,
};
@vertex
${vsHead(o.form ?? 'full')}
  let slot = visibleSlots[in.instanceIndex];
  let model = modelMatrix(in, slot);
  let world = model * vec4f(in.position, 1.0);
  var viewPos = (frame.view * world).xyz;
  ${
    sil
      ? `// 沿视线往相机拉近一点再和场景比深度：要比遮挡物靠后这么多才算被挡。
  // 脚踩在地面上、贴着墙根站的那一点点穿插不出剪影
  let dist = length(viewPos);
  viewPos *= max(dist - ${SILHOUETTE_MARGIN.toFixed(2)}, dist * 0.5) / max(dist, 1e-4);`
      : ''
  }
  var out: VsOut;
  out.clip = frame.proj * vec4f(viewPos, 1.0);
  out.worldPos = world.xyz;
  out.uv = in.uvAo.xy;
  out.alpha = in.color.a;
  out.localPos = in.position;
  out.slot = slot;
  return out;
}
struct FsOut {
  @location(0) color: vec4f,
  @location(1) gbuf: vec4f,
};
@fragment
fn fs(in: VsOut) -> FsOut {
  ${
    o.mask
      ? `let texA = textureSampleBias(baseTex, baseSampler, in.uv, frame.fxInfo.w).a * in.alpha * material.baseColor.a;
  let maskAlpha = step(material.params.x, texA);`
      : 'let maskAlpha = 1.0;'
  }
  let inst = instances[in.slot];
  let fc = flatColor(inst.misc.z);
  // 溶解、淡出中的实例：平涂色跟着一起退
  var a = fc.a * inst.fx.z * (1.0 - saturate(inst.fx.y)) * maskAlpha;
  ${
    sil
      ? `// 网点：45° 的点阵，不透明度 = 墨点占的面积。图案只跟屏幕位置有关，
  // 同一个角色的胳膊和身子叠在一起画两遍也不会变深（半透明混合会）
  let period = max(${SILHOUETTE_PERIOD.toFixed(1)} * frame.viewport.y / 1080.0, 3.0);
  let q = vec2f(in.clip.x + in.clip.y, in.clip.x - in.clip.y) * (0.70710678 / period);
  let t = 0.5 + 0.25 * (cos(6.2831853 * q.x) + cos(6.2831853 * q.y));
  let edge = max(0.70710678 * 6.2831853 * 0.35 / period, 1e-3);
  a = select(saturate((t - (1.0 - a)) / edge + 0.5), a, a >= 0.999 || a <= 0.0);`
      : `// 和遮挡淡出同一种抖点：4×MSAA 的 alpha-to-coverage 只有 5 档，加屏幕抖动补出层次
  a = select(0.0, saturate(a + (ign(in.clip.xy + frame.fxInfo.z) - 0.5) * 0.25), a > 0.0);`
  }
  var out: FsOut;
  out.color = vec4f(mix(fc.rgb, frame.fogColor.rgb, fogAmount(in.worldPos)), a);${clip}
  out.gbuf = vec4f(0.0);
  return out;
}
`;
  }

  // 主遍
  return /* wgsl */ `${head}${FOG}${HAZE}${LIGHTING}${o.kind === 'ground' ? GROUND_FN : ''}${o.sheer ? SHEER_FNS : ''}
struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
${o.centroid ? `  // centroid（创建选项）：多重采样时一个三角形只擦着像素的边，按像素当中取就取到了三角形外头——几毫米宽的棱在百米外，颜色外推成负的、成倍的，满栏杆黑点白点
  @location(1) @interpolate(perspective, centroid) normal: vec3f,
  @location(2) @interpolate(perspective, centroid) color: vec4f,` : `  @location(1) normal: vec3f,
  @location(2) color: vec4f,`}
  @location(3) uvAo: vec3f,
  @location(4) localPos: vec3f,
  @location(5) @interpolate(flat) slot: u32,
};
@vertex
${vsHead(o.form ?? 'full')}
  let slot = visibleSlots[in.instanceIndex];
  let model = modelMatrix(in, slot);
  let world = swayPos(model * vec4f(in.position, 1.0), in.position, in.uvAo.xy);
  var out: VsOut;
  out.clip = frame.viewProj * world;
  out.worldPos = world.xyz;
  out.normal = transformNormal(model, in.normal);
  out.color = in.color;
  out.uvAo = in.uvAo;
  out.localPos = in.position;
  out.slot = slot;
  return out;
}
struct FsOut {
  @location(0) color: vec4f,
  @location(1) ${o.sheer ? 'reveal: f32' : 'gbuf: vec4f'},
};
@fragment
fn fs(in: VsOut, @builtin(front_facing) front: bool) -> FsOut {
  lightJitter = ign(in.clip.xy + frame.fxInfo.z);
  // 需要导数的东西先在统一控制流里算完
  ${
    o.kind === 'splat'
      ? SPLAT_SAMPLE
      : far
      ? FAR_SAMPLE
      : o.kind === 'pbr3'
      ? `// 三向投影：贴图按世界坐标从三个轴各投一遍，按法线朝哪边加权。法线贴图用"白化"混合
  let gn = normalize(in.normal);
  var facing = gn;
  // 分层铺的（地形）：窄缝、折角里顶点法线是几个面匀出来的，和这一小片真正朝哪边差着几十度，照它挑轴花纹会拉成一条条。差得多的地方改看面自己的朝向
  if (${when('layers', 'material.params6.y > 0.0')}) {
    let flatN = cross(dpdx(in.worldPos), dpdy(in.worldPos));
    let fl = dot(flatN, flatN);
    if (fl > 1e-18) {
      let own = flatN * inverseSqrt(fl);
      let same = dot(own, gn);
      facing = mix(gn, own * sign(same + 1e-6), smoothstep(0.12, 0.35, 1.0 - abs(same)));
    }
  }
  var tw = pow(abs(facing), vec3f(4.0));
  tw = tw / (tw.x + tw.y + tw.z);
  let ts = material.params3.y;
  // 立面整张投（params9.w，砌的石头用）：两个竖面的投影并成一个，横轴顺着墙走。不然斜着摆的石头两边各投一半，花纹横着拉长、叠成一道道斜茬。
  // 墙的朝向按 22.5° 一档取整：法线有一点起伏时横轴不跟着转（世界坐标几百上千米，转一点就错开一大截）
  let whole = material.params9.w > 0.5;
  var along = vec2f(0.0, 1.0);
  var wallP = in.worldPos.zy;
  if (whole) {
    let yaw = round(atan2(gn.z, gn.x) * 2.5464791) * 0.3926991;
    along = vec2f(-sin(yaw), cos(yaw));
    wallP = vec2f(dot(in.worldPos.xz, along), in.worldPos.y);
    tw = tw * tw;
    tw = vec3f(tw.x + tw.z, tw.y, 0.0) / (tw.x + tw.y + tw.z);
  }
  let uvx = wallP * ts;
  let uvy = in.worldPos.xz * ts;
  let uvz = in.worldPos.xy * ts;
  var tex = textureSampleBias(baseTex, baseSampler, uvx, frame.fxInfo.w) * tw.x + textureSampleBias(baseTex, baseSampler, uvy, frame.fxInfo.w) * tw.y + textureSampleBias(baseTex, baseSampler, uvz, frame.fxInfo.w) * tw.z;
  // 大尺度的深浅（detailScale > 0 且 detailStrength > 0）：同一张贴图放大若干倍再取一遍，除以整张图的平均色，乘回去——
  // 近看是贴图本来的纹，远看有成片的深浅，不是一格格重复的花纹。
  // detailFar（params5.x > 0）：细纹缩到一个像素三个纹素以上就没用了，换成更大的一份；换的那一处两边都淡到 0
  var ms = ts * material.params5.z;
  var mw = 1.0;
  if (material.params5.x > 0.0) {
    let foot = max(length(dpdx(in.worldPos)), length(dpdy(in.worldPos))) * ms * f32(textureDimensions(baseTex).x);
    let turn = log2(max(foot, 0.01)) - 2.6;
    ms = select(ms, ts * material.params5.x, turn > 0.0);
    mw = saturate(abs(turn) * 0.8);
    // 远处贴图自己那一份压淡一些：一格格重复的缝最先是它露出来的
    let own = textureSampleLevel(baseTex, baseSampler, vec2f(0.5), 16.0);
    tex = mix(tex, own, saturate(turn * 0.22) * 0.6);
  }
  if (material.params5.z > 0.0 && material.params5.w > 0.0) {
    let mac = textureSampleBias(baseTex, baseSampler, wallP * ms, frame.fxInfo.w).rgb * tw.x + textureSampleBias(baseTex, baseSampler, in.worldPos.xz * ms, frame.fxInfo.w).rgb * tw.y + textureSampleBias(baseTex, baseSampler, in.worldPos.xy * ms, frame.fxInfo.w).rgb * tw.z;
    let avg = max(textureSampleLevel(baseTex, baseSampler, vec2f(0.5), 16.0).rgb, vec3f(0.02));
    tex = vec4f(tex.rgb * mix(vec3f(1.0), clamp(mac / avg, vec3f(0.35), vec3f(2.2)), min(material.params5.w * mw, 1.0)), tex.a);
  }
  var orm = textureSampleBias(ormTex, baseSampler, uvx, frame.fxInfo.w).rgb * tw.x + textureSampleBias(ormTex, baseSampler, uvy, frame.fxInfo.w).rgb * tw.y + textureSampleBias(ormTex, baseSampler, uvz, frame.fxInfo.w).rgb * tw.z;
  let ns = material.params3.x;
  var tnx = tangentNormal(textureSampleBias(normalTex, baseSampler, uvx, frame.fxInfo.w));
  var tny = tangentNormal(textureSampleBias(normalTex, baseSampler, uvy, frame.fxInfo.w));
  var tnz = tangentNormal(textureSampleBias(normalTex, baseSampler, uvz, frame.fxInfo.w));
  // 最粗的那一份贴近了被放大成一团团圆疙瘩：一个纹素盖住好几个像素时把它的凹凸收掉，让给下面更细的两层（nearScale 开着才管）
  var plump = 0.0;
  if (material.params7.x > 0.0) {
    let own = max(length(dpdx(in.worldPos)), length(dpdy(in.worldPos))) * ts * f32(textureDimensions(baseTex).x);
    plump = 1.0 - smoothstep(0.12, 0.8, own);
    let thin = 1.0 - 0.72 * plump;
    tnx = vec3f(tnx.xy * thin, tnx.z);
    tny = vec3f(tny.xy * thin, tny.z);
    tnz = vec3f(tnz.xy * thin, tnz.z);
  }
  // 大尺度的凹凸（macroNormal，params5.y > 0）：同一套法线和遮蔽放大若干倍再取一遍，两层的起伏相加
  if (material.params5.y > 0.0 && material.params5.z > 0.0) {
    let mk = material.params5.y * mw * (1.0 + 0.9 * plump) / max(ns, 0.01);
    tnx = vec3f(tnx.xy + (textureSampleBias(normalTex, baseSampler, in.worldPos.zy * ms, frame.fxInfo.w).xy * 2.0 - 1.0) * mk, tnx.z);
    tny = vec3f(tny.xy + (textureSampleBias(normalTex, baseSampler, in.worldPos.xz * ms, frame.fxInfo.w).xy * 2.0 - 1.0) * mk, tny.z);
    tnz = vec3f(tnz.xy + (textureSampleBias(normalTex, baseSampler, in.worldPos.xy * ms, frame.fxInfo.w).xy * 2.0 - 1.0) * mk, tnz.z);
    let mo = textureSampleBias(ormTex, baseSampler, in.worldPos.zy * ms, frame.fxInfo.w).r * tw.x + textureSampleBias(ormTex, baseSampler, in.worldPos.xz * ms, frame.fxInfo.w).r * tw.y + textureSampleBias(ormTex, baseSampler, in.worldPos.xy * ms, frame.fxInfo.w).r * tw.z;
    orm.r *= mix(1.0, mo, min(material.params5.y * mw, 1.0));
  }
  // 贴脸看的一层（params7.x > 0）：同一张贴图再缩小若干倍，只在十几米以内有——一整面崖铺一张图时，两三米外一个纹素有指头粗，
  // 糊成一片。颜色只取它相对平均色的深浅，法线叠上去。远处淡没了就不取（分支里取样，导数在外面先算好）
  if (material.params7.x > 0.0) {
    let nd = distance(in.worldPos, frame.cameraPos.xyz);
    let nk = 1.0 - smoothstep(5.0, 16.0, nd);
    let q = in.worldPos * ts * material.params7.x;
    let qx = dpdx(q) * exp2(frame.fxInfo.w);
    let qy = dpdy(q) * exp2(frame.fxInfo.w);
    if (nk > 0.0) {
      let navg = max(textureSampleLevel(baseTex, baseSampler, vec2f(0.5), 16.0).rgb, vec3f(0.02));
      var nc = vec3f(0.0);
      let bump = nk * material.params7.y / max(ns, 0.01);
      if (tw.x > 0.06) {
        nc += textureSampleGrad(baseTex, baseSampler, q.zy, qx.zy, qy.zy).rgb * tw.x;
        tnx = vec3f(tnx.xy + (textureSampleGrad(normalTex, baseSampler, q.zy, qx.zy, qy.zy).xy * 2.0 - 1.0) * bump, tnx.z);
      } else { nc += navg * tw.x; }
      if (tw.y > 0.06) {
        nc += textureSampleGrad(baseTex, baseSampler, q.xz, qx.xz, qy.xz).rgb * tw.y;
        tny = vec3f(tny.xy + (textureSampleGrad(normalTex, baseSampler, q.xz, qx.xz, qy.xz).xy * 2.0 - 1.0) * bump, tny.z);
      } else { nc += navg * tw.y; }
      if (tw.z > 0.06) {
        nc += textureSampleGrad(baseTex, baseSampler, q.xy, qx.xy, qy.xy).rgb * tw.z;
        tnz = vec3f(tnz.xy + (textureSampleGrad(normalTex, baseSampler, q.xy, qx.xy, qy.xy).xy * 2.0 - 1.0) * bump, tnz.z);
      } else { nc += navg * tw.z; }
      tex = vec4f(tex.rgb * mix(vec3f(1.0), clamp(nc / navg, vec3f(0.3), vec3f(2.4)), nk * min(material.params7.y, 1.0)), tex.a);
    }
  }
  let wallN = vec3f(gn.x + along.x * tnx.x * ns, gn.y + tnx.y * ns, gn.z + along.y * tnx.x * ns);
  tnx = vec3f(tnx.xy * ns + gn.zy, abs(tnx.z) * gn.x);
  tny = vec3f(tny.xy * ns + gn.xz, abs(tny.z) * gn.y);
  tnz = vec3f(tnz.xy * ns + gn.xy, abs(tnz.z) * gn.z);
  var n = normalize(select(tnx.zyx, wallN, whole) * tw.x + tny.xzy * tw.y + tnz.xyz * tw.z);
  // 石面自己的高低（params9.x > 0）：凿出来的、踩出来的一两掌宽的起伏，贴图里没有这一档。hollow = 这儿是洼还是凸（0..1）
  var smoothN = gn;
  var hollow = 0.5;
  if (material.params9.x > 0.0) {
    // 坡度由噪声的解析导数来，不用屏幕导数：离原点上千米时世界坐标一级有十分之一毫米，屏幕导数一跳一跳的，棱上会出一排毛茬
    let r1 = vnoise3d(in.worldPos * material.params9.y);
    let r2 = vnoise3d(in.worldPos * material.params9.y * 2.7 + 5.3);
    let rh = r1.x * 0.62 + r2.x * 0.38;
    // 一个像素盖住半个起伏就收掉
    let rfade = 1.0 - smoothstep(0.2, 0.6, max(length(dpdx(in.worldPos)), length(dpdy(in.worldPos))) * material.params9.y);
    var rcut = (r1.yzw * 0.62 + r2.yzw * (0.38 * 2.7)) * (material.params9.x * material.params9.y * rfade);
    rcut -= gn * dot(rcut, gn);
    smoothN = normalize(gn - rcut);
    n = normalize(n - rcut);
    hollow = 1.0 - (vnoise3(in.worldPos * material.params9.y * 0.31 + 2.1) * 0.6 + rh * 0.4);
    tex = vec4f(tex.rgb * (1.0 + (0.5 - hollow) * 0.7 * rfade), tex.a);
  }`
      : o.kind === 'pbr'
        ? `let tex = textureSampleBias(baseTex, baseSampler, in.uvAo.xy, frame.fxInfo.w);
  var orm = textureSampleBias(ormTex, baseSampler, in.uvAo.xy, frame.fxInfo.w).rgb;
  // 法线贴图：没有切线，用位置和 uv 的屏幕导数现搭一个切线坐标系。
  // 约定（format 的 MaterialData.normalTexture）：贴图的红朝 u 增大的方向、绿朝 v 增大的方向（图片的下方）。
  let gn = normalize(in.normal);
  let tn = tangentNormal(textureSampleBias(normalTex, baseSampler, in.uvAo.xy, frame.fxInfo.w));
  let dp1 = dpdx(in.worldPos);
  let dp2 = dpdy(in.worldPos);
  let duv1 = dpdx(in.uvAo.xy);
  let duv2 = dpdy(in.uvAo.xy);
  let dp2perp = cross(dp2, gn);
  let dp1perp = cross(gn, dp1);
  let tt = dp2perp * duv1.x + dp1perp * duv2.x;
  let tb = dp2perp * duv1.y + dp1perp * duv2.y;
  let tmax = max(dot(tt, tt), dot(tb, tb));
  // uv 退化（没有 uv 的网格）时切线是零：直接用几何法线。门槛只挡真的零——切线的长度跟着一个像素盖多大的地方走，
  // 镜头贴近、贴图又大时是 1e-7 量级，平方再平方就到 1e-14 了
  var n = gn;
  if (tmax > 1e-30) {
    // tt、tb 是 u、v 在表面上的梯度乘了 (dp1 × dp2)·gn：屏幕的 y 朝下，正面的三角形上这个数是负的，不把符号乘回去
    // 切线和副切线就都指反了——凸的画成凹的（2026-12 用一块整张贴图同一个方向的方板对着太阳量出来的；之前一直是反的）
    let hand = select(1.0, -1.0, dot(cross(dp1, dp2), gn) < 0.0);
    let inv = hand * inverseSqrt(tmax) * material.params3.x;
    n = normalize(tt * (inv * tn.x) + tb * (inv * tn.y) + gn * tn.z);
  }`
        : `let tex = textureSampleBias(baseTex, baseSampler, in.uvAo.xy, frame.fxInfo.w);
  var n = normalize(in.normal);
  // 卡通画法的法线贴图（缺省不走：材质给了 normalTexture 才把 params3.w 置 1）。切线架和 pbr 的那一段是同一套
  // （屏幕导数现搭，红朝 +u、绿朝 +v）；明暗的色阶、边缘光都照着改过的法线算，衣褶、甲片的边在色阶里出得来
  if (material.params3.w > 0.5) {
    let tn = tangentNormal(textureSampleBias(normalTex, baseSampler, in.uvAo.xy, frame.fxInfo.w));
    let dp1 = dpdx(in.worldPos);
    let dp2 = dpdy(in.worldPos);
    let duv1 = dpdx(in.uvAo.xy);
    let duv2 = dpdy(in.uvAo.xy);
    let dp2perp = cross(dp2, n);
    let dp1perp = cross(n, dp1);
    let tt = dp2perp * duv1.x + dp1perp * duv2.x;
    let tb = dp2perp * duv1.y + dp1perp * duv2.y;
    let tmax = max(dot(tt, tt), dot(tb, tb));
    if (tmax > 1e-30) {
      let hand = select(1.0, -1.0, dot(cross(dp1, dp2), n) < 0.0);
      let inv = hand * inverseSqrt(tmax) * material.params3.x;
      n = normalize(tt * (inv * tn.x) + tb * (inv * tn.y) + n * tn.z);
    }
  }`
  }
  let ndlWidth = fwidth(dot(n, frame.lightDir.xyz)) * 0.75;
  let px = max(fwidth(in.worldPos.x), max(fwidth(in.worldPos.y), fwidth(in.worldPos.z)));
  var albedo = in.color * material.baseColor * tex;
  ${
    o.soft
      ? 'let maskAlpha = albedo.a;'
      : o.mask
        ? 'let maskAlpha = saturate((albedo.a - material.params.x) / max(fwidth(albedo.a), 0.0001) + 0.5);'
        : 'let maskAlpha = 1.0;'
  }
  if (!front && material.params5.x < 1.5) { n = -n; } // 2 = roundNormals：树叶的卡片两面用同一份法线
  ${
    o.kind === 'pbr3'
      ? `// 按噪声分层（params6.y > 0）：几种料共用一张网格，各画各的一份；顶点的 uv 是这种料在 0..1 里占的一段 [x, y)，
  // 噪声落在这一段里的像素才归它。相邻两种料的段首尾相接，所以不重不漏，交界是噪声的形状而不是网格的格子
  if (${when('layers', 'material.params6.y > 0.0')}) {
    // 高低也要算进去：只看平面坐标的话，陡壁上同一竖条从头到脚是一个值，交界拉成一道道竖的撕纸边。几份各按各的斜向错开，没有哪面坡会全都对不上
    let ly = in.worldPos.y;
    let lp = (in.worldPos.xz + ly * vec2f(0.72, 0.58)) * material.params6.y;
    // 细颗粒的抖动：交界处半米来宽，两种料一粒一粒地互相掺进去，不是一条干净的硬边（只看世界坐标，各层算出来一样）
    let grain = (vnoise2((in.worldPos.xz + ly * vec2f(0.81, -0.62)) * 7.3) * 0.55 + vnoise2((in.worldPos.xz + ly * vec2f(-0.57, 0.88)) * 19.1 + 3.7) * 0.45 - 0.5) * 0.42 * (1.0 - smoothstep(0.05, 0.25, px));
    let ln = saturate((fbm2(lp) * 0.8 + vnoise2(lp * 0.19 + 7.3) * 0.2 - 0.5) * 2.4 + 0.5 + grain) * 0.999;
    if (ln < in.uvAo.x || ln >= in.uvAo.y) { discard; }
  }`
      : ''
  }

  let inst = instances[in.slot];
  var base = albedo.rgb;${o.sheer ? '\n  var weave = 1.0;' : ''}
  ${
    o.kind === 'pbr'
      ? `// 细节纹理（params5.y > 0 才算）：一格小到七个像素以下开始淡、两个半像素时没了（起伏比格子细，淡晚了高光会闪成一片沙）；起伏的深浅按一格在世界里多大来定，贴图铺得密还是疏坡度都一样
  if (${when('detail', 'material.params5.y > 0.5')}) {
    let dd = in.uvAo.xy * material.params5.z;
    let dAmt = (1.0 - smoothstep(0.14, 0.42, max(fwidth(dd.x), fwidth(dd.y)))) * material.params5.w;
    let dh = detailHeight(dd, material.params5.y);
    let sx = dpdx(in.worldPos);
    let sy = dpdy(in.worldPos);
    let cell = length(sx) / max(length(dpdx(dd)), 1e-8);
    let deep = cell * select(select(select(0.08, 0.13, material.params5.y < 3.5), 0.3, material.params5.y < 2.5), 0.34, material.params5.y < 1.5);
    let r1 = cross(sy, n);
    let r2 = cross(n, sx);
    let det = dot(sx, r1);
    let grad = sign(det) * (dpdx(dh) * r1 + dpdy(dh) * r2) * deep;
    n = normalize(abs(det) * n - grad * dAmt);
    base *= 1.0 - (1.0 - dh) * 0.32 * dAmt;
${o.sheer ? '    // 纱线之间的眼：比颜色上的织纹早一倍收掉——几层纱的眼叠在一起，离远了会叠出一片点子\n    weave = 1.0 + (dh - 0.6) * (1.0 - smoothstep(0.07, 0.2, max(fwidth(dd.x), fwidth(dd.y)))) * min(material.params5.w, 1.0);\n' : ''}  }`
      : ''
  }
  // 材质修正（Material.setShading）：底色里烘了明暗的贴图——亮度按 L^(1/(1+lift)) 抬（暗的抬得多、白不变），
  // 三个通道同乘一个数，色相和饱和度不变（逐通道抬会把颜色洗灰）；最亮的通道冲过 1 时整体压回来
  if (material.params.w > 0.0) {
    let lum = max(dot(base, vec3f(0.2126, 0.7152, 0.0722)), 1e-4);
    base = base * (pow(lum, 1.0 / (1.0 + material.params.w)) / lum);
    base = base / max(1.0, max(base.r, max(base.g, base.b)));
  }
  ${o.kind === 'ground' ? 'base = groundAlbedo(base, in.worldPos, n, px);' : ''}
  base *= inst.tint.rgb;
  ${far ? FAR_COLOR : ''}
  ${
    o.kind === 'pbr3'
      ? `// 青苔和水渍（params7.zw，缺省 0 = 没有）：按世界坐标的噪声长，不挑网格、不看贴图坐标。
  // 苔长在朝上的面、缝里（贴图的遮蔽暗的地方）；水渍竖着挂在陡的面上。远处一个像素盖过一片时淡掉
  if (material.params7.z + material.params7.w > 0.0) {
    let gfade = 1.0 - smoothstep(0.12, 0.5, px);
    if (gfade > 0.0) {
      let gq = in.worldPos;
      if (material.params7.w > 0.0) {
        let run = vnoise3(vec3f(gq.x * 0.9, gq.y * 0.055, gq.z * 0.9)) * 0.62 + vnoise3(vec3f(gq.x * 3.7, gq.y * 0.21, gq.z * 3.7) + 11.0) * 0.38;
        let wash = smoothstep(0.5, 0.72, run) * smoothstep(0.75, 0.35, abs(gn.y)) * material.params7.w * gfade;
        base *= mix(vec3f(1.0), vec3f(0.3, 0.32, 0.34), wash);
        orm.g *= 1.0 - 0.35 * wash;
      }
      if (material.params7.z > 0.0) {
        let ms8 = material.params8.w;
        let clump = vnoise3(gq * ms8) * 0.5 + vnoise3(gq * ms8 * 3.3 + 4.0) * 0.3 + vnoise3(gq * ms8 * 11.0 + 9.0) * 0.2;
        // 朝上多少、缝有多深都往里加：平地上连成片，立面上只在缝里、檐下的台上一团团
        let seat = clump + 0.34 * gn.y + 0.22 * n.y + 0.5 * (0.82 - orm.r);
        let moss = smoothstep(0.62, 0.86, seat * (0.6 + 0.4 * material.params7.z)) * min(material.params7.z, 1.0) * gfade;
        let tuft = 0.55 + 0.9 * vnoise3(gq * 41.0) * (1.0 - smoothstep(0.006, 0.03, px)) + 0.45 * smoothstep(0.006, 0.03, px);
        base = mix(base, material.params8.rgb * tuft * (0.55 + 0.75 * clump), moss);
        orm.g = mix(orm.g, 1.0, moss);
        n = normalize(mix(n, gn, moss * 0.45));
      }
    }
  }`
      : ''
  }
  ${
    (o.kind === 'pbr' || o.kind === 'pbr3' || o.kind === 'splat') && !o.skinned
      ? `// 天气（r.weather）：朝天的面积雪，露天的地方淋湿、平地上积水。人和牲口（蒙皮的）不算
  var wetK = 0.0;
  var snowK = 0.0;
  var puddle = 0.0;
  if (${when('weather', 'frame.weather.x + frame.weather.y > 0.0')}) {
    // 树叶的卡片：雪薄一点，也不发亮；从底下往上看到的是叶背，没有雪
    let card = ${o.mask ? '0.5' : '1.0'};
    // 贴在地上的贴花（车辙、落叶、踩出来的路）：雪被踩化了，露出来一大半
    let snowCard = ${o.mask ? '0.42 * smoothstep(0.35, 0.9, n.y)' : o.soft ? '0.3' : '1.0'};
    let under = ${o.mask ? 'smoothstep(-0.45, 0.1, normalize(frame.cameraPos.xyz - in.worldPos).y)' : '1.0'};
    let flatUp = normalize(in.normal).y;
    let open = skyOpen(in.worldPos + n * 0.3 + vec3f(0.0, 0.25, 0.0));
    let wp = in.worldPos.xz;
    if (frame.weather.x > 0.0) {
      // 雪线靠噪声咬得不齐；贴图的法线也算进来，砖缝、瓦垄里的雪深浅不一
      let bite = vnoise2(wp * 1.7) * 0.6 + vnoise2(wp * 6.3 + 3.0) * 0.4 - 0.5;
      let thin = smoothstep(0.16, 0.5, vnoise2(wp * 0.21 + 9.0) * 0.6 + vnoise2(wp * 0.9) * 0.4);
      snowK = smoothstep(0.3, 0.64, n.y + bite * 0.42) * open * frame.weather.x * mix(mix(0.62, 0.34, smoothstep(0.93, 0.985, flatUp)), 1.0, thin) * snowCard * under;
      base = mix(base, vec3f(0.6, 0.64, 0.71) * ${SNOW_TONE('wp')}, snowK);
      n = normalize(mix(n, vec3f(bite * 0.12, 1.0, -bite * 0.1), snowK * 0.55));
    }
    if (frame.weather.y > 0.0) {
      let up = saturate(n.y);
      wetK = open * frame.weather.y * mix(0.5, 1.0, up) * smoothstep(-0.35, 0.05, n.y);
      // 吸水的（草皮、浮土、苔）：分得清材质的场合（weather.hollows），反射率给得很低的、绿的只是颜色沉下去，不起水光也不积水；
      // 石头、木板才泛亮。不分的话一片草地映着整个天，灰得像碎石子
      let green = smoothstep(0.02, 0.2, (base.g - max(base.r, base.b)) / max(base.g, 1e-4));
      let shine = mix(1.0, smoothstep(0.022, 0.032, material.params2.z) * (1.0 - 0.8 * green), frame.skyShape.w);
      base *= mix(1.0, mix(0.82, 0.5, shine), wetK * card * (1.0 - material.params2.y));
      wetK *= shine * ${o.mask ? '0.15' : '1.0'};
      let pool = fbm2(wp * 0.23 + 4.0) * 0.75 + vnoise2(wp * 1.3) * 0.25;
      puddle = smoothstep(0.525, 0.575, pool) * smoothstep(0.985, 0.998, flatUp) * wetK;
      // 只积在洼里（weather.hollows）：小块、挑平得没有坡的地方，草皮和浮土（反射率给得很低的）上不积
      if (frame.skyShape.w > 0.0) {
        let dip = fbm2(wp * 1.1 + 4.0) * 0.6 + vnoise2(wp * 0.37 + 9.0) * 0.4 ${o.kind === 'pbr3' ? '+ (hollow - 0.5) * 0.35' : ''};
        let few = smoothstep(0.6, 0.68, dip) * smoothstep(0.9965, 0.9992, flatUp) * wetK;
        puddle = mix(puddle, few, frame.skyShape.w);
      }
      // 水面上雨点打出来的细纹
      let tick = frame.cameraPos.w * 5.0;
      let rip = vec2f(vnoise2(wp * 6.0 + vec2f(tick, 3.0)), vnoise2(wp * 6.0 + vec2f(7.0, -tick))) - 0.5;
      // 离远了一个像素里装下好几道细纹，映出来的东西忽有忽无成一片噪点：按距离放平
      let calm = 0.05 / (1.0 + 0.012 * dot(frame.cameraPos.xyz - in.worldPos, frame.cameraPos.xyz - in.worldPos));
      n = normalize(mix(n, vec3f(rip.x * calm, 1.0, rip.y * calm), saturate(puddle * 4.0)));
      base *= 1.0 - 0.78 * puddle;
    }
  }${o.kind === 'splat' && !o.omit?.has('weather') ? SPLAT_WET : ''}`
      : ''
  }

  var color = base;
  var dampK = 0.0;
  var sheen = 0.5;  // 潮的地方映天映几成
  var reflectAmt = 0.0;
  ${
    o.kind === 'pbr' || o.kind === 'pbr3' || o.kind === 'splat'
      ? `if (material.params.z < 0.5) {
    // 物理着色：params2 = 粗糙度, 金属度, 非金属的反射率（F0）, 环境反射的倍数；color2.rgb = 自发光
    let v = normalize(frame.cameraPos.xyz - in.worldPos);
    // 天光：看不到天的地方环境光暗下来，晒着的地面反一点光过来
    let sk = skylightAt(in.worldPos, n);
    ${
      o.skinned || o.mask || o.soft
        ? ''
        : `${
            o.kind === 'pbr3'
              ? `// 雨停了（r.weather.pools，缺省 0）：不再有雨点，平地的洼里还存着水——一汪汪映着天，边上收得软；头顶有遮挡的地方没有。
    // 只有给了 dampPools 的料（铺地、石板）积
    if (frame.wet.y * material.params9.z > 0.0) {
      let wq = in.worldPos.xz;
      // 水面是平的：只看大片的高低，不看石面上一粒粒的凹凸——不然岸线碎成黑白相间的点子。越远岸线收得越宽，不比一个像素还细；
      // 石板的棱淹在水底下，整块歪着的面上存不住
      let lay = vnoise2(wq * 0.9 + 4.0) * 0.5 + vnoise2(wq * 0.31 + 9.0) * 0.38 + vnoise2(wq * 2.1 + 1.7) * 0.12;
      let shore = 0.055 + min(px * 0.8, 0.12);
      var pond = smoothstep(0.6 - shore, 0.6 + shore, lay) * smoothstep(0.88, 0.965, normalize(in.normal).y) * smoothstep(0.35, 0.55, sk.x) * smoothstep(0.02, 0.03, material.params2.z) * (1.0 - material.params2.y * orm.b) * frame.wet.y * material.params9.z;
      // 檐底下侧面敞着，天光够亮，雨却落不到：正头顶有遮挡的地方不积
      if (pond > 0.001) { pond *= smoothstep(0.35, 0.8, skyOpen(in.worldPos + vec3f(0.0, 0.3, 0.0))); }
      var level = vec3f(0.0, 1.0, 0.0);
      // 正下着雨：一圈圈荡开
      if (frame.weather.y > 0.0) { level = normalize(level + vec3f(1.0, 0.0, 1.0) * rainRings(wq, frame.cameraPos.w).xxy * (frame.weather.y * (1.0 - smoothstep(0.01, 0.05, px)))); }
      n = normalize(mix(n, level, saturate(pond * 1.5)));
      base *= 1.0 - 0.6 * pond;
      // 远处水面上的细纹叠在一个像素里，亮天映得没有那么满：不然隔着院子望过去像一摊摊没化的雪
      puddle = max(puddle, pond * mix(1.0, 0.5, smoothstep(0.008, 0.04, px)));
    }`
              : ''
          }
    // 潮气（r.weather.damp，缺省 0）：不是下雨——没有水洼、没有雨点。吸水的面（石头、土、灰墙）颜色沉下去、细看有一层薄薄的水光，
    // 深一片浅一片；朝上的面重、立面轻；看不到天的地方（屋里、洞里）是干的
    if (frame.wet.x > 0.0) {
      let porous = smoothstep(0.4, 0.75, material.params2.x * orm.g) * (1.0 - material.params2.y * orm.b);
      let dq = in.worldPos;
      // 刚下过雨（weather.pools）：还没有哪一片晾干了，深浅收窄
      let spread = max(vnoise3(dq * vec3f(0.45, 0.2, 0.45)) * 0.6 + vnoise3(dq * vec3f(2.3, 0.8, 2.3) + 7.0) * 0.4, 0.48 * frame.wet.y);
      // 草皮、落叶、浮土（反射率给得很低的）只沉颜色，不起水光——不然斜着看一片草地映着天发灰
      let film = saturate((material.params2.z - 0.012) / 0.018);
      let damp = frame.wet.x * porous * smoothstep(0.3, 0.5, sk.x) * mix(0.55, 1.0, saturate(n.y * 1.4)) * smoothstep(0.12, 0.62, spread);
      base *= mix(1.0, mix(0.7, 0.42, film), damp);
      ${
        o.kind === 'pbr3'
          ? `// 水往洼里聚（params9.z）：踩凹的当中、洼处是一片光的，凸的地方晾得半干；立面上挂不住水，只是颜色沉
      let gather = material.params9.z;
      if (gather > 0.0) {
        // 雨后（weather.pools）：干湿的分界宽，水光一大片一大片地过去，不是一块块亮斑
        let after = frame.wet.y;
        let spot = mix(smoothstep(0.4, 0.6, hollow), 0.8 * smoothstep(0.32, 0.78, mix(hollow, 0.5, smoothstep(0.01, 0.06, px))), after) * saturate(gn.y * 2.0 - 0.8);
        let wall = 1.0 - smoothstep(0.25, 0.75, gn.y);
        base *= 1.0 - gather * damp * (0.35 * wall + 0.2 * spot);
        orm.g = mix(orm.g, mix(orm.g * (1.0 - 0.68 * damp * film), mix(0.74, mix(0.27, 0.36, after), spot), damp * film), gather);
        dampK = damp * film * mix(1.0, 0.3 + 0.7 * spot, gather);
        sheen = mix(0.5, 1.0, gather * spot) * (1.0 - 0.38 * after * gather);
        n = normalize(mix(n, smoothN, 0.85 * dampK * saturate(n.y * 1.6 - 0.4)));
      } else {`
          : '{'
      }
      orm.g *= 1.0 - 0.68 * damp * film;
      dampK = damp * film;
      // 水把细坑填平：朝上的面水光连成片，不是一粒粒的白点
      n = normalize(mix(n, normalize(in.normal), 0.75 * dampK * saturate(n.y * 1.6 - 0.4)));
      }
    }`
    }
    // 贴图的三个通道：遮蔽、粗糙度、金属度，乘在材质的数上（没给贴图时是一张白的）
    ${
      o.skinned
        ? `let rough = clamp(material.params2.x * orm.g, 0.045, 1.0);
    let metal = saturate(material.params2.y * orm.b);
    let f0 = mix(vec3f(material.params2.z), base, metal);`
        : `var rough = clamp(material.params2.x * orm.g, 0.045, 1.0);
    rough = mix(mix(mix(rough, min(rough, ${o.kind === 'splat' ? '0.52' : '0.4'}), wetK), 0.07, puddle), 0.8, snowK);
    let metal = saturate(material.params2.y * orm.b) * (1.0 - snowK);
    let f0 = max(mix(vec3f(material.params2.z), base, metal), vec3f(max(0.03 * max(max(wetK, snowK), 2.8 * sheen * dampK), ${o.kind === 'splat' ? '0.05' : 'mix(0.24, 0.03, frame.skyShape.w)'} * puddle)));`
    }
    let diffuse = base * (1.0 - metal);
    // 顶点里烘的遮蔽和天光量的是同一件事（这儿看得到多少天）：skyLook.w = 1 时两样取暗的那个，不乘两遍——不然坡脚、崖根黑成一团
    // 边上的像素插值会插到 0..1 外面一点：只在两样取暗的那个时夹住，别的时候照旧不夹，画面不变
    let baked = mix(1.0, select(in.uvAo.z, saturate(in.uvAo.z), frame.skyLook.w > 0.0), frame.ambientSky.w);
    let ao = mix(baked, min(1.0, baked / max(sk.x, 1e-3)), frame.skyLook.w) * orm.r;
    // 树叶（roundNormals + subsurface）：一簇叶片朝哪边的都有，不能当成一整面朝着太阳的墙来照（迎光的树冠边会发白）——
    // 直射摊匀、减半；逆着光看时透出来的那一份偏黄绿
    let leaf = ${o.skinned ? 'false' : 'material.params5.x > 1.5 && material.params6.x > 0.0'};
${o.sheer ? `    let facing = dot(n, frame.lightDir.xyz);
    let sunK = shadowSoft(in.worldPos, select(-n, n, facing >= 0.0), in.clip.xy);
` : ''}    if (leaf) {
      let nl = dot(n, frame.lightDir.xyz);
      let lit = saturate(nl * 0.65 + 0.35) * 0.56;
      let through = material.params6.x * (0.5 + 1.8 * pow(saturate(dot(-v, frame.lightDir.xyz)), 4.0));
      color = diffuse * 0.3183 * (vec3f(lit) + vec3f(0.95, 1.0, 0.3) * through) * frame.lightColor.rgb * shadowSoft(in.worldPos, n, in.clip.xy);
    } else {
      // 地上积着水（weather.pools）的天是阴的：隔着云的太阳没有一个亮点，湿石板上不该有一汪刺眼的高光
      color = pbrDirect(n, v, frame.lightDir.xyz, rough, ${o.kind === 'pbr3' && !o.skinned && !o.mask && !o.soft ? 'f0 * (1.0 - 0.8 * min(frame.wet.y, 1.0))' : 'f0'}, diffuse) * frame.lightColor.rgb * ${sun};
    }
${o.sheer ? `    // 透光：光从背面照过来，散着透一份；迎着太阳看，顺着光的方向再亮一片。颜色比反光的那份深一点、艳一点。
    // 越密透得越少，遮满（1）时一点不透：同一件衣裳上半截不透明、下半截薄料，接缝两边一样亮
    let thin = min(1.4 - 1.4 * saturate(maskAlpha), 1.0);
    let glow = material.params9.y * thin * thin;
    if (glow > 0.0) {
      let deep = diffuse * mix(vec3f(1.0), diffuse / max(max(diffuse.r, max(diffuse.g, diffuse.b)), 1e-3), 0.6);
      color += deep * frame.lightColor.rgb * (glow * sunK * (saturate(-facing) + 0.9 * pow(saturate(dot(-v, frame.lightDir.xyz)), 6.0)));
      if (frame.lightInfo.x > 0.5) { color += deep * sheerLamps(n, in.worldPos) * glow; }
    }
` : ''}    if (frame.lightInfo.x > 0.5) { color += pbrPointLights(n, v, in.worldPos, rough, f0, diffuse); }
    let nv = max(dot(n, v), 1e-4);
    var hemi = mix(frame.ambientGround.rgb, frame.ambientSky.rgb, n.y * 0.5 + 0.5);
    // 有环境贴图：漫反射的环境光按 lightInfo.z 的比例取它最糊的那一级（2×2 的面），其余还是半球色
    if (frame.lightInfo.y > 1.5) {
      hemi = mix(hemi, textureSampleLevel(envMap, envSampler, n, frame.lightInfo.y - 2.0).rgb * frame.env.x, frame.lightInfo.z);
    }
    hemi = hemi * (sk.x${o.skinned ? '' : ' * skyTilt(n)'}) + sk.yzw;
    var fr = f0 + (max(vec3f(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
    if (frame.lightInfo.w > 0.5) {
      // 环境反射按能量守恒的算法（Karis 的解析近似）：粗糙的面斜着看也只多一点点，不会镶一圈白边。
      // 反射的方向被自己、被旁边的东西挡住的那一份也去掉
      let r4 = rough * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
      let a4 = min(r4.x * r4.x, exp2(-9.28 * nv)) * r4.x + r4.y;
      let ab = vec2f(-1.04, 1.04) * a4 + r4.zw;
      let so = saturate(pow(nv + ao * sk.x, exp2(-16.0 * rough - 1.0)) - 1.0 + ao * sk.x);
      fr = (f0 * ab.x + ab.y * saturate(50.0 * max(f0.r, max(f0.g, f0.b)))) * so;
    }
    ${
      o.skinned
        ? ''
        : `let frOpen = fr;
    // 反射的那个方向看不看得到天（skylight.mirror）：朝着崖的那边映出来的是黑的崖，不是天
    if (frame.skyShape.z > 0.0) {
      let rs = saturate((skylightAt(in.worldPos, reflect(-v, n)).x - frame.skyLook.z) / max(1.0 - frame.skyLook.z, 1e-3));
      fr *= mix(1.0, smoothstep(0.08, 0.6, rs), frame.skyShape.z);
    }`
    }
    color += (diffuse * hemi + fr * envRadiance(reflect(-v, n), rough) * ${o.skinned ? 'material.params2.w' : 'max(material.params2.w, max(puddle, max(wetK * 0.5, dampK * sheen)))'}) * ao;
    // 皮肤的透光（params6.x > 0 才算）：明暗交界往暗处多渗一截，渗过去的那一截偏红
    if (${when('skin', 'material.params6.x > 0.0 && !leaf')}) {
      let ndlS = dot(n, frame.lightDir.xyz);
      let wrapS = saturate((ndlS + 0.45) / 1.45);
      let seep = max(wrapS * wrapS - saturate(ndlS), 0.0);
      color += diffuse * vec3f(1.0, 0.32, 0.2) * frame.lightColor.rgb * (seep * material.params6.x * 0.3183 * shadowSoft(in.worldPos, n, in.clip.xy));
    }
    // 布料的绒面（params4.x > 0 才算）：主光一份，环境光按掠射角补一圈
    if (${when('sheen', 'material.params4.x > 0.0')}) {
      let sheenCol = mix(vec3f(1.0), base, 0.5) * material.params4.x;
      let sr = clamp(material.params4.y, 0.1, 1.0);
      color += sheenCol * frame.lightColor.rgb * (sheenDirect(n, v, frame.lightDir.xyz, sr) * ${sun});
      color += sheenCol * hemi * (pow(1.0 - nv, 3.0) * ao * 0.5);
    }
    // 发丝的高光（params4.z > 0 才算）：发丝的方向取"往下垂"在表面上的那一份（没有发流贴图时的近似）
    if (${when('hair', 'material.params4.z > 0.0')}) {
      var down = vec3f(0.0, -1.0, 0.0);
      ${o.kind === 'pbr' ? 'if (material.params5.x > 0.5 && material.params5.x < 1.5 && tmax > 1e-30) { down = tb * inverseSqrt(tmax); }' : ''}
      let tRaw = down - n * dot(down, n);
      if (dot(tRaw, tRaw) > 1e-4) {
        let hl = hairDirect(n, normalize(tRaw), v, frame.lightDir.xyz, rough, material.params4.w);
        color += (mix(vec3f(1.0), base * 4.0, 0.5) * (hl.x * 0.12) + base * (hl.y * 1.2)) * frame.lightColor.rgb * (material.params4.z * shadowSoft(in.worldPos, n, in.clip.xy));
      }
    }
    ${
      o.kind === 'pbr' && !o.skinned
        ? `// 灯纸（glowCore、glowTint）：火在当中——正对着眼睛的地方最亮，往边上暗；顶点色画的篾、上下两头的暗也压得住它
    if (abs(material.params7.x) + material.params7.y + material.params7.z > 0.0) {
      // 窗纸后头一片亮一片暗（glowPatch）
      var patches = 1.0;
      if (material.params7.z > 0.0) {
        let pq = in.worldPos * material.params7.w;
        patches = mix(1.0, 0.18 + 2.3 * smoothstep(0.25, 0.85, vnoise3(pq) * 0.7 + vnoise3(pq * 3.1 + 5.0) * 0.3), material.params7.z);
      }
      // glowCore 是负的：反过来，正对着眼睛的面透过去、偏暗，斜着的面和边棱亮——晶石、冰
      let core = select(mix(1.0, 0.3 + 1.15 * nv * sqrt(nv), material.params7.x), mix(1.0, 0.1 + 2.4 * (1.0 - nv) * (1.0 - nv), -material.params7.x), material.params7.x < 0.0);
      color += material.color2.rgb * patches * core * mix(vec3f(1.0), in.color.rgb, material.params7.y);
    } else { color += material.color2.rgb; }`
        : 'color += material.color2.rgb;'
    }
    // 屏幕空间反射的量：越光滑、越斜着看越多（合成遍按它把反射到的画面加上来）
    let mirror = ${o.skinned ? 'material.params3.z' : 'max(material.params3.z, max(wetK * saturate(n.y) * 0.5, puddle))'};
    if (${when('mirror', 'mirror > 0.0')}) {
      let gloss = 1.0 - rough;
      reflectAmt = mirror * gloss * gloss * max(fr.r, max(fr.g, fr.b)) * ao * (1.0 - fogAmount(in.worldPos));
    }
    ${
      o.skinned || o.mask || o.soft || o.omit?.has('weather')
        ? ''
        : `// 雨停了的地（weather.pools）：薄薄一层水光也映得出灯、亮着的窗和挡住天的屋子——同水面一样，映到东西的地方把天换掉
    if (frame.wet.y > 0.0 && dampK > 0.02) {
      let film = frame.wet.y * dampK * sheen * max(frOpen.r, max(frOpen.g, frOpen.b)) * smoothstep(0.55, 0.85, n.y) * ao;
      // 从 0 起连着往上走，水洼和水膜是同一个量的两头：隔着一道门槛的话，相邻两个像素一个映天一个映屋，碎成黑白点子
      let still = 0.03 + 0.97 * pow(1.0 - nv, 5.0);
      reflectAmt = 1.0 + max(mix(film, still, puddle) * (1.0 - fogAmount(in.worldPos)), 0.0);
      if (reflectAmt < 1.0015) { reflectAmt = 0.0; }
      if (film > 0.004 && frame.lightInfo.x > 0.5) { color += wetStreaks(normalize(mix(n, normalize(in.normal), 0.7)), v, in.worldPos) * (frame.wet.y * max(dampK * sheen, puddle) * smoothstep(0.55, 0.85, n.y) * (0.06 + 0.95 * pow(1.0 - nv, 3.0))); }
      // 颜色已经算完：交给合成遍的法线抹平八成。照原样一粒粒的凿痕去反射，灯影碎成一把撒开的亮点
      n = normalize(mix(n, normalize(in.normal), 0.82 * frame.wet.y * smoothstep(0.55, 0.85, n.y)));
    }`
    }
    ${o.skinned || o.omit?.has('weather') ? '' : '// 水洼：用映出来的画面换掉这里的颜色（1 以上 = 替换，和水面一样），不是往上加\n    if (puddle > 0.05' + (o.mask || o.soft ? '' : ' && !(frame.wet.y > 0.0 && dampK > 0.02)') + ') { reflectAmt = 1.0 + ' + (o.kind === 'splat' ? '0.3' : 'mix(0.72, 0.03 + 0.97 * pow(1.0 - nv, 5.0), frame.skyShape.w)') + ' * puddle * (1.0 - fogAmount(in.worldPos)); }'}
  }`
      : `if (material.params.z < 0.5) {
    // 明暗分界的笔触起伏：噪声跟着物体走（蒙皮网格用静止姿势的位置）
    // 只在曲面上起伏：平面上 N·L 处处相同，加噪声只会让整个面花掉
    let curved = saturate(ndlWidth * 250.0);
    // 平面上（curved = 0）、或者基调里关了笔触（toon.brush = 0）时这两次三维噪声的结果反正乘 0：不算
    var brush = 0.0;
    if (curved > 0.0 && frame.shadowParams.z != 0.0) {
      brush = (vnoise3(in.localPos * 9.0) * 0.65 + vnoise3(in.localPos * 23.0 + 5.0) * 0.35 - 0.5) * curved;
    }
    let sh = toonShade(base, n, in.worldPos, in.uvAo.z, ndlWidth, brush);
    color = sh.color;
    if (frame.lightInfo.x > 0.5) {
      color += base * pointLights(n, in.worldPos) * mix(1.0, in.uvAo.z, frame.ambientSky.w);
    }
    if ((inst.misc.y & 2u) != 0u) {
      // 边缘光：只在受光一侧的轮廓上亮一条
      let v = normalize(frame.cameraPos.xyz - in.worldPos);
      let f = 1.0 - saturate(dot(n, v));
      let rim = smoothstep(frame.rim.w, frame.rim.w + frame.flashColor.w, f) * sh.lit;
      color += mix(base, vec3f(1.0), 0.4) * frame.rim.rgb * (rim * material.color2.a);
    }
  }`
  }

  let cov = coverage(in.localPos, in.slot, in.clip.xy);
  color = mix(color, fxColor(inst.misc.w, frame.dissolveColor.rgb), cov.y);
  // 受击闪分两段（flash 为正 = 打中别人的闪色，为负 = 自己挨打的闪色）：
  //  平涂：向闪色混，量按 flash⁴ 走——只有最强的一两帧接近整块平涂（最多混到 shadowParams.w），退得很快；
  //  提亮：其余时间在原色上乘着加亮（flash × (1 − flash)），明暗、贴图、内部墨线都留着。
  // 一群敌人同时闪的时候不会整团抹成和纸色地面一样的平面
  let flashAmt = saturate(abs(inst.fx.x));
  let flashTint = fxColor(inst.misc.w >> 16u, select(frame.flashColor.rgb, frame.hurtColor.rgb, inst.fx.x < 0.0));
  let flashFlat = flashAmt * flashAmt;
  color = mix(color, flashTint, flashFlat * flashFlat * frame.shadowParams.w);
  color += color * flashTint * (flashAmt * (1.0 - flashAmt) * 2.0);
  color = hazed(mix(color, frame.fogColor.rgb, fogAmount(in.worldPos)), in.worldPos);

  ${o.sheer ? `// 薄料：颜色按遮住几成 × 权重累加，遮住几成另记一张。褶的侧面、轮廓斜着看，变密
  var hide = sheerCover(maskAlpha * mix(weave, 1.0, saturate(maskAlpha)), dot(normalize(in.normal), normalize(frame.cameraPos.xyz - in.worldPos)));
  hide *= select(inst.fx.z, cov.x, inst.fx.y > 0.0);
  let w = hide * sheerWeight(1.0 / in.clip.w);
  var out: FsOut;
  out.color = vec4f(clamp(color, vec3f(0.0), vec3f(32.0)) * w, w);
  out.reveal = hide;
  return out;
}
` : `// 描边模式：2 = 全部走边缘检测；3 = 混合，标了外壳的实例不参与边缘检测
  let mode = frame.outline.z;
  let edgeOn = mode > 1.5 && (mode < 2.5 || (inst.misc.y & 1u) == 0u);
  // 标了不描折线的实例（密排的木桩、茅草）不写法线：边缘检测只剩深度和物体 id 两路
  let vn = select((frame.view * vec4f(n, 0.0)).xy, vec2f(0.0), (inst.misc.y & 4u) != 0u);
  var out: FsOut;
  out.color = vec4f(color, min(maskAlpha, cov.x));${clip}
  // 法线 xy（视图空间）, 1/深度, 物体 id（0 = 不描边）
  // 物体 id 取负 = "只描外轮廓"：合成遍对这种像素不做深度边检测，只剩它和别的物体之间的 id 边
  let idSign = select(1.0, -1.0, (inst.misc.y & 8u) != 0u);
  // 不做边缘检测（描边模式 none / hull）时第四路改放反射的量：两样不同时用
  out.gbuf = vec4f(vn, in.clip.w, select(select(0.0, reflectAmt, mode < 1.5), inst.fx.w * idSign, edgeOn));
  // 不印投影贴花的（角色）：这一帧有贴花时第四路写成 −1 − 反射的量，贴花见了负的就跳过
  if (frame.fxInfo.x > 0.5 && mode < 1.5 && (inst.misc.y & 16u) != 0u) { out.gbuf.a = -1.0 - reflectAmt; }
  return out;
}
`}`;
}

/** splat 的取样：挑量最大的三种料，按"量 + 高度"决胜；陡的地方换成从侧面投影的崖料 */
const SPLAT_SAMPLE = /* wgsl */ `let gn = normalize(in.normal);
  let wpos = in.worldPos;
  let cuv = (wpos.xz - splat.rect.xy) * splat.rect.zw;
  let ca = textureSample(controlA, controlSampler, cuv);
  let cb = textureSample(controlB, controlSampler, cuv);
  let cc = textureSample(controlC, controlSampler, cuv);
  let sharper = exp2(frame.fxInfo.w);
  let gdx = dpdx(wpos) * sharper;
  let gdy = dpdy(wpos) * sharper;
  // 交界咬得不齐：一粒粒的噪声加在量上（只在两种料都有的地方起作用）
  let bite = (vnoise2(wpos.xz * splat.misc2.x) * 0.6 + vnoise2(wpos.xz * splat.misc2.x * 2.7 + 5.1) * 0.4 - 0.5);
  var wts = array<f32, 8>(ca.x, ca.y, ca.z, ca.w, cb.x, cb.y, cb.z, cb.w);
  var pick = vec3i(0, 0, 0);
  var amt = vec3f(-1.0, -1.0, -1.0);
  for (var i = 0; i < 8; i++) {
    let w0 = wts[i];
    let w = w0 + bite * w0 * (1.0 - w0) * 1.6 * select(-1.0, 1.0, (i & 1) == 0);
    if (w > amt.x) { amt = vec3f(w, amt.xy); pick = vec3i(i, pick.xy); }
    else if (w > amt.y) { amt = vec3f(amt.x, w, amt.y); pick = vec3i(pick.x, i, pick.y); }
    else if (w > amt.z) { amt.z = w; pick.z = i; }
  }
  var alb: array<vec4f, 3>;
  var srf: array<vec4f, 3>;
  var hs = vec3f(-9.0);
  for (var k = 0; k < 3; k++) {
    if (amt[k] < 0.02) { alb[k] = vec4f(0.0); srf[k] = vec4f(0.5, 0.5, 1.0, 1.0); continue; }
    let layer = pick[k];
    let sc = splat.scale[layer >> 2][layer & 3];
    // 每种料转一个角度，几种料的格子不会叠在同一条线上
    let an = f32(layer) * 0.61;
    let rc = vec2f(cos(an), sin(an));
    let q = vec2f(wpos.x * rc.x - wpos.z * rc.y, wpos.x * rc.y + wpos.z * rc.x) * sc;
    let qx = vec2f(gdx.x * rc.x - gdx.z * rc.y, gdx.x * rc.y + gdx.z * rc.x) * sc;
    let qy = vec2f(gdy.x * rc.x - gdy.z * rc.y, gdy.x * rc.y + gdy.z * rc.x) * sc;
    // 去重复：按一层低频噪声把整张图错开着取，相邻两种错法在交界处混（按高度咬，看不出接缝）；大多数像素只取一份
    let tn = vnoise2(wpos.xz * 0.42 + f32(layer) * 17.3) * 9.0;
    let ti = floor(tn);
    let tf = tn - ti;
    let oa = vec2f(hash21(vec2f(ti, f32(layer))), hash21(vec2f(ti + 31.7, f32(layer))));
    let ob = vec2f(hash21(vec2f(ti + 1.0, f32(layer))), hash21(vec2f(ti + 32.7, f32(layer))));
    let second = tf > 0.5;
    let q1 = q + select(oa, ob, tf > 0.85);
    var a0 = textureSampleGrad(splatAlbedo, baseSampler, q1, layer, qx, qy);
    var s0 = textureSampleGrad(splatSurface, baseSampler, q1, layer, qx, qy);
    if (second && tf <= 0.85) {
      let a1 = textureSampleGrad(splatAlbedo, baseSampler, q + ob, layer, qx, qy);
      let s1 = textureSampleGrad(splatSurface, baseSampler, q + ob, layer, qx, qy);
      let tk0 = smoothstep(0.3, 0.7, (tf - 0.5) / 0.35 + (a1.a - a0.a) * 0.6);
      a0 = mix(a0, a1, tk0);
      s0 = mix(s0, s1, tk0);
    }
    // 同一张图放大再取一遍：远看有成片的深浅，看不出一格格重复
    let mac = textureSampleGrad(splatAlbedo, baseSampler, q * 0.137 + 0.31, layer, qx * 0.137, qy * 0.137).a;
    a0 = vec4f(a0.rgb * splat.tint[layer >> 2][layer & 3] * mix(1.0, 0.45 + 1.1 * mac, splat.misc.w), a0.a);
    let nl = (s0.xy * 2.0 - 1.0);
    // 法线跟着料一起转回世界的 x、z
    s0 = vec4f(nl.x * rc.x + nl.y * rc.y, -nl.x * rc.y + nl.y * rc.x, s0.zw);
    alb[k] = a0;
    srf[k] = s0;
    hs[k] = amt[k] * 1.6 + a0.a * smoothstep(0.02, 0.25, amt[k]);
  }
  let top = max(hs.x, max(hs.y, hs.z)) - splat.misc.z;
  var bw = max(hs - top, vec3f(0.0));
  bw = bw / max(bw.x + bw.y + bw.z, 1e-4);
  var tex = alb[0] * bw.x + alb[1] * bw.y + alb[2] * bw.z;
  var sfc = srf[0] * bw.x + srf[1] * bw.y + srf[2] * bw.z;
  let hBlend = tex.a;
  let ns = material.params3.x;
  var n = normalize(gn + vec3f(sfc.x, 0.0, sfc.y) * ns);
  let steep = 1.0 - smoothstep(splat.misc.y - 0.12, splat.misc.y + 0.06, gn.y + bite * 0.14);
  if (splat.misc.x >= 0.0) {
    let cl = i32(splat.misc.x);
    let cs = splat.scale[cl >> 2][cl & 3];
    let tw = abs(gn.x) / max(abs(gn.x) + abs(gn.z), 1e-4);
    let cx = textureSampleGrad(splatAlbedo, baseSampler, wpos.zy * cs, cl, gdx.zy * cs, gdy.zy * cs);
    let cz = textureSampleGrad(splatAlbedo, baseSampler, wpos.xy * cs, cl, gdx.xy * cs, gdy.xy * cs);
    let sx0 = textureSampleGrad(splatSurface, baseSampler, wpos.zy * cs, cl, gdx.zy * cs, gdy.zy * cs);
    let sz0 = textureSampleGrad(splatSurface, baseSampler, wpos.xy * cs, cl, gdx.xy * cs, gdy.xy * cs);
    let side = mix(cz, cx, tw);
    let ss = mix(sz0, sx0, tw);
    let nx = (sx0.xy * 2.0 - 1.0) * ns;
    let nz = (sz0.xy * 2.0 - 1.0) * ns;
    let cn = normalize(gn + mix(vec3f(nz.x, nz.y, 0.0), vec3f(0.0, nx.y, nx.x), tw));
    tex = mix(tex, vec4f(side.rgb * splat.tint[cl >> 2][cl & 3], side.a), steep);
    sfc = vec4f(sfc.xy, mix(sfc.z, ss.z, steep), mix(sfc.w, ss.w, steep));
    n = normalize(mix(n, cn, steep));
  }
  tex = vec4f(tex.rgb * (cc.b * 2.0), 1.0);
  var orm = vec3f(sfc.w, sfc.z, 0.0);`;

/** splat 自己的积水、湿、雪（controlC），接在天气那一段后面：和天气的取大的 */
const SPLAT_WET = /* wgsl */ `
  {
    let flatK = smoothstep(0.93, 0.985, normalize(in.normal).y);
    let wp2 = in.worldPos.xz;
    let sn = smoothstep(0.35, 0.6, cc.a + (hBlend - 0.5) * 0.5 + bite * 0.35) * smoothstep(0.35, 0.7, n.y);
    base = mix(base, vec3f(0.56, 0.6, 0.68) * ${SNOW_TONE('wp2')}, sn);
    n = normalize(mix(n, vec3f(bite * 0.16, 1.0, -bite * 0.13), sn * 0.7));
    snowK = max(snowK, sn);
    let w2 = saturate(cc.g + smoothstep(0.1, 0.5, cc.r) * 0.8) * (1.0 - sn);
    base *= mix(1.0, 0.52, w2 * (1.0 - wetK));
    wetK = max(wetK, w2);
    // 水面的高度和料的高度比：先漫石头缝，再漫石头顶
    let pd = smoothstep(0.0, 0.34, cc.r * 1.25 - 0.2 - hBlend * 0.75) * flatK * (1.0 - sn);
    if (pd > 0.0) {
      let tk = frame.cameraPos.w * 0.6;
      let rp = vec2f(vnoise2(wp2 * 3.1 + vec2f(tk, 3.0)), vnoise2(wp2 * 3.1 + vec2f(7.0, -tk))) - 0.5;
      n = normalize(mix(n, vec3f(rp.x * 0.035, 1.0, rp.y * 0.035), pd * 0.96));
      base *= 1.0 - splat.misc2.y * pd;
      puddle = max(puddle, pd);
    }
  }`;

/** 全屏三角形顶点着色器 */
const FULLSCREEN_VS = /* wgsl */ `
struct FsIn {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};
@vertex
fn vs(@builtin(vertex_index) i: u32) -> FsIn {
  var out: FsIn;
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  out.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(p.x, 1.0 - p.y);
  return out;
}
`;

/**
 * 主遍里垫的天（post.skyEdges，多重采样时）：天本来在合成遍才画，只画在什么都没有的像素上；
 * 树梢、绳子、正在淡出的东西只盖住几个采样点，剩下的就把清屏色（雾的颜色）混了进来，衬着亮天是一圈蓝点子。
 * 不透明的画完以后在没盖到的采样点上补天的颜色，解析出来边上混的才是天。深度、G 缓冲不写：整个空着的像素照旧由合成遍画
 */
export const SKY_FILL_SHADER = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}
struct SkyIn {
  @builtin(position) pos: vec4f,
  @location(0) ray: vec3f,
};
@vertex
fn vs(@builtin(vertex_index) i: u32) -> SkyIn {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var out: SkyIn;
  out.pos = vec4f(p, 1.0, 1.0);
  out.ray = (frame.invView * vec4f(p.x / frame.proj[0][0], p.y / frame.proj[1][1], -1.0, 0.0)).xyz;
  return out;
}
@fragment
fn fs(in: SkyIn) -> @location(0) vec4f {
  return vec4f(textureSampleLevel(envMap, envSampler, normalize(in.ray), 0.0).rgb * frame.skyBounce.w, 1.0);
}`;

/** 后处理 uniform 的浮点数个数 */
export const POST_FLOATS = 72;
export const POST = {
  edge: 0,
  ink: 4,
  grade: 8,
  levelsLow: 12,
  levelsHigh: 16,
  vignetteColor: 20,
  vignette: 24,
  misc: 28,
  edgeTint: 32,
  keep: 36,
  edgeInner: 40,
  edgeContour: 44,
  ao: 48,
  sky: 52,
  volume: 56,
  ssr: 60,
  local: 64,
  occlusion: 68,
} as const;

/** 后处理的绑定。第二张贴图：合成遍是 G 缓冲，最终遍是泛光 */
const postBindings = (second: 'gbufTex' | 'bloomTex'): string => /* wgsl */ `
struct Post {
  edge: vec4f,           // 线宽（像素）, 深度阈值, 法线阈值, 不透明度（0 = 关）
  ink: vec4f,            // rgb 墨色, w 线宽起伏
  grade: vec4f,          // 曝光, 对比度, 饱和度, 色板重映射强度
  levelsLow: vec4f,      // rgb 最暗处落到的颜色（显示空间）
  levelsHigh: vec4f,     // rgb 最亮处落到的颜色（显示空间）
  vignetteColor: vec4f,  // rgb
  vignette: vec4f,       // 强度, 内径, 外径, 最终遍做不做 FXAA（主遍 1 采样时为 1）
  misc: vec4f,           // 纸纹强度, 泛光强度（0 = 关）, 留色那一片的饱和度, 色调映射（0 软夹, 1 电影式）
  edgeTint: vec4f,       // 四边的色晕（挨打的朱砂边）：rgb 显示空间的颜色, w 强度（0 = 关）
  keep: vec4f,           // 留色（去饱和时放过一种色相）：rgb 显示空间的颜色, w 色相半宽的余弦（0 = 关）
  edgeInner: vec4f,      // 内部线：法线边强度, 深度边强度, 远近比例降到多少开始淡, 降到多少淡没（开始 > 淡没）
  edgeContour: vec4f,    // 算轮廓（不跟内部线一起淡）的阈值：x 深度边的相对断开, y 法线边的法线差（0 = 这一路全算内部线）, zw 未用
  ao: vec4f,             // 环境遮蔽：强度（0 = 关）, 半径（米）, 多远之外不算（米）, 接触阴影的强度（0 = 关）
  sky: vec4f,            // 天空：把环境贴图画在没有东西的像素上的亮度（0 = 不画，留清屏色）, 屏幕扭曲的强度倍数（0 = 这一帧没有扭曲，最终遍不取偏移缓冲）, 星星的亮度, 遮蔽算法线时跨几个像素（aoStep）
  volume: vec4f,         // 体积光：强度（0 = 关）, 最远算到多远（米）, 前向散射的偏向 g（0 均匀 … 0.9 只在逆光处亮）, 雾顶的高度（米，0 = 不随高度变）
  ssr: vec4f,            // 屏幕空间反射：强度（0 = 关）, 反射线最远走多远（米）, 画面里的东西当多厚（米）, 小半径遮蔽的强度（0 = 关）
  local: vec4f,          // 局部曝光：中灰以下压掉多少反差, 中灰以上压掉多少, 最多几档, 小半径遮蔽的半径（米）
  occlusion: vec4f,      // 遮蔽怎么用：1 = 单独一遍、糊过、只压环境光（0 = 原来的：乘在整个颜色上）, 直射光也压几成, 其余未用
};
@group(1) @binding(0) var colorTex: texture_2d<f32>;
@group(1) @binding(1) var ${second}: texture_2d<f32>;
@group(1) @binding(2) var linearSampler: sampler;
@group(1) @binding(3) var<uniform> post: Post;
`;

/** 屏幕空间的遮蔽和接触阴影：合成遍（缺省）和单独的遮蔽遍共用 */
const OCCLUSION_FNS = /* wgsl */ `/** 屏幕上一点（uv）和它的 1/深度 → 视图空间的位置 */
fn viewAt(uv: vec2f, invDepth: f32) -> vec3f {
  let z = 1.0 / invDepth;
  return vec3f((uv.x * 2.0 - 1.0) * z / frame.proj[0][0], (1.0 - uv.y * 2.0) * z / frame.proj[1][1], -z);
}
/**
 * 屏幕空间的环境遮蔽：在这个像素周围按一个转过的螺旋取 10 个点，看有多少挡在它的切平面上方。
 * 法线从深度现算（G 缓冲里的法线有的实例不写）。jitter 0..1 = 螺旋转多少：缺省的用法没有另做模糊，每个像素转角不同，噪声由抗锯齿和泛光吃掉一些
 */
fn ambientOcclusion(uv: vec2f, jitter: f32) -> f32 {
  let c = textureSampleLevel(gbufTex, linearSampler, uv, 0.0).b;
  if (c <= 0.0) { return 1.0; }
  let p = viewAt(uv, c);
  if (-p.z > post.ao.z) { return 1.0; }
  // 跨几个像素：缺省 1；长焦镜头给大一些，见 settings.ts 的 aoStep
  let px = frame.viewport.zw * post.sky.w;
  let slack = select(0.0, 1.0 / (c * 2048.0), post.sky.w > 1.0);
  // 法线：左右、上下各取离得近的那一侧做差，物体的边上不串到背景去
  let l = textureSampleLevel(gbufTex, linearSampler, uv - vec2f(px.x, 0.0), 0.0).b;
  let r = textureSampleLevel(gbufTex, linearSampler, uv + vec2f(px.x, 0.0), 0.0).b;
  let u = textureSampleLevel(gbufTex, linearSampler, uv - vec2f(0.0, px.y), 0.0).b;
  let d = textureSampleLevel(gbufTex, linearSampler, uv + vec2f(0.0, px.y), 0.0).b;
  let dx = select(viewAt(uv + vec2f(px.x, 0.0), r) - p, p - viewAt(uv - vec2f(px.x, 0.0), l), abs(l - c) < abs(r - c) && l > 0.0);
  let dy = select(viewAt(uv + vec2f(0.0, px.y), d) - p, p - viewAt(uv - vec2f(0.0, px.y), u), abs(u - c) < abs(d - c) && u > 0.0);
  var n = normalize(cross(dy, dx));
  if (n.z < 0.0) { n = -n; }
  // G 缓冲里写了法线的像素用它（着色用的那根法线，不受深度精度的影响）；没写的（xy 都是 0：标了不描折线的实例、
  // 正对着镜头的面）还用上面从深度算的
  let gn = textureSampleLevel(gbufTex, linearSampler, uv, 0.0).rg;
  let g2 = dot(gn, gn);
  if (g2 > 1e-4 && g2 < 1.0) { n = vec3f(gn, sqrt(1.0 - g2)); }
  // 半径换成屏幕上的大小（uv）；太小（远处）就不算了
  let radius = post.ao.y;
  let ruv = vec2f(frame.proj[0][0], frame.proj[1][1]) * (0.5 * radius * c);
  if (ruv.y < frame.viewport.w * 2.0) { return 1.0; }
  let a = jitter * 6.2831853;
  var occ = 0.0;
  for (var i = 0; i < 10; i++) {
    let fi = f32(i) + 0.5;
    let rad = sqrt(fi / 10.0);
    let th = fi * 2.3999632 + a;
    let suv = uv + vec2f(cos(th), sin(th)) * rad * ruv;
    let sd = textureSampleLevel(gbufTex, linearSampler, suv, 0.0).b;
    if (sd <= 0.0) { continue; }
    let v = viewAt(suv, sd) - p;
    let dist = length(v);
    // 抬出切平面多少（按距离归一），太远的不算
    let h = max((dot(n, v) - slack) / max(dist, 1e-4) - 0.12, 0.0);
    occ += h * saturate(1.0 - dist / (radius * 1.5));
  }
  var open = saturate(1.0 - post.ao.x * occ / 10.0 * 2.2);
  // 小半径的那一圈（缺省关）：只在近处，十几厘米以内的凹处
  let near = post.ssr.w * saturate((24.0 + p.z) / 8.0);
  if (near > 0.0) {
    let small = post.local.w;
    let suvR = vec2f(frame.proj[0][0], frame.proj[1][1]) * (0.5 * small * c);
    var fine = 0.0;
    for (var i = 0; i < 8; i++) {
      let fi = f32(i) + 0.5;
      let th = fi * 2.3999632 + a * 1.7;
      let suv = uv + vec2f(cos(th), sin(th)) * sqrt(fi / 8.0) * suvR;
      let sd = textureSampleLevel(gbufTex, linearSampler, suv, 0.0).b;
      if (sd <= 0.0) { continue; }
      let v = viewAt(suv, sd) - p;
      let dist = length(v);
      // 半精度深度一级的高差不算
      let h = max((dot(n, v) + p.z / 1024.0) / max(dist, 1e-4) - 0.1, 0.0);
      fine += h * saturate(1.0 - dist / (small * 1.5));
    }
    open *= saturate(1.0 - near * fine / 8.0 * 2.0);
  }
  return open;
}
/** 视图空间的一点 → 屏幕 uv */
fn uvOf(p: vec3f) -> vec2f {
  return vec2f(0.5 + 0.5 * p.x * frame.proj[0][0] / -p.z, 0.5 - 0.5 * p.y * frame.proj[1][1] / -p.z);
}
/**
 * 接触阴影：从这个像素朝主光走一小段（半米上下），看屏幕上有没有东西挡着——阴影贴图分辨率够不着的小东西
 *（缸、石墩、草丛、人的脚）贴地的那一圈影子。只在近处算；背光的面不算（本来就不受主光）。返回主光被挡掉多少（0..1）
 */
fn contactShadow(uv: vec2f, jitter: f32) -> f32 {
  let c = textureSampleLevel(gbufTex, linearSampler, uv, 0.0).b;
  if (c <= 0.0) { return 0.0; }
  let p = viewAt(uv, c);
  let far = 70.0;
  if (-p.z > far) { return 0.0; }
  // 和环境遮蔽一样隔三个像素取、有法线缓冲就用它：贴着取的话，半精度深度的台阶让法线一道一道地跳，斜着看的墙上一排竖条
  let px = frame.viewport.zw * 3.0;
  let l = textureSampleLevel(gbufTex, linearSampler, uv - vec2f(px.x, 0.0), 0.0).b;
  let r = textureSampleLevel(gbufTex, linearSampler, uv + vec2f(px.x, 0.0), 0.0).b;
  let u = textureSampleLevel(gbufTex, linearSampler, uv - vec2f(0.0, px.y), 0.0).b;
  let d = textureSampleLevel(gbufTex, linearSampler, uv + vec2f(0.0, px.y), 0.0).b;
  let dx = select(viewAt(uv + vec2f(px.x, 0.0), r) - p, p - viewAt(uv - vec2f(px.x, 0.0), l), abs(l - c) < abs(r - c) && l > 0.0);
  let dy = select(viewAt(uv + vec2f(0.0, px.y), d) - p, p - viewAt(uv - vec2f(0.0, px.y), u), abs(u - c) < abs(d - c) && u > 0.0);
  var n = normalize(cross(dy, dx));
  if (n.z < 0.0) { n = -n; }
  let gn = textureSampleLevel(gbufTex, linearSampler, uv, 0.0).rg;
  let g2 = dot(gn, gn);
  if (g2 > 1e-4 && g2 < 1.0) { n = vec3f(gn, sqrt(1.0 - g2)); }
  let L = normalize((frame.view * vec4f(frame.lightDir.xyz, 0.0)).xyz);
  let ndl = dot(n, L);
  if (ndl < 0.08) { return 0.0; }
  // 走多长：近处半米，远一些的地方按距离放长一点（不然一步还不到一个像素）
  let len = 0.45 + 0.02 * -p.z;
  let j = jitter;
  var occ = 0.0;
  for (var i = 0; i < 12; i++) {
    let t = (f32(i) + j + 0.5) / 12.0;
    let s = p + n * (0.012 * -p.z + 0.01) + L * (len * t);
    let suv = uvOf(s);
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) { break; }
    let sd = textureSampleLevel(gbufTex, linearSampler, suv, 0.0).b;
    if (sd <= 0.0) { continue; }
    // 光线上这一点比画面里的东西深多少：深一点点 = 被它挡住；深太多 = 那是前面很远的东西，不算
    let dz = -s.z - 1.0 / sd;
    if (dz > 0.004 * -s.z && dz < 0.5) { occ = max(occ, 1.0 - 0.6 * t); }
  }
  return occ * saturate((far - -p.z) / 15.0) * smoothstep(0.08, 0.25, ndl);
}
`;

/**
 * 遮蔽遍（post.aoMode = 'ambient' 才跑）：半分辨率算一遍，合成遍里按深度糊 4 × 4 再用。
 * 螺旋的转角按 4 × 4 的格子排，正好一格糊一圈，噪点抵干净。r = 露着几成, g = 接触阴影, b = 1/深度
 */
export const OCCLUSION_SHADER = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}${postBindings('gbufTex')}${NOISE}${FULLSCREEN_VS}
${OCCLUSION_FNS}
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  // 取这一格里左上那个像素的正中：四个像素的正当中取出来是平均的深度，物体边上会冒出一圈半空中的点
  let uv = (floor(in.pos.xy) * 2.0 + 0.5) * frame.viewport.zw;
  let c = textureSampleLevel(gbufTex, linearSampler, uv, 0.0).b;
  if (c <= 0.0) { return vec4f(1.0, 0.0, 0.0, 1.0); }
  let cell = vec2u(in.pos.xy) & vec2u(3u);
  let jitter = (f32((cell.x * 5u + cell.y * 11u + (cell.x ^ cell.y) * 3u) & 15u) + 0.5) / 16.0;
  var open = 1.0;
  var contact = 0.0;
  if (post.ao.x > 0.0) { open = ambientOcclusion(uv, jitter); }
  if (post.ao.w > 0.0) { contact = contactShadow(uv, jitter); }
  return vec4f(open, contact, c, 1.0);
}
`;

/** 合成遍：把边缘检测的墨线叠到已解析的 HDR 颜色上（雾里的线跟着淡） */
export const COMPOSITE_SHADER = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}${postBindings('gbufTex')}${NOISE}${FOG}${FULLSCREEN_VS}
@group(2) @binding(0) var occlusionTex: texture_2d<f32>;
@group(3) @binding(0) var mirrorTex: texture_2d<f32>;
fn pairWeight(p: vec4f, q: vec4f) -> f32 {
  // 一对采样里离相机近的那个决定要不要描：id 为 0 的物体（外壳描边的角色、淡出中的摆件）不描
  let id = select(p.a, q.a, q.b > p.b);
  return step(0.004, abs(id));
}
${OCCLUSION_FNS}/**
 * 遮蔽只该挡环境光：太阳、灯直接照着的地方不该因为旁边有条缝就发灰。颜色里环境光占几成没有另存，这里照这个像素的位置、法线
 * 把各路光重估一遍——底色在比值里约掉了，不用知道。自己发光的（灯纸）比估出来的亮得多，遮蔽跟着就轻；雾那一份不动
 */
fn applyOcclusion(color: vec3f, uv: vec2f) -> vec3f {
  let g = textureSampleLevel(gbufTex, linearSampler, uv, 0.0);
  if (g.b <= 0.0) { return color; }
  // 半分辨率的那张：周围 4 × 4 个，深度差得多的不算
  let dim = vec2f(textureDimensions(occlusionTex));
  let base = floor(uv * dim - 0.5);
  var sum = vec2f(0.0);
  var wsum = 1e-4;
  for (var k = 0; k < 4; k++) {
    let at = (base + vec2f(f32(k & 1), f32(k >> 1)) * 2.0) / dim;
    let z = textureGather(2, occlusionTex, linearSampler, at);
    let w = max(vec4f(1.0) - abs(z / g.b - 1.0) * 14.0, vec4f(0.002)) * step(vec4f(1e-7), z);
    sum += vec2f(dot(textureGather(0, occlusionTex, linearSampler, at), w), dot(textureGather(1, occlusionTex, linearSampler, at), w));
    wsum += w.x + w.y + w.z + w.w;
  }
  let open = select(1.0, sum.x / wsum, wsum > 1e-3);
  let contact = select(0.0, sum.y / wsum, wsum > 1e-3) * post.ao.w;
  if (open > 0.996 && contact < 0.004) { return color; }
  let grey = vec3f(0.2126, 0.7152, 0.0722);
  let pos = (frame.invView * vec4f(viewAt(uv, g.b), 1.0)).xyz;
  let n = normalize((frame.invView * vec4f(g.xy, sqrt(max(1.0 - dot(g.xy, g.xy), 0.0)), 0.0)).xyz);
  var hemi = mix(frame.ambientGround.rgb, frame.ambientSky.rgb, n.y * 0.5 + 0.5);
  if (frame.lightInfo.y > 1.5) { hemi = mix(hemi, textureSampleLevel(envMap, envSampler, n, frame.lightInfo.y - 2.0).rgb * frame.env.x, frame.lightInfo.z); }
  let sk = skylightAt(pos, n);
  let amb = dot(hemi * (sk.x * skyTilt(n)) + sk.yzw, grey);
  var sun = dot(frame.lightColor.rgb, grey) * saturate(dot(n, frame.lightDir.xyz));
  if (sun > 0.0 && frame.ambientGround.w > 0.5) {
    let sp = shadowPick(pos, n, 0);
    if (sp.layer >= 0) { sun *= textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv, sp.layer, sp.depth); }
  }
  var lamps = 0.0;
  if (frame.lightInfo.x > 0.5) {
    let cell = lightCell(pos);
    for (var j = 0u; j < cell.y; j++) {
      let l = pointLightData[lightGridData[cell.x + j]];
      let d = l.posRadius.xyz - pos;
      let d2 = dot(d, d);
      let k = saturate(1.0 - d2 / (l.posRadius.w * l.posRadius.w));
      lamps += dot(l.color.rgb, grey) * k * k * lampFocus(l.color.w, 1.0 - k) * saturate(dot(n, d) * inverseSqrt(max(d2, 1e-6)));
    }
  }
  let fog = fogAmount(pos);
  let lit = max(color - frame.fogColor.rgb * fog, vec3f(0.0));
  let all = max(max(amb + sun + lamps, dot(lit, grey) / max(1.0 - fog, 0.05)), 1e-5);
  let cut = (1.0 - open) * mix(amb / all, 1.0, post.occlusion.y) + contact * sun / all;
  return color - lit * min(cut, 1.0);
}
/**
 * 屏幕空间反射：从这个像素沿反射方向在视图空间里一步步走，每一步投回屏幕、和那里的深度比，
 * 钻到画面里某个表面后面（又没钻太深）就算打中，再二分几次找准，取那里的颜色。
 * 只能反射画面里看得见的东西：反射线出了屏幕、朝相机回来、打中的地方在屏幕边上，都淡掉；淡掉的部分材质自己的环境反射还在
 */
fn screenReflection(uv: vec2f, fragPos: vec2f, g: vec4f) -> vec4f {
  let p = viewAt(uv, g.b);
  let n = vec3f(g.xy, sqrt(max(1.0 - dot(g.xy, g.xy), 0.0)));
  let r = reflect(normalize(p), n);
  // 相机朝 −z 看：r.z 为正是朝相机回来
  var fade = saturate(1.0 - r.z * 4.0);
  if (fade <= 0.0) { return vec4f(0.0); }
  let maxDist = post.ssr.y;
  // 起点沿法线抬一点（免得打中自己）；步长按离相机多远起步，越走越大
  let origin = p + n * (0.02 - p.z * 0.003);
  var stepLen = max(0.04, -p.z * 0.02);
  // 雨后的地（weather.pools）：一整片都在映，不抖起点——抖了相邻两个像素一个打中、一个漏掉，成一片黑白点子；
  // 步子的涨幅按"二十八步正好走到头"来定，近处的石板也映得到街对面
  let calm = frame.wet.y > 0.0;
  let grow = select(1.12, 1.084 + 0.0545 * max(log(maxDist / stepLen * 0.01), 0.0), calm);
  var t = stepLen * select(0.35 + ign(fragPos + frame.fxInfo.z), 0.8, calm);
  var prevT = 0.0;
  var hitT = -1.0;
  for (var i = 0; i < 28; i++) {
    let q = origin + r * t;
    if (q.z > -0.05 || t > maxDist) { break; }
    let quv = uvOf(q);
    if (quv.x < 0.0 || quv.x > 1.0 || quv.y < 0.0 || quv.y > 1.0) { break; }
    let sd = textureSampleLevel(gbufTex, linearSampler, quv, 0.0).b;
    if (sd > 0.0) {
      // 正 = 反射线已经到了画面里那个表面的后面
      let behind = -q.z - 1.0 / sd;
      // 越远当得越厚：远处的反射线常从树缝里漏到墙后头，漏掉的那一点会露出亮天，成片闪点
      if (behind > 0.0 && behind < post.ssr.z * (1.0 - q.z * 0.04) + stepLen) {
        var lo = prevT;
        var hi = t;
        for (var k = 0; k < 5; k++) {
          let mid = (lo + hi) * 0.5;
          let m = origin + r * mid;
          let md = textureSampleLevel(gbufTex, linearSampler, uvOf(m), 0.0).b;
          if (md > 0.0 && -m.z - 1.0 / md > 0.0) { hi = mid; } else { lo = mid; }
        }
        hitT = hi;
        break;
      }
    }
    prevT = t;
    stepLen *= grow;
    t += stepLen;
  }
  if (hitT < 0.0) { return vec4f(0.0); }
  let huv = uvOf(origin + r * hitT);
  let edge = min(min(huv.x, 1.0 - huv.x), min(huv.y, 1.0 - huv.y));
  fade *= smoothstep(0.0, 0.08, edge) * saturate(2.0 - 2.0 * hitT / maxDist);
  if (calm) {
    // 石面不是镜子：映出来的上下抹开一截，打中得越远抹得越长
    let e = vec2f(0.0, 0.003 + 0.012 * saturate(hitT * 0.08));
    let far = textureSampleLevel(colorTex, linearSampler, huv, 0.0).rgb * 0.36 + (textureSampleLevel(colorTex, linearSampler, huv + e, 0.0).rgb + textureSampleLevel(colorTex, linearSampler, huv - e, 0.0).rgb) * 0.22 + (textureSampleLevel(colorTex, linearSampler, huv + e * 2.2, 0.0).rgb + textureSampleLevel(colorTex, linearSampler, huv - e * 2.2, 0.0).rgb) * 0.1;
    return vec4f(min(far, vec3f(6.0)) * fade, fade);
  }
  // 火盆、闪电这样很亮的东西映下来压一压，免得一颗像素亮成一片泛光
  // rgb 已经乘了淡出的量；a = 淡出的量（打中了多少）
  return vec4f(min(textureSampleLevel(colorTex, linearSampler, huv, 0.0).rgb, vec3f(6.0)) * fade, fade);
}
/** 雨后地面的倒影（半分辨率的一遍）：石面不是镜子，法线上下歪一点点走三条。rgb 已乘淡出的量，a = 打中几成 */
@fragment
fn fsMirror(in: FsIn) -> @location(0) vec4f {
  let g = textureLoad(gbufTex, min(vec2i(in.pos.xy) * 2, vec2i(textureDimensions(gbufTex)) - 1), 0);
  if (g.a <= 1.0 || g.b <= 0.0) { return vec4f(0.0); }
  let uv = (floor(in.pos.xy) * 2.0 + 0.5) / vec2f(textureDimensions(gbufTex));
  let tip = vec4f(0.003, 0.012, 0.0, 0.0);
  return (screenReflection(uv, in.pos.xy, g) + screenReflection(uv, in.pos.xy, g + tip) + screenReflection(uv, in.pos.xy, g - tip)) / 3.0;
}
/**
 * 把上面那一遍糊开：反射线从树叶缝里漏过去，挨着的像素一个打中一个漏，不糊就是一片黑白点子。
 * 只收和这个像素在同一个面上的；竖着收得长——湿石板上的倒影本来就上下拖开
 */
fn wetMirror(uv: vec2f, g: vec4f) -> vec4f {
  let dim = vec2f(textureDimensions(mirrorTex));
  let full = vec2i(textureDimensions(gbufTex));
  let p = viewAt(uv, g.b);
  let n = vec3f(g.xy, sqrt(max(1.0 - dot(g.xy, g.xy), 0.0)));
  let at = uv * dim - 0.5;
  var sum = vec4f(0.0);
  var all = 0.0;
  // 权重按真正的距离算（不是按第几格）：按格算会在画面上印出两个像素一格的网纹
  let b = vec2i(floor(at));
  for (var y = -3; y <= 4; y++) { for (var x = -1; x <= 2; x++) {
    let c = b + vec2i(x, y);
    let o = vec2f(c) - at;
    if (c.x < 0 || c.y < 0 || c.x >= i32(dim.x) || c.y >= i32(dim.y)) { continue; }
    let t = min(c * 2, full - 1);
    let q = textureLoad(gbufTex, t, 0);
    if (q.a <= 1.0 || q.b <= 0.0) { continue; }
    let off = abs(dot(viewAt((vec2f(t) + 0.5) / vec2f(full), q.b) - p, n));
    let w = exp(-o.x * o.x * 0.75 - o.y * o.y * 0.2) * saturate(1.5 - off / (0.04 - p.z * 0.006));
    sum += textureLoad(mirrorTex, c, 0) * w;
    all += w;
  } }
  return sum / max(all, 1e-4);
}
/**
 * 体积光：沿视线走 16 步，每一步问阴影图"这一点照得到光吗"，照得到的那些加起来就是这条视线上被光照亮的雾。
 * 柱子、人挡住光的地方雾是暗的，于是出现一道道光柱。每个像素的起步位置抖一下，把分层的条纹换成噪点
 */
fn volumetric(fragPos: vec2f, vdir: vec3f, invDepth: f32) -> vec3f {
  let forward = -frame.invView[2].xyz;
  var dist = post.volume.y;
  if (invDepth > 0.0) { dist = min(dist, (1.0 / invDepth) / max(dot(vdir, forward), 1e-3)); }
  let stepLen = dist / 16.0;
  var t = stepLen * ign(fragPos + frame.fxInfo.z);
  var lit = 0.0;
  for (var i = 0; i < 16; i++) {
    let p = frame.cameraPos.xyz + vdir * t;
    var v = 1.0;
    if (frame.ambientGround.w > 0.5) {
      // 级联：取包住这一点的最细的那张（交界处不混：雾里看不出来）
      let sp = shadowPick(p, vec3f(0.0), 0);
      if (sp.layer >= 0) {
        v = textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv, sp.layer, sp.depth);
      }
    }
    // 雾贴着地面：往上线性变薄，到雾顶为零
    var density = 1.0;
    if (post.volume.w > 0.0) { density = saturate(1.0 - p.y / post.volume.w); }
    lit += v * density;
    t += stepLen;
  }
  // 前向散射（Henyey–Greenstein）：朝着光看的时候雾最亮
  let g = post.volume.z;
  let cosT = dot(vdir, frame.lightDir.xyz);
  let phase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosT, 1e-3), 1.5);
  return frame.lightColor.rgb * (lit / 16.0 * dist * post.volume.x * phase * 0.05);
}
/** 一层星星：把方向投到立方体的面上分成 cells × cells 格，一部分格子里有一颗；光点的大小按像素定，远近分辨率都一样细 */
fn starLayer(d: vec3f, cells: f32, share: f32, pxSize: f32) -> vec3f {
  let a = abs(d);
  var uv = vec2f(0.0);
  var face = 0.0;
  if (a.y >= a.x && a.y >= a.z) { uv = d.xz / a.y; face = 1.0; }
  else if (a.x >= a.z) { uv = d.zy / a.x; face = select(2.0, 3.0, d.x > 0.0); }
  else { uv = d.xy / a.z; face = select(4.0, 5.0, d.z > 0.0); }
  let g = (uv * 0.5 + 0.5) * cells;
  let cell = floor(g);
  let h = hash31(vec3f(cell, face * 17.0 + cells));
  if (h > share) { return vec3f(0.0); }
  let h2 = hash31(vec3f(cell.yx + 31.7, face * 7.0 + cells));
  let h3 = hash31(vec3f(cell + 71.3, face * 11.0 + cells));
  let at = vec2f(0.2) + 0.6 * vec2f(h2, h3);
  // 一个像素在格子坐标里有多大
  let px = 2.0 * frame.viewport.w / frame.proj[1][1] * 0.5 * cells / max(max(a.x, a.y), a.z);
  let r = length(g - cell - at) / (px * pxSize);
  let mag = pow(h / share, 5.0); // 多数是暗的，亮的没几颗
  let twinkle = 0.82 + 0.18 * sin(frame.cameraPos.w * (1.5 + 3.0 * h2) + h3 * 40.0);
  let tint = mix(vec3f(1.0, 0.86, 0.7), vec3f(0.75, 0.86, 1.0), h2);
  return tint * (exp(-r * r) * (0.12 + 0.88 * mag) * twinkle);
}
fn starField(d: vec3f) -> vec3f {
  return starLayer(d, 46.0, 0.2, 0.8) + starLayer(d, 130.0, 0.14, 0.6) * 0.35;
}
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  var color = textureSampleLevel(colorTex, linearSampler, in.uv, 0.0).rgb;
  if (post.occlusion.x > 0.5) {
    // 单独算好、糊过的那一份：各压各的光
    if (post.ao.x + post.ao.w > 0.0) { color = applyOcclusion(color, in.uv); }
  } else {
    // 环境遮蔽：强度为 0（缺省）时不算，画面和原来逐像素相同
    if (post.ao.x > 0.0) { color *= ambientOcclusion(in.uv, ign(in.pos.xy + frame.fxInfo.z)); }
    // 接触阴影：受光的面上，主光被贴身的小东西挡住的地方压暗（留下环境光那一份）
    if (post.ao.w > 0.0) { color *= 1.0 - 0.5 * post.ao.w * contactShadow(in.uv, ign(in.pos.xy + frame.fxInfo.z)); }
  }
  // 屏幕空间反射：强度为 0（缺省）时不走；只在不做边缘检测时有（G 缓冲的第四路那时放的是反射的量）
  if (post.ssr.x > 0.0 && frame.outline.z < 1.5) {
    var g = textureSampleLevel(gbufTex, linearSampler, in.uv, 0.0);
    if (g.a < -0.5) { g.a = -1.0 - g.a; } // 不印贴花的记号：还原成反射的量
    // 水和岸上东西交界的像素：多重采样把水的量（大于 1）平均到了 1 以下。旁边是水就按水算，量按占了几成折算
    var part = 1.0;
    if (g.a > 0.002 && g.a <= 1.0) {
      let e = 1.0 / vec2f(textureDimensions(gbufTex));
      var w = textureSampleLevel(gbufTex, linearSampler, in.uv + vec2f(e.x, 0.0), 0.0);
      let w1 = textureSampleLevel(gbufTex, linearSampler, in.uv - vec2f(e.x, 0.0), 0.0);
      let w2 = textureSampleLevel(gbufTex, linearSampler, in.uv + vec2f(0.0, e.y), 0.0);
      let w3 = textureSampleLevel(gbufTex, linearSampler, in.uv - vec2f(0.0, e.y), 0.0);
      if (w1.a > w.a) { w = w1; }
      if (w2.a > w.a) { w = w2; }
      if (w3.a > w.a) { w = w3; }
      if (w.a > 1.0) { part = g.a / w.a; g = w; }
    }
    if (g.a > 0.002 && g.b > 0.0) {
      var sr = vec4f(0.0);
      // 雨后的地（weather.pools）：倒影另有一遍，糊开了用；那一遍还没编好时自己走一条
      if (frame.wet.y > 0.0 && g.a > 1.0 && textureDimensions(mirrorTex).x > 1u) { sr = wetMirror(in.uv, g); }
      else { sr = screenReflection(in.uv, in.pos.xy, g); }
      // 量大于 1 的是水面（量 − 1 是菲涅耳）：水自己已经映了天，打中岸、树的地方用映到的颜色把天换掉，不是再加一层
      if (g.a > 1.0) {
        // color 里已经有 k 份天：打中的地方把那一份天扣掉、换成映到的东西（不扣的话倒影上总蒙着一层亮天）
        let k = saturate(g.a - 1.0) * min(post.ssr.x, 1.0) * part;
        var sky = vec3f(0.0);
        if (sr.a > 0.0 && frame.lightInfo.y > 0.5) {
          let wn = (frame.invView * vec4f(g.xy, sqrt(max(1.0 - dot(g.xy, g.xy), 0.0)), 0.0)).xyz;
          let wv = normalize((frame.invView * vec4f((in.uv.x * 2.0 - 1.0) / frame.proj[0][0], (1.0 - in.uv.y * 2.0) / frame.proj[1][1], -1.0, 0.0)).xyz);
          var rd = reflect(wv, wn);
          rd.y = abs(rd.y) + 0.02;
          sky = textureSampleLevel(envMap, envSampler, normalize(rd), 2.0).rgb;
          // 潮的地（weather.pools）朝着屋子的那边本来就没映天（skylight.mirror）：没有就不扣
          if (frame.wet.y > 0.0 && frame.skyShape.z > 0.0) {
            let open = saturate((skylightAt((frame.invView * vec4f(viewAt(in.uv, g.b), 1.0)).xyz, rd).x - frame.skyLook.z) / max(1.0 - frame.skyLook.z, 1e-3));
            sky *= mix(1.0, smoothstep(0.08, 0.6, open), frame.skyShape.z);
          }
        }
        color = max(color - sky * (k * sr.a), color * (1.0 - k * sr.a) * 0.35) + sr.rgb * k;
      }
      else { color += sr.rgb * (g.a * post.ssr.x); }
    }
  }
  // 天空和体积光都要这个像素的视线方向（世界空间）；两样都关着（缺省）时这一段不走
  if (post.sky.x > 0.0 || post.volume.x > 0.0) {
    let sd = textureSampleLevel(gbufTex, linearSampler, in.uv, 0.0).b;
    let vdir = normalize((frame.invView * vec4f((in.uv.x * 2.0 - 1.0) / frame.proj[0][0], (1.0 - in.uv.y * 2.0) / frame.proj[1][1], -1.0, 0.0)).xyz);
    // 天空：什么都没画到的像素，画环境贴图最清楚的那一级
    if (post.sky.x > 0.0 && sd <= 0.0 && frame.lightInfo.y > 0.5) {
      color = textureSampleLevel(envMap, envSampler, vdir, 0.0).rgb * post.sky.x;
      if (post.sky.z > 0.0 && vdir.y > 0.0) {
        let veil = 1.0 - smoothstep(0.018, 0.05, color.r); // 云和月晕比夜空亮：盖住星星
        color += starField(vdir) * post.sky.z * veil * smoothstep(0.02, 0.35, vdir.y);
      }
    }
    if (post.volume.x > 0.0) { color += volumetric(in.pos.xy, vdir, sd); }
  }
  if (post.edge.w <= 0.0) { return vec4f(color, 1.0); }
  // 对角两对采样（Roberts cross）：边落在一对采样之间就算，线宽 = 采样间距，沿线粗细均匀
  let c = textureSampleLevel(gbufTex, linearSampler, in.uv, 0.0);
  let ndc = vec2f(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  // 线宽跟着世界位置起伏一点，像毛笔线的轻重；噪声钉在世界里，相机动的时候不会游
  var wobble = 1.0;
  // 起伏为 0（海边基调）时不算两次噪声：结果本来就是 1，省下的抵掉远近换算多出来的那几步
  if (c.b > 0.0 && post.ink.w != 0.0) {
    let cw = 1.0 / c.b;
    let cp = (frame.invView * vec4f(ndc.x * cw / frame.proj[0][0], ndc.y * cw / frame.proj[1][1], -cw, 1.0)).xyz;
    wobble = 1.0 + post.ink.w * (vnoise3(cp * 1.7) * 0.6 + vnoise3(cp * 4.3 + 9.0) * 0.4 - 0.5) * 2.0;
  }
  // 远近：按这个像素的深度把线宽乘上比例（拉远时线跟着物体变细）；细过下限就停在下限，差的那一截换成不透明度
  let scale = outlineScale(select(1e4, 1.0 / c.b, c.b > 0.0));
  let widthPx = post.edge.x * scale;
  let minPx = frame.outlineFar.z;
  let thin = select(1.0, widthPx / minPx, widthPx < minPx);
  let r = max(widthPx, minPx) * 0.5 * wobble * frame.viewport.zw;
  let s0 = textureSampleLevel(gbufTex, linearSampler, in.uv + vec2f(-r.x, -r.y), 0.0);
  let s1 = textureSampleLevel(gbufTex, linearSampler, in.uv + vec2f(r.x, r.y), 0.0);
  let s2 = textureSampleLevel(gbufTex, linearSampler, in.uv + vec2f(r.x, -r.y), 0.0);
  let s3 = textureSampleLevel(gbufTex, linearSampler, in.uv + vec2f(-r.x, r.y), 0.0);
  let w0 = pairWeight(s0, s1);
  let w1 = pairWeight(s2, s3);
  // 深度：1/z 在屏幕空间对平面是线性的，所以二阶差分只在真的断开处不为零
  let nearest = max(c.b, max(max(s0.b, s1.b), max(s2.b, s3.b)));
  let lap0 = abs(s0.b + s1.b - 2.0 * c.b) * w0;
  let lap1 = abs(s2.b + s3.b - 2.0 * c.b) * w1;
  // id 为负的像素（茅草这种一层压一层的碎片）不描自己内部的深度断开处：亚像素的缝会被描成一闪一闪的黑点
  let dRel = max(lap0, lap1) / max(nearest, 1e-6);
  let dEdge = smoothstep(post.edge.y, post.edge.y * 2.5, dRel) * step(0.0, c.a);
  // 断得够深的深度边算轮廓（合并成一个网格的景物：前一棵树压着后一棵，id 相同，只有深度断开），不跟内部线一起淡
  let dContour = select(0.0, smoothstep(post.edgeContour.x, post.edgeContour.x * 1.5, dRel), post.edgeContour.x > 0.0) * dEdge;
  // 法线
  let n0 = s0.xy - s1.xy;
  let n1 = s2.xy - s3.xy;
  let nd = sqrt(dot(n0, n0) * w0 + dot(n1, n1) * w1);
  let nEdge = smoothstep(post.edge.z, post.edge.z * 1.6, nd);
  // 法线差得够大的也算轮廓：相互穿插的两个树冠交界处深度是连续的，只有法线突变（低多边形自己的折痕差得没这么多）
  let nContour = select(0.0, smoothstep(post.edgeContour.y, post.edgeContour.y * 1.3, nd), post.edgeContour.y > 0.0) * nEdge;
  // 物体 id
  let idd = max(abs(abs(s0.a) - abs(s1.a)) * w0, abs(abs(s2.a) - abs(s3.a)) * w1);
  let iEdge = smoothstep(0.004, 0.02, idd);
  // 三路各自的强度：物体 id 边（外轮廓、物体之间）= edge.w；法线边、深度边（物体内部的折线）再乘各自的系数，
  // 并且随远近比例先淡掉（比例从 edgeInner.z 降到 edgeInner.w 时 1 → 0）：远处只留外轮廓（id 边、断得够深的深度边、法线差得够多的法线边）
  let inner = smoothstep(post.edgeInner.w, post.edgeInner.z, scale);
  let outer = max(iEdge, max(dContour * post.edgeInner.y, nContour * post.edgeInner.x));
  let edge = max(max(dEdge * post.edgeInner.y, nEdge * post.edgeInner.x) * inner, outer) * post.edge.w * thin;
  if (edge > 0.0) {
    // 用最近的那个采样估世界位置，让远处的线跟着雾淡出
    let w = 1.0 / max(nearest, 1e-6);
    let viewPos = vec3f(ndc.x * w / frame.proj[0][0], ndc.y * w / frame.proj[1][1], -w);
    let worldPos = (frame.invView * vec4f(viewPos, 1.0)).xyz;
    let ink = mix(post.ink.rgb, frame.fogColor.rgb, fogAmount(worldPos));
    color = mix(color, ink, edge);
  }
  return vec4f(color, 1.0);
}
`;

const TAA_COMMON = /* wgsl */ `
struct Taa {
  reproject: mat4x4f,   // 这一帧的裁剪坐标 → 上一帧的（都没错开）
  info: vec4f,          // xy 这一帧错开几个渲染像素, z 新的一帧占几成, w 历史可不可用
  size: vec4f,          // 渲染分辨率, 输出分辨率
  misc: vec4f,          // xy 深度 → 裁剪 z 的两个系数, z 裁剪几倍标准差, w 锐化
  past: vec4f,          // 历史帧的分辨率, 放大几倍, 未用
};
@group(0) @binding(0) var<uniform> taa: Taa;
// 混合都在压过的空间里做：一个很亮的点不会自己占满整个像素
fn squash(c: vec3f) -> vec3f { return c / (1.0 + max(c.r, max(c.g, c.b))); }
fn expand(c: vec3f) -> vec3f { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }
`;

/** 时间抗锯齿的解析（taa.ts） */
export const TAA_SHADER = /* wgsl */ `${TAA_COMMON}
@group(0) @binding(1) var shadedTex: texture_2d<f32>;
@group(0) @binding(2) var gbufTex: texture_2d<f32>;
@group(0) @binding(3) var historyTex: texture_2d<f32>;
@group(0) @binding(4) var motionTex: texture_2d<f32>;
@group(0) @binding(5) var samp: sampler;
${FULLSCREEN_VS}
fn toY(c: vec3f) -> vec3f { return vec3f(dot(c, vec3f(0.25, 0.5, 0.25)), dot(c, vec3f(0.5, 0.0, -0.5)), dot(c, vec3f(-0.25, 0.5, -0.25))); }
fn fromY(c: vec3f) -> vec3f { return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }
/** 历史用双三次取（五次双线性）：每帧双线性取一次会越叠越糊 */
fn past(uv: vec2f) -> vec3f {
  let size = taa.past.xy;
  let at = uv * size;
  let c = floor(at - 0.5) + 0.5;
  let f = at - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let p0 = (c - 1.0) / size;
  let p3 = (c + 2.0) / size;
  let p12 = (c + w2 / w12) / size;
  let k = array<f32, 5>(w12.x * w0.y, w0.x * w12.y, w12.x * w12.y, w3.x * w12.y, w12.x * w3.y);
  var sum = squash(textureSampleLevel(historyTex, samp, vec2f(p12.x, p0.y), 0.0).rgb) * k[0];
  sum += squash(textureSampleLevel(historyTex, samp, vec2f(p0.x, p12.y), 0.0).rgb) * k[1];
  sum += squash(textureSampleLevel(historyTex, samp, vec2f(p12.x, p12.y), 0.0).rgb) * k[2];
  sum += squash(textureSampleLevel(historyTex, samp, vec2f(p3.x, p12.y), 0.0).rgb) * k[3];
  sum += squash(textureSampleLevel(historyTex, samp, vec2f(p12.x, p3.y), 0.0).rgb) * k[4];
  return max(sum / (k[0] + k[1] + k[2] + k[3] + k[4]), vec3f(0.0));
}
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let last = vec2i(taa.size.xy) - 1;
  // 错开了 J 个像素：这一帧第 i 格取到的，是没错开的画面里 i + 0.5 − J 处的东西
  let at = in.uv * taa.size.xy + taa.info.xy;
  let mid = vec2i(floor(at));
  let tight = 2.29 * taa.past.z * taa.past.z;
  var sum = vec3f(0.0);
  var total = 0.0;
  var m1 = vec3f(0.0);
  var m2 = vec3f(0.0);
  var lo = vec3f(1e9);
  var hi = vec3f(-1e9);
  var near = 0.0;
  var nearAt = clamp(mid, vec2i(0), last);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let cell = mid + vec2i(x, y);
      let q = clamp(cell, vec2i(0), last);
      let c = toY(squash(max(textureLoad(shadedTex, q, 0).rgb, vec3f(0.0))));
      let d = vec2f(cell) + 0.5 - at;
      let w = exp(-tight * dot(d, d));
      sum += c * w;
      total += w;
      m1 += c;
      m2 += c * c;
      lo = min(lo, c);
      hi = max(hi, c);
      // 位移取邻域里最近的那个表面的：轮廓跟着前面的东西走，边才不会留在原地
      let z = textureLoad(gbufTex, q, 0).b;
      if (z > near) { near = z; nearAt = q; }
    }
  }
  // 放大时有的输出像素这一帧附近没有样：权重极小，下面少信它一点
  let now = sum / max(total, 1e-5);
  if (taa.info.w < 0.5) { return vec4f(expand(max(fromY(now), vec3f(0.0))), 1.0); }
  let ndc = vec2f(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  // 天空：无穷远，只跟着相机转
  let deep = select(1e5, 1.0 / near, near > 0.0);
  let before = taa.reproject * vec4f(ndc * deep, taa.misc.x * deep + taa.misc.y, deep);
  var was = vec2f(before.x / before.w * 0.5 + 0.5, 0.5 - before.y / before.w * 0.5);
  let moved = textureLoad(motionTex, nearAt, 0);
  // 动了的东西就在这个像素的最前面（多重采样的边上深度是平均过的，比它远）：用它自己的位移
  if (moved.a > 0.0 && moved.a >= near * 0.98) { was = select(in.uv, in.uv + moved.rg, moved.b > 0.5); }
  if (before.w <= 0.0 || any(was < vec2f(0.0)) || any(was > vec2f(1.0))) { return vec4f(expand(max(fromY(now), vec3f(0.0))), 1.0); }
  let mean = m1 / 9.0;
  let dev = sqrt(max(m2 / 9.0 - mean * mean, vec3f(0.0)));
  // 几乎没动时放宽：比像素还细的东西这一帧可能一个样都没落上，裁得紧就一闪一闪
  let speed = length((was - in.uv) * taa.size.zw);
  let reach = taa.misc.z * mix(1.6, 1.0, saturate(speed * 2.0));
  let boxLo = max(lo, mean - dev * reach);
  let boxHi = min(hi, mean + dev * reach);
  let centre = 0.5 * (boxLo + boxHi);
  let half = 0.5 * (boxHi - boxLo) + 1e-4;
  var h = toY(past(was));
  // 朝中心收，不逐路夹：逐路夹会变色
  let off = h - centre;
  let t = abs(off / half);
  let most = max(t.x, max(t.y, t.z));
  if (most > 1.0) { h = centre + off / most; }
  let a = taa.info.z * clamp(total * select(1.0, 1.35, taa.past.z > 1.01), 0.15, 1.0);
  return vec4f(expand(max(fromY(mix(h, now, a)), vec3f(0.0))), 1.0);
}
`;

/** 解析好的画面铺进合成结果，顺手锐化：只在邻域的明暗之间加，不出白边 */
export const TAA_OUT_SHADER = /* wgsl */ `${TAA_COMMON}
@group(0) @binding(1) var resolvedTex: texture_2d<f32>;
${FULLSCREEN_VS}
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let last = vec2i(textureDimensions(resolvedTex)) - 1;
  let p = vec2i(in.pos.xy);
  let raw = textureLoad(resolvedTex, p, 0).rgb;
  if (taa.misc.w <= 0.0) { return vec4f(raw, 1.0); }
  let c = squash(raw);
  let n = squash(textureLoad(resolvedTex, clamp(p + vec2i(0, -1), vec2i(0), last), 0).rgb);
  let s = squash(textureLoad(resolvedTex, clamp(p + vec2i(0, 1), vec2i(0), last), 0).rgb);
  let w = squash(textureLoad(resolvedTex, clamp(p + vec2i(-1, 0), vec2i(0), last), 0).rgb);
  let e = squash(textureLoad(resolvedTex, clamp(p + vec2i(1, 0), vec2i(0), last), 0).rgb);
  let out = c + (c - 0.25 * (n + s + w + e)) * taa.misc.w;
  return vec4f(expand(clamp(out, min(c, min(min(n, s), min(w, e))), max(c, max(max(n, s), max(w, e))))), 1.0);
}
`;

/** 最终遍：屏幕扭曲、叠泛光、曝光、色调映射、调色（向色板的墨与纸靠拢）、暗角、抖动、sRGB 编码 */
export const FINAL_SHADER = /* wgsl */ `${FRAME_STRUCT}${postBindings('bloomTex')}
@group(2) @binding(0) var distortTex: texture_2d<f32>;
@group(2) @binding(1) var localTex: texture_2d<f32>;
${NOISE}${FULLSCREEN_VS}
fn softClip(x: vec3f) -> vec3f {
  // 0.75 以下原样通过，保住色板颜色；以上平滑压到 1
  let a = 0.75;
  let over = max(x - a, vec3f(0.0));
  return min(x, vec3f(a)) + (1.0 - a) * (1.0 - exp(-over / (1.0 - a)));
}
/** ACES 的拟合式（Narkowicz）：暗部保对比，高光慢慢卷到 1 */
fn filmic(x: vec3f) -> vec3f {
  return saturate((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
}
/**
 * AgX（Troy Sobotka；这里用 Benjamin Wrensch 的解析近似）：高光慢慢褪成白、暗部留得住层次，鲜艳的颜色不会冲成纯色块。
 * 后面跟一点"提神"的调色（对比、饱和），不然偏灰。返回线性
 */
fn agx(x: vec3f) -> vec3f {
  let into = mat3x3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let back = mat3x3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let v = saturate((log2(max(into * x, vec3f(1e-10))) + 12.47393) / 16.5);
  let v2 = v * v;
  let v4 = v2 * v2;
  var c = 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
  c = pow(max(c, vec3f(0.0)), vec3f(1.14));
  let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c = back * (l + (c - l) * 1.16);
  return pow(saturate(c), vec3f(2.2));
}
fn toSrgb(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3f(0.0031308));
}
/** HDR 颜色压进 0–1（按亮度的 Reinhard，可逆）：几个取样在这个空间里平均，一颗很亮的像素不会把整条边都染亮 */
fn aaSquash(c: vec3f) -> vec3f {
  return c / (1.0 + dot(c, vec3f(0.2126, 0.7152, 0.0722)));
}
fn aaExpand(c: vec3f) -> vec3f {
  return c / max(1.0 - dot(c, vec3f(0.2126, 0.7152, 0.0722)), 1e-3);
}
/** 压过的颜色的感知亮度（开方近似显示空间） */
fn aaLuma(c: vec3f) -> f32 {
  return sqrt(dot(c, vec3f(0.2126, 0.7152, 0.0722)));
}
/**
 * FXAA（照 Timothy Lottes 在 NVIDIA 发表的 FXAA 的常见精简写法，用 WGSL 重写）：主遍不做多重采样时在这里抗锯齿。看四个斜角和中心的亮度差：差得不多的像素原样返回（一次都不多取）；
 * 是边的沿边的方向再取四个样混起来。在压过的 HDR 上做，混完再还原，后面的曝光、色调映射照常
 */
fn fxaa(uv: vec2f) -> vec3f {
  let px = 1.0 / vec2f(textureDimensions(colorTex));
  let m = aaSquash(textureSampleLevel(colorTex, linearSampler, uv, 0.0).rgb);
  let lNW = aaLuma(aaSquash(textureSampleLevel(colorTex, linearSampler, uv + vec2f(-1.0, -1.0) * px, 0.0).rgb));
  let lNE = aaLuma(aaSquash(textureSampleLevel(colorTex, linearSampler, uv + vec2f(1.0, -1.0) * px, 0.0).rgb));
  let lSW = aaLuma(aaSquash(textureSampleLevel(colorTex, linearSampler, uv + vec2f(-1.0, 1.0) * px, 0.0).rgb));
  let lSE = aaLuma(aaSquash(textureSampleLevel(colorTex, linearSampler, uv + vec2f(1.0, 1.0) * px, 0.0).rgb));
  let lM = aaLuma(m);
  let lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  let lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(0.03, lMax * 0.125)) { return aaExpand(m); }
  var dir = vec2f(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  let reduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), vec2f(-8.0), vec2f(8.0)) * px;
  let a = 0.5 * (aaSquash(textureSampleLevel(colorTex, linearSampler, uv + dir * (1.0 / 3.0 - 0.5), 0.0).rgb)
    + aaSquash(textureSampleLevel(colorTex, linearSampler, uv + dir * (2.0 / 3.0 - 0.5), 0.0).rgb));
  let b = a * 0.5 + 0.25 * (aaSquash(textureSampleLevel(colorTex, linearSampler, uv - dir * 0.5, 0.0).rgb)
    + aaSquash(textureSampleLevel(colorTex, linearSampler, uv + dir * 0.5, 0.0).rgb));
  let lB = aaLuma(b);
  // 走得太远、混进了边外面的东西：退回近的那两个样
  return aaExpand(select(b, a, lB < lMin || lB > lMax));
}
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  var c: vec3f;
  // 屏幕扭曲（冲击波、热浪）：取场景颜色之前把坐标按偏移缓冲偏一下。这一帧没有扭曲时（sky.y = 0）不取，画面和原来逐像素相同
  var uv = in.uv;
  if (post.sky.y > 0.0) {
    // 贴着画面边的地方不偏：再偏就取到画面外面，边上会拖出一排条纹
    let rim = min(in.uv, vec2f(1.0) - in.uv);
    uv += textureSampleLevel(distortTex, linearSampler, in.uv, 0.0).rg * post.sky.y * smoothstep(0.0, 0.08, min(rim.x, rim.y));
  }
  // 主遍 1 采样时在这里做 FXAA；4 采样（缺省）不走，画面和原来逐像素相同
  if (post.vignette.w > 0.5) { c = fxaa(uv); } else { c = textureSampleLevel(colorTex, linearSampler, uv, 0.0).rgb; }
  // 泛光：强度为 0 时不取（这一遍按画布的分辨率跑，手机上是三百万像素：省一次取样）；画面和没有泛光时逐像素相同
  if (post.misc.y > 0.0) { c += textureSampleLevel(bloomTex, linearSampler, uv, 0.0).rgb * post.misc.y; }
  c *= post.grade.x;
  // 局部曝光：小图里是亮度（取对数）的均值和平方的均值。方差大的地方（檐口和天的交界）大块明暗就取自己，不冒光晕；
  // 方差小的地方取周围的均值，材质上的细节原样留着
  if (post.local.x > 0.0 || post.local.y > 0.0) {
    let m = textureSampleLevel(localTex, linearSampler, uv, 0.0).xy;
    let l = log2(max(dot(c, vec3f(0.2126, 0.7152, 0.0722)), 1e-4));
    let ex = log2(max(post.grade.x, 1e-4));
    let spread = max(m.y - m.x * m.x, 0.0);
    let a = spread / (spread + 0.8);
    let away = mix(m.x + ex, l, a) + 2.47; // 离中灰（0.18）几档
    let shift = -away * select(post.local.y, post.local.x, away < 0.0);
    // 越靠近上限越慢，不是一刀切；全黑的地方（夜里的天）不硬提
    let most = max(post.local.z, 1e-3);
    c *= exp2(most * tanh(shift / most) * smoothstep(-12.0, -8.0, away));
  }
  // misc.w > 0.5：电影式的色调映射（PBR 的画面高光能到几十，软夹会糊成一片白）；缺省还是软夹，画面和原来逐像素相同
  if (post.misc.w > 1.5) { c = agx(c); } else if (post.misc.w > 0.5) { c = filmic(c); } else { c = softClip(c); }
  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  var sat = post.grade.z;
  // 留色（黑白的画面里只留朱砂）：色相离 keep.rgb 不到半宽、又够鲜艳的像素，饱和度换成 misc.z。
  // 在显示空间里比色相（去掉灰的那一份之后两个颜色的夹角）；够不够鲜艳按 (最大 − 最小) ÷ 最大——肤色、木色这些发暖的灰不算。
  // keep.w 为 0（缺省）时这一段不走，饱和度就是 grade.z：画面和没有这一项时逐像素相同
  if (post.keep.w > 0.0) {
    let ds = toSrgb(c);
    let ch = ds - vec3f((ds.r + ds.g + ds.b) / 3.0);
    let kc = post.keep.rgb - vec3f((post.keep.r + post.keep.g + post.keep.b) / 3.0);
    let cosA = dot(ch, kc) / max(length(ch) * length(kc), 1e-6);
    let mx = max(ds.r, max(ds.g, ds.b));
    let purity = (mx - min(ds.r, min(ds.g, ds.b))) / max(mx, 1e-4);
    let w = smoothstep(post.keep.w, mix(post.keep.w, 1.0, 0.4), cosA) * smoothstep(0.5, 0.7, purity);
    sat = mix(sat, post.misc.z, w);
  }
  c = max(mix(vec3f(luma), c, sat), vec3f(0.0));
  var d = toSrgb(c);
  // 对比度：显示空间里绕中灰做
  d = saturate((d - 0.5) * post.grade.y + 0.5);
  // 色板重映射：黑落到墨色、白落到玉白，杜绝纯黑纯白
  d = mix(d, post.levelsLow.rgb + (post.levelsHigh.rgb - post.levelsLow.rgb) * d, post.grade.w);
  // 暗角
  let q = (in.uv - 0.5) * vec2f(frame.viewport.x * frame.viewport.w, 1.0);
  let v = smoothstep(post.vignette.y, post.vignette.z, length(q)) * post.vignette.x;
  d = mix(d, post.vignetteColor.rgb, v);
  // 宣纸纤维：屏幕空间的细噪声，轻轻压一层
  // 强度为 0（不要纸纹的基调）时不算这两次噪声
  if (post.misc.x != 0.0) {
    let fiber = vnoise2(in.pos.xy * vec2f(0.9, 0.22)) * 0.6 + vnoise2(in.pos.xy * 0.37 + vec2f(40.0)) * 0.4;
    d *= 1.0 + (fiber - 0.5) * post.misc.x;
  }
  d += (ign(in.pos.xy) - 0.5) / 255.0;
  // 四边的色晕（挨打的朱砂边，原来是 HUD 里一块全屏半透明的 DOM）：照 CSS 的 radial-gradient(ellipse at center, 0 52%, 0.6 100%)——
  // 椭圆的大小是 farthest-corner（过四个角、长宽比同画面），到 52% 以内不染、到角上 0.6，乘强度；在显示空间里混，和 DOM 叠上去一样
  if (post.edgeTint.w > 0.0) {
    let e = length((in.uv - 0.5) * 2.0) * 0.70710678;
    d = mix(d, post.edgeTint.rgb, saturate((e - 0.52) / 0.48) * 0.6 * post.edgeTint.w);
  }
  return vec4f(d, 1.0);
}
`;

/**
 * 屏幕扭曲（distort.ts）：扭曲精灵加色画进半分辨率的偏移缓冲（rg = 屏幕坐标的偏移，单位是整幅画面的宽高），最终遍取场景颜色前按它偏一下坐标。
 * 一个精灵一个四边形（躺在水平面上或朝相机），偏移沿"从中心往外"的方向：
 *   环（shape.x > 0）：一圈往外扩的波——波前两侧一推一拉（x·e^(−x²)），像一道折射的波纹；
 *   团（shape.x = 0）：一块鼓起来的透镜，中间往外推、到边上收住。
 * 偏移的大小 = 强度 × 这个方向上半径在屏幕上有多长：远处的、斜着看的自然小。越到寿命末尾越弱
 */
export const DISTORT_SHADER = /* wgsl */ `${FRAME_STRUCT}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) posRadius: vec4f,   // xyz 中心, w 半径（米）
  @location(1) shape: vec4f,       // 环宽占半径的几成（0 = 团）, 强度, 进度 0–1, 环的起始半径占几成
  @location(2) misc: vec4f,        // 1 = 躺在水平面上, 热浪的团数（0 = 不是热浪；shape.w 改当高宽比）, 飘了多高, 种子
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) local: vec2f,
  @location(1) @interpolate(flat) centre: vec2f,
  @location(2) @interpolate(flat) shape: vec4f,
  @location(3) @interpolate(flat) heat: vec4f,   // 团数, 飘了多高, 种子, 半径在屏幕上有多高（占画面高的几成）
};
fn heatNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let h = fract(sin(vec4f(0.0, 1.0, 57.0, 58.0) + i.x + i.y * 57.0) * 4371.853);
  return mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y) - 0.5;
}
@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let corner = corners[in.vertex];
  var ax = vec3f(frame.view[0][0], frame.view[1][0], frame.view[2][0]);
  var ay = vec3f(frame.view[0][1], frame.view[1][1], frame.view[2][1]);
  if (in.misc.x > 0.5) {
    ax = vec3f(1.0, 0.0, 0.0);
    ay = vec3f(0.0, 0.0, 1.0);
  }
  if (in.misc.y > 0.0) { ay = ay * in.shape.w; }
  let world = in.posRadius.xyz + (ax * corner.x + ay * corner.y) * in.posRadius.w;
  let centre = frame.viewProj * vec4f(in.posRadius.xyz, 1.0);
  var out: VOut;
  out.clip = frame.viewProj * vec4f(world, 1.0);
  out.local = corner;
  out.centre = centre.xy / max(centre.w, 1e-5) * vec2f(0.5, -0.5) + vec2f(0.5);
  out.shape = in.shape;
  out.heat = vec4f(in.misc.yzw, in.posRadius.w * frame.proj[1][1] * 0.5 / max(centre.w, 1e-5));
  return out;
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let r = length(in.local);
  if (r >= 1.0) { discard; }
  let t = in.shape.z;
  if (in.heat.x > 0.0) {
    // 热浪：两层往上飘的噪声各管一个方向，横着抖得多、竖着少；底下劲大、往上散掉
    let q = vec2f(in.local.x, in.local.y * in.shape.w - in.heat.y) * in.heat.x * 0.5 + in.heat.z;
    let n = vec2f(heatNoise(q) + heatNoise(q * 2.1 + 5.0) * 0.5, heatNoise(q + 31.0) + heatNoise(q * 2.1 + 47.0) * 0.5);
    let k = smoothstep(1.0, 0.45, r) * smoothstep(1.0, -0.4, in.local.y) * sqrt(1.0 - t);
    return vec4f(n * vec2f(frame.viewport.y / frame.viewport.x, 0.6) * (k * in.shape.y * in.heat.w), 0.0, 0.0);
  }
  var p = 0.0;
  if (in.shape.x > 0.0) {
    // 环：先快后慢扩到最大半径；x·e^(−x²) 的峰值是 0.4289，乘回 1
    let r0 = mix(in.shape.w, 1.0, 1.0 - (1.0 - t) * (1.0 - t));
    let x = (r - r0) / in.shape.x;
    // 刚出现时环还小（就在放招的人身上）：偏移按环现在有多大收着，不把人揉成一团
    // 正中间那一块不动（站在中心的人不被揉掉）：偏移从离中心一成半径处起、到四成半处才给足
    p = x * exp(-x * x) * 2.3316 * min(1.0, r0 * 1.6) * smoothstep(0.1, 0.45, r);
  } else {
    p = r * (1.0 - r) * (1.0 - r) * 6.75;
  }
  // 边上收住（四边形的边不露出来）；越到后面越弱
  p *= smoothstep(1.0, 0.85, r) * (1.0 - t) * sqrt(1.0 - t);
  // 这一遍画在半分辨率的缓冲上：片元坐标 ÷ 缓冲的大小 = 屏幕坐标
  let size = max(floor(frame.viewport.xy * 0.5), vec2f(1.0));
  let v = in.clip.xy / size - in.centre;
  return vec4f(v / max(r, 1e-3) * p * in.shape.y, 0.0, 0.0);
}
`;

/** 特效贴图的格子表最多几格（uniform 数组的长度） */
export const FX_MAX_CELLS = 128;
/** 一格的浮点数个数：uv 矩形 4（u0, v0, 宽, 高）+ 信息 4（第几层, 序列帧的列数, 行数, 帧数；静帧是 1, 1, 1） */
export const FX_CELL_FLOATS = 8;

/**
 * 特效贴图（M5 特效优化 E1–E3）：一张单通道的贴图数组（每层同样大小；亮度 = 浓度，颜色由着色器按"底色 → 芯色"给）
 * 和一张格子表。粒子、带状特效、地面贴花按格子编号取样；编号 < 0 = 不用贴图（解析形状，老路）。
 * group 是绑在第几组（特效遍和地面标记都是第 2 组）。
 */
const fxTexBindings = (group: number): string => /* wgsl */ `
struct FxCell {
  rect: vec4f,     // u0, v0, 宽, 高
  info: vec4f,     // 层, 列数, 行数, 帧数
};
struct FxCells {
  cells: array<FxCell, ${FX_MAX_CELLS}>,
};
@group(${group}) @binding(0) var fxAtlas: texture_2d_array<f32>;
@group(${group}) @binding(1) var fxSampler: sampler;
@group(${group}) @binding(2) var<uniform> fxCells: FxCells;
/** 一格里的 uv（0–1）→ 浓度。frame = 序列帧的第几帧（静帧给 0） */
fn fxSample(rect: vec4f, info: vec4f, uv: vec2f, frame: f32, lod: f32) -> f32 {
  let cols = max(info.y, 1.0);
  let rows = max(info.z, 1.0);
  let f = clamp(frame, 0.0, max(info.w, 1.0) - 1.0);
  let cell = vec2f(f - floor(f / cols) * cols, floor(f / cols));
  let st = rect.xy + (cell + saturate(uv)) / vec2f(cols, rows) * rect.zw;
  return textureSampleLevel(fxAtlas, fxSampler, st, i32(info.x + 0.5), lod).r;
}
`;

/** 特效画在合成结果上，时间抗锯齿放大时它比 G 缓冲大：片元坐标换到 G 缓冲的格子。一样大时就是原来的格子 */
const GBUF_AT = /* wgsl */ `fn gbufAt(p: vec2f) -> vec2i { return vec2i(p * (vec2f(textureDimensions(gbufTex)) * frame.viewport.zw)); }`;
/** 特效遍共用：手动深度测试 + 软粒子（和已解析的 1/深度 比）+ 特效贴图 */
/** 只要 G 缓冲、噪声和雾，不取特效图集的那一种（贴花的光照遍：第 2 组另有用处） */
export const FX_SCREEN = /* wgsl */ `${FRAME_STRUCT}
@group(1) @binding(0) var gbufTex: texture_2d<f32>;
${NOISE}${FOG}
`;
export const FX_COMMON = /* wgsl */ `${FRAME_STRUCT}
@group(1) @binding(0) var gbufTex: texture_2d<f32>;
${fxTexBindings(2)}
${NOISE}${FOG}
${GBUF_AT}
/** fragInvW = 片元的 1/深度。返回可见度 0..1：被场景挡住为 0，贴近场景表面处渐隐 */
fn depthFade(fragPos: vec2f, fragInvW: f32, softness: f32) -> f32 {
  let scene = textureLoad(gbufTex, gbufAt(fragPos), 0).b;
  if (scene <= 0.0) { return 1.0; }
  let sceneZ = 1.0 / scene;
  let fragZ = 1.0 / fragInvW;
  return saturate((sceneZ - fragZ) / softness + 0.5);
}
`;

/**
 * 带状特效（刀光拖尾、光束、贴图带子）顶点的浮点数个数：位置 3, uv 2, 颜色 4, 参数 4（叠加比例, 随机种子, 样式, 长宽比）,
 * 附加 4（芯色 rgb, 侵蚀阈值）。
 * 样式：0 刀光拖尾 · 1 实心光束 · 2 流动光束 · 3 贴图带（M5 特效优化 E2：斩痕、月牙、冲击环、贴图刀光、贴图光束）。
 * 长宽比只有光束用（长度 ÷ 宽度）。贴图带：种子位放格子编号、长宽比位放软边的深度（米），
 * uv.x 沿笔势（可以 > 1：平铺 / 流动由 CPU 写进 uv），附加的 w 是侵蚀阈值（0 = 整笔都在，1 = 全没了）。
 */
export const RIBBON_VERTEX_FLOATS = 17;
/** 带状特效的样式编号 */
export const RIBBON_STYLE = { trail: 0, beamSolid: 1, beamFlow: 2, textured: 3 } as const;

export const RIBBON_SHADER = /* wgsl */ `${FX_COMMON}
struct VIn {
  @location(0) position: vec3f,
  @location(1) uv: vec2f,       // 拖尾：u 0 刀尖最新处 → 1 尾巴，v 0 刀根 → 1 刀尖；光束：u 0 起点 → 1 终点，v 0..1 横向
  @location(2) color: vec4f,
  @location(3) params: vec4f,   // 叠加比例(1 = 纯加色), 种子 / 格子编号, 样式(0 拖尾 1 实心光束 2 流动光束 3 贴图带), 长宽比（光束）/ 软边（贴图带）
  @location(4) extra: vec4f,    // 贴图带：芯色 rgb, 侵蚀阈值
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
  @location(2) params: vec4f,
  @location(3) worldPos: vec3f,
  @location(4) extra: vec4f,
  @location(5) @interpolate(flat) rect: vec4f,
  @location(6) @interpolate(flat) info: vec4f,
};
@vertex
fn vs(in: VIn) -> VOut {
  var out: VOut;
  out.clip = frame.viewProj * vec4f(in.position, 1.0);
  out.uv = in.uv;
  out.color = in.color;
  out.params = in.params;
  out.worldPos = in.position;
  out.extra = in.extra;
  out.rect = vec4f(0.0);
  out.info = vec4f(0.0);
  if (in.params.z > 2.5) {
    let cell = fxCells.cells[u32(clamp(in.params.y, 0.0, ${FX_MAX_CELLS - 1}.0))];
    out.rect = cell.rect;
    out.info = cell.info;
  }
  return out;
}
/**
 * 贴图带：沿带子取一张笔触贴图（亮度 = 墨的浓度）。侵蚀：阈值往上走，薄的地方先没——墨干掉的样子；
 * 颜色从底色到芯色（浓处）。uv.x 超出 0–1 的部分按平铺取（冲击环一圈绕几遍、流动的光束）
 */
fn textured(in: VOut) -> vec4f {
  let uv = vec2f(fract(in.uv.x), in.uv.y);
  let m = fxSample(in.rect, in.info, uv, 0.0, 0.0);
  let erode = in.extra.w;
  // 阈值为 0 时保留贴图本身的浓淡（淡墨处半透明），往上走时边变硬、从薄处开始没
  // 下沿不低于 0：贴图是零的地方（格子的四边、笔画之间）在阈值很小时也得是全透明——不然整块四边形蒙一层灰
  var body = smoothstep(max(erode - 0.1, 0.0), erode + 0.1, m) * mix(m, 1.0, saturate(erode * 3.0 + 0.35));
  // 阈值为负 = 不侵蚀、沿长度平滑淡出的带子（fade: alpha）：浓度就是贴图本身，贴图是零的地方全透明
  if (erode < 0.0) { body = m; }
  var a = saturate(body) * in.color.a;
  a *= depthFade(in.clip.xy, in.clip.w, max(in.params.w, 0.02));
  a *= 1.0 - fogAmount(in.worldPos);
  // 芯色：带子中线附近、墨浓的地方（白芯 + 色边；贴图多半是非黑即白的，光看浓度分不出芯）
  let coreK = (1.0 - smoothstep(0.05, 0.5, abs(in.uv.y - 0.5) * 2.0)) * smoothstep(0.35, 0.8, m);
  let rgb = mix(in.color.rgb, in.extra.rgb, coreK);
  return vec4f(rgb * a, a * (1.0 - in.params.x));
}
/** 光束：一道提着气写出来的笔画——中间一条亮芯，两侧是色晕，两端收尖；flow 样式沿着光束有往前流的纹 */
fn beam(in: VOut) -> vec4f {
  let aspect = max(in.params.w, 1e-3);
  let seed = in.params.y;
  let time = frame.cameraPos.w;
  // s：从起点量起、以"宽度"为单位的距离；c：到中线的距离 0（芯）→ 1（边）
  let s = in.uv.x * aspect;
  let c = abs(in.uv.y - 0.5) * 2.0;
  // 两端收尖：各占两个半宽度，光束很短时最多各占四成
  let tip = min(2.5, aspect * 0.4);
  let taper = smoothstep(0.0, tip, s) * smoothstep(0.0, tip, aspect - s);
  let w = pow(taper, 0.6);
  // 笔锋的毛边：色晕的外沿被沿着光束拉长的噪声啃掉一点，不是一根光滑的管子
  let fray = vnoise2(vec2f(s * 0.7 + seed * 13.0, in.uv.y * 3.0 + seed * 5.0));
  let halo = 1.0 - smoothstep(w * 0.18, w * (0.82 + 0.18 * fray), c);
  let core = 1.0 - smoothstep(w * 0.08, w * 0.3, c);
  var body = halo * halo;
  var hot = core;
  if (in.params.z > 1.5) {
    // 流动：两层条纹朝终点走，快的细、慢的粗；芯跟着明暗起伏
    let n = vnoise2(vec2f(s * 0.55 - time * 7.0 + seed * 3.0, in.uv.y * 4.0 + seed * 7.0)) * 0.62
          + vnoise2(vec2f(s * 1.7 - time * 13.0 + seed, in.uv.y * 9.0 + seed * 11.0)) * 0.38;
    let streak = smoothstep(0.3, 0.72, n);
    body *= 0.3 + 0.95 * streak;
    hot *= 0.55 + 0.45 * streak;
  }
  var a = saturate(body * 0.7 + hot) * in.color.a;
  a *= depthFade(in.clip.xy, in.clip.w, 0.2);
  a *= 1.0 - fogAmount(in.worldPos);
  // 芯比色晕亮、略偏白
  let rgb = mix(in.color.rgb, in.color.rgb * 1.6 + vec3f(0.35) * max(in.color.r, max(in.color.g, in.color.b)), hot);
  return vec4f(rgb * a, a * (1.0 - in.params.x));
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  if (in.params.z > 2.5) { return textured(in); }
  if (in.params.z > 0.5) { return beam(in); }
  let u = in.uv.x;
  let v = in.uv.y;
  // 横向：刀尖一侧实，刀根一侧虚
  let across = smoothstep(0.0, 0.55, v) * (1.0 - smoothstep(0.93, 1.0, v));
  // 纵向：越往尾巴越淡
  let along = pow(1.0 - u, 1.6) * smoothstep(0.0, 0.03, u);
  // 干笔飞白：沿刀光方向拉长的条纹，尾巴处被吃掉得更多
  let streak = vnoise2(vec2f(u * 3.0 + in.params.y, v * 26.0 + in.params.y * 3.0)) * 0.65
             + vnoise2(vec2f(u * 9.0, v * 71.0 + in.params.y)) * 0.35;
  let eat = smoothstep(u * 0.95 - 0.12, u * 0.95 + 0.28, streak + (v - 0.5) * 0.35);
  var a = across * along * eat * in.color.a;
  a *= depthFade(in.clip.xy, in.clip.w, 0.15);
  a *= 1.0 - fogAmount(in.worldPos);
  // 刀尖边缘再提亮一条芯
  let core = smoothstep(0.72, 0.95, v) * (1.0 - u);
  let rgb = in.color.rgb * (1.0 + core * 1.5);
  return vec4f(rgb * a, a * (1.0 - in.params.x));
}
`;

/** 半透的烟尘怎么受光（受光的粒子、特效网格共用；要先有 SHADOW_BINDINGS 和 LIGHTING） */
export const SMOKE_LIGHT = /* wgsl */ `
/**
 * 烟尘受的光（没乘自己的颜色）。烟是半透的：朝光的一面亮、背光的一面也透一点（包裹式漫反射），逆着光看边上发亮（前向散射）。
 * p 是这个像素在"烟球"表面上的位置，n 是假法线，v 朝镜头，thin 0..1 = 这里有多薄（薄的地方才透光）
 */
fn smokePhase(n: vec3f, l: vec3f, v: vec3f, thin: f32) -> f32 {
  let w = saturate((dot(n, l) + 0.55) / 1.55);
  let back = saturate(-dot(v, l));
  return w * w * 0.9 + 0.08 + back * back * back * thin * 0.8;
}
fn smokeLight(p: vec3f, n: vec3f, v: vec3f, thin: f32) -> vec3f {
  var vis = 1.0;
  if (frame.ambientGround.w > 0.5) {
    let sp = shadowPick(p, vec3f(0.0), 0);
    if (sp.layer >= 0) { vis = textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv, sp.layer, sp.depth); }
  }
  let sk = skylightAt(p, n);
  var sum = mix(frame.ambientGround.rgb, frame.ambientSky.rgb, n.y * 0.5 + 0.5) * sk.x + sk.yzw;
  sum += frame.lightColor.rgb * (vis * smokePhase(n, frame.lightDir.xyz, v, thin));
  if (frame.lightInfo.x > 0.5) {
    let cell = lightCell(p);
    for (var j = 0u; j < cell.y; j++) {
      let l = pointLightData[lightGridData[cell.x + j]];
      let d = l.posRadius.xyz - p;
      let d2 = dot(d, d);
      let k = saturate(1.0 - d2 / (l.posRadius.w * l.posRadius.w));
      if (k <= 0.0) { continue; }
      var lit = 1.0;
      if (l.color.w > 0.5) { let slot = u32(l.color.w - 0.5); lit = mix(1.0, pointShadowTap(slot, -d), frame.pointShadow[slot].z); }
      sum += l.color.rgb * (k * k * lampFocus(l.color.w, 1.0 - k) * smokePhase(n, d * inverseSqrt(max(d2, 1e-6)), v, thin)) * lit;
    }
  }
  return sum;
}
`;

/**
 * 粒子实例的浮点数个数：位置 3 + 尺寸 1, 颜色 4, 拉伸方向 3 + 拉伸长度 1, 参数 4（旋转, 形状, 叠加比例, 归一化年龄）,
 * 贴图 4（格子编号（< 0 = 解析形状）, 序列帧（0 静帧；> 0 一生放这么多遍；< 0 循环这么多遍）, 侵蚀的起点（< 0 = 不侵蚀）, 朝向（0 朝相机 1 贴地）），
 * 芯色 4（rgb, 没用）。M5 特效优化 E1。
 * 受光 4（受光程度 0..1（0 = 不受光，老样子）, 贴近场景多深开始隐（米；< 0 = 缺省）, 芯色自己发光（1 = 芯色不吃光）, 浓淡起伏当法线用多少）。
 */
export const PARTICLE_INSTANCE_FLOATS = 28;

export const PARTICLE_SHADER = /* wgsl */ `${FX_COMMON}${SHADOW_BINDINGS}${LIGHTING}${SMOKE_LIGHT}struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) posSize: vec4f,
  @location(1) color: vec4f,
  @location(2) stretch: vec4f,   // xyz 世界空间拉伸方向, w 拉伸长度（米）
  @location(3) params: vec4f,    // 旋转, 形状(0 圆点 1 火星 2 墨团 3 叶子), 叠加比例, 归一化年龄
  @location(4) sprite: vec4f,    // 格子编号（< 0 解析形状）, 序列帧, 侵蚀起点, 朝向
  @location(5) core: vec4f,      // 芯色 rgb
  @location(6) light: vec4f,     // 受光程度, 软边深度（< 0 缺省）, 芯色发光, 起伏
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
  @location(2) params: vec4f,
  @location(3) worldPos: vec3f,
  @location(4) @interpolate(flat) sprite: vec4f,   // 出顶点着色器时 w 换成取哪一级 mip
  @location(5) @interpolate(flat) core: vec4f,
  @location(6) @interpolate(flat) rect: vec4f,
  @location(7) @interpolate(flat) info: vec4f,
  @location(8) @interpolate(flat) light: vec4f,
  @location(9) @interpolate(flat) axisX: vec4f,    // 四边形的横轴、纵轴（世界空间的单位向量，已经转过）；w = 半径
  @location(10) @interpolate(flat) axisY: vec4f,
};
@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  var corner = corners[in.vertex];
  let right = vec3f(frame.view[0][0], frame.view[1][0], frame.view[2][0]);
  let up = vec3f(frame.view[0][1], frame.view[1][1], frame.view[2][1]);
  let fwd = vec3f(frame.view[0][2], frame.view[1][2], frame.view[2][2]);
  var ax = right;
  var ay = up;
  var sx = in.posSize.w;
  var sy = in.posSize.w;
  let lying = in.sprite.w > 0.5;
  var thin = 1.0;
  if (lying) {
    // 贴地：四边形躺在地上（尘环、飞溅、涟漪），绕竖轴转
    ax = vec3f(1.0, 0.0, 0.0);
    ay = vec3f(0.0, 0.0, 1.0);
  }
  var spun = vec2f(1.0, 0.0);
  if (in.stretch.w > 0.0 && !lying) {
    // 沿速度方向拉长：长轴取速度在屏幕平面上的投影
    let d = in.stretch.xyz - fwd * dot(in.stretch.xyz, fwd);
    let len = length(d);
    if (len > 0.0001) {
      ax = d / len;
      ay = cross(fwd, ax);
      sx = in.posSize.w + in.stretch.w * len;
      // 细过一个像素的（远处的雨丝）：撑到一个像素多一点宽，按撑宽了多少淡下去，不然采样漏掉一截一截，断成规则的虚线
      let px = frame.lightDir.w * max((frame.viewProj * vec4f(in.posSize.xyz, 1.0)).w, 1e-3) * 0.8;
      if (sy < px) { thin = sy / px; sy = px; }
    }
  } else {
    let cr = cos(in.params.x);
    let sr = sin(in.params.x);
    corner = vec2f(corner.x * cr - corner.y * sr, corner.x * sr + corner.y * cr);
    spun = vec2f(cr, sr);
  }
  let world = in.posSize.xyz + ax * corner.x * sx + ay * corner.y * sy;
  var out: VOut;
  out.clip = frame.viewProj * vec4f(world, 1.0);
  out.uv = corners[in.vertex];
  out.color = vec4f(in.color.rgb, in.color.a * thin);
  out.params = in.params;
  out.worldPos = world;
  out.sprite = in.sprite;
  out.core = vec4f(in.core.rgb, in.sprite.w);
  out.light = in.light;
  out.axisX = vec4f(ax * spun.x + ay * spun.y, in.posSize.w);
  out.axisY = vec4f(ay * spun.x - ax * spun.y, select(0.0, 1.0, lying));
  out.rect = vec4f(0.0);
  out.info = vec4f(0.0);
  if (in.sprite.x > -0.5) {
    let cell = fxCells.cells[u32(clamp(in.sprite.x, 0.0, ${FX_MAX_CELLS - 1}.0))];
    out.rect = cell.rect;
    out.info = cell.info;
    // 取哪一级 mip：一帧在贴图里有多少像素 ÷ 它在屏幕上有多少像素（lightDir.w = 单位距离处每像素的世界尺寸）
    let texels = cell.rect.w / max(cell.info.z, 1.0) * f32(textureDimensions(fxAtlas).y);
    let centre = frame.viewProj * vec4f(in.posSize.xyz, 1.0);
    let pixels = 2.0 * in.posSize.w / max(frame.lightDir.w * centre.w, 1e-5);
    out.sprite.w = clamp(log2(max(texels / max(pixels, 1.0), 1.0)), 0.0, 6.0);
  }
  return out;
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let dv = max(fwidth(in.uv.y), 0.02);
  var a = 0.0;
  var rgb = in.color.rgb;
  var hot = 0.0;   // 芯色占几成（受光的粒子里芯可以自己发光）
  if (in.sprite.x > -0.5) {
    // 贴图粒子：亮度 = 浓度。序列帧相邻两帧混一下（36 帧当 72 帧用）；侵蚀从薄处开始没
    let uv = in.uv * 0.5 + 0.5;
    let age = in.params.w;
    var m = 0.0;
    if (abs(in.sprite.y) > 1e-3) {
      let frames = max(in.info.w, 1.0);
      var f = min(age * in.sprite.y, 1.0) * (frames - 1.0);
      if (in.sprite.y < 0.0) { f = fract(age * -in.sprite.y) * frames; }
      let f0 = floor(f);
      var f1 = f0 + 1.0;
      if (in.sprite.y < 0.0 && f1 >= frames) { f1 = 0.0; }
      m = mix(fxSample(in.rect, in.info, uv, f0, in.sprite.w), fxSample(in.rect, in.info, uv, f1, in.sprite.w), f - f0);
    } else {
      m = fxSample(in.rect, in.info, uv, 0.0, in.sprite.w);
    }
    if (in.sprite.z >= 0.0) {
      let erode = mix(in.sprite.z, 1.02, age * age);
      a = smoothstep(max(erode - 0.06, 0.0), erode + 0.06, m) * mix(m, 1.0, 0.6);
    } else {
      a = m;
    }
    // 芯色：靠中心、浓的地方（火团的金芯、星芒的白芯）
    hot = (1.0 - smoothstep(0.15, 0.75, length(in.uv))) * smoothstep(0.35, 0.8, m);
    rgb = mix(in.color.rgb, in.core.rgb, hot);
  } else {
    let r = length(in.uv);
    let shape = in.params.y - select(0.0, 8.0, in.params.y > 7.0);
    if (shape < 0.5) {
      a = 1.0 - smoothstep(0.35, 1.0, r);
    } else if (shape < 1.5) {
      // 火星：细长的亮芯
      a = (1.0 - smoothstep(0.0, 1.0, abs(in.uv.y) * 1.2)) * (1.0 - smoothstep(0.6, 1.0, abs(in.uv.x)));
      a = a * a;
    } else if (shape > 2.5) {
      // 叶子：两头尖的一片，中间一道梗；翻着面，宽窄跟着转角变，背面暗一点
      let turn = sin(in.params.x * 1.7 + 0.6);
      let wide = (1.0 - in.uv.x * in.uv.x) * mix(0.1, 0.5, abs(turn));
      a = 1.0 - smoothstep(wide - dv, wide + dv, abs(in.uv.y));
      rgb *= select(0.72, 1.0, turn > 0.0) * (1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.07, abs(in.uv.y))));
    } else {
      // 墨团：边缘被噪声啃过的圆，随年龄散开
      let n = vnoise2(in.uv * 2.6 + vec2f(in.params.x * 7.0)) * 0.7 + vnoise2(in.uv * 6.5 + vec2f(in.params.x * 3.0)) * 0.3;
      a = 1.0 - smoothstep(0.55, 1.0, r + (n - 0.5) * 0.9 + in.params.w * 0.25);
    }
  }
  a *= in.color.a;
  if (in.params.y > 7.0) { a *= skyOpen(in.worldPos); } // 雨、雪：屋檐底下和屋里没有
  a *= depthFade(in.clip.xy, in.clip.w, select(select(0.25, 0.05, in.core.w > 0.5), in.light.y, in.light.y > 0.0));
  a *= 1.0 - fogAmount(in.worldPos);
  // 受光：四边形当成一个鼓起来的球面，贴图的浓淡再给它添一点疙瘩（浓的地方鼓、薄的地方凹）。看不见的像素不算
  if (in.light.x > 0.0 && a > 0.002) {
    let r2 = min(dot(in.uv, in.uv), 1.0);
    let v = normalize(frame.cameraPos.xyz - in.worldPos);
    let face = select(v, vec3f(0.0, 1.0, 0.0), in.axisY.w > 0.5);
    var s = in.uv;
    if (in.light.w > 0.0 && in.sprite.x > -0.5) {
      let uv = in.uv * 0.5 + 0.5;
      let e = 0.045;
      var f = 0.0;
      if (in.sprite.y > 1e-3) { f = floor(min(in.params.w * in.sprite.y, 1.0) * (max(in.info.w, 1.0) - 1.0)); }
      if (in.sprite.y < -1e-3) { f = floor(fract(in.params.w * -in.sprite.y) * max(in.info.w, 1.0)); }
      let lod = in.sprite.w + 1.0;
      let gx = fxSample(in.rect, in.info, uv + vec2f(e, 0.0), f, lod) - fxSample(in.rect, in.info, uv - vec2f(e, 0.0), f, lod);
      let gy = fxSample(in.rect, in.info, uv + vec2f(0.0, e), f, lod) - fxSample(in.rect, in.info, uv - vec2f(0.0, e), f, lod);
      s = s * 0.7 - vec2f(gx, gy) * in.light.w * 2.2;
    }
    let bulge = sqrt(max(1.0 - r2, 0.0));
    let n = normalize(in.axisX.xyz * s.x + in.axisY.xyz * s.y + face * max(bulge, 0.25));
    let p = in.worldPos + face * (bulge * in.axisX.w * 0.6);
    let shade = smokeLight(p, n, v, 1.0 - saturate(a));
    rgb = mix(rgb, mix(in.color.rgb * shade, in.core.rgb * mix(shade, vec3f(1.0), in.light.z), hot), in.light.x);
  }
  return vec4f(rgb * a, a * (1.0 - in.params.z));
}
`;

/**
 * 图片精灵（sprites.ts）一个实例的浮点数个数：
 * 锚点的世界位置 3 + 模式（0 平面 / 1 朝相机，+2 = 和场景比深度）, 横轴 3（已乘宽；朝相机的是相机右、上的系数）+ 锚点 x,
 * 纵轴 3（已乘高）+ 锚点 y, 图集里的矩形 4（u0, v0, u1, v1；左右翻 = u0、u1 对调）, 染色 rgb + 不透明度,
 * 闪色 rgb + 闪的比例, 加色比例 + 未用 ×3
 */
export const SPRITE_INSTANCE_FLOATS = 28;

/**
 * 图片精灵：合成遍里画（场景合成之后、带状特效和粒子之前），预乘输出（a × (1 − 加色比例)）。
 * 图集是显示空间、预乘过的 rgba8：取出来先除回去、解成线性，再染色、闪色、罩雾。
 * 比深度的（朝相机的缺省比）：和 G 缓冲里的场景深度比，被挡住的不画（贴近处 5 厘米里渐隐，不出锯齿）
 */
export const SPRITE_SHADER = /* wgsl */ `${FRAME_STRUCT}
@group(1) @binding(0) var gbufTex: texture_2d<f32>;
@group(2) @binding(0) var spriteAtlas: texture_2d<f32>;
@group(2) @binding(1) var spriteSampler: sampler;
${FOG}${GBUF_AT}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) posMode: vec4f,
  @location(1) axisX: vec4f,
  @location(2) axisY: vec4f,
  @location(3) rect: vec4f,
  @location(4) tint: vec4f,
  @location(5) flash: vec4f,
  @location(6) misc: vec4f,
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) worldPos: vec3f,
  @location(2) @interpolate(flat) tint: vec4f,
  @location(3) @interpolate(flat) flash: vec4f,
  @location(4) @interpolate(flat) misc: vec2f,   // 加色比例, 比不比深度
};
@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[in.vertex];
  var ax = in.axisX.xyz;
  var ay = in.axisY.xyz;
  let mode = u32(in.posMode.w + 0.5);
  if ((mode & 1u) == 1u) {
    let right = vec3f(frame.view[0][0], frame.view[1][0], frame.view[2][0]);
    let up = vec3f(frame.view[0][1], frame.view[1][1], frame.view[2][1]);
    ax = right * in.axisX.x + up * in.axisX.y;
    ay = right * in.axisY.x + up * in.axisY.y;
  }
  // c 是图上的位置（左上为原点，y 朝下）；图的上边朝纵轴的正向
  let world = in.posMode.xyz + ax * (c.x - in.axisX.w) + ay * (in.axisY.w - c.y);
  var out: VOut;
  out.clip = frame.viewProj * vec4f(world, 1.0);
  out.uv = mix(in.rect.xy, in.rect.zw, c);
  out.worldPos = world;
  out.tint = in.tint;
  out.flash = in.flash;
  out.misc = vec2f(in.misc.x, select(0.0, 1.0, (mode & 2u) == 2u));
  return out;
}
fn spriteLinear(c: vec3f) -> vec3f {
  let lo = c / 12.92;
  let hi = pow((max(c, vec3f(0.0)) + 0.055) / 1.055, vec3f(2.4));
  return select(hi, lo, c <= vec3f(0.04045));
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let t = textureSampleLevel(spriteAtlas, spriteSampler, in.uv, 0.0);
  var a = t.a * in.tint.a;
  if (in.misc.y > 0.5) {
    let scene = textureLoad(gbufTex, gbufAt(in.clip.xy), 0).b;
    if (scene > 0.0) { a *= saturate((1.0 / scene - 1.0 / in.clip.w) / 0.05 + 0.5); }
  }
  if (a <= 0.0) { discard; }
  var rgb = spriteLinear(t.rgb / max(t.a, 1e-4)) * in.tint.rgb;
  rgb = mix(rgb, in.flash.rgb, in.flash.w);
  rgb = mix(rgb, frame.fogColor.rgb, fogAmount(in.worldPos));
  return vec4f(rgb * a, a * (1.0 - in.misc.x));
}
`;

/** 生成 mip 用的缩小采样 */
export const MIP_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};
@vertex
fn vs(@builtin(vertex_index) i: u32) -> Out {
  var out: Out;
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  out.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(p.x, 1.0 - p.y);
  return out;
}
@fragment
fn fs(in: Out) -> @location(0) vec4f {
  return textureSample(src, smp, in.uv);
}
`;

// ───────────────────────── 地面标记 ─────────────────────────

/**
 * 地面标记实例的浮点数个数：位置 2 + 朝向 2, 形状参数 2 + 形状 + 样式, 颜色 3 + 不透明度, 填充 + 种子 + 离地高度 + 受光程度,
 * 内部底色 3 + 掺多少（M5 特效优化 E3 的双色预警：边线和前沿用主色，内部的水色往底色靠）,
 * 附加 4（贴花的格子编号（< 0 = 没有）, 首领样式的纹（0 没有 1 放射 2 回纹 3 八卦 4 蛛网 5 花瓣）, 区域内部底色的上限（1 = 不限）, 贴花洇开的进度 0–1）。
 */
export const MARK_INSTANCE_FLOATS = 24;

/**
 * 地面标记：每个标记一个贴地的四边形，形状在片元里按解析式算（到边界的有符号距离 + 填充坐标）。
 * 画法是"宣纸上的一层水色"：淡底、按进度填充的深色、填充前沿一道亮边、干笔描的轮廓（粗细起伏、墨少处飞白）。
 * 在主遍里画（4×MSAA），做深度测试、不写深度、不写 G 缓冲；受方向光和阴影影响（按实例里的受光程度混合）。
 */
export const MARK_SHADER = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}${fxTexBindings(2)}${NOISE}${FOG}${LIGHTING}
/** 地形高度图（客户端设计 §22）：没有时 info.w = 0、网格 1 × 1，标记照平地画（一整块四边形） */
struct TerrainInfo {
  info: vec4f,     // x0, z0, 格距（米）, 有没有高度图（0 / 1）
  size: vec4f,     // 列数, 行数, 细分数（每边几格）, 额外抬高（米）
};
@group(1) @binding(0) var<uniform> terrain: TerrainInfo;
@group(1) @binding(1) var terrainTex: texture_2d<f32>;
fn terrainHeight(x: f32, z: f32) -> f32 {
  if (terrain.info.w < 0.5) { return 0.0; }
  let cols = terrain.size.x;
  let rows = terrain.size.y;
  let fx = clamp((x - terrain.info.x) / terrain.info.z, 0.0, cols - 1.0);
  let fz = clamp((z - terrain.info.y) / terrain.info.z, 0.0, rows - 1.0);
  let i = min(floor(fx), cols - 2.0);
  let j = min(floor(fz), rows - 2.0);
  let u = fx - i;
  let v = fz - j;
  let a = textureLoad(terrainTex, vec2i(i32(i), i32(j)), 0).r;
  let b = textureLoad(terrainTex, vec2i(i32(i) + 1, i32(j)), 0).r;
  let c = textureLoad(terrainTex, vec2i(i32(i), i32(j) + 1), 0).r;
  let d = textureLoad(terrainTex, vec2i(i32(i) + 1, i32(j) + 1), 0).r;
  return mix(mix(a, b, u), mix(c, d, u), v);
}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) place: vec4f,    // x, z, 朝向 x, 朝向 z
  @location(1) shape: vec4f,    // 参数 a, 参数 b, 形状(0 圆 1 环 2 扇形 3 矩形), 样式(0 预警 1 区域 2 路径 3 落点; 区域带纹样: 4 液潭 5 旋涡 6 光环)
  @location(2) color: vec4f,    // rgb, 不透明度
  @location(3) params: vec4f,   // 填充进度, 种子, 离地高度, 受光程度
  @location(4) inner: vec4f,    // 内部底色 rgb, 掺多少（0 = 单色）
  @location(5) extra: vec4f,    // 贴花的格子编号, 首领样式的纹, 区域内部底色的上限, 贴花洇开的进度
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) local: vec2f,    // 标记自己的坐标（米）：x 沿朝向，y 向左
  @location(1) worldPos: vec3f,
  @location(2) @interpolate(flat) shape: vec4f,
  @location(3) @interpolate(flat) color: vec4f,
  @location(4) @interpolate(flat) params: vec4f,
  @location(5) @interpolate(flat) inner: vec4f,
  @location(6) @interpolate(flat) extra: vec4f,
  @location(7) @interpolate(flat) rect: vec4f,
  @location(8) @interpolate(flat) info: vec4f,
};
/** 四边形比形状多出来的边（米）：给描边的起伏和抗锯齿留的 */
const MARGIN = 0.16;
const PI = 3.14159265;

@vertex
fn vs(in: VIn) -> VOut {
  // 细分网格：每格两个三角形（三角形列表），第 q 格、格里的第 k 个角
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  let n = max(u32(terrain.size.z + 0.5), 1u);
  let q = in.vertex / 6u;
  let cell = vec2f(f32(q % n), f32(q / n));
  let uv = (cell + corners[in.vertex % 6u]) / f32(n);
  let kind = i32(in.shape.z + 0.5);
  let a = in.shape.x;
  let b = in.shape.y;
  var lo = vec2f(-a);
  var hi = vec2f(a);
  if (kind == 1) {
    lo = vec2f(-b);
    hi = vec2f(b);
  } else if (kind == 2) {
    // 扇形：半角不到 90° 时只包住前面那一块
    let side = select(a, a * sqrt(max(1.0 - b * b, 0.0)), b > 0.0);
    lo = vec2f(min(0.0, a * b), -side);
    hi = vec2f(a, side);
  } else if (kind == 3) {
    lo = vec2f(0.0, -b * 0.5);
    hi = vec2f(a, b * 0.5);
  }
  let local = mix(lo - vec2f(MARGIN), hi + vec2f(MARGIN), uv);
  let dir = in.place.zw;
  let wx = in.place.x + dir.x * local.x - dir.y * local.y;
  let wz = in.place.y + dir.y * local.x + dir.x * local.y;
  let world = vec3f(wx, in.params.z + terrainHeight(wx, wz) + terrain.size.w * terrain.info.w, wz);
  var out: VOut;
  out.clip = frame.viewProj * vec4f(world, 1.0);
  out.local = local;
  out.worldPos = world;
  out.shape = in.shape;
  out.color = in.color;
  out.params = in.params;
  out.inner = in.inner;
  out.extra = in.extra;
  out.rect = vec4f(0.0);
  out.info = vec4f(0.0);
  if (in.extra.x > -0.5) {
    let cell = fxCells.cells[u32(clamp(in.extra.x, 0.0, ${FX_MAX_CELLS - 1}.0))];
    out.rect = cell.rect;
    out.info = cell.info;
  }
  return out;
}

fn rot2(p: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}

/**
 * 干笔描的一道线。u = 沿笔势走了多远（米），v = 到形状边界的有符号距离（米，形状内为负）。
 * 线压在边界内侧；粗细和位置沿笔势起伏，墨少（dry 大）的地方笔毛分开、露出地面。
 */
fn brushStroke(u: f32, v: f32, width: f32, px: f32, seed: f32, dry: f32) -> f32 {
  // 粗细：沿笔势慢慢变（轻重）+ 细碎的毛边
  let w = width * (0.55 + 0.9 * vnoise2(vec2f(u * 0.8 + seed * 31.0, seed * 7.0)))
        * (0.86 + 0.28 * vnoise2(vec2f(u * 11.0 + seed * 3.0, 1.9)));
  let centre = -width * 0.5 + (vnoise2(vec2f(u * 1.7 + 7.0, seed * 17.0)) - 0.5) * width * 0.6;
  let d = abs(v - centre);
  let band = 1.0 - smoothstep(w * 0.5 - px, w * 0.5 + px, d);
  // 笔毛：沿笔势拉得很长的噪声，横向每道线里有三四根
  let bristle = vnoise2(vec2f(u * 1.3 + seed * 53.0, (v - centre) / width * 3.4 + seed * 11.0)) * 0.7
              + vnoise2(vec2f(u * 4.1 + seed * 5.0, (v - centre) / width * 7.0)) * 0.3;
  let press = vnoise2(vec2f(u * 0.3 + seed * 23.0, 3.7));
  let th = mix(0.16, 0.74, saturate((1.0 - press) * 1.7 - 0.25) * dry);
  // 离得远、笔毛比像素还细时不再啃：免得闪
  let fine = saturate(1.6 - px / (width * 0.22));
  return band * mix(1.0 - 0.35 * dry * (1.0 - press), smoothstep(th - 0.1, th + 0.1, bristle), fine);
}

struct FsOut {
  @location(0) color: vec4f,
  @location(1) gbuf: vec4f,
};

@fragment
fn fs(in: VOut) -> FsOut {
  let p = in.local;
  let px = max(length(dpdx(p)), length(dpdy(p)));
  let kind = i32(in.shape.z + 0.5);
  let rawPattern = i32(in.shape.w + 0.5);
  if (rawPattern == 7) {
    // 贴花（M5 特效优化 E3）：贴图的一格印在地上。圆：整格铺满外接的方；矩形：长边沿朝向。
    // 出现时"洇开"（阈值从高往低走：浓处先出来），之后按不透明度淡出
    var duv = p / max(2.0 * in.shape.x, 1e-4) + vec2f(0.5);
    if (kind == 3) { duv = vec2f(p.x / max(in.shape.x, 1e-4), p.y / max(in.shape.y, 1e-4) + 0.5); }
    let texels = in.rect.z * f32(textureDimensions(fxAtlas).x) / max(select(2.0 * in.shape.x, in.shape.x, kind == 3), 1e-4);
    let lod = clamp(log2(max(texels * px, 1.0)), 0.0, 6.0);
    let m = fxSample(in.rect, in.info, duv, 0.0, lod) * step(0.0, min(duv.x, duv.y)) * step(max(duv.x, duv.y), 1.0);
    let th = mix(0.85, 0.1, saturate(in.extra.w));
    let da = smoothstep(th - 0.08, th + 0.08, m) * mix(m, 1.0, 0.45) * in.color.a * (1.0 - fogAmount(in.worldPos));
    let dsh = toonShade(vec3f(1.0), vec3f(0.0, 1.0, 0.0), in.worldPos, 1.0, frame.ramp.z, 0.0);
    var dout: FsOut;
    dout.color = vec4f(in.color.rgb * mix(vec3f(1.0), min(dsh.color, vec3f(1.0)), in.params.w) * da, da);
    dout.gbuf = vec4f(0.0);
    return dout;
  }
  // 带纹样的区域（4 液潭 5 旋涡 6 光环）先照区域画，再换掉里面的纹
  let motif = max(rawPattern - 3, 0);
  let pattern = select(rawPattern, 1, motif > 0);
  let A = in.shape.x;
  let B = in.shape.y;
  let fill = in.params.x;
  let seed = in.params.y;
  let time = frame.cameraPos.w;
  let r = length(p);
  let ang = atan2(p.y, p.x);
  // 圆和环的"起笔处"每个标记不同
  let ps = rot2(p, seed * 6.283);
  let angS = atan2(ps.y, ps.x);

  var sd = 0.0;      // 到形状边界的有符号距离（米），内部为负
  var g = 0.0;       // 填充坐标：0 = 起点（圆心 / 内圈 / 近端），1 = 终点
  var span = 1.0;    // 填充方向上的总长（米）
  var eu = 0.0;      // 沿最近那条边走了多远（米）：描边的笔势坐标
  var fu = 0.0;      // 沿填充前沿走了多远（米）
  var along = r;     // 箭头纹用：沿前进方向
  var across = 0.0;  // 箭头纹用：横向
  var lift = 0.0;    // 圆和环：一笔画到头，收笔处更干
  var mg = 0.0;      // 纹样用：0 = 中心，1 = 边
  var mang = ang;    // 纹样用：绕中心的角度
  if (kind == 0) {
    sd = r - A;
    g = r / max(A, 1e-4);
    span = A;
    eu = angS * A;
    fu = angS * r;
    lift = angS / (2.0 * PI) + 0.5;
  } else if (kind == 1) {
    let dIn = A - r;
    let dOut = r - B;
    sd = max(dIn, dOut);
    g = (r - A) / max(B - A, 1e-4);
    span = B - A;
    eu = select(angS * B, angS * A + 9.0, dIn > dOut);
    fu = angS * r;
    lift = angS / (2.0 * PI) + 0.5;
  } else if (kind == 2) {
    let c = vec2f(sqrt(max(1.0 - B * B, 0.0)), B);
    let q = vec2f(abs(p.y), p.x);
    let l = r - A;
    let m = length(q - c * clamp(dot(q, c), 0.0, A));
    let sideSd = m * sign(c.y * q.x - c.x * q.y);
    sd = max(l, sideSd);
    g = r / max(A, 1e-4);
    span = A;
    eu = select(r + sign(p.y) * 13.0, ang * A, l > sideSd);
    fu = ang * r;
  } else {
    let half = vec2f(A * 0.5, B * 0.5);
    let q = abs(p - vec2f(half.x, 0.0)) - half;
    sd = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
    g = p.x / max(A, 1e-4);
    span = A;
    eu = select(p.x + sign(p.y) * 17.0, p.y + sign(p.x - half.x) * 31.0, q.x > q.y);
    fu = p.y;
    along = p.x;
    across = p.y;
    // 矩形上的纹样绕矩形的中心转，按长宽压扁：环是一圈圈往外扩的方框
    let e = (p - vec2f(half.x, 0.0)) / max(half, vec2f(1e-4));
    mg = max(abs(e.x), abs(e.y));
    mang = atan2(e.y, e.x);
  }
  if (kind != 3) { mg = saturate(g); }
  let wp = in.worldPos.xz;
  if (motif == 1) {
    // 液潭：边缘不规则地进进出出（往外不超过四边形留的边），像泼在地上的一摊
    sd += (fbm2(wp * 1.15 + vec2f(seed * 41.0, seed * 17.0)) - 0.3) * min(0.36, span * 0.3);
  }

  let inside = 1.0 - smoothstep(-px, px, sd);
  // 水色的深浅不匀：低频噪声；干笔：朝一个方向拉长的条纹（矩形和扇形顺着朝向，圆和环各有各的方向）
  let wash = fbm2(wp * 0.6 + vec2f(seed * 37.0, seed * 11.0));
  let sp = select(ps, p, kind >= 2);
  let streakFade = saturate(1.0 - px * 9.0 * 1.2);
  let streak = vnoise2(vec2f(sp.x * 0.55 + seed * 9.0, sp.y * 9.0)) * 0.62
             + vnoise2(vec2f(sp.x * 1.5 + 5.0, sp.y * 23.0 + seed * 3.0)) * 0.38;

  // 各样式的浓淡
  var baseA = 0.2;       // 没填充处的底
  var fillA = 0.86;      // 填充处
  var strokeA = 1.0;     // 描边
  var strokeDry = 0.8;
  var strokeW = 0.11;
  if (pattern == 1) {
    // 持续区域：水渍一样的两层分块，各自慢慢流
    let f1 = fbm2(wp * 0.75 + vec2f(time * 0.11, -time * 0.07) + seed * 13.0);
    let f2 = fbm2(wp * 1.7 - vec2f(time * 0.08, time * 0.05) + seed * 29.0 + 3.0);
    let flow = smoothstep(0.45, 0.55, f1) * 0.62 + smoothstep(0.5, 0.58, f2) * 0.38;
    baseA = 0.2 + 0.3 * flow;
    fillA = 0.7;
    strokeA = 0.7;
    strokeDry = 1.0;
    strokeW = 0.085;
    if (motif == 1) {
      // 液潭：颜色积得匀而深，水渍的分块只留一点；边上一道湿边
      baseA = 0.4 + 0.12 * flow + 0.16 * (1.0 - smoothstep(0.0, 0.2, -sd));
      strokeA = 0.5;
      strokeDry = 0.3;
      strokeW = 0.06;
    } else if (motif == 2) {
      // 旋涡：三道旋臂（对数螺线），纹路随时间往中心收；干笔扫的，墨少处断开
      let spin = cos(mang * 3.0 + log(max(mg, 0.04)) * 4.2 + time * 1.5 + seed * 6.283);
      let arm = smoothstep(0.15, 0.6, spin + (streak - 0.5) * 0.9 * streakFade);
      let env = smoothstep(0.06, 0.3, mg) * (1.0 - smoothstep(0.78, 1.0, mg));
      baseA = 0.13 + 0.5 * arm * env;
      strokeA = 0.5;
      strokeW = 0.07;
    } else if (motif == 3) {
      // 光环：两道细环从中心往外荡，出中心时淡入、到边上淡掉
      let ph = fract(mg * 2.0 - time * 0.45 + seed);
      let pw = max(px / max(span, 1e-3) * 2.0, 1e-3);
      let ringLine = 1.0 - smoothstep(0.07 - pw, 0.07 + pw, abs(ph - 0.5));
      let env = smoothstep(0.05, 0.35, mg) * (1.0 - smoothstep(0.62, 0.98, mg));
      baseA = 0.12 + 0.62 * ringLine * env;
      strokeA = 0.42;
      strokeW = 0.06;
    }
  } else if (pattern == 2) {
    baseA = 0.11;
    fillA = 0.6;
    strokeA = 0.9;
    strokeW = 0.085;
  }
  baseA *= 0.72 + 0.56 * wash;
  // 留白的区域：不管填没填，都照"没填"的底画（区域建的时候 fill = 1，填充的那一层就是整片平涂的水色——盖住半个战场的正是它）
  let hollow = pattern == 1 && in.extra.z < 0.999;
  if (hollow) {
    // 己方的持续区域内部留白（M5 特效优化 E3）：平铺的那一层底色压到上限以下，只留纹路的线（旋臂、环）和边上一道湿边。
    // 范围靠边线看，中间留给地面和敌人的预警
    let cap = in.extra.z;
    var flat0 = 0.2;
    if (motif == 1) { flat0 = 0.4; } else if (motif == 2) { flat0 = 0.13; } else if (motif == 3) { flat0 = 0.12; }
    let line = max(baseA - flat0 * 1.3, 0.0);
    let wet = (1.0 - smoothstep(0.0, 0.25, -sd)) * 0.2;
    baseA = min(baseA, cap) * 0.6 + line * 0.9 + wet;
  }
  // 填充：前沿的位置带一点起伏，像水色洇过去的边
  let frontWob = (vnoise2(vec2f(fu * 1.4 + seed * 19.0, seed * 3.0)) - 0.5) * min(0.14, span * 0.12);
  let dF = (g - fill) * span + frontWob * step(fill, 0.999);
  let hasFill = step(0.001, fill);
  let filled = (1.0 - smoothstep(-px, px, dF)) * hasFill;
  // 水色在边上积得深：靠近轮廓和前沿处略浓
  let pool = 1.0 + 0.3 * (1.0 - smoothstep(0.0, 0.3, -sd)) + 0.25 * (1.0 - smoothstep(0.0, 0.22, -dF));
  fillA *= (0.82 + 0.36 * wash) * pool * mix(1.0, 0.55 + 0.45 * smoothstep(0.22, 0.6, streak), streakFade);
  var bodyA = mix(baseA, min(fillA, 0.96), filled) * inside;
  if (hollow) { bodyA = baseA * inside; }
  if (pattern != 1 && in.extra.z < 0.999) {
    // 己方的预警、范围印记内部留白（M5 特效优化 §2.2）：底和填充都压到上限以下（填过去的略深一点，进度还读得出），线不受限
    bodyA = min(bodyA, in.extra.z * (1.0 + 0.8 * filled));
  }

  if (pattern == 2) {
    // 箭头纹：尖朝前进方向，慢慢往前走；干笔扫出来的
    let period = 1.15;
    let cv = fract((along + abs(across) * 0.85) / period - time * 0.45);
    let e = px / period * 1.5;
    let chev = smoothstep(0.0, e, cv) * (1.0 - smoothstep(0.36, 0.36 + e, cv));
    let edgeIn = smoothstep(0.1, 0.24, -sd);
    let dryC = mix(1.0, smoothstep(0.25, 0.55, streak), 0.7 * streakFade);
    bodyA = max(bodyA, chev * edgeIn * dryC * (0.55 + 0.4 * filled));
  }

  if (motif == 1) {
    // 液潭里冒的泡：每 0.7 米一格，一小半的格子里有一个，慢慢胀大、破掉（一圈细线：那里水色薄，露出地面）
    let cell = floor(wp / 0.7);
    let h = hash21(cell + vec2f(seed * 91.0, seed * 57.0));
    let h2 = hash21(cell * 1.7 + vec2f(seed * 13.0, 5.0));
    let life = fract(time * (0.28 + 0.2 * h2) + h * 9.0);
    let centre = (cell + vec2f(0.3 + 0.4 * h2, 0.3 + 0.4 * fract(h * 7.31))) * 0.7;
    let rad = 0.035 + 0.085 * life;
    let ringD = abs(distance(wp, centre) - rad);
    let bubble = (1.0 - smoothstep(0.012, 0.012 + px * 1.5, ringD)) * step(0.58, h) * sin(life * PI)
               * (1.0 - smoothstep(0.0, 0.25, sd + 0.3));
    bodyA = mix(bodyA, bodyA * 0.35, bubble * 0.85);
  }

  // 整体不透明度：缺省的 0.75 是"标准浓度"（填充处基本盖住地面的颜色），再高只让线更实；
  // 往下水色的底按比例变淡，描边和前沿亮边变淡得慢（半透明时线还是实的），到 0 时一起消失
  let k = in.color.a * (1.0 - fogAmount(in.worldPos));
  let kLine = 1.0 - (1.0 - k) * (1.0 - k);
  bodyA *= min(k / 0.75, 1.0);
  let tint = in.color.rgb;
  // 双色预警（M5 特效优化 E3）：没填到的底往内部底色靠（认是谁的招），填过去的、前沿、边线还是主色（认危险）
  // inner.a：1 = 双色，2 = 双色而且填过去的那一截也留内部底色（潮一类的预警：不掉血的那一类，只有边和前沿是主色）
  let innerA = min(in.inner.a, 1.0);
  let washK = step(1.5, in.inner.a);
  let bodyTint = mix(tint, in.inner.rgb, innerA * (1.0 - 0.65 * filled * (1.0 - washK)));
  // 首领样式的纹：画在内部，很淡，认招用
  let bossMotif = i32(in.extra.y + 0.5);
  var bossMk = 0.0;
  if (bossMotif > 0 && pattern != 1) {
    var mk = 0.0;
    let rr = saturate(g);
    let pa = px / max(span, 1e-3);
    if (bossMotif == 1) {
      // 放射：十二道从中心出去的细线
      let la = abs(fract(angS / (2.0 * PI) * 12.0) - 0.5) * (2.0 * PI / 12.0) * r;
      mk = (1.0 - smoothstep(0.025, 0.025 + px, la)) * smoothstep(0.18, 0.3, rr);
    } else if (bossMotif == 2) {
      // 回纹：三道同心的断线
      let ring3 = abs(fract(rr * 3.0) - 0.5) / 3.0 * span;
      let dash = step(0.35, fract(angS / (2.0 * PI) * 16.0 + floor(rr * 3.0) * 0.5));
      mk = (1.0 - smoothstep(0.03, 0.03 + px, ring3)) * dash;
    } else if (bossMotif == 3) {
      // 八卦：八个方位各三爻（三道短弧，有的断开）
      let turn = (angS / (2.0 * PI) + 0.5) * 8.0;
      let sector = floor(turn);
      let inSector = abs(fract(turn) - 0.5);
      let yao = floor((rr - 0.5) / 0.1);
      let onYao = step(0.5, rr) * step(rr, 0.8) * (1.0 - smoothstep(0.022, 0.022 + pa, abs(fract((rr - 0.5) / 0.1) - 0.5) * 0.1));
      let broken = step(0.5, fract(sin((sector * 3.0 + yao) * 12.9898) * 43758.5453));
      mk = onYao * step(inSector, 0.36) * (1.0 - broken * (1.0 - step(0.07, inSector)));
    } else if (bossMotif == 4) {
      // 蛛网：八道辐线 + 四圈略往里弯的丝
      let la = abs(fract(angS / (2.0 * PI) * 8.0) - 0.5) * (2.0 * PI / 8.0) * r;
      let sag = rr + 0.035 * cos(angS * 8.0);
      let ring4 = abs(fract(sag * 4.0) - 0.5) / 4.0 * span;
      mk = max(1.0 - smoothstep(0.02, 0.02 + px, la), 1.0 - smoothstep(0.02, 0.02 + px, ring4));
    } else {
      // 花瓣：五瓣的轮廓线
      let petal = 0.5 + 0.38 * abs(cos(angS * 2.5));
      mk = 1.0 - smoothstep(0.03, 0.03 + pa * 1.5, abs(rr - petal));
    }
    bossMk = mk * inside;
    bodyA = max(bodyA, bossMk * 0.42 * min(k / 0.75, 1.0));
  }
  // 填过去的地方纹还看得见：压深一点
  var rgb = bodyTint * bodyA * (1.0 - 0.4 * bossMk * filled);
  var alpha = bodyA;

  // 填充前沿的亮边：比底色亮、偏暖的一道。填满时它正好压在轮廓上
  let frontW = 0.075;
  let frontA = (1.0 - smoothstep(frontW * 0.5 - px, frontW * 0.5 + px, abs(dF + frontW * 0.5)))
             * inside * hasFill * smoothstep(0.0, 0.04, fill) * 0.95 * kLine;
  // 临界闪（M5 特效优化 E3）：预警（不是持续区域）填到 85% 前后，前沿和边线亮一下——"要来了"
  let crit = smoothstep(0.8, 0.86, fill) * (1.0 - smoothstep(0.9, 0.98, fill)) * f32(pattern != 1);
  let hot = (tint * 1.55 + vec3f(0.2, 0.12, 0.05) * max(tint.r, max(tint.g, tint.b))) * (1.0 + 0.9 * crit);
  rgb = rgb * (1.0 - frontA) + hot * frontA;
  alpha = alpha * (1.0 - frontA) + frontA;

  // 轮廓：干笔线，压在边界内侧
  let dryNow = strokeDry * (1.0 + 0.6 * lift * lift);
  var strokeMask = brushStroke(eu, sd, strokeW * (1.0 - 0.3 * lift), px, seed, dryNow) * strokeA;
  if (pattern == 3) {
    // 落点：四个方向各一道短刻度，圆心一点墨
    let quarter = PI * 0.5;
    let lateral = abs(fract(ang / quarter + 0.5) - 0.5) * quarter * r;
    let tick = (1.0 - smoothstep(0.03 - px, 0.03 + px, lateral))
             * smoothstep(-0.34 * span - px, -0.34 * span + px, sd) * inside;
    let dotR = max(0.07, span * 0.1) * (0.8 + 0.4 * vnoise2(vec2f(ang * 2.0 + seed * 9.0, seed)));
    let centre = 1.0 - smoothstep(dotR - px, dotR + px, r);
    strokeMask = max(strokeMask, max(tick, centre) * 0.9);
  }
  if (bossMotif > 0 && pattern != 1) {
    // 首领样式：双线边——里面再描一道细的
    strokeMask = max(strokeMask, brushStroke(eu + 3.0, sd + 0.2, strokeW * 0.6, px, seed + 0.37, strokeDry) * strokeA * 0.9);
  }
  strokeMask *= kLine;
  if (in.inner.a > 0.0 && pattern != 1) {
    // 边线内侧自带一道墨色的衬线：浅色的地面（白石广场）上红边也读得出，不靠地面衬
    let liner = (1.0 - smoothstep(0.035, 0.035 + px, abs(sd + strokeW + 0.03))) * inside * 0.5 * kLine * min(in.inner.a, 1.0);
    rgb = rgb * (1.0 - liner) + vec3f(0.02, 0.018, 0.016) * liner;
    alpha = alpha * (1.0 - liner) + liner;
  }
  let strokeCol = tint * (0.72 + 0.7 * crit);
  rgb = rgb * (1.0 - strokeMask) + strokeCol * strokeMask;
  alpha = alpha * (1.0 - strokeMask) + strokeMask;

  // 受光：进影子、天色暗下来时跟着变暗（按受光程度混合，暗处也读得出）；太阳底下不提亮——颜料不发光
  let up = vec3f(0.0, 1.0, 0.0);
  let sh = toonShade(vec3f(1.0), up, in.worldPos, 1.0, frame.ramp.z, 0.0);
  rgb *= mix(vec3f(1.0), min(sh.color, vec3f(1.0)), in.params.w);

  var out: FsOut;
  out.color = vec4f(rgb, alpha);
  out.gbuf = vec4f(0.0);
  return out;
}
`;

// ───────────────────────── 屏幕叠层：伤害数字、头顶血条 ─────────────────────────

/** 叠层 uniform 的浮点数个数 */
export const OVERLAY_FLOATS = 32;
export const OVERLAY = {
  misc: 0,
  ink: 4,
  rim: 8,
  barBack: 12,
  barLag: 16,
  barShield: 20,
  barFrame: 24,
  screen: 28,
} as const;

const OVERLAY_BINDINGS = /* wgsl */ `
struct Overlay {
  misc: vec4f,         // 伤害数字的特效时钟（秒）, 位移阻尼（每秒）, 其余未用
  ink: vec4f,          // rgb 数字的墨边（显示空间）
  rim: vec4f,          // rgb 会心样式的衬边（显示空间）
  barBack: vec4f,      // rgb 血条的底和墨框（显示空间）
  barLag: vec4f,       // rgb 拖影
  barShield: vec4f,    // rgb 护盾段
  barFrame: vec4f,     // rgb 精英双线框
  screen: vec4f,       // 画布（交换链）的宽, 高, 1/宽, 1/高：叠层按它画（3D 的渲染目标可以比它小）
};
@group(1) @binding(0) var<uniform> overlay: Overlay;
@group(1) @binding(1) var atlasTex: texture_2d<f32>;
@group(1) @binding(2) var atlasSampler: sampler;
fn toDisplay(c: vec3f) -> vec3f {
  let x = saturate(c);
  let lo = x * 12.92;
  let hi = 1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, x <= vec3f(0.0031308));
}
`;

/** 伤害数字每个字形实例的浮点数个数：锚点 3 + 出生时刻, 速度 2 + 寿命 + 字高, 四边形(em) 4, 图集格子(像素) 4, 颜色 3 + 样式 */
export const TEXT_INSTANCE_FLOATS = 20;

/**
 * 伤害数字：一个字形一个四边形。锚点投影到屏幕后，位移、弹跳、淡出全按年龄在顶点着色器里算，CPU 每帧不用碰实例数据。
 * 图集三个通道：R 字身、G 字身 + 细边（会心的衬边）、B 字身 + 粗边（墨边）。画在最终遍（显示空间），预乘 alpha。
 */
export const TEXT_SHADER = /* wgsl */ `${FRAME_STRUCT}${OVERLAY_BINDINGS}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) anchor: vec4f,   // xyz 世界锚点, w 出生时刻
  @location(1) motion: vec4f,   // xy 初速度（屏高比例 / 秒）, z 寿命, w 字高（屏高比例）
  @location(2) quad: vec4f,     // xy 左下角, zw 宽高（em，相对整行的中心和基线）
  @location(3) cell: vec4f,     // 图集里的格子（像素）：左, 上, 右, 下
  @location(4) color: vec4f,    // rgb 线性, a 样式（0 普通 1 会心）
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,    // rgb 显示空间, a 不透明度
  @location(2) @interpolate(flat) style: f32,
  @location(3) v: f32,          // 格子里从下到上 0..1
};
@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[in.vertex];
  let age = overlay.misc.x - in.anchor.w;
  let life = in.motion.z;
  let crit = in.color.a > 0.5;
  // 出现时放大弹一下：会心弹得狠，普通的轻轻一顿
  let pop = 1.0 + select(0.3, 0.9, crit) * exp(-age * 15.0) * cos(age * 21.0);
  let drag = overlay.misc.y;
  let drift = in.motion.xy * (1.0 - exp(-drag * age)) / drag;
  // 绕整行的中心（基线上方 0.36 em）缩放
  let pivot = vec2f(0.0, 0.36);
  let local = ((in.quad.xy + c * in.quad.zw - pivot) * pop + pivot) * in.motion.w;
  let toNdc = vec2f(2.0 * frame.viewport.y * frame.viewport.z, 2.0);
  let anchor = frame.viewProj * vec4f(in.anchor.xyz, 1.0);
  var out: VOut;
  let alive = age >= 0.0 && age < life && anchor.w > 1e-4;
  if (alive) {
    out.clip = vec4f(anchor.xy / anchor.w + (drift + local) * toNdc, 0.0, 1.0);
  } else {
    out.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  }
  let size = vec2f(textureDimensions(atlasTex));
  out.uv = mix(in.cell.xw, in.cell.zy, c) / size;
  let fade = saturate(age / 0.04) * (1.0 - smoothstep(0.667, 1.0, age / life));
  out.color = vec4f(toDisplay(in.color.rgb), fade);
  out.style = in.color.a;
  out.v = c.y;
  return out;
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  // mip 偏向清晰的一级：数字宁可略锐也不要糊
  let t = textureSampleBias(atlasTex, atlasSampler, in.uv, -0.6);
  let crit = in.style > 0.5;
  // 从外到内：墨边 →（会心）一圈衬边 → 字身；会心的字身上半截略提亮，像鎏金的反光
  var col = mix(overlay.ink.rgb, select(overlay.ink.rgb, overlay.rim.rgb, crit), t.g);
  let body = in.color.rgb * select(1.0, 0.9 + 0.22 * smoothstep(0.3, 0.75, in.v), crit);
  col = mix(col, body, t.r);
  let a = t.b * in.color.a;
  return vec4f(col * a, a);
}
`;

/** 贴图标签实例的浮点数个数：锚点 3 + 不透明度, 偏移 2 + 大小 2（画布像素）, 图集里的格子 4（归一化） */
export const LABEL_INSTANCE_FLOATS = 12;

/**
 * 贴图标签（labels.ts）：头顶的名字、状态字、台词气泡……一个标签一个四边形，按画布像素原样贴（不缩放、对齐到整像素），
 * 图集是 2D 画布画的、预乘过 alpha 的显示空间颜色，直接叠在最终遍上
 */
export const LABEL_SHADER = /* wgsl */ `${FRAME_STRUCT}${OVERLAY_BINDINGS}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) anchor: vec4f,   // xyz 世界锚点, w 不透明度
  @location(1) rect: vec4f,     // xy 左上角相对锚点投影的偏移, zw 宽高（画布像素，y 向下）
  @location(2) cell: vec4f,     // 图集里的格子（归一化）：左, 上, 右, 下
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) alpha: f32,
};
@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[in.vertex];
  var out: VOut;
  if (in.anchor.w < 0.0) {
    // 屏幕坐标的（LabelLayer.putScreen）：锚点就是左上角的画布像素，不投影；不透明度取负当的记号。
    // rect.xy = 绕小图中心的缩放（0 当 1）、转角（弧度，顺时针）——告急方位标的脉动、来袭的三角朝向
    let half = in.rect.zw * 0.5;
    let k = select(in.rect.x, 1.0, in.rect.x == 0.0);
    let q = (c * in.rect.zw - half) * k;
    let cs = cos(in.rect.y);
    let sn = sin(in.rect.y);
    let pixel = in.anchor.xy + half + vec2f(q.x * cs - q.y * sn, q.x * sn + q.y * cs);
    out.clip = vec4f(pixel.x * overlay.screen.z * 2.0 - 1.0, 1.0 - pixel.y * overlay.screen.w * 2.0, 0.0, 1.0);
  } else {
    let anchor = frame.viewProj * vec4f(in.anchor.xyz, 1.0);
    if (anchor.w > 1e-4) {
      let centre = (anchor.xy / anchor.w * vec2f(0.5, -0.5) + vec2f(0.5)) * overlay.screen.xy;
      let pixel = round(centre) + in.rect.xy + c * in.rect.zw;
      out.clip = vec4f(pixel.x * overlay.screen.z * 2.0 - 1.0, 1.0 - pixel.y * overlay.screen.w * 2.0, 0.0, 1.0);
    } else {
      out.clip = vec4f(2.0, 2.0, 2.0, 1.0);
    }
  }
  out.uv = mix(in.cell.xy, in.cell.zw, c);
  out.alpha = abs(in.anchor.w);
  return out;
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  return textureSampleLevel(atlasTex, atlasSampler, in.uv, 0.0) * in.alpha;
}
`;

/**
 * 屏幕形状实例的浮点数个数（shapes.ts）：几何 4（椭圆：中心 + 半轴；直条：起点 + 终点；画布像素）, 种类 + 线宽 + 虚线的实 / 空,
 * 描边色 4, 底色 4, 外圈色 4, 外圈宽 + 未用 3。颜色是显示空间、不预乘
 */
export const SHAPE_INSTANCE_FLOATS = 24;

/**
 * 屏幕形状（shapes.ts）：触屏的锁定圈、瞄准点（椭圆：描边往里、底铺满、外面一圈投影，同 CSS 的 border / background / box-shadow 0 0 0 w），
 * 瞄准线（直条：从起点起的虚线，外面一圈投影只在条外）。一个形状一个四边形，片元里按到边的距离（画布像素）抗锯齿；预乘 alpha 叠在最终遍上
 */
export const SHAPE_SHADER = /* wgsl */ `${FRAME_STRUCT}${OVERLAY_BINDINGS}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) geo: vec4f,      // 椭圆：中心 xy, 半轴 zw；直条：起点 xy, 终点 zw（画布像素）
  @location(1) style: vec4f,    // 种类（0 椭圆 1 直条）, 线宽, 虚线的实, 虚线的空
  @location(2) stroke: vec4f,
  @location(3) fill: vec4f,
  @location(4) outline: vec4f,
  @location(5) extra: vec4f,    // 外圈宽, 未用
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) local: vec2f,                      // 椭圆：相对中心；直条：沿条（从起点）, 横着（画布像素）
  @location(1) @interpolate(flat) geo: vec4f,     // 椭圆：半轴 xy；直条：长, 半宽
  @location(2) @interpolate(flat) style: vec4f,
  @location(3) @interpolate(flat) stroke: vec4f,
  @location(4) @interpolate(flat) fill: vec4f,
  @location(5) @interpolate(flat) outline: vec4f,
  @location(6) @interpolate(flat) ow: f32,
};
@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[in.vertex];
  let ow = max(in.extra.x, 0.0);
  let pad = ow + 1.5;
  var out: VOut;
  var pixel: vec2f;
  if (in.style.x < 0.5) {
    let r = max(in.geo.zw, vec2f(0.5));
    let local = c * (r + vec2f(pad));
    pixel = in.geo.xy + local;
    out.local = local;
    out.geo = vec4f(r, 0.0, 0.0);
  } else {
    let d = in.geo.zw - in.geo.xy;
    let len = length(d);
    let dir = select(vec2f(1.0, 0.0), d / max(len, 1e-4), len > 1e-4);
    let nrm = vec2f(-dir.y, dir.x);
    let hw = in.style.y * 0.5;
    let s = mix(-pad, len + pad, c.x * 0.5 + 0.5);
    let n = c.y * (hw + pad);
    pixel = in.geo.xy + dir * s + nrm * n;
    out.local = vec2f(s, n);
    out.geo = vec4f(len, hw, 0.0, 0.0);
  }
  out.clip = vec4f(pixel.x * overlay.screen.z * 2.0 - 1.0, 1.0 - pixel.y * overlay.screen.w * 2.0, 0.0, 1.0);
  out.style = in.style;
  out.stroke = in.stroke;
  out.fill = in.fill;
  out.outline = in.outline;
  out.ow = ow;
  return out;
}
/** 到椭圆边的近似有向距离（像素，里面为负）：隐函数除以梯度的长 */
fn ellipseDist(p: vec2f, r: vec2f) -> f32 {
  let rr = max(r, vec2f(1e-3));
  let q = p / rr;
  let k = length(q);
  let g = length(p / (rr * rr));
  if (g < 1e-6) {
    return -min(rr.x, rr.y);
  }
  return (k - 1.0) * k / g;
}
fn cover(d: f32) -> f32 {
  return 1.0 - smoothstep(-0.5, 0.5, d);
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let p = in.local;
  var inside: f32;
  var body: f32;
  var halo: f32;
  if (in.style.x < 0.5) {
    let r = in.geo.xy;
    inside = cover(ellipseDist(p, r));
    let bw = in.style.y;
    let inner = select(0.0, cover(ellipseDist(p, r - vec2f(bw))), bw < min(r.x, r.y));
    body = max(inside - inner, 0.0);
    halo = select(0.0, max(cover(ellipseDist(p, r + vec2f(in.ow))) - inside, 0.0), in.ow > 0.0);
  } else {
    let len = in.geo.x;
    let hw = in.geo.y;
    let box = max(max(-p.x, p.x - len), abs(p.y) - hw);
    inside = cover(box);
    // 虚线：从起点起实 on、空 off（同 CSS 的 repeating-linear-gradient，硬边，按一个像素抗锯齿）
    var dash = 1.0;
    let on = in.style.z;
    let period = on + in.style.w;
    if (on > 0.0 && in.style.w > 0.0) {
      let m = p.x - floor(p.x / period) * period;
      dash = max(saturate(min(m + 0.5, on - m + 0.5)), saturate(m - period + 0.5));
    }
    body = inside * dash;
    halo = select(0.0, max(cover(box - in.ow) - inside, 0.0), in.ow > 0.0);
  }
  // 从下到上：外圈（只在外沿以外）→ 底（铺满外沿以内）→ 描边 / 条身
  let fa = in.fill.a * inside;
  let sa = in.stroke.a * body;
  var col = in.fill.rgb * fa;
  var a = fa;
  col = in.stroke.rgb * sa + col * (1.0 - sa);
  a = sa + a * (1.0 - sa);
  let ha = in.outline.a * halo;
  col += in.outline.rgb * ha;
  a += ha;
  return vec4f(col, a);
}
`;

/** 血条实例的浮点数个数：锚点 3 + 不透明度, 宽 + 高 + 精英 + 屏幕下移, 当前值 + 拖影 + 护盾 + 未用, 颜色 3 + 未用 */
export const BAR_INSTANCE_FLOATS = 16;

/** 头顶血条：一个条一个四边形，分段在片元里按横坐标切。线宽按 1080p 的像素数给，随画布高度等比缩放 */
export const BAR_SHADER = /* wgsl */ `${FRAME_STRUCT}${OVERLAY_BINDINGS}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) anchor: vec4f,   // xyz 世界锚点, w 不透明度（0 = 不画）
  @location(1) size: vec4f,     // 宽, 高（屏高比例）, 精英, 投影之后往下挪多少（屏高比例）
  @location(2) values: vec4f,   // 当前值, 拖影, 护盾（0..1）, 未用
  @location(3) color: vec4f,    // rgb 线性
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) local: vec2f,                      // 相对条中心（像素，y 向上）
  @location(1) @interpolate(flat) half: vec2f,    // 条本体的半宽半高（像素）
  @location(2) @interpolate(flat) values: vec4f,
  @location(3) @interpolate(flat) color: vec4f,   // rgb 显示空间, a 不透明度
  @location(4) @interpolate(flat) elite: f32,
};
/** 本体之外留给墨框和精英框的边（1080p 像素） */
const BAR_PAD = 8.0;
@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[in.vertex];
  let h = overlay.screen.y;
  let unit = h / 1080.0;
  // 本体对齐到整像素：细条在亚像素位置上会忽粗忽细
  let half = max(round(in.size.xy * h * 0.5), vec2f(1.0));
  let local = c * (half + vec2f(BAR_PAD * unit));
  let anchor = frame.viewProj * vec4f(in.anchor.xyz, 1.0);
  var out: VOut;
  if (in.anchor.w > 0.0 && anchor.w > 1e-4) {
    let centre = (anchor.xy / anchor.w * vec2f(0.5, -0.5) + vec2f(0.5)) * overlay.screen.xy;
    let pixel = round(centre + vec2f(0.0, in.size.w * h)) + vec2f(local.x, -local.y);
    out.clip = vec4f(pixel.x * overlay.screen.z * 2.0 - 1.0, 1.0 - pixel.y * overlay.screen.w * 2.0, 0.0, 1.0);
  } else {
    out.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  }
  out.local = local;
  out.half = half;
  out.values = in.values;
  out.color = vec4f(toDisplay(in.color.rgb), in.anchor.w);
  out.elite = in.size.z;
  return out;
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let unit = overlay.screen.y / 1080.0;
  let q = in.local;
  let hw = in.half;
  // 到条本体边界的距离（像素），内部为负
  let d = max(abs(q.x) - hw.x, abs(q.y) - hw.y);
  let x = (q.x + hw.x) / (2.0 * hw.x);
  let y = (q.y + hw.y) / (2.0 * hw.y);
  let aa = 0.5 / (2.0 * hw.x);
  let value = saturate(in.values.x);
  let lag = saturate(in.values.y);
  let shield = saturate(in.values.z);

  // 墨框：本体外面一圈
  let border = 1.5 * unit;
  var a = 1.0 - smoothstep(border - 0.5, border + 0.5, d);
  var col = overlay.barBack.rgb;
  // 底：比墨框亮一点的暗色，空血时看得出条的范围
  var body = mix(overlay.barBack.rgb, vec3f(0.36, 0.33, 0.3), 0.55);
  // 拖影：刚掉的那一截
  body = mix(body, overlay.barLag.rgb, (1.0 - smoothstep(lag - aa, lag + aa, x)) * step(value, lag));
  // 当前值：上面三分之一提亮一档，下沿压暗一档
  var fillCol = in.color.rgb;
  fillCol = mix(fillCol, vec3f(1.0), 0.22 * step(0.62, y));
  fillCol *= 1.0 - 0.18 * step(y, 0.22);
  body = mix(body, fillCol, (1.0 - smoothstep(value - aa, value + aa, x)) * step(0.0005, value));
  // 护盾：接在当前值右边；放不下就贴着右端往回盖。斜纹
  let s0 = min(value, 1.0 - shield);
  let s1 = s0 + shield;
  let inShield = smoothstep(s0 - aa, s0 + aa, x) * (1.0 - smoothstep(s1 - aa, s1 + aa, x)) * step(0.0005, shield);
  let hatch = smoothstep(0.35, 0.65, abs(fract((q.x + q.y) / (5.0 * unit)) - 0.5) * 2.0);
  body = mix(body, overlay.barShield.rgb * (0.78 + 0.22 * hatch), inShield);
  col = mix(col, body, 1.0 - smoothstep(-0.5, 0.5, d));

  if (in.elite > 0.5) {
    // 精英：古籍双线框，外粗内细，鎏金；框下面垫一层墨保证亮地面上也读得出
    let backing = 1.0 - smoothstep(7.0 * unit - 0.5, 7.0 * unit + 0.5, d);
    a = max(a, backing);
    let thin = smoothstep(2.3 * unit - 0.5, 2.3 * unit + 0.5, d) * (1.0 - smoothstep(3.3 * unit - 0.5, 3.3 * unit + 0.5, d));
    let thick = smoothstep(4.3 * unit - 0.5, 4.3 * unit + 0.5, d) * (1.0 - smoothstep(6.2 * unit - 0.5, 6.2 * unit + 0.5, d));
    col = mix(col, overlay.barFrame.rgb, max(thin, thick));
  }
  a *= in.color.a;
  return vec4f(col * a, a);
}
`;

// ───────────────────────── 界面层（ui.ts，@dream/ui 的绘制清单） ─────────────────────────

/** 界面实例的浮点数个数（8 个 vec4，排布见 ui.ts 的 UI_FIELDS） */
export const UI_INSTANCE_FLOATS = 32;
/** 界面 uniform 的浮点数个数：画布宽, 高, 1/宽, 1/高；像素比, 未用 ×3 */
export const UI_UNIFORM_FLOATS = 8;

/**
 * 界面层：整层界面一次绘制。一个实例一个四边形，按种类分五样（全在一条管线里，按实例的先后叠）：
 *   0 圆角矩形：底色（可以是上→下 / 左→右的线性渐变）+ 往里的描边 + 软影，按到圆角矩形的有向距离在片元里算
 *     （软影是同一个形状往下挪、按距离羽化，只露在盒子外）
 *   1 小图：2D 画布画的字，位置对齐整像素、按图集像素原样贴（编号 → 图集位置查 paintRects）
 *   2 字形：距离场，按"每个图集像素是几个画布像素"把距离换成画布像素再抗锯齿，任何字号都清楚；可以往外描一圈边
 *   3 图集块：图标、图片、九宫格的一格，乘染色
 *   4 进度条：圆角矩形里切三段（当前值 / 拖影 / 底）：横条按横坐标切；扇形从正上方起顺时针按角度切（冷却遮罩）
 * 种类上再加 8 = 这个实例画成灰的（算完颜色去色：黑白的场面里把一块界面压成黑白）。
 * 每个实例带自己的裁剪矩形（可以有圆角）：滚动区不切管线状态、不用剪刀。
 * 输入的颜色是线性的，这里转显示空间；画在最终遍（画布，显示空间），预乘 alpha
 */
export const UI_SHADER = /* wgsl */ `
struct UiFrame {
  screen: vec4f,   // 画布宽, 高, 1/宽, 1/高（画布像素）
  misc: vec4f,     // 像素比（画布像素 / CSS 像素）, 对齐到像素（1 = 开）, 未用
};
@group(0) @binding(0) var<uniform> ui: UiFrame;
@group(0) @binding(1) var paintTex: texture_2d<f32>;
@group(0) @binding(2) var glyphTex: texture_2d<f32>;
@group(0) @binding(3) var spriteTex: texture_2d<f32>;
@group(0) @binding(4) var uiSampler: sampler;
@group(0) @binding(5) var<storage, read> paintRects: array<vec4f>;

fn uiDisplay(c: vec3f) -> vec3f {
  let x = saturate(c);
  let lo = x * 12.92;
  let hi = 1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, x <= vec3f(0.0031308));
}

struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) rect: vec4f,     // 左上 xy、宽高（CSS 像素）
  @location(1) clip: vec4f,     // 裁剪矩形 x0 y0 x1 y1（CSS 像素）
  @location(2) fill: vec4f,     // 主色（线性 rgba）
  @location(3) uv: vec4f,       // 图集像素 / 小图编号 / 条的值、拖影、形状（0 横条 1 扇形 2 逆时针的扇形） / 圆角矩形的渐变终点色
  @location(4) style: vec4f,    // 种类（低三位；加 8 = 画成灰的）, 圆角, 描边宽, 裁剪圆角（CSS 像素）
  @location(5) border: vec4f,   // 描边色；条的底色
  @location(6) shadow: vec4f,   // 软影色；条的拖影色
  @location(7) extra: vec4f,    // 软影模糊, 软影下移（CSS 像素）, 距离场半径（图集像素）, 渐变方向（0 不渐变 1 上→下 2 左→右）
};
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) pixel: vec2f,                      // 画布像素
  @location(1) uv: vec2f,                         // 归一化的贴图坐标
  @location(2) @interpolate(flat) box: vec4f,     // 左上 xy、宽高 zw（画布像素）
  @location(3) @interpolate(flat) clip: vec4f,    // 画布像素
  @location(4) @interpolate(flat) fill: vec4f,    // 显示空间 rgb, a
  @location(5) @interpolate(flat) border: vec4f,
  @location(6) @interpolate(flat) shadow: vec4f,
  @location(7) @interpolate(flat) style: vec4f,   // 种类, 圆角, 描边宽, 裁剪圆角（画布像素）
  @location(8) @interpolate(flat) extra: vec4f,   // 软影模糊, 软影下移（画布像素）, 圆角矩形：渐变方向；字形：每图集像素几个画布像素, 距离场半径；条：值, 拖影
  @location(9) @interpolate(flat) grad: vec4f,    // 圆角矩形的渐变终点色（显示空间 rgb, a）；条：x = 形状（0 横条 1 扇形 2 逆时针的扇形）
};

@vertex
fn vs(in: VIn) -> VOut {
  var corners = array<vec2f, 4>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[in.vertex];
  let r = ui.misc.x;
  let kind = u32(in.style.x + 0.5) & 7u;
  var box = in.rect * r;
  var bw = in.style.z * r;
  var clip = in.clip * r;
  // 对齐到画布像素（小图本来就对齐；字形是距离场，不对齐）：四条边各自取整，本来有宽度的至少留一个像素；描边至少一个像素
  if (ui.misc.y > 0.5 && kind != 1u && kind != 2u) {
    let p0 = round(box.xy);
    let p1 = round(box.xy + box.zw);
    box = vec4f(p0, max(p1 - p0, select(vec2f(0.0), vec2f(1.0), box.zw > vec2f(0.2))));
    if (bw > 0.0) {
      bw = max(1.0, round(bw));
    }
  }
  if (ui.misc.y > 0.5) {
    clip = round(clip);
  }
  var out: VOut;
  var grow = 0.0;
  out.uv = vec2f(0.0);
  out.extra = vec4f(in.extra.x * r, in.extra.y * r, 0.0, 0.0);
  out.grad = vec4f(0.0);
  if (kind == 1u) {
    // 小图：对齐整像素，大小就是图集里那一格的像素（不缩放、不重采样）
    let pr = paintRects[u32(in.uv.x + 0.5)];
    box = vec4f(round(in.rect.xy * r), pr.zw);
    out.uv = (pr.xy + c * pr.zw) / vec2f(textureDimensions(paintTex));
  } else if (kind == 2u) {
    out.uv = mix(in.uv.xy, in.uv.zw, c) / vec2f(textureDimensions(glyphTex));
    out.extra.z = box.z / max(in.uv.z - in.uv.x, 1.0);
    out.extra.w = in.extra.z;
  } else if (kind == 3u) {
    out.uv = mix(in.uv.xy, in.uv.zw, c) / vec2f(textureDimensions(spriteTex));
  } else if (kind == 4u) {
    out.extra.z = in.uv.x;
    out.extra.w = in.uv.y;
    out.grad = vec4f(in.uv.z, 0.0, 0.0, 0.0);
    grow = 1.0;
  } else {
    // 圆角矩形：四边让出软影和抗锯齿的地方；渐变的终点色在 uv 那一格
    grow = in.extra.x * r + abs(in.extra.y * r) + 1.0;
    out.extra.z = in.extra.w;
    if (in.extra.w > 0.5) {
      out.grad = vec4f(uiDisplay(in.uv.rgb), in.uv.a);
    }
  }
  let p = box.xy - vec2f(grow) + c * (box.zw + vec2f(2.0 * grow));
  out.pos = vec4f(p.x * ui.screen.z * 2.0 - 1.0, 1.0 - p.y * ui.screen.w * 2.0, 0.0, 1.0);
  if (box.z <= 0.0 || box.w <= 0.0 || in.fill.a + in.border.a + in.shadow.a + out.grad.a <= 0.0) {
    out.pos = vec4f(2.0, 2.0, 2.0, 1.0);
  }
  out.pixel = p;
  out.box = box;
  out.clip = clip;
  out.fill = vec4f(uiDisplay(in.fill.rgb), in.fill.a);
  out.border = vec4f(uiDisplay(in.border.rgb), in.border.a);
  out.shadow = vec4f(uiDisplay(in.shadow.rgb), in.shadow.a);
  out.style = vec4f(in.style.x, in.style.y * r, bw, in.style.w * r);
  return out;
}

/** 到圆角矩形边的有向距离（里面为负）：p 相对中心，half 半宽高，rad 圆角 */
fn sdRound(p: vec2f, half: vec2f, rad: f32) -> f32 {
  let q = abs(p) - half + vec2f(rad);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - rad;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let p = in.pixel;
  // 逐实例的裁剪（滚动区、圆角面板里的滚动区）：边上按一个像素抗锯齿
  let c = in.clip;
  var clipCov = saturate(min(min(p.x - c.x, c.z - p.x), min(p.y - c.y, c.w - p.y)) + 0.5);
  if (in.style.w > 0.0) {
    let ch = (c.zw - c.xy) * 0.5;
    clipCov = min(clipCov, saturate(0.5 - sdRound(p - (c.xy + ch), ch, min(in.style.w, min(ch.x, ch.y)))));
  }
  if (clipCov <= 0.0) {
    discard;
  }
  let tag = u32(in.style.x + 0.5);
  let kind = tag & 7u;
  var col = vec4f(0.0);
  if (kind == 0u) {
    let half = in.box.zw * 0.5;
    let centre = in.box.xy + half;
    let rad = min(in.style.y, min(half.x, half.y));
    let d = sdRound(p - centre, half, rad);
    let cover = saturate(0.5 - d);
    let bw = in.style.z;
    let inner = select(cover, saturate(0.5 - (d + bw)), bw > 0.0);
    // 渐变：在显示空间里从 fill 插到 grad（1 = 上→下，2 = 左→右）
    var fillc = in.fill;
    if (in.extra.z > 0.5) {
      let t = select(saturate((p.y - in.box.y) / max(in.box.w, 1.0)), saturate((p.x - in.box.x) / max(in.box.z, 1.0)), in.extra.z > 1.5);
      fillc = mix(in.fill, in.grad, t);
    }
    let fa = fillc.a * inner;
    let ra = in.border.a * max(cover - inner, 0.0);
    var rgb = fillc.rgb * fa + in.border.rgb * ra;
    var a = fa + ra;
    if (in.shadow.a > 0.0) {
      let blur = max(in.extra.x, 0.5);
      let ds = sdRound(p - centre - vec2f(0.0, in.extra.y), half, rad);
      // 只露在盒子外面（半透明的盒子底下不透出影子）
      let sa = in.shadow.a * (1.0 - smoothstep(-blur, blur, ds)) * (1.0 - cover);
      rgb += in.shadow.rgb * sa * (1.0 - a);
      a += sa * (1.0 - a);
    }
    col = vec4f(rgb, a);
  } else if (kind == 1u) {
    col = textureSampleLevel(paintTex, uiSampler, in.uv, 0.0) * in.fill.a;
  } else if (kind == 2u) {
    let t = textureSampleLevel(glyphTex, uiSampler, in.uv, 0.0).r;
    let dist = (t - 0.5) * 2.0 * in.extra.w * in.extra.z;
    let a = saturate(dist + 0.5) * in.fill.a;
    col = vec4f(in.fill.rgb * a, a);
    if (in.style.z > 0.0) {
      // 描边：同一个距离场往外 style.z 个画布像素，字盖在描边上。夹在距离场的半径里面少一个像素：
      // 再宽的话格子边上（距离场到头的地方）也会算进描边，整个四边形泛出一层底色
      let sw = min(in.style.z, in.extra.w * in.extra.z - 1.0);
      let sa = saturate(dist + sw + 0.5) * in.border.a;
      col = vec4f(col.rgb + in.border.rgb * sa * (1.0 - a), a + sa * (1.0 - a));
    }
  } else if (kind == 3u) {
    let t = textureSampleLevel(spriteTex, uiSampler, in.uv, 0.0);
    col = vec4f(t.rgb * in.fill.rgb, t.a) * in.fill.a;
  } else {
    let half = in.box.zw * 0.5;
    let rad = min(in.style.y, min(half.x, half.y));
    let cover = saturate(0.5 - sdRound(p - (in.box.xy + half), half, rad));
    var inValue = 0.0;
    var inTrail = 0.0;
    if (in.grad.x > 0.5) {
      // 扇形：从正上方起顺时针的角度占一圈的几分之几；边按"离那条半径几个像素"抗锯齿。
      // 起点（0）和终点（1）是同一条半径：值到 1 时整块都是，值是 0 时整块都不是
      let q = p - (in.box.xy + half);
      // 形状 2 = 逆时针：把角度镜像过来
      let cw = fract(atan2(q.x, -q.y) / 6.2831853 + 1.0);
      let turn = select(cw, 1.0 - cw, in.grad.x > 1.5);
      let arc = 6.2831853 * max(length(q), 0.5);
      inValue = select(saturate(min(turn, in.extra.z - turn) * arc + 0.5), step(0.5, in.extra.z), in.extra.z <= 0.0 || in.extra.z >= 1.0);
      inTrail = select(saturate(min(turn, in.extra.w - turn) * arc + 0.5), step(0.5, in.extra.w), in.extra.w <= 0.0 || in.extra.w >= 1.0);
    } else {
      let w = max(in.box.z, 1.0);
      let fx = (p.x - in.box.x) / w;
      inValue = saturate((in.extra.z - fx) * w + 0.5);
      inTrail = saturate((in.extra.w - fx) * w + 0.5);
    }
    var rgb = in.border.rgb * in.border.a;
    var a = in.border.a;
    let ta = in.shadow.a * max(inTrail - inValue, 0.0);
    rgb = in.shadow.rgb * ta + rgb * (1.0 - ta);
    a = ta + a * (1.0 - ta);
    let va = in.fill.a * inValue;
    rgb = in.fill.rgb * va + rgb * (1.0 - va);
    a = va + a * (1.0 - va);
    col = vec4f(rgb, a) * cover;
  }
  if (tag >= 8u) {
    // 去色：显示空间里按亮度的权重合成一个数（同 CSS 的 grayscale(1)）；预乘过 alpha 的颜色直接算，alpha 不动
    col = vec4f(vec3f(dot(col.rgb, vec3f(0.2126, 0.7152, 0.0722))), col.a);
  }
  return col * clipCov;
}
`;

// ───────────────────────── 泛光 ─────────────────────────

/**
 * 泛光：取 HDR 里超过阈值的部分，逐级缩小再逐级放大叠回去（dual filter），最终遍按强度加到画面上。
 * 亮度按 rgb 的最大分量算——朱砂、火这种很红的颜色按亮度公式会被低估。
 */
export const BLOOM_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct Bloom {
  params: vec4f,   // 阈值, 软膝宽度, 其余未用
};
@group(0) @binding(2) var<uniform> bloom: Bloom;
${FULLSCREEN_VS}
fn bright(c0: vec3f) -> vec3f {
  let c = min(max(c0, vec3f(0.0)), vec3f(64.0));
  let m = max(c.r, max(c.g, c.b));
  let t = bloom.params.x;
  let k = max(bloom.params.y, 1e-4);
  // 软膝：阈值下面 k 宽的一段二次过渡，亮度刚过线的东西不会突然冒光
  let soft = clamp(m - t + k, 0.0, 2.0 * k);
  let w = max(soft * soft / (4.0 * k), m - t) / max(m, 1e-4);
  return c * max(w, 0.0);
}
fn tap(uv: vec2f) -> vec3f {
  return textureSampleLevel(src, smp, uv, 0.0).rgb;
}
/** 取亮部并缩到一半：四个双线性采样盖住 4×4 个源像素，各自取亮部再平均 */
@fragment
fn fsPrefilter(in: FsIn) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  let sum = bright(tap(in.uv + vec2f(-t.x, -t.y))) + bright(tap(in.uv + vec2f(t.x, -t.y)))
          + bright(tap(in.uv + vec2f(-t.x, t.y))) + bright(tap(in.uv + vec2f(t.x, t.y)));
  return vec4f(sum * 0.25, 1.0);
}
/** 缩小一级 */
@fragment
fn fsDown(in: FsIn) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  let sum = tap(in.uv) * 4.0
          + tap(in.uv + vec2f(-t.x, -t.y)) + tap(in.uv + vec2f(t.x, -t.y))
          + tap(in.uv + vec2f(-t.x, t.y)) + tap(in.uv + vec2f(t.x, t.y));
  return vec4f(sum / 8.0, 1.0);
}
/** 放大一级（加色叠到目标上） */
@fragment
fn fsUp(in: FsIn) -> @location(0) vec4f {
  let h = 0.5 / vec2f(textureDimensions(src));
  let sum = tap(in.uv + vec2f(-h.x * 2.0, 0.0)) + tap(in.uv + vec2f(h.x * 2.0, 0.0))
          + tap(in.uv + vec2f(0.0, -h.y * 2.0)) + tap(in.uv + vec2f(0.0, h.y * 2.0))
          + (tap(in.uv + vec2f(-h.x, h.y)) + tap(in.uv + vec2f(h.x, h.y))
           + tap(in.uv + vec2f(-h.x, -h.y)) + tap(in.uv + vec2f(h.x, -h.y))) * 2.0;
  return vec4f(sum / 12.0, 1.0);
}
/** 局部曝光的小图（八分之一）：亮度取对数，存值和平方 */
@fragment
fn fsLocal(in: FsIn) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var sum = vec2f(0.0);
  for (var y = 0; y < 4; y++) {
    for (var x = 0; x < 4; x++) {
      let c = tap(in.uv + (vec2f(f32(x), f32(y)) * 2.0 - 3.0) * t);
      let l = clamp(log2(max(dot(c, vec3f(0.2126, 0.7152, 0.0722)), 1e-4)), -13.0, 6.0);
      sum += vec2f(l, l * l);
    }
  }
  return vec4f(sum / 16.0, 0.0, 1.0);
}
fn wide(uv: vec2f, axis: vec2f) -> vec4f {
  let t = axis / vec2f(textureDimensions(src));
  var sum = vec2f(0.0);
  var w = 0.0;
  for (var i = -7; i <= 7; i++) {
    let k = exp(-f32(i * i) / 24.0);
    sum += textureSampleLevel(src, smp, uv + t * f32(i) * 1.6, 0.0).xy * k;
    w += k;
  }
  return vec4f(sum / w, 0.0, 1.0);
}
@fragment
fn fsLocalH(in: FsIn) -> @location(0) vec4f { return wide(in.uv, vec2f(1.0, 0.0)); }
@fragment
fn fsLocalV(in: FsIn) -> @location(0) vec4f { return wide(in.uv, vec2f(0.0, 1.0)); }
`;

// ───────────────────────── 水面 ─────────────────────────

/** 三道波展开成 WGSL（和 water.ts 的 waveField 同一个公式） */
function wavesWgsl(): string {
  const parts = WAVES.map((w) => {
    const cx = Math.cos(w.angle).toFixed(6);
    const cz = Math.sin(w.angle).toFixed(6);
    return `  {
    let k = TAU / max(0.05, water.wave.y * ${w.length.toFixed(4)});
    let d = vec2f(${cx}, ${cz});
    let ph = k * dot(d, p) - t * k * water.wave.z * ${w.speed.toFixed(4)} + ${w.phase.toFixed(4)};
    h += ${w.amp.toFixed(4)} * sin(ph);
    g += (${w.amp.toFixed(4)} * k * cos(ph)) * d;
  }`;
  });
  return `fn waves(p: vec2f, t: f32) -> vec3f {
  var h = 0.0;
  var g = vec2f(0.0);
${parts.join('\n')}
  return vec3f(h, g);
}`;
}

/**
 * 逐根的发丝（strands.ts / strandsgpu.ts）。每个点两个顶点，顶点着色器里朝镜头摊开；细过 more2.x 个像素的不再变细、按比例变透明。
 * 着色：Marschner 三瓣的近似（纵向用高斯、方位角用 Karis 2016 给 UE4 的那几条拟合），漫反射是 Kajiya-Kay 的 sin(T, L)，
 * 大面的明暗照"朝外"的方向给一个包裹光，自遮挡按点里带的深度压暗。光的颜色在这个引擎里含了 π，所以高光乘 π。
 */
/** 发丝的两个着色器（主遍、阴影遍）共用的那一段：uniform、顶点输入、骨头的蒙皮 */
const STRANDS_COMMON = /* wgsl */ `
struct Strands {
  model: mat4x4f,
  root: vec4f,     // rgb 发根色, w 发根粗（米）
  tip: vec4f,      // rgb 发梢色, w 发梢粗（米）
  spec: vec4f,     // R 的强度, 纵向宽度（弧度）, TRT 的强度, TT 的强度
  more: vec4f,     // 逐根的明暗差, 自遮挡, 鳞片倾角（弧度）, 远了合并之后加粗几倍
  more2: vec4f,    // 最细几个像素, 投影子时的粗细（米）, 投影子时顺光后挪（米）, 受击闪（正负同蒙皮实例的 flash）
  more3: vec4f,    // 盖采样点的办法（0 逐像素随机, 1 逐根一致）, 梢上收尖的那一段, 天光的那圈反光, 逆光的亮边
  bones: array<mat4x4f, ${STRAND_BONES}>,
};
@group(1) @binding(0) var<uniform> strands: Strands;

struct StrandIn {
  @location(0) pos: vec3f,
  @location(1) tan: vec3f,
  @location(2) outward: vec3f,
  @location(3) uvr: vec4f,      // 左右 -1..1, 沿发丝 0..1, 随机数, 深度
  @location(4) joints: vec4u,
  @location(5) weights: vec4f,
};

// 静止 → 世界：先按骨头（会动的那几段），再乘整份的 model
fn strandMatrix(in: StrandIn) -> mat4x4f {
  let b = strands.bones[in.joints.x] * in.weights.x + strands.bones[in.joints.y] * in.weights.y
        + strands.bones[in.joints.z] * in.weights.z + strands.bones[in.joints.w] * in.weights.w;
  return strands.model * b;
}
`;

export const STRANDS_SHADER = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}${NOISE}${FOG}${LIGHTING}${STRANDS_COMMON}
override A2C: bool = true;

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) tangent: vec3f,
  @location(2) outward: vec3f,
  @location(3) uvr: vec4f,      // 左右 -1..1, 沿发丝 0..1, 随机数, 深度
  @location(4) fade: f32,
};

@vertex
fn vs(in: StrandIn) -> VsOut {
  var out: VsOut;
  let m = strandMatrix(in);
  let uvr = in.uvr;
  var wp = (m * vec4f(in.pos, 1.0)).xyz;
  let t = normalize((m * vec4f(in.tan, 0.0)).xyz);
  let toCam = frame.cameraPos.xyz - wp;
  let dist = max(length(toCam), 1e-4);
  var sd = cross(t, toCam / dist);
  let sl = length(sd);
  sd = select(vec3f(1.0, 0.0, 0.0), sd / max(sl, 1e-6), sl > 1e-4);
  var w = mix(strands.root.w, strands.tip.w, uvr.y) * strands.more.w;
  if (strands.more3.y > 0.0) { w *= sqrt(saturate((1.0 - uvr.y) / strands.more3.y)); }
  let minW = frame.lightDir.w * dist * strands.more2.x;
  out.fade = min(1.0, w / max(minW, 1e-9));
  wp += sd * (uvr.x * max(w, minW) * 0.5);
  out.worldPos = wp;
  out.tangent = t;
  out.outward = (m * vec4f(in.outward, 0.0)).xyz;
  out.uvr = uvr;
  out.clip = frame.viewProj * vec4f(wp, 1.0);
  return out;
}

fn strandLobe(x: f32, width: f32) -> f32 {
  return exp(-0.5 * x * x / (width * width)) / (width * 2.5066);
}

struct StrandOut {
  @location(0) color: vec4f,
  @location(1) gbuf: vec4f,
  @builtin(sample_mask) mask: u32,
};

@fragment
fn fs(in: VsOut) -> StrandOut {
  lightJitter = ign(in.clip.xy + frame.fxInfo.z);
  var out: StrandOut;
  out.gbuf = vec4f(0.0);
  // 覆盖率：细过一个像素的发丝、发梢按比例只盖住一部分采样点，盖哪几个逐像素逐根随机挑。
  // 不能用 alpha-to-coverage：同一个透明度它每次盖的是同样那几个采样点，几十根叠在一起也填不满，远看整头就是一层虚影
  let h = fract(sin(dot(in.clip.xy + vec2f(in.uvr.z * 91.7, in.uvr.z * 37.3), vec2f(12.9898, 78.233))) * 43758.5453);
  let h2 = fract(sin(dot(in.clip.yx + vec2f(in.uvr.z * 13.1, in.uvr.z * 57.9), vec2f(39.3468, 11.135))) * 24634.6345);
  let tipFade = select(1.0 - smoothstep(0.85, 1.0, in.uvr.y), 1.0, strands.more3.y > 0.0);
  let alpha = in.fade * tipFade;
  out.mask = 0xFu;
  if (A2C) {
    // 逐根一致：同一根从头到尾挑同一个采样点，一条一像素宽的带子每行正好盖住它一次，是连着的淡线；
    // 根和根之间错开，叠多了照样填得满
    let steady = strands.more3.x > 0.5;
    let g = select(h, fract(in.uvr.z * 8191.0), steady);
    let g2 = select(h2, fract(in.uvr.z * 1237.0 + 0.37), steady);
    // 不满一个采样点的零头也是随机取舍，不拿半透明去凑：淡的那根先画、写了深度，后头更黑的就盖不上来，梢上一截一截漏出底下的亮衣裳
    let n = u32(floor(alpha * 4.0 + g));
    if (n == 0u) { discard; }
    let bits = (1u << min(n, 4u)) - 1u;
    let r = u32(g2 * 4.0) & 3u;
    out.mask = ((bits << r) | (bits >> (4u - r))) & 0xFu;
  } else if (alpha < h) {
    discard;
  }

  let T = normalize(in.tangent);
  let V = normalize(frame.cameraPos.xyz - in.worldPos);
  let L = frame.lightDir.xyz;
  let N = normalize(in.outward);
  // 远了合并的（more.w > 1）：一根顶着好几根画，根和根之间的差别照平均收小，不然每一根都是一道跳眼的亮线、暗线
  let rnd = 0.5 + (in.uvr.z - 0.5) * inverseSqrt(max(strands.more.w, 1.0));
  let depth = in.uvr.w;
  var base = mix(strands.root.rgb, strands.tip.rgb, smoothstep(0.0, 1.0, in.uvr.y));
  base *= 1.0 + (rnd - 0.5) * 2.0 * strands.more.x;

  let sTL = clamp(dot(T, L), -1.0, 1.0);
  let sTV = clamp(dot(T, V), -1.0, 1.0);
  let cTL = sqrt(max(1.0 - sTL * sTL, 0.0));
  let thI = asin(sTL);
  let thR = asin(sTV);
  let thH = (thI + thR) * 0.5;
  let cosThD = cos((thR - thI) * 0.5);
  // 方位角差：光和视线各自去掉沿发丝的那一份
  let Lp = L - T * sTL;
  let Vp = V - T * sTV;
  let cosPhi = dot(Lp, Vp) * inverseSqrt(max(dot(Lp, Lp) * dot(Vp, Vp), 1e-8));
  let cosHalfPhi = sqrt(saturate(0.5 + 0.5 * cosPhi));

  let beta = strands.spec.y * (0.8 + 0.4 * rnd);
  let a = strands.more.z;
  // R：表面的白反射，朝发根那头挪 2a
  let fr = 0.046 + 0.954 * pow(1.0 - sqrt(saturate(0.5 + 0.5 * dot(V, L))), 5.0);
  let sR = strandLobe(thH + 2.0 * a, beta) * 0.25 * cosHalfPhi * fr * strands.spec.x;
  // TT：穿过发丝透过来的，只在逆光时有，颜色被吸收一次
  let sTT = strandLobe(thH - a, beta * 0.5) * exp(-3.65 * cosPhi - 3.98) * strands.spec.w;
  let cTT = pow(base, vec3f(0.5 / max(cosThD, 0.2)));
  // TRT：进去、在里面反射一次再出来，带发色，朝发梢那头挪 3a
  let sTRT = strandLobe(thH - 3.0 * a, beta * 2.0) * exp(17.0 * cosPhi - 16.78) * strands.spec.z;
  let cTRT = pow(base, vec3f(0.8 / max(cosThD, 0.2)));
  let spec = (vec3f(sR) + cTT * sTT + cTRT * sTRT) * (3.14159265 / max(cosThD * cosThD, 0.1));

  // 大面的明暗：背光的那半个头不该亮；自遮挡：越靠里越暗（光要穿过外面那几层）
  let wrap = saturate(dot(N, L) * 0.6 + 0.4);
  let selfDir = mix(1.0, exp(-4.0 * depth), strands.more.y);
  let selfAmb = mix(1.0, exp(-2.5 * depth), strands.more.y);
  let shadow = shadowVisibility(in.worldPos + N * 0.004, N);
  // 漫反射：Kajiya-Kay，加一点多次散射的补光（浅色的头发在暗部不会死黑）
  let lum = dot(base, vec3f(0.2126, 0.7152, 0.0722));
  let diffuse = base * (cTL * 0.75 + 0.25) * (1.0 + lum);
  var color = (diffuse + min(spec, vec3f(8.0))) * frame.lightColor.rgb * (wrap * selfDir * shadow);
  var hemi = mix(frame.ambientGround.rgb, frame.ambientSky.rgb, N.y * 0.5 + 0.5);
  // 和 PBR 的网格同一个口径：有环境贴图时漫反射的环境光按 lightInfo.z 取它最糊的那一级；点光也照得到
  // （不然夜景里人靠环境贴图和补光灯照亮，头发只吃得到月光和半球色，是一块死黑）
  if (frame.lightInfo.y > 1.5) {
    hemi = mix(hemi, textureSampleLevel(envMap, envSampler, N, frame.lightInfo.y - 2.0).rgb * frame.env.x, frame.lightInfo.z);
  }
  let sk = skylightAt(in.worldPos, N);
  color += base * (hemi * sk.x + sk.yzw) * selfAmb;
  // 天光的那圈反光：把头顶偏镜头这边的天当一盏大灯，落在发丝正好横着它的地方，连起来是顺着头形的一道带
  if (strands.more3.z > 0.0) {
    let up = normalize(vec3f(0.0, 1.0, 0.0) + V * 0.55);
    let thU = (asin(clamp(dot(T, up), -1.0, 1.0)) + thR) * 0.5;
    let ring = strandLobe(thU + a, beta) * (0.35 + 1.3 * rnd) * smoothstep(0.1, 0.95, dot(N, up));
    color += (frame.ambientSky.rgb * sk.x + sk.yzw) * (ring * strands.more3.z * selfAmb);
  }
  // 逆光的亮边：只在轮廓上、只在光从背后来的时候
  if (strands.more3.w > 0.0) {
    let edge = pow(1.0 - abs(dot(N, V)), 4.0);
    let behind = smoothstep(0.0, 0.9, -dot(V, L));
    color += frame.lightColor.rgb * (edge * behind * shadow * exp(-3.0 * depth) * strands.more3.w * (0.5 + rnd));
  }
  if (frame.lightInfo.x > 0.5) { color += base * (1.0 + lum) * pointLights(N, in.worldPos) * selfDir; }
  // 受击闪：和网格同一个式子（平涂按 flash⁴，其余时间在原色上提亮）
  if (strands.more2.w != 0.0) {
    let flashAmt = saturate(abs(strands.more2.w));
    let flashTint = select(frame.flashColor.rgb, frame.hurtColor.rgb, strands.more2.w < 0.0);
    let flashFlat = flashAmt * flashAmt;
    color = mix(color, flashTint, flashFlat * flashFlat * frame.shadowParams.w);
    color += color * flashTint * (flashAmt * (1.0 - flashAmt) * 2.0);
  }
  color = mix(color, frame.fogColor.rgb, fogAmount(in.worldPos));
  out.color = vec4f(color, 1.0);
  // 法线和视深也写进去：后期按视深分天空和物体（0 = 天空），不写的话超出头皮轮廓的那一圈发丝和发髻会被当成天空盖掉一半
  out.gbuf = vec4f((frame.view * vec4f(N, 0.0)).xy, in.clip.w, select(0.0, -1.0, frame.fxInfo.x > 0.5 && frame.outline.z < 1.5));
  return out;
}
`;

/** 发丝的阴影遍：每根摊成一条朝着光的窄带（粗细另给，见 StrandLook.shadowWidth），顺着光往后挪一点再写深度 */
export const STRANDS_SHADOW_SHADER = /* wgsl */ `${FRAME_STRUCT}${STRANDS_COMMON}
@vertex
fn vs(in: StrandIn) -> @builtin(position) vec4f {
  let m = strandMatrix(in);
  var wp = (m * vec4f(in.pos, 1.0)).xyz;
  let t = normalize((m * vec4f(in.tan, 0.0)).xyz);
  let L = frame.lightDir.xyz;
  var sd = cross(t, L);
  let sl = length(sd);
  sd = select(vec3f(1.0, 0.0, 0.0), sd / max(sl, 1e-6), sl > 1e-4);
  let w = max(mix(strands.root.w, strands.tip.w, in.uvr.y), strands.more2.y) * strands.more.w;
  wp += sd * (in.uvr.x * w * 0.5) - L * strands.more2.z;
  return frame.viewProj * vec4f(wp, 1.0);
}

@fragment
fn fs() {}
`;

/**
 * 水面（water.ts 的文件头）：一张网格，顶点按三道正弦波起伏（离岸压平），片元里按水域场上色。
 * 一次绘制，在主遍里不透明的东西、角色、外壳描边之后、地面标记之前画：做深度测试、不写深度；颜色预乘 alpha 混合，
 * G 缓冲只改物体 id：按水的不透明度往 0 压（混合），不透明的水底下的东西不描边；法线和深度不写（水面在湿沙带外沿、透明处丢弃片元，
 * 一写那里就被边缘检测描成墨线）。画质档是 override 常量（每档一条管线）：
 *   DETAIL 细节法线几层 · CAUSTICS 焦散 · GLINTS 太阳的碎光 · MAX_RIPPLES 涟漪最多几个 · SHADOW_TAPS 阴影取几次
 * 输出是三层叠起来的：岸上的湿沙带（压暗 + 一点反光）→ 水（按视觉水深从透亮的浅青到不透明的深蓝绿，菲涅耳往天光色走，
 * 卡通高光带、碎光、焦散加色）→ 泡沫（贴岸的白边随涨落、往岸上推的浪线、单位脚下的涟漪）。最后按距离雾化。
 */
export const WATER_SHADER = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}${NOISE}${FOG}${HAZE}${LIGHTING}
override DETAIL: u32 = 2u;
override CAUSTICS: bool = true;
override GLINTS: bool = true;
override MAX_RIPPLES: u32 = ${MAX_RIPPLES}u;
override SHADOW_TAPS: u32 = 9u;
override MIRROR: bool = false;

struct Water {
  field: vec4f,      // 第 0 格的 x0, z0, 1/格距, 未用
  surf: vec4f,       // 水面高度, 时钟（秒）, 此刻的涨落（水线往岸上挪的米数）, 涨落的最大幅度
  shallow: vec4f,    // rgb 浅滩色, a 最浅处（贴岸）的不透明度
  mid: vec4f,        // rgb 中等水深（浅滩最深处 / 刚过落差）的颜色, a 浅滩最深处的不透明度
  deep: vec4f,       // rgb 深水色, a 落差点（视觉水深到多少从浅滩变成不透明的深水）
  sky: vec4f,        // rgb 天光（掠射角的反射）, a 菲涅耳强度
  foam: vec4f,       // rgb 泡沫色, a 不透明度
  foamShape: vec4f,  // 白边宽（米）, 浪线道数, 浪线间距（米）, 浪线速度（道 / 秒）
  foamMore: vec4f,   // 碎的程度, 涟漪的圈距（米）, 涟漪强度, 写实倒影的量（0 = 掠射角往固定的天光色走）
  wave: vec4f,       // 波高（米）, 波长（米）, 波速（米 / 秒）, 法线夸张
  detail: vec4f,     // 细节法线的频率（每米）, 强度, 流速, 灯火倒影的量（0 = 不算）
  light: vec4f,      // 高光阈值（比平水面多偏多少）, 高光强度, 碎光密度, 碎光强度
  wet: vec4f,        // 湿沙带宽（米）, 压暗, 反光, 水边渐隐的宽（米，0 = 不渐隐）
  caustic: vec4f,    // rgb 焦散色, a 强度
  caustic2: vec4f,   // 焦散频率, 视觉水深到多少看不见, 涟漪个数, 未用
  shift: vec4f,      // 整片水平移多少（x, z）：网格的顶点加上它（场的 x0, z0 已经加过）
  pad1: vec4f,
  pad2: vec4f,
  pad3: vec4f,
  pad4: vec4f,
  ripples: array<vec4f, ${MAX_RIPPLES * 2}>,   // 每个两行：(x, z, 半径, 强度), (移动方向 x, z, 快慢 0–1, 相位)
};
@group(1) @binding(0) var<uniform> water: Water;
@group(1) @binding(1) var fieldTex: texture_2d<f32>;
@group(1) @binding(2) var fieldSampler: sampler;

const TAU = 6.2831853;
const UP = vec3f(0.0, 1.0, 0.0);

/** 水域场：r 到岸距离（米，水里为正）, g 视觉水深 0–1, b 外海程度 0–1 */
fn fieldAt(p: vec2f) -> vec4f {
  let dims = vec2f(textureDimensions(fieldTex));
  let uv = ((p - water.field.xy) * water.field.z + 0.5) / dims;
  return textureSampleLevel(fieldTex, fieldSampler, uv, 0.0);
}

${wavesWgsl()}

/** 值噪声和它的梯度（解析）：(值, ∂/∂x, ∂/∂y) */
fn vnoiseD(p: vec2f) -> vec3f {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  let k = a - b - c + d;
  return vec3f(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * vec2f((b - a) + k * u.y, (c - a) + k * u.x));
}

/** 细节法线（水面上的小碎波）：一到两层朝不同方向流的噪声的梯度 */
fn detailGrad(p: vec2f, t: f32) -> vec2f {
  var g = vec2f(0.0);
  if (DETAIL >= 1u) {
    let s = water.detail.x;
    let sp = water.detail.z;
    g += vnoiseD(p * s + vec2f(t * sp, t * sp * 0.6)).yz;
    if (DETAIL >= 2u) {
      // 第二层转 37°、频率 2.3 倍、反着流：梯度按链式法则转回来（M 的转置）
      let q = vec2f(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y) * (s * 2.3) - vec2f(t * sp * 1.3, -t * sp * 0.9);
      let n = vnoiseD(q).yz;
      g += vec2f(0.8 * n.x + 0.6 * n.y, -0.6 * n.x + 0.8 * n.y) * 0.55;
    }
  }
  return g * water.detail.y;
}

/** 焦散：两次扭曲的正弦网格，线上亮。p 已乘频率。aaw = 这一点的像素宽（在 p 的单位里） */
fn caustic(p0: vec2f, t: f32, aaw: f32) -> f32 {
  var q = p0;
  q += vec2f(sin(q.y * 1.3 + t * 0.8), cos(q.x * 1.1 - t * 0.7)) * 0.55;
  q += vec2f(sin(q.y * 2.1 - t * 0.6 + 1.7), cos(q.x * 1.9 + t * 0.9 + 0.4)) * 0.3;
  let s = min(abs(sin(q.x * 1.7)), abs(sin(q.y * 1.7)));
  // 远了（一个像素盖住好几道线）就淡掉，不闪
  return (1.0 - smoothstep(0.0, 0.07 + aaw * 2.0, s)) * (1.0 - smoothstep(0.25, 0.6, aaw));
}

/**
 * 卡通的高光线（"波光"）：沿最长那道波的方向拉长的噪声，取它 0.5 的等值线 = 一道道弯弯的细线，再被另一层噪声切成一截一截。
 * 返回噪声值（片元里在统一控制流中先取它的屏幕导数做抗锯齿）
 */
fn squiggleNoise(p: vec2f, t: f32) -> f32 {
  // 最长那道波（water.ts 的 WAVES[0]，0.6 弧度）的方向
  let d = vec2f(0.825336, 0.564642);
  let q = vec2f(dot(p, d) * 0.5, dot(p, vec2f(-d.y, d.x)) * 1.5) * water.detail.x;
  return vnoise2(q + vec2f(t * water.detail.z * 0.7, t * 0.13));
}
fn squiggleCut(p: vec2f, t: f32) -> f32 {
  return smoothstep(0.5, 0.66, vnoise2(p * (water.detail.x * 0.7) + vec2f(13.1, -t * 0.12)));
}

/** 太阳的碎光：0.2 米一格，按密度挑一部分格子，各自一闪一闪；只出现在高光带附近（tilt = 比平水面多朝半程向量偏多少） */
fn glints(p: vec2f, t: f32, tilt: f32) -> f32 {
  let path = smoothstep(water.light.x * 0.2, water.light.x * 0.9, tilt);
  let q = p * 5.0;
  let id = floor(q);
  let h = hash21(id);
  let on = step(h, water.light.z);
  let life = fract(t * (0.5 + h * 0.9) + h * 13.0);
  let size = 0.26 * sin(life * 3.14159);
  let off = vec2f(hash21(id + 3.1), hash21(id + 7.7)) - 0.5;
  let d = fract(q) - 0.5 - off * 0.4;
  // 四角的星：一个小圆点 + 两道细的十字光
  let blob = 1.0 - smoothstep(size * 0.25, size * 0.6, length(d));
  let star = (1.0 - smoothstep(0.0, size * 0.12, min(abs(d.x), abs(d.y)))) * (1.0 - smoothstep(size * 0.3, size, max(abs(d.x), abs(d.y))));
  return max(blob, star * 0.7) * on * path;
}

/** 水面上的阴影：一次（低档：硬件的 2 × 2 比较）或 3 × 3 */
fn waterShadow(pos: vec3f) -> f32 {
  if (SHADOW_TAPS <= 1u) {
    if (frame.ambientGround.w < 0.5) { return 1.0; }
    let sp = shadowPick(pos, UP, 0);
    if (sp.layer < 0) { return 1.0; }
    return textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv, sp.layer, sp.depth);
  }
  return shadowVisibility(pos, UP);
}

struct VIn {
  @location(0) v: vec3f,          // x, z, 起伏权重
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) atten: f32,
};

@vertex
fn vs(in: VIn) -> VOut {
  let p = in.v.xy + water.shift.xy;
  let f = fieldAt(p);
  // 离岸 2.5 米以内压平：岸边的地面只比水面低几厘米
  let atten = in.v.z * smoothstep(0.3, 2.5, f.r);
  let w = waves(p, water.surf.y);
  let y = water.surf.x + w.x * water.wave.x * atten;
  var out: VOut;
  out.clip = frame.viewProj * vec4f(p.x, y, p.y, 1.0);
  out.world = vec3f(p.x, y, p.y);
  out.atten = atten;
  return out;
}

struct FsOut {
  @location(0) color: vec4f,
  @location(1) gbuf: vec4f,
};

@fragment
fn fs(in: VOut) -> FsOut {
  let p = in.world.xz;
  let t = water.surf.y;
  let f = fieldAt(p);
  let sdf = f.r;
  let depth = f.g;
  let open = f.b;
  // 需要导数的先在统一控制流里算完：一个像素是多少米（岸线、泡沫边的抗锯齿宽度）
  let aa = clamp(fwidth(sdf) * 0.75, 0.002, 0.5);
  let px = max(fwidth(p.x), fwidth(p.y));
  let tide = water.surf.z;
  let dt = sdf + tide;
  let wetOuter = -(water.surf.w + water.wet.x);
  // 浪线：离岸的距离按间距量，加一点低频的摆动（浪线是弯的，不是和岸线平行的直线）
  let lineU = (dt - water.foamShape.x) / water.foamShape.z + (vnoise2(p * 0.42 + vec2f(t * 0.04, 3.7)) - 0.5) * 0.9;
  let lineAA = max(fwidth(lineU), 1e-3);
  let sqN = squiggleNoise(p, t);
  let sqW = max(fwidth(sqN), 1e-4);
  let depthW = max(fwidth(depth), 1e-4);
  if (dt < wetOuter - aa) { discard; }

  // ── 法线：三道大波（解析）+ 细节 + 涟漪 ──
  let w = waves(p, t);
  var grad = w.yz * (water.wave.x * water.wave.w * mix(0.35, 1.0, in.atten));
  grad += detailGrad(p, t);
  var ring = 0.0;
  let count = min(u32(water.caustic2.z), MAX_RIPPLES);
  for (var i = 0u; i < count; i++) {
    let a = water.ripples[i * 2u];
    let b = water.ripples[i * 2u + 1u];
    let dv = p - a.xy;
    // 走动时身后的圈拖长（把身后那一半的距离压短）
    let behind = max(0.0, -dot(dv, b.xy));
    let ds = dv + b.xy * (behind * 0.5 * b.z);
    let dist = length(ds);
    let reach = a.z * (3.0 + 2.4 * b.z);
    if (dist < reach) {
      let fall = (1.0 - smoothstep(a.z * 0.6, reach, dist)) * a.w;
      let ph = (dist - a.z) / water.foamMore.y - t * (1.1 + 1.6 * b.z) + b.w;
      let s = sin(ph * TAU);
      grad += normalize(ds + vec2f(1e-4, 0.0)) * (cos(ph * TAU) * fall * 0.5 * water.foamMore.z);
      ring = max(ring, smoothstep(0.3, 0.85, s) * fall * water.foamMore.z);
      // 脚边一圈白（水没过脚踝的那一道线）：宽一点、实一点，缺省镜头下一眼看得出站在水里
      ring = max(ring, (smoothstep(a.z * 0.4, a.z * 0.7, dist) - smoothstep(a.z * 0.95, a.z * 1.3, dist)) * min(1.0, a.w * 1.4));
    }
  }
  let n = normalize(vec3f(-grad.x, 1.0, -grad.y));
  let V = normalize(frame.cameraPos.xyz - in.world);
  let Ld = frame.lightDir.xyz;
  let H = normalize(Ld + V);
  let tilt = dot(n, H) - dot(UP, H);

  // ── 光：朝上的平面按卡通明暗的亮档算（天光 + 主光 × 阴影），阴影里偏冷 ──
  let vis = waterShadow(in.world);
  let lit = frame.ambientSky.rgb + frame.lightColor.rgb * (max(dot(UP, Ld), 0.0) * vis);

  // ── 水：浅滩（视觉水深 < 落差点）明亮的青绿、半透明看得见底；过了落差点是不透明、饱和的深蓝绿。
  //    河和水坑（外海程度 0）落差利落、深水那一侧一道暗线（不能走的深水一眼看得出）；外海（1）缓缓变深。画质档不改这一段 ──
  let dropAt = water.deep.w;
  let soft = mix(0.03, 0.3, open) + depthW;
  let deepK = smoothstep(dropAt - soft * 0.5, dropAt + soft * 0.5, depth);
  let sK = saturate(depth / dropAt);
  let dK = saturate((depth - dropAt) / max(1.0 - dropAt, 1e-3));
  var body = mix(water.shallow.rgb, mix(water.shallow.rgb, water.mid.rgb, 0.5), sK);
  var alpha = mix(water.shallow.a, water.mid.a, sK);
  // 过了落差点往深水色走：河和水坑很快就到饱和的深色（窄的水坑也一样深），外海慢慢深
  body = mix(body, mix(water.mid.rgb, water.deep.rgb, smoothstep(0.0, mix(0.3, 0.6, open), dK)), deepK);
  alpha = mix(alpha, 1.0, deepK);
  // 落差线：视觉水深陡变（每米变得快：浅滩和深水、河岸和深水之间）的地方，深水那一侧一道暗线；外海缓坡上没有
  let steep = smoothstep(0.6, 1.4, depthW / max(px, 1e-4)) * (1.0 - open);
  let dropLine = (1.0 - smoothstep(0.0, depthW * 2.5, abs(depth - (dropAt + soft * 0.5 + depthW * 1.5)))) * steep;
  body = mix(body, water.deep.rgb * 0.6, dropLine * 0.85);
  // 贴岸的一小段（0.6 米）更浅更透：沙底只在最浅的岸边透出来
  let shore = (1.0 - smoothstep(0.0, 0.6, dt)) * (1.0 - deepK * 0.6);
  body = mix(body, water.shallow.rgb, shore * 0.3);
  alpha = mix(alpha, water.shallow.a, shore);
  // 大波的明暗起伏（浅处看底像在晃）
  body *= 1.0 + (grad.x * 0.6 - grad.y * 0.4) * 0.35;
  // 菲涅耳：掠射角（远处、地平线）往天光色走、变得不透明
  // 写实的倒影（foamMore.w > 0，WaterLook.reflect）：菲涅耳按 Schlick 算，映的是环境贴图里的天（云、霞、夜空），
  // 不乘水面自己的受光；没开时照旧往一个固定的天光色走
  let envK = water.foamMore.w;
  let fresFlat = saturate(pow(1.0 - saturate(dot(n, V)), 3.0) * water.sky.a);
  let fresEnv = saturate(0.02 + 0.98 * pow(1.0 - saturate(dot(n, V)), 5.0));
  let fres = mix(fresFlat, fresEnv, envK);
  body = mix(body, water.sky.rgb, fresFlat * (1.0 - envK));
  alpha = mix(alpha, 1.0, fres);
  var wc = body * lit * alpha;
  if (envK > 0.0) {
    var rd = reflect(-V, n);
    rd.y = abs(rd.y) + 0.02;
    let sky = textureSampleLevel(envMap, envSampler, normalize(rd), 0.0).rgb;
    wc = mix(wc, sky, fresEnv * envK);
  }
  // 灯火：落在波纹上的一条碎光，加上照进浑水里的一点亮（补光不算倒影）
  if (water.detail.w > 0.0 && frame.lightInfo.x > 0.5) {
    let cell = lightCell(in.world);
    let nl2 = normalize(vec3f(n.x * 1.6, n.y, n.z * 1.6));
    var glow = vec3f(0.0);
    for (var j = 0u; j < cell.y; j++) {
      let l = pointLightData[lightGridData[cell.x + j]];
      let d = l.posRadius.xyz - in.world;
      let d2 = dot(d, d);
      let k = saturate(1.0 - d2 / (l.posRadius.w * l.posRadius.w));
      if (k <= 0.0) { continue; }
      let L = d * inverseSqrt(max(d2, 1e-6));
      let nl = saturate(dot(n, L));
      var g = body * nl * 1.5;
      if (l.color.w > -0.5) {
        let h = normalize(V + L);
        let nh = saturate(dot(nl2, h));
        let q = nh * nh * (0.0225 - 1.0) + 1.0;
        let fr = 0.02 + 0.98 * pow(1.0 - saturate(dot(V, h)), 5.0);
        g += vec3f(min(0.0225 / (q * q) * 0.25 * fr / max(dot(n, V), 0.2), 6.0)) * step(0.001, nl);
      }
      glow += g * l.color.rgb * (k * k * lampFocus(l.color.w, 1.0 - k));
    }
    wc += glow * water.detail.w;
  }
  // 静水的水边：最浅的一段慢慢透出来（颜色是预乘的，连倒影一起淡）
  let edgeK = select(1.0, smoothstep(0.0, max(water.wet.w, 1e-3), dt), water.wet.w > 0.0);
  wc *= edgeK;
  let wa = alpha * edgeK;
  let cz = (1.0 - smoothstep(0.0, water.caustic2.y, depth)) * (1.0 - deepK) * vis * smoothstep(0.0, 0.3, dt);
  if (CAUSTICS) {
    if (cz > 0.0) {
      let c = caustic(p * water.caustic2.x + grad * 0.6, t, px * water.caustic2.x);
      wc += water.caustic.rgb * (c * water.caustic.a * cz);
    }
  } else {
    // 低档不画焦散的纹，但把它平均加的那一点亮补上：画质档只减细节，水的颜色和深浅对比不变
    wc += water.caustic.rgb * (water.caustic.a * cz * 0.2);
  }
  // 卡通的高光线（加色）：弯弯的细线一截一截，只在朝太阳的那一侧（法线比平水面多朝半程向量偏）亮；远了（一个像素盖住好几道）淡掉
  let sunSide = smoothstep(-water.light.x * 0.5, water.light.x, tilt);
  let sq = (1.0 - smoothstep(0.0, 0.045 + sqW * 1.5, abs(sqN - 0.5))) * squiggleCut(p, t) * (1.0 - smoothstep(0.03, 0.09, sqW));
  var spark = sq * sunSide * water.light.y * smoothstep(0.1, 0.6, dt);
  if (GLINTS) { spark += glints(p, t, tilt) * water.light.w * (1.0 - smoothstep(0.08, 0.2, px)); }
  wc += vec3f(1.0, 0.98, 0.9) * (spark * mix(0.35, 1.0, vis));

  // ── 岸上的湿沙带：涨到最高处往岸上再一截，压暗、带一点反光 ──
  let wetK = smoothstep(wetOuter, wetOuter + water.wet.x * 0.7, sdf);
  let sheen = water.wet.z * (0.5 + vnoise2(p * 1.7 + vec2f(t * 0.05, 0.0)));
  let lc = vec3f(sheen) * lit * wetK;
  let la = water.wet.y * wetK;

  // 水线：按此刻的水线（到岸距离 + 涨落）抗锯齿地切开
  let cov = smoothstep(-aa, aa, dt);
  var outC = mix(lc, wc, cov);
  var outA = mix(la, wa, cov);

  // ── 泡沫：贴岸的碎浪（一团一团、断开的，宽度随涨落一呼一吸，团的位置跟着慢慢漂）+ 往岸上推的浪线 + 涟漪 ──
  let breakN = vnoise2(p * 2.4 + vec2f(t * 0.12, -t * 0.09));
  let clump = smoothstep(0.4, 0.66, vnoise2(p * 0.85 + vec2f(t * 0.07, -t * 0.05)) + 0.22 * sin(t * 0.9 + p.x * 0.7 + p.y * 0.45));
  let patchK = mix(1.0, clump, water.foamMore.x);
  let breath = 0.75 + 0.45 * (tide / max(water.surf.w, 1e-3));
  let fw = water.foamShape.x * breath * (0.55 + 0.9 * breakN) * mix(0.5, 1.3, clump);
  var foam = (1.0 - smoothstep(fw - aa, fw + aa, dt)) * smoothstep(-aa * 3.0, -aa, dt) * patchK;
  // 水线上一道细线（不满：团和团之间淡下去）
  foam = max(foam, (1.0 - smoothstep(0.0, 0.035 + aa, abs(dt - 0.01))) * mix(0.25, 0.85, patchK));
  let lines = water.foamShape.y * mix(0.67, 1.0, open);
  if (lineU > 0.0 && lineU < lines) {
    let ph = lineU + t * water.foamShape.w;
    let s = fract(ph);
    let crest = smoothstep(0.0, 0.06 + lineAA, s) * (1.0 - smoothstep(0.1, 0.24 + lineAA, s));
    let fade = 1.0 - lineU / max(lines, 1e-3);
    let piece = smoothstep(0.45, 0.62, vnoise2(p * 1.7 + vec2f(floor(ph) * 7.13, 0.0)) + (1.0 - water.foamMore.x) * 0.4);
    foam = max(foam, crest * fade * piece * 0.8);
  }
  foam = max(foam, ring);
  foam = saturate(foam) * water.foam.a;
  outC = outC * (1.0 - foam) + water.foam.rgb * lit * foam;
  outA = outA * (1.0 - foam) + foam;

  // 远处雾化（预乘：雾色乘覆盖率）
  let fogK = fogAmount(in.world);
  outC = mix(outC, frame.fogColor.rgb * outA, fogK);
  if (frame.haze.x > 0.0 && frame.lightInfo.y > 0.5) { let hk = hazeKeep(in.world); outC = outC * hk + hazeAir(normalize(in.world - frame.cameraPos.xyz)) * (vec3f(1.0) - hk) * outA; }
  if (outA < 0.003 && max(outC.r, max(outC.g, outC.b)) < 0.003) { discard; }
  var out: FsOut;
  out.color = vec4f(outC, outA);
  // G 缓冲：法线、深度不动（管线的混合：rgb 保持目标的）；物体 id 按"水有多不透明"往 0 压（id × (1 − hide)）——
  // 不透明的深水底下的东西（地面网格的边、水下的坡、礁石泡在水里的那一截）不再被边缘检测描出来；浅水透亮的地方 hide = 0，照旧
  // 离岸 1.5–4 米以外也压（浅湾、营地四周透亮的那一圈底下：水下坡的折角在远处、掠射角下会被描成一道断续的暗线）
  out.gbuf = vec4f(0.0, 0.0, 0.0, cov * max(smoothstep(0.6, 0.95, wa), smoothstep(1.5, 4.0, dt)));
  // 接屏幕空间反射的那条管线（整格覆盖 G 缓冲）：写水面自己的法线、深度，第四路 = 1 + 菲涅耳（合成遍认得大于 1 的是水面）
  // 法线用压平了的（波纹只留两成）：逐像素的波纹法线会把倒影打成一片噪点，压平了倒影是连成片、微微晃的
  if (MIRROR) { out.gbuf = vec4f((frame.view * vec4f(normalize(vec3f(n.x * 0.2, n.y, n.z * 0.2)), 0.0)).xy, in.clip.w, 1.0 + fresEnv * envK * (1.0 - foam) * (1.0 - fogK)); }
  return out;
}
`;
