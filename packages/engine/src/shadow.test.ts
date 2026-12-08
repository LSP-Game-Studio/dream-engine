import { describe, expect, it } from 'vitest';
import { TopDownCamera } from './camera';
import { fitShadow, type ShadowFitInput } from './shadow';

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
