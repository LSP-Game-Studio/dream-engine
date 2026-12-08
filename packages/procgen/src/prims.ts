// 基础形体。所有函数返回新的 Geo；除特别说明外，形体沿 +Y 生长、底面在 y=0。
// 造型取向：俯视小尺寸下要读得出来，所以默认带倒角、带不规则度，不出 CAD 式的完美方盒。
import type { Rng } from './rng';
import { mix, shade, tone } from './color';
import { type FaceOpts, Geo } from './geo';
import {
  type Col,
  type V2,
  type V3,
  TAU,
  add,
  cross,
  dot,
  fbm3,
  hash3,
  len,
  lerp,
  lerp3,
  mul,
  norm,
  perp,
  sub,
} from './math';

// ───────────────────────── 小工具 ─────────────────────────

/** 加一个四边形，自动调整绕序使法线朝 outward 一侧 */
export function quadOut(g: Geo, a: V3, b: V3, c: V3, d: V3, outward: V3, col: Col | readonly [Col, Col, Col, Col], opts?: FaceOpts): void {
  const n = cross(sub(b, a), sub(d, a));
  const n2 = cross(sub(c, b), sub(d, b));
  if (dot(add(n, n2), outward) >= 0) g.quad(a, b, c, d, col, opts);
  else if (typeof col[0] === 'number') g.quad(d, c, b, a, col as Col, opts);
  else {
    const cs = col as readonly [Col, Col, Col, Col];
    g.quad(d, c, b, a, [cs[3], cs[2], cs[1], cs[0]], opts);
  }
}

/** 加一个三角形，自动调整绕序使法线朝 outward 一侧 */
export function triOut(g: Geo, a: V3, b: V3, c: V3, outward: V3, col: Col, opts?: FaceOpts): void {
  const n = cross(sub(b, a), sub(c, a));
  if (dot(n, outward) >= 0) g.tri(a, b, c, col, opts);
  else g.tri(a, c, b, col, opts);
}

/** 多边形环的面积法线（Newell 法） */
function ringNormal(ring: readonly V3[]): V3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return [nx, ny, nz];
}

function centroid(ring: readonly V3[]): V3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  return [x / ring.length, y / ring.length, z / ring.length];
}

// ───────────────────────── 盒 ─────────────────────────

export interface BoxOpts {
  col: Col;
  /** 倒角宽度（米）。0 = 尖角 */
  bevel?: number;
  /** 顶面颜色，缺省同 col */
  colTop?: Col;
  /** 倒角面颜色，缺省比 col 略亮（磨损的棱） */
  colBevel?: Col;
  /** true = 底面在 y=0；false = 中心在原点 */
  base?: boolean;
  /** 不生成底面（贴地的东西省面） */
  noBottom?: boolean;
}

/** 带倒角的盒。size = 全尺寸 (x, y, z) */
export function box(size: V3, opts: BoxOpts): Geo {
  const g = new Geo();
  const hx = size[0] / 2;
  const hy = size[1] / 2;
  const hz = size[2] / 2;
  const b = Math.min(opts.bevel ?? 0, hx * 0.95, hy * 0.95, hz * 0.95);
  const colTop = opts.colTop ?? opts.col;
  const colBevel = opts.colBevel ?? shade(opts.col, 1.18);
  const h: V3 = [hx, hy, hz];
  // 每个角在三个面上各有一个顶点
  const cv = (s: V3, axis: number): V3 => {
    const p: V3 = [s[0] * (hx - b), s[1] * (hy - b), s[2] * (hz - b)];
    p[axis] = s[axis]! * h[axis]!;
    return p;
  };
  const signs = [-1, 1];
  // 六个面
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const s of signs) {
      if (opts.noBottom && axis === 1 && s === -1) continue;
      const mk = (su: number, sv: number): V3 => {
        const sg: V3 = [0, 0, 0];
        sg[axis] = s;
        sg[u] = su;
        sg[v] = sv;
        return cv(sg, axis);
      };
      const out: V3 = [0, 0, 0];
      out[axis] = s;
      const col = axis === 1 && s === 1 ? colTop : opts.col;
      quadOut(g, mk(-1, -1), mk(1, -1), mk(1, 1), mk(-1, 1), out, col);
    }
  }
  if (b > 1e-6) {
    // 十二条棱
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      for (const su of signs) {
        for (const sv of signs) {
          if (opts.noBottom && ((u === 1 && su === -1) || (v === 1 && sv === -1))) continue;
          const mk = (sa: number, face: number): V3 => {
            const sg: V3 = [0, 0, 0];
            sg[axis] = sa;
            sg[u] = su;
            sg[v] = sv;
            return cv(sg, face);
          };
          const out: V3 = [0, 0, 0];
          out[u] = su;
          out[v] = sv;
          quadOut(g, mk(-1, u), mk(1, u), mk(1, v), mk(-1, v), out, colBevel);
        }
      }
    }
    // 八个角
    for (const sx of signs) {
      for (const sy of signs) {
        for (const sz of signs) {
          if (opts.noBottom && sy === -1) continue;
          const s: V3 = [sx, sy, sz];
          triOut(g, cv(s, 0), cv(s, 1), cv(s, 2), s, colBevel);
        }
      }
    }
  }
  if (opts.base) g.translate(0, hy, 0);
  return g;
}

// ───────────────────────── 放样 ─────────────────────────

export interface LoftOpts {
  /** 单色，或每个环一个颜色（沿长度渐变） */
  col: Col | readonly Col[];
  /** 逐边的颜色倍率（树皮的一条条棱面）；长度 = 环上的点数 */
  sideShade?: readonly number[];
  smooth?: boolean;
  capStart?: boolean;
  capEnd?: boolean;
  /** 端面颜色（缺省取相邻环的颜色）；端面中心另给一个颜色可做年轮 */
  capCol?: Col;
  capCenterCol?: Col;
  mat?: number;
  /** 环不闭合（做带状面时用） */
  open?: boolean;
}

