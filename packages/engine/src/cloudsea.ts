// 云海：一层有厚度的云，铺在两个高度之间，从上面看是翻滚的海，从下面看是压着的顶，也能飞进去、穿过去。
// 做法：半分辨率的一遍沿视线走一段段（只走夹在两个高度之间的那一截），每一段取一次三维噪声当密度，朝主光再走几步算自己挡自己的影子；
// 结果（光、透过率）按深度放大叠到合成结果上，在特效之前——剑光、粒子叠在云的上面。
// 缺省关（enabled = false）：关着时贴图、管线都不建。
//
// 云的光照到主光、天光（r.light）；远处融进雾的颜色（r.fog.color），天边的界线由它藏住。
// 局部另外摆的几团云（banks，cloudbanks.ts）在同一遍里走：有它时换一条管线，没有时原来的管线一个字都不变。

import { BANK_FLOATS, BANK_MAP, BANK_WGSL, type BankMap, type CloudBanks, bakeCloudBanks, bankDensity, packCloudBanks } from './cloudbanks';
import type { CompileQueue } from './compile';
import { toHalf } from './envmap';
import type { Layouts } from './pipelines';
import { FOG, FRAME_STRUCT, HAZE, SHADOW_BINDINGS } from './shaders';

/** 云海的设置（Renderer.clouds） */
export interface CloudSea {
  enabled: boolean;
  /** 下沿、上沿（世界高度，米） */
  bottom: number;
  top: number;
  /** 盖住多少：0 = 没有云，1 = 铺满，没有缝 */
  coverage: number;
  /** 多浓（每米挡掉几成；0.02 = 五十米就看不透） */
  density: number;
  /** 一团云多大（米） */
  size: number;
  /** 边上被撕碎多少（0 = 光滑的团，1 = 丝丝缕缕） */
  ragged: number;
  /** 往哪飘、多快（世界 x、z，米 / 秒） */
  wind: [number, number];
  /** 云自己的颜色（线性），乘在光上 */
  color: [number, number, number];
  /** 离镜头多远开始融进雾的颜色、多远完全融进去（米） */
  fade: [number, number];
  /** 最远那一段（fade 的后四成）云自己也薄下去几成 0..1：云海的尽头化在天边，不是一道硬线（缺省 0 = 一直铺到头） */
  dissolve: number;
  /** 沿视线最多走几步。24 = 省，48 = 细 */
  steps: number;
  /** 开一片天窗：这一圈（世界 x、z、半径）里云稀下来，amount 0..1 = 稀掉多少（1 = 当中没有云）。山门上空给它，抬头见得到峰顶 */
  clearing: { at: [number, number]; radius: number; amount: number };
  /** 一定铺满的那一层 [下沿, 上沿]（世界高度，米）：不管疏密、天窗，竖着看也看不透，上下两边可以各画各的。null = 没有 */
  deck: [number, number] | null;
  /** deck 的底面参差多少米：有的地方垂下一绺、有的地方缩上去，从底下看，插进去的山峰不是齐齐一刀切断（0 = 平平的一层） */
  skirt: number;
  /** 云塔：上头几成的高度只留给少数往上长的云柱（0 = 没有，云顶差不多一样高；0.45 = 平常的云面在一半，塔顶到上沿） */
  towers: number;
  /** 云面上一团团鼓起来多少（0 = 平缓，0.3 = 明显的团）：同时打开云缝里的暗面 */
  billow: number;
  /** 划开的沟：最近走过的一串点 [x, y, z, 半径]，新的在前，相邻两点之间的云让开。最多 WAKE_POINTS 个，空 = 没有 */
  wake: [number, number, number, number][];
  /** 总的不透明度：进洞、进屋时调到 0（0 时这一遍不跑） */
  opacity: number;
  /** 云海之外局部的几团、几条云（cloudbanks.ts）。null = 没有 */
  banks: CloudBanks | null;
}
export const defaultCloudSea = (): CloudSea => ({
  enabled: false,
  bottom: 500,
  top: 620,
  coverage: 0.7,
  density: 0.03,
  size: 420,
  ragged: 0.5,
  wind: [6, 2],
  color: [1, 1, 1],
  fade: [2500, 9000],
  dissolve: 0,
  steps: 40,
  clearing: { at: [0, 0], radius: 0, amount: 0 },
  deck: null,
  skirt: 0,
  towers: 0,
  billow: 0,
  wake: [],
  opacity: 1,
  banks: null,
});
/** 划开的沟最多记几个点 */
export const WAKE_POINTS = 8;

export const CLOUD_FORMAT: GPUTextureFormat = 'rgba16float';
export const CLOUD_FLOATS = 28 + WAKE_POINTS * 4;
const FLOATS = CLOUD_FLOATS;
/** 最细的一层一遍 16 格，一格 8 个点：再少，线性插值的折痕会在陡的云壁上一圈圈露出来 */
const NOISE_SIZE = 128;

/** 设置 → uniform（wind 已经乘了时间；测试也用它对字段） */
export function packCloudSea(s: Readonly<CloudSea>, time: number, out: Float32Array): Float32Array {
  const top = Math.max(s.top, s.bottom + 1);
  // 偏移绕着噪声的周期转，跑一整天精度也不掉。周期 = 盖度那一层的一遍（size × 16）
  const wrap = Math.max(1, s.size) * 16, m = (v: number): number => ((v % wrap) + wrap) % wrap;
  out.set([s.bottom, top, Math.min(1, Math.max(0, s.coverage)), Math.max(0, s.density)], 0);
  out.set([1 / Math.max(1, s.size), Math.min(1, Math.max(0, s.ragged)), m(s.wind[0] * time), m(s.wind[1] * time)], 4);
  out.set([s.color[0], s.color[1], s.color[2], Math.min(1, Math.max(0, s.opacity))], 8);
  out.set([s.fade[0], Math.max(s.fade[0] + 1, s.fade[1]), Math.max(4, Math.min(96, Math.round(s.steps))), Math.min(1, Math.max(0, s.billow))], 12);
  out.set([s.clearing.at[0], s.clearing.at[1], 1 / Math.max(1, s.clearing.radius), s.clearing.radius > 0 ? Math.min(1, Math.max(0, s.clearing.amount)) : 0], 16);
  // 没有这一层时放到上沿之上：着色器里不用另外判断
  const n = Math.min(WAKE_POINTS, s.wake.length);
  out.set([s.deck?.[0] ?? top + 1, s.deck?.[1] ?? top + 2, Math.min(0.9, Math.max(0, s.towers)), n > 1 ? n : 0], 20);
  for (let i = 0; i < n; i++) out.set(s.wake[i]!, 24 + i * 4);
  out.set([Math.max(0, s.skirt), clamp(s.dissolve), 0, 0], 24 + WAKE_POINTS * 4);
  return out;
}

