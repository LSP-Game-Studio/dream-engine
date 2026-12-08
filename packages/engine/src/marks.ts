// 地面标记：预警圈、环、扇形、矩形（直线 / 冲锋路径）、落点。贴在地面上的一层水色，朱砂、干笔边。
// 这里不碰 GPU：每个标记占实例数组里的一行，渲染器每帧把数组传上去，形状在片元着色器里按解析式画。
// 在主遍里画：不透明物体和外壳描边之后，做深度测试但不写深度——角色、摆件照常挡住它，它只盖住离地 lift 以内的那一点脚底。
// 不写 G 缓冲（边缘检测不描它）、不投影。淡入淡出走特效时钟；填充进度由调用方写（预警用模拟时钟）。
import type { Vec3 } from '@dream/format';
import { MARK_INSTANCE_FLOATS } from './shaders';

/**
 * 地面形状。(x, y) 是逻辑坐标，画在世界 (x, 离地高度, y)。字段与内核的 WorldShape 逐字段相同，
 * 内核给的形状可以原样传（引擎不 import 内核，自己声明）。
 *  cone  顶点在 (x, y)，朝 (dirX, dirY)，半角的余弦 halfAngleCos
 *  rect  从 (x, y) 沿 (dirX, dirY) 伸出 length，宽 width（(x, y) 是近端那条边的中点）
 */
export type GroundShape =
  | { kind: 'circle'; x: number; y: number; radius: number }
  | { kind: 'ring'; x: number; y: number; inner: number; outer: number }
  | { kind: 'cone'; x: number; y: number; radius: number; dirX: number; dirY: number; halfAngleCos: number }
  | { kind: 'rect'; x: number; y: number; dirX: number; dirY: number; length: number; width: number };

/**
 * 样式：
 *  telegraph  预警：淡底 + 干笔描边 + 按 fill 填充（圆 / 环 / 扇形从内向外，矩形从近到远），填充前沿一道亮边
 *  zone       持续区域：低对比度的底 + 缓慢流动的水渍纹，描边更淡更干
 *  path       冲锋路径：沿朝向的箭头纹（圆形类的形状上是向外扩的环纹），同样支持 fill
 *  target     落点：telegraph 的画法再加圆心一点墨和四个方向的短刻度
 *  decal      贴花（M5 特效优化 E3）：特效贴图的一格印在地上（裂纹、焦痕、墨渍、冰面）。只认圆（整格铺满外接的方）和矩形（长边沿朝向）；
 *             出现时洇开、到寿命淡出；没有贴图（sprite < 0）时不画
 */
export type GroundMarkPattern = 'telegraph' | 'zone' | 'path' | 'target' | 'decal';

/**
 * 首领样式的纹（M5 特效优化 E3）：预警（telegraph / target / path）带上它就是"首领的大招"——双线边 + 内圈很淡的纹，认招用。
 *  rays 放射 · meander 回纹 · bagua 八卦 · web 蛛网 · petal 花瓣
 */
export type GroundMarkBoss = 'rays' | 'meander' | 'bagua' | 'web' | 'petal';
export const GROUND_MARK_BOSS: readonly GroundMarkBoss[] = ['rays', 'meander', 'bagua', 'web', 'petal'];

/**
 * 地面的层（M5 特效优化 §2.2）：后面的永远盖前面的，同一层里先加的先画。
 *  0 贴花 · 1 己方区域 · 2 己方的环 · 3 敌方区域 · 4 敌方预警 · 5 首领预警
 */
export const GROUND_LAYER = { decal: 0, allyZone: 1, allyRing: 2, enemyZone: 3, enemyTelegraph: 4, bossTelegraph: 5 } as const;

