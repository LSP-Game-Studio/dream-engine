// 成片的树：几万棵也能画。远处的一棵是几张交叉的卡片（一个实例）；镜头附近的换成细模，
// 用一小池子实例轮着摆——哪些树离镜头近就给哪些，离开了收回来。细模不进最远那张阴影，由远景的替它投。
// 每棵树的朝向、深浅按位置定：同样的 spots 永远长一个样。
//
// 用法（没有任何素材也能跑）：
//   const trees = await createTrees(r, [{ x: 0, y: 0, z: 0, k: 0.5, kind: 'pine' }], PLAIN_TREES);
//   每帧：trees.update(eye);
// 有素材时在 TreeSpecies 里给 model（近处的细模）和 bake（从同一个细模正交拍的远景图），远近才对得上。
import { bleedAlpha, type Instance, type Material, type MaterialPbr, type Mesh, type Renderer, type Texture } from '@dream/engine';
import { decodeModel, type MeshData, type ModelData } from '@dream/format';
import { shadeFoliage, type ShadeOptions } from './foliage';

type V3 = [number, number, number];
export interface TreeSpot<K extends string = string> {
  x: number;
  y: number;
  z: number;
  /** 大小 0..1（整棵乘 0.8–1.7）；再小的给负的 */
  k: number;
  kind: K;
  /** 朝哪边转（弧度；模型的 +x 转到 [cos, 0, −sin]）；缺省按位置定 */
  turn?: number;
  /** 往 turn 那一边歪多少（弧度，缺省 0）：崖缝里斜着长出来的 */
  tilt?: number;
}
export interface Trees {
  /** 每帧叫：镜头挪了四米以上才重排。dt（秒，缺省 1/60）只管换远近时淡得多快 */
  update(eye: readonly [number, number, number], dt?: number): void;
  readonly count: number;
  /** 现在摆着几棵细模 */
  readonly near: number;
}

/** 一种树。只有 tint 是必给的：没有 model 就远近都用远景的样子，没有 bake 就用代码拼的卡片树 */
export interface TreeSpecies {
  /** 近处的细模：.wxm 的地址（怎么读由 TreeOptions.load 管），或者一个现成的模型。叶子是 alphaMode 'mask' 的那段材质 */
  model?: string | ModelData;
  /** 镜头附近最多同时摆几棵细模（缺省 200） */
  max?: number;
  /** 细模只在这么近用（米）：柳条那么细的，远了一缩小就只剩枝干 */
  within?: number;
  /** 多高（米，缺省 7.4；再乘这棵树自己的大小） */
  tall?: number;
  /** 从细模烘出来的远景贴图：远近能对得上，换过去不跳 */
  bake?: FarBake;
  /** 现成的远景网格（一段，顶点色，高和 tall 一样）：给了它就不用 bake、far。几十上百个三角形的实心树，几个像素高时轮廓也不糊、不闪 */
  mesh?: MeshData;
  /**
   * 比 mesh 再粗一级的：离镜头 from 米以外换成它。几百米外一棵只有一二十像素，三角形比像素还多，白占显卡。
   * mesh 不给 = 到了那么远就不画（贴地的草、矮灌木）。材质和 mesh 共用
   */
  lower?: { from: number; mesh?: MeshData };
  /** 贴在 mesh 上的（乘顶点色，透明处镂空，裁切线用 farCutoff）；缺省没有 */
  meshTexture?: Texture;
  /** 远景投不投影（缺省投）。矮的、成片的关掉省一遍 */
  shadow?: boolean;
  /** 长在峭壁上、上下差几百米的（缺省不是）：高低也分开归组。不然一组六十四棵从崖脚排到崖顶，总有一头在画面里，整组跳不过去 */
  steep?: boolean;
  /** 没有 bake 时远处拼成什么形状：一团、尖塔、垂条（缺省 round） */
  far?: 'round' | 'cone' | 'droop';
  /** 乘在贴图上的颜色；near、farTint 给了就近处、远处各用各的 */
  tint: Readonly<V3>;
  near?: Readonly<V3>;
  farTint?: Readonly<V3>;
  /** 远景透明度的裁切线（缺省 0.35；一缕缕的给 0.5） */
  farCutoff?: number;
  /** 近处叶子的材质，盖在缺省上（缺省：不反光、透一点光、随风轻轻摆） */
  leaf?: Partial<MaterialPbr> & { baseColor?: Readonly<V3> };
  /** 树冠里暗外亮的程度，见 foliage.ts */
  shade?: ShadeOptions;
  /** 一棵树自己的颜色（乘在 tint 上）。缺省只有深浅和一点偏黄偏青。far = 问的是远景的那份（隔着雾要浅一些时用） */
  tone?: (t: { x: number; y: number; z: number }, far: boolean) => V3;
  /** tone 只染叶子、不染树干（红枫、花树） */
  leavesOnly?: boolean;
}
export interface TreeOptions {
  /** 细模摆到多远（米，缺省 260） */
  radius?: number;
  /** 镜头比这还高时不摆细模（世界 y，米；缺省 radius 的一倍半）。树长在高处的山上时给 Infinity */
  ceiling?: number;
  /** 每种细模的上限再压一道 */
  max?: number;
  /** 换远近时淡多久（秒，缺省 0 = 当场换）：先把要来的淡进来、垫实了，再把原来的淡出去，中间不透 */
  fade?: number;
  /** 树干的材质：细模里名叫 bark 的那段、拼出来的远树的树干都用它 */
  bark?: Material;
  /** 怎么读细模（发布时压缩过的话自己解开）；读不到返回 null，那种树就只有远景。缺省 fetch */
  load?: (url: string) => Promise<ModelData | null>;
}
interface Detail {
  meshes: Mesh[];
  height: number;
  free: Instance[][];
  /** 每个网格是不是叶子（叶和干分开的，只染叶子） */
  leafy: boolean[];
  max: number;
}

