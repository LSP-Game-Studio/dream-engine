import { packPbr as packPbrDetail } from './mesh';
import { describe, expect, it } from 'vitest';
import type { MeshData } from '@dream/format';
import { SKIN_STRIDE, VERTEX_FLOATS, depthStream, maxJointIndex, mipLevelCount, packSkin, packVertices, textureBytes } from './resources';
import {
  BAR_INSTANCE_FLOATS,
  BAR_SHADER,
  LABEL_INSTANCE_FLOATS,
  LABEL_SHADER,
  SHAPE_INSTANCE_FLOATS,
  SHAPE_SHADER,
  BLOOM_SHADER,
  COMPOSITE_SHADER,
  FINAL_SHADER,
  FRAME,
  FRAME_FLOATS, LIGHT_CELL_COUNT_BITS, LIGHT_GRID_CELLS, LIGHT_GRID_U32,
  INSTANCE_FLOATS,
  MATERIAL_FLOATS,
  MARK_INSTANCE_FLOATS,
  MARK_SHADER,
  MAX_POINT_LIGHTS,
  OVERLAY,
  OVERLAY_FLOATS,
  POINT_LIGHT_FLOATS,
  POST,
  POST_FLOATS,
  TEXT_INSTANCE_FLOATS,
  TEXT_SHADER,
  meshShader,
} from './shaders';
import { MeshBuilder, addBox, bendTube, skinnedTube, smoothOutlineNormals } from './testkit';
import { packShading } from './mesh';

function triangle(extra: Partial<MeshData> = {}): MeshData {
  return {
    name: 'tri',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    submeshes: [{ start: 0, count: 3, material: 0 }],
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    ...extra,
  };
}

describe('packVertices', () => {
  it('缺省属性补默认值：白色、AO 为 1、描边法线退回着色法线', () => {
    const v = packVertices(triangle());
    expect(v.length).toBe(3 * VERTEX_FLOATS);
    const second = Array.from(v.subarray(VERTEX_FLOATS, VERTEX_FLOATS * 2));
    expect(second).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 1, 1, 1, 0, 0, 1]);
  });

  it('给了的属性原样进去', () => {
    const v = packVertices(
      triangle({
        colors: new Float32Array([0.1, 0.2, 0.3, 0.4, 0, 0, 0, 1, 0, 0, 0, 1]),
        uvs: new Float32Array([0.5, 0.25, 0, 0, 0, 0]),
        ao: new Float32Array([0.7, 1, 1]),
        outlineNormals: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      }),
    );
    const first = Array.from(v.subarray(0, VERTEX_FLOATS)).map((x) => Math.round(x * 1000) / 1000);
    expect(first).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.25, 0.7]);
  });
});