/**
 * 持续区域（zone）的纹样，画风都压得很低——它们要在地上待好几秒，不能和朱砂的预警抢：
 *  pool   一摊液体（毒潭、火油）：边缘不规则，颜色积得匀，偶尔冒一个泡
 *  swirl  朝中心旋的涡（牵引、吸附）：几道干笔扫出来的旋臂，慢慢往里收
 *  aura   从中心一圈圈往外荡的环（鼓舞、光环）：两三道细环，到边上淡掉
 * 矩形上，涡和环按矩形的长宽压扁（环变成一圈圈往外扩的方框）。
 */
export type GroundMarkMotif = 'pool' | 'swirl' | 'aura';

/** 引擎支持的纹样（客户端的 GroundMarks.motifs 读它） */
export const GROUND_MARK_MOTIFS: readonly GroundMarkMotif[] = ['pool', 'swirl', 'aura'];

export interface GroundMarkOptions {
  /** 线性 rgb，可以 > 1。预警用朱砂（PALETTE.cinnabar） */
  color: Vec3;
  pattern: GroundMarkPattern;
  /** 整体不透明度 0–1，缺省 0.75 */
  opacity?: number;
  /** 填充进度 0–1，缺省 0 */
  fill?: number;
  /** 纹样：只对 zone 有意义，别的样式上忽略 */
  motif?: GroundMarkMotif;
  /** 出现时淡入多久（秒，特效时钟），缺省 0.08；0 = 立刻出现 */
  fadeIn?: number;
  /** 笔触噪声的种子。缺省每个标记不同（按创建顺序，确定的） */
  seed?: number;
  // —— M5 特效优化 E3 ——
  /** 画在第几层（GROUND_LAYER）。缺省：贴花 0，其余 2 */
  layer?: number;
  /**
   * 双色预警：内部的底色（线性 rgb）。边线和填充的前沿还是 color（规矩：朱砂 / 血红 = 危险），没填到的底往它靠（认是谁的招），
   * 边线内侧另带一道墨色的衬线。不写 = 单色（原来的样子）
   */
  inner?: Vec3;
  /**
   * 潮一类的预警：填过去的那一截也留内部底色（只有边线和推过去的前沿是 color）——“扫到不掉血”的那一类预警，和会掉血的红圈分开。
   * 要写 inner；缺省 false = 填过去的地方往 color 走（原来的样子）
   */
  wash?: boolean;
  /** 首领样式的纹：双线边 + 内圈的纹。只对预警类的样式有意义 */
  boss?: GroundMarkBoss;
  /**
   * 区域（zone）内部底色的不透明度上限 0–1。< 1 时平铺的那一层水色压到它以下，只留纹路的线和边上的湿边——
   * 己方的持续区域给 0.12（范围靠边线看，中间留给地面和敌人的预警）。缺省 1 = 不限（原来的样子，敌方的区域照旧填色）
   */
  interior?: number;
  /** 贴花：特效贴图的格子编号（renderer.fx.cell(名字)） */
  sprite?: number;
  /** 贴花：绕竖轴转多少弧度（圆形的贴花用；矩形的照形状的朝向） */
  rotation?: number;
  /** 贴花：洇开的时间（秒，缺省 0.1） */
  grow?: number;
  /** 寿命（秒，特效时钟）：到点自己淡出（淡出占最后的 fade 秒，缺省寿命的三成、不超过 0.6 秒）。不写 = 调用方自己收 */
  life?: number;
  fade?: number;
}

const KIND_CIRCLE = 0;
const KIND_RING = 1;
const KIND_CONE = 2;
const KIND_RECT = 3;
const PATTERN_INDEX: Record<GroundMarkPattern, number> = { telegraph: 0, zone: 1, path: 2, target: 3, decal: 7 };
const BOSS_INDEX: Record<GroundMarkBoss, number> = { rays: 1, meander: 2, bagua: 3, web: 4, petal: 5 };
/** 带纹样的区域在实例数据里用的样式编号（接在四种样式后面） */
const MOTIF_INDEX: Record<GroundMarkMotif, number> = { pool: 4, swirl: 5, aura: 6 };

