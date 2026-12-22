// 笔触（M5 特效优化 E2）：一次性的贴图带子——弧形斩痕、月牙、冲击环（整圈的弧，半径往外扩）、沿线的一笔。
// 和刀光拖尾、光束共用带状特效的管线和顶点格式（样式 3 贴图带，见 shaders.ts 的 RIBBON_SHADER）。
// 一笔的一生：write 秒里从起笔"写"到收笔（几何只建到写到的地方），之后侵蚀阈值涨到 1（薄处先没），到寿命消失。
// 没有贴图（sprite < 0：贴图没取到）时退回解析的画法：弧用刀光的干笔着色，线用实心光束。
// 这里不碰 GPU，可在 Node 里测试。时间走特效时钟。
import type { Vec3 } from '@dream/format';
import { RIBBON_STYLE, RIBBON_VERTEX_FLOATS } from './shaders';

export interface StrokeStyle {
  /** 特效贴图的格子编号（renderer.fx.cell(名字)）；< 0 = 没有贴图，退回解析的画法 */
  sprite: number;
  /** 线性 rgb（底色：淡处） */
  color: Vec3;
  /** 浓处的颜色；缺省同 color */
  core?: Vec3;
  /** 亮度倍数，> 1 进 HDR（加色的芯用）。缺省 1 */
  intensity?: number;
  /** 不透明度 0–1，缺省 0.9 */
  opacity?: number;
  /** 0 半透明（墨），1 加色（发光）。缺省 0 */
  additive?: number;
  /** 从出现到消失（秒） */
  life: number;
  /** 从起笔写到收笔的时间（秒）。缺省 0 = 一出现就是整笔 */
  write?: number;
  /** 侵蚀的起点 0–1（写完那一刻的阈值；之后涨到 1）。缺省 0.05 */
  erode?: number;
  /** 沿笔势把贴图平铺几遍（冲击环一圈绕几遍）。缺省 1 */
  tile?: number;
  /** 贴图沿笔势流动的速度（遍 / 秒）。缺省 0 */
  flow?: number;
  /** 贴近场景表面处渐隐的深度（米）。缺省 0.06（贴地的东西要小） */
  soft?: number;
}

export interface ArcOptions extends StrokeStyle {
  /** 中线的半径（米）：从 radius 扩到 radiusEnd（缺省不扩；先快后慢） */
  radius: number;
  radiusEnd?: number;
  /** 带子的宽度（米，径向）：从 width 变到 widthEnd（缺省不变） */
  width: number;
  widthEnd?: number;
  /** 朝向（水平面上的单位向量 x, z）：弧以它为中轴张开 */
  dirX: number;
  dirZ: number;
  /** 张角（弧度）；≥ 2π = 整圈 */
  arc: number;
  /** 写的方向：false（缺省）从朝向的右手边写到左手边，true 反过来 */
  reverse?: boolean;
}

export interface LineOptions extends StrokeStyle {
  /** 宽度（米）：从 width 变到 widthEnd（缺省不变） */
  width: number;
  widthEnd?: number;
  /** true（缺省）躺在水平面上；false 朝相机（悬在半空的光束） */
  flat?: boolean;
}

interface Stroke {
  kind: 0 | 1;
  // 弧：圆心；线：起点
  x: number;
  y: number;
  z: number;
  // 线：终点
  x1: number;
  y1: number;
  z1: number;
  radius: number;
  radiusEnd: number;
  width: number;
  widthEnd: number;
  /** 弧：起始角、扫过的角（带方向） */
  a0: number;
  sweep: number;
  flat: boolean;
  sprite: number;
  r: number;
  g: number;
  b: number;
  cr: number;
  cg: number;
  cb: number;
  opacity: number;
  additive: number;
  life: number;
  write: number;
  erode: number;
  tile: number;
  flow: number;
  soft: number;
  age: number;
  seed: number;
}

const TAU = Math.PI * 2;

export class StrokeSystem {
  /** 同时在场的上限：超了丢最旧的 */
  max = 96;
  private readonly strokes: Stroke[] = [];
  private data = new Float32Array(64 * 6 * RIBBON_VERTEX_FLOATS);
  private seedCounter = 1;

  private make(o: StrokeStyle, kind: 0 | 1): Stroke {
    const k = o.intensity ?? 1;
    const core = o.core ?? o.color;
    const s: Stroke = {
      kind,
      x: 0, y: 0, z: 0, x1: 0, y1: 0, z1: 0,
      radius: 0, radiusEnd: 0, width: 0, widthEnd: 0, a0: 0, sweep: 0, flat: true,
      sprite: o.sprite,
      r: o.color[0] * k, g: o.color[1] * k, b: o.color[2] * k,
      cr: core[0] * k, cg: core[1] * k, cb: core[2] * k,
      opacity: o.opacity ?? 0.9,
      additive: o.additive ?? 0,
      life: Math.max(o.life, 1e-3),
      write: Math.max(0, Math.min(o.write ?? 0, o.life)),
      erode: o.erode ?? 0.05,
      tile: o.tile ?? 1,
      flow: o.flow ?? 0,
      soft: o.soft ?? 0.06,
      age: 0,
      seed: (this.seedCounter++ * 7.31) % 97,
    };
    this.strokes.push(s);
    if (this.strokes.length > this.max) this.strokes.shift();
    return s;
  }