/** 在若干个点数相同的环之间蒙皮。绕序自动判断，法线朝外 */
export function loft(rings: readonly (readonly V3[])[], opts: LoftOpts): Geo {
  const g = new Geo();
  if (rings.length < 2) return g;
  const n = rings[0]!.length;
  const sg = opts.smooth ? g.smoothGroup() : 0;
  const fo: FaceOpts = { sg, mat: opts.mat ?? 0 };
  const colOf = (i: number): Col => (typeof opts.col[0] === 'number' ? (opts.col as Col) : (opts.col as readonly Col[])[i]!);
  // 判断环的绕向：环法线与前进方向同向时，(lo_j, lo_j+1, hi_j+1, hi_j) 朝外
  let orient = 0;
  for (let i = 0; i + 1 < rings.length; i++) {
    const d = sub(centroid(rings[i + 1]!), centroid(rings[i]!));
    orient += dot(ringNormal(rings[i]!), d) + dot(ringNormal(rings[i + 1]!), d);
  }
  const forward = orient >= 0;
  const segs = opts.open ? n - 1 : n;
  for (let i = 0; i + 1 < rings.length; i++) {
    const lo = rings[i]!;
    const hi = rings[i + 1]!;
    const c0 = colOf(i);
    const c1 = colOf(i + 1);
    for (let j = 0; j < segs; j++) {
      const j1 = (j + 1) % n;
      const k = opts.sideShade ? opts.sideShade[j % opts.sideShade.length]! : 1;
      const a = k === 1 ? c0 : shade(c0, k);
      const b = k === 1 ? c1 : shade(c1, k);
      if (forward) g.quad(lo[j]!, lo[j1]!, hi[j1]!, hi[j]!, [a, a, b, b], fo);
      else g.quad(lo[j1]!, lo[j]!, hi[j]!, hi[j1]!, [a, a, b, b], fo);
    }
  }
  if (!opts.open) {
    const cap = (ring: readonly V3[], col: Col, reverse: boolean): void => {
      const c = centroid(ring);
      const pts = reverse ? [...ring].reverse() : [...ring];
      g.polyFan(pts, c, col, opts.capCenterCol ?? col);
    };
    if (opts.capStart) cap(rings[0]!, opts.capCol ?? colOf(0), forward);
    if (opts.capEnd) cap(rings[rings.length - 1]!, opts.capCol ?? colOf(rings.length - 1), !forward);
  }
  return g;
}

/** 圆环上的点（XZ 平面，逆时针俯视），可给每个点一个半径倍率 */
export function ring(center: V3, radius: number, sides: number, radial?: readonly number[], phase = 0): V3[] {
  const pts: V3[] = [];
  for (let j = 0; j < sides; j++) {
    const a = phase + (j / sides) * TAU;
    const r = radius * (radial ? radial[j % radial.length]! : 1);
    // 俯视逆时针：+X → -Z
    pts.push([center[0] + Math.cos(a) * r, center[1], center[2] - Math.sin(a) * r]);
  }
  return pts;
}

export interface CylOpts {
  /** 底半径、顶半径（顶为 0 即圆锥） */
  r0: number;
  r1?: number;
  h: number;
  sides?: number;
  col: Col;
  /** 顶端颜色（沿高度渐变） */
  colTop?: Col;
  smooth?: boolean;
  capBottom?: boolean;
  capTop?: boolean;
  capCol?: Col;
}

/** 圆柱 / 圆台 / 圆锥，沿 +Y */
export function cyl(o: CylOpts): Geo {
  const sides = o.sides ?? 8;
  const r1 = o.r1 ?? o.r0;
  const rings: V3[][] = [ring([0, 0, 0], o.r0, sides)];
  if (r1 > 1e-6) rings.push(ring([0, o.h, 0], r1, sides));
  else rings.push(new Array<V3>(sides).fill([0, o.h, 0]));
  return loft(rings, {
    col: [o.col, o.colTop ?? o.col],
    smooth: o.smooth,
    capStart: o.capBottom,
    capEnd: (o.capTop ?? true) && r1 > 1e-6,
    capCol: o.capCol,
  });
}

/** 车削：轮廓 [半径, 高度] 自下而上，绕 Y 轴旋转 */
export function lathe(
  profile: readonly V2[],
  sides: number,
  opts: { col: Col | readonly Col[]; smooth?: boolean; capBottom?: boolean; capTop?: boolean; radial?: readonly number[]; capCol?: Col; mat?: number },
): Geo {
  const rings = profile.map(([r, y]) => ring([0, y, 0], Math.max(r, 0), sides, opts.radial));
  return loft(rings, {
    col: opts.col,
    smooth: opts.smooth,
    capStart: opts.capBottom,
    capEnd: opts.capTop,
    capCol: opts.capCol,
    mat: opts.mat,
  });
}

// ───────────────────────── 沿路径挤出 ─────────────────────────

export interface SweepOpts {
  col: Col | readonly Col[];
  /** 沿路径每个点的截面缩放（缺省全 1） */
  scale?: readonly number[];
  /** 截面的"上"方向参考（缺省自动） */
  up?: V3;
  smooth?: boolean;
  caps?: boolean;
  sideShade?: readonly number[];
  mat?: number;
  capCol?: Col;
}

/**
 * 把二维截面沿三维路径挤出。截面坐标 (x, y)：x 沿路径的右手侧，y 沿"上"。
 * 用平行移动标架，路径拐弯时截面不会乱转。
 */
export function sweep(profile: readonly V2[], path: readonly V3[], opts: SweepOpts): Geo {
  const rings: V3[][] = [];
  let up: V3 | null = null;
  for (let i = 0; i < path.length; i++) {
    const prev = path[Math.max(0, i - 1)]!;
    const next = path[Math.min(path.length - 1, i + 1)]!;
    const t = norm(sub(next, prev));
    if (up === null) {
      up = opts.up && Math.abs(dot(norm(opts.up), t)) < 0.999 ? norm(opts.up) : perp(t);
    }
    // 把 up 投影到与切线垂直的平面上
    let u: V3 = sub(up, mul(t, dot(up, t)));
    u = len(u) > 1e-6 ? norm(u) : perp(t);
    up = u;
    const right = norm(cross(t, u));
    const s = opts.scale ? opts.scale[i]! : 1;
    const p = path[i]!;
    rings.push(profile.map(([x, y]) => add(p, add(mul(right, x * s), mul(u, y * s)))));
  }
  return loft(rings, {
    col: opts.col,
    smooth: opts.smooth,
    capStart: opts.caps,
    capEnd: opts.caps,
    sideShade: opts.sideShade,
    mat: opts.mat,
    capCol: opts.capCol,
  });
}

