// 网格、骨架、动画、材质的数据格式。与渲染器无关：
// procgen 和 tools/assets 产出这些数据，engine 消费它们。
//
// 坐标约定（与 glTF 一致）：右手系，Y 向上，单位米；角色静止时面朝 +Z。
// 内核的 2D 逻辑坐标 (x, y) 映射到世界 (x, 0, y)。
// 颜色一律是线性空间 0..1。

/** 资产来源。placeholder 不得进发布构建。 */
export type AssetSource = 'procedural' | 'generated' | 'placeholder' | 'licensed';

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // x, y, z, w
export type Rgba = [number, number, number, number];

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export interface SubMesh {
  /** indices 里的起始下标 */
  start: number;
  /** 索引个数 */
  count: number;
  /** ModelData.materials 的下标 */
  material: number;
}

export interface MeshData {
  name: string;
  /** xyz × 顶点数 */
  positions: Float32Array;
  /** 着色法线，xyz × 顶点数 */
  normals: Float32Array;
  /** 顶点色 rgba × 顶点数。缺省视为白色 */
  colors?: Float32Array;
  /** uv × 顶点数 */
  uvs?: Float32Array;
  /**
   * 描边用的平滑法线，xyz × 顶点数。硬边低模直接沿着色法线外扩会裂开，
   * 所以生成器另给一份跨硬边平均过的法线。缺省时退回 normals。
   */
  outlineNormals?: Float32Array;
  /** 每顶点环境光遮蔽 0..1（1 = 不遮蔽），构建时烘焙。缺省视为 1 */
  ao?: Float32Array;
  /** 蒙皮：每顶点 4 个关节下标 */
  joints?: Uint16Array;
  /** 蒙皮：每顶点 4 个权重，和为 1 */
  weights?: Float32Array;
  indices: Uint32Array;
  submeshes: SubMesh[];
  bounds: Bounds;
}

export type AlphaMode = 'opaque' | 'mask';

export interface MaterialData {
  name: string;
  /** 与顶点色、贴图相乘的底色 */
  baseColor: Rgba;
  /** ModelData.textures 的下标；没有贴图时省略 */
  texture?: number;
  alphaMode: AlphaMode;
  /** alphaMode 为 mask 时的裁剪阈值 */
  alphaCutoff?: number;
  doubleSided: boolean;
  /** 是否画外壳描边 */
  outline: boolean;
  /** 描边宽度系数，1 为默认 */
  outlineWidth?: number;
  /** 不受光照（占位素材的自发光式材质用） */
  unlit?: boolean;
  /**
   * 法线贴图：ModelData.textures 的下标（那张贴图是线性的，srgb = false）。切线空间，rgb = 法线 × 0.5 + 0.5，
   * 红朝贴图的 u 正向、绿朝 v 正向（图片的下方）——和 glTF 的绿通道相反，导入时翻过了
   */
  normalTexture?: number;
  /** 遮蔽（r）、粗糙度（g）、金属度（b）贴图：ModelData.textures 的下标（线性） */
  ormTexture?: number;
  /** 粗糙度、金属度（0…1）：有贴图时乘在贴图上，没有时就是整个材质的值。写了这四样里的任何一样，就是按物理参数做的材质 */
  roughness?: number;
  metallic?: number;
}

export interface TextureData {
  name: string;
  /** 'image/png' | 'image/webp' | 'image/jpeg' | 'image/ktx2'（Basis Universal 压的，引擎在设备上转成显卡的块格式） */
  mimeType: string;
  /** 编码后的图片文件字节 */
  bytes: Uint8Array;
  /** 是否是颜色贴图（sRGB） */
  srgb: boolean;
}

export interface Transform {
  t: Vec3;
  r: Quat;
  s: Vec3;
}

export interface JointData {
  name: string;
  /** 父关节下标，根为 -1。父关节必须排在子关节之前 */
  parent: number;
  /** 静止姿势，相对父关节 */
  rest: Transform;
}

export interface SocketData {
  /** 例如 'weapon_r'、'weapon_l'、'back' */
  name: string;
  joint: number;
  offset: Transform;
}

export interface SkeletonData {
  name: string;
  joints: JointData[];
  /** 逆绑定矩阵，列主序 4×4，16 × 关节数 */
  inverseBind: Float32Array;
  sockets: SocketData[];
}

export interface Track {
  /** 关键帧时间，秒，升序 */
  times: Float32Array;
  /** 平移和缩放每帧 3 个数，旋转每帧 4 个数（四元数 xyzw） */
  values: Float32Array;
}

export interface JointTracks {
  joint: number;
  t?: Track;
  r?: Track;
  s?: Track;
}

/**
 * 片段标记。时间轴归内核：片段只标出各段的边界，客户端按内核给的时长分段变速。
 * 约定的标记名：'windup_end'（前摇结束）、'hit'（判定时刻）、'recover_end'（后摇结束）、
 * 'hold_start' / 'hold_end'（蓄力、引导可循环的保持段）。其余名字是纯表现事件（脚步声、拖尾开关）。
 */
export interface ClipMarker {
  name: string;
  time: number;
}

export interface ClipData {
  name: string;
  duration: number;
  loop: boolean;
  tracks: JointTracks[];
  markers: ClipMarker[];
}

export interface ModelData {
  name: string;
  source: AssetSource;
  meshes: MeshData[];
  materials: MaterialData[];
  textures: TextureData[];
  skeleton?: SkeletonData;
  clips: ClipData[];
}