  /** 一段弧（或整圈的环），躺在 y = centre[1] 的水平面上 */
  arc(centre: Vec3, o: ArcOptions): void {
    const s = this.make(o, 0);
    s.x = centre[0];
    s.y = centre[1];
    s.z = centre[2];
    s.radius = o.radius;
    s.radiusEnd = o.radiusEnd ?? o.radius;
    s.width = o.width;
    s.widthEnd = o.widthEnd ?? o.width;
    const arc = Math.min(Math.abs(o.arc), TAU);
    const mid = Math.atan2(o.dirZ, o.dirX);
    const sign = o.reverse === true ? -1 : 1;
    s.a0 = mid - (arc / 2) * sign;
    s.sweep = arc * sign;
  }

  /** 两点之间的一笔 */
  line(from: Vec3, to: Vec3, o: LineOptions): void {
    const s = this.make(o, 1);
    s.x = from[0];
    s.y = from[1];
    s.z = from[2];
    s.x1 = to[0];
    s.y1 = to[1];
    s.z1 = to[2];
    s.width = o.width;
    s.widthEnd = o.widthEnd ?? o.width;
    s.flat = o.flat !== false;
  }

  get count(): number {
    return this.strokes.length;
  }

  clear(): void {
    this.strokes.length = 0;
  }

  update(dt: number): void {
    const a = this.strokes;
    let w = 0;
    for (let i = 0; i < a.length; i++) {
      const s = a[i]!;
      s.age += dt;
      if (s.age < s.life) a[w++] = s;
    }
    a.length = w;
  }

