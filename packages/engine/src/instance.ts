// 实例：场景里一个可见的物体。数据在渲染器的实例缓冲（CPU 副本）里，这里的 setter 直接写那份副本，渲染时统一上传。
import type { Vec3 } from '@dream/format';
import type { Kind } from './batches';
import { packFxColor, unpackFxColor } from './flat';
import type { Material, Mesh } from './mesh';
import type { Renderer } from './renderer';
import { INSTANCE_FLOATS } from './shaders';

export interface InstanceOptions {
  /** 世界矩阵，列主序 16 个数。缺省单位阵 */
  matrix?: ArrayLike<number>;
  /** 逐 submesh 覆盖材质（顺序同 mesh.parts）。缺省用网格自带的 */
  materials?: Material[];
  /** 染色（相乘），线性 rgb */
  tint?: Vec3;
  /**
   * mixed 模式下这个实例用哪种描边。缺省：蒙皮实例 hull，静态实例 edge。
   * 绑在角色手上的兵器应当传 'hull'。
   */
  outline?: 'hull' | 'edge';
  /**
   * 边缘检测描到多细。缺省 'full'：法线折线 + 深度断开 + 物体轮廓。
   * 'depth'：不描法线折线（密排的木栅、篱笆——每根桩的棱都描会糊成一团黑）。
   * 'outline'：只描它和别的物体之间的轮廓（茅草这种一层压一层的碎片——内部亚像素的缝会被描成闪烁的黑点）。
   */
  edgeDetail?: 'full' | 'depth' | 'outline';
  outlineColor?: Vec3;
  /** 线宽系数 */
  outlineWidth?: number;
  /** 边缘光。缺省：蒙皮实例开，静态实例关（硬边摆件整面发亮不好看） */
  rim?: boolean;
  castShadow?: boolean;
  /**
   * 属于地形（地面、土坡、台阶这类连成一片的东西）。地形实例共用一个物体 id，
   * 边缘检测不会在它们相接处描线；别的物体落在地形上照常有接地线。
   */
  terrain?: boolean;
  /** 剔除用包围球的放大系数。蒙皮实例缺省 1.6（动作会伸出静止姿势的包围盒） */
  boundsScale?: number;
  /**
   * 算不算剪影的遮挡物（renderer.silhouettes：角色被遮挡物挡住的部分画剪影）。
   * 缺省：静态实例里走边缘检测描边的算（墙、摆件）；蒙皮实例和 outline: 'hull' 的静态实例不算
   * （角色、手里的兵器、不描线的草叶）。不算遮挡物的实例排在遮挡物和剪影之后画，画面上没有差别。
   */
  occluder?: boolean;
  /**
   * 投影贴花（renderer.decals：血、焦痕）印不印在它上面。缺省：静态实例印，蒙皮实例不印。
   * 会动的静态实例（角色手里的兵器、滚动的东西）给 false——贴花是钉在世界里的，东西一动印子就滑过去了
   */
  decals?: boolean;
}

export interface SkinnedInstanceOptions extends InstanceOptions {
  /** 关节矩阵个数。缺省取网格引用到的最大关节下标 + 1 */
  jointCount?: number;
  /** 和另一个蒙皮实例共用关节矩阵（同一角色拆成多个网格时用），省一份上传 */
  sharePaletteWith?: SkinnedInstance;
}

/** 残影自己的那份关节矩阵：一个角色拆成几个蒙皮网格时，同一刻定格的几个残影共用一份 */
export interface GhostPalette {
  offset: number;
  count: number;
  refs: number;
}

/** 一个可见物体。所有 setter 直接写进实例缓冲的 CPU 副本，渲染时统一上传 */
export class Instance {
  /** @internal 在名册里排第几（instance-list.ts）；−1 = 不在场上 */
  at = -1;
  private seen = true;
  private casts: boolean;
  private inViews = 0xff;
  /** @internal 哪种摆法（网格、材质、描边都一样的是一种）：上场之前定好 */
  kind!: Kind;
  /** 不淡出、也没在溶解（数据里的 fade、dissolve 在这儿留个底） */
  private solid = true;
  /** @internal */
  removed = false;
  /** @internal 会动的（蒙皮的人和牲口）：不进天空遮挡图，不然人站过的地方留一块没落雪的印子 */
  mover = false;
  /** @internal */
  boundsScale: number;
  /** @internal 算不算剪影的遮挡物（见 InstanceOptions.occluder） */
  occluder = true;
  /** @internal 排在遮挡物和剪影之后画（不算遮挡物的，或登记了剪影的） */
  late = false;
  /** @internal 登记了剪影 */
  silhouette = false;
  /** @internal 登记了剪影，而且被别的角色挡住也要出（主角）：排在所有角色之后画 */
  silhouetteOver = false;
  /** @internal 这是一个残影（渲染器自己建的）：只进残影那一列，不投影、不描边 */
  ghost: GhostPalette | null = null;

