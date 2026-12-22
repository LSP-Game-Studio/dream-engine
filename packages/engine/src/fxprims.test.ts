// M5 特效优化的引擎原语：特效贴图的格子表、贴图粒子、笔触（贴图带子）、贴花和地面分层。都不碰 GPU。
import { describe, expect, it } from 'vitest';
import { ParticleSystem, TrailSystem } from './fx';
import { FxAtlas, fxMips } from './fxatlas';
import { GROUND_LAYER, GroundMarkSystem } from './marks';
import { FX_CELL_FLOATS, FX_MAX_CELLS, MARK_INSTANCE_FLOATS, PARTICLE_INSTANCE_FLOATS, RIBBON_STYLE, RIBBON_VERTEX_FLOATS } from './shaders';
import { MARK_SHADER, PARTICLE_SHADER, RIBBON_SHADER } from './shaders';
import { StrokeSystem } from './strokes';

const INK: [number, number, number] = [0.02, 0.02, 0.02];
const RED: [number, number, number] = [0.5, 0.02, 0.02];
const F = RIBBON_VERTEX_FLOATS;

describe('特效贴图的格子表（FxAtlas）', () => {
  const set = {
    size: 64,
    layers: [new Uint8Array(64 * 64), new Uint8Array(64 * 64)],
    cells: {
      smoke: { layer: 1, x: 0, y: 0, w: 48, h: 48, cols: 6, rows: 6, frames: 36 },
      crack: { layer: 0, x: 16, y: 32, w: 32, h: 16 },
      ghost: { layer: 5, x: 0, y: 0, w: 8, h: 8 },
    },
  };

  it('没设贴图：编号一律 −1（调用方照 −1 传，画面退回解析形状）', () => {
    const atlas = new FxAtlas();
    expect(atlas.ready).toBe(false);
    expect(atlas.cell('crack')).toBe(-1);
    expect(atlas.frames('crack')).toBe(0);
  });

  it('名字按字典序编号（同一套贴图两次设编号相同）；格子数据是 uv 矩形 + 层 / 列 / 行 / 帧数；层不存在的丢掉', () => {
    const atlas = new FxAtlas();
    atlas.set(set);
    expect(atlas.ready).toBe(true);
    expect(atlas.cell('crack')).toBe(0);
    expect(atlas.cell('smoke')).toBe(1);
    expect(atlas.cell('ghost')).toBe(-1);
    expect(atlas.cell('nope')).toBe(-1);
    expect(Array.from(atlas.data.subarray(0, FX_CELL_FLOATS))).toEqual([0.25, 0.5, 0.5, 0.25, 0, 1, 1, 1]);
    expect(Array.from(atlas.data.subarray(FX_CELL_FLOATS, 2 * FX_CELL_FLOATS))).toEqual([0, 0, 0.75, 0.75, 1, 6, 6, 36]);
    expect(atlas.frames('smoke')).toBe(36);
    expect(atlas.aspect('crack')).toBe(2);
    expect(atlas.data.length).toBe(FX_MAX_CELLS * FX_CELL_FLOATS);
    const v = atlas.version;
    atlas.set(null);
    expect(atlas.version).toBe(v + 1);
    expect(atlas.cell('crack')).toBe(-1);
    expect(atlas.ready).toBe(false);
  });

  it('mip 链：2 × 2 取平均，一直缩到 1 × 1', () => {
    const base = new Uint8Array(16).fill(0);
    base[0] = 255;
    base[1] = 255;
    base[4] = 255;
    base[5] = 255;
    const mips = fxMips(base, 4);
    expect(mips.map((m) => m.length)).toEqual([16, 4, 1]);
    expect(Array.from(mips[1]!)).toEqual([255, 0, 0, 0]);
    expect(mips[2]![0]).toBe(64);
  });

  it('着色器：三处都在第 2 组绑特效贴图，格子表的长度写进了 WGSL', () => {
    for (const src of [PARTICLE_SHADER, RIBBON_SHADER, MARK_SHADER]) {
      expect(src).toContain('@group(2) @binding(0) var fxAtlas: texture_2d_array<f32>');
      expect(src).toContain(`array<FxCell, ${FX_MAX_CELLS}>`);
    }
  });
});

