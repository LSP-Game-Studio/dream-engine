// 局部的云：在云海那一层之外，另外摆几团、几条有厚度的云（拍上台地的浪头、挂在崖边的一溜、绕着山腰的一圈），能走近、能走进去、能从上头飞过。
// 做法：把"哪儿有云、从多高到多高、多浓、多碎"先摊成一张俯视的小图（bakeCloudBanks），着色器里走到哪儿取一次——摆多少团花费都一样；
// 形状还是由云海那份三维噪声雕出来，光也是同一套，和云海在同一遍里从近到远一起走（cloudsea.ts）。
// 缺省没有（CloudSea.banks = null）：那时用的还是原来那条管线，一条指令都不多。

/** 一团云，或沿折线的一条云堤 */
export interface CloudBank {
  /** 中线 [x, z]：一个点 = 一团，几个点 = 沿着折线的一条 */
  path: readonly (readonly [number, number])[];
  /** 中线两边各多宽（米）；边上的一段慢慢稀下去 */
  radius: number;
  /** 底和顶（世界高度，米）。相邻的几团之间高度慢慢过渡，不是一个个叠着的球 */
  bottom: number;
  top: number;
  /** 多浓 0..1：1 = 实的，0.4 以下就破成一片片、看得见底下 */
  density: number;
  /** 边上撕碎多少 0..1 */
  ragged: number;
  /** 从中线到边，外头几成是稀下去的那一段（缺省 0.6） */
  feather?: number;
}
export interface CloudBanks {
  /** 有哪些。改了内容要换一个新数组：图只在换了数组时重画 */
  list: readonly CloudBank[];
  /** 不许有云的方块 [当中 x、z, 半长 x、z, 转多少（弧度）, 往外几米才是满的]：屋里、廊子里 */
  keepOut: readonly (readonly [number, number, number, number, number, number])[];
  /** 一个云包多大（米） */
  size: number;
  /** 多不透明（每米挡掉几成） */
  extinction: number;
  /** 往哪飘、多快（世界 x、y、z，米 / 秒）：云包顺着它在摆好的范围里翻滚，范围本身不动 */
  wind: [number, number, number];
  /** 云自己的颜色（线性），乘在光上 */
  color: [number, number, number];
  /** 总的浓淡 0..1（天气、昼夜），0 = 这一帧不走 */
  amount: number;
  /** 云顶整体抬高多少米（负 = 低垂） */
  rise: number;
  /** 离镜头这么近（米）的一段稀下来：走进云里还看得见脚下 */
  near: number;
  /** 让开的一块 [x, y, z, 半径]：人站着的地方；半径 0 = 没有 */
  hollow: [number, number, number, number];
  /** 房子、山、树落在云上的影子有多重 0..1：阴天没有一道道的影子，收小 */
  shadow: number;
  /** 沿视线最多多走几步 */
  steps: number;
}
export const defaultCloudBanks = (): CloudBanks => ({
  list: [], keepOut: [], size: 26, extinction: 0.35, wind: [0.8, 0.12, 0.3], color: [1, 1, 1], amount: 1, rise: 0, near: 9, hollow: [0, 0, 0, 0], shadow: 0.85, steps: 90,
});

/** 图一边几格 */
export const BANK_MAP = 256;
/** 摊好的图：每格四个数 = 底、顶（都减去 ref）、多浓、多碎 */
export interface BankMap {
  /** 盖住的范围：西北角 x、z，东西、南北各多长 */
  box: readonly [number, number, number, number];
  /** 云最低、最高到哪儿（不算 rise） */
  low: number;
  high: number;
  /** 高度的零点：半精度的数离零越近越准，取云顶的平均 */
  ref: number;
  data: Float32Array;
}

const clamp = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** 到中线多远，平方 */
const away = (x: number, z: number, path: CloudBank['path']): number => {
  let best = Infinity;
  for (let i = path.length > 1 ? 1 : 0; i < path.length; i++) {
    const a = path[i > 0 ? i - 1 : 0]!, b = path[i]!, dx = b[0] - a[0], dz = b[1] - a[1], px = x - a[0], pz = z - a[1], k = clamp((px * dx + pz * dz) / Math.max(dx * dx + dz * dz, 1e-6));
    best = Math.min(best, (px - dx * k) ** 2 + (pz - dz * k) ** 2);
  }
  return best;
};

