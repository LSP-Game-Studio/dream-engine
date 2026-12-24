import { describe, expect, it } from 'vitest';
import { BANK_FLOATS, type CloudBank, bakeCloudBanks, bankDensity, defaultCloudBanks, packCloudBanks } from './cloudbanks';
import { CLOUD_SHADERS, defaultCloudSea } from './cloudsea';

const bank = (o: Partial<CloudBank> = {}): CloudBank => ({ path: [[0, 0]], radius: 20, bottom: 100, top: 112, density: 1, ragged: 0.5, ...o });
/** 噪声处处一个数：只看范围和高低 */
const flat = (v: number) => (_u: number, _v: number, _w: number, out: number[]): void => void out.splice(0, 4, v, v, v, v);
const N = 64;

describe('局部的云', () => {
  it('缺省没有；没有它时用的着色器里一个字都不提它', () => {
    expect(defaultCloudSea().banks).toBeNull();
    expect(bakeCloudBanks([])).toBeNull();
    expect(bakeCloudBanks([bank({ density: 0 }), bank({ top: 90 })])).toBeNull();
    expect(CLOUD_SHADERS.march).not.toMatch(/bank/i);
    expect(CLOUD_SHADERS.blend).not.toMatch(/bank/i);
    expect(CLOUD_SHADERS.marchBanks).toContain('fn bankAt');
  });
  it('摊成的图：当中是满的，边上一圈是空的，高度减掉零点存', () => {
    const m = bakeCloudBanks([bank()], [], N)!, at = (i: number, j: number): number[] => [...m.data.slice((j * N + i) * 4, (j * N + i) * 4 + 4)];
    expect(at(N / 2, N / 2)[2]).toBeCloseTo(1, 1);
    expect(at(N / 2, N / 2)[1]! + m.ref).toBeCloseTo(112, 3);
    for (let i = 0; i < N; i++) for (const q of [at(i, 0), at(0, i), at(i, N - 1), at(N - 1, i)]) expect(q[2]).toBe(0);
    expect([m.low, m.high]).toEqual([100, 112]);
  });
  it('折线是一条连着的堤：两点当中也是满的；相邻两团的顶慢慢过渡', () => {
    const s = { ...defaultCloudBanks(), list: [bank({ path: [[-60, 0], [60, 0]] })] }, m = bakeCloudBanks(s.list, [], N)!;
    for (const x of [-50, -20, 0, 35]) expect(bankDensity(flat(0.7), s, m, 0, x, 104, 0, N)).toBeGreaterThan(0.5);
    expect(bankDensity(flat(0.7), s, m, 0, 0, 104, 30, N)).toBe(0);
    const two = bakeCloudBanks([bank({ path: [[-20, 0]], radius: 30 }), bank({ path: [[20, 0]], radius: 30, top: 130 })], [], N)!, tops = Array.from({ length: N }, (_, i) => two.data[((N / 2) * N + i) * 4 + 1]!);
    for (let i = 1; i < N; i++) expect(Math.abs(tops[i]! - tops[i - 1]!)).toBeLessThan(3);
  });
  it('高低之外、盒子之外、总的浓淡调到 0：都没有云', () => {
    const s = { ...defaultCloudBanks(), list: [bank()] }, m = bakeCloudBanks(s.list, [], N)!, d = (o: Partial<typeof s>, x: number, y: number, z = 0): number => bankDensity(flat(0.7), { ...s, ...o }, m, 5, x, y, z, N);
    expect(d({}, 0, 105)).toBeGreaterThan(0.5);
    for (const [x, y] of [[0, 99], [0, 113], [500, 105], [-500, 105]] as const) expect(d({}, x, y)).toBe(0);
    expect(d({ amount: 0 }, 0, 105)).toBe(0);
    // 压低五米：原来云顶那儿空了，底下还在
    expect(d({ rise: -5 }, 0, 108)).toBe(0);
    expect(d({ rise: -5 }, 0, 103)).toBeGreaterThan(0);
  });
  it('不许有云的方块里一点都没有，插值也漏不进去', () => {
    const s = { ...defaultCloudBanks(), list: [bank({ radius: 60 })], keepOut: [[0, 0, 12, 8, 0.4, 3]] as [number, number, number, number, number, number][] }, m = bakeCloudBanks(s.list, s.keepOut, N)!;
    const c = Math.cos(0.4), n = Math.sin(0.4);
    for (let u = -11; u <= 11; u += 1) for (let v = -7; v <= 7; v += 1) expect(bankDensity(flat(0.7), s, m, 0, u * c + v * n, 104, -u * n + v * c, N)).toBe(0);
    expect(bankDensity(flat(0.7), s, m, 0, 0, 104, 30, N)).toBeGreaterThan(0.5);
  });
  it('让开的一块：人身上没有，几步外还有', () => {
    const s = { ...defaultCloudBanks(), list: [bank({ radius: 60 })], hollow: [0, 104, 0, 6] as [number, number, number, number] }, m = bakeCloudBanks(s.list, [], N)!;
    for (const v of [0.35, 0.5, 0.65]) expect(bankDensity(flat(v), s, m, 0, 0, 104, 0, N)).toBe(0);
    expect(bankDensity(flat(0.7), s, m, 0, 9, 104, 0, N)).toBeGreaterThan(0.5);
  });
  it('打包：噪声走的路绕着一遍转，跑多久都在 0..1', () => {
    const s = defaultCloudBanks(), m = bakeCloudBanks([bank()], [], N)!, d = packCloudBanks(s, m, 1e6 + 7, new Float32Array(BANK_FLOATS));
    for (const v of d.slice(8, 11)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
    expect(d[5]).toBe(112);
  });
});