describe('packSkin', () => {
  it('权重重新归一化，全零权重绑到第一个关节', () => {
    const buf = packSkin(
      triangle({
        joints: new Uint16Array([1, 2, 0, 0, 3, 0, 0, 0, 5, 6, 7, 8]),
        weights: new Float32Array([2, 2, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
      }),
    );
    expect(buf.byteLength).toBe(3 * SKIN_STRIDE);
    const view = new DataView(buf);
    expect(view.getUint16(0, true)).toBe(1);
    expect(view.getUint16(2, true)).toBe(2);
    expect(view.getFloat32(8, true)).toBeCloseTo(0.5);
    expect(view.getFloat32(12, true)).toBeCloseTo(0.5);
    const third = 2 * SKIN_STRIDE;
    expect(view.getUint16(third, true)).toBe(5);
    expect(view.getFloat32(third + 8, true)).toBe(1);
    expect(view.getFloat32(third + 12, true)).toBe(0);
  });

  it('没有蒙皮数据的网格报错', () => {
    expect(() => packSkin(triangle())).toThrow();
  });

  it('maxJointIndex 取引用到的最大关节下标 + 1', () => {
    expect(maxJointIndex(triangle({ joints: new Uint16Array([0, 4, 2, 0, 9, 0, 0, 0, 1, 1, 1, 1]) }))).toBe(10);
    expect(maxJointIndex(triangle())).toBe(0);
  });
});

describe('mipLevelCount', () => {
  it('按长边算', () => {
    expect(mipLevelCount(1, 1)).toBe(1);
    expect(mipLevelCount(256, 64)).toBe(9);
    expect(mipLevelCount(300, 200)).toBe(9);
  });
});

describe('textureBytes（热身的读数：传了多少贴图字节）', () => {
  it('每像素字节数 × 像素数；带 mip 的按 4/3 算', () => {
    expect(textureBytes(256, 256, 4, false)).toBe(262144);
    expect(textureBytes(256, 256, 4, true)).toBe(349525);
    expect(textureBytes(64, 32, 1, false)).toBe(2048);
  });
});

describe('着色器数据布局', () => {
  it('uniform 的字段偏移不重叠，总长和常量一致', () => {
    const frameOffsets = Object.values(FRAME).sort((a, b) => a - b);
    for (let i = 1; i < frameOffsets.length; i++) expect(frameOffsets[i]! - frameOffsets[i - 1]!).toBeGreaterThanOrEqual(4);
    // 点光的分格占两个 vec4：原点和每米几格、各方向几格（灯和格子的内容在存储缓冲里，不在帧 uniform 里）
    expect(FRAME.lightGrid + 4).toBe(FRAME.lightGridSize);
    expect(frameOffsets[frameOffsets.length - 1]! + 4).toBeLessThanOrEqual(FRAME_FLOATS);
    // 一格的条目里盏数那几位放得下上限；分格的缓冲放得下"一格、全部的灯"
    expect(1 << LIGHT_CELL_COUNT_BITS).toBeGreaterThan(MAX_POINT_LIGHTS);
    expect(LIGHT_GRID_U32).toBeGreaterThanOrEqual(LIGHT_GRID_CELLS + MAX_POINT_LIGHTS);
    expect(POINT_LIGHT_FLOATS).toBe(8);
    // uniform 缓冲的大小要是 16 字节的整数倍
    expect((FRAME_FLOATS * 4) % 16).toBe(0);
    const overlayOffsets = Object.values(OVERLAY).sort((a, b) => a - b);
    for (let i = 1; i < overlayOffsets.length; i++) expect(overlayOffsets[i]! - overlayOffsets[i - 1]!).toBe(4);
    expect(overlayOffsets[overlayOffsets.length - 1]! + 4).toBeLessThanOrEqual(OVERLAY_FLOATS);
    const postOffsets = Object.values(POST).sort((a, b) => a - b);
    expect(postOffsets[postOffsets.length - 1]! + 4).toBe(POST_FLOATS);
    expect(INSTANCE_FLOATS * 4).toBe(128);
  });

  it('实例化四边形的每实例数据是整数个 vec4，着色器里的 @location 个数对得上', () => {
    const cases: [string, number, string][] = [
      ['mark', MARK_INSTANCE_FLOATS, MARK_SHADER],
      ['text', TEXT_INSTANCE_FLOATS, TEXT_SHADER],
      ['bar', BAR_INSTANCE_FLOATS, BAR_SHADER],
      ['label', LABEL_INSTANCE_FLOATS, LABEL_SHADER],
      ['shape', SHAPE_INSTANCE_FLOATS, SHAPE_SHADER],
    ];
    for (const [name, floats, src] of cases) {
      expect(floats % 4, name).toBe(0);
      const vin = /struct VIn \{([^}]*)\}/.exec(src)?.[1] ?? '';
      expect([...vin.matchAll(/@location\((\d+)\)/g)].map((m) => Number(m[1])), name).toEqual(Array.from({ length: floats / 4 }, (_, i) => i));
    }
  });

  it('新增着色器的绑定：标记用帧组 + 地形组 + 特效贴图组；叠层用帧组 + 叠层组；最终遍的第二张贴图是泛光', () => {
    const groups = (src: string): number[] => [...new Set([...src.matchAll(/@group\((\d+)\)/g)].map((m) => Number(m[1])))].sort();
    // M5 特效优化：地面标记（贴花）和特效遍都在第 2 组绑特效贴图
    expect(groups(MARK_SHADER)).toEqual([0, 1, 2]);
    expect(groups(TEXT_SHADER)).toEqual([0, 1]);
    expect(groups(BAR_SHADER)).toEqual([0, 1]);
    expect(groups(SHAPE_SHADER)).toEqual([0, 1]);
    expect(groups(BLOOM_SHADER)).toEqual([0]);
    expect(FINAL_SHADER).toContain('bloomTex');
    expect(FINAL_SHADER).not.toContain('gbufTex');
    expect(COMPOSITE_SHADER).toContain('gbufTex');
    expect(COMPOSITE_SHADER).not.toContain('bloomTex');
    // 点光在存储缓冲里（不定长的数组），分格的条目和下标表在另一块
    expect(MARK_SHADER).toContain('var<storage, read> pointLightData: array<PointLightData>;');
    expect(MARK_SHADER).toContain('var<storage, read> lightGridData: array<u32>;');
    for (const entry of ['fsPrefilter', 'fsDown', 'fsUp']) expect(BLOOM_SHADER).toContain(`fn ${entry}(`);
  });

  it('各变体的源码里只有该有的绑定，且不超过 4 个绑定组', () => {
    const main = meshShader({ pass: 'main', kind: 'ground', skinned: true, mask: true });
    expect(main).toContain('shadowMap');
    expect(main).toContain('jointMats');
    expect(main).toContain('groundAlbedo');
    const shadow = meshShader({ pass: 'shadow', kind: 'toon', skinned: false, mask: false });
    expect(shadow).not.toContain('shadowMap');
    expect(shadow).not.toContain('jointMats');
    for (const src of [main, shadow]) {
      const groups = [...src.matchAll(/@group\((\d+)\)/g)].map((m) => Number(m[1]));
      expect(Math.max(...groups)).toBeLessThanOrEqual(3);
    }
  });
});

describe('材质修正（setShading：生成角色的暗部提亮、边缘光倍数）', () => {
  it('lift 写进 params.w、rim 写进 color2.a；没给的不动；负数夹到 0', () => {
    const d = new Float32Array(MATERIAL_FLOATS);
    d.set([1, 1, 1, 1, 0.8, 0.8, 0.8, 1, 0.5, 1, 0, 0, 1, 1, 0.35, 0.12]);
    const before = Float32Array.from(d);
    packShading(d, { lift: 0.4 });
    expect(d[11]).toBeCloseTo(0.4, 6);
    expect(d[7]).toBe(1);
    packShading(d, { rim: 1.5 });
    expect(d[7]).toBe(1.5);
    expect(d[11]).toBeCloseTo(0.4, 6);
    packShading(d, { lift: -1, rim: -2 });
    expect([d[11], d[7]]).toEqual([0, 0]);
    // 其余字段一个都没动
    for (let i = 0; i < MATERIAL_FLOATS; i++) if (i !== 7 && i !== 11) expect(d[i]).toBe(before[i]);
  });
  it('主遍的卡通着色读它们：lift > 0 才按亮度抬（缺省 0 = 原样），边缘光乘 color2.a（缺省 1 = 原样）；阴影遍不读', () => {
    const main = meshShader({ pass: 'main', kind: 'toon', skinned: true, mask: false });
    expect(main).toContain('if (material.params.w > 0.0)');
    expect(main).toContain('1.0 / (1.0 + material.params.w)');
    // 按亮度抬、三个通道同乘（不逐通道 pow，免得洗灰）
    expect(main).toContain('dot(base, vec3f(0.2126, 0.7152, 0.0722))');
    expect(main).toContain('(rim * material.color2.a)');
    const shadow = meshShader({ pass: 'shadow', kind: 'toon', skinned: true, mask: false });
    expect(shadow).not.toContain('material.params.w');
  });
});

describe('testkit', () => {
  it('盒子的描边法线在角上是三个面法线的平均', () => {
    const b = new MeshBuilder();
    addBox(b, 2, 2, 2, [1, 1, 1, 1], {}, [0, -1, 0]);
    const mesh = b.build('box');
    const o = mesh.outlineNormals!;
    const k = 1 / Math.sqrt(3);
    for (let i = 0; i < o.length; i++) {
      expect(Math.abs(o[i]!)).toBeCloseTo(k, 4);
      // 方向朝外：和位置（相对盒心）同号
      expect(Math.sign(o[i]!)).toBe(Math.sign(mesh.positions[i]!));
    }
    expect(mesh.bounds.min).toEqual([-1, -1, -1]);
    expect(mesh.bounds.max).toEqual([1, 1, 1]);
  });

  it('smoothOutlineNormals 对同位置同方向的法线只算一次', () => {
    const positions = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const normals = new Float32Array([1, 0, 0, 1, 0, 0, 0, 1, 0]);
    const o = smoothOutlineNormals(positions, normals);
    expect(o[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(o[1]).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it('蒙皮管不弯时关节矩阵全是单位阵，末端在管顶', () => {
    const rig = skinnedTube({ radius: 0.2, length: 1.8, joints: 7, radialSegments: 6, rings: 12, color: [1, 1, 1, 1] });
    const out = new Float32Array(rig.jointCount * 16);
    const tip = bendTube(rig, () => 0, [1, 0], out);
    for (let j = 0; j < rig.jointCount; j++) {
      const m = Array.from(out.subarray(j * 16, j * 16 + 16)).map((x) => Math.round(x * 1e5) / 1e5 + 0);
      expect(m).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    }
    expect(tip[13]).toBeCloseTo(1.8, 5);
    expect(maxJointIndex(rig.mesh)).toBe(7);
  });

  it('蒙皮管绕 Z 轴弯 90°：末端甩到 -X 方向', () => {
    const rig = { jointCount: 2, segment: 1 };
    const out = new Float32Array(32);
    const tip = bendTube(rig, (j) => (j === 0 ? Math.PI / 2 : 0), [0, 1], out);
    expect(tip[12]).toBeCloseTo(-1, 5);
    expect(tip[13]).toBeCloseTo(0, 5);
  });
});

describe('depthStream（阴影、外壳描边用的精简顶点）', () => {
  /** 一个方块：六个面各四个顶点（平面着色），描边法线按位置共用。skinned 时整个绑在第 j 根骨头上 */
  const box = (skinned = false): MeshData => {
    const P: [number, number, number][] = [];
    const N: [number, number, number][] = [];
    const idx: number[] = [];
    const faces: [number, number, number][][] = [
      [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
      [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
      [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
      [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
      [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
      [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
    ];
    const normals: [number, number, number][] = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
    faces.forEach((f, k) => {
      const base = P.length;
      for (const p of f) {
        P.push(p);
        N.push(normals[k]!);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    });
    const outline = P.flatMap((p) => {
      const v = [p[0] - 0.5, p[1] - 0.5, p[2] - 0.5];
      const l = Math.hypot(v[0]!, v[1]!, v[2]!);
      return [v[0]! / l, v[1]! / l, v[2]! / l];
    });
    const m: MeshData = { name: 'box', positions: new Float32Array(P.flat()), normals: new Float32Array(N.flat()), outlineNormals: new Float32Array(outline), indices: new Uint32Array(idx), submeshes: [{ start: 0, count: idx.length, material: 0 }], bounds: { min: [0, 0, 0], max: [1, 1, 1] } };
    if (skinned) {
      m.joints = new Uint16Array(P.length * 4);
      m.weights = new Float32Array(P.length * 4);
      for (let v = 0; v < P.length; v++) {
        // 上半截绑 1 号骨头，下半截绑 0 号：同一个位置的几份顶点绑的是同一根
        m.joints[v * 4] = P[v]![1] > 0.5 ? 1 : 0;
        m.weights[v * 4] = 1;
      }
    }
    return m;
  };
  const corners = (vertices: Float32Array, indices: Uint32Array): string[] => Array.from(indices, (v) => `${vertices[v * VERTEX_FLOATS]},${vertices[v * VERTEX_FLOATS + 1]},${vertices[v * VERTEX_FLOATS + 2]}`);

  it('方块：二十四个顶点并成八个，每个三角形的角还在原来的位置，描边法线跟着', () => {
    const m = box();
    const v = packVertices(m);
    const d = depthStream(v, null, m.indices)!;
    expect(d.count).toBe(8);
    expect(d.vertices.length).toBe(8 * VERTEX_FLOATS);
    expect(d.indices.length).toBe(m.indices.length);
    expect(corners(d.vertices, d.indices)).toEqual(corners(v, m.indices));
    const outline = (buf: Float32Array, idx: Uint32Array): string[] => Array.from(idx, (i) => `${buf[i * VERTEX_FLOATS + 6]},${buf[i * VERTEX_FLOATS + 7]},${buf[i * VERTEX_FLOATS + 8]}`);
    expect(outline(d.vertices, d.indices)).toEqual(outline(v, m.indices));
    expect(d.skin).toBeNull();
  });

  it('蒙皮的方块：蒙皮数据跟着顶点走；位置相同但绑的骨头不同的不并', () => {
    const m = box(true);
    const v = packVertices(m);
    const skin = packSkin(m);
    const d = depthStream(v, skin, m.indices)!;
    expect(d.count).toBe(8);
    const jointOf = (buf: ArrayBuffer, i: number): number => new DataView(buf).getUint16(i * SKIN_STRIDE, true);
    for (let k = 0; k < m.indices.length; k++) expect(jointOf(d.skin!, d.indices[k]!)).toBe(jointOf(skin, m.indices[k]!));
    // 把其中一份顶点改绑到别的骨头：它不能再和同位置的并
    m.joints![0] = 5;
    const d2 = depthStream(packVertices(m), packSkin(m), m.indices)!;
    expect(d2.count).toBe(9);
  });

  it('描边法线不同的不并；并不掉多少（每个顶点都不重复）时返回 null', () => {
    const m = box();
    m.outlineNormals![0] = 0.123;
    expect(depthStream(packVertices(m), null, m.indices)!.count).toBe(9);
    const tri: MeshData = { name: 't', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 2, 1, 3]), submeshes: [{ start: 0, count: 6, material: 0 }], bounds: { min: [0, 0, 0], max: [1, 1, 0] } };
    expect(depthStream(packVertices(tri), null, tri.indices)).toBeNull();
  });
});

describe('细节纹理和皮肤透光的参数', () => {
  it('写在 params5.yzw 和 params6.x；给了种类没给强度时强度是 1；不碰别的', () => {
    const d = new Float32Array(MATERIAL_FLOATS);
    packPbrDetail(d, { detail: 'twill', detailScale: 3000 });
    expect(Array.from(d.subarray(24, 29))).toEqual([0, 2, 3000, 1, 0]);
    packPbrDetail(d, { detailStrength: 0.5, subsurface: 0.6 });
    expect(d[27]).toBe(0.5);
    expect(d[28]).toBeCloseTo(0.6, 6);
    for (let i = 0; i < 24; i++) expect(d[i]).toBe(0);
    packPbrDetail(d, { detail: 'none' });
    expect(d[25]).toBe(0);
  });
  it('pbr3 的第二层：不给就是 0，画面和没有这个功能时一样', () => {
    const d = new Float32Array(64);
    packPbrDetail(d, { hairFlow: 'down', detail: 'none', detailScale: 5, macroNormal: 0, detailFar: 0 });
    expect([d[24], d[25]]).toEqual([0, 0]);
    packPbrDetail(d, { macroNormal: 0.6, detailFar: 0.17 });
    expect(d[25]).toBeCloseTo(0.6);
    expect(d[24]).toBeCloseTo(0.17);
  });
});
