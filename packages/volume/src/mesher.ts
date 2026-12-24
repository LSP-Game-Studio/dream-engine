// 场 → 网格：把一个方块切成 n × n × n 格，表面穿过的每格放一个顶点（各条棱上过零点的平均），相邻四格连成一个四边形
// （surface nets）。同样精度的邻居各算各的也严丝合缝：公共的点取的是同一个位置，每条棱只归一块管。
// 精度不同的邻居对不齐，边上往石头里垂一圈裙边（skirt）挡住缝。
// 纯计算，能放在 Worker 里。结果是 @dream/format 的网格数组，直接能打包上传。
import type { Field, V3 } from './field';
import { fieldNormal } from './probe';

export interface Painted {
  /** 线性颜色 0..1 */
  r: number;
  g: number;
  b: number;
  /** 料的编号（几种料就分几段，见 FieldMesh.runs）；缺省 0 */
  material: number;
  /** 环境光遮蔽，乘在算出来的上面（1 = 不动）：洞里没有天光，自己往下压 */
  ao: number;
  /**
   * 这一点上还掺着另一种料：编号、占几成 0..1、它自己的颜色。写了它，交界上的三角形两种料各出一份，
   * 顶点的 uv 是这种料在 0..1 里占的一段（FieldMesh.uvs）——材质开 layerNoise，交界就是噪声的形状，不是三角形的锯齿。
   * 只掺一种；share 为 0 = 没有
   */
  also: { material: number; share: number; r: number; g: number; b: number };
}
/** 给每个顶点上色：位置、外法线 → 写进 out */
export type Paint = (x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Painted) => void;
export interface MeshJob {
  /** 方块的最小角（米）、每格多大、每边几格 */
  origin: Readonly<V3>;
  cell: number;
  n: number;
  paint?: Paint;
  /** 裙边垂多深（几格）；0 = 不要。缺省 1.5 */
  skirt?: number;
  /**
   * 裙边往邻居那边斜出去多远（几格）；0 = 直着往里垂（缺省）。
   * 精度不同的两块，一块画到边外半小格、一块从边里半大格才开始，当中空着一条，两边的裙边都直着垂就从当中望穿了；斜着垂就在里头交上。
   * 斜出去的那头不在石头里就少斜一点
   */
  lap?: number;
  /**
   * 方块的边面上，离表面这么近（几格）的石头封一层盖子；0 = 不要（缺省）。
   * 石面和边面差不多平行的时候裙边管不着：精度不同的邻居，一个说边面上是石头（它的表面归对面画）、一个说是空的，两边都没画，就从石头的断口一眼望穿。
   * 盖子平时埋在邻居的石头里，看不见
   */
  lid?: number;
  /** 沿法线往外探这么远（米）看开不开阔，算遮蔽；空的 = 不算 */
  reach?: readonly number[];
}
export interface FieldMesh {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  ao: Float32Array;
  /** 每种料占的一段 [x, y)；没有掺着的料时不给 */
  uvs?: Float32Array;
  indices: Uint32Array;
  /** 索引按料分的段 */
  runs: { material: number; start: number; count: number }[];
  bounds: { min: V3; max: V3 };
}

/** 一格一格取太慢：四格一块，块当中离表面够远就整块不取（约定见 field.ts 的 steep、usual） */
const BLOCK = 4;
/** 排在一块前头的十三个邻居 [x, y, z] */
const BEFORE = [-1, 0, 0, -1, -1, 0, 0, -1, 0, 1, -1, 0, -1, -1, -1, 0, -1, -1, 1, -1, -1, -1, 0, -1, 0, 0, -1, 1, 0, -1, -1, 1, -1, 0, 1, -1, 1, 1, -1];