const CELL = 48;
const matrix = (x: number, y: number, z: number, s: number, sy: number, a: number, out = new Float32Array(16)): Float32Array => {
  const c = Math.cos(a) * s;
  const sn = Math.sin(a) * s;
  out.set([c, 0, -sn, 0, 0, sy, 0, 0, sn, 0, c, 0, x, y, z, 1]);
  return out;
};
/** 这一棵朝哪边：自己说了就照它，没说按位置定 */
const turnOf = (t: TreeSpot): number => t.turn ?? (t.x * 12.9898 + t.z * 78.233) % 6.283;
/** 往自己的 +x 那边歪 tilt：绕根转，x、y 两列一起动 */
export function lean(m: Float32Array, tilt: number): Float32Array {
  if (!tilt) return m;
  const c = Math.cos(tilt), sn = Math.sin(tilt), sx = Math.hypot(m[0]!, m[1]!, m[2]!), sy = Math.hypot(m[4]!, m[5]!, m[6]!);
  for (let i = 0; i < 3; i++) {
    const a = m[i]! / sx, b = m[4 + i]! / sy;
    m[i] = (a * c - b * sn) * sx;
    m[4 + i] = (a * sn + b * c) * sy;
  }
  return m;
}

/** 按位置定的 0..1（同一个地方永远同一个数） */
export const spotHash = (x: number, z: number): number => (((x * 12.9898 + z * 78.233) * 0.137) % 1 + 1) % 1;
/** 缺省的个体色：深浅差三成，再偏一点黄或青 */
export function plainTone(t: { x: number; z: number }): V3 {
  const h = spotHash(t.x, t.z);
  const k = 0.84 + h * 0.3, warm = (((h * 7.31) % 1) - 0.5) * 0.24;
  return [k * (1 + warm), k, k * (1 - warm * 0.6)];
}

/** 没有模型、没有贴图也能用的三种：阔叶、松、柳（全是代码拼的） */
export const PLAIN_TREES = {
  broadleaf: { far: 'round', tint: [0.68, 0.78, 0.66] },
  pine: { far: 'cone', tint: [0.98, 0.9, 0.7] },
  willow: { far: 'droop', tint: [0.8, 0.9, 0.78] },
} as const satisfies Record<string, TreeSpecies>;

