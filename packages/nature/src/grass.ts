// 草地：镜头周围一块一块（8 米见方）现做的网格，跟着镜头走。
// 三十几米以内是一根根的草叶（blades.ts）；再远、以及不适合一根根画的（麦子、蕨、野花）是贴图草片，走近了草片淡出、草叶淡入。
// 草片分几圈：近处密而细，远处疏而宽（远看是一片草色）。草根压暗、草尖提亮，才有厚度；每张草片各自落在地面上，坡上也贴着地。
// 材质带 sway：随 r.wind 摆，走在里面的人（r.pusher）把身边的压倒。
//
// 用法：
//   const grass = createGrass(r, {
//     kinds: MEADOW,                                    // 几种草；不给贴图就用 paintTuft 现画的一张
//     at: (x, z) => ({ kind: 0, dense: 0.8 }),          // 这一点长哪种、多密；kind -1 = 不长（路上、水里、屋里、陡坡）
//     height: (x, z) => 地面高度,
//   });
//   每帧：grass.update(eye);                            // eye = 镜头位置。镜头不动时几乎不花时间，走动时一帧最多做几块
// at 会被问很多次（每 1–4 米一个点）：里面别做慢的事。同样的坐标要给同样的答案，不然走回来草变了样。
import type { Instance, Material, Mesh, Renderer, Texture } from '@dream/engine';
import type { MeshData } from '@dream/format';

import { type BladeLook, type BladeRing, bladeChunk } from './blades';
import { paintTuft } from './tuft';

type V3 = [number, number, number];
export interface Grass {
  update(eye: readonly [number, number, number]): void;
  /** 现在有多少块草 */
  readonly shown: number;
  /** 草片画到多远：radius、far 的几成（0..1，缺省 1），随时可以改——画质档往下调时用。一根根的草叶那一圈不动 */
  reach: number;
}
/** 这一点长哪种草：kind 是 kinds 里的第几种，-1 不长；dense 0..1 这里草多密、多高 */
export type GrassAt = (x: number, z: number) => { kind: number; dense: number };

/** 一种草。贴图是一丛草立着的样子（下沿是根，带透明） */
export interface GrassKind {
  name: string;
  /** 草片的贴图；不给就现画一张（tuft.ts） */
  texture?: Texture | null;
  /** 贴图上沿、下沿空着的那一截（0..1，上沿缺省 0.05，下沿从 0.98 开始） */
  top?: number;
  bot?: number;
  /** 草片多高、多宽（米，范围） */
  h: readonly [number, number];
  w: readonly [number, number];
  /** 乘在贴图上的颜色：压一压让它跟地面接上 */
  tint: Readonly<V3>;
  /** 贴图里有东西的那一块的宽高比；给了就按它算草片的宽、不看 w（不然阔叶被横着拉成板条） */
  aspect?: number;
  /** 不看 cover：林下的土上、落叶上也长 */
  any?: boolean;
  /** 不往上收窄（叶子是往两边摊开的） */
  full?: boolean;
  /** 走近了换成一根根的草叶（草、苗）；不给 = 一直是草片（麦子、蕨、花） */
  blade?: BladeLook;
  /** 稀的地方拿哪一种的矮草茬补上空当（多半是它自己） */
  turf?: number;
  /** 一直是草片的那几种，近处底下垫哪一种草叶 */
  under?: number;
}

/** 青草、干草：调好的两种，没有贴图也能用 */
export const MEADOW: readonly GrassKind[] = [
  { name: 'green', h: [0.28, 0.55], w: [0.7, 1.2], tint: [0.27, 0.31, 0.13], turf: 0, blade: { root: [0.03, 0.044, 0.012], tip: [0.13, 0.168, 0.045], h: [0.14, 0.44], dead: 0.07 } },
  { name: 'dry', h: [0.32, 0.6], w: [0.7, 1.2], tint: [0.4, 0.31, 0.19], turf: 1, blade: { root: [0.05, 0.042, 0.017], tip: [0.21, 0.172, 0.075], h: [0.16, 0.48], dead: 0.3 } },
];

