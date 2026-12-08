// 地面：任意矩形的一块地面。取色函数（画法）和网格都在这里。
// 画法（paintGround / paintAbyss）是从武侠梦搬来的水墨画法，配色取自 color.ts 的 tone；网格（buildGroundPatch / buildGroundModel）与画法无关，
// 传任何 (x, z) → 颜色 的函数都行。引擎用自己的地面材质画它，顶点色当底色。
import type { MeshData, ModelData } from '@dream/format';
import { mix, tone } from './color';
import { Geo } from './geo';
import { type Col, type V2, type V3, clamp, fbm3, lerp, pointInPolygon, smoothstep } from './math';
import { buildMesh, KIT_MATERIALS } from './mesh';

/** 地面画什么：只有几何事实，不知道摆件 id */
export interface GroundSpec {
  seed: number;
  /** 院子（夯土地面）的范围 [x0, x1, z0, z1]，外面是草地 */
  yard: [number, number, number, number];
  /** 踩出来的路（折线，[x, z]）。可以没有 */
  paths: readonly (readonly V2[])[];
  /** 贴地的东西（阻挡多边形）：脚下颜色深一圈，让摆件"坐"在地上。reach 是晕开多远（米） */
  feet: readonly { poly: readonly V2[]; reach: number }[];
  /** 草屑：[x, z, 半径]（棚子和帐篷门口、木人桩脚下） */
  straw: readonly (readonly [number, number, number])[];
  /** 火（世界坐标）：离地不到 0.8 米的（篝火）周围烧出焦土 */
  fires: readonly V3[];
  /** 把火光的暖色光斑画进地面颜色（引擎没有点光时用）。缺省 true */
  firelight?: boolean;
  /**
   * 多块院子（格子地牢：每间房、每条走廊一块，[x0, x1, z0, z1]）。给了就取它们的并集当"院内"，yard 不再用。
   * 相邻的两块要么相接要么重叠（并集里不留缝），否则缝上会长出一道草
   */
  yards?: readonly (readonly [number, number, number, number])[];
  /** 铺了石板的范围（聚义厅）：夯土换成发青的石色，一块块石板深浅略有不同 */
  paved?: readonly (readonly [number, number, number, number])[];
  /** 地上的圆纹（聚义厅正中）：[x, z, 半径]。外一圈墨线、里一圈鎏金线（不用朱砂：朱砂留给敌人的预警） */
  rings?: readonly (readonly [number, number, number])[];
}

/** 地面网格的范围：场地四周先铺一圈细网格（apron），再往外铺一大圈粗网格（far） */
export interface GroundOptions {
  /** 细网格的步长（米） */
  step?: number;
  /** 场地外细网格的宽度（米） */
  apron?: number;
  /** 再往外粗网格的宽度（米）。0 = 不铺 */
  far?: number;
  /** 粗网格的步长（米），缺省 0.5 */
  farStep?: number;
}

/** 点到一组折线的最短距离；没有折线时为正无穷 */
function distToPaths(x: number, z: number, paths: readonly (readonly V2[])[]): number {
  let best = Infinity;
  for (const path of paths) {
    for (let i = 0; i + 1 < path.length; i++) {
      const [ax, az] = path[i]!;
      const [bx, bz] = path[i + 1]!;
      const dx = bx - ax;
      const dz = bz - az;
      const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
      if (d < best) best = d;
    }
  }
  return best;
}

/** 点到多边形的距离（在里面为 0） */
function distToPolygon(x: number, z: number, poly: readonly V2[]): number {
  if (pointInPolygon(x, z, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i]!;
    const [bx, bz] = poly[(i + 1) % poly.length]!;
    const dx = bx - ax;
    const dz = bz - az;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    if (d < best) best = d;
  }
  return best;
}

function aabb(poly: readonly V2[]): [number, number, number, number] {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const [x, z] of poly) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return [x0, x1, z0, z1];
}

