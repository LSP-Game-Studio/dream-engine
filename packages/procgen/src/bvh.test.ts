// AO 用的三角形 BVH：最近命中距离和逐个三角形硬算的一样（遍历的次序、剪枝都不该改变结果）；空的、退化的输入不出错。
import { describe, expect, it } from 'vitest';
import { Bvh } from './bvh';

/** 固定种子的伪随机 */
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return ((s >>> 8) & 0xffffff) / 0x1000000;
  };
}

/** 一堆随机的小三角形（挤在 [-3, 3]³ 里，有重叠、有共面） */
function soup(n: number, seed: number): Float32Array {
  const r = rng(seed);
  const p = new Float32Array(n * 9);
  for (let t = 0; t < n; t++) {
    const cx = r() * 6 - 3;
    const cy = r() * 6 - 3;
    const cz = r() * 6 - 3;
    for (let k = 0; k < 3; k++) {
      p[t * 9 + k * 3] = cx + (r() - 0.5) * 0.9;
      p[t * 9 + k * 3 + 1] = cy + (r() - 0.5) * 0.9;
      p[t * 9 + k * 3 + 2] = cz + (r() - 0.5) * 0.9;
    }
  }
  return p;
}

/** 逐个三角形硬算（和 Bvh.raycast 里同一个 Möller–Trumbore，同样的容差） */
function brute(p: Float32Array, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number): number {
  let best = tMax;
  let hit = false;
  const tr = Float64Array.from(p);
  for (let t = 0; t < tr.length; t += 9) {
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
  return hit ? best : Infinity;
}

describe('AO 的三角形 BVH', () => {
  it('最近命中距离和逐个三角形硬算的逐位相同：随机的三角形堆、随机的射线（长的、短的、轴向的、从里面打出去的）', () => {
    const p = soup(900, 7);
    const bvh = new Bvh(p);
    const r = rng(99);
    let hits = 0;
    for (let i = 0; i < 4000; i++) {
      const ox = r() * 8 - 4;
      const oy = r() * 8 - 4;
      const oz = r() * 8 - 4;
      let dx = r() * 2 - 1;
      let dy = r() * 2 - 1;
      let dz = r() * 2 - 1;
      // 每十条有一条贴着轴走（方向的一个分量是 0：包围盒的平板测试要撑得住）
      if (i % 10 === 0) dx = 0;
      if (i % 30 === 0) dy = 0;
      if (dx === 0 && dy === 0 && dz === 0) dz = 1;
      const tMax = i % 3 === 0 ? 0.6 : i % 3 === 1 ? 3 : 50;
      const want = brute(p, ox, oy, oz, dx, dy, dz, tMax);
      const got = bvh.raycast(ox, oy, oz, dx, dy, dz, tMax);
      expect(got).toBe(want);
      if (got !== Infinity) hits++;
    }
    // 这组输入真的在考它：命中、没命中的都不少
    expect(hits).toBeGreaterThan(400);
    expect(hits).toBeLessThan(3600);
  });

  it('带索引的网格和摊平的一样', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
    const indices = new Uint32Array([0, 1, 2, 2, 1, 3]);
    const a = new Bvh(positions, indices);
    expect(a.raycast(0.25, 0.25, 1, 0, 0, -1, 5)).toBeCloseTo(1, 12);
    expect(a.raycast(0.9, 0.9, -2, 0, 0, 1, 5)).toBeCloseTo(2, 12);
    // 双面都算；够不着的、打偏的是 Infinity
    expect(a.raycast(0.25, 0.25, 1, 0, 0, -1, 0.5)).toBe(Infinity);
    expect(a.raycast(3, 3, 1, 0, 0, -1, 5)).toBe(Infinity);
  });

  it('空的网格：没有命中；连着查很多次不出错（遍历的栈是共用的）', () => {
    const empty = new Bvh(new Float32Array(0));
    expect(empty.raycast(0, 0, 0, 0, 1, 0, 10)).toBe(Infinity);
    const p = soup(60, 3);
    const a = new Bvh(p);
    const b = new Bvh(soup(60, 4));
    for (let i = 0; i < 200; i++) {
      // 两棵树交替查：共用的栈不串
      expect(a.raycast(-4, i * 0.03 - 3, 0.1, 1, 0, 0, 20)).toBe(brute(p, -4, i * 0.03 - 3, 0.1, 1, 0, 0, 20));
      b.raycast(0, 0, -5, 0, 0, 1, 20);
    }
  });

  it('开销：一万个三角形、二十万条短射线（一件营地建筑的 AO）在一秒以内', () => {
    const p = soup(10000, 21);
    const bvh = new Bvh(p);
    const r = rng(5);
    const t0 = performance.now();
    let acc = 0;
    for (let i = 0; i < 200000; i++) {
      const t = bvh.raycast(r() * 6 - 3, r() * 6 - 3, r() * 6 - 3, r() - 0.5, r() - 0.5, r() - 0.5, 0.6);
      if (t !== Infinity) acc++;
    }
    const ms = performance.now() - t0;
    expect(acc).toBeGreaterThan(0);
    expect(ms).toBeLessThan(1000);
  });
});
