import { describe, expect, it } from 'vitest';
import { Bvh } from './bvh';
import { palette, srgbToLinear, tone } from './color';
import { Geo } from './geo';
import { buildMesh, buildModel, triangleCount } from './mesh';
import { box, cyl, lathe, log, ngon, rock, sweep, thatchBand, tileRoof } from './prims';
import type { Rng as RandomSource } from './rng';
import { validateMesh, validateModel } from './validate';

/**
 * 测试用的种子随机源（mulberry32）。原来用内核的 Rng；工具箱不依赖内核，这里的断言只看"同种子同结果、不同种子不同、形体合法"，
 * 不看具体数值，换一个算法不影响
 */
class Rng implements RandomSource {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  u32(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  range(min: number, max: number): number {
    return min + (max - min) * (this.u32() / 4294967296);
  }
  int(min: number, max: number): number {
    return min + Math.floor((this.u32() / 4294967296) * (max - min + 1));
  }
  chance(p: number): boolean {
    return this.u32() / 4294967296 < p;
  }
}

const grey: [number, number, number] = [0.5, 0.5, 0.5];

describe('色板', () => {
  it('8 色板按 sRGB → 线性换算', () => {
    // 朱砂 #C3272B
    const c = srgbToLinear([0xc3 / 255, 0x27 / 255, 0x2b / 255]);
    expect(palette.cinnabar[0]).toBeCloseTo(c[0], 6);
    expect(palette.cinnabar[0]).toBeCloseTo(0.5457, 3);
    expect(palette.cinnabar[1]).toBeCloseTo(0.0203, 3);
  });

  it('派生色都在 0..1 内，木石土这类大面积色饱和度低', () => {
    for (const [name, c] of Object.entries(tone)) {
      for (const v of c) expect(v, name).toBeGreaterThanOrEqual(0);
      for (const v of c) expect(v, name).toBeLessThanOrEqual(1);
    }
    const sat = (c: readonly number[]): number => (Math.max(...c) - Math.min(...c)) / Math.max(...c);
    for (const name of ['wood', 'woodDark', 'stone', 'stoneLight', 'earth', 'cloth'] as const) {
      expect(sat(tone[name]), name).toBeLessThan(0.75);
    }
  });
});

describe('基础形体', () => {
  it('倒角盒是封闭流形，绕序一致', () => {
    const mesh = buildMesh(box([1, 2, 3], { col: grey, bevel: 0.1 }), 'box');
    expect(validateMesh(mesh, { closed: true })).toEqual([]);
    expect(mesh.indices.length / 3).toBe(6 * 2 + 12 * 2 + 8);
    expect(mesh.bounds.min).toEqual([-0.5, -1, -1.5]);
    expect(mesh.bounds.max).toEqual([0.5, 1, 1.5]);
  });

  it('不倒角的盒是 12 个三角形', () => {
    const mesh = buildMesh(box([1, 1, 1], { col: grey }), 'box');
    expect(validateMesh(mesh, { closed: true })).toEqual([]);
    expect(mesh.indices.length / 3).toBe(12);
  });

  it('圆柱、圆锥、车削、挤出都是封闭流形', () => {
    const shapes: [string, Geo][] = [
      ['cyl', cyl({ r0: 0.5, h: 1, col: grey, capBottom: true, capTop: true })],
      ['cone', cyl({ r0: 0.5, r1: 0, h: 1, col: grey, capBottom: true })],
      ['lathe', lathe([[0.2, 0], [0.5, 0.5], [0.3, 1]], 8, { col: grey, capBottom: true, capTop: true })],
      ['sweep', sweep(ngon(0.1, 6), [[0, 0, 0], [0, 1, 0], [0.5, 2, 0], [1.5, 2.5, 0.5]], { col: grey, caps: true })],
      ['log', log(new Rng(3), { len: 3, r0: 0.2, tip: 0.5, capBottom: true, bend: 0.05 })],
      ['logFlat', log(new Rng(4), { len: 2, r0: 0.2, capBottom: true })],
    ];
    for (const [name, geo] of shapes) {
      const mesh = buildMesh(geo, name);
      expect(validateMesh(mesh, { closed: true }), name).toEqual([]);
    }
  });

  it('平滑着色的圆柱侧面法线沿径向，平面着色的沿面法线', () => {
    const smooth = buildMesh(cyl({ r0: 1, h: 1, sides: 12, col: grey, smooth: true, capTop: false }), 's');
    for (let i = 0; i < smooth.positions.length / 3; i++) {
      const x = smooth.positions[i * 3]!;
      const z = smooth.positions[i * 3 + 2]!;
      expect(smooth.normals[i * 3]! * x + smooth.normals[i * 3 + 2]! * z).toBeGreaterThan(0.99);
    }
    const flat = buildMesh(cyl({ r0: 1, h: 1, sides: 12, col: grey, capTop: false }), 'f');
    // 平面着色：每个面 4 个独立顶点
    expect(flat.positions.length / 3).toBe(12 * 4);
  });

  it('石头：封闭、平面着色、同种子同结果、不同种子不同', () => {
    const make = (seed: number) => buildMesh(rock(new Rng(seed), { size: [1, 0.8, 0.9], col: grey }), 'rock');
    const a = make(7);
    const b = make(7);
    const c = make(8);
    expect(validateMesh(a)).toEqual([]);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(Array.from(a.ao!)).toEqual(Array.from(b.ao!));
    expect(Array.from(a.positions)).not.toEqual(Array.from(c.positions));
    // 压平的底面
    expect(a.bounds.min[1]).toBeCloseTo(-0.55 * 0.8, 5);
  });

  it('曲面瓦顶和茅草带通过校验', () => {
    const roof = buildMesh(tileRoof(new Rng(1), { length: 5, depth: 1, rise: 0.8, col: grey }), 'roof');
    expect(validateMesh(roof)).toEqual([]);
    expect(roof.bounds.max[1]).toBeGreaterThan(0.8);
    const band = thatchBand(
      new Rng(2),
      [[-1, 1, 0], [0, 1, 0], [1, 1, 0]],
      [[-1, 0, 1], [0, 0, 1], [1, 0, 1]],
      { col: grey, open: true },
    );
    expect(validateMesh(buildMesh(band, 'thatch'))).toEqual([]);
  });
});

describe('网格收尾', () => {
  it('描边法线跨硬边平均：盒子同一个角上的三个顶点共用一条对角方向的法线', () => {
    const mesh = buildMesh(box([2, 2, 2], { col: grey }), 'box');
    const n = mesh.positions.length / 3;
    expect(n).toBe(24);
    for (let i = 0; i < n; i++) {
      const p = [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
      const o = [mesh.outlineNormals![i * 3]!, mesh.outlineNormals![i * 3 + 1]!, mesh.outlineNormals![i * 3 + 2]!];
      const k = 1 / Math.sqrt(3);
      for (let a = 0; a < 3; a++) expect(o[a]).toBeCloseTo(Math.sign(p[a]!) * k, 4);
    }
  });

  it('正反两层的薄片：描边法线退回着色法线，不是零向量', () => {
    const g = new Geo();
    g.quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], grey);
    g.quad([0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0], grey);
    const mesh = buildMesh(g, 'sheet');
    expect(validateMesh(mesh)).toEqual([]);
    for (let i = 0; i < mesh.positions.length / 3; i++) {
      expect(Math.abs(mesh.outlineNormals![i * 3 + 2]!)).toBeCloseTo(1, 5);
    }
  });

  it('退化三角形被丢弃，镜像变换自动翻转绕序', () => {
    const g = new Geo();
    g.tri([0, 0, 0], [1, 0, 0], [1, 0, 0], grey);
    g.tri([0, 0, 0], [1, 0, 0], [0, 1, 0], grey);
    const mesh = buildMesh(g, 't');
    expect(mesh.indices.length).toBe(3);
    const mirrored = buildMesh(box([1, 1, 1], { col: grey, bevel: 0.1 }).scale(-1, 1, 1), 'm');
    expect(validateMesh(mirrored, { closed: true })).toEqual([]);
    // 法线仍然朝外
    for (let i = 0; i < mirrored.positions.length / 3; i++) {
      const d =
        mirrored.positions[i * 3]! * mirrored.normals[i * 3]! +
        mirrored.positions[i * 3 + 1]! * mirrored.normals[i * 3 + 1]! +
        mirrored.positions[i * 3 + 2]! * mirrored.normals[i * 3 + 2]!;
      expect(d).toBeGreaterThan(0);
    }
  });

  it('位置、法线、颜色都相同的角被焊成一个顶点', () => {
    const g = new Geo();
    g.quad([0, 0, 0], [1, 0, 0], [1, 0, -1], [0, 0, -1], grey);
    const mesh = buildMesh(g, 'q');
    expect(mesh.positions.length / 3).toBe(4);
    expect(mesh.indices.length).toBe(6);
    expect(mesh.uvs!.length).toBe(8);
  });

  it('BVH 射线求交', () => {
    const mesh = buildMesh(box([2, 2, 2], { col: grey }), 'box', { ao: false });
    const bvh = new Bvh(mesh.positions, mesh.indices);
    expect(bvh.raycast(0, 5, 0, 0, -1, 0, 100)).toBeCloseTo(4, 6);
    expect(bvh.raycast(0, 5, 0, 0, -1, 0, 3)).toBe(Infinity);
    expect(bvh.raycast(3, 5, 0, 0, -1, 0, 100)).toBe(Infinity);
    expect(bvh.raycast(0, 0, 0, 1, 0, 0, 100)).toBeCloseTo(1, 6);
  });

  it('AO：盒子贴地的一圈比顶面暗；没有地面时侧面不被遮', () => {
    const geo = box([1, 1, 1], { col: grey, base: true });
    const onGround = buildMesh(geo, 'a', { ao: { ground: 0 } });
    let topMin = 1;
    let bottomSideMax = 0;
    for (let i = 0; i < onGround.positions.length / 3; i++) {
      const y = onGround.positions[i * 3 + 1]!;
      const ny = onGround.normals[i * 3 + 1]!;
      if (ny > 0.9) topMin = Math.min(topMin, onGround.ao![i]!);
      if (Math.abs(ny) < 0.1 && y < 0.01) bottomSideMax = Math.max(bottomSideMax, onGround.ao![i]!);
    }
    expect(topMin).toBe(1);
    expect(bottomSideMax).toBeLessThan(0.75);
    const floating = buildMesh(geo, 'b', { ao: { ground: null } });
    for (let i = 0; i < floating.positions.length / 3; i++) expect(floating.ao![i]).toBe(1);
  });

  it('多部件模型：屋顶被楼身遮，楼身不被屋顶遮', () => {
    const body = box([1, 1, 1], { col: grey, base: true });
    const roof = box([2, 0.1, 2], { col: grey, base: true }).translate(0, 1.05, 0);
    const model = buildModel('m', [
      { name: 'body', geo: body },
      { name: 'roof', geo: roof, occludedByOthers: true },
    ]);
    expect(validateModel(model)).toEqual([]);
    expect(triangleCount(model)).toBe(24);
    const b = model.meshes[0]!;
    const r = model.meshes[1]!;
    for (let i = 0; i < b.positions.length / 3; i++) {
      if (b.normals[i * 3 + 1]! > 0.9) expect(b.ao![i]).toBe(1);
    }
    let underMin = 1;
    for (let i = 0; i < r.positions.length / 3; i++) {
      if (r.normals[i * 3 + 1]! < -0.9) underMin = Math.min(underMin, r.ao![i]!);
    }
    expect(underMin).toBeLessThan(1);
  });

  it('校验能抓到 NaN 和反绕序', () => {
    const mesh = buildMesh(box([1, 1, 1], { col: grey }), 'box');
    const broken = { ...mesh, positions: mesh.positions.slice() };
    broken.positions[0] = NaN;
    expect(validateMesh(broken).length).toBeGreaterThan(0);
    const flipped = { ...mesh, indices: mesh.indices.slice() };
    const t = flipped.indices[1]!;
    flipped.indices[1] = flipped.indices[2]!;
    flipped.indices[2] = t;
    expect(validateMesh(flipped).some((p) => p.includes('绕序'))).toBe(true);
  });
});