/**
 * 地面的"画法"：返回一个取色函数。水墨的路子——大面积是宣纸色的夯土，深浅靠几档墨色晕出来：
 * 院内夯土、踩白了的路、院外发灰的草地、墙根和杂物脚下积的深色、火堆周围的焦土。
 */
export function paintGround(spec: GroundSpec): (x: number, z: number) => Col {
  const s = spec.seed;
  const [x0, x1, z0, z1] = spec.yard;
  const feet = spec.feet.map((f) => ({ poly: f.poly, box: aabb(f.poly), reach: f.reach }));
  const strawSpots = spec.straw;
  const paths = spec.paths;
  const fires = spec.fires;
  const firelight = spec.firelight !== false;
  const yards = spec.yards;
  const paved = spec.paved ?? [];
  const rings = spec.rings ?? [];
  /** 到院子边界的有符号距离（院内为正）；多块院子取并集（各块里取最大的那个，块外是近似值，够用） */
  const yardDistance = (x: number, z: number): number => {
    if (yards === undefined) return Math.min(x - x0, x1 - x, z - z0, z1 - z);
    let best = -Infinity;
    for (const y of yards) {
      const d = Math.min(x - y[0], y[1] - x, z - y[2], y[3] - z);
      if (d > best) best = d;
    }
    return best;
  };
  return (x: number, z: number): Col => {
    const raw0 = yardDistance(x, z);
    // 离院子远了以后只留低频的深浅：细网格和外圈的粗网格在交界处颜色才对得上，不露接缝
    const away = Math.max(0, -raw0);
    const hf = 1 - smoothstep(7, 12, away);
    const nLow = fbm3(x * 0.07, 0, z * 0.07, s + 5, 1);
    const n1 = lerp(nLow, fbm3(x * 0.16, 0, z * 0.16, s + 11, 3), hf);
    const n2 = fbm3(x * 0.55 + 40, 0, z * 0.55, s + 23, 3) * hf;
    const n3 = fbm3(x * 1.9, 0, z * 1.9 + 9, s + 37, 2) * hf;
    // 到院子边界的有符号距离（院内为正），边界用噪声搅一搅
    const inside = raw0 + n1 * 1.8 + n3 * 0.5;
    const yardK = smoothstep(-0.7, 0.7, inside);
    // 院内：宣纸色的夯土，两档深浅，交界是硬一点的水渍边
    const damp = smoothstep(0.05, 0.14, n1) * 0.34 + smoothstep(0.12, 0.2, n2) * 0.3;
    let yard: Col = mix(tone.groundPaper, tone.groundDamp, clamp(damp + n3 * 0.08, 0, 1));
    // 石板地：发青的石色盖在夯土上，两米见方的石板一块一个深浅，板缝压一道暗色
    for (const p of paved) {
      const d = Math.min(x - p[0], p[1] - x, z - p[2], p[3] - z);
      if (d <= -0.6) continue;
      const k = smoothstep(-0.5, 0.3, d + n3 * 0.35);
      const sx = Math.floor((x - p[0]) / 2);
      const sz = Math.floor((z - p[2]) / 2 + (sx & 1) * 0.5);
      const slab = (((sx * 73856093) ^ (sz * 19349663) ^ (s * 83492791)) >>> 0) % 7;
      const fx = (x - p[0]) / 2 - sx;
      const fz = (z - p[2]) / 2 + (sx & 1) * 0.5 - Math.floor((z - p[2]) / 2 + (sx & 1) * 0.5);
      const seam = Math.min(fx, 1 - fx, fz, 1 - fz) < 0.07 ? 0.2 : 0;
      const stone: Col = mix(mix(tone.stoneLight, tone.stone, 0.25 + slab * 0.07 + damp * 0.5), tone.groundPaper, 0.3);
      yard = mix(yard, mix(stone, tone.stoneDark, seam), k * 0.82);
    }
    // 院外：发灰的草地，像湿画法晕开的一大片——只有两三档深浅，交界是软的。
    // 值噪声直接卡阈值会出一格一格的方块（格子边长就是噪声的周期），所以先把取样坐标搅一搅（域扭曲），
    // 斑块的边就不再跟着坐标轴走；露土的斑块压得很淡，只在近处有
    const wx = x + fbm3(x * 0.13 + 17, 0, z * 0.13, s + 51, 2) * 4.5;
    const wz = z + fbm3(x * 0.13, 0, z * 0.13 + 29, s + 53, 2) * 4.5;
    const m1 = fbm3(wx * 0.085, 0, wz * 0.085, s + 61, 2);
    const m2 = fbm3(wx * 0.3 + 11, 0, wz * 0.3, s + 67, 2) * hf;
    const bare = smoothstep(0.12, 0.5, m2) * 0.32;
    let wild: Col = mix(mix(tone.groundGrass, tone.groundGrassDark, smoothstep(-0.25, 0.35, m1 + m2 * 0.25) * 0.75), tone.groundDamp, bare);
    const out = Math.max(0, -inside);
    wild = mix(wild, tone.groundGrassDark, smoothstep(8, 26, out) * 0.3);
    let col: Col = mix(wild, yard, yardK);
    // 院子边缘一圈草根和湿土
    col = mix(col, tone.groundGrassDark, (1 - smoothstep(0, 1.3, Math.abs(inside))) * 0.3);
    if (paths.length > 0) {
      // 路：踩白了的土，两边有一道被脚带出来的深色
      const raw = distToPaths(x, z, paths);
      const d = raw + n2 * 0.7 + n3 * 0.25;
      const pathK = 1 - smoothstep(0.9, 1.9, d);
      col = mix(col, tone.groundPath, pathK * 0.85);
      col = mix(col, tone.groundDamp, smoothstep(1.5, 2.1, d) * (1 - smoothstep(2.1, 3.0, d)) * 0.35);
      // 车辙：路中间两道压出来的深印，断断续续，把视线引向寨门
      const rut = 1 - smoothstep(0.1, 0.24, Math.abs(raw - 0.62));
      col = mix(col, tone.groundDamp, rut * (0.25 + 0.45 * smoothstep(-0.25, 0.2, n2)) * (1 - smoothstep(1.0, 1.4, raw)));
    }
    // 地上的圆纹：两圈线，被踩得断断续续
    for (const ring of rings) {
      const d = Math.hypot(x - ring[0], z - ring[1]);
      if (d > ring[2] + 1) continue;
      const worn = 0.55 + 0.45 * smoothstep(-0.2, 0.25, n2 + n3 * 0.4);
      const outer = 1 - smoothstep(0.16, 0.34, Math.abs(d - ring[2]));
      const inner = 1 - smoothstep(0.1, 0.26, Math.abs(d - ring[2] * 0.72));
      col = mix(col, tone.inkSoft, outer * 0.6 * worn);
      col = mix(col, tone.goldDark, inner * 0.55 * worn);
    }
    // 棚子、帐篷门口散落的草屑
    let straw = 0;
    for (const sp of strawSpots) {
      const r = Math.hypot(x - sp[0], z - sp[1]);
      const k = (1 - smoothstep(sp[2] * 0.4, sp[2], r + n3 * 0.6)) * smoothstep(-0.1, 0.25, n3 + n2 * 0.5);
      if (k > straw) straw = k;
    }
    col = mix(col, tone.groundStraw, straw * 0.8);
    // 墙根、杂物脚下
    let grime = 0;
    for (const f of feet) {
      const r = f.reach;
      if (x < f.box[0] - r || x > f.box[1] + r || z < f.box[2] - r || z > f.box[3] + r) continue;
      const k = 1 - smoothstep(0.05, r, distToPolygon(x, z, f.poly) + n3 * 0.25);
      if (k > grime) grime = k;
    }
    col = mix(col, tone.groundGrime, grime * 0.5);
    // 火堆周围的焦土
    for (const f of fires) {
      if (f[1] > 0.8) continue; // 火盆离地高，不烧地
      const r = Math.hypot(x - f[0], z - f[2]);
      col = mix(col, tone.ash, (1 - smoothstep(0.7, 2.0, r + n2 * 0.4)) * 0.6);
    }
    // 火光：没有点光源时，火盆和篝火照在地上的暖色光斑画进地面颜色里（一圈往外淡的鎏金色晕染）。
    // 边缘用噪声搅一下，是晕开的水渍而不是一个正圆
    if (firelight) {
      for (const f of fires) {
        const r = Math.hypot(x - f[0], z - f[2]) + n2 * 0.5 + n3 * 0.2;
        const reach = f[1] > 0.8 ? 3.4 : 3.9;
        const k = 1 - smoothstep(0.5, reach, r);
        col = mix(col, tone.groundFirelight, k * k * 0.85);
      }
    }
    return col;
  };
}

