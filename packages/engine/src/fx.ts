// 最小特效：刀光拖尾（带状网格）和朝向相机的粒子。全部 CPU 模拟，渲染器每帧把打包好的数组传上 GPU。
// 这里不碰 GPU，可在 Node 里测试。时间一律走特效时钟（顿帧时照常前进）。
import type { Rgba, Vec3 } from '@dream/format';
import { PARTICLE_INSTANCE_FLOATS, RIBBON_STYLE, RIBBON_VERTEX_FLOATS } from './shaders';

export interface TrailOptions {
  /** 一段刀光从出现到消失的时间，秒 */
  lifetime?: number;
  /** 线性空间颜色 */
  color?: Vec3;
  /** 亮度倍数，> 1 进入 HDR */
  intensity?: number;
  opacity?: number;
  /** 0 = 普通半透明（墨色刀光），1 = 纯加色（发光刀光） */
  additive?: number;
  /** 尾巴处刀根向刀尖收拢的程度 0..1 */
  taper?: number;
  /** 每两个采样之间插几段（Catmull-Rom），让低帧率下的弧线也圆 */
  subdivisions?: number;
  maxSamples?: number;
  /**
   * 贴图刀光（M5 特效优化 E2）：特效贴图的格子编号（renderer.fx.cell(名字)）。给了（≥ 0）就沿刀光取这张笔触贴图
   * （头在最新处），尾巴被侵蚀掉；不给、< 0 = 原来的干笔着色
   */
  sprite?: number;
  /** 贴图刀光浓处的颜色（线性 rgb）；缺省同 color */
  core?: Vec3;
  /**
   * 贴图刀光的尾巴怎么没：'erode'（缺省）= 从薄处被啃掉，边是硬的（墨干掉的样子）；
   * 'alpha' = 整条沿长度平滑地淡出，贴图的浓淡一直留着（发光的、写实的刀光：没有硬边，不会成一张片）
   */
  fade?: 'erode' | 'alpha';
}

interface TrailSample {
  bx: number;
  by: number;
  bz: number;
  tx: number;
  ty: number;
  tz: number;
  age: number;
}

export class Trail {
  lifetime: number;
  color: Vec3;
  intensity: number;
  opacity: number;
  additive: number;
  taper: number;
  subdivisions: number;
  maxSamples: number;
  sprite: number;
  core: Vec3 | null;
  fade: 'erode' | 'alpha';
  /** 条纹噪声的种子，每条拖尾不同 */
  readonly seed: number;
  /** @internal 从旧到新 */
  samples: TrailSample[] = [];
  /** @internal */
  removed = false;

  constructor(
    private readonly system: TrailSystem,
    opts: TrailOptions,
    seed: number,
  ) {
    this.lifetime = opts.lifetime ?? 0.22;
    this.color = opts.color ?? [0.9, 0.93, 1.0];
    this.intensity = opts.intensity ?? 2.0;
    this.opacity = opts.opacity ?? 1;
    this.additive = opts.additive ?? 1;
    this.taper = opts.taper ?? 0.65;
    this.subdivisions = Math.max(1, opts.subdivisions ?? 4);
    this.maxSamples = opts.maxSamples ?? 64;
    this.sprite = opts.sprite ?? -1;
    this.core = opts.core ?? null;
    this.fade = opts.fade ?? 'erode';
    this.seed = seed;
  }

  /**
   * 喂一对世界空间的点（刀根、刀尖）。每个渲染帧至少喂一次；
   * 挥砍很快时可以在两帧之间多采几个姿势，按从旧到新的顺序喂，age 填它距现在多少秒。
   */
  push(base: Vec3, tip: Vec3, age = 0): void {
    // 过期的采样对象留着循环用：三百把刀每帧各喂一次，不为每次新建一个对象
    const s = this.spare.pop() ?? { bx: 0, by: 0, bz: 0, tx: 0, ty: 0, tz: 0, age: 0 };
    s.bx = base[0];
    s.by = base[1];
    s.bz = base[2];
    s.tx = tip[0];
    s.ty = tip[1];
    s.tz = tip[2];
    s.age = age;
    this.samples.push(s);
    if (this.samples.length > this.maxSamples) this.drop();
  }

