// 打包好的网格要和现场打包的一模一样，而且能整份转移给别的线程。
import { describe, expect, it } from 'vitest';
import type { MeshData } from '@dream/format';
import { COMPACT_STRIDE, SLIM_STRIDE, VERTEX_FLOATS, bytesOf, compactVertices, depthStream, hashBytes, maxJointIndex, packForTransfer, packMesh, packVertices, packedBuffers, shortIndices, slimVertices, toHalf } from './meshpack';

/** 两个三角形拼的方块，四个角各存两份（法线不同）：阴影遍的那份能并掉一半 */
function quad(): MeshData {
  const p = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0];
  const n = (z: number): number[] => [0, 0, z, 0, 0, z, 0, 0, z, 0, 0, z];
  return {
    name: 'quad',
    positions: new Float32Array([...p, ...p]),
    normals: new Float32Array([...n(1), ...n(-1)]),
    outlineNormals: new Float32Array(24).fill(0.5),
    indices: new Uint32Array([0, 1, 2, 2, 1, 3, 4, 6, 5, 6, 7, 5]),
    submeshes: [{ start: 0, count: 12, material: 0 }],
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
  } as MeshData;
}

describe('packMesh', () => {
  it('和分开打包的结果相同', () => {
    const m = quad(), p = packMesh(m);
    expect(p.vertices).toEqual(packVertices(m));
    expect(p.skin).toBeNull();
    expect(p.depth).toEqual(depthStream(packVertices(m), null, m.indices as Uint32Array));
    expect(p.depth!.count).toBe(4);
  });
  it('不投影的不做阴影那一份', () => {
    expect(packMesh(quad(), { depth: false }).depth).toBeNull();
  });
  it('缓冲都能转移，且没有重复', () => {
    const list = packedBuffers(packMesh(quad()));
    expect(new Set(list).size).toBe(list.length);
    const moved = structuredClone(packMesh(quad()), {});
    expect(moved.vertices.length).toBe(8 * 16);
  });
});

describe('packForTransfer', () => {
  const skinned = (): MeshData => ({ ...quad(), joints: new Uint16Array(32).map((_, i) => i % 7), weights: new Float32Array(32).fill(0.25) });

  it('打包的部分和 packMesh 逐位相同；转移过去之后还是', () => {
    for (const make of [quad, skinned]) {
      const p = packForTransfer(make());
      const moved = structuredClone(p, { transfer: p.transfer });
      expect(moved.packed).toEqual(packMesh(make()));
      expect(moved.mesh.positions).toEqual(make().positions);
      expect(moved.mesh.indices).toEqual(make().indices);
      expect(p.packed.vertices.length).toBe(0);
    }
    expect(packForTransfer(quad(), { depth: false }).packed.depth).toBeNull();
  });
  it('打包过的属性不再带一遍；蒙皮的留着关节下标，骨头数不变', () => {
    const flat = packForTransfer({ ...quad(), colors: new Float32Array(32), uvs: new Float32Array(16), ao: new Float32Array(8) }).mesh;
    expect(Object.keys(flat).sort()).toEqual(['bounds', 'indices', 'name', 'normals', 'positions', 'submeshes']);
    expect(flat.normals.length).toBe(0);
    expect(maxJointIndex(packForTransfer(skinned()).mesh)).toBe(7);
  });
  it('几个网格共用一块大缓冲：各拷各的，原来的不动，清单没有重复', () => {
    const big = new Float32Array(48);
    big.set(quad().positions, 0);
    big.set(quad().positions, 24);
    const list = [0, 24].map((at) => packForTransfer({ ...quad(), positions: big.subarray(at, at + 24) }));
    const transfer = list.flatMap((p) => p.transfer);
    expect(new Set(transfer).size).toBe(transfer.length);
    const moved = structuredClone(list, { transfer });
    expect(moved[1]!.mesh.positions).toEqual(quad().positions);
    expect(big.length).toBe(48);
  });
});

