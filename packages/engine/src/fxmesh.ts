// 特效网格：半球（护体罩、气爆）、圆柱（光柱、火墙）、圆锥（吐息、剑气锥）、螺旋带（旋风）、月牙（斩波）、平环（震波）、整球。
// 着色 = 菲涅尔（边上亮、正对着透）× 滚动的纹（噪声或特效贴图）× 侵蚀，加色或预乘半透明，贴近场景处隐去（软深度）；
// 可以受光（尘墙、烟柱）。画在合成遍里：带子之后、粒子之前；不写深度，被场景挡住。
//
// 一次绘制画完同一种形状的全部实例；形状之间按 FX_MESH_SHAPES 的次序。这里不碰 GPU：形状的顶点、实例的打包都是纯数据，
// 时间走特效时钟，可在 Node 里测试。
//
// 形状的坐标（单位大小，scale 拉到米）：原点在底面中心，y 朝上，"前"是 +z（和角色的朝向一致，yaw = atan2(dx, dz)）。
//   sphere     半径 1，中心在原点            hemisphere 半径 1 的上半球，底在 y = 0
//   cylinder   半径 1、高 1 的侧壁            cone       尖在原点、朝 +y 张开，y = 1 处半径 1
//   helix      绕两圈半往上的一条带子，底小（半径 0.45）顶大（1）、高 1、带宽 0.3
//   crescent   水平的月牙：弧心朝 +z 张开 150°，外沿半径 1，中间最厚 0.42、两头收尖
//   ring       水平的平环，外径 1、内径 0.6
//   lune       上半球竖着切成五瓣里的一瓣：当中朝 +z、宽 72°，底在 y = 0、尖在顶上（分片亮、分片碎的大罩子）
// uv：u 沿一圈（或沿带子的长度）0–1，v 从底 / 内沿 0 到顶 / 外沿 1（球是从南极到北极）
import type { Vec3 } from '@dream/format';
import { FX_MESH_INSTANCE_FLOATS } from './fxshaders';

export const FX_MESH_SHAPES = ['sphere', 'hemisphere', 'cylinder', 'cone', 'helix', 'crescent', 'ring', 'lune'] as const;
export type FxMeshShape = (typeof FX_MESH_SHAPES)[number];

/** 一个顶点的浮点数个数：位置 3、法线 3、uv 2 */
export const FX_MESH_VERTEX_FLOATS = 8;

/** 一生里的曲线：等间隔的几个数，中间线性插值（[0, 1, 0] = 起、峰、落） */
export type FxCurve = readonly number[];

export interface FxMeshOptions {
  mesh: FxMeshShape;
  position: Vec3;
  /** 大小（米）：一个数 = 三轴一样；[x, y, z]。缺省 1 */
  scale?: number | Vec3;
  /** 寿命末了的大小；缺省不变 */
  scaleEnd?: number | Vec3;
  /** 大小从头到尾怎么走：'out'（缺省）先快后慢，'linear' 匀速，'in' 先慢后快 */
  ease?: 'out' | 'linear' | 'in';
  /** 朝向（弧度）：先绕前轴滚 roll，再低头 pitch，再转 yaw（0 = 朝 +z） */
  yaw?: number;
  pitch?: number;
  roll?: number;
  /** 自转（弧度/秒，绕自己的 y） */
  spin?: number;
  /** 平移速度（米/秒）：飞出去的斩波 */
  velocity?: Vec3;
  /** 线性 rgb，可以 > 1；lit > 0 时是底色 */
  color: Vec3;
  /** 寿命末了的颜色；缺省不变 */
  colorEnd?: Vec3;
  /** 纹最浓、边最亮处的颜色；缺省 = color */
  core?: Vec3;
  /** 不透明度的倍数，可以 > 1（纹本身是半透的，尘墙要厚就给 2） */
  opacity?: number;
  /** 1 加色（缺省），0 半透明（尘、烟、黑气） */
  additive?: number;
  /** 菲涅尔的指数：越大越只剩一圈边（护体罩 2–4）。缺省 0 = 不算，整面一样。负的反过来：当中浓、轮廓处化掉（光柱、雾柱） */
  fresnel?: number;
  /** 正对着看时还剩几成（0–1）。缺省 0.08 */
  fresnelMin?: number;
  /** 纹：u、v 方向各铺几遍。u 方向取整才接得上。缺省 [4, 2]；[0, 0] = 没有纹 */
  tile?: [number, number];
  /** 纹每秒往 u、v 方向滚几遍 */
  scroll?: [number, number];
  /** 纹用哪张特效贴图（renderer.fx.cell）；缺省 −1 = 噪声 */
  sprite?: number;
  /** 侵蚀 [开头, 末了]：0 = 纹都在，1 = 啃光。寿命里从头走到尾。缺省 [0, 0]；常驻的取第一个 */
  erode?: [number, number];
  /** 贴近场景多少米开始隐（软深度）。缺省 0.3 */
  soft?: number;
  /** 和场景相交的一圈提亮多少（罩子落地的那道亮线）。缺省 0 */
  contact?: number;
  /** 受光程度 0–1（和粒子的 lit 一样）。缺省 0 */
  lit?: number;
  /** 四条边各收住多宽 [u 头, u 尾, v 底, v 顶]（占 0–1 的几成）；缺省按形状（FX_MESH_EDGES） */
  edge?: [number, number, number, number];
  /** 秒；0 / 不写 = 常驻，直到 remove() / fadeOut() */
  life?: number;
  /** 淡入、淡出各占寿命的几成。缺省 0.08、0.5 */
  fadeIn?: number;
  fadeOut?: number;
  /** 直接给曲线（盖过上面的淡入淡出 / 大小 / 侵蚀）：不透明度的倍数、大小在 scale → scaleEnd 之间的位置、侵蚀的阈值 */
  curves?: { opacity?: FxCurve; scale?: FxCurve; erode?: FxCurve };
}