  /** 断开：之后再喂的点不和之前的连起来（已有的段继续淡出不好做，直接清掉） */
  clear(): void {
    while (this.samples.length > 0) this.drop();
  }

  /** @internal 丢掉最旧的一个采样（对象回收） */
  drop(): void {
    const s = this.samples.shift();
    if (s !== undefined && this.spare.length < this.maxSamples) this.spare.push(s);
  }

  /** 回收的采样对象 */
  private readonly spare: TrailSample[] = [];

  remove(): void {
    this.removed = true;
    this.system.dirty = true;
  }
}

export class TrailSystem {
  readonly trails: Trail[] = [];
  /** @internal */
  dirty = false;
  private data = new Float32Array(RIBBON_VERTEX_FLOATS * 6 * 256);
  private seedCounter = 1;

  create(opts: TrailOptions = {}): Trail {
    const t = new Trail(this, opts, (this.seedCounter++ * 7.31) % 97);
    this.trails.push(t);
    return t;
  }

  update(dt: number): void {
    if (this.dirty) {
      for (let i = this.trails.length - 1; i >= 0; i--) if (this.trails[i]!.removed) this.trails.splice(i, 1);
      this.dirty = false;
    }
    for (const t of this.trails) {
      for (const s of t.samples) s.age += dt;
      while (t.samples.length > 0 && t.samples[0]!.age > t.lifetime) t.drop();
    }
  }

  /** 生成三角形列表。返回的数组在下次 build 前有效 */
  build(): { data: Float32Array; vertexCount: number } {
    let count = 0;
    for (const t of this.trails) {
      const n = t.samples.length;
      if (n < 2 || t.removed) continue;
      const need = (count + (n - 1) * t.subdivisions * 6) * RIBBON_VERTEX_FLOATS;
      if (need > this.data.length) {
        const grown = new Float32Array(Math.max(need, this.data.length * 2));
        grown.set(this.data);
        this.data = grown;
      }
      count = this.buildTrail(t, count);
    }
    return { data: this.data, vertexCount: count };
  }

