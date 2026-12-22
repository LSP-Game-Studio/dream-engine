// 近处的草：一根一根的弯草叶（真的几何，不是贴了草图的纸片）。
// 草按丛长：地上散着丛心，每根草归最近的一丛，从丛心往外倒；同一丛高矮、朝向、颜色相近，丛和丛不一样——
// 近看有疏有密、有缝有影，不是一片均匀的毛。每根从根到尖收窄，横着弯两三截，左右两边的法线往外撇一点，看着是鼓的。
// 根部暗（被旁边的草挡着）、尖上亮而偏黄；隔几根有一根枯的。
import type { MeshData } from '@dream/format';

type V3 = [number, number, number];
export interface BladeRing {
  radius: number;
  /** 一块多大（米） */
  chunk: number;
  /** 每平方米几根 */
  density: number;
  /** 一根草半宽（米） */
  half: number;
  /** 竖着分几截 */
  segments: number;
}
/** 一种草的草叶长什么样：根、尖的颜色（线性），高矮的范围（米），枯掉的占几成 */
export interface BladeLook {
  root: V3;
  tip: V3;
  h: readonly [number, number];
  dead: number;
}
const DEAD: V3 = [0.22, 0.175, 0.085];

const hash = (i: number, j: number, k = 0): number => {
  let h = (i * 374761393 + j * 668265263 + k * 2147483629) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 15), 1911520717);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const CLUMP = 0.42;

/**
 * 一块草叶的网格；(cx, cz) 是块的编号（乘 ring.chunk 是它的西北角）。这块地上一根都不长就返回 null。
 * looks[种类]：这种草一根根画的样子（没有 = 不画草叶）；under[种类]：不画草叶的那几种底下垫哪一种矮草（没有 = 不垫）。
 * at 每一米问一次长哪种、多密；height 地多高；cover 这里能不能长草
 */
