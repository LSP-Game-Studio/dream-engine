import { describe, expect, it } from 'vitest';
import { BeamSystem, boltPath } from './beams';
import { TrailSystem } from './fx';
import { RIBBON_STYLE, RIBBON_VERTEX_FLOATS } from './shaders';

const GOLD: [number, number, number] = [2.4, 1.7, 0.6];
const CAM: [number, number, number] = [0, 18, 18];
const F = RIBBON_VERTEX_FLOATS;

/** 第 i 个顶点的位置 */
function pos(data: Float32Array, i: number): [number, number, number] {
  return [data[i * F]!, data[i * F + 1]!, data[i * F + 2]!];
}

describe('BeamSystem', () => {
  it('一条光束出一个四边形（6 个顶点）：两端各宽 width，样式、长宽比、颜色、不透明度进顶点', () => {
    const sys = new BeamSystem();
    const b = sys.add({ color: GOLD, width: 0.4 });
    b.set(-2, 1, 0, 2, 1, 0);
    const { data, vertexCount, beams } = sys.build(CAM);
    expect(beams).toBe(1);
    expect(vertexCount).toBe(6);
    // 起点的两个角、终点的两个角
    const a0 = pos(data, 0);
    const a1 = pos(data, 1);
    const b0 = pos(data, 2);
    const b1 = pos(data, 5);
    expect(Math.hypot(a0[0] - a1[0], a0[1] - a1[1], a0[2] - a1[2])).toBeCloseTo(0.4, 5);
    expect(Math.hypot(b0[0] - b1[0], b0[1] - b1[1], b0[2] - b1[2])).toBeCloseTo(0.4, 5);
    // 中点还在端点上
    expect((a0[0] + a1[0]) / 2).toBeCloseTo(-2, 5);
    expect((b0[0] + b1[0]) / 2).toBeCloseTo(2, 5);
    // u：起点 0、终点 1；v：两侧 0 / 1
    expect([data[3], data[4]]).toEqual([0, 0]);
    expect([data[F + 3], data[F + 4]]).toEqual([0, 1]);
    expect([data[5 * F + 3], data[5 * F + 4]]).toEqual([1, 1]);
    expect(Array.from(data.subarray(5, 8))).toEqual(Array.from(new Float32Array(GOLD)));
    expect(data[8]).toBeCloseTo(0.9, 6);
    expect(data[9]).toBe(1);
    expect(data[11]).toBe(RIBBON_STYLE.beamSolid);
    expect(data[12]).toBeCloseTo(4 / 0.4, 4);
  });

  it('带子正对相机：侧向和光束的轴垂直，也和指向相机的方向垂直', () => {
    const sys = new BeamSystem();
    const b = sys.add({ color: GOLD, width: 1 });
    b.set(1, 1, -3, 4, 2, 5);
    const { data } = sys.build(CAM);
    const a0 = pos(data, 0);
    const a1 = pos(data, 1);
    const side = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]];
    const axis = [3, 1, 8];
    const toCam = [CAM[0] - 1, CAM[1] - 1, CAM[2] + 3];
    const dot = (u: number[], v: number[]): number => u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
    expect(dot(side, axis)).toBeCloseTo(0, 4);
    expect(dot(side, toCam)).toBeCloseTo(0, 4);
  });

  it('flow 样式的编号不同；半透明（additive = 0）原样带过去', () => {
    const sys = new BeamSystem();
    sys.add({ color: GOLD, width: 0.2, pattern: 'flow', additive: 0, opacity: 0.5 }).set(0, 1, 0, 3, 1, 0);
    const { data } = sys.build(CAM);
    expect(data[11]).toBe(RIBBON_STYLE.beamFlow);
    expect(data[9]).toBe(0);
    expect(data[8]).toBeCloseTo(0.5, 6);
  });

  it('没设端点（长度为 0）、宽度或不透明度为 0 的不画；remove 之后不画', () => {
    const sys = new BeamSystem();
    sys.add({ color: GOLD, width: 0.3 });
    const thin = sys.add({ color: GOLD, width: 0 });
    thin.set(0, 1, 0, 1, 1, 0);
    const clear = sys.add({ color: GOLD, width: 0.3, opacity: 0 });
    clear.set(0, 1, 0, 1, 1, 0);
    const ok = sys.add({ color: GOLD, width: 0.3 });
    ok.set(0, 1, 0, 1, 1, 0);
    expect(sys.build(CAM).beams).toBe(1);
    expect(sys.count).toBe(4);
    ok.remove();
    expect(sys.build(CAM).vertexCount).toBe(0);
    expect(sys.count).toBe(3);
  });

  it('光束正对着相机（退化）也出得了几何，没有 NaN', () => {
    const sys = new BeamSystem();
    sys.add({ color: GOLD, width: 0.3 }).set(0, 0, 0, 0, 9, 9);
    const { data, vertexCount } = sys.build(CAM);
    expect(vertexCount).toBe(6);
    for (let i = 0; i < vertexCount * F; i++) expect(Number.isFinite(data[i])).toBe(true);
    // 竖直朝上、相机在正上方
    const sys2 = new BeamSystem();
    sys2.add({ color: GOLD, width: 0.3 }).set(0, 0, 0, 0, 5, 0);
    const out = sys2.build([0, 20, 0]);
    expect(out.vertexCount).toBe(6);
    for (let i = 0; i < out.vertexCount * F; i++) expect(Number.isFinite(out.data[i])).toBe(true);
  });

  it('flash：寿命内不透明度线性衰减、宽度按开方收窄，到寿命自己消失', () => {
    const sys = new BeamSystem();
    sys.flash([0, 1, 0], [4, 1, 0], { color: GOLD, width: 0.4, opacity: 0.8, life: 0.2 });
    const width = (): number => {
      const { data } = sys.build(CAM);
      const a0 = pos(data, 0);
      const a1 = pos(data, 1);
      return Math.hypot(a0[0] - a1[0], a0[1] - a1[1], a0[2] - a1[2]);
    };
    expect(width()).toBeCloseTo(0.4, 5);
    sys.update(0.1);
    expect(sys.build(CAM).data[8]).toBeCloseTo(0.4, 5);
    expect(width()).toBeCloseTo(0.4 * Math.sqrt(0.5), 5);
    sys.update(0.11);
    expect(sys.count).toBe(0);
    expect(sys.build(CAM).vertexCount).toBe(0);
  });

  it('常驻的光束不随时间衰减；width / opacity 可以每帧改', () => {
    const sys = new BeamSystem();
    const b = sys.add({ color: GOLD, width: 0.4 });
    b.set(0, 1, 0, 4, 1, 0);
    sys.update(10);
    expect(sys.count).toBe(1);
    b.opacity = 0.3;
    b.width = 0.8;
    const { data } = sys.build(CAM);
    expect(data[8]).toBeCloseTo(0.3, 6);
    expect(data[12]).toBeCloseTo(5, 5);
  });

  it('和拖尾是同一种顶点格式：拖尾的样式位是 0', () => {
    const trails = new TrailSystem();
    const t = trails.create();
    t.push([0, 0, 0], [0, 1, 0]);
    t.push([1, 0, 0], [1, 1, 0]);
    const { data, vertexCount } = trails.build();
    expect(vertexCount).toBeGreaterThan(0);
    for (let i = 0; i < vertexCount; i++) {
      expect(data[i * F + 11]).toBe(RIBBON_STYLE.trail);
      expect(data[i * F + 12]).toBe(0);
    }
  });

  it('很多条：数组按需扩容', () => {
    const sys = new BeamSystem();
    for (let i = 0; i < 100; i++) sys.add({ color: GOLD, width: 0.2 }).set(i, 1, 0, i, 1, 3);
    const out = sys.build(CAM);
    expect(out.beams).toBe(100);
    expect(out.vertexCount).toBe(600);
    expect(out.data.length).toBeGreaterThanOrEqual(600 * F);
  });
});

