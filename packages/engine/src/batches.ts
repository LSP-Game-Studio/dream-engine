// 批次：同（网格的一段, 材质, 描边方式）的实例合成一批，一次实例化绘制画完。这里管批次表、逐实例的视锥剔除
// （把可见的槽位分到各种摆法的各列，再接成一张可见表）、按批次画一列实例。实例和关节的数据在渲染器那边。
import { CASTS, GROUP_BITS, type InstanceList, PLAIN, SEEN } from './instance-list';
import type { Material, Mesh, MeshPart } from './mesh';
import type { PipelineEntry, Pipelines } from './pipelines';
import type { OutlineSettings } from './settings';
import { INSTANCE_FLOATS } from './shaders';
import type { RenderStats } from './stats';

/** 一列可见的实例（槽位号），和它在可见表里从哪一格起 */
class Column {
  data: Uint32Array = NONE;
  count = 0;
  start = 0;
  push(slot: number): void {
    if (this.count === this.data.length) {
      const grown = new Uint32Array(Math.max(4, this.data.length * 2));
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.count++] = slot;
  }
  /** 一口气接上 slots 里从 at 起的 n 个 */
  pushRun(slots: Int32Array, at: number, n: number): void {
    if (this.count + n > this.data.length) {
      const grown = new Uint32Array(Math.max(256, this.data.length * 2));
      grown.set(this.data);
      this.data = grown;
    }
    const { data } = this, to = this.count;
    for (let i = 0; i < n; i++) data[to + i] = slots[at + i]!;
    this.count = to + n;
  }
}
const NONE = new Uint32Array(0);

/**
 * 一种摆法：同一个网格、各段用同一套材质、同一种描边的实例。它们进的批次完全一样（每段一个），
 * 所以可见的实例只在这里记一份，那几个批次共用可见表里的同一段——一栋房子六段材质，不用把槽位抄六遍。
 */
export interface Kind {
  key: string;
  refs: number;
  batches: Batch[];
  /** 有批次直接从这里取（没有 = 它的每一段都和别的摆法共用批次，可见表里不用再放它自己的一份） */
  direct: boolean;
  /** 场景（不淡出、不算角色的） */
  main: Column;
  /** 整组收下、要由近到远排的：名册里第几组。排的时候按组排（sortNear），不进 main */
  runs: Column;
  /** 有镂空的料子，而且批次都不和别的摆法共用：整组收下的记在 runs 里 */
  near: boolean;
  /** 角色（蒙皮、外壳描边、登记了剪影的实例）：排在场景和剪影之后画 */
  late: Column;
  /** 淡出中的：不写 G 缓冲，免得半透明的东西被边缘检测描成一团黑 */
  fade: Column;
  /**
   * "被别的角色挡住也出剪影"的实例（主角）：排在别的角色之后——先用剪影管线画一遍
   * （这时深度缓冲里有场景和别的角色），再画本体
   */
  top: Column;
  /** 这一帧要画剪影的 */
  sil: Column;
  /** 残影 */
  ghost: Column;
  /** 阴影遍：第几张级联一列（最后可能还有一列天空遮挡图） */
  shadow: Column[];
  /** 有实例改过变换的最近一帧（Renderer.motionClock）；时间抗锯齿只给这样的多画一遍位移 */
  movedAt: number;
  /** 最近一次有实例被收下是第几次剔除（BatchSet.round）：不是这一次的，各列都是空的 */
  round: number;
}

export interface Batch {
  key: string;
  mesh: Mesh;
  part: MeshPart;
  material: Material;
  hull: boolean;
  mainPipe: PipelineEntry;
  shadowPipe: PipelineEntry;
  outlinePipe: PipelineEntry;
  /** 画精简顶点（Mesh.depth）用的那两条；没开 compactVertices 时就是上面两条 */
  shadowSlim: PipelineEntry;
  outlineSlim: PipelineEntry;
  /** 淡出中的实例用的管线 */
  fadePipe: PipelineEntry;
  silPipe: PipelineEntry;
  /** 残影（只有蒙皮批次有管线） */
  ghostPipe: PipelineEntry | null;
  /** 哪几种摆法用到它。多半只有一种；同一个网格有的段换了材质、有的段没换时，没换的那段归几种摆法共用 */
  kinds: Kind[];
  /** 从哪儿取可见的实例：只有一种摆法就是它；几种的话是自己的一份，每帧把那几种的接起来 */
  from: Kind;
  /** 阴影遍用的：同一个网格里、索引挨着的前一段、后一段（两段都归这一种摆法、同一条阴影管线）。挨着的几段一次画完 */
  before: Batch | null;
  after: Batch | null;
}

function newKind(key: string): Kind {
  return { key, refs: 0, batches: [], direct: true, main: new Column(), runs: new Column(), near: false, late: new Column(), fade: new Column(), top: new Column(), sil: new Column(), ghost: new Column(), shadow: [new Column()], movedAt: -1, round: 0 };
}

/** 由近到远分几桶（每一倍距离六桶，到 1500 米） */
const BUCKETS = 64;
/** 批次的先后（orderNear）：每一倍距离两桶；不透明的一套、镂空的一套 */
const ORDER_BUCKETS = 32, SKIPPED = 255;

/** 包围球碰不碰得到第 p / 4 盏点光照得到的球（半径 0 = 这个名额空着） */
function reaches(points: Float32Array, p: number, x: number, y: number, z: number, r: number): boolean {
  const reach = points[p + 3]!;
  const dx = x - points[p]!, dy = y - points[p + 1]!, dz = z - points[p + 2]!;
  return reach > 0 && dx * dx + dy * dy + dz * dz <= (reach + r) * (reach + r);
}

