// 角色 LOD 的单测：meta.json 的 lod 字段、道具"活下来"的判定、加粗、一个小角色减面后骨架 / 材质 / 道具都在
import { buildHumanoid } from '@dream/anim';
import type { MeshData, ModelData } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { buildLod, lodPath, lodSpecs, parseLodSpec, splitPieces, survives, thicken } from './lod';

/** 一张 n × n 格的竖着的布（身体，带贴图材质）+ 一根细长的棍（道具，att_ 材质，绑在 hand_r 上） */
function tinyCharacter(n = 40): ModelData {
  const rig = buildHumanoid();
  const hand = rig.skeleton.joints.findIndex((j) => j.name === 'hand_r');
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      pos.push(i / n - 0.5, (j / n) * 1.7, Math.sin(i * 0.4) * 0.05);
      nor.push(0, 0, 1);
      uv.push(i / n, j / n);
      joints.push(1, 0, 0, 0);
      weights.push(1, 0, 0, 0);
    }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      idx.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  const bodyCount = idx.length;
  // 棍：八棱柱，长 1 米，粗 2 厘米，沿 x
  const base = pos.length / 3;
  const sides = 8;
  const segs = 12;
  for (let s = 0; s <= segs; s++)
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      pos.push(0.6 + s / segs, 1.2 + Math.cos(a) * 0.02, Math.sin(a) * 0.02);
      nor.push(0, Math.cos(a), Math.sin(a));
      uv.push(0, 0);
      joints.push(hand, 0, 0, 0);
      weights.push(1, 0, 0, 0);
    }
  for (let s = 0; s < segs; s++)
    for (let k = 0; k < sides; k++) {
      const a = base + s * sides + k;
      const b = base + s * sides + ((k + 1) % sides);
      idx.push(a, b, b + sides, a, b + sides, a + sides);
    }
  const mesh: MeshData = {
    name: 'tiny',
    positions: new Float32Array(pos),
    normals: new Float32Array(nor),
    uvs: new Float32Array(uv),
    joints: new Uint16Array(joints),
    weights: new Float32Array(weights),
    indices: new Uint32Array(idx),
    submeshes: [
      { start: 0, count: bodyCount, material: 0 },
      { start: bodyCount, count: idx.length - bodyCount, material: 1 },
    ],
    bounds: { min: [-0.5, 0, -0.05], max: [1.6, 1.7, 0.05] },
  };
  return {
    name: 'tiny',
    source: 'generated',
    meshes: [mesh],
    materials: [
      { name: 'Material_0', baseColor: [1, 1, 1, 1], texture: 0 },
      { name: 'att_toon', baseColor: [1, 1, 1, 1] },
    ],
    textures: [{ name: 't', mimeType: 'image/png', bytes: new Uint8Array(4), width: 1, height: 1 }],
    skeleton: rig.skeleton,
    clips: [],
  } as unknown as ModelData;
}

describe('meta.json 的 lod', () => {
  it('没写 = 按 LOD0 的 28 % 和 9 %；写了照写的', () => {
    expect(parseLodSpec(undefined)).toBeNull();
    expect(lodSpecs(10000, null)).toEqual([{ triangles: 2800 }, { triangles: 900 }]);
    expect(parseLodSpec([{ triangles: 3300, note: 'x' }, { triangles: 1100, thicken: 1.4 }])).toEqual([{ triangles: 3300 }, { triangles: 1100, thicken: 1.4 }]);
  });
  it('写错的报出是哪一条、哪个字段', () => {
    expect(() => parseLodSpec({})).toThrow('数组');
    expect(() => parseLodSpec([{ triangles: 10 }])).toThrow('lod[0].triangles');
    expect(() => parseLodSpec([{ triangles: 500, thick: 2 }])).toThrow('thick');
    expect(() => parseLodSpec([{ triangles: 500, thicken: 9 }])).toThrow('thicken');
  });
  it('文件名：<id>.wxm → <id>.lod<n>.wxm', () => {
    expect(lodPath('a/b/ron.wxm', 2)).toBe('a/b/ron.lod2.wxm');
  });
});

describe('道具活下来、加粗', () => {
  it('长于 2 厘米的轴缩过一成算没活下来；很短的轴不管', () => {
    expect(survives([1, 0.1, 0.01], [0.95, 0.092, 0.001])).toBe(true);
    expect(survives([1, 0.1, 0.01], [0.85, 0.1, 0.01])).toBe(false);
  });
  it('加粗：垂直于主轴放大，沿主轴的长度不变', () => {
    const p = new Float32Array([0, 0, 0, 1, 0.01, 0, 2, 0, 0.01, 3, -0.01, 0]);
    thicken(p, new Uint32Array([0, 1, 2, 1, 2, 3]), 2);
    expect(p[9]! - p[0]!).toBeCloseTo(3, 1);
    expect(Math.abs(p[4]!)).toBeGreaterThan(0.015);
  });
});

describe('出一级 LOD', () => {
  it('分出身体和绑在手上的道具', () => {
    const pieces = splitPieces(tinyCharacter());
    expect(pieces.map((p) => p.kind)).toEqual(['body', 'prop']);
  });
  it('减到目标附近；骨架、材质表原样，贴图不带；道具的长度留住；顶点的蒙皮还在', async () => {
    const m = tinyCharacter();
    const total = m.meshes[0]!.indices.length / 3;
    const r = await buildLod(m, { triangles: 400 }, 2);
    expect(r.triangles).toBeLessThan(total * 0.2);
    expect(r.triangles).toBeGreaterThan(200);
    expect(r.model.skeleton).toBe(m.skeleton);
    expect(r.model.materials.length).toBe(m.materials.length);
    expect(r.model.materials[0]!.texture).toBeUndefined();
    expect(r.model.textures).toEqual([]);
    const prop = r.pieces.find((p) => p.kind === 'prop')!;
    expect(prop.extent!.after[0]).toBeGreaterThan(prop.extent!.before[0] * 0.9);
    const mesh = r.model.meshes[0]!;
    expect(mesh.joints!.length).toBe((mesh.positions.length / 3) * 4);
    expect(mesh.submeshes.map((s) => s.material)).toEqual([0, 1]);
    expect(r.model.name).toBe('tiny.lod2');
  });
});