function groundGrid(
  name: string,
  paint: (x: number, z: number) => Col,
  xa: number,
  xb: number,
  za: number,
  zb: number,
  step: number,
  y: number,
  height?: (x: number, z: number) => number,
): MeshData {
  const g = new Geo();
  const nx = Math.max(1, Math.round((xb - xa) / step));
  const nz = Math.max(1, Math.round((zb - za) / step));
  // 步长按范围取整：范围不是步长的整数倍时格子略微拉伸，边界仍然对齐
  const sx = (xb - xa) / nx;
  const sz = (zb - za) / nz;
  const sg = g.smoothGroup();
  const cols: Col[][] = [];
  for (let i = 0; i <= nx; i++) {
    const row: Col[] = [];
    for (let j = 0; j <= nz; j++) row.push(paint(xa + i * sx, za + j * sz));
    cols.push(row);
  }
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const px = xa + i * sx;
      const qx = px + sx;
      const pz = za + j * sz;
      const qz = pz + sz;
      if (height === undefined) {
        g.quad([px, y, pz], [px, y, qz], [qx, y, qz], [qx, y, pz], [cols[i]![j]!, cols[i]![j + 1]!, cols[i + 1]![j + 1]!, cols[i + 1]![j]!], { sg });
      } else {
        const h = (a: number, b: number): number => y + height(a, b);
        g.quad([px, h(px, pz), pz], [px, h(px, qz), qz], [qx, h(qx, qz), qz], [qx, h(qx, pz), pz], [cols[i]![j]!, cols[i]![j + 1]!, cols[i + 1]![j + 1]!, cols[i + 1]![j]!], { sg });
      }
    }
  }
  return buildMesh(g, name, { ao: false });
}