export class GroundMark {
  /** 填充进度 0–1 */
  fill: number;
  /** 整体不透明度 0–1（淡入淡出另算，乘在它上面） */
  opacity: number;
  /** 线性 rgb */
  color: Vec3;
  readonly pattern: GroundMarkPattern;
  /** 纹样（只有 zone 会带） */
  readonly motif: GroundMarkMotif | undefined;
  /** @internal 实例数据里的样式编号 */
  readonly patternIndex: number;
  /** @internal */
  removed = false;
  /** @internal 形状参数：x, z, 朝向 x, 朝向 z, 参数 a, 参数 b, 形状编号 */
  readonly shape = new Float32Array(7);
  /** @internal */
  readonly seed: number;
  /** @internal */
  age = 0;
  /** @internal */
  fadeInTime: number;
  /** @internal 淡出总时长；< 0 = 没在淡出 */
  fadeOutTime = -1;
  /** @internal */
  fadeOutAge = 0;
  /** 画在第几层（GROUND_LAYER） */
  layer: number;
  /** @internal 内部底色（没有为 null） */
  readonly inner: Vec3 | null;
  /** @internal 填过去的那一截也留内部底色 */
  readonly wash: boolean;
  /** @internal 首领样式的纹的编号（0 = 没有） */
  readonly bossIndex: number;
  /** 区域内部底色的上限 */
  interior: number;
  /** @internal 贴花的格子编号（< 0 = 没有） */
  readonly sprite: number;
  /** @internal */
  readonly rotation: number;
  /** @internal */
  readonly grow: number;
  /** @internal 寿命和淡出（秒）；life ≤ 0 = 不自己收 */
  readonly life: number;
  /** @internal */
  readonly lifeFade: number;

  /** @internal */
  constructor(
    private readonly system: GroundMarkSystem,
    shape: GroundShape,
    o: GroundMarkOptions,
    seed: number,
  ) {
    this.color = [o.color[0], o.color[1], o.color[2]];
    this.pattern = o.pattern;
    this.motif = o.pattern === 'zone' && o.motif !== undefined && o.motif in MOTIF_INDEX ? o.motif : undefined;
    this.patternIndex = this.motif ? MOTIF_INDEX[this.motif] : PATTERN_INDEX[o.pattern];
    this.opacity = o.opacity ?? 0.75;
    this.fill = o.fill ?? 0;
    this.fadeInTime = o.fadeIn ?? (o.pattern === 'decal' ? 0 : 0.08);
    this.seed = o.seed ?? seed;
    this.layer = o.layer ?? (o.pattern === 'decal' ? GROUND_LAYER.decal : GROUND_LAYER.allyRing);
    this.inner = o.inner ? [o.inner[0], o.inner[1], o.inner[2]] : null;
    this.wash = o.wash === true && this.inner !== null;
    this.bossIndex = o.boss !== undefined && o.pattern !== 'zone' && o.pattern !== 'decal' ? (BOSS_INDEX[o.boss] ?? 0) : 0;
    this.interior = o.interior ?? 1;
    this.sprite = o.pattern === 'decal' ? (o.sprite ?? -1) : -1;
    this.rotation = o.rotation ?? 0;
    this.grow = o.grow ?? 0.1;
    this.life = o.life ?? 0;
    this.lifeFade = o.fade ?? Math.min(0.6, this.life * 0.3);
    this.setShape(shape);
  }

