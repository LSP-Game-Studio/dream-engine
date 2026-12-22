import { describe, expect, it } from 'vitest';
import { packPbr } from './mesh';

describe('packPbr：发流和 roundNormals 共用一格', () => {
  it('roundNormals 写 2，关掉写 0；没给就不动原来的值', () => {
    const d = new Float32Array(32);
    packPbr(d, { hairFlow: 'uv' });
    expect(d[24]).toBe(1);
    packPbr(d, { roughness: 0.5 });
    expect(d[24]).toBe(1);
    packPbr(d, { roundNormals: true });
    expect(d[24]).toBe(2);
    packPbr(d, { roundNormals: false });
    expect(d[24]).toBe(0);
  });
});