export class BatchSet {
  private readonly batches = new Map<string, Batch>();
  private readonly kinds = new Map<string, Kind>();
  private sortedBatches: Batch[] = [];
  /** 和几种摆法共用的批次（各有自己的一份） */
  private joined: Batch[] = [];
  /** 上次重排之后新建的批次；多了或少了用它的摆法的批次；有没有拿掉的 */
  private fresh: Batch[] = [];
  private readonly regrouped = new Set<Batch>();
  private dropped = false;
  /** 第几次剔除；这一次收下过实例的摆法 */
  private round = 0;
  private readonly used: Kind[] = [];
  /** 这一次有东西要画的批次，按画的顺序；其中投影的，挨着的几段并成一次：头一段和一共几个索引 */
  private readonly active: Batch[] = [];
  private readonly casters: Batch[] = [];
  private casterCounts = new Uint32Array(256);
  /** 这一次有东西要画的薄料（材质的 sheer）：另有一遍 */
  private readonly sheers: Batch[] = [];
  /** 画面里的薄料，中心离镜头最近的一件有多深（从近裁剪面量，米）；画面里没有是 −1。每次 cull 重算 */
  sheerDepth = -1;
  /** 这一帧第几张是天空遮挡图（−1 = 没有） */
  private skyAt = -1;

  constructor(
    private readonly pipes: Pipelines,
    private readonly stats: RenderStats,
    private readonly outline: OutlineSettings,
  ) {}

  /** 多一个实例：取（没有就建）它的摆法。materials 逐段覆盖网格自带的材质 */
  retainKind(mesh: Mesh, materials: readonly Material[] | undefined, hull: boolean): Kind {
    let key = `${mesh.id}:${hull ? 1 : 0}`;
    for (let i = 0; i < mesh.parts.length; i++) key += `:${(materials?.[i] ?? mesh.parts[i]!.material).id}`;
    let kind = this.kinds.get(key);
    if (!kind) {
      kind = newKind(key);
      for (let i = 0; i < mesh.parts.length; i++) {
        const part = mesh.parts[i]!;
        const b = this.getBatch(mesh, i, part, materials?.[i] ?? part.material, hull);
        kind.batches.push(b);
        b.kinds.push(kind);
        this.regrouped.add(b);
      }
      this.kinds.set(key, kind);
    }
    kind.refs++;
    return kind;
  }

  /** 少一个实例：这种摆法没有实例了就拿掉，没有摆法用的批次也拿掉 */
  releaseKind(kind: Kind): void {
    if (--kind.refs > 0) return;
    this.kinds.delete(kind.key);
    for (const b of kind.batches) {
      b.kinds.splice(b.kinds.indexOf(kind), 1);
      if (b.kinds.length === 0) {
        this.batches.delete(b.key);
        this.dropped = true;
      }
      this.regrouped.add(b);
    }
  }

  /** 取（没有就建）一个批次：各遍的管线这时候就要（第一次用到的组合开始异步编译） */
  private getBatch(mesh: Mesh, partIndex: number, part: MeshPart, material: Material, hull: boolean): Batch {
    const key = `${mesh.id}:${partIndex}:${material.id}:${hull ? 1 : 0}`;
    let b = this.batches.get(key);
    if (b) return b;
    const skinned = mesh.skinned;
    // 薄料只有累加的那一条：不在主遍里画，也没有淡出另一条
    const mainPipe = material.sheer ? this.pipes.meshPipeline('main', material.kind, skinned, false, material.doubleSided, true, false, false, true) : this.pipes.meshPipeline('main', material.kind, skinned, material.mask, material.doubleSided);
    b = {
      key,
      mesh,
      part,
      material,
      hull,
      mainPipe,
      shadowPipe: material.sheer ? this.pipes.meshPipeline('shadow', 'toon', skinned, false, material.doubleSided, true, false, false, true) : this.pipes.meshPipeline('shadow', 'toon', skinned, material.mask, material.doubleSided),
      outlinePipe: this.pipes.meshPipeline('outline', 'toon', skinned, false, false),
      shadowSlim: this.pipes.meshPipeline('shadow', 'toon', skinned, material.mask, material.doubleSided, true, false, !material.mask),
      outlineSlim: this.pipes.meshPipeline('outline', 'toon', skinned, false, false, true, false, true),
      fadePipe: material.sheer ? mainPipe : this.pipes.meshPipeline('main', material.kind, skinned, material.mask, material.doubleSided, false, material.decal),
      silPipe: this.pipes.meshPipeline('silhouette', 'toon', skinned, material.mask, material.doubleSided),
      ghostPipe: skinned ? this.pipes.meshPipeline('ghost', 'toon', true, material.mask, material.doubleSided) : null,
      kinds: [],
      from: UNSORTED,
      before: null,
      after: null,
    };
    this.batches.set(key, b);
    this.fresh.push(b);
    return b;
  }

