import { describe, expect, it } from 'vitest';
import { SHAPE_INSTANCE_FLOATS } from './shaders';
import { ShapeSystem } from './shapes';

describe('屏幕形状', () => {
  it('椭圆和直条按画布像素比换算坐标、线宽、虚线、外圈；颜色原样', () => {
    const sys = new ShapeSystem();
    sys.ratio = 2;
    const l = sys.layer();
    l.begin();
    l.ellipse({ x: 10, y: 20, rx: 26, ry: 14, border: 3, stroke: [1, 0.5, 0, 0.95], fill: [1, 1, 1, 0.18], outline: { width: 1, color: [0, 0, 0, 0.35] } });
    l.line({ x0: 1, y0: 2, x1: 3, y1: 4, width: 4, color: [0.2, 0.3, 0.4, 1], dash: { on: 10, off: 6 } });
    const b = sys.build();
    expect(b.count).toBe(2);
    expect(Array.from(b.data.subarray(0, 8))).toEqual([20, 40, 52, 28, 0, 6, 0, 0]);
    expect(Array.from(b.data.subarray(8, 12)).map((v) => Math.round(v * 100) / 100)).toEqual([1, 0.5, 0, 0.95]);
    expect(b.data[20]).toBe(2);
    const o = SHAPE_INSTANCE_FLOATS;
    expect(Array.from(b.data.subarray(o, o + 8))).toEqual([2, 4, 6, 8, 1, 8, 20, 12]);
    expect(b.data[o + 20]).toBe(0);
  });

  it('没变不重传；换了像素比重算；藏起来的层不画；begin 清掉上一帧', () => {
    const sys = new ShapeSystem();
    const a = sys.layer(0);
    const b = sys.layer(1);
    a.begin();
    a.ellipse({ x: 0, y: 0, rx: 1, ry: 1, border: 1, stroke: [1, 0, 0, 1] });
    b.begin();
    b.line({ x0: 0, y0: 0, x1: 1, y1: 0, width: 1, color: [1, 1, 1, 1] });
    expect(sys.build()).toMatchObject({ count: 2, dirty: true });
    expect(sys.build().dirty).toBe(false);
    sys.ratio = 3;
    expect(sys.build()).toMatchObject({ count: 2, dirty: true });
    a.hidden = true;
    a.begin();
    a.ellipse({ x: 0, y: 0, rx: 1, ry: 1, border: 1, stroke: [1, 0, 0, 1] });
    expect(sys.build().count).toBe(1);
    b.begin();
    expect(sys.build().count).toBe(0);
    // 坐标不是有限数的不收
    a.hidden = false;
    a.begin();
    a.ellipse({ x: Number.NaN, y: 0, rx: 1, ry: 1, border: 1, stroke: [1, 0, 0, 1] });
    expect(sys.build().count).toBe(0);
    a.remove();
    expect(sys.build().count).toBe(0);
  });
});