describe('bytesOf', () => {
  it('整块的和视图的都取得出字节；视图只取自己那一段', () => {
    const whole = new Float32Array([1, 2, 3, 4]);
    expect([...bytesOf(whole.buffer)]).toEqual([...new Uint8Array(whole.buffer)]);
    expect([...bytesOf(whole.subarray(1, 3))]).toEqual([...new Uint8Array(whole.buffer, 4, 8)]);
  });
});

describe('紧凑的顶点', () => {
  // 着色器里 octDecode 的同一套算法
  const back = (u: number, v: number): number[] => {
    let x = u, y = v;
    const z = 1 - Math.abs(u) - Math.abs(v), t = Math.max(-z, 0);
    x += x >= 0 ? -t : t;
    y += y >= 0 ? -t : t;
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
  };
  it('半精度和标准的数对得上', () => {
    for (const [v, h] of [[0, 0], [1, 0x3c00], [-2, 0xc000], [0.5, 0x3800], [65504, 0x7bff], [1e9, 0x7bff], [2 ** -24, 1], [1e-9, 0], [1.0009765625, 0x3c01]] as const) expect(toHalf(v)).toBe(h);
  });
  it('法线、描边法线、遮蔽、颜色、贴图坐标都还原得回来', () => {
    const n = 500, full = new Float32Array(n * VERTEX_FLOATS);
    for (let i = 0; i < n; i++) {
      const a = Math.acos(1 - (2 * (i + 0.5)) / n), b = i * 2.399963;
      const d = [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)];
      full.set([i, -i, i * 0.1, ...d, ...d.map((x) => -x), 0.3, 1, 2.5, 0.75, i * 1.01, -3.3, (i % 5) / 4], i * VERTEX_FLOATS);
    }
    const c = compactVertices(full), i16 = new Int16Array(c.buffer), i8 = new Int8Array(c.buffer), s = slimVertices(full), s16 = new Int16Array(s.buffer);
    expect(c.byteLength).toBe(n * COMPACT_STRIDE);
    expect(s.byteLength).toBe(n * SLIM_STRIDE);
    for (let i = 0; i < n; i++) {
      const a = i * VERTEX_FLOATS, h = (i * COMPACT_STRIDE) / 2, nor = back(i16[h + 6]! / 32767, i16[h + 7]! / 32767), out = back(i8[h * 2 + 18]! / 127, i8[h * 2 + 19]! / 127), slim = back(s16[i * 8 + 6]! / 32767, s16[i * 8 + 7]! / 32767);
      for (let k = 0; k < 3; k++) {
        expect(c[(i * COMPACT_STRIDE) / 4 + k]).toBe(full[a + k]);
        expect(s[i * 4 + k]).toBe(full[a + k]);
        expect(Math.abs(nor[k]! - full[a + 3 + k]!)).toBeLessThan(2e-4);
        expect(Math.abs(out[k]! - full[a + 6 + k]!)).toBeLessThan(0.02);
        expect(Math.abs(slim[k]! - full[a + 6 + k]!)).toBeLessThan(2e-4);
      }
      expect((i16[h + 8]! / 32767) * 2).toBeCloseTo(full[a + 15]!, 4);
      expect(c[(i * COMPACT_STRIDE) / 4 + 7]).toBe(full[a + 13]);
    }
  });
  it('指纹：内容一样才一样，和它在缓冲里从哪儿开始无关', () => {
    const a = Uint8Array.from({ length: 4099 }, (_, i) => (i * 131) & 255), shifted = new Uint8Array(4102);
    shifted.set(a, 3);
    expect(hashBytes(shifted.subarray(3))).toBe(hashBytes(a));
    for (const i of [0, 77, 4098]) {
      const b = a.slice();
      b[i]! ^= 1;
      expect(hashBytes(b)).not.toBe(hashBytes(a));
    }
  });
  it('索引：顶点装得下才换成 16 位', () => {
    const i = new Uint32Array([0, 1, 65534]);
    expect(shortIndices(i, 65535)).toBeInstanceOf(Uint16Array);
    expect([...shortIndices(i, 65535)]).toEqual([0, 1, 65534]);
    expect(shortIndices(i, 65536)).toBe(i);
  });
});
