import { describe, expect, it } from 'vitest';
import { WATER_SHADER } from './shaders';
import {
  DEFAULT_WATER_LOOK,
  MAX_RIPPLES,
  WATER_FLOATS,
  WATER_PARAM_ROWS,
  WATER_TIERS,
  WaterState,
  buildWaterField,
  buildWaterMesh,
  fromHalf,
  meshAxis,
  packWaterField,
  sampleWaterField,
  tideOffset,
  toHalf,
  WAVES,
  waveAtten,
  waveField,
} from './water';

/** 一片斜着的岸：x < 0 是陆地，x > 0 是水（到岸距离 = x），水深随 x 加深 */
function slopeField() {
  return buildWaterField([-10, 10, -6, 6], 0.5, (x) => [x, x / 10, 1]);
}

describe('水面：起伏', () => {
  it('偏导和数值差分一致（着色器拿它算法线，漂浮物拿它算倾斜）', () => {
    const look = { waveLength: 4.5, waveSpeed: 0.8 };
    for (const [x, z, t] of [
      [0, 0, 0],
      [3.3, -1.2, 2.5],
      [-7.1, 4.4, 11.9],
    ] as const) {
      const e = 1e-4;
      const [, dx, dz] = waveField(look, x, z, t);
      const nx = (waveField(look, x + e, z, t)[0] - waveField(look, x - e, z, t)[0]) / (2 * e);
      const nz = (waveField(look, x, z + e, t)[0] - waveField(look, x, z - e, t)[0]) / (2 * e);
      expect(dx).toBeCloseTo(nx, 4);
      expect(dz).toBeCloseTo(nz, 4);
    }
  });

  it('单位振幅：三道波叠起来不超过 1', () => {
    let max = 0;
    for (let i = 0; i < 400; i++) max = Math.max(max, Math.abs(waveField(DEFAULT_WATER_LOOK, i * 0.37, i * 0.91, i * 0.13)[0]));
    expect(max).toBeLessThanOrEqual(1 + 1e-9);
    expect(max).toBeGreaterThan(0.5);
  });

  it('会动：同一点不同时刻高度不同', () => {
    const a = waveField(DEFAULT_WATER_LOOK, 1, 2, 0)[0];
    const b = waveField(DEFAULT_WATER_LOOK, 1, 2, 0.7)[0];
    expect(Math.abs(a - b)).toBeGreaterThan(1e-3);
  });

  it('离岸压平：岸边 0.3 米以内不起伏，2.5 米以外全幅', () => {
    expect(waveAtten(0)).toBe(0);
    expect(waveAtten(0.3)).toBe(0);
    expect(waveAtten(2.5)).toBeCloseTo(1);
    expect(waveAtten(1.4)).toBeGreaterThan(0.3);
    expect(waveAtten(1.4)).toBeLessThan(0.7);
  });

  it('涨落：在 ±幅度 之间，一个周期回到原处', () => {
    const look = { tideAmplitude: 0.12, tidePeriod: 6 };
    expect(tideOffset(look, 0)).toBeCloseTo(0);
    expect(tideOffset(look, 1.5)).toBeCloseTo(0.12);
    expect(tideOffset(look, 4.5)).toBeCloseTo(-0.12);
    expect(tideOffset(look, 6 + 1.234)).toBeCloseTo(tideOffset(look, 1.234));
  });
});

describe('水面：场', () => {
  it('建场：格点上是取样函数的值；双线性；场外按边上的值', () => {
    const f = slopeField();
    expect(f.cols).toBe(41);
    expect(f.rows).toBe(25);
    expect(sampleWaterField(f, 0, 0)).toBeCloseTo(0);
    expect(sampleWaterField(f, 2.25, 1.1)).toBeCloseTo(2.25);
    expect(sampleWaterField(f, 2.25, 1.1, 1)).toBeCloseTo(0.225);
    expect(sampleWaterField(f, 99, 0)).toBeCloseTo(10);
    expect(sampleWaterField(f, -99, 99)).toBeCloseTo(-10);
  });

  it('视觉水深、外海程度夹在 0–1', () => {
    const f = buildWaterField([0, 2, 0, 2], 1, () => [5, 3, -1]);
    for (let i = 0; i < f.cols * f.rows; i++) {
      expect(f.data[i * 4 + 1]).toBe(1);
      expect(f.data[i * 4 + 2]).toBe(0);
    }
  });

  it('半精度：常见的距离、0–1 的量来回一趟误差很小；溢出到无穷', () => {
    for (const v of [0, 1, -1, 0.5, 0.123, -3.75, 7.9, 1e-5, 2048]) expect(Math.abs(fromHalf(toHalf(v)) - v)).toBeLessThanOrEqual(Math.abs(v) * 5e-4 + 1e-6);
    expect(fromHalf(toHalf(1e6))).toBe(Infinity);
    expect(toHalf(1)).toBe(0x3c00);
    expect(toHalf(-2)).toBe(0xc000);
    const packed = packWaterField(slopeField());
    expect(packed.length).toBe(41 * 25 * 4);
  });
});