/** 正多边形截面 */
export function ngon(radius: number, sides: number, phase = 0): V2[] {
  const pts: V2[] = [];
  for (let j = 0; j < sides; j++) {
    const a = phase + (j / sides) * TAU;
    pts.push([Math.cos(a) * radius, Math.sin(a) * radius]);
  }
  return pts;
}

/** 绳子 / 细杆：圆截面沿路径 */
export function rope(path: readonly V3[], radius: number, col: Col, sides = 5): Geo {
  return sweep(ngon(radius, sides), path, { col, smooth: true, caps: true });
}

/** 两点之间下垂的绳子（悬链线的近似） */
export function hangingRope(a: V3, b: V3, sag: number, radius: number, col: Col, segs = 6): Geo {
  const path: V3[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = lerp3(a, b, t);
    p[1] -= sag * 4 * t * (1 - t);
    path.push(p);
  }
  return rope(path, radius, col, 4);
}

/** 捆扎：绕在圆柱上的一圈绳带（沿 +Y，中心在原点），turns 圈 */
export function lashing(radius: number, opts: { turns?: number; ropeR?: number; col: Col; sides?: number }): Geo {
  const turns = opts.turns ?? 2;
  const rr = opts.ropeR ?? 0.03;
  const prof: V2[] = [];
  const cols: Col[] = [];
  const h = turns * rr * 2;
  prof.push([radius * 0.98, -h / 2]);
  cols.push(shade(opts.col, 0.7));
  for (let t = 0; t < turns; t++) {
    const y0 = -h / 2 + t * rr * 2;
    prof.push([radius + rr, y0 + rr]);
    cols.push(opts.col);
    if (t < turns - 1) {
      prof.push([radius + rr * 0.35, y0 + rr * 2]);
      cols.push(shade(opts.col, 0.62));
    }
  }
  prof.push([radius * 0.98, h / 2]);
  cols.push(shade(opts.col, 0.7));
  return lathe(prof, opts.sides ?? 7, { col: cols });
}

// ───────────────────────── 面片 ─────────────────────────

/** 点阵蒙成面片（布、屋面）。pts[i][j]；twoSided 时再加一份反面 */
export function sheet(
  pts: readonly (readonly V3[])[],
  col: Col | ((i: number, j: number) => Col),
  opts: { twoSided?: boolean; smooth?: boolean; mat?: number; backCol?: Col | ((i: number, j: number) => Col) } = {},
): Geo {
  const g = new Geo();
  const sg = opts.smooth ? g.smoothGroup() : 0;
  const sgBack = opts.smooth ? g.smoothGroup() : 0;
  const c = (i: number, j: number): Col => (typeof col === 'function' ? col(i, j) : col);
  const cb = (i: number, j: number): Col =>
    opts.backCol === undefined ? c(i, j) : typeof opts.backCol === 'function' ? opts.backCol(i, j) : opts.backCol;
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let j = 0; j + 1 < pts[i]!.length; j++) {
      const p00 = pts[i]![j]!;
      const p10 = pts[i + 1]![j]!;
      const p11 = pts[i + 1]![j + 1]!;
      const p01 = pts[i]![j + 1]!;
      g.quad(p00, p10, p11, p01, [c(i, j), c(i + 1, j), c(i + 1, j + 1), c(i, j + 1)], { sg, mat: opts.mat });
      if (opts.twoSided) {
        g.quad(p01, p11, p10, p00, [cb(i, j + 1), cb(i + 1, j + 1), cb(i + 1, j), cb(i, j)], { sg: sgBack, mat: opts.mat });
      }
    }
  }
  return g;
}

// ───────────────────────── 木料 ─────────────────────────

export interface LogOpts {
  len: number;
  /** 根部半径、梢部半径 */
  r0: number;
  r1?: number;
  sides?: number;
  /** 沿长度分几段（弯曲用） */
  segs?: number;
  /** 弯曲幅度（米） */
  bend?: number;
  /** 削尖的长度；0 = 平头 */
  tip?: number;
  col?: Col;
  /** 断面 / 削尖面的颜色 */
  colCut?: Col;
  capBottom?: boolean;
  /** 平头时是否封顶（带年轮） */
  capTop?: boolean;
  /** 棱面明暗浮动幅度 */
  facet?: number;
  /** 截面不圆度 */
  irregular?: number;
  /** 根部加深（接地的泥渍） */
  dirt?: number;
}