export function bakeCloudBanks(list: readonly CloudBank[], keepOut: CloudBanks['keepOut'] = [], n = BANK_MAP): BankMap | null {
  const on = list.filter((q) => q.path.length > 0 && q.radius > 0 && q.density > 0 && q.top > q.bottom);
  if (on.length === 0) return null;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, low = Infinity, high = -Infinity, ref = 0;
  for (const q of on) {
    for (const [x, z] of q.path) { x0 = Math.min(x0, x - q.radius); x1 = Math.max(x1, x + q.radius); z0 = Math.min(z0, z - q.radius); z1 = Math.max(z1, z + q.radius); }
    low = Math.min(low, q.bottom);
    high = Math.max(high, q.top);
    ref += q.top / on.length;
  }
  // 四周留一格空的：取到边上一定是 0
  const mx = (x1 - x0) / (n - 4), mz = (z1 - z0) / (n - 4);
  x0 -= mx * 2; z0 -= mz * 2;
  const wide = mx * n, deep = mz * n, cell = Math.max(mx, mz), data = new Float32Array(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = x0 + (i + 0.5) * mx, z = z0 + (j + 0.5) * mz, o = (j * n + i) * 4;
    let open = 1, w = 0, bottom = 0, top = 0, ragged = 0;
    for (const q of on) {
      const d2 = away(x, z, q.path), far = d2 / (q.radius * q.radius), k = far >= 1 ? 0 : q.density * (1 - smooth(q.radius * (1 - (q.feather ?? 0.6)), q.radius, Math.sqrt(d2)));
      open *= 1 - clamp(k);
      // 没有云的地方也要有个说得过去的高度：不然两格之间一插值，云边上就翘起来或者塌下去
      const share = k + 1e-3 / (1 + far * far);
      w += share; bottom += share * q.bottom; top += share * q.top; ragged += share * clamp(q.ragged);
    }
    let amount = 1 - open;
    for (const [cx, cz, hx, hz, yaw, soft] of keepOut) {
      const c = Math.cos(yaw), s = Math.sin(yaw), u = Math.abs((x - cx) * c - (z - cz) * s) - hx, v = Math.abs((x - cx) * s + (z - cz) * c) - hz;
      // 往外让出半格：线性插值不会把云带进墙里
      amount *= smooth(0, Math.max(soft, 0.01), (u > 0 && v > 0 ? Math.hypot(u, v) : Math.max(u, v)) - cell * 0.5);
    }
    if (i < 1 || j < 1 || i > n - 2 || j > n - 2) amount = 0;
    data[o] = bottom / w - ref; data[o + 1] = top / w - ref; data[o + 2] = amount; data[o + 3] = ragged / w;
  }
  return { box: [x0, z0, wide, deep], low, high, ref, data };
}

export const BANK_FLOATS = 28;
/** 噪声走了多远（占一遍的几成，绕着一遍转） */
const phase = (v: number, size: number, time: number): number => { const k = (v * time) / (4 * Math.max(1, size)); return k - Math.floor(k); };
/** 设置 → uniform */
export function packCloudBanks(s: Readonly<CloudBanks>, m: Readonly<BankMap>, time: number, out: Float32Array): Float32Array {
  out.set([m.box[0], m.box[1], 1 / m.box[2], 1 / m.box[3]], 0);
  out.set([m.low, m.high + Math.max(0, s.rise), 1 / (4 * Math.max(1, s.size)), Math.max(0, s.extinction)], 4);
  out.set([phase(s.wind[0], s.size, time), phase(s.wind[1], s.size, time), phase(s.wind[2], s.size, time), m.ref], 8);
  out.set([s.color[0], s.color[1], s.color[2], clamp(s.amount)], 12);
  out.set([s.rise, Math.max(0.01, s.near), Math.max(1, s.size), Math.max(8, Math.min(200, Math.round(s.steps)))], 16);
  out.set(s.hollow, 20);
  out.set([clamp(s.shadow), 0, 0, 0], 24);
  return out;
}

type Pick = (u: number, v: number, w: number, out: number[]) => void;
const SHAPE = [0, 0, 0, 0], AT = [0, 0, 0, 0];
/** 着色器里 bankAt(p, …, 0) 的同一个算法：改了那边要改这边。pick = 取云海那份噪声 */
export function bankDensity(pick: Pick, s: Readonly<CloudBanks>, m: Readonly<BankMap>, time: number, x: number, y: number, z: number, n = BANK_MAP): number {
  if (s.amount <= 0 || y <= m.low || y >= m.high + Math.max(0, s.rise)) return 0;
  const u = ((x - m.box[0]) / m.box[2]) * n - 0.5, v = ((z - m.box[1]) / m.box[3]) * n - 0.5, i = Math.floor(u), j = Math.floor(v);
  if (i < 0 || j < 0 || i > n - 2 || j > n - 2) return 0;
  for (let c = 0; c < 4; c++) {
    const o = (j * n + i) * 4 + c, a = m.data[o]! + (m.data[o + 4]! - m.data[o]!) * (u - i), b = m.data[o + n * 4]! + (m.data[o + n * 4 + 4]! - m.data[o + n * 4]!) * (u - i);
    AT[c] = a + (b - a) * (v - j);
  }
  const amount = AT[2]! * clamp(s.amount), low = AT[0]! + m.ref, top = AT[1]! + m.ref + s.rise, tall = Math.max(top - low, 0.5);
  if (amount <= 0.004 || y <= low || y >= top) return 0;
  const k = 1 / (4 * Math.max(1, s.size));
  pick(x * k + phase(s.wind[0], s.size, time), y * 0.8 * k + phase(s.wind[1], s.size, time), z * k + phase(s.wind[2], s.size, time), SHAPE);
  const [nx, ny, nz, nw] = SHAPE as [number, number, number, number], lump = Math.min(tall * 0.58, Math.max(1, s.size) * 0.34);
  const under = top - lump * (1 - smooth(0.33, 0.62, ny * 0.45 + nz * 0.25 + nw * 0.3)) - y;
  const profile = smooth(0, lump * 0.45, under) * smooth(0, Math.min(tall * 0.4, Math.max(1, s.size) * 0.5), y - low);
  let d = (nx * 0.45 + ny * 0.55) * profile - (1 - amount) * 0.62;
  const r = s.hollow[3];
  if (r > 0) d *= smooth(0.35, 1, Math.hypot(x - s.hollow[0], (y - s.hollow[1]) * 0.7, z - s.hollow[2]) / r + (nw + ny - 1) * 0.45);
  return clamp(d * 3);
}