  private buildTrail(t: Trail, start: number): number {
    const s = t.samples;
    const n = s.length;
    const sub = t.subdivisions;
    const d = this.data;
    const cr = t.color[0] * t.intensity;
    const cg = t.color[1] * t.intensity;
    const cb = t.color[2] * t.intensity;
    const opacity = t.opacity;
    const additive = t.additive;
    // 贴图刀光：种子位放格子编号，样式 3；芯色和侵蚀写在附加的四个数里（侵蚀随 u 往尾巴涨）
    const textured = t.sprite >= 0;
    const soft = textured && t.fade === 'alpha';
    const seed = textured ? t.sprite : t.seed;
    const style = textured ? RIBBON_STYLE.textured : RIBBON_STYLE.trail;
    const core = t.core ?? t.color;
    const kr = core[0] * t.intensity;
    const kg = core[1] * t.intensity;
    const kb = core[2] * t.intensity;
    const F = RIBBON_VERTEX_FLOATS;
    let count = start;
    // 上一个截面
    let pbx = 0, pby = 0, pbz = 0, ptx = 0, pty = 0, ptz = 0, pu = 0;
    let has = false;
    for (let i = 0; i < n - 1; i++) {
      const s0 = s[Math.max(i - 1, 0)]!;
      const s1 = s[i]!;
      const s2 = s[i + 1]!;
      const s3 = s[Math.min(i + 2, n - 1)]!;
      const last = i === n - 2;
      for (let k = 0; k <= (last ? sub : sub - 1); k++) {
        const f = k / sub;
        let bx = catmull(s0.bx, s1.bx, s2.bx, s3.bx, f);
        let by = catmull(s0.by, s1.by, s2.by, s3.by, f);
        let bz = catmull(s0.bz, s1.bz, s2.bz, s3.bz, f);
        const tx = catmull(s0.tx, s1.tx, s2.tx, s3.tx, f);
        const ty = catmull(s0.ty, s1.ty, s2.ty, s3.ty, f);
        const tz = catmull(s0.tz, s1.tz, s2.tz, s3.tz, f);
        const u = Math.min(1, Math.max(0, (s1.age + (s2.age - s1.age) * f) / t.lifetime));
        const tp = t.taper * u;
        bx += (tx - bx) * tp;
        by += (ty - by) * tp;
        bz += (tz - bz) * tp;
        if (has) {
          // 两个三角形：(上一截面刀根, 上一截面刀尖, 本截面刀根) + (本截面刀根, 上一截面刀尖, 本截面刀尖)。
          // 六个顶点直接写进数组：位置和 uv 逐个填，颜色、不透明度、加色、种子六个顶点都一样
          // （样式 0 = 刀光拖尾；长宽比只有光束用，填 0）
          let o = count * F;
          d[o] = pbx; d[o + 1] = pby; d[o + 2] = pbz; d[o + 3] = pu; d[o + 4] = 0;
          o += F;
          d[o] = ptx; d[o + 1] = pty; d[o + 2] = ptz; d[o + 3] = pu; d[o + 4] = 1;
          o += F;
          d[o] = bx; d[o + 1] = by; d[o + 2] = bz; d[o + 3] = u; d[o + 4] = 0;
          o += F;
          d[o] = bx; d[o + 1] = by; d[o + 2] = bz; d[o + 3] = u; d[o + 4] = 0;
          o += F;
          d[o] = ptx; d[o + 1] = pty; d[o + 2] = ptz; d[o + 3] = pu; d[o + 4] = 1;
          o += F;
          d[o] = tx; d[o + 1] = ty; d[o + 2] = tz; d[o + 3] = u; d[o + 4] = 1;
          o = count * F;
          for (let q = 0; q < 6; q++, o += F) {
            d[o + 5] = cr;
            d[o + 6] = cg;
            d[o + 7] = cb;
            // 平滑淡出：不透明度按 (1 − u)² 落到尾巴（d[o + 3] 是这个顶点的 u）
            d[o + 8] = soft ? opacity * (1 - d[o + 3]!) * (1 - d[o + 3]!) : opacity;
            d[o + 9] = additive;
            d[o + 10] = seed;
            d[o + 11] = style;
            d[o + 12] = textured ? 0.15 : 0;
            d[o + 13] = kr;
            d[o + 14] = kg;
            d[o + 15] = kb;
            // 侵蚀：头上整笔都在，越往尾巴阈值越高（d[o + 3] 是这个顶点的 u）
            // 平滑淡出的带子写 −1：着色器见了负的就不侵蚀，浓度直接取贴图
            d[o + 16] = soft ? -1 : textured ? d[o + 3]! * d[o + 3]! * 0.95 : 0;
          }
          count += 6;
        }
        pbx = bx; pby = by; pbz = bz; ptx = tx; pty = ty; ptz = tz; pu = u;
        has = true;
      }
    }
    return count;
  }
}

function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - p0 - 3 * p2 + p3) * t3);
}

export type ParticleShape = 'dot' | 'spark' | 'ink';
/** 贴图粒子的朝向：camera 朝相机（缺省）；ground 躺在地上（尘环、飞溅、涟漪——俯视镜头下朝相机的四边形画不出"地上的一圈"） */
export type ParticleFace = 'camera' | 'ground';