export interface GrassOptions {
  kinds: readonly GrassKind[];
  at: GrassAt;
  height: (x: number, z: number) => number;
  /** 这一点的地面是不是草色的：不是的地方不种（kind.any 的不管它）。缺省处处能种 */
  cover?: (x: number, z: number) => boolean;
  /** 草片画到多远（米，缺省 100）、近处那一圈多大（34）、最远那圈稀疏的大草片画到多远（260，0 = 不要） */
  radius?: number;
  near?: number;
  far?: number;
  /** 疏密的倍数（缺省 1）。手机上先降这个 */
  density?: number;
  /** 镜头离地多高以后全收起来（米，缺省 170） */
  ceiling?: number;
  /** 一帧最多做几毫秒，草片、草叶各这么多（缺省草片只按块数限、草叶 5 毫秒）。问一次地要花不少时间（体积地形上往下找地面）、镜头又跑得快时给一个 */
  budgetMs?: number;
}

const CHUNK = 8;
const BASE_LATTICE = 2; // 每 2 米问一次"这里长什么"
interface Ring {
  /** 画到多远（米） */
  radius: number;
  /** 每平方米几张 */
  density: number;
  /** 草片的宽、高各乘多少 */
  wide: number;
  tall: number;
  /** 一丛几张草片交叉着立 */
  cards: number;
  /** 草片竖着分两截、上半截弯下去 */
  bend: boolean;
  /** 一块多大（米，缺省 CHUNK）和多远问一次地 */
  chunk?: number;
  lattice?: number;
}

const sizeOf = (ring: Ring): number => ring.chunk ?? CHUNK;