/** 原木：带锥度、微弯、截面不圆、树皮棱面；可削尖，可带年轮端面。沿 +Y，根在原点 */
export function log(rng: Rng, o: LogOpts): Geo {
  const sides = o.sides ?? 7;
  const segs = Math.max(1, o.segs ?? 2);
  const r1 = o.r1 ?? o.r0 * 0.85;
  const tip = o.tip ?? 0;
  const bodyLen = o.len - tip;
  const col = o.col ?? tone.bark;
  const colCut = o.colCut ?? tone.woodCut;
  const irr = o.irregular ?? 0.12;
  const radial: number[] = [];
  for (let j = 0; j < sides; j++) radial.push(1 + rng.range(-irr, irr));
  const sideShade: number[] = [];
  const facet = o.facet ?? 0.16;
  for (let j = 0; j < sides; j++) sideShade.push(1 + rng.range(-facet, facet));
  const phase = rng.range(0, TAU);
  const bendDir = rng.range(0, TAU);
  const bend = o.bend ?? 0;
  const bx = Math.cos(bendDir) * bend;
  const bz = Math.sin(bendDir) * bend;
  const rings: V3[][] = [];
  const cols: Col[] = [];
  const dirt = o.dirt ?? 0.3;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const y = t * bodyLen;
    // 弯曲：中段鼓出去，两端回正
    const k = Math.sin(t * Math.PI);
    const r = lerp(o.r0, r1, t);
    rings.push(ring([bx * k, y, bz * k], r, sides, radial, phase + t * 0.25));
    cols.push(shade(col, lerp(1 - dirt, 1.06, Math.min(1, t * 2.2))));
  }
  const g = loft(rings, { col: cols, sideShade, capStart: o.capBottom, capCol: shade(colCut, 0.8) });
  const top = rings[rings.length - 1]!;
  if (tip > 0) {
    // 削尖：斧子砍出来的几个面，尖头略偏
    const apex: V3 = [rng.range(-0.25, 0.25) * r1, o.len, rng.range(-0.25, 0.25) * r1];
    for (let j = 0; j < sides; j++) {
      const a = top[j]!;
      const b = top[(j + 1) % sides]!;
      const k = 1 + (sideShade[j]! - 1) * 0.6;
      g.tri(a, b, apex, [shade(colCut, 0.86 * k), shade(colCut, 0.86 * k), shade(colCut, 1.05 * k)]);
    }
  } else if (o.capTop ?? true) {
    const c: V3 = [0, 0, 0];
    for (const p of top) {
      c[0] += p[0] / sides;
      c[1] += p[1] / sides;
      c[2] += p[2] / sides;
    }
    // 年轮：外圈树皮色的一圈薄边，里面是浅色木芯
    const inner = top.map((p) => lerp3(c, p, 0.8));
    for (let j = 0; j < sides; j++) {
      const j1 = (j + 1) % sides;
      g.quad(top[j]!, top[j1]!, inner[j1]!, inner[j]!, shade(col, 1.25));
    }
    g.polyFan(inner, c, colCut, shade(colCut, 0.78));
  }
  return g;
}

/** 木板：带倒角的长盒，长度沿 X，中心在原点。两端略有锯切误差 */
export function plank(rng: Rng, o: { len: number; w: number; t: number; col: Col; bevel?: number; jitter?: number }): Geo {
  const j = o.jitter ?? 0.03;
  const l = o.len * (1 + rng.range(-j, j));
  const col = shade(o.col, 1 + rng.range(-0.12, 0.12));
  const g = box([l, o.t, o.w * (1 + rng.range(-j, j) * 2)], { col, bevel: o.bevel ?? Math.min(o.t, o.w) * 0.22, colBevel: shade(col, 1.22) });
  return g;
}

// ───────────────────────── 球、石头 ─────────────────────────