export function meshField(field: Field, job: MeshJob): FieldMesh | null {
  const { cell, n } = job, [ox, oy, oz] = job.origin;
  const m = n + 2; // 样点数：0..n+1
  const f = field.within ? field.within({ min: [ox - cell, oy - cell, oz - cell], max: [ox + cell * (n + 2), oy + cell * (n + 2), oz + cell * (n + 2)] }) : field;
  const steep = f.steep ?? 1, jump = f.jump ?? 0;
  const whole = f.at(ox + (cell * (n + 1)) / 2, oy + (cell * (n + 1)) / 2, oz + (cell * (n + 1)) / 2);
  if (Math.abs(whole) > steep * cell * (n + 1) * 0.8661 + jump) return null;
  const V = new Float32Array(m * m * m), B = Math.ceil(m / BLOCK), B2 = B * B, half = ((BLOCK - 1) / 2) * cell;
  // 先问每块当中：离表面近的逐点取，别的整块填这个数。多近算近，照场"通常"的陡度（usual）——照最坏的 steep 来，几乎一块也跳不过去
  const fill = new Float32Array(B2 * B), full = new Uint8Array(B2 * B), todo: number[] = [], slope = Math.min(steep, f.usual ?? steep), reach = slope * (half + cell) * 1.7321 + (f.usual === undefined ? jump : Math.min(jump, cell));
  const need = (b: number): void => {
    if (full[b]) return;
    full[b] = 1;
    todo.push(b);
  };
  for (let bz = 0, b = 0; bz < B; bz++) for (let by = 0; by < B; by++) for (let bx = 0; bx < B; bx++, b++) {
    const mid = (fill[b] = f.at(ox + bx * BLOCK * cell + half, oy + by * BLOCK * cell + half, oz + bz * BLOCK * cell + half));
    if (Math.abs(mid) <= reach) need(b);
    // 和前头挨着的一块一里一外：表面就在两块之间
    for (let q = 0; q < BEFORE.length; q += 3) {
      const nx = bx + BEFORE[q]!, ny = by + BEFORE[q + 1]!, nz = bz + BEFORE[q + 2]!;
      if (nx < 0 || ny < 0 || nz < 0 || nx >= B || ny >= B) continue;
      const o = nz * B2 + ny * B + nx;
      if (fill[o]! < 0 !== mid < 0) {
        need(b);
        need(o);
      }
    }
  }
  let neg = false, pos = false;
  for (let b = 0; b < fill.length; b++) if (!full[b]) {
    if (fill[b]! < 0) neg = true;
    else pos = true;
    const bx = (b % B) * BLOCK, by = (Math.floor(b / B) % B) * BLOCK, bz = Math.floor(b / B2) * BLOCK, x1 = Math.min(m, bx + BLOCK), y1 = Math.min(m, by + BLOCK), z1 = Math.min(m, bz + BLOCK);
    for (let k = bz; k < z1; k++) for (let j = by; j < y1; j++) V.fill(fill[b]!, (k * m + j) * m + bx, (k * m + j) * m + x1);
  }
  while (todo.length > 0) {
    const b = todo.pop()!, ix = b % B, iy = Math.floor(b / B) % B, iz = Math.floor(b / B2), bx = ix * BLOCK, by = iy * BLOCK, bz = iz * BLOCK, x1 = Math.min(m, bx + BLOCK), y1 = Math.min(m, by + BLOCK), z1 = Math.min(m, bz + BLOCK);
    let inside = 0, count = 0;
    for (let k = bz; k < z1; k++) for (let j = by; j < y1; j++) {
      let o = (k * m + j) * m + bx;
      for (let i = bx; i < x1; i++, o++) {
        const v = f.at(ox + i * cell, oy + j * cell, oz + k * cell);
        V[o] = v;
        count++;
        if (v < 0) inside++;
      }
    }
    if (inside > 0) neg = true;
    if (inside < count) pos = true;
    // 表面从这块的边上穿出去了，隔壁却是整块填的：隔壁也得逐点取。这样一路跟过去，断不了
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = ix + dx, ny = iy + dy, nz = iz + dz;
      if (nx < 0 || ny < 0 || nz < 0 || nx >= B || ny >= B || nz >= B) continue;
      const o = nz * B2 + ny * B + nx;
      if (full[o]) continue;
      const out = fill[o]! < 0;
      if (inside === (out ? count : 0)) continue;
      let cross = false;
      for (let k = dz > 0 ? z1 - 1 : bz; !cross && k < (dz < 0 ? bz + 1 : z1); k++) for (let j = dy > 0 ? y1 - 1 : by; !cross && j < (dy < 0 ? by + 1 : y1); j++) for (let i = dx > 0 ? x1 - 1 : bx; i < (dx < 0 ? bx + 1 : x1); i++) if (V[(k * m + j) * m + i]! < 0 !== out) {
        cross = true;
        break;
      }
      if (cross) need(o);
    }
  }
  if (!neg || !pos) return null;

  // 顶点：表面穿过的格子各一个
  const c = n + 1; // 格子 0..n
  const at = new Int32Array(c * c * c).fill(-1);
  const P: number[] = [];
  const dy = m, dz = m * m;
  const corner = [0, 1, dy, dy + 1, dz, dz + 1, dz + dy, dz + dy + 1];
  const EDGE = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
  for (let k = 0; k < c; k++) for (let j = 0; j < c; j++) for (let i = 0; i < c; i++) {
    const o = (k * m + j) * m + i;
    let mask = 0;
    for (let q = 0; q < 8; q++) if (V[o + corner[q]!]! < 0) mask |= 1 << q;
    if (mask === 0 || mask === 255) continue;
    let x = 0, y = 0, z = 0, w = 0;
    for (let e = 0; e < 24; e += 2) {
      const a = EDGE[e]!, b = EDGE[e + 1]!;
      if (((mask >> a) & 1) === ((mask >> b) & 1)) continue;
      const va = V[o + corner[a]!]!, vb = V[o + corner[b]!]!, t = va / (va - vb);
      const axis = b - a;
      x += (a & 1) + (axis === 1 ? t : 0);
      y += ((a >> 1) & 1) + (axis === 2 ? t : 0);
      z += ((a >> 2) & 1) + (axis === 4 ? t : 0);
      w++;
    }
    at[(k * c + j) * c + i] = P.length / 3;
    P.push(ox + (i + x / w) * cell, oy + (j + y / w) * cell, oz + (k + z / w) * cell);
  }
  // 四边形：每条过零的棱周围四格。沿轴的下标 0..n-1、另两个 1..n 归这一块
  const I: number[] = [];
  const quad = (a: number, b: number, d: number, e: number, flip: boolean): void => {
    // 沿短的对角线分，尖角处不拧
    const da = Math.hypot(P[a * 3]! - P[d * 3]!, P[a * 3 + 1]! - P[d * 3 + 1]!, P[a * 3 + 2]! - P[d * 3 + 2]!);
    const db = Math.hypot(P[b * 3]! - P[e * 3]!, P[b * 3 + 1]! - P[e * 3 + 1]!, P[b * 3 + 2]! - P[e * 3 + 2]!);
    if (da <= db) flip ? I.push(a, d, b, a, e, d) : I.push(a, b, d, a, d, e);
    else flip ? I.push(b, a, e, b, e, d) : I.push(b, e, a, b, d, e);
  };
  for (let k = 0; k <= n; k++) for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const o = (k * m + j) * m + i, v = V[o]! < 0, q = (k * c + j) * c + i;
    if (i < n && j > 0 && k > 0 && v !== V[o + 1]! < 0) quad(at[q - c - c * c]!, at[q - c * c]!, at[q]!, at[q - c]!, !v);
    if (j < n && i > 0 && k > 0 && v !== V[o + dy]! < 0) quad(at[q - 1 - c * c]!, at[q - 1]!, at[q]!, at[q - c * c]!, !v);
    if (k < n && i > 0 && j > 0 && v !== V[o + dz]! < 0) quad(at[q - 1 - c]!, at[q - c]!, at[q]!, at[q - 1]!, !v);
  }
  if (I.length === 0) return null;
  const open = I.length;
  if (job.lid) lids(V, job, P, I);
  return finish(f, job, P, I, open);
}

