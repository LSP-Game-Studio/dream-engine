// 光束：两点之间一条朝向相机的带子（指力、剑气、突刺的那一道光）。和刀光拖尾共用带状特效的管线和顶点格式
// （样式 1 实心 / 2 流动，见 shaders.ts 的 RIBBON_SHADER），画在合成遍里：加色或半透明、不写深度、被场景挡住。
// 折线（path）和闪电（bolt）是同一条带子接着折：转角处两段共用一条侧向，不断开；闪电自己长岔、按 rate 重抖。
// 这里不碰 GPU：每一段出一个四边形（6 个顶点），朝相机的方向在 CPU 上按转角各算一次。时间走特效时钟。
import type { Vec3 } from '@dream/format';
import { RIBBON_STYLE, RIBBON_VERTEX_FLOATS } from './shaders';

export type BeamPattern = 'solid' | 'flow';

export interface BeamOptions {
  /** 线性 rgb，可以 > 1 */
  color: Vec3;
  /** 宽度（米）：色晕的整个宽度，亮芯约占三成 */
  width: number;
  /** 不透明度 0–1，缺省 0.9 */
  opacity?: number;
  /** 0 半透明（墨色的气劲），1 加色（发光）。缺省 1 */
  additive?: number;
  /** solid 一道实心的光（两端收尖）；flow 沿光束往终点流动的纹。缺省 solid */
  pattern?: BeamPattern;
}

export interface BoltOptions extends BeamOptions {
  /** 秒：到点消失（宽度和不透明度一路衰减）。不写 = 常驻，用返回的光束 set 端点、remove 拿掉 */
  life?: number;
  /** 折几段。缺省 14 */
  segments?: number;
  /** 歪出去多少，占全长的几成。缺省 0.09 */
  amplitude?: number;
  /** 岔出去几根。缺省 2 */
  branches?: number;
  /** 每秒重抖几次（0 = 定住不动）。缺省 18 */
  rate?: number;
  /** 形状的种子；不写每条都不一样 */
  seed?: number;
}

/** 闪电的形状：从 a 到 b 的折线（xyz × (segments + 1)）。中点位移的噪声叠几层，两头钉住 */
export function boltPath(a: Vec3, b: Vec3, segments: number, amplitude: number, seed: number): Float32Array {
  const n = Math.max(2, Math.floor(segments));
  const out = new Float32Array((n + 1) * 3);
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  // 和轴垂直的两个方向
  const l = len || 1;
  const up: Vec3 = Math.abs(d[1]) > 0.9 * l ? [1, 0, 0] : [0, 1, 0];
  let s: Vec3 = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]];
  const sl = Math.hypot(s[0], s[1], s[2]) || 1;
  s = [s[0] / sl, s[1] / sl, s[2] / sl];
  const t: Vec3 = [(d[1] * s[2] - d[2] * s[1]) / l, (d[2] * s[0] - d[0] * s[2]) / l, (d[0] * s[1] - d[1] * s[0]) / l];
  const hash = (i: number, k: number): number => {
    let h = (Math.imul(i + 1, 374761393) ^ Math.imul(k + 1, 668265263) ^ Math.imul(Math.floor(seed) + 1, 1274126177)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1103515245) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
  };
  const wobble = (x: number, k: number): number => {
    let v = 0;
    for (let o = 0, f = 3, g = 1; o < 3; o++, f *= 2.3, g *= 0.5) {
      const p = x * f, i = Math.floor(p), u = p - i;
      v += (hash(i, k + o * 2) * (1 - u) + hash(i + 1, k + o * 2) * u) * g;
    }
    return v;
  };
  for (let i = 0; i <= n; i++) {
    const x = i / n;
    const k = len * amplitude * Math.min(1, Math.min(x, 1 - x) * 5);
    const p = wobble(x, 0) * k, q = wobble(x, 20) * k;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = a[c]! + d[c]! * x + s[c]! * p + t[c]! * q;
  }
  return out;
}

export class Beam {
  /** 宽度（米） */
  width: number;
  /** 不透明度 0–1 */
  opacity: number;
  /** 线性 rgb */
  color: Vec3;
  additive: number;
  pattern: BeamPattern;
  /** @internal 两个端点：x0, y0, z0, x1, y1, z1 */
  readonly ends = new Float32Array(6);
  /** @internal */
  readonly seed: number;
  /** @internal 一次性光束的寿命（秒）；0 = 常驻 */
  life = 0;
  /** @internal */
  age = 0;
  /** @internal */
  removed = false;
  /** @internal 折线的点（xyz…）；null = 就是两个端点 */
  points: Float32Array | null = null;
  /** @internal 闪电岔出去的几根 */
  forks: Float32Array[] = [];
  /** @internal 闪电的参数（bolt 加的才有） */
  jag: { segments: number; amplitude: number; branches: number; rate: number; seed: number; clock: number } | null = null;