/** 二十面体细分球，单位半径。返回顶点和三角形下标 */
export function icosphere(subdiv: number): { verts: V3[]; tris: [number, number, number][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts: V3[] = (
    [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
    ] as V3[]
  ).map(norm);
  let tris: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let s = 0; s < subdiv; s++) {
    const cache = new Map<number, number>();
    const mid = (a: number, b: number): number => {
      const key = a < b ? a * 100000 + b : b * 100000 + a;
      let m = cache.get(key);
      if (m === undefined) {
        m = verts.length;
        verts.push(norm(add(verts[a]!, verts[b]!)));
        cache.set(key, m);
      }
      return m;
    };
    const next: [number, number, number][] = [];
    for (const [a, b, c] of tris) {
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    tris = next;
  }
  verts = verts.map((v) => [v[0], v[1], v[2]] as V3);
  return { verts, tris };
}

export interface BlobOpts {
  /** 半轴长 (x, y, z) */
  size: V3;
  subdiv?: number;
  /** 噪声位移幅度（相对半径）与频率 */
  noise?: number;
  freq?: number;
  smooth?: boolean;
  col: Col;
  seed?: number;
  mat?: number;
}

/** 噪声鼓包的椭球（麻袋、草团、松针团）。中心在原点 */
export function blob(o: BlobOpts): Geo {
  const { verts, tris } = icosphere(o.subdiv ?? 1);
  const amp = o.noise ?? 0.15;
  const f = o.freq ?? 1.3;
  const seed = o.seed ?? 1;
  const pts = verts.map((v): V3 => {
    const k = 1 + fbm3(v[0] * f + 11.3, v[1] * f + 5.7, v[2] * f + 2.1, seed, 2) * amp;
    return [v[0] * k * o.size[0], v[1] * k * o.size[1], v[2] * k * o.size[2]];
  });
  const g = new Geo();
  const sg = o.smooth ? g.smoothGroup() : 0;
  for (const [a, b, c] of tris) g.tri(pts[a]!, pts[b]!, pts[c]!, o.col, { sg, mat: o.mat });
  return g;
}

export interface RockOpts {
  /** 半轴长 (x, y, z) */
  size: V3;
  subdiv?: number;
  /** 切面刀数 */
  cuts?: number;
  /** 切得多深：0.6 = 很碎很方，0.9 = 只削掉一点 */
  cutDepth?: [number, number];
  noise?: number;
  /** 'boulder' 各个方向都削；'crag' 以竖直的侧面和一个平顶为主（崖壁、石柱） */
  style?: 'boulder' | 'crag';
  col: Col;
  colTop?: Col;
  colDark?: Col;
  /** 顶面青苔色与覆盖度 0..1 */
  moss?: Col;
  mossAmount?: number;
  /** 底部压平到的高度（相对中心，单位：半轴 y 的倍数）；缺省 -0.55 */
  flatBottom?: number;
}

/**
 * 石头：细分球 → 噪声位移 → 一组平面削切（削出大块平面和硬棱，相当于扰动过的凸包）→ 压平底部。
 * 平面着色；颜色只由面的朝向决定（同一个切面上的三角形同色，读起来是一整块面）：朝上亮、朝下暗。
 * 中心在原点，底面在 y = flatBottom × size.y。
 */
export function rock(rng: Rng, o: RockOpts): Geo {
  const { verts, tris } = icosphere(o.subdiv ?? 2);
  const seed = rng.u32() & 0xffff;
  const amp = o.noise ?? 0.1;
  let pts = verts.map((v): V3 => {
    const k = 1 + fbm3(v[0] * 1.6 + 3.1, v[1] * 1.6 + 7.7, v[2] * 1.6 + 1.3, seed, 2) * amp;
    return [v[0] * k, v[1] * k, v[2] * k];
  });
  const cuts = o.cuts ?? 12;
  const [d0, d1] = o.cutDepth ?? [0.6, 0.84];
  const planes: { n: V3; d: number }[] = [];
  if (o.style === 'crag') {
    // 一圈竖直的侧面（方位角不均匀），一个略斜的平顶，再加几刀斜的倒角
    const sidesN = Math.max(5, Math.round(cuts * 0.55));
    let az = rng.range(0, TAU);
    for (let i = 0; i < sidesN; i++) {
      az += (TAU / sidesN) * rng.range(0.6, 1.4);
      planes.push({ n: norm([Math.cos(az), rng.range(-0.12, 0.22), Math.sin(az)]), d: rng.range(d0, d1) });
    }
    planes.push({ n: norm([rng.range(-0.25, 0.25), 1, rng.range(-0.25, 0.25)]), d: rng.range(0.62, 0.86) });
    for (let i = sidesN + 1; i < cuts; i++) {
      const a = rng.range(0, TAU);
      planes.push({ n: norm([Math.cos(a), rng.range(0.5, 1.1), Math.sin(a)]), d: rng.range(0.74, 0.92) });
    }
  } else {
    // 法线大致均匀地铺满上半球和侧面（斐波那契球 + 抖动），不切底
    const total = Math.round(cuts * 1.35);
    const golden = Math.PI * (3 - Math.sqrt(5));
    const phase = rng.range(0, TAU);
    for (let i = 0; i < total && planes.length < cuts; i++) {
      const y = 1 - (2 * (i + 0.5)) / total;
      if (y < -0.45) continue;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * golden + phase;
      const n = norm([Math.cos(a) * r + rng.range(-0.25, 0.25), y + rng.range(-0.2, 0.2), Math.sin(a) * r + rng.range(-0.25, 0.25)]);
      planes.push({ n, d: rng.range(d0, d1) });
    }
  }
  for (const { n, d } of planes) {
    pts = pts.map((p) => {
      const h = dot(p, n) - d;
      return h > 0 ? sub(p, mul(n, h)) : p;
    });
  }
  const fb = o.flatBottom ?? -0.55;
  pts = pts.map((p): V3 => [p[0] * o.size[0], Math.max(p[1], fb) * o.size[1], p[2] * o.size[2]]);
  const g = new Geo();
  const colTop = o.colTop ?? shade(o.col, 1.3);
  const colDark = o.colDark ?? shade(o.col, 0.62);
  const mossAmount = o.mossAmount ?? 0;
  const scale = Math.max(o.size[0], o.size[1], o.size[2]);
  const vcol = (p: V3, base: Col): Col => shade(base, lerp(0.72, 1, Math.min(1, Math.max(0, (p[1] / o.size[1] - fb) / 0.7))));
  for (const [a, b, c] of tris) {
    const pa = pts[a]!;
    const pb = pts[b]!;
    const pc = pts[c]!;
    const n = cross(sub(pb, pa), sub(pc, pa));
    const l = len(n);
    if (l < 1e-9) continue;
    const up = n[1] / l;
    // 朝向 → 颜色：顶亮、侧中、底暗；朝向量化到几档，同一切面上的三角形颜色一致
    const upQ = Math.round(up * 6) / 6;
    const azQ = Math.round((Math.atan2(n[2], n[0]) / TAU) * 10);
    let col: Col = upQ > 0 ? mix(o.col, colTop, Math.pow(upQ, 0.8)) : mix(o.col, colDark, Math.min(1, -upQ * 1.5));
    col = shade(col, 1 + (hash3(azQ, Math.round(upQ * 6), 0, seed) - 0.5) * 0.14);
    if (o.moss && mossAmount > 0 && up > 0.5) {
      // 青苔成片：用低频噪声决定哪一片长苔
      const cx = (pa[0] + pb[0] + pc[0]) / 3 / scale;
      const cy = (pa[1] + pb[1] + pc[1]) / 3 / scale;
      const cz = (pa[2] + pb[2] + pc[2]) / 3 / scale;
      const m = fbm3(cx * 1.4 + 9.1, cy * 1.4, cz * 1.4 + 4.3, seed + 77, 2) * 0.5 + 0.5;
      if (m < mossAmount) col = mix(col, o.moss, 0.8);
    }
    g.tri(pa, pb, pc, [vcol(pa, col), vcol(pb, col), vcol(pc, col)]);
  }
  return g;
}

export interface CragOpts {
  /** 底面外接半径 */
  radius: number;
  height: number;
  sides?: number;
  /** 顶面相对底面的收分 */
  taper?: number;
  /** 腰上的岩层台阶数 */
  ledges?: number;
  col: Col;
  colTop?: Col;
  colDark?: Col;
  moss?: Col;
  mossAmount?: number;
}

/**
 * 岩柱：不规则多边形截面的棱柱，往上收分，腰上有一两道岩层台阶，平顶带倒角。
 * 竖直的面暗、平顶和台阶亮，俯视下读得出"崖"。若干根高低错落地挤在一起就是崖壁。
 * 底在 y=-0.1，顶在 y=height，轴线在原点。
 */
export function crag(rng: Rng, o: CragOpts): Geo {
  const n = o.sides ?? rng.int(4, 6);
  const taper = o.taper ?? rng.range(0.56, 0.88);
  const colTop = o.colTop ?? shade(o.col, 1.3);
  const colDark = o.colDark ?? shade(o.col, 0.6);
  // 不等分的方位角 + 不等的半径
  const angles: number[] = [];
  const radial: number[] = [];
  let a = rng.range(0, TAU);
  for (let j = 0; j < n; j++) {
    angles.push(a);
    a += (TAU / n) * rng.range(0.55, 1.45);
    radial.push(rng.range(0.72, 1.18));
  }
  // 顶面是斜劈的一刀（斧劈皴的意思）：朝一个方向明显倾斜
  const tiltA = rng.range(0, TAU);
  const tiltK = rng.range(0.3, 0.75);
  const tiltX = Math.cos(tiltA) * tiltK;
  const tiltZ = Math.sin(tiltA) * tiltK;
  const leanX = rng.range(-0.13, 0.13);
  const leanZ = rng.range(-0.1, 0.1);
  const mk = (y: number, r: number, tilt: number): V3[] =>
    angles.map((ang, j): V3 => {
      const x = Math.cos(ang) * r * radial[j]! * o.radius;
      const z = -Math.sin(ang) * r * radial[j]! * o.radius;
      return [x + leanX * y, y + (x * tiltX + z * tiltZ) * tilt, z + leanZ * y];
    });
  const rings: V3[][] = [];
  const cols: Col[] = [];
  const push = (y: number, r: number, c: Col, tilt = 0): void => {
    rings.push(mk(y, r, tilt));
    cols.push(c);
  };
  const ledges = o.ledges ?? (o.height > 2 ? rng.int(1, 2) : o.height > 1 ? rng.int(0, 1) : 0);
  push(-0.1, 1.08, colDark);
  for (let l = 0; l < ledges; l++) {
    const y = o.height * ((l + 1) / (ledges + 1)) * rng.range(0.85, 1.1);
    const rOut = lerp(1.04, taper, y / o.height);
    const rIn = rOut - rng.range(0.07, 0.14);
    push(y, rOut, o.col, 0.4);
    push(y, rIn, colTop, 0.4); // 台阶面：亮
    push(y, rIn, shade(o.col, 0.8), 0.4); // 上一段岩壁的根：暗（与上一环重合，中间的面退化后被丢弃）
  }
  const bevel = Math.min(0.09, o.height * 0.15);
  push(o.height - bevel, taper, o.col, 1);
  push(o.height, taper - bevel / o.radius, mix(o.col, colTop, 0.7), 1);
  const sideShade: number[] = [];
  for (let j = 0; j < n; j++) sideShade.push(1 + rng.range(-0.12, 0.12));
  const mossy = o.moss !== undefined && rng.chance(o.mossAmount ?? 0);
  return loft(rings, {
    col: cols,
    sideShade,
    capEnd: true,
    capCol: mossy ? mix(colTop, o.moss!, 0.7) : colTop,
    capCenterCol: mossy ? mix(colTop, o.moss!, 0.85) : shade(colTop, 1.04),
  });
}

// ───────────────────────── 屋顶 ─────────────────────────

export interface TileRoofOpts {
  /** 沿屋脊方向（X）的长度 */
  length: number;
  /** 屋脊到檐口的水平距离（Z 方向，单坡） */
  depth: number;
  /** 屋脊比檐口高出多少 */
  rise: number;
  /** 瓦垄数（每坡） */
  rows?: number;
  /** 瓦垄凸起高度 */
  tileH?: number;
  /** 坡面的凹曲程度：1 = 直坡，越大檐口越平缓 */
  curve?: number;
  /** 两端山面的起翘高度 */
  lift?: number;
  col: Col;
  colRidge?: Col;
  colUnder?: Col;
}

/**
 * 双坡曲面屋顶，瓦垄是真几何（一垄一沟的折面），正脊两端起翘。
 * 屋脊沿 X，中心在原点，檐口在 y=0，屋脊在 y=rise。
 */
export function tileRoof(rng: Rng, o: TileRoofOpts): Geo {
  const g = new Geo();
  const rows = o.rows ?? 12;
  const tileH = o.tileH ?? 0.07;
  const curve = o.curve ?? 1.7;
  const lift = o.lift ?? 0.35;
  const colUnder = o.colUnder ?? shade(o.col, 0.5);
  const colRidge = o.colRidge ?? shade(o.col, 0.8);
  const nx = rows * 2;
  const ny = 5;
  const half = o.length / 2;
  const surf = (u: number, s: number, bump: number): V3 => {
    // u ∈ [-1, 1] 沿屋脊，s ∈ [0, 1] 屋脊→檐口
    const x = u * half * (1 + 0.04 * s); // 檐口略宽
    const y = o.rise * Math.pow(1 - s, curve) + lift * Math.pow(Math.abs(u), 3) * (0.35 + 0.65 * s) + bump;
    return [x, y, s * o.depth];
  };
  for (const side of [1, -1]) {
    const top: V3[][] = [];
    const under: V3[][] = [];
    for (let i = 0; i <= nx; i++) {
      const u = (i / nx) * 2 - 1;
      const crest = i % 2 === 1;
      const rowT: V3[] = [];
      const rowU: V3[] = [];
      for (let j = 0; j <= ny; j++) {
        const s = j / ny;
        const p = surf(u, s, crest ? tileH : 0);
        const q = surf(u, s, -0.06);
        rowT.push([p[0], p[1], p[2] * side]);
        rowU.push([q[0], q[1], q[2] * side]);
      }
      top.push(rowT);
      under.push(rowU);
    }
    const rowShade: number[] = [];
    for (let i = 0; i <= nx; i++) rowShade.push(1 + rng.range(-0.05, 0.05));
    const tileCol = (i: number, j: number): Col => {
      const crest = i % 2 === 1;
      const k = (crest ? 1.12 : 0.78) * (1 - 0.1 * (j / ny)) * rowShade[i]!;
      return shade(o.col, k);
    };
    const topGeo = sheet(top, tileCol);
    const underGeo = sheet(under, colUnder);
    if (side === 1) topGeo.flip();
    else underGeo.flip();
    g.add(topGeo).add(underGeo);
    // 檐口封边
    for (let i = 0; i < nx; i++) {
      const a = top[i]![ny]!;
      const b = top[i + 1]![ny]!;
      const c = under[i + 1]![ny]!;
      const d = under[i]![ny]!;
      quadOut(g, a, b, c, d, [0, -0.3, side], shade(o.col, 0.6));
    }
    // 山面封边
    for (const i of [0, nx]) {
      for (let j = 0; j < ny; j++) {
        quadOut(g, top[i]![j]!, top[i]![j + 1]!, under[i]![j + 1]!, under[i]![j]!, [i === 0 ? -1 : 1, 0, 0], shade(o.col, 0.6));
      }
    }
  }
  // 正脊：一根压在屋脊上的梁，跟着起翘走，两端收尖上扬
  const ridgePath: V3[] = [];
  const ridgeScale: number[] = [];
  const n = 10;
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * 2 - 1;
    const end = Math.pow(Math.abs(u), 4);
    ridgePath.push([u * half * 1.05, o.rise + lift * Math.pow(Math.abs(u), 3) * 0.35 + 0.06 + end * 0.22, 0]);
    ridgeScale.push(1 - end * 0.45);
  }
  const rw = Math.max(0.09, o.depth * 0.09);
  g.add(
    sweep(
      [
        [-rw, -0.08],
        [rw, -0.08],
        [rw * 0.7, 0.12],
        [-rw * 0.7, 0.12],
      ],
      ridgePath,
      { col: colRidge, scale: ridgeScale, up: [0, 1, 0], caps: true },
    ),
  );
  return g;
}