/**
 * 一小块地面（格子地牢按块铺）：只有一个网格 'ground'，范围 rect = [x0, x1, z0, z1]，步长 step，高度 y（给了 height 时每个顶点再加 height(x, z)：画面上的地形起伏，客户端设计 §22）。
 * 相邻的块只要范围和步长对得上格点，接缝处的顶点位置和颜色就相同（颜色只由世界坐标决定）。
 */
export function buildGroundPatch(
  name: string,
  paint: (x: number, z: number) => Col,
  rect: readonly [number, number, number, number],
  step: number,
  y = 0,
  height?: (x: number, z: number) => number,
): ModelData {
  return {
    name,
    source: 'procedural',
    meshes: [groundGrid('ground', paint, rect[0], rect[1], rect[2], rect[3], step, y, height)],
    materials: [{ ...KIT_MATERIALS[0]!, name: 'ground', outline: false }],
    textures: [],
    clips: [],
  };
}

/**
 * 一块矩形场地的地面：平面，顶点色由 paint 给。
 * 网格 'ground' 是细的（场地 + apron），'ground_far' 是粗的一大圈，压在细网格下面 3 厘米，
 * 只为了相机拉远时画面里不露出地面的边。
 * rect = [x0, x1, z0, z1]。
 */
export function buildGroundModel(
  name: string,
  paint: (x: number, z: number) => Col,
  rect: readonly [number, number, number, number],
  options: GroundOptions = {},
): ModelData {
  const step = options.step ?? 0.25;
  // apron 要大于取色函数里"只留低频"的距离（12 米），接缝才看不出来
  const apron = options.apron ?? 13;
  const far = options.far ?? 30;
  const [x0, x1, z0, z1] = rect;
  const meshes: MeshData[] = [groundGrid('ground', paint, x0 - apron, x1 + apron, z0 - apron, z1 + apron, step, 0)];
  if (far > 0) {
    const m = apron + far;
    meshes.push(groundGrid('ground_far', paint, x0 - m, x1 + m, z0 - m, z1 + m, options.farStep ?? 0.5, -0.03));
  }
  return {
    name,
    source: 'procedural',
    meshes,
    materials: [{ ...KIT_MATERIALS[0]!, name: 'ground', outline: false }],
    textures: [],
    clips: [],
  };
}

