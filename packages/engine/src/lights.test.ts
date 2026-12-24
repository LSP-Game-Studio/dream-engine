import { describe, expect, it } from 'vitest';
import { LIGHT_GRID_FLOATS, LIGHT_GRID_LENGTH, PointLightSystem, packLightGrid } from './lights';
import { FRAME, FRAME_FLOATS, LIGHT_CELL_COUNT_BITS, LIGHT_GRID, LIGHT_GRID_U32, MAX_POINT_LIGHTS, POINT_LIGHT_FLOATS } from './shaders';

const WARM: [number, number, number] = [1, 0.5, 0.25];

describe('PointLightSystem', () => {
  it('帧 uniform 里只留分格的取景；上限够一场灯会用', () => {
    // 灯和格子的内容在存储缓冲里；帧 uniform 末尾是分格的两个 vec4（原点和每米几格、各方向几格）
    expect(FRAME.env + 4).toBe(FRAME.lightGrid);
    expect(FRAME.lightGrid + 4).toBe(FRAME.lightGridSize);
    expect(LIGHT_GRID_FLOATS).toBe(8);
    expect(FRAME.lightGrid + LIGHT_GRID_FLOATS).toBeLessThanOrEqual(FRAME_FLOATS);
    expect(FRAME.outlineFar + 4).toBe(FRAME.env);
    expect(new PointLightSystem().max).toBe(MAX_POINT_LIGHTS);
    expect(MAX_POINT_LIGHTS).toBeGreaterThanOrEqual(512);
    expect(LIGHT_GRID_LENGTH).toBe(LIGHT_GRID_U32);
  });

  it('pack：位置、半径、颜色 × 亮度', () => {
    const sys = new PointLightSystem();
    const l = sys.add({ position: [1, 2, 3], color: WARM, intensity: 2, radius: 6 });
    const out = new Float32Array(32);
    expect(sys.pack([0, 0, 0], out, 8)).toBe(1);
    expect(Array.from(out.subarray(8, 16))).toEqual([1, 2, 3, 6, 2, 1, 0.5, 0]);
    l.setPosition(4, 5, 6);
    l.intensity = 0.5;
    sys.strength = 2;
    sys.pack([0, 0, 0], out, 0);
    expect(Array.from(out.subarray(0, 7))).toEqual([4, 5, 6, 6, 1, 0.5, 0.25]);
  });

  it('补光：第八个数是 −1，点了 shadow 也不投影', () => {
    const sys = new PointLightSystem(), out = new Float32Array(8);
    const l = sys.add({ position: [0, 1, 0], color: WARM, intensity: 1, radius: 5, fill: true, shadow: true });
    expect(l.shadow).toBe(false);
    sys.pack([0, 0, 0], out, 0);
    expect(out[7]).toBe(-1);
  });

  it('亮度为 0、半径为 0 的灯不占名额；remove 之后不再出现', () => {
    const sys = new PointLightSystem();
    const a = sys.add({ position: [0, 1, 0], color: WARM, intensity: 0, radius: 5 });
    sys.add({ position: [0, 1, 0], color: WARM, intensity: 1, radius: 0 });
    const c = sys.add({ position: [0, 1, 0], color: WARM, intensity: 1, radius: 5 });
    const out = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(1);
    a.intensity = 1;
    expect(sys.pack([0, 0, 0], out, 0)).toBe(2);
    c.remove();
    c.remove();
    expect(sys.pack([0, 0, 0], out, 0)).toBe(1);
    expect(sys.count).toBe(2);
  });

  it('闪光按 (1 − 年龄 / 寿命)² 衰减，到寿命自己消失', () => {
    const sys = new PointLightSystem();
    sys.flash({ position: [0, 1, 0], color: [1, 1, 1], intensity: 4, radius: 5, life: 0.2 });
    const out = new Float32Array(16);
    sys.pack([0, 0, 0], out, 0);
    expect(out[4]).toBeCloseTo(4, 5);
    sys.update(0.1);
    sys.pack([0, 0, 0], out, 0);
    expect(out[4]).toBeCloseTo(1, 5);
    sys.update(0.05);
    sys.pack([0, 0, 0], out, 0);
    expect(out[4]).toBeCloseTo(0.25, 5);
    sys.update(0.06);
    expect(sys.count).toBe(0);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(0);
  });

  it('常驻的灯不随 update 衰减', () => {
    const sys = new PointLightSystem();
    sys.add({ position: [0, 1, 0], color: [1, 1, 1], intensity: 1.5, radius: 5 });
    for (let i = 0; i < 600; i++) sys.update(1 / 60);
    const out = new Float32Array(8);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(1);
    expect(out[4]).toBeCloseTo(1.5, 6);
  });

  it('没超过上限：全部生效，次序是加入的次序，和注视点在哪无关（镜头走动时写出来的数不变）', () => {
    const sys = new PointLightSystem();
    const xs = Array.from({ length: 600 }, (_, i) => ((i * 17) % 600) * 3);
    for (const x of xs) sys.add({ position: [x, 0, 0], color: WARM, intensity: 1, radius: 2 });
    const a = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    const b = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    expect(sys.pack([30, 0, 0], a, 0)).toBe(600);
    expect(sys.pack([-900, 5, 40], b, 0)).toBe(600);
    expect(Array.from({ length: 600 }, (_, i) => a[i * POINT_LIGHT_FLOATS]!)).toEqual(xs);
    expect(Array.from(b)).toEqual(Array.from(a));
  });

  it('超过上限：按"到注视点的距离 − 半径"留下最近的 max 盏，次序还是加入的次序', () => {
    const sys = new PointLightSystem();
    // 上限的两倍半那么多盏沿 x 轴排开，乱序加入
    const total = MAX_POINT_LIGHTS * 2 + MAX_POINT_LIGHTS / 2 + 1;
    const xs = Array.from({ length: total }, (_, i) => ((i * 1009) % total) * 3);
    expect(new Set(xs).size).toBe(total);
    for (const x of xs) sys.add({ position: [x, 0, 0], color: WARM, intensity: 1, radius: 2 });
    const out = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    const focus = total * 1.5 + 0.7;
    const n = sys.pack([focus, 0, 0], out, 0);
    expect(n).toBe(MAX_POINT_LIGHTS);
    const picked = Array.from({ length: n }, (_, i) => out[i * POINT_LIGHT_FLOATS]!);
    const nearest = new Set(xs.slice().sort((a, b) => Math.abs(a - focus) - Math.abs(b - focus)).slice(0, MAX_POINT_LIGHTS));
    expect(picked).toEqual(xs.filter((x) => nearest.has(x)));
    expect(sys.count).toBe(total);
    // 注视点挪到另一头：换成那一头的灯
    sys.pack([0, 0, 0], out, 0);
    const far = Array.from({ length: n }, (_, i) => out[i * POINT_LIGHT_FLOATS]!);
    expect(Math.max(...far)).toBe((MAX_POINT_LIGHTS - 1) * 3);
  });

  it('超过上限、得分一样的灯：先加的优先，正好留下 max 盏', () => {
    const sys = new PointLightSystem();
    for (let i = 0; i < MAX_POINT_LIGHTS + 40; i++) sys.add({ position: [0, 0, 0], color: [i, 0, 0], intensity: 1, radius: 2 });
    const out = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    expect(sys.pack([5, 0, 0], out, 0)).toBe(MAX_POINT_LIGHTS);
    for (let i = 0; i < MAX_POINT_LIGHTS; i++) expect(out[i * POINT_LIGHT_FLOATS + 4]).toBe(i);
  });

  it('半径大的灯离得远也排得上：比的是光照得到的边缘', () => {
    const sys = new PointLightSystem();
    for (let i = 0; i < MAX_POINT_LIGHTS; i++) sys.add({ position: [10 + i, 0, 0], color: WARM, intensity: 1, radius: 1 });
    sys.add({ position: [MAX_POINT_LIGHTS + 40, 0, 0], color: [0, 0, 9], intensity: 1, radius: MAX_POINT_LIGHTS + 35 });
    const out = new Float32Array(MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS);
    expect(sys.pack([0, 0, 0], out, 0)).toBe(MAX_POINT_LIGHTS);
    // 那盏大灯的得分是 5，比谁都小：留下了（最后加的，排在最后），挤掉的是最远的那盏小灯
    const last = (MAX_POINT_LIGHTS - 1) * POINT_LIGHT_FLOATS;
    expect(out[last]).toBe(MAX_POINT_LIGHTS + 40);
    expect(out[last + 6]).toBe(9);
    expect(out[last - POINT_LIGHT_FLOATS]).toBe(10 + MAX_POINT_LIGHTS - 2);
  });
});

