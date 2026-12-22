import type { MeshData } from '@dream/format';
import { describe, expect, it } from 'vitest';

import { bakeColors, clusterMesh, mergeMeshes } from './cluster';

/** n×n 格的一块布，边长 1 米 */
const sheet = (n: number, material = 0): MeshData => {
  const P: number[] = [], U: number[] = [], N: number[] = [], I: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { P.push(i / n, 0, j / n); N.push(0, 1, 0); U.push(i / n, j / n); }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; I.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
  return { name: 'sheet', positions: new Float32Array(P), normals: new Float32Array(N), uvs: new Float32Array(U), colors: new Float32Array(P.length / 3 * 4).fill(1), indices: new Uint32Array(I), submeshes: [{ start: 0, count: I.length, material }], bounds: { min: [0, 0, 0], max: [1, 0, 1] } };
};

describe('远处用的粗模', () => {
  it('并掉的面很多，大小不变，下标不越界', () => {
    const a = sheet(40), b = clusterMesh(a, 0.2);
    expect(b.indices.length).toBeLessThan(a.indices.length / 10);
    expect(Math.max(...b.indices)).toBeLessThan(b.positions.length / 3);
    expect(b.submeshes.reduce((n, s) => n + s.count, 0)).toBe(b.indices.length);
    let hi = 0;
    for (let i = 0; i < b.positions.length; i += 3) hi = Math.max(hi, b.positions[i]!);
    expect(hi).toBeGreaterThan(0.85);
  });
  it('合并时留着烘好的遮蔽，没烘的那一块记 1；都没烘就不带', () => {
    const a = sheet(3), b = sheet(4), n = a.positions.length / 3;
    const m = mergeMeshes('ao', [{ mesh: b, material: 0 }, { mesh: { ...a, ao: new Float32Array(n).fill(0.5) }, material: 1 }]);
    const nb = b.positions.length / 3;
    expect(m.ao!.length).toBe(nb + n);
    expect(m.ao![0]).toBe(1);
    expect(m.ao![nb]).toBe(0.5);
    expect(mergeMeshes('none', [{ mesh: a, material: 0 }]).ao).toBeUndefined();
  });

  it('几件合成一块：三角形一个不少，材质段各归各', () => {
    const m = mergeMeshes('two', [{ mesh: sheet(3), material: 0 }, { mesh: sheet(4), material: 1 }]);
    expect(m.indices.length).toBe((9 + 16) * 6);
    expect(m.positions.length / 3).toBe(16 + 25);
    expect(m.submeshes.map((q) => [q.count, q.material])).toEqual([[54, 0], [96, 1]]);
  });
  it('贴图的颜色烘进顶点色', () => {
    const m = bakeColors(sheet(2), (u) => [u, 0.5, 0]);
    expect([...m.colors!.slice(4, 8)]).toEqual([0.5, 0.5, 0, 1]);
  });
});