  /** @internal */
  constructor(
    private readonly system: BeamSystem,
    o: BeamOptions,
    seed: number,
  ) {
    this.color = [o.color[0], o.color[1], o.color[2]];
    this.width = o.width;
    this.opacity = o.opacity ?? 0.9;
    this.additive = o.additive ?? 1;
    this.pattern = o.pattern ?? 'solid';
    this.seed = seed;
  }

  /** 两个端点（世界坐标）：从 (x0, y0, z0) 到 (x1, y1, z1)；flow 的纹朝第二个点流 */
  set(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    const e = this.ends;
    e[0] = x0;
    e[1] = y0;
    e[2] = z0;
    e[3] = x1;
    e[4] = y1;
    e[5] = z1;
    this.points = null;
    if (this.jag !== null) this.strike();
  }

  /** 折线：一串点 x, y, z, x, y, z…（至少两个点，抄一份）。给了就按它画，再 set 两个端点就变回直的 */
  path(points: ArrayLike<number>): void {
    const n = Math.floor(points.length / 3) * 3;
    if (this.points === null || this.points.length !== n) this.points = new Float32Array(n);
    for (let i = 0; i < n; i++) this.points[i] = points[i]!;
  }

  /** @internal 按现在的端点和种子重新长出闪电的形状 */
  strike(): void {
    const j = this.jag!;
    const e = this.ends;
    const a: Vec3 = [e[0]!, e[1]!, e[2]!], b: Vec3 = [e[3]!, e[4]!, e[5]!];
    const main = boltPath(a, b, j.segments, j.amplitude, j.seed);
    this.points = main;
    this.forks.length = 0;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    for (let i = 0; i < j.branches; i++) {
      // 从主干的中段岔出去，往前斜着走一小截
      const r = (k: number): number => (Math.abs(Math.sin((j.seed + 1) * 12.9898 + i * 78.233 + k * 37.719)) * 43758.5453) % 1;
      const at = Math.min(j.segments - 1, 1 + Math.floor((0.15 + 0.6 * r(0)) * j.segments));
      const p: Vec3 = [main[at * 3]!, main[at * 3 + 1]!, main[at * 3 + 2]!];
      const reach = len * (0.12 + 0.2 * r(1));
      const q: Vec3 = [0, 0, 0];
      for (let c = 0; c < 3; c++) q[c] = p[c]! + ((b[c]! - a[c]!) / Math.max(len, 1e-6)) * reach * 0.7 + (r(2 + c) - 0.5) * reach * 1.7;
      this.forks.push(boltPath(p, q, Math.max(3, Math.round(j.segments * 0.4)), j.amplitude * 1.3, j.seed + 100 + i * 7));
    }
  }

  setColor(r: number, g: number, b: number): void {
    this.color[0] = r;
    this.color[1] = g;
    this.color[2] = b;
  }

  /** 立刻删掉。之后这个对象不能再用 */
  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.system.dirty = true;
  }
}

export class BeamSystem {
  /** @internal */
  dirty = false;
  private readonly beams: Beam[] = [];
  private data = new Float32Array(16 * 6 * RIBBON_VERTEX_FLOATS);
  private seedCounter = 1;

  /** 加一条常驻的光束（引导中的指力）。端点用返回对象的 set 写；没写之前长度为 0，不画 */
  add(options: BeamOptions): Beam {
    const beam = new Beam(this, options, (this.seedCounter++ * 7.31) % 97);
    this.beams.push(beam);
    return beam;
  }

  /** 一次性的光束：life 秒（特效时钟）内宽度和不透明度衰减到 0，自己消失 */
  flash(from: Vec3, to: Vec3, options: BeamOptions & { life: number }): void {
    const beam = this.add(options);
    beam.set(from[0], from[1], from[2], to[0], to[1], to[2]);
    beam.life = Math.max(options.life, 1e-3);
  }

  /** 闪电：从 from 到 to 的一条乱折的光，自己岔、自己抖。给了 life 是一次性的，不给是常驻的（返回的光束用 set 挪端点） */
  bolt(from: Vec3, to: Vec3, o: BoltOptions): Beam {
    const beam = this.add(o);
    beam.jag = {
      segments: Math.min(64, Math.max(2, Math.floor(o.segments ?? 14))),
      amplitude: o.amplitude ?? 0.09,
      branches: Math.min(8, Math.max(0, Math.floor(o.branches ?? 2))),
      rate: Math.max(0, o.rate ?? 18),
      seed: o.seed ?? Math.floor(beam.seed * 1000),
      clock: 0,
    };
    if (o.life !== undefined) beam.life = Math.max(o.life, 1e-3);
    beam.set(from[0], from[1], from[2], to[0], to[1], to[2]);
    return beam;
  }