  /**
   * 有批次、摆法增减过：重排画的顺序，重定每个批次从哪儿取实例。只动变了的那几个——边走边长草、换地形块的时候几乎每帧都有增减，
   * 场上几千个批次不能每帧从头排一遍
   */
  private rebuild(): void {
    if (this.dropped) this.sortedBatches = this.sortedBatches.filter((b) => b.kinds.length > 0);
    if (this.fresh.length > 0) {
      // 新的自己排好，和原来的并起来
      const add = this.fresh.filter((b) => b.kinds.length > 0).sort(inOrder), old = this.sortedBatches, all = new Array<Batch>(old.length + add.length);
      for (let i = 0, j = 0, k = 0; k < all.length; k++) all[k] = j >= add.length || (i < old.length && inOrder(old[i]!, add[j]!) <= 0) ? old[i++]! : add[j++]!;
      this.sortedBatches = all;
    }
    const kinds = new Set<Kind>();
    let joints = false;
    for (const b of this.regrouped) {
      for (const k of b.kinds) kinds.add(k);
      if (b.kinds.length === 1) {
        joints ||= b.from.key === b.key;
        b.from = b.kinds[0]!;
      } else {
        joints = true;
        if (b.kinds.length > 1 && b.from.key !== b.key) b.from = newKind(b.key);
      }
    }
    if (joints) this.joined = this.sortedBatches.filter((b) => b.kinds.length > 1);
    for (const k of kinds) {
      k.direct = k.batches.some((b) => b.kinds.length === 1);
      k.near = k.batches.some(isMasked) && k.batches.every((b) => b.kinds.length === 1);
      // 挨着的几段接起来（阴影遍用）
      let last: Batch | null = null;
      for (const b of [...k.batches].sort((p, q) => p.part.start - q.part.start)) {
        if (b.kinds.length !== 1) {
          b.before = b.after = null;
          last = null;
          continue;
        }
        b.after = null;
        b.before = last !== null && last.part.start + last.part.count === b.part.start && last.shadowPipe === b.shadowPipe ? last : null;
        if (b.before !== null) b.before.after = b;
        last = b;
      }
    }
    this.fresh = [];
    this.regrouped.clear();
    this.dropped = false;
  }

  /** 这一次剔除头一回收下这种摆法的实例：记下来 */
  private use(k: Kind, cascades: number): void {
    k.round = this.round;
    this.used.push(k);
    while (k.shadow.length < cascades) k.shadow.push(new Column());
  }

  /**
   * 从排好的批次里挑出这一次有东西的：场上几千个批次，在画面里的只有几百个，各遍只走这几百个。
   * 投影的再把同一个网格里挨着的几段并成一次画——阴影遍只要深度，几段材质不同也是同一条管线、同一段可见表
   */
  private gather(): void {
    const { active, casters, sheers, sortedBatches: list, round } = this;
    sheers.length = 0;
    let n = 0, m = 0;
    for (let i = 0; i < list.length; i++) {
      const b = list[i]!;
      if (b.from.round !== round) continue;
      active[n++] = b;
      if (b.material.sheer) sheers.push(b);
      if (!b.material.castShadow) continue;
      let count = b.part.count;
      if (whole(b)) {
        if (b.before !== null && whole(b.before)) continue; // 跟着前一段画了
        for (let q = b.after; q !== null && whole(q); q = q.after) count += q.part.count;
      }
      if (m === this.casterCounts.length) {
        const grown = new Uint32Array(m * 2);
        grown.set(this.casterCounts);
        this.casterCounts = grown;
      }
      this.casterCounts[m] = count;
      casters[m++] = b;
    }
    active.length = n;
    casters.length = m;
    this.mainOrder = active;
  }