export interface ParticleSpawn {
  position: Vec3;
  velocity?: Vec3;
  /** 寿命，秒 */
  life: number;
  /** 半径，米 */
  size: number;
  sizeEnd?: number;
  /** 线性空间颜色，可以 > 1 */
  color: Rgba;
  /** 缺省为同色、透明度归零 */
  colorEnd?: Rgba;
  /** 重力加速度，米/秒²，向下为正 */
  gravity?: number;
  /** 速度阻尼，每秒按 exp(-drag) 衰减 */
  drag?: number;
  /** 0 = 半透明，1 = 加色 */
  additive?: number;
  shape?: ParticleShape;
  /** 从天上落下来的（雨、雪）：屋檐底下、屋里不画（要开着 renderer.weather 的天空遮挡图） */
  fromSky?: boolean;
  rotation?: number;
  /** 旋转速度，弧度/秒 */
  spin?: number;
  /** 沿速度方向拉长：长度 = 速度 × stretch（秒）。火星用 */
  stretch?: number;
  /** 淡入：寿命的前这么多（0–1）里不透明度从 0 涨上来。缺省 0（一出生就是 color 的不透明度）。天气（雪、沙、花瓣）用 */
  fadeIn?: number;
  // —— 贴图粒子（M5 特效优化 E1）——
  /**
   * 特效贴图的格子编号（renderer.fx.cell(名字)）。≥ 0 = 取这一格（亮度当浓度，颜色从 color 到 core）；
   * 不写、< 0 = 照 shape 画解析形状（贴图没取到时调用方就传 −1，画面退回原来的样子）
   */
  sprite?: number;
  /** 序列帧：0 / 不写 = 静帧（序列的第 0 帧）；n > 0 = 一生里把整段放 n 遍的进度走到头（1 = 正好放一遍）；n < 0 = 循环放 |n| 遍 */
  flip?: number;
  /** 侵蚀消散的起点 0–1：阈值从它涨到 1（薄处先没，不是整体变淡）。不写、< 0 = 不侵蚀，照 color 的不透明度淡 */
  erode?: number;
  /** 浓处的颜色（线性 rgb）；缺省同 color */
  core?: Vec3;
  face?: ParticleFace;
  /**
   * 优先级 0–3（0 最要紧，缺省 2）。池满了：新来的可以顶掉一个优先级更低（数更大）的老粒子；找不到就不喷。
   * 首领的招、主角带冷却的招给 0；持续冒的、DOT 跳的给 3（M5 特效优化 F6）
   */
  priority?: number;
}

export interface BurstOptions extends Omit<ParticleSpawn, 'velocity' | 'life' | 'size'> {
  count: number;
  /** 喷射主方向（不必归一化）；缺省向上 */
  direction?: Vec3;
  /** 偏离主方向的最大角度，弧度；Math.PI 为全向 */
  spread?: number;
  speed: [number, number];
  life: [number, number];
  size: [number, number];
  /** 出生位置的随机半径，米 */
  radius?: number;
  /**
   * 往里收（M5 特效优化 E8，蓄势）：粒子出生在水平面上半径 radius 的圈上，速度朝圆心（大小取 speed），
   * direction / spread 不用。聚气：寿命 ≈ radius ÷ speed 时正好收到中心
   */
  inward?: boolean;
  /**
   * 贴地往外撒：速度在水平面上朝四周（大小取 speed），direction / spread 不用；出生在圆心周围 radius 以内。
   * 万针齐发、碎屑贴着地飞出去
   */
  outward?: boolean;
}

const P_STRIDE = 34;
const SHAPE_INDEX: Record<ParticleShape, number> = { dot: 0, spark: 1, ink: 2 };

export class ParticleSystem {
  readonly capacity: number;
  count = 0;
  /** 上一次 build 时所有粒子的面积之和（平方米，按 (2 × 半径)² 算）：估过度绘制用（M5 特效优化 §2.4） */
  area = 0;
  /** 池满时被丢掉（没喷出来）的粒子数、顶掉的老粒子数：累计，调用方自己取差 */
  dropped = 0;
  evicted = 0;
  /** 关了就不喷（真机二分的开关 ?nofx=1：看粒子的 CPU 更新、上传、过度绘制各占多少）；已经在飞的照常飞完 */
  enabled = true;
  private cursor = 0;
  private readonly p: Float32Array;
  private readonly out: Float32Array;
  private rng: number;

  constructor(capacity = 4096, seed = 12345) {
    this.capacity = capacity;
    this.p = new Float32Array(capacity * P_STRIDE);
    this.out = new Float32Array(capacity * PARTICLE_INSTANCE_FLOATS);
    this.rng = seed >>> 0;
  }

  /** 重设随机种子（截图要确定性时用） */
  seed(s: number): void {
    this.rng = s >>> 0;
  }