describe('贴图粒子（E1）', () => {
  it('实例多八个数：格子编号、序列帧、侵蚀起点、朝向、芯色；不写贴图 = −1（老路）', () => {
    const ps = new ParticleSystem(8);
    ps.emit({ position: [0, 0, 0], life: 1, size: 0.5, color: [1, 1, 1, 1] });
    ps.emit({ position: [1, 0, 0], life: 1, size: 0.5, color: [0.1, 0.2, 0.3, 1], sprite: 7, flip: -2, erode: 0.2, face: 'ground', core: [0.9, 0.8, 0.7] });
    const { data, count } = ps.build();
    expect(count).toBe(2);
    expect(PARTICLE_INSTANCE_FLOATS).toBe(28);
    const row = (i: number): number[] => Array.from(data.subarray(i * PARTICLE_INSTANCE_FLOATS + 16, i * PARTICLE_INSTANCE_FLOATS + 23)).map((v) => Math.round(v * 1000) / 1000);
    // 不带贴图：编号 −1、不放序列帧、不侵蚀、朝相机，芯色 = 颜色
    expect(row(0)).toEqual([-1, 0, -1, 0, 1, 1, 1]);
    expect(row(1)).toEqual([7, -2, 0.2, 1, 0.9, 0.8, 0.7]);
  });

  it('面积的账：所有粒子 (2 × 半径)² 之和（估过度绘制用）', () => {
    const ps = new ParticleSystem(8);
    ps.emit({ position: [0, 0, 0], life: 1, size: 0.5, color: [1, 1, 1, 1] });
    ps.emit({ position: [0, 0, 0], life: 1, size: 1, color: [1, 1, 1, 1] });
    ps.build();
    expect(ps.area).toBeCloseTo(1 + 4, 6);
  });

  it('池满了：高优先级的顶掉一个低优先级的老粒子；同级、更低的不喷（记进 dropped）', () => {
    const ps = new ParticleSystem(4);
    for (let i = 0; i < 4; i++) ps.emit({ position: [i, 0, 0], life: 1, size: 0.1, color: [1, 1, 1, 1], priority: 3 });
    expect(ps.count).toBe(4);
    ps.emit({ position: [9, 0, 0], life: 1, size: 0.1, color: [1, 1, 1, 1], priority: 3 });
    expect(ps.dropped).toBe(1);
    ps.emit({ position: [7, 0, 0], life: 1, size: 0.1, color: [1, 1, 1, 1], priority: 0 });
    expect(ps.count).toBe(4);
    expect(ps.evicted).toBe(1);
    const xs = Array.from({ length: 4 }, (_, i) => ps.build().data[i * PARTICLE_INSTANCE_FLOATS]);
    expect(xs).toContain(7);
    expect(xs).not.toContain(9);
  });

  it('往里收：出生在圈上、速度朝圆心；贴地往外撒：速度在水平面上', () => {
    const ps = new ParticleSystem(64);
    ps.burst({ position: [10, 1, 20], count: 16, speed: [4, 4], life: [1, 1], size: [0.1, 0.1], color: [1, 1, 1, 1], radius: 2, inward: true });
    let { data } = ps.build();
    for (let i = 0; i < 16; i++) {
      const o = i * PARTICLE_INSTANCE_FLOATS;
      const dx = data[o]! - 10;
      const dz = data[o + 2]! - 20;
      const r = Math.hypot(dx, dz);
      expect(r).toBeGreaterThan(1.5);
      expect(r).toBeLessThan(2.5);
      // 速度（实例里的拉伸方向）和"指向圆心"同向
      expect((data[o + 8]! * -dx + data[o + 10]! * -dz) / (4 * r)).toBeCloseTo(1, 4);
    }
    ps.clear();
    ps.burst({ position: [0, 1, 0], count: 16, speed: [4, 4], life: [1, 1], size: [0.1, 0.1], color: [1, 1, 1, 1], outward: true });
    ({ data } = ps.build());
    for (let i = 0; i < 16; i++) {
      const o = i * PARTICLE_INSTANCE_FLOATS;
      expect(data[o + 9]).toBe(0);
      expect(Math.hypot(data[o + 8]!, data[o + 10]!)).toBeCloseTo(4, 4);
    }
  });
});