describe('点光的分格', () => {
  const G = MAX_POINT_LIGHTS * POINT_LIGHT_FLOATS;
  const fresh = (): { out: Float32Array; cells: Uint32Array } => ({ out: new Float32Array(G + LIGHT_GRID_FLOATS), cells: new Uint32Array(LIGHT_GRID_U32) });
  /** 着色器里查格子的那几步（单精度）：返回这一格的灯的下标 */
  const lightsAt = (out: Float32Array, cells: Uint32Array, x: number, z: number): number[] => {
    const gx = Math.fround(Math.fround(Math.fround(x) - out[G]!) * out[G + 2]!);
    const gz = Math.fround(Math.fround(Math.fround(z) - out[G + 1]!) * out[G + 3]!);
    if (gx < 0 || gz < 0 || gx >= out[G + 4]! || gz >= out[G + 5]!) return [];
    const c = cells[Math.floor(gz) * out[G + 4]! + Math.floor(gx)]!;
    const start = c >>> LIGHT_CELL_COUNT_BITS;
    const count = c & ((1 << LIGHT_CELL_COUNT_BITS) - 1);
    return Array.from(cells.subarray(start, start + count));
  };
  /** 可重复的随机数 */
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  it('照得到一个点的灯都在那一格里（随机的灯和点；不漏），格子里的下标从小到大、不重复', () => {
    const rand = rng(7);
    for (let round = 0; round < 40; round++) {
      // 前一半是十几盏的小场面，后一半是几百盏
      const count = round < 20 ? 1 + Math.floor(rand() * 16) : 100 + Math.floor(rand() * 700);
      const spread = round < 20 ? 60 : 600;
      const { out, cells } = fresh();
      for (let i = 0; i < count; i++) {
        const o = i * POINT_LIGHT_FLOATS;
        out[o] = (rand() - 0.5) * spread;
        out[o + 1] = rand() * 4;
        out[o + 2] = (rand() - 0.5) * spread;
        out[o + 3] = 0.5 + rand() * 14;
      }
      const used = packLightGrid(out, count, out, G, cells);
      expect(used).toBeLessThanOrEqual(LIGHT_GRID_U32);
      expect(out[G + 4]).toBeLessThanOrEqual(LIGHT_GRID);
      expect(out[G + 5]).toBeLessThanOrEqual(LIGHT_GRID);
      for (let k = 0; k < 400; k++) {
        const x = (rand() - 0.5) * spread * 1.5;
        const y = rand() * 6 - 1;
        const z = (rand() - 0.5) * spread * 1.5;
        const list = lightsAt(out, cells, x, z);
        for (let i = 1; i < list.length; i++) expect(list[i]!).toBeGreaterThan(list[i - 1]!);
        for (const i of list) expect(i).toBeLessThan(count);
        const has = new Set(list);
        for (let i = 0; i < count; i++) {
          const o = i * POINT_LIGHT_FLOATS;
          const d = Math.hypot(out[o]! - x, out[o + 1]! - y, out[o + 2]! - z);
          if (d < out[o + 3]!) expect(has.has(i), `第 ${round} 轮第 ${i} 盏`).toBe(true);
        }
      }
    }
  });

  it('离得远的灯不在格子里（真的省了：两盏隔得很远的灯，各自脚下只有自己）', () => {
    const { out, cells } = fresh();
    out.set([-20, 1, 0, 3], 0);
    out.set([20, 1, 0, 3], POINT_LIGHT_FLOATS);
    packLightGrid(out, 2, out, G, cells);
    expect(lightsAt(out, cells, -20, 0)).toEqual([0]);
    expect(lightsAt(out, cells, 20, 0)).toEqual([1]);
    expect(lightsAt(out, cells, 0, 0)).toEqual([]);
    // 格子外面：哪盏都照不到
    expect(lightsAt(out, cells, 100, 0)).toEqual([]);
  });

  it('一条街的灯笼（上限那么多盏，每隔 4 米一盏、半径 10 米）：每个像素只算附近的十来盏', () => {
    const { out, cells } = fresh();
    // 32 条街，每条 32 盏
    for (let i = 0; i < MAX_POINT_LIGHTS; i++) out.set([(i % 32) * 4, 3, Math.floor(i / 32) * 60, 10], i * POINT_LIGHT_FLOATS);
    packLightGrid(out, MAX_POINT_LIGHTS, out, G, cells);
    let worst = 0;
    for (let x = -5; x < 130; x += 3.1) for (let z = -5; z < 1870; z += 7.3) worst = Math.max(worst, lightsAt(out, cells, x, z).length);
    // 真照得到一个点的最多 5 盏（± 10 米里每 4 米一盏）；格子是保守的，但不该到几十盏
    expect(worst).toBeGreaterThanOrEqual(5);
    expect(worst).toBeLessThanOrEqual(12);
  });

  it('很多大灯叠在一起：下标表放不下时把格子放大，照样不漏', () => {
    const { out, cells } = fresh();
    // 一盏小灯把平均半径压低不了多少；上限那么多盏半径 200 米的灯挤在 1 公里见方里
    for (let i = 0; i < MAX_POINT_LIGHTS; i++) out.set([(i % 32) * 30, 3, Math.floor(i / 32) * 30, i === 0 ? 1 : 200], i * POINT_LIGHT_FLOATS);
    const used = packLightGrid(out, MAX_POINT_LIGHTS, out, G, cells);
    expect(used).toBeLessThanOrEqual(LIGHT_GRID_U32);
    const list = new Set(lightsAt(out, cells, 480, 480));
    for (let i = 1; i < MAX_POINT_LIGHTS; i++) {
      if (Math.hypot((i % 32) * 30 - 480, Math.floor(i / 32) * 30 - 480) < 200) expect(list.has(i)).toBe(true);
    }
    // 小的下标表（调用方给的缓冲小）：一直放大到一格，全部的灯
    const small = new Uint32Array(MAX_POINT_LIGHTS + 1);
    expect(packLightGrid(out, MAX_POINT_LIGHTS, out, G, small)).toBe(MAX_POINT_LIGHTS + 1);
    expect([out[G + 4], out[G + 5]]).toEqual([1, 1]);
    expect(lightsAt(out, small, 480, 480).length).toBe(MAX_POINT_LIGHTS);
  });

  it('没有灯：0 格，哪里都是 0 盏；不分格（all）：每个像素都是全部的灯', () => {
    const { out, cells } = fresh();
    out.fill(9, G);
    expect(packLightGrid(out, 0, out, G, cells)).toBe(0);
    expect(Array.from(out.subarray(G))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(lightsAt(out, cells, 3, 4)).toEqual([]);
    out.set([5, 1, 5, 2], 0);
    out.set([-5, 1, -5, 2], POINT_LIGHT_FLOATS);
    out.set([0, 1, 9, 2], 2 * POINT_LIGHT_FLOATS);
    expect(packLightGrid(out, 3, out, G, cells, true)).toBe(4);
    for (const [x, z] of [[0, 0], [500, -500], [5, 5]] as const) expect(lightsAt(out, cells, x, z)).toEqual([0, 1, 2]);
  });
});

describe('收拢的灯', () => {
  const w = (o: { focus?: number; fill?: boolean }): number => {
    const sys = new PointLightSystem(), out = new Float32Array(8);
    sys.add({ position: [0, 0, 0], color: WARM, intensity: 1, radius: 5, ...o });
    sys.pack([0, 0, 0], out, 0);
    return out[7]!;
  };
  it('focus 放在投影名额那一格的小数里：不给就是原来的数，补光不带，永远不到"有投影"的 0.5', () => {
    expect(w({})).toBe(0);
    expect(w({ focus: 1 })).toBeCloseTo(0.4, 5);
    expect(w({ focus: 9 })).toBeLessThan(0.5);
    expect(w({ focus: 1, fill: true })).toBe(-1);
  });
});