export interface ThatchBandOpts {
  col: Col;
  colEdge?: Col;
  /** 下沿参差的幅度（米） */
  ragged?: number;
  /** 草层厚度（下沿往里收的台阶） */
  thickness?: number;
  open?: boolean;
}

/**
 * 一层茅草：从上沿（inner，贴着屋面）铺到下沿（outer，往外挑、参差不齐），下沿带一圈厚度。
 * upper / lower 点数相同、一一对应。多层自上而下叠起来就是茅草顶。
 */
export function thatchBand(rng: Rng, upper: readonly V3[], lower: readonly V3[], o: ThatchBandOpts): Geo {
  const g = new Geo();
  const n = upper.length;
  const ragged = o.ragged ?? 0.08;
  const th = o.thickness ?? 0.1;
  const colEdge = o.colEdge ?? shade(o.col, 0.62);
  const low: V3[] = [];
  const mid: V3[] = [];
  const lip: V3[] = [];
  const cu: Col[] = [];
  const cm: Col[] = [];
  const cl: Col[] = [];
  for (let j = 0; j < n; j++) {
    const u = upper[j]!;
    const l = lower[j]!;
    const dir = norm(sub(l, u));
    // 下沿一长一短交错，再加随机：草梢参差
    const r = (j % 2 === 0 ? ragged * 0.6 : -ragged * 0.6) + rng.range(-ragged, ragged) * 0.7;
    const p = add(l, mul(dir, r));
    low.push(p);
    mid.push(lerp3(u, p, 0.72));
    // 厚度：下沿往回、往下收
    lip.push(add(p, add(mul(dir, -th * 1.2), [0, -th, 0])));
    // 竖向的一缕一缕：每列明暗不同
    const k = 1 + rng.range(-0.15, 0.15);
    cu.push(shade(o.col, 1.06 * k));
    cm.push(shade(o.col, 0.94 * k));
    cl.push(shade(o.col, 0.7 * k));
  }
  const segs = o.open ? n - 1 : n;
  for (let j = 0; j < segs; j++) {
    const j1 = (j + 1) % n;
    const out = cross(sub(upper[j1]!, upper[j]!), sub(low[j]!, upper[j]!));
    // 屋面应当朝上
    const outward: V3 = out[1] >= 0 ? out : mul(out, -1);
    quadOut(g, upper[j]!, upper[j1]!, mid[j1]!, mid[j]!, outward, [cu[j]!, cu[j1]!, cm[j1]!, cm[j]!]);
    quadOut(g, mid[j]!, mid[j1]!, low[j1]!, low[j]!, outward, [cm[j]!, cm[j1]!, cl[j1]!, cl[j]!]);
    quadOut(g, low[j]!, low[j1]!, lip[j1]!, lip[j]!, [-outward[0], -Math.abs(outward[1]) - 0.5, -outward[2]], colEdge);
  }
  return g;
}