describe('水面：网格', () => {
  it('一列坐标：场里等距，外面越来越疏、铺到 far；单调', () => {
    const a = meshAxis(0, 10, 1, 120);
    expect(a.coords[0]).toBeCloseTo(-120);
    expect(a.coords[a.coords.length - 1]).toBeCloseTo(130);
    for (let i = 1; i < a.coords.length; i++) expect(a.coords[i]!).toBeGreaterThan(a.coords[i - 1]!);
    expect(a.inside.filter((x) => x).length).toBe(11);
    // 外面的格子不到 20 个（几何级数），手机上三角形数可控
    expect(a.coords.length - 11).toBeLessThan(20);
  });

  it('网格：场里起伏权重 1、外面一圈 0.5、再外面 0；三角形从上往下看是逆时针', () => {
    const f = slopeField();
    const m = buildWaterMesh({ field: f, level: -0.1, meshStep: 1, far: 100, landCull: -1 });
    expect(m.vertices.length).toBe(m.cols * m.rows * 3);
    expect(m.indices.length).toBe((m.cols - 1) * (m.rows - 1) * 6);
    const at = (x: number, z: number): number => {
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < m.cols * m.rows; i++) {
        const d = Math.hypot(m.vertices[i * 3]! - x, m.vertices[i * 3 + 1]! - z);
        if (d < bd) {
          bd = d;
          best = m.vertices[i * 3 + 2]!;
        }
      }
      return best;
    };
    expect(at(0, 0)).toBe(1);
    expect(at(10, 6)).toBe(1);
    expect(at(-80, 0)).toBe(0);
    // 逆时针（从 +y 往下看，x 向右、z 向下的屏幕上）：叉积的 y 分量为正
    for (let t = 0; t < 30; t++) {
      const [a, b, c] = [m.indices[t * 3]!, m.indices[t * 3 + 1]!, m.indices[t * 3 + 2]!];
      const ax = m.vertices[a * 3]!, az = m.vertices[a * 3 + 1]!;
      const bx = m.vertices[b * 3]!, bz = m.vertices[b * 3 + 1]!;
      const cx = m.vertices[c * 3]!, cz = m.vertices[c * 3 + 1]!;
      const cy = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      expect(cy).toBeGreaterThan(0);
    }
  });

  it('整格都在岸上的不出三角形：留下的每一格都碰得到离水线 2 米以内的地方，水里和水线附近一格不少', () => {
    const f = slopeField();
    const full = buildWaterMesh({ field: f, level: 0, meshStep: 1, far: 100, landCull: -1 });
    const m = buildWaterMesh({ field: f, level: 0, meshStep: 1, far: 100 });
    expect(m.vertices).toEqual(full.vertices);
    expect(m.indices.length).toBeLessThan(full.indices.length * 0.7);
    const quad = (ix: Uint32Array, q: number): [number, number, number, number] => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = 0; k < 6; k++) {
        const v = ix[q * 6 + k]!;
        x0 = Math.min(x0, full.vertices[v * 3]!);
        x1 = Math.max(x1, full.vertices[v * 3]!);
        z0 = Math.min(z0, full.vertices[v * 3 + 1]!);
        z1 = Math.max(z1, full.vertices[v * 3 + 1]!);
      }
      return [x0, x1, z0, z1];
    };
    const kept = new Set<string>();
    for (let q = 0; q < m.indices.length / 6; q++) {
      const r = quad(m.indices, q);
      // 到岸距离 = x：这一格最靠水的一边离水线不到 2 米
      expect(r[1]).toBeGreaterThanOrEqual(-2 - 1e-6);
      kept.add(r.join(','));
    }
    // 反过来：没裁时的每一格，只要有一点离水线不到 2 米（x1 ≥ −2），就都还在
    let need = 0;
    for (let q = 0; q < full.indices.length / 6; q++) {
      const r = quad(full.indices, q);
      if (r[1] < -2 - 1e-6) continue;
      need++;
      expect(kept.has(r.join(','))).toBe(true);
    }
    expect(kept.size).toBe(need);
    // 裁得宽一点（湿沙带宽的游戏）留得多；整片都是岸时留一个三角形（缓冲不能空）
    expect(buildWaterMesh({ field: f, level: 0, meshStep: 1, far: 100, landCull: 6 }).indices.length).toBeGreaterThan(m.indices.length);
    const land = buildWaterField([0, 10, 0, 10], 1, () => [-5, 0, 0]);
    expect(buildWaterMesh({ field: land, level: 0 }).indices.length).toBe(3);
  });

  it('场外的大格子按夹到场边上的那一段判断：边上有水的那一侧一格不裁', () => {
    // 岸线沿 z 方向弯：x > 3·sin(z) 是水。场的 +x 边全是水、−x 边全是岸
    const f = buildWaterField([-10, 10, -6, 6], 0.5, (x, z) => [x - 3 * Math.sin(z), 0.5, 1]);
    const m = buildWaterMesh({ field: f, level: 0, meshStep: 1, far: 100 });
    let west = 0;
    let east = 0;
    for (let t = 0; t < m.indices.length / 3; t++) {
      const xs = [0, 1, 2].map((k) => m.vertices[m.indices[t * 3 + k]! * 3]!);
      if (Math.max(...xs) <= -10) west++;
      if (Math.min(...xs) >= 10) east++;
    }
    expect(west).toBe(0);
    const full = buildWaterMesh({ field: f, level: 0, meshStep: 1, far: 100, landCull: -1 });
    let eastFull = 0;
    for (let t = 0; t < full.indices.length / 3; t++) if (Math.min(...[0, 1, 2].map((k) => full.vertices[full.indices[t * 3 + k]! * 3]!)) >= 10) eastFull++;
    expect(east).toBe(eastFull);
  });

  it('预算：战场那么大的一片（50 × 40 米、1 米一格）连外圈不到 5 千个顶点（1 万个三角形）', () => {
    const f = buildWaterField([0, 50, 0, 40], 0.25, () => [1, 0, 0]);
    const m = buildWaterMesh({ field: f, level: 0 });
    expect(m.cols * m.rows).toBeLessThan(5000);
  });
});

