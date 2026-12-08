import { describe, expect, it } from 'vitest';
import { GroundMarkSystem } from './marks';
import { MARK_INSTANCE_FLOATS } from './shaders';

const RED: [number, number, number] = [0.5, 0.02, 0.02];

describe('GroundMarkSystem', () => {
  it('四种形状各自打包成一行：位置、朝向、两个参数、形状编号、样式编号', () => {
    const sys = new GroundMarkSystem();
    sys.add({ kind: 'circle', x: 1, y: 2, radius: 3 }, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    sys.add({ kind: 'ring', x: 4, y: 5, inner: 1, outer: 2.5 }, { color: RED, pattern: 'zone', fadeIn: 0 });
    sys.add({ kind: 'cone', x: 0, y: 0, radius: 6, dirX: 0, dirY: -2, halfAngleCos: 0.5 }, { color: RED, pattern: 'path', fadeIn: 0 });
    sys.add({ kind: 'rect', x: -1, y: -2, dirX: 3, dirY: 4, length: 8, width: 1.5 }, { color: RED, pattern: 'target', fadeIn: 0 });
    const { data, count } = sys.build();
    expect(count).toBe(4);
    const row = (i: number): number[] => Array.from(data.subarray(i * MARK_INSTANCE_FLOATS, i * MARK_INSTANCE_FLOATS + 8));
    expect(row(0)).toEqual([1, 2, 1, 0, 3, 0, 0, 0]);
    expect(row(1)).toEqual([4, 5, 1, 0, 1, 2.5, 1, 1]);
    // 朝向归一化
    expect(row(2)).toEqual([0, 0, 0, -1, 6, 0.5, 2, 2]);
    const r = row(3);
    expect(r[2]).toBeCloseTo(0.6, 6);
    expect(r[3]).toBeCloseTo(0.8, 6);
    expect(r.slice(4)).toEqual([8, 1.5, 3, 3]);
  });

  it('半角到 180° 的扇形按圆画；环的内外径写反了会换过来', () => {
    const sys = new GroundMarkSystem();
    sys.add({ kind: 'cone', x: 0, y: 0, radius: 2, dirX: 1, dirY: 0, halfAngleCos: -1 }, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    sys.add({ kind: 'ring', x: 0, y: 0, inner: 3, outer: 1 }, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    const { data } = sys.build();
    expect(data[6]).toBe(0);
    expect(data[MARK_INSTANCE_FLOATS + 4]).toBe(1);
    expect(data[MARK_INSTANCE_FLOATS + 5]).toBe(3);
  });

  it('颜色、不透明度、填充、种子、离地高度、受光程度进后两个 vec4；缺省不透明度 0.75、填充 0', () => {
    const sys = new GroundMarkSystem();
    sys.lift = 0.05;
    sys.lit = 0.4;
    const m = sys.add({ kind: 'circle', x: 0, y: 0, radius: 1 }, { color: RED, pattern: 'telegraph', fadeIn: 0, seed: 0.25 });
    let d = sys.build().data;
    expect(Array.from(d.subarray(8, 16))).toEqual([0.5, Math.fround(0.02), Math.fround(0.02), 0.75, 0, 0.25, Math.fround(0.05), Math.fround(0.4)]);
    m.fill = 1.7;
    m.opacity = 1;
    m.setColor(0.1, 0.2, 0.3);
    d = sys.build().data;
    // 填充钳在 0–1
    expect(d[12]).toBe(1);
    expect(d[11]).toBe(1);
    expect(d[8]).toBeCloseTo(0.1, 6);
    m.fill = -3;
    expect(sys.build().data[12]).toBe(0);
  });

  it('setShape 只拷字段：之后改传进来的对象不影响标记', () => {
    const sys = new GroundMarkSystem();
    const shape = { kind: 'circle' as const, x: 1, y: 1, radius: 2 };
    const m = sys.add(shape, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    shape.x = 99;
    expect(sys.build().data[0]).toBe(1);
    m.setShape({ kind: 'rect', x: 5, y: 6, dirX: 1, dirY: 0, length: 4, width: 1 });
    const d = sys.build().data;
    expect([d[0], d[1], d[4], d[5], d[6]]).toEqual([5, 6, 4, 1, 3]);
  });

  it('淡入：缺省 0.08 秒从 0 到满；还没开始淡入的那一帧不出实例', () => {
    const sys = new GroundMarkSystem();
    sys.add({ kind: 'circle', x: 0, y: 0, radius: 1 }, { color: RED, pattern: 'telegraph', opacity: 0.8 });
    expect(sys.build().count).toBe(0);
    sys.update(0.04);
    expect(sys.build().data[11]).toBeCloseTo(0.4, 5);
    sys.update(0.2);
    expect(sys.build().data[11]).toBeCloseTo(0.8, 5);
  });

  it('fadeOut：线性淡到 0 后自己消失；重复调用不重新计时', () => {
    const sys = new GroundMarkSystem();
    const m = sys.add({ kind: 'circle', x: 0, y: 0, radius: 1 }, { color: RED, pattern: 'telegraph', opacity: 1, fadeIn: 0 });
    m.fadeOut(0.12);
    sys.update(0.06);
    expect(sys.build().data[11]).toBeCloseTo(0.5, 5);
    m.fadeOut(0.12);
    sys.update(0.03);
    expect(sys.build().data[11]).toBeCloseTo(0.25, 5);
    sys.update(0.04);
    expect(sys.count).toBe(0);
    expect(sys.build().count).toBe(0);
  });

  it('remove 立刻生效；fadeOut(0) 等于 remove；先加的先画', () => {
    const sys = new GroundMarkSystem();
    const a = sys.add({ kind: 'circle', x: 1, y: 0, radius: 1 }, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    const b = sys.add({ kind: 'circle', x: 2, y: 0, radius: 1 }, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    sys.add({ kind: 'circle', x: 3, y: 0, radius: 1 }, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    a.remove();
    a.remove();
    let out = sys.build();
    expect(out.count).toBe(2);
    expect(out.data[0]).toBe(2);
    expect(out.data[MARK_INSTANCE_FLOATS]).toBe(3);
    b.fadeOut(0);
    out = sys.build();
    expect(out.count).toBe(1);
    expect(out.data[0]).toBe(3);
    sys.clear();
    expect(sys.count).toBe(0);
  });

  it('超过初始容量照样放得下（按 100 个同时存在设计，这里放 300 个）', () => {
    const sys = new GroundMarkSystem();
    for (let i = 0; i < 300; i++) sys.add({ kind: 'circle', x: i, y: 0, radius: 1 }, { color: RED, pattern: 'zone', fadeIn: 0 });
    const { data, count } = sys.build();
    expect(count).toBe(300);
    expect(data[299 * MARK_INSTANCE_FLOATS]).toBe(299);
  });

  it('每个标记的种子不同、和创建顺序一一对应（两次建出来的一样）', () => {
    const seeds = (): number[] => {
      const sys = new GroundMarkSystem();
      for (let i = 0; i < 5; i++) sys.add({ kind: 'circle', x: 0, y: 0, radius: 1 }, { color: RED, pattern: 'telegraph', fadeIn: 0 });
      const d = sys.build().data;
      return [0, 1, 2, 3, 4].map((i) => d[i * MARK_INSTANCE_FLOATS + 13]!);
    };
    const a = seeds();
    expect(new Set(a).size).toBe(5);
    expect(seeds()).toEqual(a);
    for (const s of a) expect(s).toBeGreaterThanOrEqual(0), expect(s).toBeLessThan(1);
  });

  it('区域的纹样：样式编号接在四种样式后面（4 液潭 5 旋涡 6 光环）；不带纹样的区域还是 1', () => {
    const sys = new GroundMarkSystem();
    const shape = { kind: 'circle', x: 0, y: 0, radius: 2 } as const;
    sys.add(shape, { color: RED, pattern: 'zone', fadeIn: 0 });
    const pool = sys.add(shape, { color: RED, pattern: 'zone', motif: 'pool', fadeIn: 0 });
    sys.add(shape, { color: RED, pattern: 'zone', motif: 'swirl', fadeIn: 0 });
    sys.add(shape, { color: RED, pattern: 'zone', motif: 'aura', fadeIn: 0 });
    const { data } = sys.build();
    expect([0, 1, 2, 3].map((i) => data[i * MARK_INSTANCE_FLOATS + 7])).toEqual([1, 4, 5, 6]);
    expect(pool.motif).toBe('pool');
    expect(pool.pattern).toBe('zone');
  });

  it('纹样只对区域有意义：写在别的样式上、或者写了不认识的纹样，都照原样式画', () => {
    const sys = new GroundMarkSystem();
    const shape = { kind: 'circle', x: 0, y: 0, radius: 2 } as const;
    const t = sys.add(shape, { color: RED, pattern: 'telegraph', motif: 'pool', fadeIn: 0 });
    sys.add(shape, { color: RED, pattern: 'path', motif: 'aura', fadeIn: 0 });
    const odd = sys.add(shape, { color: RED, pattern: 'zone', motif: 'lava' as never, fadeIn: 0 });
    const { data } = sys.build();
    expect([0, 1, 2].map((i) => data[i * MARK_INSTANCE_FLOATS + 7])).toEqual([0, 2, 1]);
    expect(t.motif).toBeUndefined();
    expect(odd.motif).toBeUndefined();
  });

  it('motifs 列出支持的纹样（客户端只传列在里面的）', () => {
    expect([...new GroundMarkSystem().motifs].sort()).toEqual(['aura', 'pool', 'swirl']);
  });
});