/** 深渊的画法（格子地牢的虚空铺成崖下的深渊）要知道的几何事实 */
export interface AbyssSpec {
  seed: number;
  /** 可走的地面块 [x0, x1, z0, z1]（房间和走廊）：离它们越远越深 */
  floors: readonly (readonly [number, number, number, number])[];
  /**
   * 按场景换色（线性 RGB）——face 贴着地面那一圈的崖面、deep 往下去的墨、mist 云海。
   * 不写的是缺省的那一套（暗石、墨里带一点靛、玉青的云）；也可以换成冷的青灰（缺省的那一圈在雪地边上偏暗绿）
   */
  face?: Col;
  deep?: Col;
  mist?: Col;
}

/** 深渊的墨（VOID）、崖面（VOID_FACE）、云海（MIST） */
const ABYSS_VOID: Col = mix(tone.ink, tone.indigoCloth, 0.28);
const ABYSS_FACE: Col = mix(tone.stoneDark, tone.ink, 0.35);
const ABYSS_MIST: Col = mix(tone.paper, tone.jade, 0.5);

/**
 * 深渊的取色函数：贴着地面的一圈是崖面的暗石色，往外两三米融进墨里（"往下去"）；墨上漂着几条低频的云海，
 * 离地面越远云越浓（俯看时画面边上是一片云，看不到底）。颜色只由世界坐标决定：相邻的块接缝对得上
 */
export function paintAbyss(spec: AbyssSpec): (x: number, z: number) => Col {
  const { seed, floors } = spec;
  const FACE = spec.face ?? ABYSS_FACE;
  const VOID = spec.deep ?? ABYSS_VOID;
  const MIST = spec.mist ?? ABYSS_MIST;
  const dist = (x: number, z: number): number => {
    let d = Infinity;
    for (const f of floors) {
      const dx = Math.max(f[0] - x, 0, x - f[1]);
      const dz = Math.max(f[2] - z, 0, z - f[3]);
      d = Math.min(d, Math.hypot(dx, dz));
      if (d === 0) return 0;
    }
    return d;
  };
  return (x, z) => {
    const d = dist(x, z);
    const depth = smoothstep(0.4, 3.5, d);
    let c = mix(FACE, VOID, Math.pow(depth, 0.7));
    // 云海：拉长的低频噪声（东西向的云带），远处浓
    const n = fbm3(x * 0.045, z * 0.11, 0.5, seed + 917, 3);
    const n2 = fbm3(x * 0.16, z * 0.22, 2.5, seed + 433, 2);
    const cloud = clamp((n * 0.9 + n2 * 0.35 + 0.12) * 1.6, 0, 1) * smoothstep(2, 9, d);
    c = mix(c, mix(MIST, VOID, 0.45), cloud * 0.75);
    return c;
  };
}