  /**
   * 逐实例视锥剔除，把可见槽位分发到各批次。s / d 是渲染器的包围球和实例数据，cam 是相机的视锥平面，
   * light 是各张阴影级联的光源视锥平面（每张 24 个数，一共 cascades 张；0 张 = 不投影）：投影体对每一张各判一次，进各自的那一列。
   * 同一种摆法（网格、材质、描边都一样）的实例只记一份，各段的批次共用。可见表由调用方给：reserve(格数) 返回至少那么长的表（不够长时调用方加大）。返回表里用了多少格，调用方据此上传
   */
  cull(
    instances: InstanceList,
    s: Float32Array,
    d: Float32Array,
    cam: Float32Array,
    light: Float32Array,
    cascades: number,
    reserve: (total: number) => Uint32Array,
    /** 第几张是天空遮挡图（−1 = 没有）：会动的不进 */
    skyAt = -1,
    /** 从第几张起是点光的六面（pointshadow.ts），以及各盏照得到的球（xyz、半径；半径 0 = 空着）：先判球，不在里面就不用试六面 */
    pointsAt = 1 << 30,
    points: Float32Array | null = null,
    /** 每张级联里投影体的包围球至少多大才画（米；不给 = 都画） */
    least: ArrayLike<number> | null = null,
    /** 哪几张级联这一帧不画（按位，第 c 位 = 第 c 张）：不剔除，列是空的 */
    skip = 0,
    /** 只画这段高度里的（世界 y，米）：包围球整个在外头的，画面和影子里都没有 */
    low = -Infinity,
    high = Infinity,
  ): number {
    if (this.regrouped.size > 0) this.rebuild();
    const single = this.pipes.formats.samples === 1;
    // 只清上一次用过的（别的本来就是空的）
    const lists = this.used, round = ++this.round;
    for (let i = 0; i < lists.length; i++) {
      const k = lists[i]!;
      k.main.count = k.runs.count = k.late.count = k.fade.count = k.top.count = k.sil.count = k.ghost.count = 0;
      for (let c = 0; c < k.shadow.length; c++) k.shadow[c]!.count = 0;
    }
    lists.length = 0;
    this.skyAt = skyAt;
    let mainInstances = 0;
    let shadowInstances = 0;
    let silInstances = 0;
    let topInstances = 0;
    let ghostInstances = 0;
    instances.refresh(s);
    const { items, kinds, slots, flags, views, bounds, groupFlags, alike, sizes } = instances;
    const skyBit = skyAt >= 0 ? 1 << skyAt : 0;
    const drawn = ((1 << cascades) - 1) & ~skip;
    // 主光的级联和天空遮挡图占前 suns 张，后面是点光的六面（进最近那张级联的就进点光：Instance.views）
    const suns = Math.min(cascades, pointsAt);
    const pointBits = suns < cascades ? (1 << cascades) - (1 << suns) : 0;
    const size = 1 << GROUP_BITS;
    // group / inside 按位记（第 0 位 = 相机，第 c + 1 位 = 第 c 张级联）：这一组可能在哪几个视锥里 / 整个都在哪几个里头
    // across：这一组压着高度的边，得一个个判
    for (let at = 0, n = items.length, group = 0, inside = 0, across = false; at < n; at++) {
      if ((at & (size - 1)) === 0) {
        // 整组先判：哪个视锥都不在，整组跳过；整个在里头的，组里的就不用再一个个判
        const g = at >> GROUP_BITS, all = groupFlags[g]!, b = g * 4;
        group = inside = 0;
        const mid = bounds[b + 1]!, half = bounds[b + 3]!;
        across = mid - half < low || mid + half > high;
        if ((all & SEEN) !== 0 && mid + half > low && mid - half < high) {
          const x = bounds[b]!, y = bounds[b + 1]!, z = bounds[b + 2]!, r = bounds[b + 3]!;
          const where = sphereAgainst(cam, 0, x, y, z, r);
          if (where > 0) group = 1;
          if (where > 1) inside = 1;
          if ((all & CASTS) !== 0) {
            for (let c = 0; c < suns; c++) {
              if ((drawn & (1 << c)) === 0) continue;
              const w = sphereAgainst(light, c * 24, x, y, z, r);
              if (w > 0) group |= 2 << c;
              if (w > 1) inside |= 2 << c;
            }
            for (let c = pointsAt; c < cascades; c += 6) if (reaches(points!, ((c - pointsAt) / 6) * 4, x, y, z, r)) for (let i = c; i < c + 6; i++) if (sphereAgainst(light, i * 24, x, y, z, r) > 0) group |= 2 << i;
          }
        }
        if (group !== 0 && alike[g] === 1 && !across) {
          // 整组一个样（成片的远景树）：整个在里头的视锥直接收下；压着边的只拿压着的那几个平面去量，别的都不用看
          const pass = views[at]!, kind = kinds[at]!;
          if (kind.round !== round) this.use(kind, cascades);
          if ((group & pass & 1) !== 0) {
            if ((inside & 1) === 0) mainInstances += pushCrossing(kind.main, cam, 0, bounds, b, s, slots, at, size, 0);
            else {
              mainInstances += size;
              if (kind.near) kind.runs.push(g);
              else kind.main.pushRun(slots, at, size);
            }
          }
          const casts = (all & CASTS) !== 0 ? (group >> 1) & (((pass >> 1) & ~pointBits) | skyBit | ((pass & 2) !== 0 ? pointBits : 0)) : 0;
          let most = 0;
          for (let c = 0; c < suns; c++) {
            if ((casts & (1 << c)) === 0) continue;
            const floor = least === null || c === skyAt ? 0 : least[c]!, col = kind.shadow[c]!;
            if (sizes[g * 2 + 1]! < floor) continue;
            if ((inside & (2 << c)) !== 0 && sizes[g * 2]! >= floor) {
              col.pushRun(slots, at, size);
              most = size;
            } else most = Math.max(most, pushCrossing(col, light, c * 24, bounds, b, s, slots, at, size, floor));
          }
          shadowInstances += most; // 级联一张套一张：最多的那张差不多就是一共几个
          group = (casts & pointBits) << 1; // 照得到它的点光还是一个个判
        }
        if (group === 0) {
          at += size - 1;
          continue;
        }
      }
      // 先只看小数组里的：大多数实例在这里就排除了，不去碰对象
      const bits = flags[at]!;
      if ((bits & SEEN) === 0) continue;
      const slot = slots[at]!;
      const q = slot * 4;
      const x = s[q]!, y = s[q + 1]!, z = s[q + 2]!, r = s[q + 3]!;
      if (across && (y + r <= low || y - r >= high)) continue;
      const pass = views[at]!;
      const inCam = (group & pass & 1) !== 0 && ((inside & 1) !== 0 || sphereAgainst(cam, 0, x, y, z, r) > 0);
      // 第几张级联里有它：按位记（第 c 位 = 第 c 张）
      let shadowBits = 0;
      const casts = (bits & CASTS) !== 0 ? (group >> 1) & (((pass >> 1) & ~pointBits) | skyBit | ((pass & 2) !== 0 ? pointBits : 0)) : 0;
      if (casts !== 0) {
        for (let c = 0; c < suns; c++) {
          if ((casts & (1 << c)) === 0 || !(least === null || c === skyAt || r >= least[c]!)) continue;
          if ((inside & (2 << c)) !== 0 || sphereAgainst(light, c * 24, x, y, z, r) > 0) shadowBits |= 1 << c;
        }
        if ((casts & pointBits) !== 0) {
          for (let c = pointsAt; c < cascades; c += 6) {
            if (!reaches(points!, ((c - pointsAt) / 6) * 4, x, y, z, r)) continue;
            for (let i = c; i < c + 6; i++) if ((casts & (1 << i)) !== 0 && sphereAgainst(light, i * 24, x, y, z, r) > 0) shadowBits |= 1 << i;
          }
        }
      }
      if (!inCam && shadowBits === 0) continue;
      const kind = kinds[at]!;
      if (kind.round !== round) this.use(kind, cascades);
      if ((bits & PLAIN) !== 0) {
        // 绝大多数：不动的、不淡出、不算角色的摆件——不用去看实例对象和实例数据
        if (inCam) {
          mainInstances++;
          kind.main.push(slot);
        }
      } else {
        const inst = items[at]!;
        if (inst.ghost) {
          // 残影：只进残影那一列，不投影
          if (!inCam) continue;
          ghostInstances++;
          kind.ghost.push(slot);
          continue;
        }
        const base = slot * INSTANCE_FLOATS;
        if (d[base + 25]! >= 1) continue;
        const fade = d[base + 26]!;
        if (skyAt >= 0 && inst.mover) shadowBits &= ~skyBit;
        if (inCam && fade > 0) {
          mainInstances++;
          // 被别的角色挡住也出剪影的（主角）：不淡出时进 top 那一列，剪影和本体都排在别的角色之后
          // 1 采样时溶解中的也进 fade 那一列：主遍不透明的那条管线里没有 discard（pipelines.ts）
          const soft = fade < 1 || (single && d[base + 25]! > 0);
          const top = inst.silhouetteOver && !soft;
          if (top) {
            topInstances++;
            kind.top.push(slot);
          } else {
            (soft ? kind.fade : inst.late ? kind.late : kind.main).push(slot);
            if (inst.silhouette) {
              silInstances++;
              kind.sil.push(slot);
            }
          }
        }
      }
      if (shadowBits !== 0) {
        shadowInstances++;
        const shadow = kind.shadow;
        for (let c = 0; c < cascades; c++) if ((shadowBits & (1 << c)) !== 0) shadow[c]!.push(slot);
      }
    }
    this.stats.instances = mainInstances;
    this.stats.shadowInstances = shadowInstances;
    this.stats.silhouettes = silInstances;
    this.stats.silhouettesOver = topInstances;
    this.stats.ghosts = ghostInstances;

    // 几种摆法共用的批次：把那几种的接成自己的一份
    for (const b of this.joined) this.join(b, cascades);
    this.gather();
    // 排进可见表：先数一共几格，再一列一列抄
    let total = 0;
    for (let i = 0; i < lists.length; i++) total += countOf(lists[i]!, cascades);
    for (const b of this.joined) total += countOf(b.from, cascades);
    const v = reserve(total);
    let offset = 0;
    for (let i = 0; i < lists.length; i++) offset = this.place(v, offset, lists[i]!, cascades, s, cam, instances);
    for (const b of this.joined) offset = this.place(v, offset, b.from, cascades, s, cam, instances);
    this.sheerDepth = this.sheers.length > 0 ? this.nearestSheer(v, s, cam) : -1;
    return total;
  }

