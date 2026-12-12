// 静态道具后处理的单测：减面到预算、细东西减没了会加面、重排不改三角形的集合、贴图按预算收拾（尺寸、扩边、常数的换成材质上的数）
import type { MeshData, ModelData } from '@dream/format';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { channelStats, fitTextures, processProp, reduceStatic } from './prop';
import { reorderMesh, reorderModel, transformRatio } from './reorder';

/** 一个经纬球，半径 r；沿经线有一条 UV 接缝（那一列顶点有两份）。segs × rings 格 */
function sphere(r = 0.5, segs = 48, rings = 32): MeshData {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= rings; j++)
    for (let i = 0; i <= segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const ph = (j / rings) * Math.PI;
      const x = Math.sin(ph) * Math.cos(th), y = Math.cos(ph), z = Math.sin(ph) * Math.sin(th);
      pos.push(x * r, y * r + r, z * r);
      nor.push(x, y, z);
      uv.push(0.05 + (i / segs) * 0.9, 0.05 + (j / rings) * 0.9);
    }
  for (let j = 0; j < rings; j++)
    for (let i = 0; i < segs; i++) {
      const a = j * (segs + 1) + i;
      if (j > 0) idx.push(a, a + 1, a + segs + 1);
      if (j < rings - 1) idx.push(a + 1, a + segs + 2, a + segs + 1);
    }
  const positions = new Float32Array(pos);
  return {
    name: 'ball',
    positions,
    normals: new Float32Array(nor),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(idx),
    submeshes: [{ start: 0, count: idx.length, material: 0 }],
    bounds: { min: [-r, 0, -r], max: [r, 2 * r, r] },
  };
}

/** 一根细长的杆（八棱柱，长 2 米，粗 3 厘米）：减狠了就没了 */
function rod(): MeshData {
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const sides = 8, segs = 40;
  for (let s = 0; s <= segs; s++)
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(Math.cos(a) * 0.015, (s / segs) * 2, Math.sin(a) * 0.015);
      nor.push(Math.cos(a), 0, Math.sin(a));
    }
  for (let s = 0; s < segs; s++)
    for (let k = 0; k < sides; k++) {
      const a = s * sides + k, b = s * sides + ((k + 1) % sides);
      idx.push(a, b + sides, b, a, a + sides, b + sides);
    }
  return { name: 'rod', positions: new Float32Array(pos), normals: new Float32Array(nor), indices: new Uint32Array(idx), submeshes: [{ start: 0, count: idx.length, material: 0 }], bounds: { min: [-0.015, 0, -0.015], max: [0.015, 2, 0.015] } };
}

const triKey = (m: MeshData): string[] => {
  const keys: string[] = [];
  const p = (v: number): string => `${m.positions[v * 3]!.toFixed(5)},${m.positions[v * 3 + 1]!.toFixed(5)},${m.positions[v * 3 + 2]!.toFixed(5)}`;
  for (let f = 0; f < m.indices.length; f += 3) keys.push([p(m.indices[f]!), p(m.indices[f + 1]!), p(m.indices[f + 2]!)].sort().join('|'));
  return keys.sort();
};

async function png(width: number, height: number, fill: (x: number, y: number) => [number, number, number]): Promise<Uint8Array> {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = fill(x, y);
      data[(y * width + x) * 3] = r;
      data[(y * width + x) * 3 + 1] = g;
      data[(y * width + x) * 3 + 2] = b;
    }
  return new Uint8Array(await sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer());
}