describe('贴图刀光（E2）', () => {
  it('写了 sprite 的拖尾走样式 3：种子位是格子编号，芯色和随 u 往尾巴涨的侵蚀写在附加的四个数里', () => {
    const sys = new TrailSystem();
    const t = sys.create({ sprite: 5, color: [1, 0, 0], core: [0, 1, 0], intensity: 2, subdivisions: 1 });
    t.push([0, 0, 0], [0, 1, 0], 0.1);
    t.push([1, 0, 0], [1, 1, 0], 0);
    const { data, vertexCount } = sys.build();
    expect(vertexCount).toBe(6);
    for (let i = 0; i < 6; i++) {
      const o = i * F;
      expect(data[o + 10]).toBe(5);
      expect(data[o + 11]).toBe(RIBBON_STYLE.textured);
      expect(Array.from(data.subarray(o + 13, o + 16))).toEqual([0, 2, 0]);
      const u = data[o + 3]!;
      expect(data[o + 16]).toBeCloseTo(u * u * 0.95, 5);
    }
  });
  it("fade: 'alpha'：不侵蚀，不透明度按 (1 − u)² 落到尾巴", () => {
    const sys = new TrailSystem();
    const t = sys.create({ sprite: 5, opacity: 0.8, fade: 'alpha', subdivisions: 1, lifetime: 0.2 });
    t.push([0, 0, 0], [0, 1, 0], 0.1);
    t.push([1, 0, 0], [1, 1, 0], 0);
    const { data, vertexCount } = sys.build();
    expect(vertexCount).toBe(6);
    const seen = new Set<number>();
    for (let i = 0; i < 6; i++) {
      const o = i * F;
      const u = data[o + 3]!;
      seen.add(u);
      expect(data[o + 16]).toBe(-1);
      expect(data[o + 8]).toBeCloseTo(0.8 * (1 - u) * (1 - u), 5);
    }
    expect(seen.size).toBe(2);
  });
});