const clamp = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** 循环铺的三维贴图（半精度，用到才解）取一点（线性），四个通道写进 out */
function pick(texels: Uint16Array, n: number, u: number, v: number, w: number, out: number[]): void {
  const x = u * n - 0.5, y = v * n - 0.5, z = w * n - 0.5, i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), a = x - i, b = y - j, c = z - k, at = (q: number): number => ((q % n) + n) % n;
  out[0] = out[1] = out[2] = out[3] = 0;
  for (let q = 0; q < 8; q++) {
    const share = (q & 1 ? a : 1 - a) * (q & 2 ? b : 1 - b) * (q & 4 ? c : 1 - c), o = ((at(k + (q >> 2)) * n + at(j + ((q >> 1) & 1))) * n + at(i + (q & 1))) * 4;
    for (let m = 0; m < 4; m++) out[m] = out[m]! + half(texels[o + m]!) * share;
  }
}
/** 半精度 → 数 */
const half = (h: number): number => {
  const e = (h >> 10) & 31, m = h & 1023;
  return (h & 0x8000 ? -1 : 1) * (e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15));
};
const BROAD = [0, 0, 0, 0], MID = [0, 0, 0, 0], LUMP = [0, 0, 0, 0];
/** 着色器里 cloudAt(p, 0) 的同一个算法：改了那边要改这边（局部的云另算，见 CloudSeaGpu.density） */
export function cloudDensity(texels: Uint16Array, n: number, s: Readonly<CloudSea>, time: number, x: number, y: number, z: number): number {
  const top = Math.max(s.top, s.bottom + 1), h = (y - s.bottom) / (top - s.bottom);
  if (h <= 0 || h >= 1) return 0;
  const k = 1 / Math.max(1, s.size), wrap = Math.max(1, s.size) * 16, m = (v: number): number => ((v % wrap) + wrap) % wrap;
  const qx = (x + m(s.wind[0] * time)) * k, qy = y * k, qz = (z + m(s.wind[1] * time)) * k;
  pick(texels, n, qx / 16, 0.37 / 16, qz / 16, BROAD);
  pick(texels, n, qx / 4, (qy * 1.2) / 4, qz / 4, MID);
  const [bx, by, , bw] = BROAD as [number, number, number, number], [mx, my, , mw] = MID as [number, number, number, number], tall = clamp(s.towers);
  let crest = 0.42 + 0.58 * smooth(0.3, 0.75, bw * 0.6 + mx * 0.4);
  if (tall > 0) crest = crest * (1 - tall) + tall * smooth(0.535, 0.65, bx * 0.3 + mx * 0.4 + mw * 0.3);
  if (s.billow > 0) {
    pick(texels, n, qx * 0.83, qy * 0.415, qz * 0.83, LUMP);
    crest += (LUMP[1]! * 0.7 + LUMP[0]! * 0.3 - 0.5) * clamp(s.billow) * (0.6 + 0.8 * mw);
  }
  const floorAt = 0.4 * clamp(1.15 - by * 0.9 - mw * 0.55), profile = smooth(floorAt, floorAt + 0.2, h) * (1 - smooth(crest * 0.55, crest, h));
  const r = s.clearing.radius > 0 ? Math.hypot(x - s.clearing.at[0], z - s.clearing.at[1]) / s.clearing.radius : 9;
  const cover = clamp(s.coverage) * (1 - (s.clearing.radius > 0 ? clamp(s.clearing.amount) : 0) * (1 - smooth(0.45, 1, r + 0.35 * (bw - 0.5))));
  let d = (mx * 0.55 + my * 0.45) * profile - (1 - cover) * 0.62 * (1.25 - 0.5 * bw);
  const rag = Math.max(0, s.skirt);
  if (s.deck && y > s.deck[0] - rag && y < s.deck[1]) {
    const e = (s.deck[1] - s.deck[0]) * 0.22;
    let low = y - s.deck[0] - e * 0.9 * mw;
    if (rag > 0) {
      pick(texels, n, qx * 0.62, qy * 0.372, qz * 0.62, LUMP);
      low = ((y - Math.max(s.bottom, s.deck[0] + rag * (1.6 - 3 * (mw * 0.45 + LUMP[1]! * 0.35 + LUMP[2]! * 0.2)))) * e) / Math.max(e, rag);
    }
    d = Math.max(d, 0.34 * smooth(0, e, low) * smooth(0, e, s.deck[1] - y - e * 0.9 * mx) * (0.8 + 0.4 * my));
  }
  return clamp(d * 3.2);
}

const NOISE_WGSL = /* wgsl */ `
@group(0) @binding(0) var dst: texture_storage_3d<rgba16float, write>;
const N = ${NOISE_SIZE};
fn hash3(p: vec3i, per: i32) -> vec3f {
  let q = vec3u(((p % per) + per) % per);
  var h = (q.x * 1597334673u) ^ (q.y * 3812015801u) ^ (q.z * 2798796415u) ^ (u32(per) * 1013904223u);
  h = (h ^ (h >> 15u)) * 2246822519u;
  h = h ^ (h >> 13u);
  let a = h * 3266489917u;
  let b = a * 668265263u + 374761393u;
  let c = b * 2246822519u + 3266489917u;
  return vec3f(f32(a >> 8u), f32((b ^ (b >> 14u)) >> 8u), f32((c ^ (c >> 13u)) >> 8u)) / 16777215.0;
}
/** 一格一个点，到最近的点多远（翻过来：点上是 1） */
fn worley(p: vec3f, per: i32) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  var d = 1.0;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let o = vec3i(x, y, z);
    let v = vec3f(o) + hash3(i + o, per) - f;
    d = min(d, dot(v, v));
  } } }
  return 1.0 - sqrt(d);
}
fn grad(i: vec3i, per: i32, f: vec3f) -> f32 { return dot(normalize(hash3(i, per) * 2.0 - 1.0001), f); }
fn perlin(p: vec3f, per: i32) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let o = vec2i(0, 1);
  let a = mix(mix(grad(i + o.xxx, per, f), grad(i + o.yxx, per, f - vec3f(o.yxx)), u.x), mix(grad(i + o.xyx, per, f - vec3f(o.xyx)), grad(i + o.yyx, per, f - vec3f(o.yyx)), u.x), u.y);
  let b = mix(mix(grad(i + o.xxy, per, f - vec3f(o.xxy)), grad(i + o.yxy, per, f - vec3f(o.yxy)), u.x), mix(grad(i + o.xyy, per, f - vec3f(o.xyy)), grad(i + o.yyy, per, f - vec3f(o.yyy)), u.x), u.y);
  return mix(a, b, u.z);
}
@compute @workgroup_size(4, 4, 4)
fn cs(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + 0.5) / f32(N);
  let pn = 0.5 + 0.5 * (perlin(p * 4.0, 4) * 0.9 + perlin(p * 8.0, 8) * 0.5 + perlin(p * 16.0, 16) * 0.25);
  let w0 = worley(p * 4.0, 4) * 0.625 + worley(p * 8.0, 8) * 0.25 + worley(p * 16.0, 16) * 0.125;
  let w1 = worley(p * 8.0, 8) * 0.6 + worley(p * 16.0, 16) * 0.4;
  let low = 0.5 + 0.5 * (perlin(p * 2.0 + 3.0, 2) * 1.0 + perlin(p * 4.0 + 7.0, 4) * 0.5) * 1.3;
  textureStore(dst, vec3i(id), vec4f(saturate(pn), saturate(w0), saturate(w1), saturate(low)));
}`;

