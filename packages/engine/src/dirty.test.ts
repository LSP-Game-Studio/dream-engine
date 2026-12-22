import { describe, expect, it } from 'vitest';
import { DirtyBlocks } from './dirty';

const runs = (d: DirtyBlocks, high = 1e6): [number, number][] => {
  const out: [number, number][] = [];
  d.flush(high, (a, n) => out.push([a, n]));
  return out;
};

describe('按块记脏', () => {
  it('隔得远的两处各传各的，中间不动的不传', () => {
    const d = new DirtyBlocks();
    d.mark(5);
    d.mark(50_000);
    expect(runs(d)).toEqual([[0, 64], [49_984, 64]]);
    expect(runs(d)).toEqual([]);
  });

  it('挨得近的并成一段；跨块的一次写全盖住；不超出用到的格数', () => {
    const d = new DirtyBlocks();
    d.mark(10);
    d.mark(200);
    expect(runs(d)).toEqual([[0, 256]]);
    d.mark(60, 10);
    expect(runs(d, 100)).toEqual([[0, 100]]);
  });
});