/** 各形状缺省收住的边：一圈的不收 u；柱、锥收两头；月牙四边都收 */
export const FX_MESH_EDGES: Readonly<Record<FxMeshShape, [number, number, number, number]>> = {
  sphere: [0, 0, 0, 0],
  hemisphere: [0, 0, 0, 0],
  cylinder: [0, 0, 0.02, 0.6],
  cone: [0, 0, 0.12, 0.45],
  helix: [0.12, 0.35, 0.35, 0.35],
  crescent: [0.25, 0.25, 0.75, 0.06],
  ring: [0, 0, 0.7, 0.12],
  lune: [0.02, 0.02, 0, 0],
};

export function sampleCurve(c: FxCurve, t: number): number {
  if (c.length === 0) return 1;
  const x = Math.min(1, Math.max(0, t)) * (c.length - 1);
  const i = Math.min(Math.floor(x), c.length - 1);
  const a = c[i]!;
  const b = c[Math.min(i + 1, c.length - 1)]!;
  return a + (b - a) * (x - i);
}

const vec = (v: number | Vec3): Vec3 => (typeof v === 'number' ? [v, v, v] : [v[0], v[1], v[2]]);

export class FxMesh {
  /** 随时可改 */
  readonly position: Vec3;
  scale: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  /** 不透明度的倍数 */
  opacity = 1;
  /** @internal */
  age = 0;
  /** @internal 从哪一刻起按 outFor 秒淡掉 */
  outAt = Infinity;
  /** @internal */
  outFor = 1;
  /** @internal */
  removed = false;
  /** @internal */
  constructor(/** @internal */ readonly o: Readonly<FxMeshOptions>, /** @internal */ readonly seed: number) {
    this.position = [o.position[0], o.position[1], o.position[2]];
    this.scale = vec(o.scale ?? 1);
    this.yaw = o.yaw ?? 0;
    this.pitch = o.pitch ?? 0;
    this.roll = o.roll ?? 0;
  }
  /** 从现在起 seconds 秒淡掉，然后自己没 */
  fadeOut(seconds = 0.3): void {
    this.outAt = Math.min(this.outAt, this.age);
    this.outFor = Math.max(seconds, 1e-3);
  }
  remove(): void {
    this.removed = true;
  }
}

/** 一段连着画的实例 */
export interface FxMeshBatch {
  shape: number;
  first: number;
  count: number;
}

export class FxMeshSystem {
  /** 同时最多几个：超了丢最旧的一次性的；一次性的都没有就只好丢最早加的常驻的，所以留宽些——藏着的（opacity 0）不打包、不上传，多占一格不费什么 */
  readonly max = 640;
  private live: FxMesh[] = [];
  private readonly data = new Float32Array(this.max * FX_MESH_INSTANCE_FLOATS);
  private readonly batches: FxMeshBatch[] = FX_MESH_SHAPES.map((_, shape) => ({ shape, first: 0, count: 0 }));
  private seedCounter = 1;