const COMMON = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}
struct Sea {
  slab: vec4f,   // 下沿, 上沿, 盖住多少, 多浓
  shape: vec4f,  // 1 / 一团多大, 撕碎多少, 飘了多远 x、z
  tint: vec4f,   // 颜色, 总的不透明度
  reach: vec4f,  // 融进雾：从多远, 到多远；步数, 鼓起来多少
  clearing: vec4f, // 天窗：x、z, 1 / 半径, 稀掉多少
  deck: vec4f,   // 铺满的一层：下沿, 上沿；云塔占几成；划开的沟有几个点
  wake: array<vec4f, 8>,
  under: vec4f,  // 铺满的那层底面参差多少米；尽头薄下去几成
};
@group(1) @binding(0) var<uniform> sea: Sea;
@group(1) @binding(1) var gbufTex: texture_2d<f32>;
@group(1) @binding(2) var noiseTex: texture_3d<f32>;
@group(1) @binding(3) var noiseSampler: sampler;
struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex
fn vs(@builtin(vertex_index) i: u32) -> FsIn {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return FsIn(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}`;

/** 密度那几个函数：两条管线共用 */
const FIELD = /* wgsl */ `
/** 划开的沟里剩几成云 */
fn parted(p: vec3f) -> f32 {
  let n = i32(sea.deck.w);
  var keep = 1.0;
  for (var i = 1; i < n; i++) {
    let a = sea.wake[i - 1];
    let b = sea.wake[i];
    let ab = b.xyz - a.xyz;
    let k = saturate(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-3));
    let r = max(mix(a.w, b.w, k), 0.01);
    keep = min(keep, smoothstep(0.35, 1.0, length(p - a.xyz - ab * k) / r));
  }
  return keep;
}
/** 这一点的密度 0..1。detail = 0 时不撕边（走影子、远处用） */
fn cloudAt(p: vec3f, detail: f32) -> f32 {
  let k = sea.shape.x;
  let q = (p + vec3f(sea.shape.z, 0.0, sea.shape.w)) * k;
  let h = (p.y - sea.slab.x) / (sea.slab.y - sea.slab.x);
  if (h <= 0.0 || h >= 1.0) { return 0.0; }
  // 大片的疏密、起伏：几团之内有高有低，云顶不是一个平面
  let broad = textureSampleLevel(noiseTex, noiseSampler, vec3f(q.x, 0.37, q.z) / 16.0, 0.0);
  let mid = textureSampleLevel(noiseTex, noiseSampler, vec3f(q.x, q.y * 1.2, q.z) / 4.0, 0.0);
  var crest = 0.42 + 0.58 * smoothstep(0.3, 0.75, broad.w * 0.6 + mid.x * 0.4);
  // 云塔：平常的云面压低，少数地方一路长到上沿
  let tall = sea.deck.z;
  if (tall > 0.0) { crest = crest * (1.0 - tall) + tall * smoothstep(0.535, 0.65, broad.x * 0.3 + mid.x * 0.4 + mid.w * 0.3); }
  if (sea.reach.w > 0.0) {
    let lump = textureSampleLevel(noiseTex, noiseSampler, vec3f(q.x, q.y * 0.5, q.z) * 0.83, 0.0);
    crest += (lump.y * 0.7 + lump.x * 0.3 - 0.5) * sea.reach.w * (0.6 + 0.8 * mid.w);
  }
  // 云底也有高有低，不是一刀切平的
  let floorAt = 0.4 * saturate(1.15 - broad.y * 0.9 - mid.w * 0.55);
  let profile = smoothstep(floorAt, floorAt + 0.2, h) * (1.0 - smoothstep(crest * 0.55, crest, h));
  let body = mid.x * 0.55 + mid.y * 0.45;
  let r = length(p.xz - sea.clearing.xy) * sea.clearing.z;
  let cover = sea.slab.z * (1.0 - sea.clearing.w * (1.0 - smoothstep(0.45, 1.0, r + 0.35 * (broad.w - 0.5))));
  var d = body * profile - (1.0 - cover) * 0.62 * (1.25 - 0.5 * broad.w);
  // 铺满的一层：上下两面跟着噪声起伏，当中一定是实的
  let rag = sea.under.x;
  if (p.y > sea.deck.x - rag && p.y < sea.deck.y) {
    let m = (sea.deck.y - sea.deck.x) * 0.22;
    var low = p.y - sea.deck.x - m * 0.9 * mid.w;
    if (rag > 0.0) {
      // 底面：大块的起伏上再撕一层碎的，进去得也慢——先是一层薄纱，几十米以后才看不透
      let tatter = textureSampleLevel(noiseTex, noiseSampler, vec3f(q.x, q.y * 0.6, q.z) * 0.62, 0.0);
      low = (p.y - max(sea.slab.x, sea.deck.x + rag * (1.6 - 3.0 * (mid.w * 0.45 + tatter.y * 0.35 + tatter.z * 0.2)))) * m / max(m, rag);
    }
    d = max(d, 0.34 * smoothstep(0.0, m, low) * smoothstep(0.0, m, sea.deck.y - p.y - m * 0.9 * mid.x) * (0.8 + 0.4 * mid.y));
  }
  if (d <= 0.0) { return 0.0; }
  if (detail > 0.0) {
    let e = textureSampleLevel(noiseTex, noiseSampler, q * vec3f(1.3, 1.7, 1.3) + vec3f(0.0, -frame.cameraPos.w * 0.006, 0.0), 0.0);
    d -= (1.0 - e.z) * 0.34 * sea.shape.y * detail * (0.35 + 0.65 * h);
    d *= parted(p);
  }
  return saturate(d * 3.2);
}
fn ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }
fn hg(c: f32, g: f32) -> f32 { return (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * c, 1e-3), 1.5) * 0.25; }`;

/**
 * 云海只走到 fade 的远端，再远就露出天底下那半边的地色，天边一道硬棱。开着空气透视（renderer.haze）时，站在云上往下望、
 * 走到头还没碰到东西的，一律补成那个方向的空气；山在云层走到头以外的，沉在云面底下的那截也补上
 */
const BRIM = /* wgsl */ `
fn brimmed(light: vec3f, left: f32, eye: vec3f, dir: vec3f, end: f32) -> vec4f {
  let through = mix(1.0, left, sea.tint.w);
  let c = light * sea.tint.w;
  let level = select(0.5 * (sea.slab.x + sea.slab.y), sea.deck.y, sea.deck.y < sea.slab.y);
  if (frame.haze.x <= 0.0 || eye.y <= level) { return vec4f(c, through); }
  let t = (eye.y - level) / max(-dir.y, 1e-5);
  let k = select(smoothstep(0.075, -0.002, dir.y), step(t, end), end < 1e8) * smoothstep(sea.reach.y * 0.7, sea.reach.y * 0.95, t) * sea.tint.w * frame.haze.x;
  return vec4f(c + hazeAir(dir) * (through * k), through * (1.0 - k));
}`;

/** 光从哪边来、步子怎么越走越大 */
const SETUP = /* wgsl */ `  let L = frame.lightDir.xyz;
  // 远处融进去的颜色：雾，开着空气透视时是那个方向的天边
  let hazy = frame.haze.x > 0.0 && frame.lightInfo.y > 0.5;
  var air = frame.fogColor.rgb;
  if (hazy) { air = hazeAir(dir); }
  let c = dot(dir, L);
  // 朝着光看，云边一圈亮；背着光也不全黑
  let phase = mix(hg(c, 0.72), hg(c, -0.18), 0.45) * 2.4 + 0.42;
  let thick = sea.slab.y - sea.slab.x;
  let steps = sea.reach.z;
  // 步子越走越大：近处细（飞在云里时），远处粗
  // 头一步定得细，再解出每步大几成，正好走到头：不然远处的云走不到，天边齐齐断掉一截
  let first = min(min(thick * 0.035, 9.0 + t0 * 0.012), span / steps);
  let ratio = span / first;
  var grow = 1.12;
  for (var i = 0; i < 7; i++) { grow = pow(ratio * (grow - 1.0) + 1.0, 1.0 / steps); }
  grow = max(grow, 1.0001);