  /**
   * 生成三角形列表（带状特效的顶点格式）。camera 是相机的世界位置（朝相机的线要用）；time 是特效时钟（流动）。
   * 返回的数组在下次 build 前有效
   */
  build(camera: ArrayLike<number>, time = 0): { data: Float32Array; vertexCount: number; strokes: number } {
    const F = RIBBON_VERTEX_FLOATS;
    let need = 0;
    for (const s of this.strokes) need += (s.kind === 0 ? segmentsOf(s) : 1) * 6 * F;
    if (need > this.data.length) this.data = new Float32Array(Math.max(need, this.data.length * 2));
    const d = this.data;
    let count = 0;
    for (const s of this.strokes) {
      const t = s.age / s.life;
      // 写到哪了（0–1），和写完之后的侵蚀
      const reveal = s.write > 0 ? Math.min(1, s.age / s.write) : 1;
      const after = s.life > s.write ? Math.max(0, (s.age - s.write) / (s.life - s.write)) : 1;
      const erode = s.erode + (1.02 - s.erode) * after * Math.sqrt(after);
      const ease = 1 - (1 - t) * (1 - t);
      const width = s.width + (s.widthEnd - s.width) * ease;
      if (width <= 0 || reveal <= 0) continue;
      const textured = s.sprite >= 0;
      const scroll = s.flow * time;
      // 没有贴图：弧用刀光的干笔着色（u 0 = 最新处），线用实心光束；整体随寿命淡掉
      const opacity = textured ? s.opacity : s.opacity * (1 - t);
      const style = textured ? RIBBON_STYLE.textured : s.kind === 0 ? RIBBON_STYLE.trail : RIBBON_STYLE.beamSolid;
      const p1 = textured ? s.sprite : s.seed;
      if (s.kind === 0) {
        const radius = s.radius + (s.radiusEnd - s.radius) * ease;
        const n = segmentsOf(s);
        const inner = Math.max(0, radius - width / 2);
        const outer = radius + width / 2;
        let pu = 0, pix = 0, piz = 0, pox = 0, poz = 0;
        for (let i = 0; i <= n; i++) {
          const u = (i / n) * reveal;
          const a = s.a0 + s.sweep * u;
          const cs = Math.cos(a);
          const sn = Math.sin(a);
          // 还在写的那一头收成尖，不露出一刀切的边
          const head = reveal < 1 ? Math.sqrt(Math.min(1, (reveal - u) / (0.35 * reveal))) : 1;
          const ri = radius + (inner - radius) * head, ro = radius + (outer - radius) * head;
          const ix = s.x + cs * ri, iz = s.z + sn * ri;
          const ox = s.x + cs * ro, oz = s.z + sn * ro;
          if (i > 0) {
            // 贴图带：u 沿笔势（平铺、流动写进 u）；解析：u 0 = 写到的头，往起笔处是尾巴
            const u0 = textured ? pu * s.tile - scroll : fallbackU(pu, reveal, t);
            const u1 = textured ? u * s.tile - scroll : fallbackU(u, reveal, t);
            const p3 = textured ? s.soft : 0;
            count = vert(d, count, pix, s.y, piz, u0, 0, s, opacity, p1, style, p3, erode);
            count = vert(d, count, pox, s.y, poz, u0, 1, s, opacity, p1, style, p3, erode);
            count = vert(d, count, ix, s.y, iz, u1, 0, s, opacity, p1, style, p3, erode);
            count = vert(d, count, ix, s.y, iz, u1, 0, s, opacity, p1, style, p3, erode);
            count = vert(d, count, pox, s.y, poz, u0, 1, s, opacity, p1, style, p3, erode);
            count = vert(d, count, ox, s.y, oz, u1, 1, s, opacity, p1, style, p3, erode);
          }
          pu = u; pix = ix; piz = iz; pox = ox; poz = oz;
        }
      } else {
        const ex = s.x + (s.x1 - s.x) * reveal;
        const ey = s.y + (s.y1 - s.y) * reveal;
        const ez = s.z + (s.z1 - s.z) * reveal;
        const dx = ex - s.x, dy = ey - s.y, dz = ez - s.z;
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-4) continue;
        // 侧向：躺着的取水平面上和笔势垂直的方向；朝相机的取 轴 × 指向相机
        let sx = -dz, sy = 0, sz = dx;
        if (!s.flat) {
          const vx = camera[0]! - s.x, vy = camera[1]! - s.y, vz = camera[2]! - s.z;
          sx = dy * vz - dz * vy;
          sy = dz * vx - dx * vz;
          sz = dx * vy - dy * vx;
        }
        let sl = Math.hypot(sx, sy, sz);
        if (sl < 1e-6) {
          sx = 1; sy = 0; sz = 0; sl = 1;
        }
        const h = (width * 0.5) / sl;
        sx *= h; sy *= h; sz *= h;
        const u0 = textured ? -scroll : 0;
        const u1 = textured ? reveal * s.tile - scroll : 1;
        const p3 = textured ? s.soft : len / width;
        count = vert(d, count, s.x - sx, s.y - sy, s.z - sz, u0, 0, s, opacity, p1, style, p3, erode);
        count = vert(d, count, s.x + sx, s.y + sy, s.z + sz, u0, 1, s, opacity, p1, style, p3, erode);
        count = vert(d, count, ex - sx, ey - sy, ez - sz, u1, 0, s, opacity, p1, style, p3, erode);
        count = vert(d, count, ex - sx, ey - sy, ez - sz, u1, 0, s, opacity, p1, style, p3, erode);
        count = vert(d, count, s.x + sx, s.y + sy, s.z + sz, u0, 1, s, opacity, p1, style, p3, erode);
        count = vert(d, count, ex + sx, ey + sy, ez + sz, u1, 1, s, opacity, p1, style, p3, erode);
      }
    }
    return { data: d, vertexCount: count, strokes: this.strokes.length };
  }
}

/** 一段弧分几段：整圈 48 段，按张角比例取，至少 4 段 */
function segmentsOf(s: Stroke): number {
  return Math.max(4, Math.ceil((Math.abs(s.sweep) / TAU) * 48));
}

/** 没有贴图时弧借刀光的着色：那里 u 0 = 最新处、1 = 尾巴。写到的头最实，起笔处和整笔随寿命往尾巴走 */
function fallbackU(u: number, reveal: number, t: number): number {
  const back = reveal > 0 ? 1 - u / reveal : 0;
  return Math.min(0.98, 0.04 + back * 0.55 + t * 0.4);
}

function vert(
  d: Float32Array, index: number,
  x: number, y: number, z: number, u: number, v: number,
  s: Stroke, opacity: number, p1: number, style: number, p3: number, erode: number,
): number {
  const o = index * RIBBON_VERTEX_FLOATS;
  d[o] = x;
  d[o + 1] = y;
  d[o + 2] = z;
  d[o + 3] = u;
  d[o + 4] = v;
  d[o + 5] = s.r;
  d[o + 6] = s.g;
  d[o + 7] = s.b;
  d[o + 8] = opacity;
  d[o + 9] = s.additive;
  d[o + 10] = p1;
  d[o + 11] = style;
  d[o + 12] = p3;
  d[o + 13] = s.cr;
  d[o + 14] = s.cg;
  d[o + 15] = s.cb;
  d[o + 16] = erode;
  return index + 1;
}
