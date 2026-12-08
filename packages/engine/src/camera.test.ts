import { describe, expect, it } from 'vitest';
import { TopDownCamera } from './camera';
import { extractFrustumPlanes, sphereInFrustum } from './cull';

const W = 1600;
const H = 900;

function makeCamera(): TopDownCamera {
  const cam = new TopDownCamera();
  cam.target = [3, 0, -2];
  cam.pitch = (50 * Math.PI) / 180;
  cam.distance = 24;
  cam.update(W / H);
  return cam;
}

describe('TopDownCamera', () => {
  it('屏幕中心拾取到注视点', () => {
    const cam = makeCamera();
    const p = cam.screenToGround(W / 2, H / 2, W, H)!;
    expect(p[0]).toBeCloseTo(3, 3);
    expect(p[1]).toBe(0);
    expect(p[2]).toBeCloseTo(-2, 3);
  });

  it('世界到屏幕再拾取回来是同一点', () => {
    const cam = makeCamera();
    for (const p of [[0, 0, 0], [7.5, 0, 3.25], [-6, 0, -9]] as const) {
      const s = cam.worldToScreen([p[0], p[1], p[2]], W, H);
      expect(s.visible).toBe(true);
      const g = cam.screenToGround(s.x, s.y, W, H)!;
      expect(g[0]).toBeCloseTo(p[0], 3);
      expect(g[2]).toBeCloseTo(p[2], 3);
    }
  });

  it('偏航为 0 时：世界 +X 在屏幕右边，世界 +Z（内核的 +y）在屏幕下边', () => {
    const cam = makeCamera();
    const c = cam.worldToScreen([3, 0, -2], W, H);
    const right = cam.worldToScreen([4, 0, -2], W, H);
    const down = cam.worldToScreen([3, 0, -1], W, H);
    expect(right.x).toBeGreaterThan(c.x);
    expect(Math.abs(right.y - c.y)).toBeLessThan(1e-3);
    expect(down.y).toBeGreaterThan(c.y);
    expect(Math.abs(down.x - c.x)).toBeLessThan(1e-3);
  });

  it('深度是沿视线的距离，注视点处等于相机距离', () => {
    const cam = makeCamera();
    expect(cam.worldToScreen([3, 0, -2], W, H).depth).toBeCloseTo(24, 3);
  });

  it('相机后面的点标成不可见', () => {
    const cam = makeCamera();
    const behind = cam.worldToScreen([3, 60, 60], W, H);
    expect(behind.visible).toBe(false);
  });

  it('视线朝上时拾取不到地面', () => {
    const cam = makeCamera();
    cam.pitch = (5 * Math.PI) / 180;
    cam.update(W / H);
    expect(cam.screenToGround(W / 2, 0, W, H)).toBeNull();
  });

  it('震屏按屏高比例平移画面，拾取跟着矩阵走', () => {
    const cam = makeCamera();
    const before = cam.worldToScreen([3, 0, -2], W, H);
    cam.shake = [0.01, 0.02];
    cam.update(W / H);
    const after = cam.worldToScreen([3, 0, -2], W, H);
    expect(after.x - before.x).toBeCloseTo(0.01 * H, 2);
    expect(before.y - after.y).toBeCloseTo(0.02 * H, 2);
    const g = cam.screenToGround(after.x, after.y, W, H)!;
    expect(g[0]).toBeCloseTo(3, 3);
    expect(g[2]).toBeCloseTo(-2, 3);
  });

  it('正俯视不出 NaN', () => {
    const cam = makeCamera();
    cam.pitch = Math.PI / 2;
    cam.update(W / H);
    const p = cam.screenToGround(W / 2, H / 2, W, H)!;
    expect(p[0]).toBeCloseTo(3, 3);
    expect(p[2]).toBeCloseTo(-2, 3);
  });
});

describe('视锥剔除', () => {
  it('视野里的球可见，视野外的不可见', () => {
    const cam = makeCamera();
    const planes = extractFrustumPlanes(cam.viewProj, new Float32Array(24));
    expect(sphereInFrustum(planes, 3, 0, -2, 0.5)).toBe(true);
    // 屏幕右边缘外面很远
    expect(sphereInFrustum(planes, 80, 0, -2, 0.5)).toBe(false);
    // 相机背后
    expect(sphereInFrustum(planes, 3, 0, 60, 0.5)).toBe(false);
    // 比远平面还远
    expect(sphereInFrustum(planes, 3, 0, -900, 0.5)).toBe(false);
  });

  it('跨在视锥边上的大球算可见', () => {
    const cam = makeCamera();
    const planes = extractFrustumPlanes(cam.viewProj, new Float32Array(24));
    const edge = cam.screenToGround(W, H / 2, W, H)!;
    expect(sphereInFrustum(planes, edge[0] + 1, 0, edge[2], 2)).toBe(true);
    expect(sphereInFrustum(planes, edge[0] + 6, 0, edge[2], 2)).toBe(false);
  });
});