/** 石面和边面夹得多紧才封：法线沿边面那一分的平方，要大过横着那两分的这么多倍。横穿边面的地方裙边够用 */
const PARALLEL = 1.5;
/** 六个边面上的盖子：边面切开石头的那片断口，照场的零线剪齐，只留离表面不远的一圈 */
function lids(V: Float32Array, job: MeshJob, P: number[], I: number[]): void {
  const { cell, n, origin } = job, m = n + 2, step = [1, m, m * m], low = -job.lid! * cell, made = new Map<number, number>();
  for (let a = 0; a < 3; a++) for (let end = 0; end < 2; end++) {
    const u = (a + 1) % 3, w = (a + 2) % 3, su = step[u]!, sw = step[w]!, from = end * n * step[a]!, inner = end ? -step[a]! : step[a]!;
    made.clear();
    const point = (key: number, i: number, j: number): number => {
      let id = made.get(key);
      if (id === undefined) {
        const p: V3 = [origin[0], origin[1], origin[2]];
        p[a]! += end * n * cell;
        p[u]! += i * cell;
        p[w]! += j * cell;
        made.set(key, (id = P.length / 3));
        P.push(p[0], p[1], p[2]);
      }
      return id;
    };
    const ring: number[] = [], CI = [0, 1, 1, 0], CJ = [0, 0, 1, 1];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const o = from + i * su + j * sw, v = [V[o]!, V[o + su]!, V[o + su + sw]!, V[o + sw]!], most = Math.max(v[0]!, v[1]!, v[2]!, v[3]!);
      if (most < low || Math.min(v[0]!, v[1]!, v[2]!, v[3]!) >= 0) continue;
      const gu = v[1]! - v[0]! + v[2]! - v[3]!, gw = v[3]! - v[0]! + v[2]! - v[1]!, ga = (V[o + inner]! - v[0]!) * 2;
      if (ga * ga < (gu * gu + gw * gw) * PARALLEL) continue;
      ring.length = 0;
      for (let q = 0; q < 4; q++) {
        const r = (q + 1) % 4, i0 = i + CI[q]!, j0 = j + CJ[q]!, i1 = i + CI[r]!, j1 = j + CJ[r]!, A = v[q]!, B = v[r]!;
        if (A < 0) ring.push(point((j0 * m + i0) * 3, i0, j0));
        if (A < 0 !== B < 0) {
          const t = A / (A - B);
          ring.push(point((Math.min(j0, j1) * m + Math.min(i0, i1)) * 3 + (j0 === j1 ? 1 : 2), i0 + (i1 - i0) * t, j0 + (j1 - j0) * t));
        }
      }
      for (let q = 2; q < ring.length; q++) end === 1 ? I.push(ring[0]!, ring[q - 1]!, ring[q]!) : I.push(ring[0]!, ring[q]!, ring[q - 1]!);
    }
  }
}