  /** 换形状（跟着施放者转的扇形、移动的落点）。只拷字段，不留引用、不分配 */
  setShape(shape: GroundShape): void {
    const s = this.shape;
    s[0] = shape.x;
    s[1] = shape.y;
    s[2] = 1;
    s[3] = 0;
    switch (shape.kind) {
      case 'circle':
        if (this.sprite >= 0 && this.rotation !== 0) {
          // 圆形的贴花：朝向位写转角（圆的别的画法不看朝向）
          s[2] = Math.cos(this.rotation);
          s[3] = Math.sin(this.rotation);
        }
        s[4] = shape.radius;
        s[5] = 0;
        s[6] = KIND_CIRCLE;
        break;
      case 'ring':
        s[4] = Math.min(shape.inner, shape.outer);
        s[5] = Math.max(shape.inner, shape.outer);
        s[6] = KIND_RING;
        break;
      case 'cone': {
        const len = Math.hypot(shape.dirX, shape.dirY) || 1;
        s[2] = shape.dirX / len;
        s[3] = shape.dirY / len;
        s[4] = shape.radius;
        s[5] = Math.min(1, shape.halfAngleCos);
        // 半角到 180° 就是整圆：两条侧边重合，按圆画
        s[6] = shape.halfAngleCos <= -0.999 ? KIND_CIRCLE : KIND_CONE;
        break;
      }
      case 'rect': {
        const len = Math.hypot(shape.dirX, shape.dirY) || 1;
        s[2] = shape.dirX / len;
        s[3] = shape.dirY / len;
        s[4] = shape.length;
        s[5] = shape.width;
        s[6] = KIND_RECT;
        break;
      }
    }
  }

  setColor(r: number, g: number, b: number): void {
    this.color[0] = r;
    this.color[1] = g;
    this.color[2] = b;
  }

  /** 淡出后自己消失（预警结束、区域到期）。seconds 走特效时钟 */
  fadeOut(seconds = 0.12): void {
    if (this.removed || this.fadeOutTime >= 0) return;
    if (seconds <= 0) {
      this.remove();
      return;
    }
    this.fadeOutTime = seconds;
    this.fadeOutAge = 0;
  }

  /** 立刻删掉。之后这个对象不能再用 */
  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.system.dirty = true;
  }

  /** 淡入淡出的系数 0–1 */
  get fade(): number {
    const fin = this.fadeInTime > 0 ? Math.min(1, this.age / this.fadeInTime) : 1;
    const fout = this.fadeOutTime >= 0 ? Math.max(0, 1 - this.fadeOutAge / this.fadeOutTime) : 1;
    return fin * fout;
  }
}

export class GroundMarkSystem {
  /** 支持的纹样：客户端只传列在这里的 */
  readonly motifs: readonly GroundMarkMotif[] = GROUND_MARK_MOTIFS;
  /** 标记离地多高（米）。贴着地面会和地面打架，太高会盖住脚 */
  lift = 0.03;
  /** 标记受场景光照影响的程度 0–1：1 = 和地面一样进影子、随天色变，0 = 自发光（不随光照变） */
  lit = 0.7;
  /** @internal */
  dirty = false;
  /** 同时在场的贴花上限：超了丢最旧的（M5 特效优化 §2.4） */
  maxDecals = 64;
  /** 不画（真机二分的开关 ?nomarks=1）：标记照常增删、更新，只是不进绘制 */
  hidden = false;
  private readonly marks: GroundMark[] = [];
  /** 贴花（从旧到新）：超上限时从头上丢 */
  private readonly decalList: GroundMark[] = [];
  /** 打包用：按层排过序的标记 */
  private readonly order: GroundMark[] = [];
  private data = new Float32Array(128 * MARK_INSTANCE_FLOATS);
  private seedCounter = 1;

  add(shape: GroundShape, options: GroundMarkOptions): GroundMark {
    const mark = new GroundMark(this, shape, options, (this.seedCounter++ * 0.618034) % 1);
    this.marks.push(mark);
    if (mark.pattern === 'decal') {
      const list = this.decalList;
      list.push(mark);
      while (list.length > this.maxDecals) list.shift()!.remove();
    }
    return mark;
  }

  /** 场上的贴花数 */
  get decals(): number {
    this.compact();
    return this.decalList.length;
  }

  /** 场上的标记数 */
  get count(): number {
    this.compact();
    return this.marks.length;
  }

  clear(): void {
    for (const m of this.marks) m.removed = true;
    this.marks.length = 0;
    this.decalList.length = 0;
    this.dirty = false;
  }