`;
/** 云里的一点 p（密度 d、离镜头 t）是什么颜色：算出 col */
const SHADE = /* wgsl */ `      let h = saturate((p.y - sea.slab.x) / thick);
      // 朝光走四步，越走越远
      var shade = 0.0;
      var s = thick * 0.09;
      var at = s * 0.6;
      for (var j = 0; j < 4; j++) {
        shade += cloudAt(p + L * at, 0.0) * s;
        s *= 1.7;
        at += s;
      }
      let od = shade * sea.slab.w;
      // 多次散射的近似：一份直直透过来的、一份散开了的
      var sun = exp(-od) * 0.75 + exp(-od * 0.22) * 0.32;
      // 山挡住的地方云也在影子里
      let sp = shadowPick(p, vec3f(0.0), 1);
      if (sp.layer >= 0 && frame.ambientGround.w > 0.5) { 
        // 最远那张影子图的边上慢慢淡掉，不然云面上看得见一条直线
        let rim = min(min(sp.uv.x, 1.0 - sp.uv.x), min(sp.uv.y, 1.0 - sp.uv.y));
        let hold = select(1.0, smoothstep(0.0, 0.16, rim), sp.layer + 1 >= i32(frame.cascadeInfo.x));
        sun *= mix(1.0, textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv, sp.layer, sp.depth), 0.8 * hold);
      }
      let edge = 1.0 - exp(-d * 7.0) * 0.45;
      // 头顶上压着多少云：缝里、背面天光也进不来
      var open = 1.0;
      if (sea.reach.w > 0.0) {
        let above = cloudAt(p + vec3f(0.0, thick * 0.05, 0.0), 0.0) + 1.6 * cloudAt(p + vec3f(0.0, thick * 0.15, 0.0), 0.0);
        open = 0.3 + 0.7 * exp(-above * sea.slab.w * thick * 0.075);
      }
      let amb = mix(frame.ambientGround.rgb * 0.8 + frame.ambientSky.rgb * 0.25, frame.ambientSky.rgb * 1.25, 0.25 + 0.75 * h);
      let lit = sea.tint.rgb * (frame.lightColor.rgb * (sun * phase * edge * 0.6) + amb * (0.42 + 0.42 * h) * open);
      let far = smoothstep(sea.reach.x, sea.reach.y, t);
      var col = mix(lit, air, far * select(0.92, 1.0, hazy));
      if (hazy) { let hk = hazeKeep(p); col = col * hk + air * (vec3f(1.0) - hk); }
`;

const MARCH_WGSL = /* wgsl */ `${COMMON}${FIELD}${HAZE}${BRIM}
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let inv = textureSampleLevel(gbufTex, noiseSampler, in.uv, 0.0).b;
  let ray = (frame.invView * vec4f((in.uv.x * 2.0 - 1.0) / frame.proj[0][0], (1.0 - in.uv.y * 2.0) / frame.proj[1][1], -1.0, 0.0)).xyz;
  let len = length(ray);
  let dir = ray / len;
  let eye = frame.cameraPos.xyz;
  let end = select(1e9, len / max(inv, 1e-9), inv > 0.0);
  // 夹在两个高度之间的那一截
  var t0 = 0.0;
  var t1 = sea.reach.y;
  if (abs(dir.y) > 1e-4) {
    let a = (sea.slab.x - eye.y) / dir.y;
    let b = (sea.slab.y - eye.y) / dir.y;
    t0 = max(t0, min(a, b));
    t1 = min(t1, max(a, b));
  } else if (eye.y < sea.slab.x || eye.y > sea.slab.y) { return brimmed(vec3f(0.0), 1.0, eye, dir, end); }
  // 步子怎么分只看云层本身：跟着后头的山变，山的边上就会露出竖直的断口
  let span = max(t1 - t0, 1.0);
  if (inv > 0.0) { t1 = min(t1, len / inv); }
  if (t1 <= t0) { return brimmed(vec3f(0.0), 1.0, eye, dir, end); }

