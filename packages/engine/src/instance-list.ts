// 场上实例的名册：一个挨一个排着，每个实例占第几位（inst.at）。
// "画不画、投不投影"和槽位另外各抄一份在连续的小数组里：剔除每帧要把名册从头到尾过一遍，几万个实例大多数一眼就能排除，
// 从对象里一个个取字段会一直等内存。
// 名册再按 64 个一组：一组有一个把里面要画的都包住的大球，整组在哪个视锥外面就整组跳过（挨着加进来的实例最好也挨在一起，
// 几万棵树按位置排好再加，一组就是一小片林子）。组里有谁动了、显隐变了，这一组的大球下次剔除时重算。
import type { Kind } from './batches';
import type { Instance } from './instance';

/** flags 里的位 */
export const SEEN = 1;
export const CASTS = 2;
/** 不动、不淡出、不溶解、不算角色也不是残影的普通摆件：剔除时不用去看实例对象和实例数据 */
export const PLAIN = 4;
/** 一组几个（2 的几次方） */
export const GROUP_BITS = 6;

export class InstanceList {
  readonly items: Instance[] = [];
  /** 第几位 → 哪种摆法（batches.ts） */
  readonly kinds: Kind[] = [];
  /** 第几位 → 槽位 */
  slots = new Int32Array(256);
  /** 第几位 → SEEN | CASTS | PLAIN */
  flags = new Uint8Array(256);
  /** 第几位 → 进哪几遍（Instance.views） */
  views = new Uint8Array(256);
  /** 每组的大球：中心 xyz、半径（−1 = 这组没有要画的） */
  bounds = new Float32Array((256 >> GROUP_BITS) * 4);
  /** 每组里各位 flags 的并 */
  groupFlags = new Uint8Array(256 >> GROUP_BITS);
  /**
   * 整组一个样（1）：满员，都要画、都是普通摆件，同一种摆法、进同样几遍、投不投影也一样——成片的远景树就是这样。
   * 剔除时整组在里头就一次收下，不用一个个看。sizes 是组里最小、最大的包围球半径
   */
  alike = new Uint8Array(256 >> GROUP_BITS);
  sizes = new Float32Array((256 >> GROUP_BITS) * 2);
  private stale = new Uint8Array(256 >> GROUP_BITS);

  get length(): number {
    return this.items.length;
  }

  add(inst: Instance): void {
    const at = this.items.length;
    if (at >= this.slots.length) {
      const slots = new Int32Array(this.slots.length * 2), flags = new Uint8Array(this.flags.length * 2), views = new Uint8Array(this.flags.length * 2);
      slots.set(this.slots);
      flags.set(this.flags);
      this.slots = slots;
      this.flags = flags;
      views.set(this.views);
      this.views = views;
      const groups = slots.length >> GROUP_BITS, bounds = new Float32Array(groups * 4), all = new Uint8Array(groups), stale = new Uint8Array(groups);
      bounds.set(this.bounds);
      all.set(this.groupFlags);
      stale.set(this.stale);
      this.bounds = bounds;
      this.groupFlags = all;
      this.stale = stale;
      const alike = new Uint8Array(groups), sizes = new Float32Array(groups * 2);
      alike.set(this.alike);
      sizes.set(this.sizes);
      this.alike = alike;
      this.sizes = sizes;
    }
    this.items.push(inst);
    this.kinds.push(inst.kind);
    inst.at = at;
    this.slots[at] = inst.slot;
    this.mark(inst);
  }

  /** 拿掉一个：最后一个挪到它的位置上 */
  remove(inst: Instance): void {
    const at = inst.at;
    if (at < 0 || this.items[at] !== inst) return;
    const last = this.items.pop()!;
    const kind = this.kinds.pop()!;
    this.stale[this.items.length >> GROUP_BITS] = 1;
    this.stale[at >> GROUP_BITS] = 1;
    if (last !== inst) {
      this.items[at] = last;
      this.kinds[at] = kind;
      last.at = at;
      this.slots[at] = last.slot;
      this.flags[at] = this.flags[this.items.length]!;
      this.views[at] = this.views[this.items.length]!;
    }
    inst.at = -1;
  }

  /** 实例的 visible / castShadow / views 变了，或者开始 / 停止淡出、登记了剪影 */
  mark(inst: Instance): void {
    if (inst.at < 0) return;
    this.flags[inst.at] = (inst.visible ? SEEN : 0) | (inst.castShadow ? CASTS : 0) | (inst.plain ? PLAIN : 0);
    this.views[inst.at] = inst.views;
    this.stale[inst.at >> GROUP_BITS] = 1;
  }

  /** 第 at 位的实例动了（包围球变了） */
  moved(at: number): void {
    if (at >= 0) this.stale[at >> GROUP_BITS] = 1;
  }

  /** 剔除之前：变过的组重算大球。spheres 按槽位存（xyz、半径） */
  refresh(spheres: Float32Array): void {
    const n = this.items.length, { slots, flags, views, kinds, bounds, groupFlags, alike, sizes, stale } = this;
    for (let g = 0, groups = (n + (1 << GROUP_BITS) - 1) >> GROUP_BITS; g < groups; g++) {
      if (stale[g] === 0) continue;
      stale[g] = 0;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, all = 0, small = Infinity, large = 0;
      const from = g << GROUP_BITS, to = Math.min(n, from + (1 << GROUP_BITS));
      const f0 = flags[from]!, v0 = views[from]!, k0 = kinds[from]!;
      let same = to - from === 1 << GROUP_BITS && (f0 & SEEN) !== 0 && (f0 & PLAIN) !== 0;
      for (let at = from; at < to; at++) {
        const f = flags[at]!;
        if (same && (f !== f0 || views[at] !== v0 || kinds[at] !== k0)) same = false;
        if ((f & SEEN) === 0) continue;
        all |= f;
        const q = slots[at]! * 4, x = spheres[q]!, y = spheres[q + 1]!, z = spheres[q + 2]!, r = spheres[q + 3]!;
        if (r < small) small = r;
        if (r > large) large = r;
        if (x - r < x0) x0 = x - r;
        if (y - r < y0) y0 = y - r;
        if (z - r < z0) z0 = z - r;
        if (x + r > x1) x1 = x + r;
        if (y + r > y1) y1 = y + r;
        if (z + r > z1) z1 = z + r;
      }
      groupFlags[g] = all;
      alike[g] = same ? 1 : 0;
      sizes[g * 2] = small;
      sizes[g * 2 + 1] = large;
      const b = g * 4;
      bounds[b] = (x0 + x1) / 2;
      bounds[b + 1] = (y0 + y1) / 2;
      bounds[b + 2] = (z0 + z1) / 2;
      // 从盒子的中心到角：里面每个球都在盒子里，一定包得住；留一点余量给单精度
      bounds[b + 3] = all === 0 ? -1 : Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 * 1.0001 + 0.01;
    }
  }
}
