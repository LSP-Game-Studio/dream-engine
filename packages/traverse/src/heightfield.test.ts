import { describe, expect, it } from 'vitest';

import { createCollider } from './collide';
import { type HeightField, fieldAt, fieldSurface, heightField } from './heightfield';

/** 四个角（顺着一圈）拼成的一块板 */
const quad = (...p: [number, number, number][]) => ({ positions: new Float32Array(p.flat()), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
/** 10 × 6 的斜坡：往 +x 每米升 0.3 */
const slope = quad([0, 0, 0], [10, 3, 0], [10, 3, 6], [0, 0, 6]);
const field = heightField([slope], 100);
const bounds = { x0: 0, z0: 0, x1: 10, z1: 6 };
/** 按列存的矩阵：绕竖轴转 angle、分轴缩放、平移 */
const place = (angle: number, s: [number, number, number], t: [number, number, number]): Float32Array => {
  const c = Math.cos(angle), n = Math.sin(angle);
  return new Float32Array([c * s[0], 0, -n * s[0], 0, 0, s[1], 0, 0, n * s[2], 0, c * s[2], 0, ...t, 1]);
};

describe('高度图', () => {
  it('斜面上哪儿都对得上，外面是 null', () => {
    for (const [x, z] of [[1, 1], [4.93, 3.21], [9.5, 5.5]] as const) expect(fieldAt(field, x, z)).toBeCloseTo(x * 0.3, 2);
    expect(fieldAt(field, -0.5, 3)).toBeNull();
    expect(fieldAt(field, 5, 7)).toBeNull();
    expect([field.nx, field.nz]).toEqual([100, 60]);
  });

  it('叠着的取最高的；中间空着的地方是 null', () => {
    const low = quad([0, 1, 0], [4, 1, 0], [4, 1, 4], [0, 1, 4]), high = quad([1, 2, 1], [2, 2, 1], [2, 2, 2], [1, 2, 2]), far = quad([8, 1, 0], [10, 1, 0], [10, 1, 4], [8, 1, 4]);
    for (const list of [[low, high, far], [high, far, low]]) {
      const f = heightField(list, 100);
      expect(fieldAt(f, 1.5, 1.5)).toBeCloseTo(2, 5);
      expect(fieldAt(f, 3, 3)).toBeCloseTo(1, 5);
      expect(fieldAt(f, 6, 2)).toBeNull();
    }
  });

  it('比一格还小的三角形不漏，在四条边上的也不漏', () => {
    const plate = quad([0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]);
    const spike = (x: number, z: number, dx: number, dz: number) => ({ positions: [x, 1, z, x + dx, 1, z, x, 1, z + dz], indices: [0, 1, 2] });
    for (const [x, z, dx, dz] of [[5.02, 5.02, 0.01, 0.01], [0, 5, 0.01, 0.01], [10, 5, -0.0001, 0.01], [5, 10, 0.01, -0.0001]] as const) {
      const f = heightField([plate, spike(x, z, dx, dz)], 10);
      expect(Math.max(...f.h), `${x}, ${z}`).toBe(1);
    }
  });

  it('檐口取高的那一边，不取平均', () => {
    const f = heightField([quad([0, 0, 0], [5, 0, 0], [5, 0, 4], [0, 0, 4]), quad([5, 3, 0], [10, 3, 0], [10, 3, 4], [5, 3, 4])], 100);
    for (let x = 4.5; x < 5.5; x += 0.03) expect([0, 3]).toContain(Math.round(fieldAt(f, x, 2)! * 1e4) / 1e4);
  });

  it('一个三角形都没有：到处是 null', () => {
    expect(fieldAt(heightField([]), 0, 0)).toBeNull();
    expect(fieldAt(heightField([{ positions: [], indices: [] }]), 0, 0)).toBeNull();
  });
});

describe('摆到世界里', () => {
  it('转 90°、分轴缩放、挪开以后高度和范围都对得上', () => {
    const s = fieldSurface(() => field, place(Math.PI / 2, [2, 1.5, 0.5], [100, 7, -50]), bounds);
    // 绕竖轴转 90°：模型的 +x 朝世界的 −z，+z 朝 +x
    expect([s.x0, s.x1, s.z0, s.z1].map((v) => Math.round(v * 1e3) / 1e3)).toEqual([100, 103, -70, -50]);
    expect(s.height(101, -60)).toBeCloseTo(7 + 5 * 0.3 * 1.5, 2);
    expect(s.height(101, -66)).toBeCloseTo(7 + 8 * 0.3 * 1.5, 2);
    expect(s.height(104, -60)).toBeNull();
    expect(s.thick).toBe(0.8);
  });

  it('随便转多少度、镜像：和把点转回去再查一样', () => {
    for (const m of [place(0.7, [1.2, 1, 0.8], [3, 0, 4]), place(-2.1, [-1, 1, 1], [3, 0, 4])]) {
      const s = fieldSurface(() => field, m, bounds);
      for (const [x, z] of [[2, 2], [7, 4]] as const) expect(s.height(m[0]! * x + m[8]! * z + m[12]!, m[2]! * x + m[10]! * z + m[14]!)).toBeCloseTo(x * 0.3, 2);
    }
  });

  it('歪着的、倒扣的、压扁的矩阵都抛错', () => {
    const c = Math.cos(0.1), n = Math.sin(0.1);
    const pitch = new Float32Array([1, 0, 0, 0, 0, c, n, 0, 0, -n, c, 0, 0, 0, 0, 1]);
    const roll = new Float32Array([c, n, 0, 0, -n, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const lean = place(0, [1, 1, 1], [0, 0, 0]);
    lean[4] = 0.1;
    for (const m of [pitch, roll, lean]) expect(() => fieldSurface(() => field, m, bounds)).toThrow('绕竖轴');
    expect(() => fieldSurface(() => field, place(0, [1, -1, 1], [0, 0, 0]), bounds)).toThrow('倒扣');
    for (const m of [place(0, [0, 1, 1], [0, 0, 0]), place(0, [1, 0, 1], [0, 0, 0]), new Float32Array(16).fill(NaN), []]) expect(() => fieldSurface(() => field, m, bounds)).toThrow();
    const skew = place(0, [1, 1, 1], [0, 0, 0]);
    skew[8] = 1;
    skew[10] = 0;
    expect(() => fieldSurface(() => field, skew, bounds)).toThrow('求不了逆');
  });

  it('高度图到用的时候才算；矩阵之后再改不影响', () => {
    let built = 0;
    let f: HeightField | undefined;
    const m = place(0, [1, 1, 1], [0, 0, 0]);
    const s = fieldSurface(() => (built++, (f ??= field)), m, bounds);
    expect(built).toBe(0);
    m[13] = 50;
    m[5] = 9;
    expect(s.height(5, 3)).toBeCloseTo(1.5, 2);
    expect(built).toBe(1);
  });

  it('放进碰撞世界：从坡脚走得到坡顶，悬着的底下过得去', () => {
    const ground = (): number => 0;
    const low = createCollider({ solids: [], surfaces: [fieldSurface(() => field, place(0, [1, 1, 1], [0, 0, 0]), bounds)], ground });
    const [x, z] = low.move(-1, 3, 10, 0, 0.34);
    expect(x).toBeCloseTo(9, 3);
    expect(low.ground(x, z, 2.6)).toBeCloseTo(2.7, 1);
    const roof = createCollider({ solids: [], surfaces: [fieldSurface(() => field, place(0, [1, 1, 1], [0, 4, 0]), bounds)], ground });
    expect(roof.move(-1, 3, 12, 0, 0.34)[0]).toBeCloseTo(11, 3);
    expect(roof.ground(5, 3, 0)).toBe(0);
    expect(roof.ground(5, 3, 6)).toBeCloseTo(5.5, 1);
  });
});