  private nearestSheer(v: Uint32Array, s: Float32Array, cam: Float32Array): number {
    let near = Infinity;
    for (const { from } of this.sheers) {
      for (const col of [from.main, from.late, from.fade, from.top]) {
        for (let i = col.start, end = i + col.count; i < end; i++) {
          const q = v[i]! * 4;
          near = Math.min(near, Math.max(0, cam[16]! * s[q]! + cam[17]! * s[q + 1]! + cam[18]! * s[q + 2]! + cam[19]!));
        }
      }
    }
    return near === Infinity ? -1 : near;
  }

  private join(b: Batch, cascades: number): void {
    const to = b.from;
    while (to.shadow.length < cascades) to.shadow.push(new Column());
    to.main.count = to.late.count = to.fade.count = to.top.count = to.sil.count = to.ghost.count = 0;
    for (let c = 0; c < to.shadow.length; c++) to.shadow[c]!.count = 0;
    for (const k of b.kinds) {
      if (k.round !== this.round) continue;
      to.round = this.round;
      append(to.main, k.main);
      append(to.late, k.late);
      append(to.fade, k.fade);
      append(to.top, k.top);
      append(to.sil, k.sil);
      append(to.ghost, k.ghost);
      for (let c = 0; c < cascades; c++) append(to.shadow[c]!, k.shadow[c]!);
    }
    to.batches[0] = b;
  }

  /** 一种摆法的各列抄进可见表，返回下一格 */
  private place(v: Uint32Array, at: number, k: Kind, cascades: number, s: Float32Array, cam: Float32Array, instances: InstanceList): number {
    if (!k.direct) return at;
    if (k.runs.count > 0 || (k.main.count >= 8 && k.batches.some(isMasked))) at = this.sortNear(v, at, k, s, cam, instances);
    else at = put(v, at, k.main);
    at = put(v, at, k.late);
    at = put(v, at, k.fade);
    at = put(v, at, k.top);
    at = put(v, at, k.sil);
    at = put(v, at, k.ghost);
    for (let c = 0; c < cascades; c++) at = put(v, at, k.shadow[c]!);
    return at;
  }

