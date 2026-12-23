import { describe, expect, it } from 'vitest';
import { defaultCloudSea, packCloudSea } from './cloudsea';

describe('云海的设置', () => {
  it('缺省是关的', () => expect(defaultCloudSea().enabled).toBe(false));
  it('打包：上沿总比下沿高，比例夹在 0..1，步数有上限', () => {
    const d = packCloudSea({ ...defaultCloudSea(), bottom: 100, top: 90, coverage: 3, opacity: -1, steps: 1000 }, 0, new Float32Array(24));
    expect([...d.slice(0, 3)]).toEqual([100, 101, 1]);
    expect(d[11]).toBe(0);
    expect(d[14]).toBe(96);
  });
  it('飘的距离绕着噪声的周期转，不会越来越大', () => {
    const s = { ...defaultCloudSea(), size: 100, wind: [10, -10] as [number, number] };
    const d = packCloudSea(s, 1e6 + 3, new Float32Array(24));
    expect(d[6]!).toBeGreaterThanOrEqual(0);
    expect(d[6]!).toBeLessThan(1600);
    expect(d[7]!).toBeGreaterThanOrEqual(0);
  });
});