export function bladeChunk(
  cx: number,
  cz: number,
  ring: BladeRing,
  looks: readonly (BladeLook | undefined)[],
  under: readonly (number | undefined)[],
  at: (x: number, z: number) => { kind: number; dense: number },
  height: (x: number, z: number) => number,
  cover: (x: number, z: number) => boolean,
): MeshData | null {
  const size = ring.chunk;
  const x0 = cx * size, z0 = cz * size;
  // 一米一格先问好：长什么、多密、地多高、是不是草地；一根根的在格子里插
  const n = Math.round(size) + 1;
  const kind = new Int8Array(n * n), dense = new Float32Array(n * n), ground = new Float32Array(n * n);
  let any = false;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = x0 + i, z = z0 + j, g = at(x, z), q = j * n + i;
      ground[q] = height(x, z);
      const own = looks[g.kind] !== undefined;
      const k = own ? g.kind : (under[g.kind] ?? -1);
      kind[q] = k;
      dense[q] = k < 0 || !cover(x, z) ? 0 : g.dense * (own ? 1 : 0.6);
      if (dense[q]! > 0) any = true;
    }
  if (!any) return null;
  const max = Math.round(size * size * ring.density);
  const rows = ring.segments, vper = rows * 2 + 1, iper = (rows * 2 - 1) * 6;
  const P = new Float32Array(max * vper * 3), N = new Float32Array(max * vper * 3), C = new Float32Array(max * vper * 4), U = new Float32Array(max * vper * 2);
  const I = new Uint32Array(max * iper);
  let v = 0, t = 0, lo = Infinity, hi = -Infinity;
  let sd = ((Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663) ^ Math.round(ring.density * 977)) >>> 0) || 1;
  const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let b = 0; b < max; b++) {
    let px = x0 + rnd() * size, pz = z0 + rnd() * size;
    const r1 = rnd(), r2 = rnd(), r3 = rnd(), r4 = rnd(), r5 = rnd();
    // 最近的丛心
    const gi = Math.floor(px / CLUMP), gj = Math.floor(pz / CLUMP);
    let bd = 1e9, bi = 0, bj = 0, bx = 0, bz = 0;
    for (let j = gj - 1; j <= gj + 1; j++)
      for (let i = gi - 1; i <= gi + 1; i++) {
        const qx = (i + hash(i, j, 1)) * CLUMP, qz = (j + hash(i, j, 2)) * CLUMP, d = (qx - px) ** 2 + (qz - pz) ** 2;
        if (d < bd) (bd = d), (bi = i), (bj = j), (bx = qx), (bz = qz);
      }
    const big = hash(bi, bj, 3), hue = hash(bi, bj, 4), turn = hash(bi, bj, 5) * Math.PI * 2;
    // 往丛心收一收，丛和丛之间露出缝
    const pull = 0.18 + 0.3 * r5;
    px += (bx - px) * pull;
    pz += (bz - pz) * pull;
    const fx = Math.min(n - 1.001, Math.max(0, px - x0)), fz = Math.min(n - 1.001, Math.max(0, pz - z0));
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz, q = iz * n + ix;
    const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
    const dn = dense[q]! * w00 + dense[q + 1]! * w10 + dense[q + n]! * w01 + dense[q + n + 1]! * w11;
    // 稀的地方：整丛整丛地少，剩下的也矮
    if (dn <= 0.02 || r1 > 0.25 + dn * 1.1 || big > 0.45 + dn * 1.3) continue;
    let k = kind[r2 < w00 ? q : r2 < w00 + w10 ? q + 1 : r2 < w00 + w10 + w01 ? q + n : q + n + 1]!;
    if (k < 0) k = Math.max(kind[q]!, kind[q + 1]!, kind[q + n]!, kind[q + n + 1]!);
    const look = looks[k];
    if (!look) continue;
    const y = ground[q]! * w00 + ground[q + 1]! * w10 + ground[q + n]! * w01 + ground[q + n + 1]! * w11 - 0.02;
    const tall = (look.h[0] + (look.h[1] - look.h[0]) * (0.15 + 0.6 * big + 0.25 * r3)) * (0.5 + 0.6 * dn) * (0.7 + 0.45 * r4);
    // 朝哪边倒：从丛心往外，掺一点整丛的偏向
    let ox = px - bx + Math.sin(turn) * 0.07 + (r3 - 0.5) * 0.12, oz = pz - bz + Math.cos(turn) * 0.07 + (r5 - 0.5) * 0.12;
    const ol = Math.hypot(ox, oz) || 1;
    ox /= ol;
    oz /= ol;
    const lean = 0.2 + 0.75 * r2 * r2 + 0.25 * big;
    const wide = ring.half * (0.75 + 0.5 * r4) * (0.8 + 0.4 * Math.min(1, tall / 0.35));
    const sx = oz, sz = -ox; // 叶面横着的方向
    const dead = r5 < look.dead;
    const tint = 0.78 + 0.34 * hue + 0.14 * (r3 - 0.5);
    const yellow = 0.88 + 0.3 * hash(bi, bj, 6);
    const v0 = v;
    for (let s = 0; s <= rows; s++) {
      const f = s / rows;
      // 越往上倒得越多；倒下去的那段高度也跟着少
      const out = lean * tall * f * f * 0.85, up = tall * (f - 0.32 * lean * f * f);
      const cxp = px + ox * out, czp = pz + oz * out, yy = y + up;
      const half = wide * (1 - f * f * 0.75);
      // 叶面的法线：叶子往外倒，正面朝上朝里；掺上朝天的一份，明暗跟着地面走，不会一根黑一根白
      const slope = 1.7 * lean * f;
      let nx = -ox * 0.3 + ox * slope * 0.25, nz = -oz * 0.3 + oz * slope * 0.25;
      const g = 0.16 + 0.84 * f ** 1.25;
      const cr = ((dead ? DEAD[0] * (0.4 + 0.6 * f) : look.root[0] + (look.tip[0] - look.root[0]) * g) * tint) * yellow;
      const cg = (dead ? DEAD[1] * (0.4 + 0.6 * f) : look.root[1] + (look.tip[1] - look.root[1]) * g) * tint;
      const cb = (dead ? DEAD[2] * (0.4 + 0.6 * f) : look.root[2] + (look.tip[2] - look.root[2]) * g) * tint;
      const vv = 1 - Math.min(1, up / 0.6);
      for (let side = s === rows ? 0 : -1; side <= (s === rows ? 0 : 1); side += 2) {
        P[v * 3] = cxp + sx * half * side;
        P[v * 3 + 1] = yy;
        P[v * 3 + 2] = czp + sz * half * side;
        const mx = nx + sx * side * 0.45, mz = nz + sz * side * 0.45, ml = Math.hypot(mx, 1, mz);
        N[v * 3] = mx / ml;
        N[v * 3 + 1] = 1 / ml;
        N[v * 3 + 2] = mz / ml;
        C[v * 4] = cr;
        C[v * 4 + 1] = cg;
        C[v * 4 + 2] = cb;
        C[v * 4 + 3] = 1;
        U[v * 2] = 0.5;
        U[v * 2 + 1] = vv;
        v++;
      }
      hi = Math.max(hi, yy);
    }
    lo = Math.min(lo, y);
    // 正反两面各画一遍（双面材质会把背面的法线翻到朝下）
    for (let s = 0; s < rows; s++) {
      const a = v0 + s * 2;
      if (s === rows - 1) {
        I.set([a, a + 1, a + 2, a + 1, a, a + 2], t);
        t += 6;
      } else {
        I.set([a, a + 1, a + 2, a + 2, a + 1, a + 3, a + 1, a, a + 2, a + 1, a + 2, a + 3], t);
        t += 12;
      }
    }
  }
  if (!v) return null;
  const m = 0.8;
  return {
    name: 'grass-blades', positions: P.slice(0, v * 3), normals: N.slice(0, v * 3), colors: C.slice(0, v * 4), uvs: U.slice(0, v * 2), indices: I.slice(0, t),
    submeshes: [{ start: 0, count: t, material: 0 }], bounds: { min: [x0 - m, lo, z0 - m], max: [x0 + size + m, hi, z0 + size + m] },
  };
}