/** 远处的树：一根树干加十几张叶簇的卡片（和细模同一张叶子贴图），高 7.4 米；几万棵都是它的实例 */
export function farTree(shape: 'round' | 'cone' | 'droop', tint: readonly [number, number, number], seed: number): MeshData {
  let sd = seed;
  const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
  const P: number[] = [];
  const N: number[] = [];
  const C: number[] = [];
  const U: number[] = [];
  const trunk: number[] = [];
  const leaves: number[] = [];
  const H = 7.4;
  // 树干：六棱的锥台
  const th = shape === 'cone' ? H * 0.8 : shape === 'round' ? H * 0.46 : H * 0.55;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const b = P.length / 3;
    for (const [y, rr] of [[0, 0.22], [th, 0.07]] as const) {
      P.push(Math.cos(a) * rr, y, Math.sin(a) * rr);
      N.push(Math.cos(a), 0, Math.sin(a));
      C.push(0.45, 0.36, 0.28, 1);
      U.push(i / 6, y / 2);
    }
    const n = ((i + 1) % 6) * 2;
    trunk.push(b, b + 1, n, n, b + 1, n + 1);
  }
  // 叶簇卡片：贴图里枝子从下往上长，卡片的“上”从树冠里往外指
  // 树冠里一个不透明的芯（深色的八面体叠起来）：远看是实的一团，卡片只管轮廓上的碎叶
  const core: number[] = [];
  const lump = (cy: number, rx: number, ry: number): void => {
    const b = P.length / 3;
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      P.push(Math.cos(a) * rx, cy, Math.sin(a) * rx);
      N.push(Math.cos(a) * 0.8, 0.6, Math.sin(a) * 0.8);
      C.push(0.2 * tint[0], 0.3 * tint[1], 0.13 * tint[2], 1);
      U.push(0, 0);
    }
    P.push(0, cy + ry, 0, 0, cy - ry * 0.6, 0);
    N.push(0, 1, 0, 0, -1, 0);
    C.push(0.26 * tint[0], 0.38 * tint[1], 0.16 * tint[2], 1, 0.1 * tint[0], 0.15 * tint[1], 0.07 * tint[2], 1);
    U.push(0, 0, 0, 0);
    for (let i = 0; i < n; i++) core.push(b + n, b + ((i + 1) % n), b + i, b + n + 1, b + i, b + ((i + 1) % n));
  };
  if (shape === 'droop') {
    // 柳树：树冠顶上一小团，其余全是垂下来的枝条
    lump(H * 0.74, H * 0.15, H * 0.14);
    lump(H * 0.62, H * 0.1, H * 0.12);
  } else if (shape === 'cone') {
    lump(H * 0.42, H * 0.2, H * 0.3);
    lump(H * 0.68, H * 0.13, H * 0.3);
  } else {
    lump(H * 0.66, H * 0.25, H * 0.2);
    lump(H * 0.56, H * 0.19, H * 0.14);
  }
  const cards = shape === 'cone' ? 18 : shape === 'droop' ? 34 : 46;
  for (let i = 0; i < cards; i++) {
    const a = rnd() * Math.PI * 2;
    let cy: number;
    let rad: number;
    let size: number;
    let up: [number, number, number];
    /** 卡片的宽（缺省和长一样）、根离树干多远 */
    let wide = 0;
    let out = -1;
    if (shape === 'droop') {
      // 外圈的垂条挂在树冠边上直直地垂下来；里圈几条从冠顶拱出去再垂
      const outer = i >= 8;
      out = outer ? H * (0.16 + 0.2 * rnd()) : H * 0.04;
      cy = outer ? H * (0.84 - 0.5 * (out / H) + 0.08 * rnd()) : H * (0.86 + 0.06 * rnd());
      rad = 0;
      size = outer ? H * (0.46 + 0.2 * rnd()) : H * (0.4 + 0.1 * rnd());
      wide = outer ? 2.2 + rnd() * 1.2 : 2.6;
      up = outer ? [Math.cos(a) * 0.1, -1, Math.sin(a) * 0.1] : [Math.cos(a) * 0.75, -0.45, Math.sin(a) * 0.75];
    } else if (shape === 'cone') {
      const t = (i + 0.5) / cards; // 从下到上
      cy = H * (0.28 + 0.66 * t);
      rad = H * 0.24 * (1 - t) + 0.15;
      size = 3.8 * (1 - 0.5 * t);
      up = [Math.cos(a) * 0.8, -0.25, Math.sin(a) * 0.8];
    } else {
      const t = rnd();
      cy = H * (0.46 + 0.36 * t);
      rad = H * 0.2 * Math.sqrt(1 - (t - 0.35) * (t - 0.35) * 2.2);
      // 卡片的大小和近处模型的一簇叶子差不多：树冠的宽度、疏密和近处的对得上，换过去的时候不跳
      size = 1.7 + rnd() * 0.7;
      up = [Math.cos(a) * 0.75, 0.3 + rnd() * 0.4, Math.sin(a) * 0.75];
    }
    const ul = Math.hypot(...up);
    up = [up[0] / ul, up[1] / ul, up[2] / ul];
    // 卡片的横向：和 up 垂直、随便转个角
    const spin = shape === 'droop' ? (rnd() - 0.5) * 1.2 : rnd() * Math.PI;
    const t0: [number, number, number] = [-Math.sin(a), 0, Math.cos(a)];
    const t1: [number, number, number] = [up[1] * t0[2] - up[2] * t0[1], up[2] * t0[0] - up[0] * t0[2], up[0] * t0[1] - up[1] * t0[0]];
    const side: [number, number, number] = [t0[0] * Math.cos(spin) + t1[0] * Math.sin(spin), t0[1] * Math.cos(spin) + t1[1] * Math.sin(spin), t0[2] * Math.cos(spin) + t1[2] * Math.sin(spin)];
    const root: [number, number, number] = out >= 0 ? [Math.cos(a) * out, cy, Math.sin(a) * out] : [Math.cos(a) * rad * 0.35, cy - up[1] * size * 0.3, Math.sin(a) * rad * 0.35];
    const w = wide || size;
    const b = P.length / 3;
    // 阔叶树的颜色照着近处模型在阴天下的样子调过：偏黄绿、比原来亮
    const shade = shape === 'droop' ? 0.42 + rnd() * 0.2 : shape === 'round' ? 0.5 + rnd() * 0.22 : 0.42 + rnd() * 0.22;
    const hue: [number, number, number] = shape === 'round' ? [0.95, 1.08, 0.8] : [1, 1, 1];
    for (const [u, v] of [[0, 1], [1, 1], [1, 0.02], [0, 0.02]] as const) { // 上边收一点：贴图上下边相接，贴着边取会把树干底带到树顶上
      const px = root[0] + side[0] * (u - 0.5) * w + up[0] * (1 - v) * size;
      const py = root[1] + side[1] * (u - 0.5) * w + up[1] * (1 - v) * size;
      const pz = root[2] + side[2] * (u - 0.5) * w + up[2] * (1 - v) * size;
      P.push(px, py, pz);
      // 法线朝树冠外、偏上：整棵树的明暗像一个球，不是一张张卡片各亮各的
      const nl = Math.hypot(px, (py - H * 0.55) * 0.6 + 2.2, pz) || 1;
      N.push(px / nl, ((py - H * 0.55) * 0.6 + 2.2) / nl, pz / nl);
      C.push(tint[0] * shade * hue[0], tint[1] * shade * hue[1], tint[2] * shade * hue[2], 1);
      U.push(u, v);
    }
    leaves.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const indices = new Uint32Array([...trunk, ...leaves, ...core]);
  return {
    name: `far-${shape}`,
    positions: new Float32Array(P),
    normals: new Float32Array(N),
    colors: new Float32Array(C),
    uvs: new Float32Array(U),
    indices,
    submeshes: [
      { start: 0, count: trunk.length, material: 0 },
      { start: trunk.length, count: leaves.length, material: 1 },
      { start: trunk.length + leaves.length, count: core.length, material: 2 },
    ],
    bounds: { min: [-4, 0, -4], max: [4, H + 1, 4] },
  } as MeshData;
}