/** open：前这么多个索引是表面本身，后头的是盖子 */
function finish(f: Field, job: MeshJob, P: number[], I: number[], open = I.length): FieldMesh {
  const { cell } = job, skirt = job.skirt ?? 1.5, base = P.length / 3;
  // 只被一个三角形用到的边是方块的边：垂裙边
  const rim: number[] = [];
  if (skirt > 0) {
    const seen = new Map<number, number>();
    const key = (a: number, b: number): number => (a < b ? a * 16777216 + b : b * 16777216 + a);
    for (let i = 0; i < open; i += 3) for (let e = 0; e < 3; e++) {
      const a = I[i + e]!, b = I[i + ((e + 1) % 3)]!, q = key(a, b);
      seen.set(q, seen.has(q) ? -1 : i * 3 + e);
    }
    for (const v of seen.values()) if (v >= 0) {
      const e = v % 3, i = (v - e) / 3;
      rim.push(I[i + e]!, I[i + ((e + 1) % 3)]!);
    }
  }
  const drop = new Map<number, number>();
  let total = base;
  for (const v of rim) if (!drop.has(v)) drop.set(v, total++);
  const positions = new Float32Array(total * 3), normals = new Float32Array(total * 3), colors = new Float32Array(total * 4), ao = new Float32Array(total);
  const kind = new Uint8Array(total);
  const nrm: V3 = [0, 1, 0], out: Painted = { r: 1, g: 1, b: 1, material: 0, ao: 1, also: { material: 0, share: 0, r: 1, g: 1, b: 1 } };
  const other = new Int16Array(total).fill(-1), share = new Float32Array(total), second = new Float32Array(total * 3);
  let mixed = false;
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  const reach = job.reach ?? [];
  const steep = f.steep ?? 1;
  for (let v = 0; v < base; v++) {
    const x = P[v * 3]!, y = P[v * 3 + 1]!, z = P[v * 3 + 2]!;
    fieldNormal(f, x, y, z, cell * 0.5, nrm);
    let light = 1;
    for (const h of reach) light *= 0.45 + 0.55 * Math.min(1, Math.max(0, f.at(x + nrm[0] * h, y + nrm[1] * h, z + nrm[2] * h) / (h * Math.min(1, steep) * 0.8)));
    out.r = out.g = out.b = out.ao = 1;
    out.material = 0;
    out.also.share = 0;
    job.paint?.(x, y, z, nrm[0], nrm[1], nrm[2], out);
    positions[v * 3] = x;
    positions[v * 3 + 1] = y;
    positions[v * 3 + 2] = z;
    normals.set(nrm, v * 3);
    colors[v * 4] = out.r;
    colors[v * 4 + 1] = out.g;
    colors[v * 4 + 2] = out.b;
    colors[v * 4 + 3] = 1;
    ao[v] = light * out.ao;
    kind[v] = out.material;
    if (out.also.share > 0 && out.also.material !== out.material) {
      mixed = true;
      other[v] = out.also.material;
      share[v] = Math.min(1, out.also.share);
      second.set([out.also.r, out.also.g, out.also.b], v * 3);
    }
  }
  const lap = (job.lap ?? 0) * cell, end = job.n * cell, away: V3 = [0, 0, 0];
  for (const [v, w] of drop) {
    // 往哪边斜：这个顶点挨着哪几个边面；斜到石头外头去了就减半，再不行就直着垂
    away[0] = away[1] = away[2] = 0;
    if (lap > 0) {
      for (let a = 0; a < 3; a++) {
        const q = positions[v * 3 + a]! - job.origin[a]!;
        away[a] = q < cell ? -lap : q > end ? lap : 0;
      }
      for (let t = 0; t < 2; t++) {
        const [x, y, z] = [0, 1, 2].map((a) => positions[v * 3 + a]! - normals[v * 3 + a]! * cell * skirt + away[a]!) as V3;
        if (f.at(x, y, z) < -0.3 * cell) break;
        for (let a = 0; a < 3; a++) away[a]! *= t === 0 ? 0.5 : 0;
      }
    }
    for (let a = 0; a < 3; a++) {
      positions[w * 3 + a] = positions[v * 3 + a]! - normals[v * 3 + a]! * cell * skirt + away[a]!;
      normals[w * 3 + a] = normals[v * 3 + a]!;
    }
    for (let a = 0; a < 4; a++) colors[w * 4 + a] = colors[v * 4 + a]!;
    ao[w] = ao[v]!;
    kind[w] = kind[v]!;
    other[w] = other[v]!;
    share[w] = share[v]!;
    for (let a = 0; a < 3; a++) second[w * 3 + a] = second[v * 3 + a]!;
  }
  for (let v = 0; v < total; v++) for (let a = 0; a < 3; a++) {
    const q = positions[v * 3 + a]!;
    if (q < min[a]!) min[a] = q;
    if (q > max[a]!) max[a] = q;
  }
  for (let i = 0; i < rim.length; i += 2) {
    const a = rim[i]!, b = rim[i + 1]!, a1 = drop.get(a)!, b1 = drop.get(b)!;
    I.push(b, a, a1, b, a1, b1);
  }
  if (mixed) return layered({ positions, normals, colors, ao, bounds: { min, max } }, I, kind, other, share, second);
  // 按料分段：三角形归三个顶点里多数的那种
  const lists = new Map<number, number[]>();
  for (let i = 0; i < I.length; i += 3) {
    const a = kind[I[i]!]!, b = kind[I[i + 1]!]!, d = kind[I[i + 2]!]!, k = b === d ? b : a;
    let list = lists.get(k);
    if (!list) lists.set(k, (list = []));
    list.push(I[i]!, I[i + 1]!, I[i + 2]!);
  }
  const indices = new Uint32Array(I.length), runs: FieldMesh['runs'] = [];
  let at = 0;
  for (const [material, list] of [...lists].sort((a, b) => a[0] - b[0])) {
    indices.set(list, at);
    runs.push({ material, start: at, count: list.length });
    at += list.length;
  }
  return { positions, normals, colors, ao, indices, runs, bounds: { min, max } };
}

