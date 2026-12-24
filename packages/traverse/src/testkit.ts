// 测试用的探路：从一个地方出发，只走不跳能到哪些地方、各能到多高。查"这扇门进得去吗""这道楼梯上得到二楼吗"。
// 只给测试和关卡检查用，不从 index 导出：import { reachable } from '@dream/traverse/testkit'。
//
// 怎么走：以起点为原点分格子，一格一格往四个方向铺开；两格之间再分成不超过 12.5 厘米的小步，每一小步都要直直地走到
// （被挤偏超过 3 厘米就算不通），高低差不超过 maxRise。同一格里不同高度的地方分开记：楼上楼下、桥上桥下各走各的。
// 结果是保守的：跳得过去的坎、只能往下跳的台子、要斜着蹭过去的窄缝都算不通。
// 所以它说走得到就是走得到；说走不到时，先看看是不是格子（step）比门洞还粗。
//
// 用法（vitest 里）：
//   const seen = reachable(world, [0, 0, 8], { bounds: { x0: -20, z0: -20, x1: 20, z1: 20 } });
//   expect(seen.top(0, -6)).not.toBeNull();           // 进得了院子
//   expect(seen.top(4, -6, 1)).toBeGreaterThan(3);    // 上得到二楼（方圆 1 米里最高能到多高）
import type { Collider } from './collide';

/** 探路只用这两样：自己写的世界有它们就能用（参数的意思见 Collider） */
export interface Ground {
  move(x: number, z: number, dx: number, dz: number, r: number, y: number): readonly [number, number];
  ground: Collider['ground'];
}

export interface ReachOptions {
  /** 只在这个范围里走（世界坐标，米） */
  bounds: { x0: number; z0: number; x1: number; z1: number };
  /** 一格多大（米），缺省 0.5。要比最窄的门洞能让人左右挪的余地小 */
  step?: number;
  /** 身子的半径，缺省 0.34 */
  radius?: number;
  /** 一小步里最多上下多少（米），缺省 0.5 */
  maxRise?: number;
}

export interface Reach {
  /** (x, z) 这一格最高能到多高；到不了 = null。给了 around 就看方圆（正方形）这么多米里的每一格 */
  top(x: number, z: number, around?: number): number | null;
  /** 离 (x, z) 最近（只看平面）的到得了的地方，和差多远：走不到的时候看卡在哪 */
  nearest(x: number, z: number): [x: number, y: number, z: number, away: number];
  /** 到过几处（同一格的楼上楼下算两处） */
  readonly size: number;
}

/** 同一格里高度差不到这么多的算同一处 */
const SAME = 0.1;
const SIDES = [[0, 1], [1, 0], [-1, 0], [0, -1]] as const;

/** 从 from 出发只走不跳能到的地方。from 的 y 写脚下的高度，略高一点也行（会落到够得着的面上） */
export function reachable(world: Ground, from: readonly [x: number, y: number, z: number], o: ReachOptions): Reach {
  const { bounds: q, step = 0.5, radius = 0.34, maxRise = 0.5 } = o;
  const [x0, , z0] = from;
  if (!Number.isFinite(q.x0 + q.z0 + q.x1 + q.z1) || !(step > 0)) throw new Error('reachable：bounds 和 step 要是有限的数，不然走不完');
  if (!(x0 >= q.x0 && x0 <= q.x1 && z0 >= q.z0 && z0 <= q.z1)) throw new Error('reachable：起点在 bounds 外面');
  const n = Math.max(1, Math.ceil(step / 0.125 - 1e-6));
  /** 格子 → 到过的几个高度 */
  const seen = new Map<string, number[]>();
  const spots: [i: number, j: number, y: number][] = [];
  const visit = (i: number, j: number, y: number): void => {
    const k = `${i},${j}`, at = seen.get(k);
    if (at?.some((h) => Math.abs(h - y) < SAME)) return;
    if (at) at.push(y);
    else seen.set(k, [y]);
    spots.push([i, j, y]);
  };
  visit(0, 0, world.ground(x0, z0, from[1]));
  // 边走边往后加：走到头就是铺完了
  for (let s = 0; s < spots.length; s++) {
    const [i, j, y] = spots[s]!;
    for (const [di, dj] of SIDES) {
      const tx = x0 + (i + di) * step, tz = z0 + (j + dj) * step;
      if (tx < q.x0 || tx > q.x1 || tz < q.z0 || tz > q.z1) continue;
      let px = x0 + i * step, pz = z0 + j * step, g = y, ok = true;
      for (let k = 0; k < n && ok; k++) {
        const ex = px + (di * step) / n, ez = pz + (dj * step) / n;
        const [mx, mz] = world.move(px, pz, ex - px, ez - pz, radius, g);
        const h = world.ground(ex, ez, g);
        ok = Math.hypot(mx - ex, mz - ez) < 0.03 && Math.abs(h - g) < maxRise;
        g = h;
        px = ex;
        pz = ez;
      }
      if (ok) visit(i + di, j + dj, g);
    }
  }
  return {
    size: spots.length,
    top(x, z, around = 0) {
      const ci = Math.round((x - x0) / step), cj = Math.round((z - z0) / step), w = Math.round(around / step);
      let best: number | null = null;
      for (let i = ci - w; i <= ci + w; i++)
        for (let j = cj - w; j <= cj + w; j++) for (const h of seen.get(`${i},${j}`) ?? []) if (best === null || h > best) best = h;
      return best;
    },
    nearest(x, z) {
      let best: [number, number, number, number] = [x0, spots[0]![2], z0, Infinity];
      for (const [i, j, y] of spots) {
        const px = x0 + i * step, pz = z0 + j * step, d = Math.hypot(px - x, pz - z);
        if (d < best[3]) best = [px, y, pz, d];
      }
      return best;
    },
  };
}