  /** @internal */
  constructor(
    /** @internal */ readonly renderer: Renderer,
    readonly mesh: Mesh,
    /** 在实例缓冲里的槽位 */
    readonly slot: number,
    o: InstanceOptions,
    skinned: boolean,
  ) {
    this.casts = o.castShadow ?? true;
    this.boundsScale = o.boundsScale ?? (skinned ? 1.6 : 1);
  }

  /** @internal 普通摆件（instance-list.ts 的 PLAIN） */
  get plain(): boolean {
    return this.solid && !this.late && !this.mover && !this.silhouette && this.ghost === null;
  }

  /** 设为 false 则完全不画也不投影 */
  get visible(): boolean {
    return this.seen;
  }
  set visible(v: boolean) {
    if (v === this.seen) return;
    this.seen = v;
    this.renderer.instances.mark(this);
  }
  get castShadow(): boolean {
    return this.casts;
  }
  set castShadow(v: boolean) {
    if (v === this.casts) return;
    this.casts = v;
    this.renderer.instances.mark(this);
  }

  /**
   * 进哪几遍，按位：第 0 位 = 主画面，第 c + 1 位 = 第 c 张阴影级联（0 = 最近的；点光的影子也看这一位）。缺省 0xff = 都进。
   * 同一样东西有精细和粗略两个模型时用：精细的进画面和近处的阴影，粗略的只进最远那张阴影
   */
  get views(): number {
    return this.inViews;
  }
  set views(v: number) {
    if (v === this.inViews) return;
    this.inViews = v;
    this.renderer.instances.mark(this);
  }

  /** 世界矩阵，列主序 16 个数 */
  setMatrix(m: ArrayLike<number>): void {
    const r = this.renderer;
    const d = r.instanceData;
    const o = this.slot * INSTANCE_FLOATS;
    for (let i = 0; i < 16; i++) d[o + i] = m[i]!;
    // 包围球转到世界空间（模型空间的球建网格时算好了：每帧每个实例都走这里，不在这里开方、不分配）
    const b = this.mesh.sphere;
    const cx = b[0]!;
    const cy = b[1]!;
    const cz = b[2]!;
    const radius = b[3]!;
    const m0 = d[o]!, m1 = d[o + 1]!, m2 = d[o + 2]!;
    const m4 = d[o + 4]!, m5 = d[o + 5]!, m6 = d[o + 6]!;
    const m8 = d[o + 8]!, m9 = d[o + 9]!, m10 = d[o + 10]!;
    const scale = Math.sqrt(Math.max(m0 * m0 + m1 * m1 + m2 * m2, m4 * m4 + m5 * m5 + m6 * m6, m8 * m8 + m9 * m9 + m10 * m10));
    const s = r.spheres;
    const q = this.slot * 4;
    s[q] = m0 * cx + m4 * cy + m8 * cz + d[o + 12]!;
    s[q + 1] = m1 * cx + m5 * cy + m9 * cz + d[o + 13]!;
    s[q + 2] = m2 * cx + m6 * cy + m10 * cz + d[o + 14]!;
    s[q + 3] = radius * scale * this.boundsScale;
    r.instances.moved(this.at);
    r.markInstanceDirty(this.slot);
    if (this.kind) this.kind.movedAt = r.motionClock;
  }

  /** 染色（相乘），线性 rgb */
  setTint(r: number, g: number, b: number): void {
    this.write(16, r, g, b, 1);
  }

  /** 描边色（线性 rgb）和线宽系数 */
  setOutline(r: number, g: number, b: number, widthScale = 1): void {
    this.write(20, r, g, b, widthScale);
  }

  /** 受击闪 -1..1：正 = 打中的暖金闪（toon.flashColor），负 = 挨打的朱砂闪（toon.hurtColor） */
  get flash(): number {
    return this.renderer.instanceData[this.slot * INSTANCE_FLOATS + 24]!;
  }
  set flash(v: number) {
    this.renderer.instanceData[this.slot * INSTANCE_FLOATS + 24] = v;
    this.renderer.markInstanceDirty(this.slot);
  }