  /** 场上的光束数 */
  get count(): number {
    this.compact();
    return this.beams.length;
  }

  clear(): void {
    for (const b of this.beams) b.removed = true;
    this.beams.length = 0;
    this.dirty = false;
  }

  /** 推进一次性光束的衰减。dt 用特效时钟 */
  update(dt: number): void {
    for (const b of this.beams) {
      const j = b.jag;
      if (j !== null && j.rate > 0) {
        j.clock += dt * j.rate;
        if (j.clock >= 1) {
          j.clock %= 1;
          j.seed++;
          b.strike();
        }
      }
      if (b.life <= 0) continue;
      b.age += dt;
      if (b.age >= b.life) {
        b.removed = true;
        this.dirty = true;
      }
    }
    this.compact();
  }

  /**
   * 生成三角形列表（带状特效的顶点格式）。camera 是相机的世界位置：带子绕自己的轴转到正对相机。
   * 返回的数组在下次 build 前有效；beams 是这一帧画出来的条数。
   */
  build(camera: ArrayLike<number>): { data: Float32Array; vertexCount: number; beams: number } {
    this.compact();
    const beams = this.beams;
    let quads = 0;
    for (const b of beams) {
      quads += b.points === null ? 1 : Math.max(0, b.points.length / 3 - 1);
      for (const f of b.forks) quads += f.length / 3 - 1;
    }
    const need = quads * 6 * RIBBON_VERTEX_FLOATS;
    if (need > this.data.length) this.data = new Float32Array(Math.max(need, this.data.length * 2));
    const d = this.data;
    const cx = camera[0]!, cy = camera[1]!, cz = camera[2]!;
    let count = 0;
    let drawn = 0;
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i]!;
      // 一次性的：不透明度线性衰减，宽度收得慢一点（先细后没），都到 0
      const k = b.life > 0 ? Math.max(0, 1 - b.age / b.life) : 1;
      const opacity = Math.min(1, Math.max(0, b.opacity)) * k;
      const width = b.width * Math.sqrt(k);
      if (opacity <= 0 || width <= 0) continue;
      if (b.points !== null) {
        const style = b.pattern === 'flow' ? RIBBON_STYLE.beamFlow : RIBBON_STYLE.beamSolid;
        const before = count;
        count = polyline(d, count, b.points, width, camera, b, opacity, style);
        for (const f of b.forks) count = polyline(d, count, f, width * 0.55, camera, b, opacity * 0.7, style);
        if (count > before) drawn++;
        continue;
      }
      const e = b.ends;
      const x0 = e[0]!, y0 = e[1]!, z0 = e[2]!, x1 = e[3]!, y1 = e[4]!, z1 = e[5]!;
      const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-4) continue;
      // 侧向 = 轴 × 指向相机的方向，两个端点各算一次（透视下带子两头都正对相机）
      let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
      {
        const vx = cx - x0, vy = cy - y0, vz = cz - z0;
        ax = dy * vz - dz * vy;
        ay = dz * vx - dx * vz;
        az = dx * vy - dy * vx;
      }
      {
        const vx = cx - x1, vy = cy - y1, vz = cz - z1;
        bx = dy * vz - dz * vy;
        by = dz * vx - dx * vz;
        bz = dx * vy - dy * vx;
      }
      let al = Math.hypot(ax, ay, az);
      let bl = Math.hypot(bx, by, bz);
      if (al < 1e-6 && bl < 1e-6) {
        // 光束正对着相机：随便取一个和轴垂直的方向
        ax = dz;
        ay = 0;
        az = -dx;
        al = Math.hypot(ax, ay, az);
        if (al < 1e-6) {
          ax = 1;
          az = 0;
          al = 1;
        }
      }
      if (al < 1e-6) {
        ax = bx; ay = by; az = bz; al = bl;
      }
      if (bl < 1e-6) {
        bx = ax; by = ay; bz = az; bl = al;
      }
      const ha = (width * 0.5) / al;
      const hb = (width * 0.5) / bl;
      ax *= ha; ay *= ha; az *= ha;
      bx *= hb; by *= hb; bz *= hb;
      const style = b.pattern === 'flow' ? RIBBON_STYLE.beamFlow : RIBBON_STYLE.beamSolid;
      const aspect = len / width;
      // 两个三角形：(起点左, 起点右, 终点左) + (终点左, 起点右, 终点右)
      count = vertex(d, count, x0 - ax, y0 - ay, z0 - az, 0, 0, b, opacity, style, aspect);
      count = vertex(d, count, x0 + ax, y0 + ay, z0 + az, 0, 1, b, opacity, style, aspect);
      count = vertex(d, count, x1 - bx, y1 - by, z1 - bz, 1, 0, b, opacity, style, aspect);
      count = vertex(d, count, x1 - bx, y1 - by, z1 - bz, 1, 0, b, opacity, style, aspect);
      count = vertex(d, count, x0 + ax, y0 + ay, z0 + az, 0, 1, b, opacity, style, aspect);
      count = vertex(d, count, x1 + bx, y1 + by, z1 + bz, 1, 1, b, opacity, style, aspect);
      drawn++;
    }
    return { data: d, vertexCount: count, beams: drawn };
  }

  private compact(): void {
    if (!this.dirty) return;
    const a = this.beams;
    let w = 0;
    for (let i = 0; i < a.length; i++) {
      const b = a[i]!;
      if (!b.removed) a[w++] = b;
    }
    a.length = w;
    this.dirty = false;
  }
}

