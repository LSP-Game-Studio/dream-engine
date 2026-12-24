import { describe, expect, it } from 'vitest';

import { type Solid, createCollider } from './collide';
import { type Ground, reachable } from './testkit';

const bounds = { x0: -10, z0: -10, x1: 10, z1: 10 };
const make = (solids: Solid[], wet?: (x: number, z: number) => boolean): Ground => createCollider({ solids, ground: () => 0, ...(wet ? { wet } : {}) });
/** 横贯整个范围的一堵墙，正中留一个 w 宽的门洞 */
const gate = (w: number): Solid[] => [
  { x0: -11, z0: -0.2, x1: -w / 2, z1: 0.2, h: 3 },
  { x0: w / 2, z0: -0.2, x1: 11, z1: 0.2, h: 3 },
];

describe('探路', () => {
  it('绕得过墙头就走得到背面，封死了就走不到', () => {
    const open = reachable(make([{ x0: -5, z0: -0.2, x1: 5, z1: 0.2, h: 3 }]), [0, 0, 5], { bounds });
    expect(open.top(0, -5)).toBe(0);
    const shut = reachable(make(gate(0)), [0, 0, 5], { bounds });
    expect(shut.top(0, -5)).toBeNull();
    const [, y, z, away] = shut.nearest(0, -5);
    expect(y).toBe(0);
    expect(z).toBeGreaterThan(0.5);
    expect(away).toBeCloseTo(z + 5, 5);
  });

  it('门洞：人过得去，身子宽的过不去', () => {
    const world = make(gate(1));
    expect(reachable(world, [0, 0, 5], { bounds }).top(0, -5)).toBe(0);
    expect(reachable(world, [0, 0, 5], { bounds, radius: 0.7 }).top(0, -5)).toBeNull();
  });

  it('台阶一级一级上得去，一级太高就上不去；高台子也下不来', () => {
    const stairs = (rise: number): Solid[] => [
      ...[1, 2, 3].map((i) => ({ x0: i, z0: -1, x1: 6, z1: 1, h: i * rise, walk: true })),
    ];
    expect(reachable(make(stairs(0.3)), [-3, 0, 0], { bounds }).top(5, 0)).toBeCloseTo(0.9, 5);
    expect(reachable(make(stairs(0.6)), [-3, 0, 0], { bounds }).top(5, 0)).toBeNull();
    const down = reachable(make([{ x0: 1, z0: -1, x1: 6, z1: 1, h: 2, walk: true }]), [3, 2, 0], { bounds });
    expect(down.top(3, 0)).toBe(2);
    expect(down.top(-3, 0)).toBeNull();
  });

  it('水里走不过去', () => {
    expect(reachable(make([], (_x, z) => z < 0 && z > -2), [0, 0, 5], { bounds }).top(0, -5)).toBeNull();
  });

  /** 从东头的台阶上到一条架空的走廊（底面 2.4、顶面 2.7），走廊横在 z = 0 上 */
  const steps: Solid[] = Array.from({ length: 9 }, (_, i) => ({ x0: 8 - (i + 1) * 0.5, z0: -1, x1: 8 - i * 0.5, z1: 1, h: (i + 1) * 0.3, walk: true }));
  const deck: Solid = { x0: -6, z0: -1, x1: 3.5, z1: 1, y0: 2.4, h: 2.7, walk: true };

  it('楼上楼下分开记：先从底下走过的格子，之后还能从楼上走到', () => {
    const seen = reachable(make([...steps, deck]), [0, 0, 0], { bounds });
    expect(seen.top(0, 0)).toBeCloseTo(2.7, 5);
    expect(seen.top(-5.5, 0)).toBeCloseTo(2.7, 5);
    // 底下那一层也还在：把台阶拿掉，同一格最高就是地面
    const below = reachable(make([deck]), [0, 0, 0], { bounds });
    expect(below.top(0, 0)).toBe(0);
    expect(seen.size).toBeGreaterThan(below.size);
  });

  it('around：看方圆几米里最高能到多高', () => {
    const seen = reachable(make([...steps, deck]), [0, 0, 0], { bounds });
    expect(seen.top(0, 3)).toBe(0);
    expect(seen.top(0, 3, 2.5)).toBeCloseTo(2.7, 5);
  });

  it('起点的高度略高一点也落到地上；格子从起点量起，不是从 0 量起', () => {
    // 门洞只比身子宽一点，正对着起点：格子要是从 0 量起，左右差 0.2 米就过不去
    const world = make([{ x0: -11, z0: -0.2, x1: 0.8, z1: 0.2, h: 3 }, { x0: 1.6, z0: -0.2, x1: 11, z1: 0.2, h: 3 }]);
    expect(reachable(world, [1.2, 1, 5], { bounds }).top(1.2, -5)).toBe(0);
    expect(reachable(world, [0.9, 1, 5], { bounds }).top(1.2, -5)).toBeNull();
  });

  it('走不完的、起点在外面的抛错', () => {
    const world = make([]);
    expect(() => reachable(world, [0, 0, 0], { bounds: { ...bounds, x1: Infinity } })).toThrow('有限');
    expect(() => reachable(world, [0, 0, 0], { bounds, step: 0 })).toThrow('step');
    expect(() => reachable(world, [0, 0, 20], { bounds })).toThrow('外面');
    expect(() => reachable(world, [NaN, 0, 0], { bounds })).toThrow('外面');
  });
});
