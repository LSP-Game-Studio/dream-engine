// 光束：两点之间一条朝向相机的带子（指力、剑气、突刺的那一道光）。和刀光拖尾共用带状特效的管线和顶点格式
// （样式 1 实心 / 2 流动，见 shaders.ts 的 RIBBON_SHADER），画在合成遍里：加色或半透明、不写深度、被场景挡住。
// 这里不碰 GPU：每条光束出一个四边形（6 个顶点），朝相机的方向在 CPU 上按两个端点各算一次。时间走特效时钟。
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
    const need = beams.length * 6 * RIBBON_VERTEX_FLOATS;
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