/** 把一个 Geo 的每个三角形按面随机调一点明暗（手绘感） */
export function varyFaces(g: Geo, rng: Rng, amount = 0.06): Geo {
  for (let t = 0; t < g.triCount; t++) {
    const k = 1 + rng.range(-amount, amount);
    for (let i = 0; i < 9; i++) g.col[t * 9 + i] = Math.min(1, g.col[t * 9 + i]! * k);
  }
  return g;
}

/** 按位置的噪声位移（重合的顶点一起动，不会裂） */
export function displace(g: Geo, amp: number, freq: number, seed: number): Geo {
  return g.mapPos((p) => [
    p[0] + fbm3(p[0] * freq, p[1] * freq, p[2] * freq, seed, 2) * amp,
    p[1] + fbm3(p[0] * freq + 31.7, p[1] * freq, p[2] * freq, seed + 1, 2) * amp,
    p[2] + fbm3(p[0] * freq, p[1] * freq + 17.3, p[2] * freq, seed + 2, 2) * amp,
  ]);
}

// ───────────────────────── 画上去的墨线 ─────────────────────────

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * 一笔墨线：沿折线铺一条贴在表面上的细带（两头收尖，中间粗，像毛笔的一笔）。
 * 引擎的描边只管轮廓和硬棱，布褶、草缕、木纹这些"面上的线"得自己画成几何。
 * normalAt 给出每个点处表面的法线（细带朝它抬起 lift 米，免得和表面打架）。
 */
export function inkStroke(
  pts: readonly V3[],
  normalAt: V3 | ((i: number) => V3),
  o: { width: number; col: Col; lift?: number; taper?: number; mat?: number },
): Geo {
  const g = new Geo();
  const n = pts.length;
  if (n < 2) return g;
  const lift = o.lift ?? 0.012;
  const taper = o.taper ?? 0.35;
  const nrmAt = (i: number): V3 => norm(typeof normalAt === 'function' ? normalAt(i) : (normalAt as V3));
  const left: V3[] = [];
  const right: V3[] = [];
  for (let i = 0; i < n; i++) {
    const nn = nrmAt(i);
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(n - 1, i + 1)]!;
    const side = norm(cross(sub(b, a), nn));
    const t = i / (n - 1);
    // 两头细中间粗
    const w = o.width * 0.5 * (taper + (1 - taper) * Math.sin(Math.PI * clamp01(t * 0.9 + 0.05)));
    const c = add(pts[i]!, mul(nn, lift));
    left.push(add(c, mul(side, w)));
    right.push(sub(c, mul(side, w)));
  }
  for (let i = 0; i + 1 < n; i++) {
    quadOut(g, left[i]!, left[i + 1]!, right[i + 1]!, right[i]!, nrmAt(i), o.col, o.mat === undefined ? undefined : { mat: o.mat });
  }
  return g;
}