  /**
   * 按批次画一列实例。which：
   *  main 遮挡物（场景）· late 不算遮挡物的（角色）· fade 淡出中的 · outline 外壳描边 · shadow 阴影遍（cascade = 第几张级联）·
   *  silhouette 剪影 · ghost 残影 · sheer 薄料（在自己那一遍里画，别的遍里没有它；影子、剪影、残影照画）。
   *
   * top / silhouetteTop：登记时 over = true 的实例（主角）。别的角色（late、fade）画完之后，先用剪影管线画一遍
   * （被场景或别的角色挡住的像素出平涂网点），再画本体。自己的肢体互相挡住不会出剪影：那时自己还没进深度缓冲。
   *
   * 剪影的做法：不用模板位（深度是 depth24plus，主遍 4×MSAA 且深度不保留），靠主遍里的先后顺序——
   * 先画场景，这时深度缓冲里只有场景；再把登记过的实例用平涂着色器画一遍，深度比较取"大于"、不写深度、
   * 不写 G 缓冲，于是只有被场景挡住的像素出颜色；然后照常画角色。被别的角色挡住不出剪影（那时角色还没进深度缓冲）；
   * 淡出中的摆件排在后面画，也不算遮挡物。同一个角色的肢体叠在一起会画两遍，所以用只跟屏幕位置有关的网点，不用混合。
   * 代价：每个有登记实例在画面里的批次多一次实例化绘制（顶点多蒙一次皮），片元只在被挡住的地方跑；
   * 没有额外的遍和渲染目标。没人登记时一次绘制都不多。
   */
  /** 按近裁剪面量的深度，每格一个；只在排序时用 */
  private depths = new Float32Array(1024);
  /**
   * 镂空的料子（树叶、草、竹叶）由近到远画：一层压一层的，被挡住的那些像素在深度测试时就去掉，不用算光照。
   * 按几何增长的距离分桶（桶里不排）：几百上千个实例也只是走两遍数组。整组收下的（runs）整组算一个距离。
   * 直接排进可见表的 at 处，返回下一格
   */
  private sortNear(v: Uint32Array, at: number, k0: Kind, s: Float32Array, cam: Float32Array, instances: InstanceList): number {
    const col = k0.main, runs = k0.runs, size = 1 << GROUP_BITS, { bounds, slots } = instances;
    const nx = cam[16]!, ny = cam[17]!, nz = cam[18]!, nw = cam[19]!;
    const n = col.count, list = col.data, m = runs.count;
    if (n + m > this.depths.length) this.depths = new Float32Array((n + m) * 2);
    const start = this.bucket.fill(0);
    for (let i = 0; i < n; i++) {
      const q = list[i]! * 4;
      const d = nx * s[q]! + ny * s[q + 1]! + nz * s[q + 2]! + nw;
      const k = bucketOf(d);
      this.depths[i] = k;
      start[k + 1]!++;
    }
    for (let i = 0; i < m; i++) {
      const q = runs.data[i]! * 4;
      const k = bucketOf(nx * bounds[q]! + ny * bounds[q + 1]! + nz * bounds[q + 2]! + nw);
      this.depths[n + i] = k;
      start[k + 1]! += size;
    }
    for (let k = 0; k < BUCKETS; k++) start[k + 1]! += start[k]!;
    for (let i = 0; i < n; i++) v[at + start[this.depths[i]!]!++] = list[i]!;
    for (let i = 0; i < m; i++) {
      const k = this.depths[n + i]!, to = at + start[k]!, from = runs.data[i]! << GROUP_BITS;
      for (let j = 0; j < size; j++) v[to + j] = slots[from + j]!;
      start[k] = start[k]! + size;
    }
    col.start = at;
    col.count = n + m * size;
    return at + col.count;
  }
  private readonly bucket = new Uint32Array(BUCKETS + 1);

  /** 主遍里不透明的列按什么顺序画：缺省就是 active；orderNear 排过的那一帧是它排出来的 */
  private mainOrder: Batch[] = [];
  private nearOrder: Batch[] = [];
  private nearKeys = new Uint8Array(256);

  /**
   * 不透明的批次大致由近到远（Renderer.nearFirst）：每个批次取离相机最近的那个实例，按几何增长的距离分桶，桶里照旧按管线、材质排，
   * 换管线的次数多不了多少。镂空的整个排在后头。实例多的批次抽几十个看。cull 之后、画之前调；on = false 恢复原来的顺序
   */
  orderNear(on: boolean, v: Uint32Array, s: Float32Array, eye: ArrayLike<number>): void {
    const list = this.active, n = list.length;
    if (!on) {
      this.mainOrder = list;
      return;
    }
    if (this.nearKeys.length < n) this.nearKeys = new Uint8Array(n * 2);
    const keys = this.nearKeys, start = this.orderAt.fill(0), out = this.nearOrder;
    const ex = eye[0]!, ey = eye[1]!, ez = eye[2]!;
    let used = 0;
    for (let i = 0; i < n; i++) {
      const b = list[i]!, { count, start: first } = b.from.main;
      if (count === 0 || b.material.decal || b.material.sheer) {
        keys[i] = SKIPPED;
        continue;
      }
      const step = Math.max(1, Math.floor(count / 32));
      let near = Infinity;
      for (let j = 0; j < count; j += step) {
        const q = v[first + j]! * 4, x = s[q]! - ex, y = s[q + 1]! - ey, z = s[q + 2]! - ez;
        near = Math.min(near, Math.sqrt(x * x + y * y + z * z) - s[q + 3]!);
      }
      const k = (near < 1 ? 0 : Math.min(ORDER_BUCKETS - 1, 1 + Math.floor(Math.log2(near) * 2))) + (b.material.mask ? ORDER_BUCKETS : 0);
      keys[i] = k;
      start[k + 1]!++;
      used++;
    }
    for (let k = 0; k < ORDER_BUCKETS * 2; k++) start[k + 1]! += start[k]!;
    out.length = used;
    for (let i = 0; i < n; i++) if (keys[i] !== SKIPPED) out[start[keys[i]!]!++] = list[i]!;
    this.mainOrder = out;
  }
  private readonly orderAt = new Uint32Array(ORDER_BUCKETS * 2 + 2);

