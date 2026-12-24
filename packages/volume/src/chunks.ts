// 远近换精度：世界切成大方块，走近了一分为八，再近再分。只管"现在该画哪几块、该去做哪几块"，不碰显卡和线程：
//   const tree = new ChunkTree({ min: [-2048, -512, -2048], count: [4, 2, 4], size: 1024, levels: 6 });
//   每帧：tree.update(eye) → 看 tree.shown（该画的）、tree.next(k)（最该先做的几块，做好了 tree.done(chunk, 网格或 null)）
// 不会露洞：八个小块没全做好之前一直画着大的那块；退远了大块还留着，马上换得回来。
import type { V3 } from './field';

export interface Chunk<T> {
  readonly key: string;
  /** 0 = 最粗 */
  readonly level: number;
  readonly min: Readonly<V3>;
  readonly size: number;
  state: 'none' | 'busy' | 'ready';
  /** 做好的东西；null = 这一块是空的 */
  data: T | null;
  kids: Chunk<T>[] | null;
  /** 现在是不是分开的 */
  split: boolean;
  /** 离镜头多远（上一次 update 算的） */
  distance: number;
  /** 最后一次用得着是第几次 update */
  used: number;
}
export interface ChunkTreeOptions<T> {
  min: Readonly<V3>;
  /** 最粗的方块各方向几个 */
  count: Readonly<V3>;
  /** 最粗的方块多大（米）、一共几级 */
  size: number;
  levels: number;
  /** 离得比 边长 × split 近就分开（缺省 1.8）。合回去要再远一成五，来回走不抖 */
  split?: number;
  /** 不用的块留多少次 update 再丢（缺省 240） */
  keep?: number;
  /** 这一块现在看不见（隔着云海、在山的另一头）：照样要做，但排在看得见的后面 */
  later?: (c: Chunk<T>) => boolean;
  /** 丢掉一块（释放它的网格） */
  drop?: (c: Chunk<T>) => void;
}

export class ChunkTree<T> {
  readonly roots: Chunk<T>[] = [];
  /** 该画的块（做好了、不空的） */
  shown = new Set<Chunk<T>>();
  /** 等着做的，最急的在前 */
  readonly wanted: Chunk<T>[] = [];
  private tick = 0;
  private readonly o: Required<Omit<ChunkTreeOptions<T>, 'drop' | 'later'>> & Pick<ChunkTreeOptions<T>, 'drop' | 'later'>;

  constructor(options: ChunkTreeOptions<T>) {
    this.o = { split: 1.8, keep: 240, ...options };
    const { min, count, size } = this.o;
    for (let k = 0; k < count[2]; k++) for (let j = 0; j < count[1]; j++) for (let i = 0; i < count[0]; i++) this.roots.push(this.make(0, [min[0] + i * size, min[1] + j * size, min[2] + k * size], size));
  }

  private make(level: number, min: V3, size: number): Chunk<T> {
    return { key: `${level}:${min.join(',')}`, level, min, size, state: 'none', data: null, kids: null, split: false, distance: Infinity, used: 0 };
  }

  update(eye: Readonly<V3>): void {
    this.tick++;
    this.wanted.length = 0;
    const next = new Set<Chunk<T>>();
    const list: Chunk<T>[] = [];
    for (const root of this.roots) {
      list.length = 0;
      this.visit(root, eye, list);
      for (const c of list) if (c.data !== null) next.add(c);
    }
    this.shown = next;
    // 先粗后细，同一级先近后远：先有一个完整的世界，再从脚下开始变细
    const late = this.o.later;
    this.wanted.sort(late ? (a, b) => Number(late(a)) - Number(late(b)) || a.level - b.level || a.distance - b.distance : (a, b) => a.level - b.level || a.distance - b.distance);
  }

  /** 最该先做的 k 块（还没人在做的） */
  next(k: number): Chunk<T>[] {
    const out: Chunk<T>[] = [];
    for (const c of this.wanted) {
      if (out.length >= k) break;
      if (c.state === 'none') out.push(c);
    }
    return out;
  }

  done(c: Chunk<T>, data: T | null): void {
    c.state = 'ready';
    c.data = data;
  }

  /** 眼前要的都做好了 */
  get settled(): boolean {
    return this.wanted.length === 0;
  }

  private visit(c: Chunk<T>, eye: Readonly<V3>, out: Chunk<T>[]): boolean {
    const s = c.size, dx = Math.max(c.min[0] - eye[0], 0, eye[0] - c.min[0] - s), dy = Math.max(c.min[1] - eye[1], 0, eye[1] - c.min[1] - s), dz = Math.max(c.min[2] - eye[2], 0, eye[2] - c.min[2] - s);
    c.distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    c.used = this.tick;
    if (c.state !== 'ready') this.wanted.push(c);
    const near = s * this.o.split;
    c.split = c.level + 1 < this.o.levels && c.distance < (c.split ? near * 1.15 : near);
    // 空的块里头也是空的（粗网格看不见的小东西忽略）：不用再分
    if (c.split && c.state === 'ready' && (c.data !== null || c.level < 2)) {
      if (!c.kids) {
        const h = s / 2;
        c.kids = [];
        for (let i = 0; i < 8; i++) c.kids.push(this.make(c.level + 1, [c.min[0] + (i & 1) * h, c.min[1] + ((i >> 1) & 1) * h, c.min[2] + ((i >> 2) & 1) * h], h));
      }
      const mark = out.length;
      let all = true;
      for (const kid of c.kids) if (!this.visit(kid, eye, out)) all = false;
      if (all) return true;
      out.length = mark;
    } else if (c.kids) this.prune(c);
    if (c.state !== 'ready') return false;
    out.push(c);
    return true;
  }

  /** 合起来有一阵子了：丢掉下面的 */
  private prune(c: Chunk<T>): void {
    if (c.kids!.some((k) => this.tick - k.used < this.o.keep || k.state === 'busy' || this.busy(k))) return;
    for (const k of c.kids!) this.release(k);
    c.kids = null;
  }
  private busy(c: Chunk<T>): boolean {
    return c.kids !== null && c.kids.some((k) => k.state === 'busy' || this.busy(k));
  }
  private release(c: Chunk<T>): void {
    if (c.kids) for (const k of c.kids) this.release(k);
    if (c.data !== null) this.o.drop?.(c);
    c.kids = null;
    c.data = null;
  }
}