/** 从近处模型烘出来的远景贴图：一横条 views 格，每格是从一个方向正交拍的整棵树（绕半圈，格子正方、树底贴着下沿，背景透明）。
 * 只要颜色、不要光影（明暗由引擎打）；透明处垫上叶子的平均色，不然远看发白 */
export interface FarBake {
  texture: Texture;
  views: number;
  /** 一格对应多少米（模型的尺寸） */
  span: number;
  /** 模型有多高 */
  top: number;
  /** 只用其中这几格（缺省全用）。卡片少，一层层分开的树冠之间透得出缝；全用上更密实 */
  use?: readonly number[];
}

/** 远景树：过树干的几张竖卡片，各贴一格烘出来的图。高度归到 7.4（和细模换算用的是同一个数） */
export function farCards(name: string, b: FarBake, tall = 7.4): MeshData {
  const k = tall / b.top;
  const S = b.span * k;
  const P: number[] = [];
  const N: number[] = [];
  const C: number[] = [];
  const U: number[] = [];
  const I: number[] = [];
  for (const i of b.use ?? Array.from({ length: b.views }, (_, q) => q)) {
    const a = (Math.PI * i) / b.views;
    const dx = Math.cos(a);
    const dz = -Math.sin(a);
    const base = P.length / 3;
    for (const [u, v] of [[0, 1], [1, 1], [1, 0.02], [0, 0.02]] as const) { // 上边收一点：贴图上下边相接，贴着边取会把树干底带到树顶上
      const px = dx * (u - 0.5) * S;
      const pz = dz * (u - 0.5) * S;
      const py = (1 - v) * S;
      P.push(px, py, pz);
      // 法线朝树冠外、偏上：整棵树的明暗像一个球
      // 往上的偏置小：背着光的那半边暗下去（偏置大了整棵树都像顶上受光，晴天和夜里比近处的亮一截）
      const ny = (py - 4) * 0.5 + 0.8;
      const nl = Math.hypot(px, ny, pz) || 1;
      N.push(px / nl, ny / nl, pz / nl);
      C.push(1, 1, 1, 1);
      U.push((i + u) / b.views, v);
    }
    // 正反两面各一份三角形、用同一套朝外的法线：不靠双面材质（它会把背面的法线翻过去，半数卡片就黑了）
    I.push(base, base + 1, base + 2, base, base + 2, base + 3, base, base + 2, base + 1, base, base + 3, base + 2);
  }
  return {
    name: `far-cards-${name}`,
    positions: new Float32Array(P),
    normals: new Float32Array(N),
    colors: new Float32Array(C),
    uvs: new Float32Array(U),
    indices: new Uint32Array(I),
    submeshes: [{ start: 0, count: I.length, material: 0 }],
    bounds: { min: [-S / 2, 0, -S / 2], max: [S / 2, S, S / 2] },
  } as MeshData;
}