${SETUP}  // 抖动按这一步的大小算：只抖头一步（九米），远处上百米的步子就会在云面上露出一圈圈轮廓
  var t = t0 + first * (pow(grow, ign(in.pos.xy)) - 1.0) / (grow - 1.0);
  var before = t0;
  var inside = false;
  var light = vec3f(0.0);
  var through = 1.0;
  var depthSum = 0.0;
  var weight = 0.0;
  for (var i = 0; i < i32(steps * 1.4); i++) {
    if (t >= t1 || through < 0.015) { break; }
    let near = 1.0 - smoothstep(900.0, 3200.0, t);
    // 尽头：先一片片稀下去，再没有
    let thin = 1.0 - sea.under.y * smoothstep(0.6, 1.0, t / sea.reach.y);
    var d = cloudAt(eye + dir * t, near) * thin * thin * thin * thin;
    let wide = first + (t - t0) * (grow - 1.0);
    if (d > 0.0 && !inside) {
      // 刚撞进来：二分找准云面在哪儿
      var lo = before;
      for (var j = 0; j < 4; j++) {
        let m = (lo + t) * 0.5;
        let e = cloudAt(eye + dir * m, near);
        if (e > 0.0) { t = m; d = e; } else { lo = m; }
      }
    }
    inside = d > 0.0;
    // 云里一步小一点：光怎么暗下去的才走得准
    let stepLen = select(wide, min(wide, 12.0 + t * 0.012), inside);
    let p = eye + dir * t;
    if (inside) {
${SHADE}      let keep = exp(-d * sea.slab.w * min(stepLen, t1 - t));
      let a = through * (1.0 - keep);
      light += col * a;
      depthSum += t * a;
      weight += a;
      through *= keep;
    }
    before = t;
    t += stepLen;
  }
  // 走到头还没融完的，天边补一层
  return brimmed(light, through, eye, dir, end);
}`;

/** 半分辨率的一格看整幅里的哪一个像素的深浅：只认一个，不取平均——栏杆和后头的云一平均，两边都对不上。隔行错开，细东西总有一格认得它 */
const PIXEL = /* wgsl */ `
fn depthOf(c: vec2i, size: vec2f) -> f32 {
  let full = vec2f(textureDimensions(gbufTex));
  let at = vec2i(vec2f(c) * full / size) + vec2i((c.x + c.y) & 1, c.y & 1);
  return textureLoad(gbufTex, min(at, vec2i(full) - 1), 0).b;
}`;

/** 有局部的云时走的一遍：两样云沿同一条视线从近到远一起走，谁在前谁先挡 */
const MARCH_BANKS_WGSL = /* wgsl */ `${COMMON}${FIELD}${FOG}${HAZE}${BRIM}${BANK_WGSL}${PIXEL}
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let half = max(vec2f(1.0), floor(vec2f(textureDimensions(gbufTex)) * 0.5));
  let inv = depthOf(vec2i(in.pos.xy), half);
  let ray = (frame.invView * vec4f((in.uv.x * 2.0 - 1.0) / frame.proj[0][0], (1.0 - in.uv.y * 2.0) / frame.proj[1][1], -1.0, 0.0)).xyz;
  let len = length(ray);
  let dir = ray / len;
  let eye = frame.cameraPos.xyz;
  let end = select(1e9, len / max(inv, 1e-9), inv > 0.0);
  // 云海的那一截
  var t0 = 0.0;
  var t1 = sea.reach.y;
  if (abs(dir.y) > 1e-4) {
    let a = (sea.slab.x - eye.y) / dir.y;
    let b = (sea.slab.y - eye.y) / dir.y;
    t0 = max(t0, min(a, b));
    t1 = min(t1, max(a, b));
  } else if (eye.y < sea.slab.x || eye.y > sea.slab.y) { t1 = 0.0; }
  let span = max(t1 - t0, 1.0);
  t1 = min(t1, end);
  // 局部的云的那一截：和它的方盒子求交
  let slope = 1.0 / select(dir, vec3f(1e-6), abs(dir) < vec3f(1e-6));
  let ca = (vec3f(banks.box.x, banks.span.x, banks.box.y) - eye) * slope;
  let cb = (vec3f(banks.box.x + 1.0 / banks.box.z, banks.span.y, banks.box.y + 1.0 / banks.box.w) - eye) * slope;
  let lo3 = min(ca, cb);
  let hi3 = max(ca, cb);
  let b0 = max(max(lo3.x, lo3.y), max(lo3.z, 0.0));
  let b1 = min(min(hi3.x, hi3.y), min(hi3.z, min(end, sea.reach.y)));
  let some = b1 > b0;
  let deep = t1 > t0;
  if (!some && !deep) { return brimmed(vec3f(0.0), 1.0, eye, dir, end); }