/** 着色器里取局部云的那几个函数。要先有 sea、noiseTex、noiseSampler、frame */
export const BANK_WGSL = /* wgsl */ `
struct Banks {
  box: vec4f,    // 西北角 x、z, 1 / 东西长, 1 / 南北长
  span: vec4f,   // 最低, 最高, 1 / 噪声一遍多长, 多不透明
  flow: vec4f,   // 噪声走了几成遍 x、y、z；高度的零点
  tint: vec4f,   // 颜色, 总的浓淡
  look: vec4f,   // 抬高几米, 镜头跟前多远一段稀下来, 云包多大, 最多多走几步
  hollow: vec4f, // 让开的一块：x、y、z, 半径
  more: vec4f,   // 别的东西落在云上的影子有多重
};
@group(1) @binding(4) var<uniform> banks: Banks;
@group(1) @binding(5) var bankTex: texture_2d<f32>;
/** 这一处的云：底、顶（世界高度）、多浓、多碎 */
fn bankHere(q: vec2f) -> vec4f {
  let m = textureSampleLevel(bankTex, noiseSampler, clamp((q - banks.box.xy) * banks.box.zw, vec2f(0.002), vec2f(0.998)), 0.0);
  return vec4f(m.x + banks.flow.w, m.y + banks.flow.w + banks.look.x, m.z * banks.tint.w, m.w);
}
/** 密度 0..1。m = 这一处的 bankHere；detail = 0 时不撕边（走影子用） */
fn bankAt(p: vec3f, m: vec4f, detail: f32) -> f32 {
  if (m.z <= 0.004 || p.y <= m.x || p.y >= m.y) { return 0.0; }
  let tall = max(m.y - m.x, 0.5);
  let q = p * vec3f(1.0, 0.8, 1.0) * banks.span.z + banks.flow.xyz;
  let n = textureSampleLevel(noiseTex, noiseSampler, q, 0.0);
  // 云包鼓起来多高按米算：薄的一层起伏小，厚的也不至于长成一根根柱子
  let lump = min(tall * 0.58, banks.look.z * 0.34);
  let under = m.y - lump * (1.0 - smoothstep(0.33, 0.62, n.y * 0.45 + n.z * 0.25 + n.w * 0.3)) - p.y;
  let profile = smoothstep(0.0, lump * 0.45, under) * smoothstep(0.0, min(tall * 0.4, banks.look.z * 0.5), p.y - m.x);
  var d = (n.x * 0.45 + n.y * 0.55) * profile - (1.0 - m.z) * 0.62;
  if (d <= 0.0) { return 0.0; }
  if (detail > 0.0) {
    let e = textureSampleLevel(noiseTex, noiseSampler, q * vec3f(4.0, 6.0, 4.0) + vec3f(0.0, -frame.cameraPos.w * 0.008, 0.0), 0.0);
    var bite = (1.0 - e.z * 0.7 - e.x * 0.3) * 0.62;
    // 跟前（detail > 1）再撕一层更碎的，拿上一层扭着走：丝丝缕缕，不是一团棉花
    if (detail > 1.0) {
      let w = textureSampleLevel(noiseTex, noiseSampler, q * 15.0 + e.xzy * 0.35 + vec3f(0.0, -frame.cameraPos.w * 0.02, 0.0), 0.0);
      bite += (0.5 - w.z * 0.6 - w.x * 0.4) * 0.85 * (detail - 1.0);
    }
    // 顶上、边上撕得多，肚子里不撕
    d -= bite * m.w * min(detail, 1.0) * (1.0 - 0.75 * smoothstep(0.0, lump, under));
    d *= parted(p);
  }
  // 让开的边跟着噪声走，不是一个正圆
  if (banks.hollow.w > 0.0) { d *= smoothstep(0.35, 1.0, length((p - banks.hollow.xyz) * vec3f(1.0, 0.7, 1.0)) / banks.hollow.w + (n.w + n.y - 1.0) * 0.45); }
  return saturate(d * 3.0);
}`;