export function createGrass(r: Renderer, o: GrassOptions): Grass {
  const { at, height, kinds: KINDS } = o;
  const cover = o.cover ?? (() => true);
  const looks = KINDS.map((v) => v.blade), under = KINDS.map((v) => v.under);
  const bladed = (kind: number): boolean => looks[kind] !== undefined;
  const rings: Ring[] = [
    { radius: o.near ?? 34, density: 11 * (o.density ?? 1), wide: 0.3, tall: 1, cards: 3, bend: true },
    // 中间一圈：比近处疏、草片宽一点，接住近处那圈的边（不然三十几米外一下子变成稀稀拉拉的大片）
    { radius: Math.min(o.radius ?? 100, 62), density: 4.2 * (o.density ?? 1), wide: 0.45, tall: 0.95, cards: 2, bend: false },
    { radius: o.radius ?? 100, density: 2.2 * (o.density ?? 1), wide: 0.7, tall: 0.8, cards: 2, bend: false },
    // 百米以外：大块、稀疏、宽草片，只求地面不是一片平色
    { radius: o.far ?? 260, density: 0.42 * (o.density ?? 1), wide: 1.25, tall: 0.95, cards: 2, bend: false, chunk: 32, lattice: 4 },
  ].filter((q) => q.radius > 0);
  let drawn: Texture | null = null;
  // 颜色在顶点里，几种草的材质只差一张贴图：同一张贴图、走近了同样让不让位给草叶的，共用一份材质、并成一段，一块草多半只画一次
  const materials: Material[] = [], soft: boolean[] = [], used: Texture[] = [];
  const slots = KINDS.map((v, kind) => {
    const texture = v.texture ?? (drawn ??= paintTuft(r));
    let slot = used.findIndex((t, i) => t === texture && soft[i] === bladed(kind));
    if (slot < 0) {
      slot = used.push(texture) - 1;
      soft.push(bladed(kind));
      materials.push(r.createMaterial({ name: `grass-${v.name}`, kind: 'pbr', baseColor: [1, 1, 1, 1], texture, alphaMode: 'mask', alphaCutoff: 0.45, roughness: 1, metallic: 0, specular: 0, envScale: 0, doubleSided: false, outline: false, sway: 0.55, swayBy: 'v', flutter: 0.05 }));
    }
    return slot;
  });
  const bladeMat = r.createMaterial({ name: 'grass-blade', kind: 'pbr', baseColor: [1, 1, 1, 1], roughness: 1, metallic: 0, specular: 0, envScale: 0, doubleSided: false, outline: false, sway: 0.5, swayBy: 'v', flutter: 0.045 });
  const thick = o.density ?? 1;
  const reach = Math.min(36, o.near ?? 36);
  const bladeRings: BladeRing[] = [
    { radius: 14, chunk: 4, density: 130 * thick, half: 0.0052, segments: 3 },
    { radius: reach, chunk: 8, density: 46 * thick, half: 0.0105, segments: 2 },
  ];
  const hash = (i: number, j: number): number => {
    let h = (i * 374761393 + j * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  /** 一块草：(cx, cz) 是块的编号 */
  const build = (cx: number, cz: number, ring: Ring, which: number): MeshData | null => {
    const CHUNK = sizeOf(ring), LATTICE = ring.lattice ?? BASE_LATTICE;
    const x0 = cx * CHUNK;
    const z0 = cz * CHUNK;
    const n = CHUNK / LATTICE + 1;
    const samples: { kind: number; dense: number }[] = [];
    let any = false;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const g = at(x0 + i * LATTICE, z0 + j * LATTICE);
        samples.push(g);
        if (g.kind >= 0) any = true;
      }
    if (!any) return null;
    let sd = ((cx * 73856093) ^ (cz * 19349663) ^ (which * 83492791)) >>> 0 || 1;
    const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
    const P: number[] = [];
    const C: number[] = [];
    const NV: number[] = [];
    const U: number[] = [];
    const I: number[][] = materials.map(() => []);
    let lo = Infinity;
    let hi = -Infinity;
    const count = Math.round(CHUNK * CHUNK * ring.density);
    for (let b = 0; b < count; b++) {
      const px = x0 + rnd() * CHUNK;
      const pz = z0 + rnd() * CHUNK;
      const a = rnd() * Math.PI;
      const keep = rnd();
      const rh = rnd();
      const rw = rnd();
      const lean = rnd() - 0.5;
      const u0 = rnd() * (1 - Math.min(0.5, ring.wide * 0.7));
      const shade = 0.8 + rnd() * 0.4;
      // 长哪种看最近的采样点；多密在四个采样点之间插（不长的算 0），草地的边是慢慢稀下去的，不是 2 米的方格
      const fx = Math.min(n - 1.001, Math.max(0, (px - x0) / LATTICE));
      const fz = Math.min(n - 1.001, Math.max(0, (pz - z0) / LATTICE));
      const ix = Math.floor(fx), iz = Math.floor(fz);
      const tx = fx - ix, tz = fz - iz;
      const s00 = samples[iz * n + ix]!, s10 = samples[iz * n + ix + 1]!, s01 = samples[(iz + 1) * n + ix]!, s11 = samples[(iz + 1) * n + ix + 1]!;
      const dn = (q: { kind: number; dense: number }): number => (q.kind < 0 ? 0 : q.dense);
      const dense = (dn(s00) * (1 - tx) + dn(s10) * tx) * (1 - tz) + (dn(s01) * (1 - tx) + dn(s11) * tx) * tz;
      // 两种草交界的地方抖一抖（各自往对面掺进去一米来宽），不然青苗地的边是 2 米一格的锯齿
      const jx = Math.min(1, Math.max(0, tx + (rnd() - 0.5) * 0.9)), jz = Math.min(1, Math.max(0, tz + (rnd() - 0.5) * 0.9));
      const near = [s00, s10, s01, s11].filter((q) => q.kind >= 0).sort((p1, p2) => Math.hypot((p1 === s00 || p1 === s01 ? jx : 1 - jx), (p1 === s00 || p1 === s10 ? jz : 1 - jz)) - Math.hypot((p2 === s00 || p2 === s01 ? jx : 1 - jx), (p2 === s00 || p2 === s10 ? jz : 1 - jz)))[0];
      if (!near) continue;
      // 高草稀的地方不空着：补一层矮草茬（青草、干草、野花的地里，近处和中间两圈），高草丛是从矮草里冒出来的，不是一块块断开
      const tallOne = keep <= dense * 1.15 - 0.12;
      const turf = !tallOne && which < 2 && dense > 0.02 && KINDS[near.kind]?.turf !== undefined;
      if (!tallOne && (!turf || rnd() > 0.7 + dense * 0.5)) continue;
      const g = { kind: turf ? KINDS[near.kind]!.turf! : near.kind, dense };
      // 最近一圈里这几种是一根根画的（blades.ts），不立草片
      if (which === 0 && bladed(g.kind)) continue;
      const v = KINDS[g.kind]!;
      if (!v.any && !cover(px, pz)) continue;
      const h = (v.h[0] + (v.h[1] - v.h[0]) * rh) * (turf ? 0.24 + 0.4 * dense + 0.12 * rw : 0.65 + 0.5 * g.dense) * ring.tall;
      const span = v.aspect ? Math.min(0.6, ring.wide * (0.85 + 0.4 * rw)) : Math.min(0.5, ring.wide * 0.7);
      const w = v.aspect ? (h * v.aspect * span) / 2 : ((v.w[0] + (v.w[1] - v.w[0]) * rw) / 2) * ring.wide;
      const us = Math.min(u0, 1 - span);
      // 成片的深浅：几米一变，一块地里有的地方绿、有的地方黄
      // 在格点之间平滑地插（直接按格子取会出一块块三米见方的深浅斑，远看像撒了纸片）
      const gx = px / 3.1, gz = pz / 3.1, gi = Math.floor(gx), gj = Math.floor(gz);
      const sx = (gx - gi) * (gx - gi) * (3 - 2 * (gx - gi)), sz = (gz - gj) * (gz - gj) * (3 - 2 * (gz - gj));
      const hv = (hash(gi + 17, gj - 5) * (1 - sx) + hash(gi + 18, gj - 5) * sx) * (1 - sz) + (hash(gi + 17, gj - 4) * (1 - sx) + hash(gi + 18, gj - 4) * sx) * sz;
      const patch = 0.84 + 0.32 * hv;
      const t = shade * patch * (which === 0 ? 1 : 0.97);
      // 一丛草 = 几张草片交叉着立在同一个草根上（从哪边看都有厚度，不是一张纸）；
      // 每张竖着分两截，上半截往外倒（草叶是弯的），各张的法线跟着歪一点，受光有深浅
      const base = height(px, pz) - 0.03;
      let ay = base, by = base;
      for (let card = 0; card < ring.cards; card++) {
        const ca = a + (card * Math.PI) / ring.cards + (rnd() - 0.5) * 0.5;
        const ch = h * (card === 0 ? 1 : 0.72 + 0.3 * rnd());
        const cw = w * (card === 0 ? 1 : 0.85);
        const dx = Math.cos(ca) * cw;
        const dz = Math.sin(ca) * cw;
        const ax = px - dx, az = pz - dz, bx = px + dx, bz = pz + dz;
        ay = height(ax, az) - 0.03;
        by = height(bx, bz) - 0.03;
        const bend = (card === 0 ? lean : rnd() - 0.5) * 0.7;
        const nxs = -Math.sin(ca), nzs = Math.cos(ca);
        const k = P.length / 3;
        const u1 = us + span;
        const rows = ring.bend ? [0, 0.5, 1] : [0, 1];
        for (const f of rows) {
          const off = bend * ch * f * f; // 越往上倒得越多
          // 往上收窄（上沿只有下沿的一半宽）：远看贴图的透明边糊成实心，草片要是方的就成了一块块立着的方片
          const nar = v.full ? 0 : (1 - (1 - 0.5 * f * f - 0.05 * f)) / 2;
          const mx = (bx - ax) * nar, mz = (bz - az) * nar, my = (by - ay) * nar;
          const yy = ch * f * (1 - 0.12 * Math.abs(bend) * f);
          P.push(ax + mx + nxs * off, ay + my + yy, az + mz + nzs * off, bx - mx + nxs * off, by - my + yy, bz - mz + nzs * off);
          const vb = v.bot ?? 0.98;
          const vv = vb + ((v.top ?? 0.05) - vb) * f;
          U.push(us, vv, u1, vv);
          // 草根压暗（被旁边的草挡着）、草尖提亮
          const m = 0.62 + 0.44 * f, mb = 0.58 + 0.38 * f;
          C.push(v.tint[0] * t * m, v.tint[1] * t * (m + 0.02 * f), v.tint[2] * t * mb, 1, v.tint[0] * t * m, v.tint[1] * t * (m + 0.02 * f), v.tint[2] * t * mb, 1);
          const tilt = 0.45 * Math.sign(bend || 1) * (0.4 + 0.6 * f);
          const nl = Math.hypot(nxs * tilt, 1, nzs * tilt);
          NV.push((nxs * tilt) / nl, 1 / nl, (nzs * tilt) / nl, (nxs * tilt) / nl, 1 / nl, (nzs * tilt) / nl);
        }
        // 正反两面各画一遍（不用材质的双面：那样背面的法线会翻到朝下，一半的草片是黑的）
        for (let q = 0; q + 1 < rows.length; q++) {
          const o = k + q * 2;
          I[slots[g.kind]!]!.push(o, o + 1, o + 2, o + 2, o + 1, o + 3, o + 1, o, o + 2, o + 1, o + 2, o + 3);
        }
        hi = Math.max(hi, ay + ch, by + ch);
      }
      lo = Math.min(lo, ay, by, base);
    }
    if (!P.length) return null;
    const N = new Float32Array(NV); // 法线大体朝上（草的明暗跟地面走），每张草片往自己倒的那边歪一点
    const indices = new Uint32Array(I.reduce((s, k) => s + k.length, 0));
    const submeshes: { start: number; count: number; material: number }[] = [];
    let off = 0;
    I.forEach((k, m) => {
      if (!k.length) return;
      indices.set(k, off);
      submeshes.push({ start: off, count: k.length, material: m });
      off += k.length;
    });
    return { name: 'grass', positions: new Float32Array(P), normals: N, colors: new Float32Array(C), uvs: new Float32Array(U), indices, submeshes, bounds: { min: [x0 - 1.5, lo, z0 - 1.5], max: [x0 + CHUNK + 1.5, hi, z0 + CHUNK + 1.5] } } as MeshData;
  };

  /** soft = 走近了要让位给草叶的那几种（青草、干草、青苗） */
  type Part = { mesh: Mesh; inst: Instance; soft: boolean };
  type Chunk = Part[] | null;
  /** 第几列第几行的块；存成一个数：镜头走着的时候每帧要查上千回，拼字符串全成了垃圾 */
  const HALF = 32768, keyOf = (cx: number, cz: number): number => (cx + HALF) * HALF * 2 + cz + HALF, xOf = (key: number): number => Math.floor(key / (HALF * 2)) - HALF, zOf = (key: number): number => (key % (HALF * 2)) - HALF;
  const live: Map<number, Chunk>[] = rings.map(() => new Map());
  const liveBlades: Map<number, Chunk>[] = bladeRings.map(() => new Map());
  const ramp = (a: number, b: number, d: number): number => { const t = Math.min(1, Math.max(0, (d - a) / (b - a))); return t * t * (3 - 2 * t); };
  const show = (p: Part, k: number): void => {
    const on = k > 0.02;
    if (p.inst.visible !== on) p.inst.visible = on;
    if (on && Math.abs(p.inst.fade - k) > 0.01) p.inst.fade = k;
  };
  let faded: V3 = [1e9, 0, 0];
  const dead: Mesh[] = [];
  let last: V3 = [1e9, 0, 0];
  let pending = true;
  let part = 1;
  /** 这一圈画到多远。最里那圈（草片和草叶换手的地方）不缩 */
  const radiusOf = (q: Ring): number => Math.min(q.radius, Math.max(rings[0]!.radius, q.radius * part));
  let shown = 0;
  const drop = (c: Chunk): void => {
    if (!c) return;
    for (const p of c) {
      p.inst.remove();
      dead.push(p.mesh);
    }
    shown--;
  };
  return {
    update(eye) {
      // 上一轮拿掉的网格这时候已经没有哪一帧在用了
      for (const m of dead.splice(0)) m.destroy();
      // 草片和草叶在 26~34 米之间换手，草叶自己由细到粗也是渐变的：每走一小步重算一遍各块露几成
      if (pending || Math.hypot(eye[0] - faded[0], eye[2] - faded[2]) > 0.25) {
        faded = [eye[0], eye[1], eye[2]];
        const far = (key: number, size: number): number => Math.hypot((xOf(key) + 0.5) * size - eye[0], (zOf(key) + 0.5) * size - eye[2]);
        liveBlades.forEach((map, w) => {
          const q = bladeRings[w]!;
          for (const [key, c] of map) if (c) for (const p of c) show(p, 1 - ramp(q.radius * 0.74, q.radius, far(key, q.chunk)));
        });
        live.forEach((map, w) => {
          const size = sizeOf(rings[w]!), R = radiusOf(rings[w]!);
          // 最远一圈：近处已经有密草，让出来；边上淡掉
          if (rings[w]!.chunk) {
            for (const [key, c] of map) if (c) for (const p of c) show(p, ramp(size, size * 2, far(key, size)) * (1 - ramp(R * 0.82, R, far(key, size))));
            return;
          }
          for (const [key, c] of map) if (c) for (const p of c) if (p.soft) show(p, ramp(reach * 0.68, reach * 0.94, far(key, size)));
        });
      }
      if (!pending && Math.hypot(eye[0] - last[0], eye[2] - last[2]) < 2 && Math.abs(eye[1] - last[1]) < 10) return;
      last = [eye[0], eye[1], eye[2]];
      pending = false;
      const high = eye[1] - height(eye[0], eye[2]) > (o.ceiling ?? 170); // 高空看不见草叶：全收起来
      let budget = 10;
      const begun = performance.now(), limit = o.budgetMs ?? Infinity;
      rings.forEach((ring, which) => {
        const map = live[which]!, size = sizeOf(ring), most = radiusOf(ring);
        const keepR = most + size * 1.5;
        for (const [key, c] of map) {
          if (high || Math.hypot((xOf(key) + 0.5) * size - eye[0], (zOf(key) + 0.5) * size - eye[2]) > keepR) {
            drop(c);
            map.delete(key);
          }
        }
        if (high) return;
        const span = Math.ceil(most / size);
        const ex = Math.floor(eye[0] / size);
        const ez = Math.floor(eye[2] / size);
        // 从近到远补：一帧最多做 budget 块，剩下的下一帧接着做
        const want: [number, number, number][] = [];
        for (let j = -span; j <= span; j++)
          for (let i = -span; i <= span; i++) {
            const d = Math.hypot((ex + i + 0.5) * size - eye[0], (ez + j + 0.5) * size - eye[2]);
            if (d <= most && !map.has(keyOf(ex + i, ez + j))) want.push([d, ex + i, ez + j]);
          }
        want.sort((a, b) => a[0] - b[0]);
        for (const [, cx, cz] of want) {
          if (budget <= 0 || performance.now() - begun > limit) {
            pending = true;
            break;
          }
          const data = build(cx, cz, ring, which);
          if (!data) {
            map.set(keyOf(cx, cz), null);
            continue;
          }
          budget--;
          const parts: Part[] = [];
          for (const yields of [true, false]) {
            const submeshes = data.submeshes.filter((q) => soft[q.material] === yields);
            if (!submeshes.length) continue;
            const mesh = r.createMesh({ ...data, submeshes }, materials);
            parts.push({ mesh, inst: r.addStatic(mesh, { castShadow: false }), soft: yields });
          }
          map.set(keyOf(cx, cz), parts);
          faded = [1e9, 0, 0];
          shown++;
        }
      });
      // 一根根的草叶
      const t0 = performance.now(), most = o.budgetMs ?? 5;
      bladeRings.forEach((ring, w) => {
        const map = liveBlades[w]!, size = ring.chunk;
        for (const [key, c] of map) {
          if (high || Math.hypot((xOf(key) + 0.5) * size - eye[0], (zOf(key) + 0.5) * size - eye[2]) > ring.radius + size * 1.5) {
            drop(c);
            map.delete(key);
          }
        }
        if (high) return;
        const span = Math.ceil(ring.radius / size), ex = Math.floor(eye[0] / size), ez = Math.floor(eye[2] / size);
        const want: [number, number, number][] = [];
        for (let j = -span; j <= span; j++)
          for (let i = -span; i <= span; i++) {
            const d = Math.hypot((ex + i + 0.5) * size - eye[0], (ez + j + 0.5) * size - eye[2]);
            if (d <= ring.radius + size && !map.has(keyOf(ex + i, ez + j))) want.push([d, ex + i, ez + j]);
          }
        want.sort((p, q) => p[0] - q[0]);
        for (const [, cx, cz] of want) {
          if (performance.now() - t0 > most) {
            pending = true;
            break;
          }
          const data = bladeChunk(cx, cz, ring, looks, under, at, height, cover);
          const mesh = data ? r.createMesh(data, [bladeMat]) : null;
          map.set(keyOf(cx, cz), mesh ? [{ mesh, inst: r.addStatic(mesh, { castShadow: false }), soft: false }] : null);
          if (mesh) shown++, (faded = [1e9, 0, 0]);
        }
      });
    },
    get shown() {
      return shown;
    },
    get reach() {
      return part;
    },
    set reach(v) {
      const to = Math.min(1, Math.max(0, v));
      if (to === part) return;
      part = to;
      pending = true;
    },
  };
}
