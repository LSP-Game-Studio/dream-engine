import { describe, expect, it } from 'vitest';
import { TopDownCamera } from './camera';
import { SHADOW_CASCADES } from './shaders';
import { MAX_SHADOW_CASCADES, cascadeSplits, copyFit, fitDrift, fitShadow, fitShadowCascades, type ShadowCascadeInput, type ShadowFit, type ShadowFitInput } from './shadow';

const W = 1600;
const H = 900;
const RES = 2048;

function light(): [number, number, number] {
  const v = [-0.5, 0.78, 0.42];
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
}

function input(cam: TopDownCamera, prevRadius?: number): ShadowFitInput {
  const out: ShadowFitInput = {
    invViewProj: cam.invViewProj,
    cameraPos: cam.position,
    lightDir: light(),
    resolution: RES,
    maxDistance: 70,
    casterHeight: 6,
    backExtend: 40,
  };
  if (prevRadius !== undefined) out.prevRadius = prevRadius;
  return out;
}

function project(m: Float32Array, p: [number, number, number]): [number, number, number] {
  return [
    m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
    m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
    m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
  ];
}

describe('fitShadow', () => {
  it('画面里看得见的地面和上面 6 米内的东西都落在阴影图里', () => {
    const cam = new TopDownCamera();
    cam.target = [12, 0, -7];
    cam.update(W / H);
    const fit = fitShadow(input(cam));
    for (const [px, py] of [[0, 0], [W, 0], [W, H], [0, H], [W / 2, H / 2]] as const) {
      const g = cam.screenToGround(px, py, W, H)!;
      for (const y of [0, 3, 6]) {
        const s = project(fit.shadowMat, [g[0], y, g[2]]);
        expect(s[0]).toBeGreaterThan(0);
        expect(s[0]).toBeLessThan(1);
        expect(s[1]).toBeGreaterThan(0);
        expect(s[1]).toBeLessThan(1);
        expect(s[2]).toBeGreaterThan(0);
        expect(s[2]).toBeLessThan(1);
      }
    }
  });

  it('画面外朝光源方向的投影体也在深度范围内', () => {
    const cam = new TopDownCamera();
    cam.update(W / H);
    const fit = fitShadow(input(cam));
    const l = light();
    const s = project(fit.shadowMat, [l[0] * 30, l[1] * 30, l[2] * 30]);
    expect(s[2]).toBeGreaterThan(0);
    expect(s[2]).toBeLessThan(1);
  });

  it('相机平移时阴影图只按整数个纹素移动（不抖）', () => {
    const cam = new TopDownCamera();
    cam.update(W / H);
    const a = fitShadow(input(cam));
    const origin = project(a.shadowMat, [0, 0, 0]);
    let radius = a.radius;
    for (const [dx, dz] of [[0.013, 0.0], [0.37, -0.21], [5.123, 2.777], [-31.4, 18.06]] as const) {
      cam.target = [dx, 0, dz];
      cam.update(W / H);
      const b = fitShadow(input(cam, radius));
      radius = b.radius;
      // 半径不变，纹素大小才不变
      expect(b.radius).toBe(a.radius);
      const moved = project(b.shadowMat, [0, 0, 0]);
      const du = (moved[0] - origin[0]) * RES;
      const dv = (moved[1] - origin[1]) * RES;
      expect(Math.abs(du - Math.round(du))).toBeLessThan(2e-2);
      expect(Math.abs(dv - Math.round(dv))).toBeLessThan(2e-2);
    }
  });

  it('视线几乎水平时范围被 maxDistance 截住，不会无限大', () => {
    const cam = new TopDownCamera();
    cam.pitch = (4 * Math.PI) / 180;
    cam.update(W / H);
    const fit = fitShadow(input(cam));
    expect(Number.isFinite(fit.radius)).toBe(true);
    expect(fit.radius).toBeLessThan(120);
  });

  it('光源正上方时不出 NaN', () => {
    const cam = new TopDownCamera();
    cam.update(W / H);
    const fit = fitShadow({ ...input(cam), lightDir: [0, 1, 0] });
    for (const v of fit.shadowMat) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('cascadeSplits', () => {
  it('头是近端、尾是远端，中间递增；0 = 均分，1 = 按比例分', () => {
    expect(cascadeSplits(10, 410, 4, 0)).toEqual([10, 110, 210, 310, 410]);
    const log = cascadeSplits(10, 810, 4, 1);
    expect(log[0]).toBe(10);
    expect(log[4]).toBe(810);
    for (let i = 1; i < 4; i++) expect(log[i + 1]! / log[i]!).toBeCloseTo(log[i]! / log[i - 1]!, 9);
    for (const lambda of [0, 0.3, 0.8, 1]) {
      for (const n of [1, 2, 3, 4]) {
        const s = cascadeSplits(0, 600, n, lambda);
        expect(s.length).toBe(n + 1);
        expect(s[0]).toBe(0);
        expect(s[n]).toBe(600);
        for (let i = 1; i <= n; i++) expect(s[i]!).toBeGreaterThan(s[i - 1]!);
      }
    }
  });

  it('近端是 0 时按比例分也不挤成一点：近端当作远端的 1/500', () => {
    const s = cascadeSplits(0, 500, 4, 1);
    expect(s[1]).toBeCloseTo(Math.pow(500, 0.25), 9);
    expect(s[2]).toBeCloseTo(Math.pow(500, 0.5), 9);
    // 缺省的 0.8：站在街上、看 600 米远，第一张管到三十来米
    const d = cascadeSplits(0, 600, 4, 0.8);
    expect(d[1]!).toBeGreaterThan(20);
    expect(d[1]!).toBeLessThan(45);
  });
});

describe('fitShadowCascades', () => {
  const cascadeInput = (cam: TopDownCamera, cascades: number, maxDistance: number, casterHeight: number, prevRadii?: number[]): ShadowCascadeInput => {
    const out: ShadowCascadeInput = {
      invViewProj: cam.invViewProj,
      cameraPos: cam.position,
      lightDir: light(),
      resolution: RES,
      maxDistance,
      casterHeight,
      backExtend: 40,
      cascades,
      lambda: 0.8,
    };
    if (prevRadii) out.prevRadii = prevRadii;
    return out;
  };
  /** 站在街上：眼睛离地 1.7 米，稍微朝下看 */
  const street = (): TopDownCamera => {
    const cam = new TopDownCamera();
    cam.fov = (60 * Math.PI) / 180;
    cam.pitch = (4 * Math.PI) / 180;
    cam.distance = 6;
    cam.target = [40, 1.3, -25];
    cam.yaw = 0.7;
    cam.near = 0.2;
    cam.far = 3000;
    cam.update(W / H);
    return cam;
  };
  /** 高空俯视一座城 */
  const aerial = (): TopDownCamera => {
    const cam = new TopDownCamera();
    cam.fov = (45 * Math.PI) / 180;
    cam.pitch = (50 * Math.PI) / 180;
    cam.distance = 1800;
    cam.target = [100, 0, 50];
    cam.near = 1;
    cam.far = 6000;
    cam.update(W / H);
    return cam;
  };
  const inside = (fit: ShadowFit, p: [number, number, number]): boolean => {
    const s = project(fit.shadowMat, p);
    return s[0] > 0 && s[0] < 1 && s[1] > 0 && s[1] < 1 && s[2] > 0 && s[2] < 1;
  };
  /** 视线上离近裁剪面 t 米的点（画面上的 px, py） */
  const along = (cam: TopDownCamera, px: number, py: number, t: number): [number, number, number] => {
    const ray = cam.screenToRay(px, py, W, H);
    return [ray.origin[0] + ray.dir[0] * t, ray.origin[1] + ray.dir[1] * t, ray.origin[2] + ray.dir[2] * t];
  };

  it('张数上限和着色器里留的矩阵个数一样', () => {
    expect(MAX_SHADOW_CASCADES).toBe(SHADOW_CASCADES);
  });

  it('1 张、或者给了 bounds：和 fitShadow 一模一样', () => {
    const cam = new TopDownCamera();
    cam.target = [12, 0, -7];
    cam.update(W / H);
    const one: ShadowFit[] = [];
    expect(fitShadowCascades({ ...input(cam), cascades: 1, lambda: 0.8 }, one)).toBe(1);
    const ref = fitShadow(input(cam));
    expect(Array.from(one[0]!.shadowMat)).toEqual(Array.from(ref.shadowMat));
    expect(Array.from(one[0]!.viewProj)).toEqual(Array.from(ref.viewProj));
    expect(one[0]!.radius).toBe(ref.radius);
    const bounds = { min: [-3, 0, -2] as [number, number, number], max: [3, 2, 2] as [number, number, number] };
    const boxed: ShadowFit[] = [];
    expect(fitShadowCascades({ ...input(cam), bounds, cascades: 4, lambda: 0.8 }, boxed)).toBe(1);
    expect(Array.from(boxed[0]!.shadowMat)).toEqual(Array.from(fitShadow({ ...input(cam), bounds }).shadowMat));
    // 上一帧的半径照样沿用
    const again: ShadowFit[] = [];
    fitShadowCascades({ ...input(cam), cascades: 1, lambda: 0.8, prevRadii: [ref.radius + 0.5] }, again);
    expect(again[0]!.radius).toBe(ref.radius + 0.5);
  });

  it('站在街上看 600 米：四张由细到粗，后一张包着前一张，分界以内的地面和楼都在对应的那张里', () => {
    const cam = street();
    const fits: ShadowFit[] = [];
    const n = fitShadowCascades(cascadeInput(cam, 4, 600, 30), fits);
    expect(n).toBe(4);
    for (let i = 1; i < n; i++) expect(fits[i]!.texel).toBeGreaterThan(fits[i - 1]!.texel * 1.3);
    // 第一张：脚边的影子一个纹素几厘米；最后一张管到 600 米
    expect(fits[0]!.texel).toBeLessThan(0.08);
    expect(fits[3]!.texel).toBeLessThan(1.2);
    const splits = cascadeSplits(0, 600, 4, 0.8);
    for (let i = 0; i < n; i++) {
      for (const [px, py] of [[0, 0], [W, 0], [W, H], [0, H], [W / 2, H / 2], [W / 2, H], [W / 3, H * 0.6]] as const) {
        for (const f of [0, 0.3, 0.7, 0.999]) {
          const p = along(cam, px, py, splits[i + 1]! * f);
          // 视线落到地面以下、飞到楼顶以上的不算（那里没有东西）
          if (p[1] < 0 || p[1] > 30) continue;
          for (let j = i; j < n; j++) expect(inside(fits[j]!, p), `第 ${j} 张，分界 ${i} 的 ${f}`).toBe(true);
          // 正下方的地面、正上方的楼顶也在
          expect(inside(fits[i]!, [p[0], 0, p[2]])).toBe(true);
          expect(inside(fits[i]!, [p[0], 30, p[2]])).toBe(true);
        }
      }
    }
  });

  it('高空俯视：几张全用在看得见的那一片上，看得见的地面都有影子', () => {
    const cam = aerial();
    const fits: ShadowFit[] = [];
    const n = fitShadowCascades(cascadeInput(cam, 4, 5000, 40), fits);
    expect(n).toBe(4);
    const single = fitShadow({ ...input(cam), maxDistance: 5000, casterHeight: 40 });
    // 最后一张和"只有一张"差不多大，前面的更细
    expect(fits[3]!.radius).toBeLessThan(single.radius * 1.25);
    expect(fits[0]!.radius).toBeLessThan(fits[3]!.radius);
    for (const [px, py] of [[0, 0], [W, 0], [W, H], [0, H], [W / 2, H / 2], [W / 4, H / 3]] as const) {
      const g = cam.screenToGround(px, py, W, H)!;
      for (const y of [0, 20, 40]) expect(inside(fits[3]!, [g[0], y, g[2]])).toBe(true);
    }
    // 画面最下面（离镜头最近的地面）在第一张里
    const nearGround = cam.screenToGround(W / 2, H, W, H)!;
    expect(inside(fits[0]!, nearGround)).toBe(true);
    // 第一张从看得见的最近处起（不是从镜头起）：比最后一张小得多
    expect(fits[0]!.radius).toBeLessThan(fits[3]!.radius * 0.7);
  });

  it('相机平移时每一张都只按整数个纹素移动（不抖）', () => {
    const cam = street();
    const first: ShadowFit[] = [];
    const n = fitShadowCascades(cascadeInput(cam, 3, 400, 20), first);
    const origins = first.map((f) => project(f.shadowMat, [0, 0, 0]));
    const radii = first.map((f) => f.radius);
    const base = cam.target;
    for (const [dx, dz] of [[0.013, 0.0], [0.37, -0.21], [5.123, 2.777], [-31.4, 18.06]] as const) {
      cam.target = [base[0] + dx, base[1], base[2] + dz];
      cam.update(W / H);
      const fits: ShadowFit[] = [];
      expect(fitShadowCascades(cascadeInput(cam, 3, 400, 20, radii), fits)).toBe(n);
      for (let i = 0; i < n; i++) {
        expect(fits[i]!.radius).toBe(radii[i]);
        const moved = project(fits[i]!.shadowMat, [0, 0, 0]);
        const du = (moved[0] - origins[i]![0]) * RES;
        const dv = (moved[1] - origins[i]![1]) * RES;
        expect(Math.abs(du - Math.round(du))).toBeLessThan(2e-2);
        expect(Math.abs(dv - Math.round(dv))).toBeLessThan(2e-2);
      }
    }
  });

  it("贴着视锥取景（fit: 'view'）：站在一千米高的山上，近处那张照样是几厘米一个纹素；分界以内的点都在，朝光一侧的高处也收得到；平移不抖", () => {
    const cam = street();
    cam.target = [40, 1041.3, -25];
    cam.update(W / H);
    const at = (radii?: number[]): ShadowFit[] => {
      const fits: ShadowFit[] = [];
      expect(fitShadowCascades({ ...cascadeInput(cam, 4, 1500, 2200, radii), backExtend: 2500, fit: 'view' }, fits)).toBe(4);
      return fits;
    };
    // 贴着地面取景时，1000 米的落差把每一张都撑大了
    const ground: ShadowFit[] = [];
    fitShadowCascades(cascadeInput(cam, 4, 1500, 2200), ground);
    const fits = at();
    expect(ground[0]!.texel).toBeGreaterThan(0.5);
    expect(fits[0]!.texel).toBeLessThan(0.15);
    for (let i = 1; i < 4; i++) expect(fits[i]!.texel).toBeGreaterThan(fits[i - 1]!.texel * 1.3);
    const splits = cascadeSplits(0, 1500, 4, 0.8);
    const l = light();
    for (let i = 0; i < 4; i++) {
      for (const [px, py] of [[0, 0], [W, 0], [W, H], [0, H], [W / 2, H / 2]] as const) {
        for (const f of [0, 0.4, 0.999]) {
          const p = along(cam, px, py, splits[i + 1]! * f);
          for (let j = i; j < 4; j++) expect(inside(fits[j]!, p), `第 ${j} 张，分界 ${i} 的 ${f}`).toBe(true);
          const high: [number, number, number] = [p[0] + l[0] * 2400, p[1] + l[1] * 2400, p[2] + l[2] * 2400];
          expect(inside(fits[i]!, high)).toBe(true);
        }
      }
    }
    const radii = fits.map((f) => f.radius);
    const from = fits.map((f) => project(f.shadowMat, [40, 1040, -25]));
    for (const [dx, dy] of [[0.013, 0.2], [5.123, -2.777]] as const) {
      cam.target = [40 + dx, 1041.3 + dy, -25];
      cam.update(W / H);
      at(radii).forEach((f, i) => {
        expect(f.radius).toBe(radii[i]);
        const q = project(f.shadowMat, [40, 1040, -25]);
        for (const k of [0, 1] as const) {
          const d = (q[k] - from[i]![k]) * RES;
          expect(Math.abs(d - Math.round(d))).toBeLessThan(5e-2);
        }
      });
    }
  });

  it('朝天看（视线不落地，也碰不到有东西的那一层）：退回一张，不出 NaN', () => {
    const cam = new TopDownCamera();
    cam.pitch = (-60 * Math.PI) / 180;
    cam.target = [0, 200, 0];
    cam.update(W / H);
    const fits: ShadowFit[] = [];
    const n = fitShadowCascades(cascadeInput(cam, 4, 300, 10), fits);
    expect(n).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < n; i++) for (const v of fits[i]!.shadowMat) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('隔几帧才重画的阴影图还能不能接着用', () => {
  const make = (): ShadowFit => ({ viewProj: new Float32Array(16), shadowMat: new Float32Array(16), radius: 0, texel: 0 });
  const box = (x: number, r = 40): ShadowFit =>
    fitShadow({ invViewProj: new Float32Array(16), cameraPos: [0, 0, 0], lightDir: light(), resolution: RES, maxDistance: 1, casterHeight: 1, backExtend: 40, bounds: { min: [x - r, 0, -r], max: [x + r, 10, r] } });
  it('没画过的一定要画；没动的是 0；挪了多少米就报多少（占半边长的比例），横着竖着、朝着光挪都算', () => {
    const at = box(0);
    expect(fitDrift(make(), at)).toBe(Infinity);
    expect(fitDrift(at, box(0))).toBe(0);
    for (const x of [1, 5, -20]) expect(Math.abs(fitDrift(at, box(x)) * at.radius - Math.abs(x))).toBeLessThan(at.texel * 1.5);
    expect(fitDrift(at, box(0, 60))).toBeGreaterThan(0.3);
  });
  it('抄一份以后两份各是各的', () => {
    const a = box(3), b = make();
    copyFit(a, b);
    expect(fitDrift(b, a)).toBe(0);
    a.viewProj[12]! += 1;
    expect(b.viewProj[12]).not.toBe(a.viewProj[12]);
    expect(b.texel).toBe(a.texel);
  });
});
