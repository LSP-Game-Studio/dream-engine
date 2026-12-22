// 打包好的网格要和现场打包的一模一样，而且能整份转移给别的线程。
import { describe, expect, it } from 'vitest';
import type { MeshData } from '@dream/format';
import { depthStream, packMesh, packVertices, packedBuffers } from './meshpack';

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
