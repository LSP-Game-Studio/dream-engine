import { describe, expect, it } from 'vitest';
import type { MeshData } from '@dream/format';
import { HUMANOID_JOINT_NAMES, type Landmarks } from '@dream/anim';
import { bindShapes, parseShapeSource } from './shapes';

/** 照建模脚本的格式拼一个源文件：3 个顶点、2 件、1 个关节、2 组形变 */
function source(): Uint8Array {
  const head = { vertexCount: 3, parts: ['skin', 'hair'], joints: ['Head'], shapes: [{ name: 'a+', count: 2, joints: true }, { name: 'b+', count: 1, joints: false }] };
  let json = JSON.stringify(head);
  while (json.length % 4) json += ' ';
  const f = (...x: number[]): Uint8Array => new Uint8Array(new Float32Array(x).buffer);
  const u = (...x: number[]): Uint8Array => new Uint8Array(new Uint32Array(x).buffer);
  const blobs = [
    f(0, 0, 0, 1, 0, 0, 0, 2, 0),
    new Uint8Array([0, 0, 1, 0]),
    u(0, 2), f(0.1, 0, 0, 0, 0.2, 0), f(1, 0, 0, 0, 0, -3), f(0, 0.2, 0),
    u(1), f(0, 0, 0.05), f(0, 0, 0),
  ];
  const out = new Uint8Array(8 + json.length + blobs.reduce((n, b) => n + b.length, 0));
  out.set(new TextEncoder().encode('DSHP'));
  new DataView(out.buffer).setUint32(4, json.length, true);
  out.set(new TextEncoder().encode(json), 8);
  let at = 8 + json.length;
  for (const b of blobs) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

describe('形变源文件 → ShapeSet', () => {
  it('读源文件', () => {
    const s = parseShapeSource(source());
    expect(s.vertexCount).toBe(3);
    expect([...s.part]).toEqual([0, 0, 1]);
    expect(s.shapes.map((x) => [x.name, x.indices.length, x.joints !== undefined])).toEqual([['a+', 2, true], ['b+', 1, false]]);
    expect(() => parseShapeSource(source().subarray(0, 60))).toThrow();
    expect(() => parseShapeSource(new Uint8Array(16))).toThrow(/DSHP/);
  });

  it('按位置对到拆过点、换过顺序、缩放过的成品上', () => {
    // 成品 = (源 + shift) × 2；源的 2 号点拆成了两个，顺序倒过来，还多一个对不上的点
    const scale = 2;
    const shift: [number, number, number] = [0, 1, 0];
    const at = (x: number, y: number, z: number): number[] => [(x + shift[0]) * scale, (y + shift[1]) * scale, (z + shift[2]) * scale];
    const mesh: MeshData = {
      name: 'm',
      positions: new Float32Array([...at(0, 2, 0), ...at(0, 2, 0), ...at(1, 0, 0), ...at(0, 0, 0), ...at(5, 5, 5)]),
      normals: new Float32Array(15),
      indices: new Uint32Array([0, 2, 3]),
      submeshes: [{ start: 0, count: 3, material: 0 }],
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    };
    const landmarks: Landmarks = { head: [0, 3.2, 0], head_top: [0, 3.6, 0] };
    const { set, report } = bindShapes(parseShapeSource(source()), { name: 'c', mesh, scale, shift, landmarks, landmarkSources: { head: 'Head' } });
    expect(report.unmatched).toBe(1);
    expect(set.vertexCount).toBe(5);
    expect(set.parts).toEqual(['skin', 'hair', 'attached']);
    expect([...set.part]).toEqual([1, 1, 0, 0, 2]);
    const a = set.shapes[0]!;
    expect([...a.indices]).toEqual([0, 1, 3]);
    // 位移乘了缩放：2 号点 0.2 → 0.4 米，0 号点 0.1 → 0.2 米
    expect(a.positions[1]! * a.scale).toBeCloseTo(0.4, 4);
    expect(a.positions[4]! * a.scale).toBeCloseTo(0.4, 4);
    expect(a.positions[6]! * a.scale).toBeCloseTo(0.2, 4);
    // 法线变化 ×64，超出范围的截住
    expect(a.normals[2]).toBe(-127);
    expect(a.normals[6]).toBe(64);
    // 头关节上去 0.4 米：标准骨架重摆之后头也上去这么多
    expect(a.joints).toBeDefined();
    expect(set.jointCount).toBe(a.joints!.length / 3);
    const head = HUMANOID_JOINT_NAMES.indexOf('head');
    expect(a.joints![head * 3 + 1]).toBeCloseTo(0.4, 3);
    const b = set.shapes[1]!;
    expect([...b.indices]).toEqual([2]);
    expect(b.positions[2]! * b.scale).toBeCloseTo(0.1, 4);
    expect(b.joints).toBeUndefined();
  });
});