/** 莫顿序：x、z（各 12 位以内）逐位交错，格子挨着的号也大致挨着 */
export function zOrder(x: number, z: number): number {
  let k = 0;
  for (let b = 11; b >= 0; b--) k = k * 4 + ((z >> b) & 1) * 2 + ((x >> b) & 1);
  return k;
}

/** 同上，高低也算进去（各 8 位以内） */
export function zOrder3(x: number, y: number, z: number): number {
  let k = 0;
  for (let b = 7; b >= 0; b--) k = k * 8 + ((y >> b) & 1) * 4 + ((z >> b) & 1) * 2 + ((x >> b) & 1);
  return k;
}

/** 换到一半时两边各多实：s 从 0（全是 a）到 1（全是 b）。前一半 b 淡进来，后一半 a 淡出去，总有一个是满的 */
export const crossfade = (s: number): [a: number, b: number] => [Math.min(1, 2 - 2 * s), Math.min(1, 2 * s)];

/** 只进第四张（最远的）阴影级联 */
const FAR_SHADOW = 1 << 4;

const fetchModel = async (url: string): Promise<ModelData | null> => {
  const res = await fetch(url);
  return res.ok ? decodeModel(new Uint8Array(await res.arrayBuffer())) : null;
};

export async function createTrees<K extends string>(r: Renderer, spots: readonly TreeSpot<K>[], species: Readonly<Record<K, TreeSpecies>>, o: TreeOptions = {}): Promise<Trees> {
  const names = Object.keys(species) as K[];
  const toneOf = (t: TreeSpot<K>, far: boolean): V3 => (species[t.kind].tone ?? plainTone)(t, far);
  const nearTint = (k: K): Readonly<V3> => species[k].near ?? species[k].tint;
  const radius = o.radius ?? 260;
  const grid = new Map<number, number[]>();
  const key = (x: number, z: number): number => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);
  spots.forEach((t, i) => {
    const k = key(t.x, t.z);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  });
  const used = new Set(spots.map((t) => t.kind));
  const details = new Map<K, Detail>();
  const farMeshes = new Map<K, Mesh>();
  for (const name of names) {
    const sp = species[name];
    if (!used.has(name) || !sp.model) continue;
    const model = typeof sp.model === 'string' ? await (o.load ?? fetchModel)(sp.model) : { ...sp.model, textures: sp.model.textures.map((t) => ({ ...t })) };
    if (!model) continue;
    // 叶子贴图透明处的颜色填成叶子的平均色（不然远看发白）
    for (const m of model.materials) {
      const t = m.alphaMode === 'mask' && m.texture !== undefined ? model.textures[m.texture] : undefined;
      if (t && t.mimeType !== 'image/ktx2') Object.assign(t, await bleedAlpha(t.bytes, t.mimeType));
    }
    const up = await r.uploadModel({ ...model, materials: model.materials.map((m) => ({ ...m, outline: false })), meshes: [] }, { materialKind: () => 'pbr' });
    const mats = model.materials.map((m, i) => {
      const own = up.materials[i]!;
      if (m.alphaMode === 'mask') {
        // 叶子跟着风摆：越高摆得越多，再加一点各抖各的
        const { baseColor, ...leaf }: NonNullable<TreeSpecies['leaf']> = sp.leaf ?? {};
        own.setPbr({ roughness: 1, metallic: 0, specular: 0.006, envScale: 0.25, subsurface: 0.15, sway: 0.012, flutter: 0.004, roundNormals: true, ...leaf });
        if (baseColor) own.setBaseColor([baseColor[0], baseColor[1], baseColor[2], 1]);
      }
      return m.name === 'bark' && o.bark ? o.bark : own;
    });
    // 冠里暗、外缘亮，一簇一个深浅
    const mask = (i: number): boolean => model.materials[i]?.alphaMode === 'mask';
    const shaded = model.meshes.map((m) => shadeFoliage(m, mask, sp.shade ?? {}));
    let top = 1;
    for (const m of shaded) top = Math.max(top, m.bounds.max[1]);
    // 只染叶子的：叶和干拆成两个网格，颜色只给叶子
    const parts = sp.leavesOnly ? shaded.flatMap((m) => m.submeshes.map((s) => ({ ...m, name: `${m.name}-${s.material}`, submeshes: [s] }))) : shaded;
    const leafy = parts.map((m) => !sp.leavesOnly || model.materials[m.submeshes[0]!.material]?.alphaMode === 'mask');
    details.set(name, { meshes: parts.map((m) => r.createMesh(m, mats)), leafy, height: top, free: [], max: Math.min(sp.max ?? 200, o.max ?? 1e9) });
  }
  // 远处的树：有烘好的远景就用它；没有就用代码拼的卡片树。这几份材质用到了才做
  const once = <T>(make: () => T): (() => T) => { let v: T | undefined; return () => (v ??= make()); };
  const trunkMat = once(() => o.bark ?? r.createMaterial({ name: 'tree-far-trunk', kind: 'pbr', baseColor: [0.62, 0.55, 0.46, 1], roughness: 1, metallic: 0, specular: 0.02, outline: false }));
  // 远树的叶片不借细模的叶子贴图（那张贴图透明处是白的，缩小取样后整棵树发白），自己画一张：
  // 颜色处处是叶子的绿（只有深浅），透明度是一团团碎叶的形状
  const farLeaf = once(() => {
    const N = 128;
    const px = new Uint8Array(N * N * 4);
    let sd = 20240;
    const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < N * N; i++) {
      const v = 0.8 + rnd() * 0.4;
      px[i * 4] = 96 * v;
      px[i * 4 + 1] = 132 * v;
      px[i * 4 + 2] = 70 * v;
    }
    for (let k = 0; k < 260; k++) {
      // 碎叶团：集中在中间一个圆里，边上稀
      const a = rnd() * 6.283, d = Math.sqrt(rnd()) * N * 0.44;
      const cx = N / 2 + Math.cos(a) * d, cy = N / 2 + Math.sin(a) * d, rad = 3 + rnd() * 6;
      for (let y = Math.max(0, Math.floor(cy - rad)); y < Math.min(N, cy + rad); y++)
        for (let x = Math.max(0, Math.floor(cx - rad)); x < Math.min(N, cx + rad); x++) if ((x - cx) ** 2 + (y - cy) ** 2 < rad * rad) px[(y * N + x) * 4 + 3] = 255;
    }
    const m = r.createMaterial({ name: 'tree-far-leaf', kind: 'pbr', baseColor: [1, 1, 1, 1], texture: r.createTextureFromPixels(px, N, N, true), alphaMode: 'mask', alphaCutoff: 0.4, roughness: 1, metallic: 0, specular: 0.006, envScale: 0.2, doubleSided: true, outline: false });
    m.setPbr({ roundNormals: true, subsurface: 0.15 }); // 正反两面用同一份朝外的法线，不然半棵树是黑的
    return m;
  });
  // 柳条：一张竖着的细条贴图（根在 v = 1 那头密，梢上参差）
  const farStrand = once(() => {
    const N = 128;
    const px = new Uint8Array(N * N * 4);
    let sd = 77123;
    const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < N * N; i++) {
      const v = 0.8 + rnd() * 0.4;
      px[i * 4] = 94 * v;
      px[i * 4 + 1] = 112 * v;
      px[i * 4 + 2] = 90 * v;
    }
    for (let k = 0; k < 24; k++) {
      const x0 = 3 + rnd() * (N - 6), tip = Math.floor(rnd() * rnd() * N * 0.55), wob = rnd() * 6.283, half = 0.6 + rnd() * 0.8;
      for (let y = tip; y < N; y++) {
        const cx = x0 + Math.sin(y / 17 + wob) * 2.2;
        // 条上一节一节的小叶：宽窄交替
        const wd = half + (Math.sin(y * 1.9 + wob) > 0.2 ? 1.1 : 0);
        for (let x = Math.max(0, Math.floor(cx - wd)); x <= Math.min(N - 1, Math.ceil(cx + wd)); x++) px[(y * N + x) * 4 + 3] = 255;
      }
    }
    const m = r.createMaterial({ name: 'tree-far-strand', kind: 'pbr', baseColor: [1, 1, 1, 1], texture: r.createTextureFromPixels(px, N, N, true), alphaMode: 'mask', alphaCutoff: 0.4, roughness: 1, metallic: 0, specular: 0.015, envScale: 0.2, doubleSided: true, outline: false, sway: 0.02, flutter: 0.004 });
    m.setPbr({ roundNormals: true, subsurface: 0.15 });
    return m;
  });
  // 树冠里垫的实心团（挡住卡片之间的缝）：自己一份暗绿的料，不反光。借粗模的叶子料会发白
  const farCore = once(() => r.createMaterial({ name: 'tree-far-core', kind: 'pbr', baseColor: [0.55, 0.6, 0.5, 1], roughness: 1, metallic: 0, specular: 0, envScale: 0, outline: false }));
  const carded = new Set<string>(), lowMeshes = new Map<K, Mesh>();
  names.forEach((name, n) => {
    if (!used.has(name)) return;
    const sp = species[name], bake = sp.bake, far = sp.farTint ?? sp.tint;
    if (sp.mesh) {
      const mat = r.createMaterial({ name: `tree-far-${name}`, kind: 'pbr', baseColor: [far[0], far[1], far[2], 1], ...(sp.meshTexture ? { texture: sp.meshTexture, alphaMode: 'mask' as const, alphaCutoff: sp.farCutoff ?? 0.35 } : {}), roughness: 1, metallic: 0, specular: 0.006, envScale: 0.2, outline: false });
      mat.setPbr({ roundNormals: true, subsurface: 0.15 });
      farMeshes.set(name, r.createMesh(sp.mesh, [mat]));
      if (sp.lower?.mesh) lowMeshes.set(name, r.createMesh(sp.lower.mesh, [mat]));
      carded.add(name);
    } else if (bake) {
      const mat = r.createMaterial({ name: `tree-far-${name}`, kind: 'pbr', baseColor: [far[0], far[1], far[2], 1], texture: bake.texture, alphaMode: 'mask', alphaCutoff: sp.farCutoff ?? 0.35, roughness: 1, metallic: 0, specular: 0.006, envScale: 0.2, outline: false });
      mat.setPbr({ roundNormals: true, subsurface: 0.15 }); // 和近处的叶子同一套光照
      farMeshes.set(name, r.createMesh(farCards(name, bake, sp.tall), [mat]));
      carded.add(name);
    } else {
      const shape = sp.far ?? 'round';
      farMeshes.set(name, r.createMesh(farTree(shape, far, 7919 * (n + 1)), [trunkMat(), shape === 'droop' ? farStrand() : farLeaf(), farCore()]));
    }
  });
  // 同一种的放一起、再按位置排好才加进场景：引擎剔除是六十四个一组先判整组的，挨在一起的才能整组跳过；
  // 一组里全是同一种，整组在画面里时还能一次收下，不用一棵棵判
  const blobs: Instance[] = new Array(spots.length);
  const where = spots.map((t) => names.indexOf(t.kind) * 2 ** 24 + (species[t.kind].steep ? zOrder3(Math.floor(t.x / 24) + 128, Math.floor(t.y / 24) + 128, Math.floor(t.z / 24) + 128) : zOrder(Math.floor(t.x / 24) + 2048, Math.floor(t.z / 24) + 2048)));
  const order = spots.map((_, i) => i).sort((a, b) => where[a]! - where[b]! || a - b);
  const place = (t: TreeSpot<K>, mesh: Mesh): Instance => {
    const s = 0.8 + t.k * 0.9;
    return r.addStatic(mesh, { matrix: lean(matrix(t.x, t.y, t.z, carded.has(t.kind) ? s : s * (0.9 + ((t.x * 7.13 + t.z * 3.7) % 1 + 1) % 1 * 0.25), s, turnOf(t)), t.tilt ?? 0), tint: toneOf(t, true), castShadow: species[t.kind].shadow });
  };
  for (const i of order) blobs[i] = place(spots[i]!, farMeshes.get(spots[i]!.kind)!);
  // 更粗的一级：一格（CELL 米见方、见高）一格地换，挨着的一起换，成组剔除时还是一整组
  interface Patch { x: number; y: number; z: number; from: number; list: number[]; s: number; far: boolean }
  const lows: Instance[] = [], patches: Patch[] = [], fading = new Set<Patch>();
  {
    const at = new Map<string, Patch>();
    for (const i of order) {
      const t = spots[i]!, lower = species[t.kind].lower;
      if (!lower) continue;
      const mesh = lowMeshes.get(t.kind);
      if (mesh) {
        lows[i] = place(t, mesh);
        lows[i]!.visible = false;
      }
      const c = [t.x, t.y, t.z].map((v) => Math.floor(v / CELL)), id = `${t.kind},${c.join()}`;
      let q = at.get(id);
      if (!q) {
        at.set(id, (q = { x: (c[0]! + 0.5) * CELL, y: (c[1]! + 0.5) * CELL, z: (c[2]! + 0.5) * CELL, from: lower.from, list: [], s: 0, far: false }));
        patches.push(q);
      }
      q.list.push(i);
    }
  }
  const setPatch = (q: Patch): void => {
    const [mid, low] = crossfade(q.s);
    for (const i of q.list) {
      const a = blobs[i]!, b = lows[i];
      a.visible = q.s < 1;
      if (q.s < 1) a.fade = mid;
      if (!b) continue;
      b.visible = q.s > 0;
      if (q.s > 0) b.fade = low;
    }
  };
  /** 哪棵树现在用的是细模（树的序号 → 它占的实例、换到几成、是不是在换回去） */
  interface Near { insts: Instance[]; s: number; leaving: boolean }
  const shown = new Map<number, Near>(), turning = new Set<number>();
  const setNear = (i: number, q: Near): void => {
    const [far, near] = crossfade(q.s), blob = blobs[i]!;
    for (const x of q.insts) x.fade = near;
    // 细模不进最远那张阴影（几百棵、一棵上万个三角形，在那张里只有几个像素），由远景的替它投
    blob.views = q.s >= 1 ? FAR_SHADOW : 0xff;
    blob.fade = q.s >= 1 ? 1 : far;
  };
  const retire = (i: number, q: Near): void => {
    for (const x of q.insts) x.visible = false;
    details.get(spots[i]!.kind)!.free.push(q.insts);
    shown.delete(i);
    turning.delete(i);
  };
  const seconds = o.fade ?? 0;
  /** 往前淡一步；一步到头也走这儿 */
  const turn = (step: number): void => {
    for (const i of turning) {
      const q = shown.get(i)!;
      q.s = Math.min(1, Math.max(0, q.s + (q.leaving ? -step : step)));
      setNear(i, q);
      if (q.leaving && q.s === 0) retire(i, q);
      else if (!q.leaving && q.s === 1) turning.delete(i);
    }
    for (const q of fading) {
      q.s = Math.min(1, Math.max(0, q.s + (q.far ? step : -step)));
      setPatch(q);
      if (q.s === (q.far ? 1 : 0)) fading.delete(q);
    }
  };
  const m16 = new Float32Array(16);
  let last: V3 = [1e9, 0, 0];
  return {
    update(eye, dt = 1 / 60) {
      if (details.size === 0 && patches.length === 0) return;
      const moved = Math.hypot(eye[0] - last[0], eye[1] - last[1], eye[2] - last[2]);
      if (moved < 4) {
        if (turning.size + fading.size > 0) turn(dt / (2 * seconds || 1e-9));
        return;
      }
      last = [eye[0], eye[1], eye[2]];
      for (const q of patches) {
        const far = Math.hypot(q.x - eye[0], q.y - eye[1], q.z - eye[2]) > q.from * (q.far ? 0.94 : 1);
        if (far === q.far) continue;
        q.far = far;
        fading.add(q);
      }
      const want: [number, number][] = [];
      if (eye[1] < (o.ceiling ?? radius * 1.5)) {
        const c0 = Math.floor((eye[0] - radius) / CELL);
        const c1 = Math.floor((eye[0] + radius) / CELL);
        const d0 = Math.floor((eye[2] - radius) / CELL);
        const d1 = Math.floor((eye[2] + radius) / CELL);
        for (let a = c0; a <= c1; a++) for (let b = d0; b <= d1; b++) for (const i of grid.get(a * 100003 + b) ?? []) {
          const t = spots[i]!;
          const d = Math.hypot(t.x - eye[0], t.y - eye[1], t.z - eye[2]);
          if (d < Math.min(radius, species[t.kind].within ?? radius)) want.push([d, i]);
        }
        want.sort((p, q) => p[0] - q[0]);
      }
      // 每种树各有上限（从近到远数）
      const keep = new Set<number>();
      const count = new Map<K, number>();
      for (const [, i] of want) {
        const kind = spots[i]!.kind;
        const d = details.get(kind);
        if (!d) continue;
        const n = count.get(kind) ?? 0;
        if (n >= d.max) continue;
        count.set(kind, n + 1);
        keep.add(i);
      }
      for (const [i, q] of shown) {
        if (q.leaving === !keep.has(i)) continue;
        q.leaving = !q.leaving;
        turning.add(i);
      }
      for (const i of keep) {
        if (shown.has(i)) continue;
        const t = spots[i]!;
        const d = details.get(t.kind)!;
        const insts = d.free.pop() ?? d.meshes.map((m) => r.addStatic(m, { tint: [...nearTint(t.kind)] as V3 }));
        const s = ((0.8 + t.k * 0.9) * (species[t.kind].tall ?? 7.4)) / d.height;
        // 往地里埋一点：坡上树根靠下坡的那一侧不悬空
        lean(matrix(t.x, t.y - 0.18 * s, t.z, s, s, turnOf(t), m16), t.tilt ?? 0);
        const own = nearTint(t.kind), tone = toneOf(t, false);
        for (const [q, x] of insts.entries()) {
          x.setMatrix(m16);
          if (d.leafy[q]) x.setTint(own[0] * tone[0], own[1] * tone[1], own[2] * tone[2]);
          x.views = 0xff & ~FAR_SHADOW;
          x.visible = true;
        }
        const q: Near = { insts, s: 0, leaving: false };
        shown.set(i, q);
        turning.add(i);
        setNear(i, q);
      }
      // 一下子挪远了（传送、头一回）：不慢慢淡
      turn(moved > 30 ? 1 : dt / (2 * seconds || 1e-9));
    },
    get count() {
      return spots.length;
    },
    get near() {
      return shown.size;
    },
  };
}