/** 一条折线：每个转角的侧向 = 前后两段的平均方向 × 指向相机，两段共用；u 沿全长连着走 */
function polyline(d: Float32Array, count: number, p: Float32Array, width: number, camera: ArrayLike<number>, b: Beam, opacity: number, style: number): number {
  const n = p.length / 3;
  let total = 0;
  for (let i = 1; i < n; i++) total += Math.hypot(p[i * 3]! - p[i * 3 - 3]!, p[i * 3 + 1]! - p[i * 3 - 2]!, p[i * 3 + 2]! - p[i * 3 - 1]!);
  if (n < 2 || total < 1e-4) return count;
  const aspect = total / width;
  let px = 0, py = 0, pz = 0, pu = 0, walked = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 3, a = Math.max(0, i - 1) * 3, c = Math.min(n - 1, i + 1) * 3;
    const x = p[o]!, y = p[o + 1]!, z = p[o + 2]!;
    const dx = p[c]! - p[a]!, dy = p[c + 1]! - p[a + 1]!, dz = p[c + 2]! - p[a + 2]!;
    const vx = camera[0]! - x, vy = camera[1]! - y, vz = camera[2]! - z;
    let sx = dy * vz - dz * vy, sy = dz * vx - dx * vz, sz = dx * vy - dy * vx;
    const l = Math.hypot(sx, sy, sz);
    if (l > 1e-6) {
      sx *= (width * 0.5) / l; sy *= (width * 0.5) / l; sz *= (width * 0.5) / l;
      // 和上一个转角同一边：对着镜头折回来时带子不拧成麻花
      if (i > 0 && sx * px + sy * py + sz * pz < 0) { sx = -sx; sy = -sy; sz = -sz; }
    } else { sx = px; sy = py; sz = pz; }
    if (i > 0) {
      const x0 = p[o - 3]!, y0 = p[o - 2]!, z0 = p[o - 1]!;
      walked += Math.hypot(x - x0, y - y0, z - z0);
      const u = walked / total;
      count = vertex(d, count, x0 - px, y0 - py, z0 - pz, pu, 0, b, opacity, style, aspect);
      count = vertex(d, count, x0 + px, y0 + py, z0 + pz, pu, 1, b, opacity, style, aspect);
      count = vertex(d, count, x - sx, y - sy, z - sz, u, 0, b, opacity, style, aspect);
      count = vertex(d, count, x - sx, y - sy, z - sz, u, 0, b, opacity, style, aspect);
      count = vertex(d, count, x0 + px, y0 + py, z0 + pz, pu, 1, b, opacity, style, aspect);
      count = vertex(d, count, x + sx, y + sy, z + sz, u, 1, b, opacity, style, aspect);
      pu = u;
    }
    px = sx; py = sy; pz = sz;
  }
  return count;
}

function vertex(
  d: Float32Array, index: number,
  x: number, y: number, z: number, u: number, v: number,
  b: Beam, opacity: number, style: number, aspect: number,
): number {
  const o = index * RIBBON_VERTEX_FLOATS;
  d[o] = x;
  d[o + 1] = y;
  d[o + 2] = z;
  d[o + 3] = u;
  d[o + 4] = v;
  d[o + 5] = b.color[0];
  d[o + 6] = b.color[1];
  d[o + 7] = b.color[2];
  d[o + 8] = opacity;
  d[o + 9] = b.additive;
  d[o + 10] = b.seed;
  d[o + 11] = style;
  d[o + 12] = aspect;
  d[o + 13] = 0;
  d[o + 14] = 0;
  d[o + 15] = 0;
  d[o + 16] = 0;
  return index + 1;
}