  /** 推进淡入淡出。dt 用特效时钟 */
  update(dt: number): void {
    for (const m of this.marks) {
      m.age += dt;
      // 带寿命的（贴花、一次性的印记）：到点自己开始淡出
      if (m.life > 0 && m.fadeOutTime < 0 && m.age >= m.life - m.lifeFade) {
        m.fadeOut(Math.max(m.lifeFade, 1e-3));
        // 这一步跨过了开始淡出的时刻：淡出只算跨过去的那一段（下面还要加一个 dt）
        m.fadeOutAge = m.age - (m.life - m.lifeFade) - dt;
      }
      if (m.fadeOutTime >= 0) {
        m.fadeOutAge += dt;
        if (m.fadeOutAge >= m.fadeOutTime) {
          m.removed = true;
          this.dirty = true;
        }
      }
    }
    this.compact();
  }

  /** 打包成实例数组（按层从低到高，同一层里先加的先画）。返回的数组在下次 build 前有效 */
  build(): { data: Float32Array; count: number } {
    this.compact();
    if (this.hidden) return { data: this.data, count: 0 };
    // 按层稳定排序：插入排序（不到两百个，多数时候本来就有序）
    const marks = this.order;
    marks.length = 0;
    for (let i = 0; i < this.marks.length; i++) {
      const m = this.marks[i]!;
      let j = marks.length;
      marks.push(m);
      while (j > 0 && marks[j - 1]!.layer > m.layer) {
        marks[j] = marks[j - 1]!;
        j--;
      }
      marks[j] = m;
    }
    const need = marks.length * MARK_INSTANCE_FLOATS;
    if (need > this.data.length) this.data = new Float32Array(Math.max(need, this.data.length * 2));
    const d = this.data;
    let count = 0;
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i]!;
      const alpha = m.opacity * m.fade;
      if (alpha <= 0) continue;
      // 贴花没有贴图（没取到）：不画
      if (m.pattern === 'decal' && m.sprite < 0) continue;
      const o = count++ * MARK_INSTANCE_FLOATS;
      const s = m.shape;
      d[o] = s[0]!;
      d[o + 1] = s[1]!;
      d[o + 2] = s[2]!;
      d[o + 3] = s[3]!;
      d[o + 4] = s[4]!;
      d[o + 5] = s[5]!;
      d[o + 6] = s[6]!;
      d[o + 7] = m.patternIndex;
      d[o + 8] = m.color[0];
      d[o + 9] = m.color[1];
      d[o + 10] = m.color[2];
      d[o + 11] = Math.min(1, alpha);
      d[o + 12] = Math.min(1, Math.max(0, m.fill));
      d[o + 13] = m.seed;
      // 贴花压在所有标记下面：离地低一点，免得和上面的预警抢深度
      d[o + 14] = m.pattern === 'decal' ? this.lift * 0.6 : this.lift;
      d[o + 15] = this.lit;
      const inner = m.inner;
      d[o + 16] = inner ? inner[0] : 0;
      d[o + 17] = inner ? inner[1] : 0;
      d[o + 18] = inner ? inner[2] : 0;
      // 第四个数：0 = 单色，1 = 双色，2 = 双色而且填过去的那一截也留内部底色（wash）
      d[o + 19] = inner ? (m.wash ? 2 : 1) : 0;
      d[o + 20] = m.sprite;
      d[o + 21] = m.bossIndex;
      d[o + 22] = m.interior;
      d[o + 23] = m.grow > 0 ? Math.min(1, m.age / m.grow) : 1;
    }
    return { data: d, count };
  }

  private compact(): void {
    if (!this.dirty) return;
    const a = this.marks;
    let w = 0;
    for (let i = 0; i < a.length; i++) {
      const m = a[i]!;
      if (!m.removed) a[w++] = m;
    }
    a.length = w;
    const dl = this.decalList;
    w = 0;
    for (let i = 0; i < dl.length; i++) {
      const m = dl[i]!;
      if (!m.removed) dl[w++] = m;
    }
    dl.length = w;
    this.dirty = false;
  }
}