describe('reduceStatic', () => {
  it('减到目标附近，包围盒不缩，顶点数跟着降，UV 还在 0–1 里', async () => {
    const m = sphere();
    const before = m.indices.length / 3;
    const { mesh, report } = await reduceStatic(m, 600);
    expect(report.before).toBe(before);
    expect(report.after).toBeLessThanOrEqual(660);
    expect(report.after).toBeGreaterThan(300);
    expect(mesh.positions.length / 3).toBeLessThan(m.positions.length / 3 / 2);
    for (let a = 0; a < 3; a++) expect(report.extent.after[a]!).toBeGreaterThan(report.extent.before[a]! * 0.9);
    for (const v of mesh.uvs!) expect(v >= 0 && v <= 1).toBe(true);
    expect(mesh.outlineNormals!.length).toBe(mesh.positions.length);
    // 法线是单位长度
    for (let i = 0; i < mesh.normals.length; i += 3) expect(Math.hypot(mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!)).toBeCloseTo(1, 3);
  });

  it('已经不多于目标：一个三角形都不少', async () => {
    const m = sphere(0.5, 12, 8);
    const { mesh, report } = await reduceStatic(m, 100000);
    expect(report.after).toBe(report.before);
    expect(mesh.indices.length).toBe(m.indices.length);
  });

  it('细长的杆减到几个三角形会缩：自动加面重减，长度留住', async () => {
    const { report } = await reduceStatic(rod(), 4);
    expect(report.extent.after[1]!).toBeGreaterThan(2 * 0.9);
    expect(report.after).toBeGreaterThanOrEqual(4);
  });

  it('确定：同样的输入两次出同样的网格', async () => {
    const a = await reduceStatic(sphere(), 500);
    const b = await reduceStatic(sphere(), 500);
    expect(Array.from(a.mesh.indices)).toEqual(Array.from(b.mesh.indices));
    expect(Array.from(a.mesh.positions)).toEqual(Array.from(b.mesh.positions));
  });
});

describe('reorderMesh', () => {
  it('三角形的集合不变、顶点一个不多一个不少，submesh 的分段不变', () => {
    const m = sphere(0.5, 24, 16);
    const half = Math.floor(m.indices.length / 6) * 3;
    m.submeshes = [
      { start: 0, count: half, material: 0 },
      { start: half, count: m.indices.length - half, material: 1 },
    ];
    const out = reorderMesh(m);
    expect(out.submeshes).toEqual(m.submeshes);
    // 用到的顶点一个不少（球的两极各有一个没人用的顶点，重排时丢掉）
    expect(out.positions.length / 3).toBe(new Set(m.indices).size);
    expect(triKey(out)).toEqual(triKey(m));
    // 每段里的三角形还是原来那一段的
    const first = (x: MeshData): string[] => triKey({ ...x, indices: x.indices.subarray(0, half) });
    expect(first(out)).toEqual(first(m));
    // 顶点按首次用到的先后：索引里第一次出现的新编号是递增的
    let next = 0;
    for (const v of out.indices) {
      expect(v).toBeLessThanOrEqual(next);
      if (v === next) next++;
    }
  });
});

describe('reorderModel', () => {
  it('蒙皮网格：权重和关节跟着顶点走', () => {
    const m = sphere(0.5, 16, 12);
    const n = m.positions.length / 3;
    // 每个顶点的关节号 = 它 y 坐标的档位，重排之后还得对得上
    m.joints = new Uint16Array(n * 4);
    m.weights = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      m.joints[v * 4] = Math.round(m.positions[v * 3 + 1]! * 10);
      m.weights[v * 4] = 1;
    }
    const out = reorderModel({ name: 'x', source: 'generated', meshes: [m], materials: [], textures: [], clips: [] }).meshes[0]!;
    for (let v = 0; v < out.positions.length / 3; v++) {
      expect(out.joints![v * 4]).toBe(Math.round(out.positions[v * 3 + 1]! * 10));
      expect(out.weights![v * 4]).toBe(1);
    }
    expect(triKey(out)).toEqual(triKey(m));
  });
});

