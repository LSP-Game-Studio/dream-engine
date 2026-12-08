import { describe, expect, it } from 'vitest';
import { TopDownCamera } from './camera';
import { sampleTerrain } from './terrain';
import type { TerrainGrid } from './terrain';

/** 一张 x 方向的斜坡：h = 0.5 x（−20 … 20 米，1 米一格） */
function slope(): TerrainGrid {
  const cols = 41;
  const rows = 41;
  const heights = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) heights[j * cols + i] = 0.5 * (i - 20);
  return { x0: -20, z0: -20, step: 1, cols, rows, heights };
}

describe('地形高度图', () => {
  it('双线性取高：格点上精确、格点之间线性、出了网格按边上的值', () => {
    const g = slope();
    expect(sampleTerrain(g, 0, 0)).toBeCloseTo(0);
    expect(sampleTerrain(g, 3.25, -7.5)).toBeCloseTo(1.625);
    expect(sampleTerrain(g, 50, 0)).toBeCloseTo(10);
    expect(sampleTerrain(g, -50, 99)).toBeCloseTo(-10);
  });

  it('拾取：沿视线碰到起伏的地面，投回屏幕落在同一个像素上', () => {
    const g = slope();
    const cam = new TopDownCamera();
    cam.pitch = Math.PI / 4;
    cam.distance = 25;
    cam.target = [0, 0, 0];
    cam.update(16 / 9);
    const h = (x: number, z: number): number => sampleTerrain(g, x, z);
    for (const [px, py] of [
      [800, 450],
      [200, 120],
      [1500, 800],
    ] as const) {
      const hit = cam.screenToSurface(px, py, 1600, 900, h);
      expect(hit).not.toBeNull();
      expect(hit![1]).toBeCloseTo(h(hit![0], hit![2]), 3);
      const back = cam.worldToScreen(hit!, 1600, 900);
      expect(back.x).toBeCloseTo(px, 1);
      expect(back.y).toBeCloseTo(py, 1);
    }
    // 平地上和 screenToGround 是同一个点
    const flat = cam.screenToSurface(640, 300, 1600, 900, () => 0)!;
    const ground = cam.screenToGround(640, 300, 1600, 900)!;
    expect(flat[0]).toBeCloseTo(ground[0], 3);
    expect(flat[2]).toBeCloseTo(ground[2], 3);
  });
});