  /** 溶解进度 0..1（1 = 完全消失） */
  get dissolve(): number {
    return this.renderer.instanceData[this.slot * INSTANCE_FLOATS + 25]!;
  }
  set dissolve(v: number) {
    this.renderer.instanceData[this.slot * INSTANCE_FLOATS + 25] = v;
    this.renderer.markInstanceDirty(this.slot);
    this.settle();
  }

  /**
   * 这个实例自己的溶解边缘色（线性 rgb，量程 0–8，量化到 5 位）：烧掉的是橙的、冻碎的是青的。null（缺省）= 用 toon.dissolveColor。
   * 只改颜色，边的宽度还是 toon.dissolveEdge
   */
  get dissolveColor(): Vec3 | null {
    return unpackFxColor(this.fxBits & 0xffff);
  }
  set dissolveColor(c: Vec3 | null) {
    this.fxBits = (this.fxBits & 0xffff0000) | packFxColor(c);
  }

  /** 这个实例自己的受击闪色，盖过 toon.flashColor / hurtColor（flash 正负都用它）。null（缺省）= 用全局的 */
  get flashColor(): Vec3 | null {
    return unpackFxColor(this.fxBits >>> 16);
  }
  set flashColor(c: Vec3 | null) {
    this.fxBits = (this.fxBits & 0xffff) | (packFxColor(c) << 16);
  }

  private get fxBits(): number {
    return this.renderer.instanceU32[this.slot * INSTANCE_FLOATS + 31]!;
  }
  private set fxBits(v: number) {
    this.renderer.instanceU32[this.slot * INSTANCE_FLOATS + 31] = v >>> 0;
    this.renderer.markInstanceDirty(this.slot);
  }

  /** 遮挡淡出 0..1（1 = 不透明，0 = 看不见）。抖点式透明，仍然投影 */
  get fade(): number {
    return this.renderer.instanceData[this.slot * INSTANCE_FLOATS + 26]!;
  }
  set fade(v: number) {
    this.renderer.instanceData[this.slot * INSTANCE_FLOATS + 26] = v;
    this.renderer.markInstanceDirty(this.slot);
    this.settle();
  }

  /** fade、dissolve 变过：跨过"整个实着"那条线时告诉名册 */
  private settle(): void {
    const d = this.renderer.instanceData, o = this.slot * INSTANCE_FLOATS;
    const solid = d[o + 25]! <= 0 && d[o + 26]! >= 1;
    if (solid === this.solid) return;
    this.solid = solid;
    this.renderer.instances.mark(this);
  }

  /** 从场景里删掉。之后这个对象不能再用 */
  remove(): void {
    this.renderer.removeInstance(this);
  }

  private write(offset: number, a: number, b: number, c: number, d: number): void {
    const data = this.renderer.instanceData;
    const o = this.slot * INSTANCE_FLOATS + offset;
    data[o] = a;
    data[o + 1] = b;
    data[o + 2] = c;
    data[o + 3] = d;
    this.renderer.markInstanceDirty(this.slot);
  }
}

export class SkinnedInstance extends Instance {
  /** @internal */
  constructor(
    renderer: Renderer,
    mesh: Mesh,
    slot: number,
    o: InstanceOptions,
    readonly jointCount: number,
    /** 在关节矩阵缓冲里的起始下标（单位：矩阵）。借别人调色板的实例可以用 usePalette 换 */
    public jointOffset: number,
    /** @internal */ readonly ownsPalette: boolean,
  ) {
    super(renderer, mesh, slot, o, true);
    this.mover = true;
  }

  /**
   * 写入这一帧的关节矩阵：16 × jointCount 个数，列主序，
   * 每个矩阵 = 关节的模型空间姿势 × 逆绑定矩阵。
   */
  setPalette(palette: Float32Array): void {
    const need = this.jointCount * 16;
    if (palette.length < need) {
      throw new Error(`关节矩阵不够：需要 ${need} 个数，只给了 ${palette.length}`);
    }
    const r = this.renderer;
    r.jointData.set(palette.length === need ? palette : palette.subarray(0, need), this.jointOffset * 16);
    r.markJointsDirty(this.jointOffset, this.jointCount);
  }

  /**
   * 改借另一个实例的调色板（成群的小怪：同一种怪的一个片段分成几个相位桶，每桶一份姿势；一个身体换桶、换片段就是换借谁的）。
   * 只有建的时候就是借的（sharePaletteWith）实例能换；关节数要和对方一样。被借的那一份在还有人借着的时候不会被回收
   */
  usePalette(source: SkinnedInstance): void {
    this.renderer.sharePalette(this, source);
  }
}