  get count(): number {
    return this.live.length;
  }

  add(o: FxMeshOptions): FxMesh {
    if (this.live.length >= this.max) {
      const i = this.live.findIndex((m) => (m.o.life ?? 0) > 0);
      this.live.splice(Math.max(i, 0), 1);
    }
    const m = new FxMesh(o, (this.seedCounter++ * 7.31) % 97);
    this.live.push(m);
    return m;
  }

  clear(): void {
    this.live.length = 0;
  }

  update(dt: number): void {
    const live = this.live;
    let w = 0;
    for (let i = 0; i < live.length; i++) {
      const m = live[i]!;
      m.age += dt;
      const v = m.o.velocity;
      if (v) {
        m.position[0] += v[0] * dt;
        m.position[1] += v[1] * dt;
        m.position[2] += v[2] * dt;
      }
      const life = m.o.life ?? 0;
      if (m.removed || (life > 0 && m.age >= life) || m.age >= m.outAt + m.outFor) continue;
      live[w++] = m;
    }
    live.length = w;
  }

  /** 打包：同一种形状的挨着（布局见 fxshaders.ts）。返回的数组、批次在下次 build 前有效 */
  build(): { data: Float32Array; count: number; batches: readonly FxMeshBatch[] } {
    let n = 0;
    for (const b of this.batches) {
      b.first = n;
      const name = FX_MESH_SHAPES[b.shape];
      for (const m of this.live) if (m.o.mesh === name && !m.removed && this.pack(m, n)) n++;
      b.count = n - b.first;
    }
    return { data: this.data, count: n, batches: this.batches };
  }

  private pack(m: FxMesh, index: number): boolean {
    const o = m.o;
    const life = o.life ?? 0;
    const t = life > 0 ? Math.min(1, m.age / life) : 0;
    const c = o.curves;
    let alpha = (o.opacity ?? 1) * m.opacity;
    if (c?.opacity) alpha *= sampleCurve(c.opacity, t);
    else if (life > 0) {
      const fi = o.fadeIn ?? 0.08;
      const fo = o.fadeOut ?? 0.5;
      if (fi > 0 && t < fi) alpha *= t / fi;
      if (fo > 0 && t > 1 - fo) alpha *= (1 - t) / fo;
    }
    if (m.age > m.outAt) alpha *= Math.max(0, 1 - (m.age - m.outAt) / m.outFor);
    if (!(alpha > 0)) return false;
    const e = c?.scale ? sampleCurve(c.scale, t) : o.ease === 'linear' ? t : o.ease === 'in' ? t * t : 1 - (1 - t) ** 3;
    const s = m.scale;
    const s1 = o.scaleEnd !== undefined && (life > 0 || c?.scale) ? vec(o.scaleEnd) : s;
    const sx = s[0] + (s1[0] - s[0]) * e, sy = s[1] + (s1[1] - s[1]) * e, sz = s[2] + (s1[2] - s[2]) * e;
    // Ry(yaw) · Rx(pitch) · Rz(roll) · Ry(自转)
    const cy = Math.cos(m.yaw), qy = Math.sin(m.yaw), cp = Math.cos(m.pitch), sp = Math.sin(m.pitch), cr = Math.cos(m.roll), sr = Math.sin(m.roll);
    const ax: Vec3 = [cy * cr + qy * sp * sr, cp * sr, -qy * cr + cy * sp * sr];
    const ay: Vec3 = [-cy * sr + qy * sp * cr, cp * cr, qy * sr + cy * sp * cr];
    const az: Vec3 = [qy * cp, -sp, cy * cp];
    const a = (o.spin ?? 0) * m.age;
    const ca = Math.cos(a), sa = Math.sin(a);
    const d = this.data;
    const q = index * FX_MESH_INSTANCE_FLOATS;
    for (let i = 0; i < 3; i++) {
      d[q + i] = (ax[i]! * ca - az[i]! * sa) * sx;
      d[q + 4 + i] = ay[i]! * sy;
      d[q + 8 + i] = (ax[i]! * sa + az[i]! * ca) * sz;
    }
    d[q + 3] = m.position[0];
    d[q + 7] = m.position[1];
    d[q + 11] = m.position[2];
    const end = o.colorEnd ?? o.color;
    const core = o.core ?? o.color;
    for (let i = 0; i < 3; i++) {
      d[q + 12 + i] = o.color[i]! + (end[i]! - o.color[i]!) * t;
      d[q + 16 + i] = core[i]!;
    }
    d[q + 15] = alpha;
    d[q + 19] = m.seed;
    d[q + 20] = o.fresnel ?? 0;
    d[q + 21] = o.fresnelMin ?? 0.08;
    const er = o.erode;
    d[q + 22] = c?.erode ? sampleCurve(c.erode, t) : er ? er[0] + (er[1] - er[0]) * t : 0;
    d[q + 23] = o.additive ?? 1;
    const tile = o.tile ?? [4, 2];
    d[q + 24] = tile[0];
    d[q + 25] = tile[1];
    d[q + 26] = (o.scroll?.[0] ?? 0) * m.age;
    d[q + 27] = (o.scroll?.[1] ?? 0) * m.age;
    d[q + 28] = o.sprite ?? -1;
    d[q + 29] = o.soft ?? 0.3;
    d[q + 30] = o.contact ?? 0;
    d[q + 31] = o.lit ?? 0;
    const edge = o.edge ?? FX_MESH_EDGES[o.mesh];
    for (let i = 0; i < 4; i++) d[q + 32 + i] = edge[i]!;
    return true;
  }
}

