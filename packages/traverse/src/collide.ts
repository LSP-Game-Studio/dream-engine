// 人在一堆盒子里走：撞墙顺着边滑、上台阶、站上屋顶、从门洞底下过、下水。
// 世界是正南正北的矩形盒子（几万个没问题，装在格子里），加上几块曲面的台面（坡屋顶、圆台），加上一个地面高度函数。
// 人是一个圆柱。只算数据：不碰引擎、没有时间和随机数，node 里也能跑，联机的服务器也能用。
// 斜着放的墙：拆成几个小盒子拼。不是物理引擎：没有质量、没有推来推去的箱子。
//
// 用法：
//   const world = createCollider({ solids: [{ x0: -1, z0: -5, x1: 1, z1: 5, h: 3 }], ground: () => 0 });
//   const [x, z] = world.move(0, -8, 0, 4, 0.34);      // 从 (0,-8) 往北走 4 米：停在墙前
//   const y = world.ground(x, z, 原来的高度);

export interface Solid {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** 顶有多高 */
  h: number;
  /** 底在多高（缺省 0）：人比它矮一头就从底下过去（门洞、屋顶） */
  y0?: number;
  /** 顶上能站人：脚下离顶不到一步高就踩上去（台阶、台基、墙顶） */
  walk?: boolean;
  /** 走不上去，但从上面落下来就站在它顶上（屋顶的盒子） */
  land?: boolean;
  /** 细的东西（树干、灯杆）：挡人，但镜头和蹬墙都不理它 */
  thin?: boolean;
  /** 高度是相对当地地面的：不管人多高都挡（懒得算地形高度时用） */
  rel?: boolean;
  /** 随便记点什么，这里不看 */
  kind?: string;
}
/** 曲面的、斜的台面：在 (x, z) 那儿顶有多高（null = 这儿没有）。人站得上去；比脚高出一步以上就挡路 */
export interface Surface {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  height: (x: number, z: number) => number | null;
  /** 有多厚：人在它下面这么多就从底下过得去（屋顶）。缺省一直到地 */
  thick?: number;
}
export interface World {
  solids: readonly Solid[];
  surfaces?: readonly Surface[];
  /** 没有盒子的地方地面多高 */
  ground(x: number, z: number): number;
  /** 这里是不是水（走不进去；桥面、栈道上自己返回 false）。缺省没有水 */
  wet?(x: number, z: number): boolean;
  /** 一步能迈多高（缺省 0.45）、人有多高（1.75） */
  step?: number;
  head?: number;
}

export interface Collider {
  /** 圆心在 (x, z)、半径 r 的人想挪 (dx, dz)：返回实际能到的位置（撞上的顺着边滑） */
  move(x: number, z: number, dx: number, dz: number, r: number, y?: number, /** 人在半空（跳起来了）：高度不跟着地面走 */ air?: boolean, /** 水面上过得去（踏水、半空） */ water?: boolean): [number, number];
  /** 这里站得下（不压着任何东西，也不在水里） */
  free(x: number, z: number, r: number, y?: number): boolean;
  /** 在水里（桥面上不算） */
  wet(x: number, z: number): boolean;
  /** 离 (x, z) 最近的站得下的地方 */
  nearestFree(x: number, z: number, r: number): [number, number];
  /** 脚下的地有多高：地面，或者从 y 这么高够得着的最高一块台面 */
  ground(x: number, z: number, y?: number): number;
  /** (x, z) 上方的东西有多高（没有 = 0；细的不算）。镜头别钻进墙里用 */
  cover(x: number, z: number, margin: number, y?: number): number;
  /** (x, z) 这一点在 y 这么高挡路的东西有多高（细的不算）；不挡 = null */
  ahead(x: number, z: number, y: number): number | null;
  /** (x, z) 处能站人的面里，高度在 (y0, y1) 之间最高的一块 */
  topAt(x: number, z: number, y0: number, y1: number): number | null;
  /** 头顶上最低的一块东西的底面有多高（没有 = 很大）：楼板、天花、出檐 */
  lid(x: number, z: number, y: number): number;
  readonly solids: readonly Solid[];
}

const CELL = 8;