${SETUP}  let jitter = ign(in.pos.xy);
  let ts = t0 + first * (pow(grow, jitter) - 1.0) / (grow - 1.0);
  // 局部云的步子只看离镜头多远：走近了、走进去都接得上
  let fine0 = banks.look.z * 0.012;
  let up = abs(dir.y) + 0.45;
  var t = 0.0;
  var before = 0.0;
  var inside = false;
  var left = false;
  var light = vec3f(0.0);
  var through = 1.0;
  for (var i = 0; i < i32(steps * 1.4 + banks.look.w); i++) {
    if (through < 0.015) { break; }
    var sea1 = deep && t >= t0 && t < t1;
    var bank1 = some && t >= b0 && t < b1;
    if (!sea1 && !bank1) {
      // 两截都不在：跳到下一截的开头
      var next = 1e9;
      if (deep && t < t0) { next = ts; }
      if (some && t < b0) { next = min(next, b0 + (fine0 + b0 * 0.013) * jitter); }
      if (next > 1e8) { break; }
      t = next;
      before = max(min(t0, t), 0.0);
      inside = false;
      sea1 = deep && t >= t0 && t < t1;
      bank1 = some && t >= b0 && t < b1;
      if (!sea1 && !bank1) { t += 1e-3; continue; }
    }
    // 从局部的云里出来还在云海里：步子忽然变大，起点要重新抖一次，不然露出一圈圈
    if (sea1 && !bank1 && left) { t += (first + (t - t0) * (grow - 1.0)) * jitter; left = false; if (t >= t1) { continue; } }
    let near = 1.0 - smoothstep(900.0, 3200.0, t);
    var p = eye + dir * t;
    var d = 0.0;
    var stepLen = 1e9;
    if (sea1) {
      let thin = 1.0 - sea.under.y * smoothstep(0.6, 1.0, t / sea.reach.y);
      let fray = thin * thin * thin * thin;
      d = cloudAt(p, near) * fray;
      if (d > 0.0 && !inside && !bank1) {
        var lo = before;
        for (var j = 0; j < 4; j++) {
          let m = (lo + t) * 0.5;
          let e = cloudAt(eye + dir * m, near);
          if (e > 0.0) { t = m; d = e; } else { lo = m; }
        }
        p = eye + dir * t;
      }
      inside = d > 0.0;
      let wide = first + (t - t0) * (grow - 1.0);
      stepLen = select(wide, min(wide, 12.0 + t * 0.012), inside);
      if (some && t < b0) { stepLen = min(stepLen, b0 - t + 0.01); }
    }
    var db = 0.0;
    var fine2 = 0.0;
    var here = vec4f(0.0);
    if (bank1) {
      left = true;
      here = bankHere(p.xz);
      fine2 = 1.0 - 0.6 * smoothstep(120.0, 420.0, t) + 1.0 - smoothstep(18.0, 55.0, t);
      db = bankAt(p, here, fine2) * mix(0.06, 1.0, smoothstep(0.0, banks.look.y, t));
      let fine = fine0 + t * 0.013;
      // 在云顶上头：顶是缓缓起伏的，离它多高就能放心走多远
      var go = select(fine, max(fine, (p.y - here.y) / up), p.y > here.y);
      if (here.z <= 0.004) { go = max(go, 3.0); }
      stepLen = min(stepLen, go);
    }
    if (d > 0.0 || db > 0.0) {
      var sum = vec3f(0.0);
      let ea = d * sea.slab.w;
      let eb = db * banks.span.w;
      if (d > 0.0) {
${SHADE}        sum += col * ea;
      }
      if (db > 0.0) {
        // 和上面同一套光，尺子换成云包的大小
        let size = banks.look.z;
        let h = saturate((p.y - here.x) / max(here.y - here.x, 0.5));
        var shade = 0.0;
        var s = size * 0.05;
        var at = s * 0.6;
        for (var j = 0; j < 3; j++) {
          let q = p + L * at;
          shade += bankAt(q, bankHere(q.xz), 0.0) * s;
          s *= 2.1;
          at += s;
        }
        let od = shade * banks.span.w;
        var sun = exp(-od) * 0.75 + exp(-od * 0.22) * 0.32;
        // 云里的光是散的：影子在一两米之内抖开取，树叶的缝才不会在云上印成一道道
        if (banks.more.x > 0.0 && frame.ambientGround.w > 0.5) {
          var open3 = 0.0;
          for (var j = 0; j < 3; j++) {
            let turn = (jitter + f32(j) + f32(i) * 0.618) * 2.0944;
            let sp = shadowPick(p + vec3f(cos(turn), 0.0, sin(turn)) * size * 0.05, vec3f(0.0), 1);
            if (sp.layer >= 0) { open3 += textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv, sp.layer, sp.depth); } else { open3 += 1.0; }
          }
          sun *= mix(1.0, open3 / 3.0, banks.more.x);
        }
        let edge = 1.0 - exp(-db * 5.0) * 0.4;
        let above = 1.5 * bankAt(p + vec3f(0.0, size * 0.04, 0.0), here, fine2) + 2.0 * bankAt(p + vec3f(0.0, size * 0.15, 0.0), here, 0.0);
        let open = 0.3 + 0.7 * exp(-above * banks.span.w * size * 0.08);
        let amb = mix(frame.ambientGround.rgb * 0.8 + frame.ambientSky.rgb * 0.25, frame.ambientSky.rgb * 1.25, 0.25 + 0.75 * h);
        let lit = banks.tint.rgb * (frame.lightColor.rgb * (sun * phase * edge * 0.6) + amb * mix(vec3f(0.2, 0.235, 0.285), vec3f(0.96), smoothstep(0.1, 1.0, h)) * open);
        sum += mix(lit, frame.fogColor.rgb, fogAmount(p)) * eb;
      }
      let keep = exp(-(ea + eb) * min(stepLen, max(max(t1, b1) - t, 0.0)));
      light += sum / (ea + eb) * through * (1.0 - keep);
      through *= keep;
    }
    before = t;
    t += stepLen;
  }
  return brimmed(light, through, eye, dir, end);
}`;

const BLEND_WGSL = /* wgsl */ `${COMMON}
@group(1) @binding(4) var cloudTex: texture_2d<f32>;
/** 半分辨率 → 整幅：周围几个里挑和自己深浅一样的（山的边上不镶一圈白） */
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(cloudTex));
  let own = textureSampleLevel(gbufTex, noiseSampler, in.uv, 0.0).b;
  let g = in.uv * size - 0.5;
  let b = floor(g);
  var sum = vec4f(0.0);
  var w = 0.0;
  for (var y = -1; y <= 2; y++) { for (var x = -1; x <= 2; x++) {
    let c = b + vec2f(f32(x), f32(y));
    let uv = (c + 0.5) / size;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { continue; }
    let d = textureSampleLevel(gbufTex, noiseSampler, uv, 0.0).b;
    let f = c - g;
    // 1/深度 差多少（相对）
    let rel = abs(d - own) / max(max(d, own), 1e-5);
    let k = exp(-dot(f, f) * 0.55) / (0.02 + rel);
    sum += textureLoad(cloudTex, vec2i(c), 0) * k;
    w += k;
  } }
  return sum / max(w, 1e-6);
}`;
/** 有局部的云时：同样的叠法，深浅认单个像素 */
const BLEND_BANKS_WGSL = /* wgsl */ `${COMMON}${PIXEL}
@group(1) @binding(4) var cloudTex: texture_2d<f32>;
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(cloudTex));
  let full = vec2f(textureDimensions(gbufTex));
  let at = vec2i(min(in.uv * full, full - 1.0));
  let last = vec2i(full) - 1;
  var own = textureLoad(gbufTex, at, 0).b;
  // 只有一个像素宽的细丝（草叶、枝梢）：多半是后头的东西，前头只沾了一点。照后头的算，不然云上留下一串黑点子
  let l = textureLoad(gbufTex, clamp(at - vec2i(1, 0), vec2i(0), last), 0).b;
  let r = textureLoad(gbufTex, clamp(at + vec2i(1, 0), vec2i(0), last), 0).b;
  let u = textureLoad(gbufTex, clamp(at - vec2i(0, 1), vec2i(0), last), 0).b;
  let o = textureLoad(gbufTex, clamp(at + vec2i(0, 1), vec2i(0), last), 0).b;
  let lr = max(l, r);
  let uo = max(u, o);
  if (own > lr * 1.2) { own = lr; } else if (own > uo * 1.2) { own = uo; }
  let g = in.uv * size - 0.5;
  let b = vec2i(floor(g));
  var sum = vec4f(0.0);
  var w = 0.0;
  for (var y = -1; y <= 2; y++) { for (var x = -1; x <= 2; x++) {
    let c = b + vec2i(x, y);
    if (c.x < 0 || c.y < 0 || c.x >= i32(size.x) || c.y >= i32(size.y)) { continue; }
    let d = depthOf(c, size);
    let f = vec2f(c) - g;
    let rel = abs(d - own) / max(max(d, own), 1e-5);
    let k = exp(-dot(f, f) * 0.3) / (0.02 + rel);
    sum += textureLoad(cloudTex, c, 0) * k;
    w += k;
  } }
  return sum / max(w, 1e-6);
}`;
export const CLOUD_SHADERS = { noise: NOISE_WGSL, march: MARCH_WGSL, blend: BLEND_WGSL, marchBanks: MARCH_BANKS_WGSL, blendBanks: BLEND_BANKS_WGSL };

export class CloudSeaGpu {
  private readonly uniform: GPUBuffer;
  private readonly data = new Float32Array(FLOATS);
  private readonly noise: GPUTexture;
  private readonly sampler: GPUSampler;
  private readonly marchLayout: GPUBindGroupLayout;
  private readonly blendLayout: GPUBindGroupLayout;
  /** 噪声在内存里的一份（抄回来之前是 null） */
  private texels: Uint16Array | null = null;
  private marchPipe: GPURenderPipeline | null = null;
  private blendPipe: GPURenderPipeline | null = null;
  private texture: GPUTexture | null = null;
  private source: GPUTextureView | null = null;
  private view: GPUTextureView | null = null;
  private marchGroup: GPUBindGroup | null = null;
  private blendGroup: GPUBindGroup | null = null;
  /** 局部的云：第一次用到才建 */
  private banks: { uniform: GPUBuffer; data: Float32Array; tex: GPUTexture; layout: GPUBindGroupLayout; march: GPURenderPipeline | null; blend: GPURenderPipeline | null; group: GPUBindGroup | null; ready: Promise<void> } | null = null;
  private bankMap: BankMap | null = null;
  private bankList: unknown = null;
  private bankKeep: unknown = null;
  /** 这一帧用的是哪条管线 */
  private withBanks = false;
  private readonly pipe: (label: string, code: string, layout: GPUBindGroupLayout, state: GPUColorTargetState) => Promise<GPURenderPipeline>;
  private readonly blendState: GPUColorTargetState;
  /** 管线编好没有（编好之前不画） */
  readonly ready: Promise<void>;

  constructor(private readonly device: GPUDevice, layouts: Layouts, target: GPUTextureFormat, compile: CompileQueue) {
    this.uniform = device.createBuffer({ label: 'clouds', size: FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.noise = device.createTexture({ label: 'cloud-noise', size: [NOISE_SIZE, NOISE_SIZE, NOISE_SIZE], dimension: '3d', format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    this.sampler = device.createSampler({ label: 'cloud', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat', magFilter: 'linear', minFilter: 'linear' });
    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ];
    this.marchLayout = device.createBindGroupLayout({ label: 'cloud-march', entries });
    this.blendLayout = device.createBindGroupLayout({ label: 'cloud-blend', entries: [...entries, { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } }] });
    const bake = device.createShaderModule({ label: 'cloud-noise', code: NOISE_WGSL });
    // 和别的管线排同一条队；编不成的说清是哪一条
    const queued = <T>(label: string, make: () => Promise<T>): Promise<T> =>
      compile.run(make).catch((e: unknown) => {
        throw new Error(`管线 ${label} 创建失败：${e instanceof Error ? e.message : String(e)}`);
      });
    const pipe = (label: string, code: string, layout: GPUBindGroupLayout, state: GPUColorTargetState): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({ label, code });
      return queued(label, () => device.createRenderPipelineAsync({
        label,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.frameMain, layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [state] },
        primitive: { topology: 'triangle-list' },
      }));
    };
    this.pipe = pipe;
    this.blendState = { format: target, blend: { color: { srcFactor: 'one', dstFactor: 'src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } };
    this.ready = Promise.all([
      queued('cloud-noise', () => device.createComputePipelineAsync({ label: 'cloud-noise', layout: 'auto', compute: { module: bake, entryPoint: 'cs' } })).then((p) => {
        const encoder = device.createCommandEncoder({ label: 'cloud-noise' }), pass = encoder.beginComputePass();
        pass.setPipeline(p);
        pass.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: this.noise.createView() }] }));
        const n = NOISE_SIZE / 4;
        pass.dispatchWorkgroups(n, n, n);
        pass.end();
        // 抄一份回来：玩法要问"这儿是不是云里"
        const n4 = NOISE_SIZE * 8, back = device.createBuffer({ label: 'cloud-noise', size: n4 * NOISE_SIZE * NOISE_SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        encoder.copyTextureToBuffer({ texture: this.noise }, { buffer: back, bytesPerRow: n4, rowsPerImage: NOISE_SIZE }, [NOISE_SIZE, NOISE_SIZE, NOISE_SIZE]);
        device.queue.submit([encoder.finish()]);
        void back.mapAsync(GPUMapMode.READ).then(() => {
          this.texels = new Uint16Array(back.getMappedRange().slice(0));
          back.destroy();
        }, () => undefined);
      }),
      pipe('cloud-march', MARCH_WGSL, this.marchLayout, { format: CLOUD_FORMAT }),
      pipe('cloud-blend', BLEND_WGSL, this.blendLayout, this.blendState),
    ]).then(([, march, blend]) => {
      this.marchPipe = march;
      this.blendPipe = blend;
    });
  }

  /** 这一点有多浓 0..1（和画出来的一样，不算撕边和划开的沟）；噪声还没抄回来时是 0 */
  density(s: Readonly<CloudSea>, time: number, x: number, y: number, z: number): number {
    const texels = this.texels;
    if (!texels) return 0;
    const d = cloudDensity(texels, NOISE_SIZE, s, time, x, y, z), m = s.banks ? this.mapOf(s.banks) : null;
    return m ? Math.max(d, bankDensity((u, v, w, out) => pick(texels, NOISE_SIZE, u, v, w, out), s.banks!, m, time, x, y, z)) : d;
  }

  /** 局部的云摊成的图：换了数组才重画 */
  private mapOf(b: Readonly<CloudBanks>): BankMap | null {
    if (b.list !== this.bankList || b.keepOut !== this.bankKeep) {
      this.bankList = b.list;
      this.bankKeep = b.keepOut;
      this.bankMap = bakeCloudBanks(b.list, b.keepOut);
      if (this.banks) this.upload();
    }
    return this.bankMap;
  }
  private upload(): void {
    const m = this.bankMap;
    if (!m) return;
    this.device.queue.writeTexture({ texture: this.banks!.tex }, Uint16Array.from(m.data, toHalf), { bytesPerRow: BANK_MAP * 8 }, [BANK_MAP, BANK_MAP]);
  }
  /** 局部云的管线、贴图。画之前可以先调，等 ready（没建过就现建） */
  needBanks(b: Readonly<CloudBanks>): Promise<void> {
    if (this.banks) return this.banks.ready;
    const { device } = this, F = GPUShaderStage.FRAGMENT, layout = device.createBindGroupLayout({
      label: 'cloud-banks',
      entries: [
        { binding: 0, visibility: F, buffer: { type: 'uniform' } },
        { binding: 1, visibility: F, texture: { sampleType: 'float' } },
        { binding: 2, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 3, visibility: F, sampler: { type: 'filtering' } },
        { binding: 4, visibility: F, buffer: { type: 'uniform' } },
        { binding: 5, visibility: F, texture: { sampleType: 'float' } },
      ],
    });
    const made = (this.banks = {
      layout, march: null as GPURenderPipeline | null, blend: null as GPURenderPipeline | null, group: null as GPUBindGroup | null, data: new Float32Array(BANK_FLOATS), ready: Promise.resolve(),
      uniform: device.createBuffer({ label: 'cloud-banks', size: BANK_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      tex: device.createTexture({ label: 'cloud-banks', size: [BANK_MAP, BANK_MAP], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }),
    });
    this.mapOf(b);
    this.upload();
    return (made.ready = Promise.all([
      this.pipe('cloud-march-banks', MARCH_BANKS_WGSL, layout, { format: CLOUD_FORMAT }),
      this.pipe('cloud-blend-banks', BLEND_BANKS_WGSL, this.blendLayout, this.blendState),
    ]).then(([march, blend]) => {
      made.march = march;
      made.blend = blend;
    }));
  }

  /** 走光线的那一遍。返回 false = 还没编好 */
  march(encoder: GPUCommandEncoder, s: Readonly<CloudSea>, time: number, frameGroup: GPUBindGroup, gbuf: GPUTextureView, width: number, height: number, timestampWrites?: GPURenderPassTimestampWrites): boolean {
    if (!this.marchPipe || !this.blendPipe) return false;
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    if (!this.texture || this.texture.width !== w || this.texture.height !== h || this.source !== gbuf) {
      this.texture?.destroy();
      this.texture = this.device.createTexture({ label: 'clouds', size: [w, h], format: CLOUD_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      this.view = this.texture.createView();
      this.source = gbuf;
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: gbuf },
        { binding: 2, resource: this.noise.createView() },
        { binding: 3, resource: this.sampler },
      ];
      this.marchGroup = this.device.createBindGroup({ label: 'cloud-march', layout: this.marchLayout, entries });
      this.blendGroup = this.device.createBindGroup({ label: 'cloud-blend', layout: this.blendLayout, entries: [...entries, { binding: 4, resource: this.view }] });
      if (this.banks) this.banks.group = null;
    }
    // 局部的云：有、而且编好了，才换那条管线
    this.withBanks = false;
    const b = s.banks;
    if (b && b.list.length > 0) void this.needBanks(b);
    const on = this.banks, map = b && b.amount > 0 ? this.mapOf(b) : null;
    if (b && on?.march && on.blend && map) {
      this.withBanks = true;
      this.device.queue.writeBuffer(on.uniform, 0, packCloudBanks(b, map, time, on.data) as Float32Array<ArrayBuffer>);
      on.group ??= this.device.createBindGroup({
        label: 'cloud-banks', layout: on.layout,
        entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: gbuf }, { binding: 2, resource: this.noise.createView() }, { binding: 3, resource: this.sampler }, { binding: 4, resource: { buffer: on.uniform } }, { binding: 5, resource: on.tex.createView() }],
      });
    }
    this.device.queue.writeBuffer(this.uniform, 0, packCloudSea(s, time, this.data) as Float32Array<ArrayBuffer>);
    const pass = encoder.beginRenderPass({ label: 'clouds', colorAttachments: [{ view: this.view!, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }], ...(timestampWrites ? { timestampWrites } : {}) });
    pass.setBindGroup(0, frameGroup);
    pass.setBindGroup(1, this.withBanks ? on!.group! : this.marchGroup!);
    pass.setPipeline(this.withBanks ? on!.march! : this.marchPipe);
    pass.draw(3);
    pass.end();
    return true;
  }

  /** 在合成遍里叠上去（帧的绑定组已经设好） */
  blend(pass: GPURenderPassEncoder): void {
    pass.setPipeline(this.withBanks ? this.banks!.blend! : this.blendPipe!);
    pass.setBindGroup(1, this.blendGroup!);
    pass.draw(3);
  }

  destroy(): void {
    this.uniform.destroy();
    this.noise.destroy();
    this.texture?.destroy();
    this.banks?.uniform.destroy();
    this.banks?.tex.destroy();
  }
}
