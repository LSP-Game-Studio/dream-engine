import { describe, expect, it } from 'vitest';
import { CLOUD_FLOATS, cloudDensity, defaultCloudSea, packCloudSea } from './cloudsea';

describe('云海的设置', () => {
  it('缺省是关的', () => expect(defaultCloudSea().enabled).toBe(false));
  it('打包：上沿总比下沿高，比例夹在 0..1，步数有上限', () => {
    const d = packCloudSea({ ...defaultCloudSea(), bottom: 100, top: 90, coverage: 3, opacity: -1, steps: 1000 }, 0, new Float32Array(CLOUD_FLOATS));
    expect([...d.slice(0, 3)]).toEqual([100, 101, 1]);
    expect(d[11]).toBe(0);
    expect(d[14]).toBe(96);
  });
  it('飘的距离绕着噪声的周期转，不会越来越大', () => {
    const s = { ...defaultCloudSea(), size: 100, wind: [10, -10] as [number, number] };
    const d = packCloudSea(s, 1e6 + 3, new Float32Array(CLOUD_FLOATS));
    expect(d[6]!).toBeGreaterThanOrEqual(0);
    expect(d[6]!).toBeLessThan(1600);
    expect(d[7]!).toBeGreaterThanOrEqual(0);
  });
  it('铺满的一层当中总是浓的，盖度调到 0 也一样；上沿之外没有云', () => {
    const n = 8, texels = new Uint16Array(n ** 3 * 4).map((_, i) => 0x3400 + ((i * 97) % 256) * 8), s = { ...defaultCloudSea(), bottom: 100, top: 500, coverage: 0, deck: [150, 330] as [number, number] };
    for (let i = 0; i < 200; i++) {
      expect(cloudDensity(texels, n, s, 3, i * 37, 240, i * 91)).toBeGreaterThan(0.6);
      expect(cloudDensity(texels, n, s, 3, i * 37, 501, i * 91)).toBe(0);
      expect(cloudDensity(texels, n, s, 3, i * 37, 420, i * 91)).toBe(0);
    }
  });
  it('划开的沟：一个点连不成段，当作没有；多了只取前几个', () => {
    const p: [number, number, number, number] = [1, 2, 3, 4];
    expect(packCloudSea({ ...defaultCloudSea(), wake: [p] }, 0, new Float32Array(CLOUD_FLOATS))[23]).toBe(0);
    expect(packCloudSea({ ...defaultCloudSea(), wake: Array.from({ length: 20 }, () => p) }, 0, new Float32Array(CLOUD_FLOATS))[23]).toBe(8);
  });
});