export function createCollider(w: World): Collider {
  const { solids } = w;
  const STEP = w.step ?? 0.45, HEAD = w.head ?? 1.75;
  const wet = w.wet ?? (() => false);
  /** 人在 y 这么高的时候，这块东西挡不挡他（踩得上去的、从底下过得去的不挡） */
  const blocks = (s: Solid, y: number): boolean => s.rel === true || (s.h > y + STEP && (s.y0 ?? 0) < y + HEAD);

  const low = (s: Solid, y: number): boolean => s.walk === true && !s.rel && s.h <= y + STEP * 1.75;

  // —— 格子 ——
  const grid = new Map<number, number[]>();
  const key = (ix: number, iz: number): number => (ix + 8192) * 16384 + (iz + 8192);
  solids.forEach((s, i) => {
    for (let ix = Math.floor(s.x0 / CELL); ix <= Math.floor(s.x1 / CELL); ix++)
      for (let iz = Math.floor(s.z0 / CELL); iz <= Math.floor(s.z1 / CELL); iz++) {
        const k = key(ix, iz);
        const list = grid.get(k);
        if (list) list.push(i);
        else grid.set(k, [i]);
      }
  });

  // 曲面：格子里记下标
  const surfaces = w.surfaces ?? [];
  const sgrid = new Map<number, number[]>();
  surfaces.forEach((s, i) => {
    for (let ix = Math.floor(s.x0 / CELL); ix <= Math.floor(s.x1 / CELL); ix++)
      for (let iz = Math.floor(s.z0 / CELL); iz <= Math.floor(s.z1 / CELL); iz++) {
        const k = key(ix, iz);
        const list = sgrid.get(k);
        if (list) list.push(i);
        else sgrid.set(k, [i]);
      }
  });
  /** (x, z) 处每块曲面的顶高和厚度 */
  const eachSurface = (x: number, z: number, f: (h: number, thick: number) => void): void => {
    const list = sgrid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return;
    for (const i of list) {
      const s = surfaces[i]!;
      if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
      const h = s.height(x, z);
      if (h !== null) f(h, s.thick ?? 1e9);
    }
  };
  const steep = (x: number, z: number, y: number): boolean => {
    let hit = false;
    eachSurface(x, z, (h, thick) => { if (h > y + STEP && h - thick < y + HEAD) hit = true; });
    return hit;
  };
  const out: [number, number] = [0, 0];
  /** 把圆从压着的矩形里推出来；返回推完还压不压着东西 */
  const resolve = (x: number, z: number, r: number, y: number): boolean => {
    let hit = false;
    for (let pass = 0; pass < 4; pass++) {
      hit = false;
      const ix0 = Math.floor((x - r) / CELL);
      const ix1 = Math.floor((x + r) / CELL);
      const iz0 = Math.floor((z - r) / CELL);
      const iz1 = Math.floor((z + r) / CELL);
      for (let ix = ix0; ix <= ix1; ix++)
        for (let iz = iz0; iz <= iz1; iz++) {
          const list = grid.get(key(ix, iz));
          if (!list) continue;
          for (const i of list) {
            const s = solids[i]!;
            if (!blocks(s, y)) continue;
            const cx = Math.min(s.x1, Math.max(s.x0, x));
            const cz = Math.min(s.z1, Math.max(s.z0, z));
            const dx = x - cx;
            const dz = z - cz;
            const d2 = dx * dx + dz * dz;
            // 再高一级的台阶：身子蹭到它的边不算撞，脚踩到了才算（不然连着的台阶会一顿一顿）
            const near = low(s, y) ? 0.04 : r;
            if (d2 >= near * near) continue;
            hit = true;
            if (d2 > 1e-10) {
              const d = Math.sqrt(d2);
              const push = (near - d + 1e-4) / d;
              x += dx * push;
              z += dz * push;
            } else {
              // 圆心在矩形里：从最近的一条边出去
              const l = x - s.x0;
              const rr = s.x1 - x;
              const u = z - s.z0;
              const dn = s.z1 - z;
              const m = Math.min(l, rr, u, dn);
              if (m === l) x = s.x0 - near - 1e-4;
              else if (m === rr) x = s.x1 + near + 1e-4;
              else if (m === u) z = s.z0 - near - 1e-4;
              else z = s.z1 + near + 1e-4;
            }
          }
        }
      if (!hit) break;
    }
    out[0] = x;
    out[1] = z;
    return hit;
  };
  const blocked = (x: number, z: number, r: number, y: number): boolean => {
    const ix0 = Math.floor((x - r) / CELL);
    const ix1 = Math.floor((x + r) / CELL);
    const iz0 = Math.floor((z - r) / CELL);
    const iz1 = Math.floor((z + r) / CELL);
    for (let ix = ix0; ix <= ix1; ix++)
      for (let iz = iz0; iz <= iz1; iz++) {
        const list = grid.get(key(ix, iz));
        if (!list) continue;
        for (const i of list) {
          const s = solids[i]!;
          if (!blocks(s, y)) continue;
          const dx = x - Math.min(s.x1, Math.max(s.x0, x));
          const dz = z - Math.min(s.z1, Math.max(s.z0, z));
          const near = low(s, y) ? 0.04 : r;
          if (dx * dx + dz * dz < near * near - 1e-6) return true;
        }
      }
    return false;
  };
  const free = (x: number, z: number, r: number, y = 0): boolean => !blocked(x, z, r, y) && !steep(x, z, y) && !wet(x, z);
  /** 脚下的地：地面，或者脚够得着的台面里最高的一块 */
  const ground = (x: number, z: number, y = 0): number => {
    let g = w.ground(x, z);
    const list = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (list)
      for (const i of list) {
        const s = solids[i]!;
        // 没标能走的（矮墙垛、箱笼、摊子）：走不上去，但从上面落下来就站在它顶上
        const reach = s.walk ? STEP : s.land ? 0.12 : -1e9;
        if (!s.rel && s.h > g && s.h <= y + reach && x >= s.x0 && x <= s.x1 && z >= s.z0 && z <= s.z1) g = s.h;
      }
    eachSurface(x, z, (h) => { if (h > g && h <= y + STEP) g = h; });
    return g;
  };

  /** 走一小步：先整步，不行（进水、夹住）再只走 x、只走 z */
  const tryStep = (x: number, z: number, r: number, y: number, water: boolean): boolean => !resolve(x, z, r, y) && !steep(out[0], out[1], y) && (water || !wet(out[0], out[1]));

  const cover = (x: number, z: number, margin: number, y = 1e9): number => {
    const list = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    let h = 0;
    if (list)
      for (const i of list) {
        const s = solids[i]!;
        if (!s.thin && s.h > h && (s.y0 ?? 0) <= y + 0.2 && x > s.x0 - margin && x < s.x1 + margin && z > s.z0 - margin && z < s.z1 + margin) h = s.h;
      }
    eachSurface(x, z, (t, thick) => { if (t > h && t - thick <= y + 0.2) h = t; });
    return h;
  };

  return {
    solids,
    cover,
    wet,
    free,
    ground,
    ahead(x, z, y) {
      let h: number | null = null;
      for (const i of grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
        const s = solids[i]!;
        if (!s.thin && !s.rel && blocks(s, y) && x >= s.x0 && x <= s.x1 && z >= s.z0 && z <= s.z1) h = Math.max(h ?? -1e9, s.h);
      }
      eachSurface(x, z, (t, thick) => { if (t > y + STEP && t - thick < y + HEAD) h = Math.max(h ?? -1e9, t); });
      return h;
    },
    topAt(x, z, y0, y1) {
      let h: number | null = null;
      for (const i of grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
        const s = solids[i]!;
        if (s.walk && !s.rel && s.h > y0 && s.h < y1 && x >= s.x0 && x <= s.x1 && z >= s.z0 && z <= s.z1) h = Math.max(h ?? -1e9, s.h);
      }
      eachSurface(x, z, (t) => { if (t > y0 && t < y1) h = Math.max(h ?? -1e9, t); });
      return h;
    },
    lid(x, z, y) {
      let h = 1e9;
      for (const i of grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
        const s = solids[i]!;
        const b = s.y0 ?? 0;
        if (!s.thin && !s.rel && b > y + 1 && b < h && x >= s.x0 && x <= s.x1 && z >= s.z0 && z <= s.z1) h = b;
      }
      eachSurface(x, z, (t, thick) => { if (t - thick > y + 1 && t - thick < h) h = t - thick; });
      return h;
    },
    move(x, z, dx, dz, r, y = 0, air = false, water = false) {
      const len = Math.hypot(dx, dz);
      const n = Math.max(1, Math.ceil(len / 0.2));
      const sx = dx / n;
      const sz = dz / n;
      for (let i = 0; i < n; i++) {
        if (tryStep(x + sx, z + sz, r, y, water) || (sx !== 0 && tryStep(x + sx, z, r, y, water)) || (sz !== 0 && tryStep(x, z + sz, r, y, water))) {
          x = out[0];
          z = out[1];
          // 上台阶、下台阶：脚下的高度跟着走，下一小步按新的高度算
          if (!air) {
            const g = ground(x, z, y);
            y = g > y ? g : Math.max(g, y - 0.35);
          }
        }
      }
      return [x, z];
    },
    nearestFree(x, z, r) {
      if (free(x, z, r)) return [x, z];
      for (let d = 0.5; d < 400; d += d < 20 ? 0.5 : 2) {
        const n = Math.max(12, Math.ceil((d * 6.283) / 1.5));
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2;
          const qx = x + Math.sin(a) * d;
          const qz = z + Math.cos(a) * d;
          if (free(qx, qz, r)) return [qx, qz];
        }
      }
      return [x, z];
    },
  };
}