describe('折线和闪电', () => {
  const cam = [0, 10, 0];
  it('折线：每段一个四边形，转角处两段接着，u 从 0 连到 1', () => {
    const s = new BeamSystem();
    const b = s.add({ color: [1, 1, 1], width: 0.2 });
    b.path([0, 0, 0, 1, 0, 0, 1, 0, 1, 2, 0, 1]);
    const { data, vertexCount, beams } = s.build(cam);
    expect(beams).toBe(1);
    expect(vertexCount).toBe(18);
    const v = (i: number): number[] => [...data.subarray(i * RIBBON_VERTEX_FLOATS, i * RIBBON_VERTEX_FLOATS + 5)];
    // 第一段的终点两个顶点 = 第二段的起点两个顶点
    expect(v(2)).toEqual(v(6));
    expect(v(5)).toEqual(v(7));
    expect(v(0)[3]).toBe(0);
    expect(v(17)[3]).toBeCloseTo(1);
    b.set(0, 0, 0, 1, 0, 0);
    expect(s.build(cam).vertexCount).toBe(6);
  });
  it('闪电：两头钉在端点上，同一个种子形状一样，歪得不过分', () => {
    const p = boltPath([0, 0, 0], [10, 0, 0], 16, 0.1, 5);
    expect([...p.subarray(0, 3)]).toEqual([0, 0, 0]);
    expect(p[48]).toBeCloseTo(10);
    expect(p[49]).toBeCloseTo(0);
    expect(boltPath([0, 0, 0], [10, 0, 0], 16, 0.1, 5)).toEqual(p);
    expect(boltPath([0, 0, 0], [10, 0, 0], 16, 0.1, 6)).not.toEqual(p);
    for (let i = 0; i <= 16; i++) expect(Math.hypot(p[i * 3 + 1]!, p[i * 3 + 2]!)).toBeLessThan(2.6);
    expect(Math.max(...p.filter((_, i) => i % 3 === 1).map(Math.abs))).toBeGreaterThan(0.1);
  });
  it('一次性的到点没；常驻的按 rate 重抖，set 挪端点', () => {
    const s = new BeamSystem();
    s.bolt([0, 0, 0], [4, 0, 0], { color: [1, 1, 1], width: 0.1, life: 0.2 });
    const b = s.bolt([0, 0, 0], [4, 0, 0], { color: [1, 1, 1], width: 0.1, rate: 10, segments: 8, branches: 3 });
    expect(b.forks).toHaveLength(3);
    const first = [...b.points!];
    s.update(0.05);
    expect([...b.points!]).toEqual(first);
    s.update(0.06);
    expect([...b.points!]).not.toEqual(first);
    s.update(0.2);
    expect(s.count).toBe(1);
    b.set(0, 1, 0, 0, 5, 0);
    expect(b.points![b.points!.length - 2]).toBeCloseTo(5);
    expect(s.build(cam).data.every(Number.isFinite)).toBe(true);
  });
});
