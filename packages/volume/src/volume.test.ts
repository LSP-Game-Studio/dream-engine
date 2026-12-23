import { describe, expect, it } from 'vitest';
import { ChunkTree, type Chunk, type Field, type V3, makeNoise3, march, meshField, pushOut } from './index';

const ball = (r: number, cx = 0, cy = 0, cz = 0): Field => ({ at: (x, y, z) => Math.hypot(x - cx, y - cy, z - cz) - r });

describe('场 → 网格', () => {
  it('球：封口、朝外、体积差不多', () => {
    const g = meshField(ball(10), { origin: [-16, -16, -16], cell: 1, n: 32 })!;
    const edges = new Map<string, number>();
    let vol = 0;
    for (let i = 0; i < g.indices.length; i += 3) {
      const t = [g.indices[i]!, g.indices[i + 1]!, g.indices[i + 2]!];
      const p = t.map((v) => [...g.positions.subarray(v * 3, v * 3 + 3)]) as V3[];
      const [a, b, c] = p as [V3, V3, V3];
      vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      for (let e = 0; e < 3; e++) {
        const u = t[e]!, v = t[(e + 1) % 3]!, k = u < v ? `${u},${v}` : `${v},${u}`;
        edges.set(k, (edges.get(k) ?? 0) + 1);
      }
    }
    expect([...edges.values()].every((n) => n === 2)).toBe(true);
    expect(vol / ((4 / 3) * Math.PI * 1000)).toBeGreaterThan(0.94);
    expect(vol / ((4 / 3) * Math.PI * 1000)).toBeLessThan(1.02);
  });
  it('两块同精度的邻居拼起来没有缝', () => {
    const edges = new Map<string, number>();
    for (const x of [-16, 0]) for (const y of [-16, 0]) for (const z of [-16, 0]) {
      const g = meshField(ball(9.3, 0.4, 0.2, -0.3), { origin: [x, y, z], cell: 1, n: 16, skirt: 0 });
      if (!g) continue;
      const name = (v: number): string => [0, 1, 2].map((a) => g.positions[v * 3 + a]!.toFixed(4)).join(' ');
      for (let i = 0; i < g.indices.length; i += 3) for (let e = 0; e < 3; e++) {
        const u = name(g.indices[i + e]!), v = name(g.indices[i + ((e + 1) % 3)]!), k = u < v ? `${u}|${v}` : `${v}|${u}`;
        edges.set(k, (edges.get(k) ?? 0) + 1);
      }
    }
    expect(edges.size).toBeGreaterThan(500);
    expect([...edges.values()].filter((n) => n !== 2).length).toBe(0);
  });
  it('空的、实的都不出网格；跳过空块不改结果', () => {
    expect(meshField(ball(5, 100), { origin: [0, 0, 0], cell: 1, n: 16 })).toBeNull();
    expect(meshField(ball(100), { origin: [0, 0, 0], cell: 1, n: 16 })).toBeNull();
    const noise = makeNoise3(3), f = (x: number, y: number, z: number): number => y - 8 + 3 * noise(x / 7, y / 7, z / 7);
    const quick = meshField({ at: f, steep: 2 }, { origin: [0, 0, 0], cell: 1, n: 24 })!, slow = meshField({ at: f, steep: 1000 }, { origin: [0, 0, 0], cell: 1, n: 24 })!;
    expect(quick.indices).toEqual(slow.indices);
    expect(quick.positions).toEqual(slow.positions);
  });
  it('按料分段，段连着、合起来是全部', () => {
    const g = meshField(ball(10), { origin: [-16, -16, -16], cell: 1, n: 32, paint: (_x, y, _z, _a, _b, _c, out) => { out.material = y > 0 ? 1 : 0; } })!;
    expect(g.runs.map((r) => r.material)).toEqual([0, 1]);
    expect(g.runs[1]!.start).toBe(g.runs[0]!.count);
    expect(g.runs[0]!.count + g.runs[1]!.count).toBe(g.indices.length);
  });
});

describe('碰撞', () => {
  it('球被挤到表面外头；洞顶往下挤', () => {
    const p: V3 = [9, 0, 0];
    expect(pushOut(ball(10), p, 1)).not.toBeNull();
    expect(Math.hypot(...p)).toBeCloseTo(11, 1);
    const cave: Field = { at: (x, y, z) => 10 - Math.hypot(x, y, z) }, q: V3 = [0, 9.5, 0];
    const n = pushOut(cave, q, 1)!;
    expect(n[1]).toBeLessThan(-0.9);
    expect(q[1]).toBeCloseTo(9, 1);
    expect(pushOut(ball(10), [20, 0, 0], 1)).toBeNull();
  });
  it('沿线找表面', () => {
    expect(march(ball(10), [30, 0, 0], [-1, 0, 0], 100)).toBeCloseTo(20, 1);
    expect(march(ball(10), [30, 0, 0], [1, 0, 0], 100)).toBeNull();
    expect(march(ball(10), [0, 0, 0], [1, 0, 0], 100)).toBe(0);
  });
});

