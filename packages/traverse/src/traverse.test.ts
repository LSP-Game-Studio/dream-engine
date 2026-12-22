import { describe, expect, it } from 'vitest';

import { type Solid, createCollider } from './collide';
import { type Drive, Lightness, MOVES } from './lightness';

/** 平地上：北边一堵 6 米高的墙（顶上能站），东边五级台阶上一个平台，南边一片水，头顶一块悬着的板 */
const solids: Solid[] = [
  { x0: -20, z0: -12, x1: 20, z1: -10, h: 6, walk: true },
  ...[1, 2, 3, 4, 5].map((i) => ({ x0: 10 + i * 0.4, z0: -2, x1: 18, z1: 2, h: i * 0.3, walk: true })),
  { x0: -10, z0: -2, x1: -6, z1: 2, y0: 2.4, h: 2.7 },
  { x0: -0.2, z0: 5.8, x1: 0.2, z1: 6.2, h: 4, thin: true },
];
const world = createCollider({ solids, ground: () => 0, wet: (_x, z) => z > 20 });
const idle: Drive = { x: 0, z: 0, fast: false, jump: false, hold: false };
const run = (me: Lightness, d: Partial<Drive>, seconds: number, first = false): string[] => {
  const beats: string[] = [];
  for (let i = 0; i < seconds * 60; i++) beats.push(...me.step(1 / 60, { ...idle, ...d, jump: first && i === 0 }));
  return beats;
};
const at = (x: number, y: number, z: number, o?: ConstructorParameters<typeof Lightness>[1]): Lightness => {
  const me = new Lightness(world, o);
  me.place(x, y, z, 0);
  return me;
};

describe('碰撞', () => {
  it('走不进墙，斜着走会顺着墙滑', () => {
    const [x, z] = world.move(0, -8, 0, -6, 0.34);
    expect(z).toBeGreaterThan(-9.7);
    expect(x).toBeCloseTo(0, 3);
    expect(world.move(0, -8, 5, -6, 0.34)[0]).toBeGreaterThan(4);
  });
  it('台阶走得上去，悬着的板底下过得去，水里进不去', () => {
    const [x, z] = world.move(8, 0, 6, 0, 0.34);
    expect(x).toBeGreaterThan(13);
    expect(world.ground(x, z, 1.5)).toBeCloseTo(1.5, 5);
    expect(world.move(-12, 0, 8, 0, 0.34)[0]).toBeCloseTo(-4, 1);
    expect(world.lid(-8, 0, 0)).toBeCloseTo(2.4, 5);
    expect(world.move(0, 18, 0, 5, 0.34)[1]).toBeLessThanOrEqual(20);
  });
  it('细的东西挡人、不挡镜头；压在里面能找到最近的空地', () => {
    expect(world.free(0, 6, 0.34)).toBe(false);
    expect(world.cover(0, 6, 0)).toBe(0);
    const [x, z] = world.nearestFree(0, -11, 0.34);
    expect(world.free(x, z, 0.34)).toBe(true);
  });
});

describe('身法', () => {
  it('走、跑、疾奔各是各的速度', () => {
    const me = at(-18, 0, 10);
    run(me, { x: 1 }, 1.5);
    expect(me.speed).toBeCloseTo(MOVES.walk, 1);
    const far = new Lightness(createCollider({ solids: [], ground: () => 0 }));
    far.place(0, 0, 0, 0);
    run(far, { x: 1, fast: true }, 4);
    expect(far.speed).toBeGreaterThan(MOVES.rush * 0.92);
  });
  it('朝墙跳：蹬上去、翻过墙头，站在顶上', () => {
    const me = at(0, 0, -8.6);
    const beats = run(me, { z: -1, fast: true }, 0.1, true);
    // 翻上去就松手：墙顶只有两米宽，接着跑会从那边掉下去
    for (let i = 0; i < 120 && !beats.includes('vault'); i++) beats.push(...run(me, { z: -1, fast: true }, 1 / 60));
    expect(beats).toContain('wall');
    expect(beats).toContain('vault');
    run(me, {}, 1.5);
    expect(me.position[1]).toBeCloseTo(6, 1);
  });
  it('关掉蹬墙和滑翔、只给一段跳，就是普通的跑跳', () => {
    const me = at(0, 0, -8.6, { wall: false, glide: false, moves: { jumps: [6] } });
    const beats = [...run(me, { z: -1, fast: true, hold: true }, 0.3, true), ...run(me, { z: -1, fast: true, hold: true }, 1.5, true)];
    expect(beats.filter((b) => b === 'leap' || b === 'flip')).toEqual(['leap']);
    expect(beats).not.toContain('wall');
    expect(me.position[1]).toBeCloseTo(0, 5);
    expect(MOVES.jumps.length).toBe(3);
  });
  it('疾奔能踏水，停下来就退回岸上；不会踏水的走到水边就停', () => {
    const me = at(0, 0, 0, { water: 0 });
    run(me, { x: 0.3, z: 1, fast: true }, 3);
    expect(me.position[2]).toBeGreaterThan(20);
    expect(me.onWater).toBe(true);
    run(me, {}, 4);
    expect(world.wet(me.position[0], me.position[2])).toBe(false);
    const dry = at(3, 0, 0, { water: 0, skim: false });
    run(dry, { z: 1, fast: true }, 4);
    expect(dry.position[2]).toBeLessThanOrEqual(20);
  });
});