export interface ThatchSlopeOpts {
  /** 自上而下叠几层 */
  tiers: number;
  col: Col;
  colDark: Col;
  /** 草缕之间的墨线色 */
  ink?: Col;
  /** 一束草的宽度（米） */
  bundle?: number;
  /** 檐口往外多挑出的长度占坡长的比例 */
  overhang?: number;
  /** 每层下沿翘起的厚度（米） */
  thickness?: number;
}

/**
 * 一面茅草坡：四个角是 脊左、脊右、檐右、檐左。自上而下叠 tiers 层，每层由一束一束的草拼成：
 * 每束是一条窄片加一个尖梢，相邻的束一明一暗、长短不齐，下沿露出一道深色的断面。
 * 俯视小尺寸下读起来是"一缕一缕的草"，不是一块布。
 */
export function thatchSlope(rng: Rng, ridgeL: V3, ridgeR: V3, eaveR: V3, eaveL: V3, o: ThatchSlopeOpts): Geo {
  const g = new Geo();
  const P = (u: number, v: number): V3 => lerp3(lerp3(ridgeL, ridgeR, u), lerp3(eaveL, eaveR, u), v);
  let nrm = norm(cross(sub(ridgeR, ridgeL), sub(eaveL, ridgeL)));
  if (nrm[1] < 0) nrm = mul(nrm, -1);
  const down = sub(P(0.5, 1), P(0.5, 0));
  const width = Math.max(len(sub(ridgeR, ridgeL)), len(sub(eaveR, eaveL)));
  const slopeLen = Math.max(len(sub(eaveL, ridgeL)), 0.1);
  const bundleW = o.bundle ?? 0.13;
  const th = o.thickness ?? 0.09;
  const lipCol = o.ink ?? shade(o.colDark, 0.45);
  const over = o.overhang ?? 0.06;
  // 自下而上铺：上层压着下层
  for (let t = o.tiers - 1; t >= 0; t--) {
    // 每层往上多伸一截压在上一层下面：上一层的短草束够不到的地方（最多短 0.115 / 坡长）不能露出屋面下的东西，
    // 否则从缝里看到的是别的物体，边缘检测会在那里描一个闪烁的黑点
    const v0 = Math.max(0, t / o.tiers - Math.max(0.05, 0.2 / slopeLen));
    const v1 = (t + 1) / o.tiers + (t === o.tiers - 1 ? over : 0.05);
    const nb = Math.max(3, Math.round(width / bundleW));
    // 束的边界：不等宽
    const us: number[] = [0];
    for (let i = 1; i < nb; i++) us.push((i + rng.range(-0.28, 0.28)) / nb);
    us.push(1);
    // 这一层整体的起伏：下沿是一条慢慢波动的线，上面再叠每束的长短
    const wavePhase = rng.range(0, TAU);
    const waveFreq = rng.range(1.5, 3.2);
    for (let i = 0; i < nb; i++) {
      // 相邻的束像瓦片一样互相压一点边（各往外宽 6%，隔一束抬高 6 毫米）。
      // 如果两束只是共用一条边、长短又不一样，这条边在两边被切成不同的线段，光栅化时会漏出单像素的缝，
      // 边缘检测把每个漏点描成一个小黑十字，镜头一动就闪
      const lap = (us[i + 1]! - us[i]!) * 0.06;
      const ua = us[i]! - (i > 0 ? lap : 0);
      const ub = us[i + 1]! + (i < nb - 1 ? lap : 0);
      const um = (ua + ub) / 2;
      const bump = (i % 2) * 0.006;
      // 相邻的束一明一暗，偶尔夹一束很深的（旧草）
      const k = (i % 2 === 0 ? 1.06 : 0.9) * (1 + rng.range(-0.08, 0.08));
      const base = mix(o.col, o.colDark, rng.chance(0.16) ? rng.range(0.5, 0.85) : rng.range(0, 0.2));
      const cTop = shade(base, 1.06 * k);
      const cBot = shade(base, 0.74 * k);
      const dl = Math.sin(um * TAU * waveFreq + wavePhase) * 0.035 + (i % 2 === 0 ? 0.03 : -0.03) + rng.range(-0.04, 0.04);
      const ve = v1 + dl / slopeLen;
      const tip = rng.range(0.07, 0.13) / slopeLen;
      // 抬起量只跟 v 有关：相邻的束落在同一个斜面上，束与束之间不留缝
      const liftAt = (v: number): number => 0.012 + bump + (th - 0.012) * ((v - v0) / (v1 - v0));
      const a = add(P(ua, v0), mul(nrm, liftAt(v0)));
      const b = add(P(ub, v0), mul(nrm, liftAt(v0)));
      const c = add(P(ub, ve - tip), mul(nrm, liftAt(ve - tip)));
      const d = add(P(ua, ve - tip), mul(nrm, liftAt(ve - tip)));
      const e = add(P(um + rng.range(-0.3, 0.3) * (ub - ua), ve), mul(nrm, liftAt(ve)));
      quadOut(g, a, b, c, d, nrm, [cTop, cTop, cBot, cBot]);
      triOut(g, d, c, e, nrm, shade(cBot, 0.92));
      // 尖梢下面的断面：深色，从上面看就是每层下沿的一道墨线
      const back = 0.07 / slopeLen;
      const d2 = P(ua, ve - tip - back);
      const c2 = P(ub, ve - tip - back);
      const e2 = P(um, ve - back);
      quadOut(g, d, e, e2, d2, down, lipCol);
      quadOut(g, e, c, c2, e2, down, lipCol);
    }
  }
  return g;
}
