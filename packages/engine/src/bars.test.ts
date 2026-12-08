import { describe, expect, it } from 'vitest';
import { WorldBarSystem } from './bars';
import { BAR_INSTANCE_FLOATS } from './shaders';

const RED: [number, number, number] = [0.5, 0.25, 0.125];

describe('WorldBarSystem', () => {
  it('新加的条：可见、满值、没有护盾；宽高和颜色照给的写', () => {
    const sys = new WorldBarSystem();
    const bar = sys.add({ width: 0.06, height: 0.006, color: RED });
    const { data, count, dirty } = sys.build();
    expect(count).toBe(1);
    expect(dirty).toBe(true);
    expect(Array.from(data.subarray(0, BAR_INSTANCE_FLOATS))).toEqual([
      0, 0, 0, 1,
      Math.fround(0.06), Math.fround(0.006), 0, 0,
      1, 1, 0, 0,
      0.5, 0.25, 0.125, 0,
    ]);
    expect(bar.visible).toBe(true);
    expect(bar.elite).toBe(false);
    expect(sys.build().dirty).toBe(false);
  });

  it('setAnchor / set / setColor / elite 直接写进实例数组并标脏', () => {
    const sys = new WorldBarSystem();
    const bar = sys.add({ width: 0.06, height: 0.006, color: RED, elite: true });
    sys.build();
    bar.setAnchor(1, 2, 3);
    bar.set(0.5, 0.75, 0.25);
    bar.setColor(0.25, 0.5, 1);
    const { data, dirty } = sys.build();
    expect(dirty).toBe(true);
    expect(Array.from(data.subarray(0, 3))).toEqual([1, 2, 3]);
    expect(Array.from(data.subarray(8, 11))).toEqual([0.5, 0.75, 0.25]);
    expect(Array.from(data.subarray(12, 15))).toEqual([0.25, 0.5, 1]);
    expect(bar.elite).toBe(true);
    bar.elite = false;
    expect(sys.build().data[6]).toBe(0);
  });

  it('setOffset 写进第 7 格（size.w，投影之后往下挪的屏高比例）并标脏；新条缺省 0', () => {
    const sys = new WorldBarSystem();
    const a = sys.add({ width: 0.06, height: 0.006, color: RED });
    const b = sys.add({ width: 0.06, height: 0.004, color: RED });
    sys.build();
    b.setOffset(0.009);
    const { data, dirty } = sys.build();
    expect(dirty).toBe(true);
    expect(data[a.slot * BAR_INSTANCE_FLOATS + 7]).toBe(0);
    expect(data[b.slot * BAR_INSTANCE_FLOATS + 7]).toBe(Math.fround(0.009));
    // 行号复用时清零
    b.remove();
    const c = sys.add({ width: 0.06, height: 0.004, color: RED });
    expect(sys.build().data[c.slot * BAR_INSTANCE_FLOATS + 7]).toBe(0);
  });

  it('setSize 改宽高（第 4、5 格）并标脏；一样的值不标脏', () => {
    const sys = new WorldBarSystem();
    const bar = sys.add({ width: 0.04, height: 0.005, color: [1, 0, 0] });
    const o = bar.slot * BAR_INSTANCE_FLOATS;
    sys.build();
    bar.setSize(0.07, 0.008);
    expect([sys.data[o + 4], sys.data[o + 5]]).toEqual([Math.fround(0.07), Math.fround(0.008)]);
    expect(sys.build().dirty).toBe(true);
    bar.setSize(sys.data[o + 4]!, sys.data[o + 5]!);
    expect(sys.build().dirty).toBe(false);
  });

  it('visible = false 时不透明度写 0；再显示出来恢复原来的不透明度', () => {
    const sys = new WorldBarSystem();
    const bar = sys.add({ width: 0.06, height: 0.006, color: RED });
    bar.opacity = 0.5;
    expect(sys.build().data[3]).toBe(0.5);
    bar.visible = false;
    expect(sys.build().data[3]).toBe(0);
    bar.opacity = 0.25;
    expect(sys.build().data[3]).toBe(0);
    bar.visible = true;
    expect(sys.build().data[3]).toBe(0.25);
    bar.opacity = 7;
    expect(sys.build().data[3]).toBe(1);
  });

  it('remove 之后那一行不再画，行号给下一个新条用，数据不串', () => {
    const sys = new WorldBarSystem();
    const a = sys.add({ width: 0.06, height: 0.006, color: RED });
    const b = sys.add({ width: 0.06, height: 0.006, color: RED });
    a.set(0.1, 0.2, 0.3);
    a.remove();
    a.remove();
    expect(sys.count).toBe(1);
    expect(sys.build().data[a.slot * BAR_INSTANCE_FLOATS + 3]).toBe(0);
    // 删掉的条再改显隐不会把那一行点亮
    a.visible = true;
    expect(sys.build().data[a.slot * BAR_INSTANCE_FLOATS + 3]).toBe(0);
    const c = sys.add({ width: 0.09, height: 0.009, color: [0, 1, 0], elite: true });
    expect(c.slot).toBe(a.slot);
    const d = sys.build().data;
    const o = c.slot * BAR_INSTANCE_FLOATS;
    expect(Array.from(d.subarray(o + 8, o + 11))).toEqual([1, 1, 0]);
    expect(d[o + 3]).toBe(1);
    expect(d[o + 6]).toBe(1);
    expect(sys.count).toBe(2);
    expect(b.slot).toBe(1);
    expect(sys.build().count).toBe(2);
  });

  it('300 个条：容量自己长，各自的数据都在', () => {
    const sys = new WorldBarSystem();
    const bars = Array.from({ length: 300 }, () => sys.add({ width: 0.06, height: 0.006, color: RED }));
    bars.forEach((b, i) => b.setAnchor(i, 0, 0));
    const { data, count } = sys.build();
    expect(count).toBe(300);
    expect(sys.count).toBe(300);
    for (const i of [0, 63, 64, 127, 128, 299]) expect(data[i * BAR_INSTANCE_FLOATS]).toBe(i);
  });
});