describe('transformRatio', () => {
  it('打乱的三角形比排过的差得多；排一遍回到 1.3 以下', () => {
    const m = sphere(0.5, 64, 48);
    // 三角形按一个固定的乱序重新排（确定的：线性同余）
    const tris = m.indices.length / 3;
    const order = Array.from({ length: tris }, (_, i) => i);
    let seed = 12345;
    for (let i = tris - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const j = seed % (i + 1);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const shuffled = new Uint32Array(m.indices.length);
    order.forEach((t, k) => shuffled.set(m.indices.subarray(t * 3, t * 3 + 3), k * 3));
    const bad = transformRatio(shuffled);
    const good = transformRatio(reorderMesh({ ...m, indices: shuffled }).indices);
    expect(bad).toBeGreaterThan(2);
    expect(good).toBeLessThan(1.3);
  });
});

describe('fitTextures', () => {
  const model = async (orm: (x: number, y: number) => [number, number, number]): Promise<ModelData> => ({
    name: 'ball',
    source: 'generated',
    meshes: [sphere()],
    materials: [{ name: 'stone', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: false, texture: 0, ormTexture: 1, roughness: 1, metallic: 1 }],
    textures: [
      // 岛（0.05–0.95，烘的时候多画出去一两个像素）里是灰的，岛外是纯红：扩边之后岛外靠近岛的地方应该变灰
      { name: 'base', mimeType: 'image/png', srgb: true, bytes: await png(512, 512, (x, y) => (x >= 22 && x < 490 && y >= 22 && y < 490 ? [128, 128, 128] : [255, 0, 0])) },
      { name: 'orm', mimeType: 'image/png', srgb: false, bytes: await png(512, 512, orm) },
    ],
    clips: [],
  });

  it('底色按上限缩、岛外扩边；近似常数的遮蔽粗糙金属贴图换成材质上的数', async () => {
    const m = await model(() => [200, 180, 10]);
    const { model: out, report } = await fitTextures(m, m.meshes[0]!, { maxTexture: 256, pad: 6 });
    expect(out.textures.length).toBe(1);
    const mat = out.materials[0]!;
    expect(mat.ormTexture).toBeUndefined();
    expect(mat.roughness).toBeCloseTo(180 / 255, 2);
    expect(mat.metallic).toBeCloseTo(10 / 255, 2);
    expect(mat.texture).toBe(0);
    const color = report.find((r) => r.role === 'color')!;
    expect(color.to).toEqual([256, 256]);
    expect(report.find((r) => r.role === 'orm')!.flattened).toBeDefined();
    const { data, info } = await sharp(Buffer.from(out.textures[0]!.bytes)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(256);
    // 岛的左边缘在 x ≈ 12：往外 3 个像素（x = 9）已经扩成灰的，往外 11 个像素（x = 1）还是红的
    const px = (x: number, y: number): number[] => [data[(y * 256 + x) * 3]!, data[(y * 256 + x) * 3 + 1]!, data[(y * 256 + x) * 3 + 2]!];
    expect(Math.abs(px(9, 128)[0]! - px(9, 128)[1]!)).toBeLessThan(30);
    expect(px(1, 128)[0]! - px(1, 128)[1]!).toBeGreaterThan(150);
  });

  it('有起伏的遮蔽粗糙金属贴图留着，尺寸是底色上限的一半', async () => {
    const m = await model((x) => [x % 256, 128, 0]);
    const { model: out, report } = await fitTextures(m, m.meshes[0]!, { maxTexture: 256 });
    expect(out.textures.length).toBe(2);
    expect(out.materials[0]!.ormTexture).toBe(1);
    expect(out.materials[0]!.roughness).toBe(1);
    expect(report.find((r) => r.role === 'orm')!.to).toEqual([128, 128]);
  });
});

describe('channelStats', () => {
  it('只数岛内的像素', () => {
    const data = new Uint8Array([10, 20, 30, 255, 250, 250, 250, 255]);
    const st = channelStats(data, new Uint8Array([1, 0]));
    expect(st.mean).toEqual([10, 20, 30]);
    expect(st.std).toEqual([0, 0, 0]);
  });
});

describe('processProp', () => {
  it('带骨架的模型不收', async () => {
    const m: ModelData = { name: 'x', source: 'generated', meshes: [sphere(0.5, 8, 6)], materials: [], textures: [], clips: [], skeleton: { joints: [] } as never };
    await expect(processProp(m)).rejects.toThrow(/骨架/);
  });

  it('减面：三角形数到预算；法线贴图缺省留着，normalMap: false 拿掉', async () => {
    const m: ModelData = {
      name: 'ball',
      source: 'generated',
      meshes: [sphere()],
      materials: [{ name: 'stone', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: false, normalTexture: 0 }],
      textures: [{ name: 'n', mimeType: 'image/png', srgb: false, bytes: await png(64, 64, () => [128, 128, 255]) }],
      clips: [],
    };
    const { model: out, report } = await processProp(m, { triangles: 500, normalMap: false });
    expect(report.triangles).toBeLessThanOrEqual(550);
    expect(out.materials[0]!.normalTexture).toBeUndefined();
    expect(out.textures.length).toBe(0);
    expect(out.meshes[0]!.indices.length / 3).toBe(report.triangles);
    const kept = await processProp(m, { triangles: 500 });
    expect(kept.model.materials[0]!.normalTexture).toBe(0);
    expect(kept.report.textures.find((t) => t.role === 'normal')!.to).toEqual([64, 64]);
    // 缺省是底色上限的一半
    const half = await processProp(m, { maxTexture: 64 });
    expect(half.report.textures.find((t) => t.role === 'normal')!.to).toEqual([32, 32]);
  });
});
