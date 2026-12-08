// 小型三角形 BVH，只给 AO 烘焙用：问"这条射线在 tMax 以内有没有撞到东西、多远"。
// 中位数划分，叶子最多 4 个三角形，节点存在平铺数组里。

const LEAF_SIZE = 4;

export class Bvh {
  /** 每三角 9 个数 */
  private readonly tris: Float64Array;
  /** 每节点 6 个数：min xyz, max xyz */
  private readonly boxes: number[] = [];
  /** 每节点 2 个数：内部节点 = (左子, 右子)；叶子 = (-(起点+1), 个数) */
  private readonly links: number[] = [];
  /** 叶子引用的三角形下标（已重排） */
  private readonly order: Uint32Array;

  constructor(positions: ArrayLike<number>, indices?: ArrayLike<number>) {
    const triCount = indices ? indices.length / 3 : positions.length / 9;
    this.tris = new Float64Array(triCount * 9);
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) {
        const vi = indices ? indices[t * 3 + k]! * 3 : t * 9 + k * 3;
        this.tris[t * 9 + k * 3] = positions[vi]!;
        this.tris[t * 9 + k * 3 + 1] = positions[vi + 1]!;
        this.tris[t * 9 + k * 3 + 2] = positions[vi + 2]!;
      }
    }
    this.order = new Uint32Array(triCount);
    for (let i = 0; i < triCount; i++) this.order[i] = i;
    const centroids = new Float64Array(triCount * 3);
    for (let t = 0; t < triCount; t++) {
      for (let a = 0; a < 3; a++) {
        centroids[t * 3 + a] = (this.tris[t * 9 + a]! + this.tris[t * 9 + 3 + a]! + this.tris[t * 9 + 6 + a]!) / 3;
      }
    }
    if (triCount > 0) this.build(0, triCount, centroids);
  }

  private build(start: number, end: number, centroids: Float64Array): number {
    const node = this.links.length / 2;
    this.links.push(0, 0);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const cmin = [Infinity, Infinity, Infinity];
    const cmax = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const t = this.order[i]!;
      for (let k = 0; k < 9; k++) {
        const v = this.tris[t * 9 + k]!;
        const a = k % 3;
        if (v < min[a]!) min[a] = v;
        if (v > max[a]!) max[a] = v;
      }
      for (let a = 0; a < 3; a++) {
        const c = centroids[t * 3 + a]!;
        if (c < cmin[a]!) cmin[a] = c;
        if (c > cmax[a]!) cmax[a] = c;
      }
    }
    this.boxes.push(min[0]!, min[1]!, min[2]!, max[0]!, max[1]!, max[2]!);
    const count = end - start;
    let axis = 0;
    if (cmax[1]! - cmin[1]! > cmax[axis]! - cmin[axis]!) axis = 1;
    if (cmax[2]! - cmin[2]! > cmax[axis]! - cmin[axis]!) axis = 2;
    if (count <= LEAF_SIZE || cmax[axis]! - cmin[axis]! < 1e-9) {
      this.links[node * 2] = -(start + 1);
      this.links[node * 2 + 1] = count;
      return node;
    }
    // 按重心在最长轴上的位置排序后对半分。排序带下标做决胜，保证确定性
    const slice = Array.from(this.order.subarray(start, end));
    slice.sort((a, b) => centroids[a * 3 + axis]! - centroids[b * 3 + axis]! || a - b);
    this.order.set(slice, start);
    const mid = start + (count >> 1);
    const left = this.build(start, mid, centroids);
    const right = this.build(mid, end, centroids);
    this.links[node * 2] = left;
    this.links[node * 2 + 1] = right;
    return node;
  }

  /**
   * 射线求最近命中距离；tMax 以内没有命中返回 Infinity。双面都算命中。
   * 方向不要求归一，返回的 t 以方向长度为单位。
   */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number): number {
    if (this.links.length === 0) return Infinity;
    const ix = 1 / (Math.abs(dx) > 1e-12 ? dx : 1e-12);
    const iy = 1 / (Math.abs(dy) > 1e-12 ? dy : 1e-12);
    const iz = 1 / (Math.abs(dz) > 1e-12 ? dz : 1e-12);
    let best = tMax;
    let hit = false;
    const stack: number[] = [0];
    const b = this.boxes;
    const tr = this.tris;
    while (stack.length > 0) {
      const node = stack.pop()!;
      const o = node * 6;
      let t0 = (b[o]! - ox) * ix;
      let t1 = (b[o + 3]! - ox) * ix;
      let tmin = Math.min(t0, t1);
      let tmax = Math.max(t0, t1);
      t0 = (b[o + 1]! - oy) * iy;
      t1 = (b[o + 4]! - oy) * iy;
      tmin = Math.max(tmin, Math.min(t0, t1));
      tmax = Math.min(tmax, Math.max(t0, t1));
      t0 = (b[o + 2]! - oz) * iz;
      t1 = (b[o + 5]! - oz) * iz;
      tmin = Math.max(tmin, Math.min(t0, t1));
      tmax = Math.min(tmax, Math.max(t0, t1));
      if (tmax < Math.max(tmin, 0) || tmin > best) continue;
      const l = this.links[node * 2]!;
      const r = this.links[node * 2 + 1]!;
      if (l >= 0) {
        stack.push(l, r);
        continue;
      }
      const start = -l - 1;
      for (let i = start; i < start + r; i++) {
        const t = this.order[i]! * 9;
        // Möller–Trumbore
        const e1x = tr[t + 3]! - tr[t]!;
        const e1y = tr[t + 4]! - tr[t + 1]!;
        const e1z = tr[t + 5]! - tr[t + 2]!;
        const e2x = tr[t + 6]! - tr[t]!;
        const e2y = tr[t + 7]! - tr[t + 1]!;
        const e2z = tr[t + 8]! - tr[t + 2]!;
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-14) continue;
        const inv = 1 / det;
        const sx = ox - tr[t]!;
        const sy = oy - tr[t + 1]!;
        const sz = oz - tr[t + 2]!;
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (tt > 1e-6 && tt < best) {
          best = tt;
          hit = true;
        }
      }
    }
    return hit ? best : Infinity;
  }
}