describe('笔触（StrokeSystem，E2）', () => {
  const style = { sprite: 3, color: INK, life: 0.4 };

  it('整圈的环：48 段；半径和带宽随寿命变（先快后慢）；到寿命消失', () => {
    const sys = new StrokeSystem();
    sys.arc([0, 0.1, 0], { ...style, radius: 1, radiusEnd: 3, width: 1, widthEnd: 0.5, dirX: 1, dirZ: 0, arc: Math.PI * 2, tile: 3 });
    let b = sys.build([0, 10, 10]);
    expect(b.vertexCount).toBe(48 * 6);
    // 一开始：内沿 0.5、外沿 1.5；v 0 = 内、1 = 外；u 平铺 3 遍
    expect(Math.hypot(b.data[0]!, b.data[2]!)).toBeCloseTo(0.5, 5);
    expect(Math.hypot(b.data[F]!, b.data[F + 2]!)).toBeCloseTo(1.5, 5);
    expect(b.data[4]).toBe(0);
    expect(b.data[F + 4]).toBe(1);
    expect(b.data[(48 * 6 - 1) * F + 3]).toBeCloseTo(3, 5);
    expect(b.data[11]).toBe(RIBBON_STYLE.textured);
    expect(b.data[10]).toBe(3);
    sys.update(0.2);
    b = sys.build([0, 10, 10]);
    // 一半寿命：半径走了 75%（1 → 2.5），带宽 1 → 0.625
    expect(Math.hypot(b.data[F]!, b.data[F + 2]!)).toBeCloseTo(2.5 + 0.3125, 4);
    sys.update(0.21);
    expect(sys.count).toBe(0);
    expect(sys.build([0, 10, 10]).vertexCount).toBe(0);
  });

  it('写：write 秒里从一头写到另一头（几何只建到写到的地方）；写完之后侵蚀阈值往 1 涨', () => {
    const sys = new StrokeSystem();
    sys.arc([0, 0, 0], { ...style, radius: 2, width: 1, dirX: 0, dirZ: 1, arc: Math.PI / 2, write: 0.1, erode: 0.05 });
    sys.update(0.05);
    let b = sys.build([0, 10, 10]);
    const n = b.vertexCount / 6;
    // 写到一半：最后一个顶点的 u = 0.5，侵蚀还在起点
    expect(b.data[(b.vertexCount - 1) * F + 3]).toBeCloseTo(0.5, 5);
    expect(b.data[16]).toBeCloseTo(0.05, 5);
    // 弧以朝向为中轴：起笔在朝向的右手边 45°
    const a0 = Math.atan2(b.data[2]!, b.data[0]!);
    expect(a0).toBeCloseTo(Math.PI / 2 - Math.PI / 4, 4);
    sys.update(0.05);
    b = sys.build([0, 10, 10]);
    expect(b.vertexCount / 6).toBe(n);
    expect(b.data[(b.vertexCount - 1) * F + 3]).toBeCloseTo(1, 5);
    sys.update(0.15);
    b = sys.build([0, 10, 10]);
    expect(b.data[16]!).toBeGreaterThan(0.2);
    expect(b.data[16]!).toBeLessThan(1);
  });

  it('没有贴图（sprite < 0）退回解析的画法：弧用刀光的干笔着色，线用实心光束；整体随寿命淡掉', () => {
    const sys = new StrokeSystem();
    sys.arc([0, 0, 0], { sprite: -1, color: INK, life: 1, radius: 2, width: 1, dirX: 1, dirZ: 0, arc: 1 });
    sys.line([0, 0, 0], [4, 0, 0], { sprite: -1, color: INK, life: 1, width: 0.5 });
    sys.update(0.5);
    const b = sys.build([0, 10, 10]);
    const arcVerts = b.vertexCount - 6;
    expect(b.data[11]).toBe(RIBBON_STYLE.trail);
    expect(b.data[8]).toBeCloseTo(0.9 * 0.5, 5);
    const o = arcVerts * F;
    expect(b.data[o + 11]).toBe(RIBBON_STYLE.beamSolid);
    // 光束的长宽比 = 长 ÷ 宽
    expect(b.data[o + 12]).toBeCloseTo(8, 5);
  });

  it('线：躺着的侧向在水平面上；写到哪画到哪；同时在场有上限（超了丢最旧的）', () => {
    const sys = new StrokeSystem();
    sys.line([0, 0.1, 0], [10, 0.1, 0], { ...style, width: 2, write: 0.2 });
    sys.update(0.1);
    const b = sys.build([0, 10, 10]);
    expect(b.vertexCount).toBe(6);
    // 起点左右各偏 1 米（沿 z），高度不变；终点写到一半 = x 5
    expect([b.data[0], b.data[1], Math.abs(b.data[2]!)]).toEqual([0, expect.closeTo(0.1, 5), 1]);
    expect(b.data[2 * F]).toBeCloseTo(5, 5);
    sys.max = 3;
    for (let i = 0; i < 5; i++) sys.line([i, 0, 0], [i, 0, 1], { ...style, width: 1 });
    expect(sys.count).toBe(3);
  });
});