/** 全部形状的顶点和索引，接成一份；ranges[i] 是 FX_MESH_SHAPES[i] 的那一段索引 */
export function buildFxMeshes(): { vertices: Float32Array; indices: Uint32Array; ranges: { start: number; count: number }[] } {
  const v: number[] = [];
  const idx: number[] = [];
  const ranges: { start: number; count: number }[] = [];
  /** 一张 nu × nv 格的面：f(u, v) 给位置和法线 */
  const sheet = (nu: number, nv: number, f: (u: number, w: number) => [Vec3, Vec3]): void => {
    const base = v.length / FX_MESH_VERTEX_FLOATS;
    const start = idx.length;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const [p, n] = f(i / nu, j / nv);
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      v.push(p[0], p[1], p[2], n[0] / l, n[1] / l, n[2] / l, i / nu, j / nv);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = base + j * (nu + 1) + i;
      idx.push(a, a + 1, a + nu + 1, a + 1, a + nu + 2, a + nu + 1);
    }
    ranges.push({ start, count: idx.length - start });
  };
  const TAU = Math.PI * 2;
  const ball = (from: number) => (u: number, w: number): [Vec3, Vec3] => {
    const th = u * TAU, ph = from + (Math.PI / 2 - from) * w;
    const p: Vec3 = [Math.sin(th) * Math.cos(ph), Math.sin(ph), Math.cos(th) * Math.cos(ph)];
    return [p, p];
  };
  sheet(48, 24, ball(-Math.PI / 2));
  sheet(48, 14, ball(0));
  sheet(48, 6, (u, w) => [[Math.sin(u * TAU), w, Math.cos(u * TAU)], [Math.sin(u * TAU), 0, Math.cos(u * TAU)]]);
  sheet(48, 10, (u, w) => [[Math.sin(u * TAU) * w, w, Math.cos(u * TAU) * w], [Math.sin(u * TAU), -1, Math.cos(u * TAU)]]);
  sheet(96, 4, (u, w) => {
    const th = u * TAU * 2.5;
    const y = u * 0.8 + (w - 0.5) * 0.3 * (0.6 + 0.6 * u) + 0.1;
    const r = 0.45 + 0.55 * Math.pow(Math.min(1, Math.max(0, y)), 1.2);
    return [[Math.sin(th) * r, y, Math.cos(th) * r], [Math.sin(th), -0.5, Math.cos(th)]];
  });
  sheet(40, 6, (u, w) => {
    const th = (u - 0.5) * (Math.PI / 180) * 150;
    const thick = 0.42 * Math.pow(Math.sin(Math.PI * u), 0.75);
    const r = 1 - thick * (1 - w);
    return [[Math.sin(th) * r, 0, Math.cos(th) * r], [0, 1, 0]];
  });
  sheet(64, 4, (u, w) => {
    const r = 0.6 + 0.4 * w;
    return [[Math.sin(u * TAU) * r, 0, Math.cos(u * TAU) * r], [0, 1, 0]];
  });
  sheet(20, 24, (u, w) => {
    const th = ((u - 0.5) * TAU) / 5, ph = (Math.PI / 2) * w, p: Vec3 = [Math.sin(th) * Math.cos(ph), Math.sin(ph), Math.cos(th) * Math.cos(ph)];
    return [p, p];
  });
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx), ranges };
}