  random(): number {
    // mulberry32
    this.rng = (this.rng + 0x6d2b79f5) >>> 0;
    let t = this.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  emit(s: ParticleSpawn): void {
    if (!this.enabled) return;
    const p = this.p;
    const priority = s.priority ?? 2;
    let o: number;
    if (this.count >= this.capacity) {
      // 池满了：从上次停下的地方往后看最多 64 个，找一个优先级更低的顶掉；找不到就不喷
      let found = -1;
      for (let k = 0; k < 64 && found < 0; k++) {
        const i = (this.cursor + k) % this.capacity;
        if (p[i * P_STRIDE + 33]! > priority) found = i;
      }
      this.cursor = (this.cursor + 64) % this.capacity;
      if (found < 0) {
        this.dropped++;
        return;
      }
      this.evicted++;
      o = found * P_STRIDE;
    } else {
      o = this.count++ * P_STRIDE;
    }
    const v = s.velocity;
    const c1 = s.colorEnd;
    p[o] = s.position[0];
    p[o + 1] = s.position[1];
    p[o + 2] = s.position[2];
    p[o + 3] = v ? v[0] : 0;
    p[o + 4] = v ? v[1] : 0;
    p[o + 5] = v ? v[2] : 0;
    p[o + 6] = 0;
    p[o + 7] = Math.max(s.life, 1e-3);
    p[o + 8] = s.size;
    p[o + 9] = s.sizeEnd ?? s.size;
    p[o + 10] = s.color[0];
    p[o + 11] = s.color[1];
    p[o + 12] = s.color[2];
    p[o + 13] = s.color[3];
    p[o + 14] = c1 ? c1[0] : s.color[0];
    p[o + 15] = c1 ? c1[1] : s.color[1];
    p[o + 16] = c1 ? c1[2] : s.color[2];
    p[o + 17] = c1 ? c1[3] : 0;
    p[o + 18] = s.gravity ?? 0;
    p[o + 19] = s.drag ?? 0;
    p[o + 20] = s.additive ?? 0;
    p[o + 21] = SHAPE_INDEX[s.shape ?? 'dot'] + (s.fromSky ? 8 : 0);
    p[o + 22] = s.rotation ?? 0;
    p[o + 23] = s.spin ?? 0;
    p[o + 24] = s.stretch ?? 0;
    p[o + 25] = s.fadeIn ?? 0;
    const sprite = s.sprite ?? -1;
    const core = s.core;
    p[o + 26] = sprite;
    p[o + 27] = sprite >= 0 ? (s.flip ?? 0) : 0;
    p[o + 28] = s.erode ?? -1;
    p[o + 29] = s.face === 'ground' ? 1 : 0;
    p[o + 30] = core ? core[0] : s.color[0];
    p[o + 31] = core ? core[1] : s.color[1];
    p[o + 32] = core ? core[2] : s.color[2];
    p[o + 33] = priority;
  }

  /** 一次喷一把：方向在锥内随机，速度、寿命、尺寸在区间内随机 */
  burst(b: BurstOptions): void {
    if (!this.enabled) return;
    const dir = b.direction ?? [0, 1, 0];
    const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    const dx = dir[0] / dl;
    const dy = dir[1] / dl;
    const dz = dir[2] / dl;
    // 和主方向垂直的两个轴
    let ax = -dz, ay = 0, az = dx;
    if (Math.abs(dy) > 0.99) {
      ax = 1; ay = 0; az = 0;
    }
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al; ay /= al; az /= al;
    const bx = dy * az - dz * ay;
    const by = dz * ax - dx * az;
    const bz = dx * ay - dy * ax;
    const spread = b.spread ?? Math.PI;
    const radius = b.radius ?? 0;
    for (let i = 0; i < b.count; i++) {
      const cosT = 1 - this.random() * (1 - Math.cos(spread));
      const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
      const phi = this.random() * Math.PI * 2;
      const cx = Math.cos(phi) * sinT;
      const cy = Math.sin(phi) * sinT;
      const speed = lerp(b.speed[0], b.speed[1], this.random());
      let vx = (dx * cosT + ax * cx + bx * cy) * speed;
      let vy = (dy * cosT + ay * cx + by * cy) * speed;
      let vz = (dz * cosT + az * cx + bz * cy) * speed;
      const size = lerp(b.size[0], b.size[1], this.random());
      let px = b.position[0];
      let py = b.position[1];
      let pz = b.position[2];
      if (b.inward === true) {
        // 往里收：出生在圈上（半径带一点起伏），朝圆心走
        const r = radius * (0.8 + 0.4 * this.random());
        const cs = Math.cos(phi);
        const sn = Math.sin(phi);
        px += cs * r;
        pz += sn * r;
        py += (this.random() * 2 - 1) * radius * 0.25;
        vx = -cs * speed;
        vy = 0;
        vz = -sn * speed;
      } else if (b.outward === true) {
        const cs = Math.cos(phi);
        const sn = Math.sin(phi);
        px += cs * radius * this.random();
        pz += sn * radius * this.random();
        vx = cs * speed;
        vy = 0;
        vz = sn * speed;
      } else {
        px += (this.random() * 2 - 1) * radius;
        py += (this.random() * 2 - 1) * radius;
        pz += (this.random() * 2 - 1) * radius;
      }
      this.emit({
        ...b,
        position: [px, py, pz],
        velocity: [vx, vy, vz],
        life: lerp(b.life[0], b.life[1], this.random()),
        size,
        sizeEnd: b.sizeEnd !== undefined ? b.sizeEnd * (size / (b.size[1] || 1)) : undefined,
        rotation: b.rotation ?? this.random() * Math.PI * 2,
      });
    }
  }

  update(dt: number): void {
    const p = this.p;
    let i = 0;
    while (i < this.count) {
      const o = i * P_STRIDE;
      const age = p[o + 6]! + dt;
      if (age >= p[o + 7]!) {
        // 死了：把最后一个挪过来
        this.count--;
        if (i !== this.count) p.copyWithin(o, this.count * P_STRIDE, (this.count + 1) * P_STRIDE);
        continue;
      }
      p[o + 6] = age;
      const damp = Math.exp(-p[o + 19]! * dt);
      p[o + 3] = p[o + 3]! * damp;
      p[o + 4] = (p[o + 4]! - p[o + 18]! * dt) * damp;
      p[o + 5] = p[o + 5]! * damp;
      p[o] = p[o]! + p[o + 3]! * dt;
      p[o + 1] = p[o + 1]! + p[o + 4]! * dt;
      p[o + 2] = p[o + 2]! + p[o + 5]! * dt;
      p[o + 22] = p[o + 22]! + p[o + 23]! * dt;
      i++;
    }
  }

  clear(): void {
    this.count = 0;
  }

  /** 打包成实例数组。返回的数组在下次 build 前有效 */
  build(): { data: Float32Array; count: number } {
    const p = this.p;
    const out = this.out;
    let area = 0;
    for (let i = 0; i < this.count; i++) {
      const o = i * P_STRIDE;
      const q = i * PARTICLE_INSTANCE_FLOATS;
      const k = p[o + 6]! / p[o + 7]!;
      const size = lerp(p[o + 8]!, p[o + 9]!, k);
      area += 4 * size * size;
      out[q] = p[o]!;
      out[q + 1] = p[o + 1]!;
      out[q + 2] = p[o + 2]!;
      out[q + 3] = size;
      out[q + 4] = lerp(p[o + 10]!, p[o + 14]!, k);
      out[q + 5] = lerp(p[o + 11]!, p[o + 15]!, k);
      out[q + 6] = lerp(p[o + 12]!, p[o + 16]!, k);
      const fin = p[o + 25]!;
      out[q + 7] = lerp(p[o + 13]!, p[o + 17]!, k) * (fin > 0 && k < fin ? k / fin : 1);
      out[q + 8] = p[o + 3]!;
      out[q + 9] = p[o + 4]!;
      out[q + 10] = p[o + 5]!;
      out[q + 11] = p[o + 24]!;
      out[q + 12] = p[o + 22]!;
      out[q + 13] = p[o + 21]!;
      out[q + 14] = p[o + 20]!;
      out[q + 15] = k;
      out[q + 16] = p[o + 26]!;
      out[q + 17] = p[o + 27]!;
      out[q + 18] = p[o + 28]!;
      out[q + 19] = p[o + 29]!;
      out[q + 20] = p[o + 30]!;
      out[q + 21] = p[o + 31]!;
      out[q + 22] = p[o + 32]!;
      out[q + 23] = 0;
    }
    this.area = area;
    return { data: out, count: this.count };
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