describe('水面：状态和 uniform', () => {
  it('涟漪：满了丢掉多的；方向归一；beginRipples 清空', () => {
    const w = new WaterState();
    for (let i = 0; i < MAX_RIPPLES + 3; i++) w.ripple(i, 0, 0.4, 0.8, 3, 4, i);
    expect(w.rippleCount).toBe(MAX_RIPPLES);
    expect(w.ripples[4]).toBeCloseTo(0.6);
    expect(w.ripples[5]).toBeCloseTo(0.8);
    expect(w.ripples[6]).toBe(1);
    w.beginRipples();
    expect(w.rippleCount).toBe(0);
  });

  it('打包：场的原点和格距、水面高度、时钟、涨落、涟漪个数和涟漪数据都在约定的位置', () => {
    const w = new WaterState();
    const f = slopeField();
    w.surface = { field: f, level: -0.12 };
    w.look.tideAmplitude = 0.1;
    w.look.tidePeriod = 4;
    w.ripple(3, 4, 0.5, 1);
    const out = w.pack(new Float32Array(WATER_FLOATS), 1);
    expect(out[0]).toBeCloseTo(-10);
    expect(out[1]).toBeCloseTo(-6);
    expect(out[2]).toBeCloseTo(2);
    expect(out[4]).toBeCloseTo(-0.12);
    expect(out[5]).toBe(1);
    expect(out[6]).toBeCloseTo(0.1);
    expect(out[7]).toBeCloseTo(0.1);
    expect(out[14 * 4 + 2]).toBe(1);
    expect(out[WATER_PARAM_ROWS * 4]).toBe(3);
    expect(out[WATER_PARAM_ROWS * 4 + 1]).toBe(4);
  });

  it('平移（offset）：场的原点跟着挪、网格的平移量在第 15 行；取样和漂浮物按挪过之后的位置；不给 = 不挪', () => {
    const w = new WaterState();
    const f = slopeField();
    const s: { field: typeof f; level: number; offset?: [number, number] } = { field: f, level: -0.12 };
    w.surface = s;
    const base = w.pack(new Float32Array(WATER_FLOATS), 1).slice();
    expect([base[60], base[61]]).toEqual([0, 0]);
    s.offset = [64, -3];
    const out = w.pack(new Float32Array(WATER_FLOATS), 1);
    expect(out[0]).toBeCloseTo(-10 + 64);
    expect(out[1]).toBeCloseTo(-6 - 3);
    expect(out[2]).toBeCloseTo(2);
    expect([out[60], out[61], out[62], out[63]]).toEqual([64, -3, 0, 0]);
    // 别的行不变
    for (let i = 4; i < 60; i++) expect(out[i]).toBe(base[i]);
    // 世界里 (64 + x, z − 3) 这一点就是没挪时的 (x, z)
    const moved = w.sample(64 + 4, 1 - 3)!;
    s.offset = [0, 0];
    expect(moved).toEqual(w.sample(4, 1)!);
    s.offset = [64, -3];
    // 漂浮物：离岸压平按挪过的场，浪按世界坐标（不跟着挪）
    const amp = w.look.waveHeight * waveAtten(sampleWaterField(f, 8, 1, 0));
    expect(w.surfaceAt(72, -2, 0.7)![0]).toBeCloseTo(-0.12 + waveField(w.look, 72, -2, 0.7)[0] * amp, 9);
    expect(WATER_SHADER).toContain('in.v.xy + water.shift.xy');
  });

  it('半精度打包：三十万个数（一片大水面）在几毫秒里打完，和逐个 toHalf 一致', () => {
    const f = buildWaterField([0, 192, 0, 92], 0.5, (x, z) => [Math.sin(x * 0.3) * 6 + z * 0.1 - 4, 0.37, 1]);
    const t0 = performance.now();
    const packed = packWaterField(f);
    const ms = performance.now() - t0;
    expect(packed.length).toBe(f.cols * f.rows * 4);
    for (let i = 0; i < packed.length; i += 997) expect(packed[i]).toBe(toHalf(f.data[i]!));
    // 原来每次调用新建两个数组：这一片要 75 毫秒左右。留十倍的余量给慢机器
    expect(ms).toBeLessThan(40);
  });

  it('漂浮物：水面高度 = 水位 + 起伏 × 离岸压平；岸边不动', () => {
    const w = new WaterState();
    w.surface = { field: slopeField(), level: -0.12 };
    expect(w.surfaceAt(-5, 0, 3)![0]).toBeCloseTo(-0.12);
    expect(w.surfaceAt(0.2, 0, 3)![0]).toBeCloseTo(-0.12);
    const far = [0, 0.4, 0.8, 1.2].map((t) => w.surfaceAt(8, 1, t)![0]);
    expect(Math.max(...far) - Math.min(...far)).toBeGreaterThan(0.005);
    for (const y of far) expect(Math.abs(y + 0.12)).toBeLessThanOrEqual(w.look.waveHeight + 1e-9);
    expect(new WaterState().surfaceAt(0, 0, 0)).toBeNull();
  });

  it('画质档：低档最省（不算细节法线、焦散、碎光，阴影只取一次），高档全开', () => {
    expect(WATER_TIERS.low).toMatchObject({ detail: 0, caustics: false, glints: false, shadowTaps: 1 });
    expect(WATER_TIERS.high).toMatchObject({ detail: 2, caustics: true, glints: true, ripples: MAX_RIPPLES });
    expect(WATER_TIERS.mid.ripples).toBeLessThan(WATER_TIERS.high.ripples);
  });

  it('着色器：override 常量和画质档的键对得上；uniform 的行数和 WATER_PARAM_ROWS 对得上', () => {
    for (const name of ['DETAIL', 'CAUSTICS', 'GLINTS', 'MAX_RIPPLES', 'SHADOW_TAPS']) expect(WATER_SHADER).toContain(`override ${name}`);
    const struct = WATER_SHADER.slice(WATER_SHADER.indexOf('struct Water {'), WATER_SHADER.indexOf('ripples: array'));
    expect(struct.match(/: vec4f,/g)?.length).toBe(WATER_PARAM_ROWS);
    expect(WATER_SHADER).toContain(`ripples: array<vec4f, ${MAX_RIPPLES * 2}>`);
    // 高光线沿最长那道波的方向拉长：着色器里写死的方向和 WAVES[0] 对得上
    expect(WATER_SHADER).toContain(`vec2f(${Math.cos(WAVES[0]!.angle).toFixed(6)}, ${Math.sin(WAVES[0]!.angle).toFixed(6)})`);
  });
});