  drawBatches(pass: GPURenderPassEncoder, which: 'main' | 'late' | 'fade' | 'top' | 'sheer' | 'outline' | 'shadow' | 'silhouette' | 'silhouetteTop' | 'ghost', cascade = 0): void {
    const mode = this.outline.mode;
    const list = this.active;
    // 这一列的绘制状态从头记（每帧调九次：状态放在字段里，不为每次调用建一个闭包）
    this.drawPass = pass;
    this.drawTriangles = which === 'main' || which === 'late' || which === 'fade' || which === 'top' || which === 'sheer';
    this.drawPipeline = null;
    this.drawMaterial = null;
    this.drawMesh = null;
    this.drawDepth = false;
    switch (which) {
      case 'shadow':
        // 精简顶点（Mesh.depth）：镂空材质的阴影要采贴图的 alpha、得用完整顶点的 uv，别的都用精简的
        for (let i = 0; i < this.casters.length; i++) {
          const b = this.casters[i]!;
          if (cascade === this.skyAt && (b.material.mask || b.material.sheer)) continue; // 树叶、草、帘子这些镂空的、纱，挡不住雪和雨
          if (b.material.sheer && b.material.data[42]! <= 0) continue;
          const col = b.from.shadow[cascade];
          // 照贴图坐标摆的草片（swayBy = 'v'）也要 uv
          const slim = b.mesh.depth !== null && !b.material.mask && !b.material.sheer && !(b.material.data[30]! < 0);
          if (col) this.drawBatch(b, (slim ? b.shadowSlim : b.shadowPipe).pipeline, col, slim, this.casterCounts[i]!);
        }
        break;
      case 'outline':
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!;
          if (!(b.material.outline && (mode === 'hull' || b.hull))) continue;
          // 外壳描边只读位置和描边法线：用精简顶点
          const pipe = (b.mesh.depth !== null ? b.outlineSlim : b.outlinePipe).pipeline;
          this.drawBatch(b, pipe, b.from.main, true);
          this.drawBatch(b, pipe, b.from.late, true);
          this.drawBatch(b, pipe, b.from.fade, true);
          this.drawBatch(b, pipe, b.from.top, true);
        }
        break;
      // 贴花要混合：不管实例淡不淡出，都跟着 fade 那一遍画
      case 'main':
        for (let i = 0; i < this.mainOrder.length; i++) if (!this.mainOrder[i]!.material.decal && !this.mainOrder[i]!.material.sheer) this.drawBatch(this.mainOrder[i]!, this.mainOrder[i]!.mainPipe.pipeline, this.mainOrder[i]!.from.main);
        break;
      case 'late':
        for (let i = 0; i < list.length; i++) if (!list[i]!.material.decal && !list[i]!.material.sheer) this.drawBatch(list[i]!, list[i]!.mainPipe.pipeline, list[i]!.from.late);
        break;
      case 'fade':
        // 淡出中的实例放在不透明的之后画
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!;
          if (b.material.sheer) continue;
          if (b.material.decal) {
            this.drawBatch(b, b.fadePipe.pipeline, b.from.main);
            this.drawBatch(b, b.fadePipe.pipeline, b.from.late);
          }
          this.drawBatch(b, b.fadePipe.pipeline, b.from.fade);
        }
        break;
      case 'silhouette':
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.silPipe.pipeline, list[i]!.from.sil);
        break;
      case 'top':
        for (let i = 0; i < list.length; i++) if (!list[i]!.material.sheer) this.drawBatch(list[i]!, list[i]!.mainPipe.pipeline, list[i]!.from.top);
        break;
      case 'sheer':
        // 薄料：累加，和先后无关，几列挨着画就行
        for (const b of this.sheers) for (const col of [b.from.main, b.from.late, b.from.fade, b.from.top]) this.drawBatch(b, b.mainPipe.pipeline, col);
        break;
      case 'silhouetteTop':
        // 和 silhouette 同一条管线（深度比较"大于"、不写深度），只是这时深度缓冲里多了别的角色
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.silPipe.pipeline, list[i]!.from.top);
        break;
      case 'ghost':
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!;
          if (b.ghostPipe) this.drawBatch(b, b.ghostPipe.pipeline, b.from.ghost);
        }
        break;
    }
    this.drawPass = null;
  }

  // drawBatches 正在画的那一列的状态：遍、上一次设的管线 / 材质 / 网格（相同就不重设）、要不要数三角形
  private drawPass: GPURenderPassEncoder | null = null;
  private drawTriangles = false;
  private drawPipeline: GPURenderPipeline | null = null;
  private drawMaterial: Material | null = null;
  private drawMesh: Mesh | null = null;
  private drawDepth = false;

  /**
   * 运动矢量遍（motion.ts）：这一帧画出来的不透明实例各画一次，管线只分蒙皮和不蒙皮。
   * since 给了：静态的只画从那一帧起有实例改过变换的批次（批次里没动的在顶点着色器里收掉）
   */
  drawMotion(pass: GPURenderPassEncoder, staticPipe: GPURenderPipeline, skinnedPipe: GPURenderPipeline, since = -Infinity): void {
    const list = this.active;
    this.drawPass = pass;
    this.drawTriangles = false;
    this.drawPipeline = null;
    this.drawMaterial = null;
    this.drawMesh = null;
    this.drawDepth = false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i]!;
      if (b.material.sheer) continue; // 位移、深度都认它身后的东西：画面里那个像素大半是后头的
      if (!b.mesh.skinned && !b.kinds.some((k) => k.movedAt >= since)) continue;
      const pipe = b.mesh.skinned ? skinnedPipe : staticPipe;
      if (!b.material.decal) {
        this.drawBatch(b, pipe, b.from.main);
        this.drawBatch(b, pipe, b.from.late);
      }
      this.drawBatch(b, pipe, b.from.top);
    }
  }

  /** 画一个批次的一列实例 */
  private drawBatch(b: Batch, pipeline: GPURenderPipeline | null, col: Column, slim = false, indices = b.part.count): void {
    const { count, start } = col;
    if (count === 0 || !pipeline) return;
    const pass = this.drawPass!;
    if (pipeline !== this.drawPipeline) {
      pass.setPipeline(pipeline);
      this.drawPipeline = pipeline;
    }
    // 阴影遍里不镂空、不随风摆的，着色器不看材质：绑着哪一份都行
    if (b.material !== this.drawMaterial && (this.drawMaterial === null || !(slim && (pipeline === b.shadowSlim.pipeline || pipeline === b.shadowPipe.pipeline) && whole(b)))) {
      // 主遍的管线认材质自己的那一组；影子、描边、剪影都按普通材质绑
      pass.setBindGroup(1, pipeline === b.mainPipe.pipeline || pipeline === b.fadePipe.pipeline ? b.material.mainGroup : b.material.bindGroup);
      this.drawMaterial = b.material;
    }
    // slim：这一遍可以用精简顶点（阴影、外壳描边）；网格有那一份才用。索引的个数和 submesh 的分段两份一样
    const depth = slim ? b.mesh.depth : null;
    if (b.mesh !== this.drawMesh || (depth !== null) !== this.drawDepth) {
      if (depth !== null) {
        pass.setVertexBuffer(0, depth.vertexBuffer);
        if (depth.skinBuffer) pass.setVertexBuffer(1, depth.skinBuffer);
        pass.setIndexBuffer(depth.indexBuffer, depth.indexFormat);
      } else {
        pass.setVertexBuffer(0, b.mesh.vertexBuffer);
        if (b.mesh.skinBuffer) pass.setVertexBuffer(1, b.mesh.skinBuffer);
        pass.setIndexBuffer(b.mesh.indexBuffer, b.mesh.indexFormat);
      }
      this.drawMesh = b.mesh;
      this.drawDepth = depth !== null;
    }
    pass.drawIndexed(indices, count, b.part.start, 0, start);
    this.stats.drawCalls++;
    if (this.drawTriangles) this.stats.triangles += (b.part.count / 3) * count;
  }
}