describe('贴花、分层、双色预警（E3）', () => {
  const circle = { kind: 'circle' as const, x: 0, y: 0, radius: 1 };
  const N = MARK_INSTANCE_FLOATS;

  it('实例多八个数：内部底色 + 掺多少，贴花的格子、首领样式的纹、内部底色的上限、洇开的进度', () => {
    const sys = new GroundMarkSystem();
    sys.add(circle, { color: RED, pattern: 'telegraph', fadeIn: 0 });
    sys.add(circle, { color: RED, pattern: 'telegraph', fadeIn: 0, inner: [0.4, 0.3, 0.1], boss: 'bagua' });
    sys.add(circle, { color: INK, pattern: 'zone', fadeIn: 0, interior: 0.12, boss: 'rays' });
    const { data, count } = sys.build();
    expect(count).toBe(3);
    expect(N).toBe(24);
    const tail = (i: number): number[] => Array.from(data.subarray(i * N + 16, i * N + 23)).map((v) => Math.round(v * 1000) / 1000);
    expect(tail(0)).toEqual([0, 0, 0, 0, -1, 0, 1]);
    expect(tail(1)).toEqual([0.4, 0.3, 0.1, 1, -1, 3, 1]);
    // 区域不认首领样式的纹
    expect(tail(2)).toEqual([0, 0, 0, 0, -1, 0, 0.12]);
  });

  it('分层：按层从低到高打包，同一层里先加的先画——后加的己方区域盖不住先加的敌方预警', () => {
    const sys = new GroundMarkSystem();
    sys.add({ ...circle, x: 1 }, { color: RED, pattern: 'telegraph', fadeIn: 0, layer: GROUND_LAYER.bossTelegraph });
    sys.add({ ...circle, x: 2 }, { color: RED, pattern: 'telegraph', fadeIn: 0, layer: GROUND_LAYER.enemyTelegraph });
    sys.add({ ...circle, x: 3 }, { color: INK, pattern: 'zone', fadeIn: 0, layer: GROUND_LAYER.allyZone });
    sys.add({ ...circle, x: 4 }, { color: INK, pattern: 'decal', sprite: 0 });
    sys.add({ ...circle, x: 5 }, { color: INK, pattern: 'zone', fadeIn: 0, layer: GROUND_LAYER.allyZone });
    sys.add({ ...circle, x: 6 }, { color: INK, pattern: 'zone', fadeIn: 0 });
    const { data, count } = sys.build();
    expect(Array.from({ length: count }, (_, i) => data[i * N])).toEqual([4, 3, 5, 6, 2, 1]);
  });

  it('贴花：样式编号 7；没有贴图不画；带寿命自己淡出；同时在场 64 个封顶（超了丢最旧的）；洇开的进度随年龄走', () => {
    const sys = new GroundMarkSystem();
    sys.add(circle, { color: INK, pattern: 'decal' });
    expect(sys.build().count).toBe(0);
    sys.clear();
    const d = sys.add(circle, { color: INK, pattern: 'decal', sprite: 4, rotation: Math.PI / 2, life: 1, fade: 0.4, grow: 0.1 });
    let b = sys.build();
    expect(b.count).toBe(1);
    expect(b.data[7]).toBe(7);
    expect(b.data[20]).toBe(4);
    // 圆形的贴花：朝向位写转角
    expect(b.data[2]).toBeCloseTo(0, 5);
    expect(b.data[3]).toBeCloseTo(1, 5);
    expect(b.data[23]).toBe(0);
    sys.update(0.05);
    expect(sys.build().data[23]).toBeCloseTo(0.5, 5);
    sys.update(0.75);
    b = sys.build();
    // 0.8 秒：寿命 1 秒、淡出占最后 0.4 秒 → 已经淡了一半
    expect(b.data[11]).toBeCloseTo(0.75 * 0.5, 2);
    sys.update(0.3);
    expect(sys.count).toBe(0);
    expect(d.removed).toBe(true);
    sys.maxDecals = 4;
    const made = Array.from({ length: 6 }, (_, i) => sys.add({ ...circle, x: i }, { color: INK, pattern: 'decal', sprite: 1 }));
    expect(sys.decals).toBe(4);
    expect(made.map((m) => m.removed)).toEqual([true, true, false, false, false, false]);
    // 不是贴花的标记不占贴花的名额
    sys.add(circle, { color: RED, pattern: 'telegraph' });
    expect(sys.decals).toBe(4);
    expect(sys.count).toBe(5);
  });
});