/** 有掺着的料：三角形碰到几种料就出几份，每份的顶点带着这种料的颜色和它在 0..1 里占的一段 */
function layered(g: Omit<FieldMesh, 'indices' | 'runs' | 'uvs'>, I: readonly number[], kind: Uint8Array, other: Int16Array, share: Float32Array, second: Float32Array): FieldMesh {
  const P: number[] = [], N: number[] = [], C: number[] = [], A: number[] = [], U: number[] = [], made = new Map<number, number>(), lists = new Map<number, number[]>();
  /** 顶点 v 上料 m 占几成 */
  const part = (v: number, m: number): number => (m === kind[v] ? 1 - share[v]! : m === other[v] ? share[v]! : 0);
  const vertex = (v: number, m: number, all: readonly number[]): number => {
    // 只有一种料的三角形：整段都是它的，和交界上的分开记
    const key = (v * 256 + m) * 2 + (all.length > 1 ? 1 : 0);
    let id = made.get(key);
    if (id !== undefined) return id;
    id = P.length / 3;
    made.set(key, id);
    let lo = 0;
    for (const k of all) if (k < m) lo += part(v, k);
    const last = all[all.length - 1] === m, alt = m === other[v];
    for (let a = 0; a < 3; a++) {
      P.push(g.positions[v * 3 + a]!);
      N.push(g.normals[v * 3 + a]!);
      C.push(alt ? second[v * 3 + a]! : g.colors[v * 4 + a]!);
    }
    C.push(1);
    A.push(g.ao[v]!);
    U.push(all.length > 1 ? lo : 0, last ? 2 : lo + part(v, m));
    return id;
  };
  for (let i = 0; i < I.length; i += 3) {
    const t = [I[i]!, I[i + 1]!, I[i + 2]!], set = new Set<number>();
    for (const v of t) {
      if (share[v]! < 1) set.add(kind[v]!);
      if (share[v]! > 0) set.add(other[v]!);
    }
    const all = [...set].sort((a, b) => a - b);
    for (const m of all) {
      let list = lists.get(m);
      if (!list) lists.set(m, (list = []));
      for (const v of t) list.push(vertex(v, m, all));
    }
  }
  const indices: number[] = [], runs: FieldMesh['runs'] = [];
  for (const [material, list] of [...lists].sort((a, b) => a[0] - b[0])) {
    runs.push({ material, start: indices.length, count: list.length });
    for (const q of list) indices.push(q);
  }
  return { positions: new Float32Array(P), normals: new Float32Array(N), colors: new Float32Array(C), ao: new Float32Array(A), uvs: new Float32Array(U), indices: new Uint32Array(indices), runs, bounds: g.bounds };
}