describe('远近换精度', () => {
  const run = (tree: ChunkTree<string>, eye: V3): void => {
    for (let i = 0; i < 400; i++) {
      tree.update(eye);
      const jobs = tree.next(64);
      if (!jobs.length) return;
      for (const c of jobs) tree.done(c, c.key);
    }
  };
  /** 该画的块两两不重叠、合起来正好铺满 */
  const volume = (tree: ChunkTree<string>): number => [...tree.shown].reduce((s, c) => s + c.size ** 3, 0);
  it('近处细、远处粗，铺满整个世界不重叠', () => {
    const tree = new ChunkTree<string>({ min: [-1024, 0, -1024], count: [2, 1, 2], size: 1024, levels: 5 });
    run(tree, [10, 10, 10]);
    expect(tree.settled).toBe(true);
    expect(volume(tree)).toBe(4 * 1024 ** 3);
    const sizes = [...tree.shown].map((c) => c.size);
    expect(Math.min(...sizes)).toBe(64);
    expect(Math.max(...sizes)).toBeGreaterThan(200);
  });
  it('小块没做齐之前一直画着大的；走远了丢掉用不着的', () => {
    const dropped: Chunk<string>[] = [];
    const tree = new ChunkTree<string>({ min: [0, 0, 0], count: [4, 1, 1], size: 1024, levels: 4, keep: 3, drop: (c) => dropped.push(c) });
    run(tree, [3500, 10, 10]);
    const full = 4 * 1024 ** 3;
    expect(volume(tree)).toBe(full);
    for (let i = 0; i < 60; i++) {
      tree.update([10, 10, 10]);
      expect(volume(tree)).toBe(full);
      const [c] = tree.next(1);
      if (c) tree.done(c, c.key);
    }
    run(tree, [10, 10, 10]);
    for (let i = 0; i < 10; i++) tree.update([10, 10, 10]);
    expect(dropped.length).toBeGreaterThan(50);
  });
});

describe('掺着的料', () => {
  it('交界上的三角形两种料各出一份，两段首尾相接；离交界远的只出一份', () => {
    const flat: Field = { at: (_x, y) => y - 4.3 }, cell = 1, n = 8;
    const g = meshField(flat, { origin: [0, 0, 0], cell, n, skirt: 0, paint: (x, _y, _z, _a, _b, _c, out) => {
      const k = Math.min(1, Math.max(0, (x - 3) / 2));
      out.material = k > 0.5 ? 1 : 0;
      out.also.material = k > 0.5 ? 0 : 1;
      out.also.share = k > 0.5 ? 1 - k : k;
      out.also.r = 0.25;
    } })!, plain = meshField(flat, { origin: [0, 0, 0], cell, n, skirt: 0 })!;
    expect(plain.uvs).toBeUndefined();
    expect(g.runs.map((r) => r.material)).toEqual([0, 1]);
    expect(g.indices.length).toBeGreaterThan(plain.indices.length);
    expect(g.indices.length).toBeLessThan(plain.indices.length * 2);
    // 同一个位置：0 号料的段尾 = 1 号料的段头
    const end = new Map<string, number>(), at = (v: number): string => [0, 1, 2].map((a) => g.positions[v * 3 + a]!.toFixed(3)).join();
    const [r0, r1] = g.runs as [(typeof g.runs)[0], (typeof g.runs)[0]];
    for (let i = r0.start; i < r0.start + r0.count; i++) if (g.uvs![g.indices[i]! * 2 + 1]! < 1.5) end.set(at(g.indices[i]!), g.uvs![g.indices[i]! * 2 + 1]!);
    let met = 0;
    for (let i = r1.start; i < r1.start + r1.count; i++) {
      const v = g.indices[i]!, e = end.get(at(v)), lo = g.uvs![v * 2]!;
      expect(g.uvs![v * 2 + 1]).toBe(2);
      if (e !== undefined && lo > 0) {
        expect(lo).toBeCloseTo(e, 5);
        met++;
      }
    }
    expect(met).toBeGreaterThan(0);
  });
});
