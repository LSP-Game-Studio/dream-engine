// 材质、网格和上传好的模型：GPU 句柄加上合批要用的那点信息。由 Renderer.createMaterial / createMesh / uploadModel 建。
// 材质和网格共用一个 id 计数（批次的键和排序用），所以放在同一个文件里。
import type { AlphaMode, AssetSource, Bounds, ClipData, Rgba, SkeletonData, Vec3 } from '@dream/format';
import type { MaterialKind } from './settings';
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
  if (o.detailScale !== undefined) data[26] = Math.max(0, o.detailScale);
  if (o.detailStrength !== undefined) data[27] = Math.max(0, o.detailStrength);
  if (o.subsurface !== undefined) data[28] = Math.max(0, o.subsurface);
  if (o.layerNoise !== undefined) data[29] = Math.max(0, o.layerNoise);
  if (o.sway !== undefined) data[30] = Math.max(0, o.sway) * (o.swayBy === 'v' ? -1 : 1);
  if (o.flutter !== undefined) data[31] = Math.max(0, o.flutter);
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
  readonly doubleSided: boolean;
  outline: boolean;
  castShadow: boolean;
  /** @internal */
  readonly data = new Float32Array(MATERIAL_FLOATS);
  /** @internal */
  readonly buffer: GPUBuffer;
  /** @internal */
  bindGroup: GPUBindGroup;

  /** @internal */
  constructor(
    private readonly device: GPUDevice,
    layout: GPUBindGroupLayout,
    sampler: GPUSampler,
    white: Texture,
    o: MaterialOptions,
    flatNormal: Texture = white,
    splat?: SplatOptions & { controlSampler: GPUSampler },
  ) {
    this.name = o.name ?? 'material';
    this.kind = o.kind ?? 'toon';
    this.mask = o.alphaMode === 'mask';
    this.decal = o.decal ?? false;
    this.doubleSided = o.doubleSided ?? false;
    this.outline = o.outline ?? true;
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
    if (this.kind === 'pbr' || this.kind === 'pbr3' || this.kind === 'splat') packPbr(this.data, { emissive: o.emissive ?? [0, 0, 0], roughness: o.roughness ?? 0.5, metallic: o.metallic ?? 0, specular: o.specular ?? 0.04, envScale: o.envScale ?? 1, reflect: o.reflect ?? 0, sheen: o.sheen ?? 0, sheenRoughness: o.sheenRoughness ?? 0.5, hair: o.hair ?? 0, hairShift: o.hairShift ?? 0.05, hairFlow: o.hairFlow ?? 'down', detail: o.detail ?? 'none', detailScale: o.detailScale ?? 0, detailStrength: o.detailStrength ?? 1, subsurface: o.subsurface ?? 0, layerNoise: o.layerNoise ?? 0, sway: o.sway ?? 0, swayBy: o.swayBy ?? 'height', flutter: o.flutter ?? 0 });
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
    // 贴图后到的：先用占位的，都到了换一次
    const late = [o.texture, o.normalTexture, o.ormTexture].flatMap((t) => (t?.pending ? [t.pending] : []));
    if (late.length > 0) void Promise.all(late).then(() => void (this.bindGroup = bind()));
  }

  /** 改 PBR 参数（只对 kind = pbr 的材质有意义） */
  setPbr(o: MaterialPbr): void {
    packPbr(this.data, o);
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
    readonly depth: { vertexBuffer: GPUBuffer; skinBuffer: GPUBuffer | null; indexBuffer: GPUBuffer; vertexCount: number } | null = null,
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
    return new Mesh(this.name, this.vertexBuffer, this.skinBuffer, this.indexBuffer, this.parts.map((p, i) => ({ ...p, material: pick(p.material, i) })), this.bounds, this.vertexCount, this.indexCount, this.jointCount, this.depth);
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