/** 刚建、还没排过序的批次先指着它（一个实例都没有） */
const UNSORTED: Kind = newKind('');
const isMasked = (b: Batch): boolean => b.material.mask;
const inOrder = (a: Batch, b: Batch): number => a.mainPipe.id - b.mainPipe.id || a.material.id - b.material.id || a.mesh.id - b.mesh.id || a.part.start - b.part.start;
/** 影子和材质无关（投影、不镂空、不随风摆）：阴影遍里能和挨着的几段一起画。每帧现看：castShadow、sway 半路可以改 */
const whole = (b: Batch): boolean => b.material.castShadow && !b.material.mask && !b.material.sheer && !(b.material.data[30]! !== 0);
const bucketOf = (d: number): number => (d < 1 ? 0 : Math.min(BUCKETS - 1, 1 + Math.floor(Math.log2(d) * 6)));

/** 包围球和 planes[at…at + 24) 这六个平面围成的视锥：0 = 在外面（保守：角落外的可能判成 1），1 = 压着边，2 = 整个在里头 */
function sphereAgainst(planes: Float32Array, at: number, x: number, y: number, z: number, r: number): 0 | 1 | 2 {
  let where: 1 | 2 = 2;
  for (let i = at; i < at + 24; i += 4) {
    const d = planes[i]! * x + planes[i + 1]! * y + planes[i + 2]! * z + planes[i + 3]!;
    if (d < -r) return 0;
    if (d < r) where = 1;
  }
  return where;
}

/**
 * 一组（大球在 bounds 的 b 处）压着 planes[from…] 这个视锥的边：组里露在里头的接到 col 上，返回几个。
 * 大球整个在里侧的那几个平面不用再量。floor：半径不到它的不要
 */
function pushCrossing(col: Column, planes: Float32Array, from: number, bounds: Float32Array, b: number, s: Float32Array, slots: Int32Array, at: number, n: number, floor: number): number {
  const X = bounds[b]!, Y = bounds[b + 1]!, Z = bounds[b + 2]!, R = bounds[b + 3]!, before = col.count;
  let some = 0;
  for (let p = 0; p < 6; p++) {
    const i = from + p * 4;
    if (planes[i]! * X + planes[i + 1]! * Y + planes[i + 2]! * Z + planes[i + 3]! < R) some |= 1 << p;
  }
  for (let k = at; k < at + n; k++) {
    const slot = slots[k]!, q = slot * 4, x = s[q]!, y = s[q + 1]!, z = s[q + 2]!, r = s[q + 3]!;
    let out = r < floor;
    for (let left = some, i = from; left !== 0 && !out; left >>= 1, i += 4) if ((left & 1) !== 0) out = planes[i]! * x + planes[i + 1]! * y + planes[i + 2]! * z + planes[i + 3]! < -r;
    if (!out) col.push(slot);
  }
  return col.count - before;
}

function countOf(k: Kind, cascades: number): number {
  if (!k.direct) return 0;
  let n = k.main.count + (k.runs.count << GROUP_BITS) + k.late.count + k.fade.count + k.top.count + k.sil.count + k.ghost.count;
  for (let c = 0; c < cascades; c++) n += k.shadow[c]!.count;
  return n;
}

/** 一列抄到 dst 的 at 处，记下起点，返回下一格（每帧几万列：不用 subarray，免得每次建一个视图对象） */
function put(dst: Uint32Array, at: number, col: Column): number {
  const { data, count } = col;
  col.start = at;
  for (let i = 0; i < count; i++) dst[at + i] = data[i]!;
  return at + count;
}

function append(to: Column, from: Column): void {
  for (let i = 0; i < from.count; i++) to.push(from.data[i]!);
}
