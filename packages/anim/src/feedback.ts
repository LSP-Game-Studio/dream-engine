// 程序化的反馈层：俯视的竞技场游戏里，几百个小身体的"手感"大多不来自片段，而来自廉价的程序化反馈——
// 走路的颠、挨打的挤压和闪、出生的弹出、死亡的爆开、前摇和扑击、绕身转的兵器、被吸过来的拾取物。
// 这里把这些做成一件件可以单独用的小件，人形和非人形（土豆、史莱姆、蝙蝠）、蒙皮和刚体都适用：
// 每一件把自己的份额"加"进一个 BodyPose，最后 composeBodyMatrix 合成一个 4×4 世界矩阵交给实例。
//
// 约定：
// - 纯数据，不依赖 DOM / GPU；没有时钟、没有随机数，时间都由调用方以 dt 传进来。同样的输入序列得到同样的输出。
// - 每帧的路径不分配内存：状态是创建时分好的扁平对象，结果写进调用方给的 out。
// - 坐标：Y 朝上，平面是 XZ。朝向角 yaw：0 面朝 +Z，前方 = (sin yaw, cos yaw)。
// - 网格的原点在身体的底（脚底 / 贴地的那一点）：挤压、倾斜都以它为支点，挤扁的时候不离地。
// - 长度按 size（身体的高，米，缺省 1）缩放；比例（挤压、倾角）不缩放。
// - 方向参数（受击、扑击、击飞）是"力的去向"：从打的人指向挨打的人。不必是单位向量，全零表示没有方向。
//
// 一般用法（一个身体一份 FeedbackBody，也可以只挑其中几件）：
//   const fb = createFeedbackBody('hop', { size: 0.6 });
//   spawnBody(fb.life, 'pop');
//   每帧：const p = stepFeedbackBody(fb, vx, vz, dt);
//         composeBodyMatrix(p, x, 0, z, facing, 1, m); inst.setMatrix(m); inst.flash = p.flash; inst.dissolve = 1 - p.visible;
//   挨打：hitBody(fb.hit, dx, dz, 1)；死亡：killBody(fb.life, 'pop', dx, dz)，fb.life.done 之后删掉实例。

const TAU = Math.PI * 2;

function clampNum(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** 角度差折到 (−π, π] */
function wrapPi(a: number): number {
  a = a % TAU;
  if (a > Math.PI) a -= TAU;
  else if (a <= -Math.PI) a += TAU;
  return a;
}

/** 指数趋近的系数：每帧 x += (目标 − x) · k，时间常数 tau 秒 */
function follow(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau);
}

function easeOut(u: number): number {
  return 1 - (1 - u) * (1 - u);
}

function smooth(u: number): number {
  return u * u * (3 - 2 * u);
}

/** 回弹的缓出：u = 0..1，中途冲过 1 再回到 1。over 越大冲得越多（1.7 ≈ 冲过 10%） */
function backOut(u: number, over: number): number {
  const v = u - 1;
  return 1 + v * v * ((over + 1) * v + over);
}

// ───────────────────────── 弹簧 ─────────────────────────

/** 标量弹簧：位置和速度。别的件都由它搭成 */
export interface Spring {
  x: number;
  v: number;
}

export function createSpring(x = 0): Spring {
  return { x, v: 0 };
}

/** 离目标这么近、速度这么小，就当到了：直接落到目标上，之后不再算（静止的身体不花时间） */
const REST_EPS = 1e-5;

/**
 * 弹簧朝 target 走 dt 秒。freq 是固有频率（赫兹），damping 是阻尼比：1 = 临界阻尼（不冲过），
 * 小于 1 冲过再回来（0.3 晃好几下，0.6 冲过一点）。用解析解，任何 dt 都稳定，结果只取决于输入。
 * 返回新的位置。
 */
export function stepSpring(s: Spring, target: number, freq: number, damping: number, dt: number): number {
  const x0 = s.x - target;
  const v0 = s.v;
  if (x0 === 0 && v0 === 0) return s.x;
  if (!(dt > 0)) return s.x;
  const w = TAU * freq;
  let x: number;
  let v: number;
  if (damping < 0.9999) {
    const wd = w * Math.sqrt(1 - damping * damping);
    const e = Math.exp(-damping * w * dt);
    const c = Math.cos(wd * dt);
    const sn = Math.sin(wd * dt);
    const b = (v0 + damping * w * x0) / wd;
    x = e * (x0 * c + b * sn);
    v = e * ((-damping * w * x0 + wd * b) * c + (-damping * w * b - wd * x0) * sn);
  } else if (damping <= 1.0001) {
    const e = Math.exp(-w * dt);
    const b = v0 + w * x0;
    x = (x0 + b * dt) * e;
    v = (v0 - w * b * dt) * e;
  } else {
    const r = Math.sqrt(damping * damping - 1);
    const r1 = -w * (damping - r);
    const r2 = -w * (damping + r);
    const c2 = (v0 - r1 * x0) / (r2 - r1);
    const c1 = x0 - c2;
    const e1 = Math.exp(r1 * dt);
    const e2 = Math.exp(r2 * dt);
    x = c1 * e1 + c2 * e2;
    v = r1 * c1 * e1 + r2 * c2 * e2;
  }
  if (Math.abs(x) < REST_EPS && Math.abs(v) < REST_EPS * w) {
    x = 0;
    v = 0;
  }
  s.x = target + x;
  s.v = v;
  return s.x;
}

/**
 * 给弹簧一下：位置立刻挪 amount（立刻挤扁），速度加 velocity（甩出去）。
 * limit 把位置限制在 ±limit 内，vlimit 把速度限制在 ±vlimit 内：同一帧里挨好几下也有界，不会越叠越大。
 */
export function punch(s: Spring, amount: number, velocity = 0, limit = Infinity, vlimit = Infinity): void {
  s.x = clampNum(s.x + amount, -limit, limit);
  s.v = clampNum(s.v + velocity, -vlimit, vlimit);
}

// ───────────────────────── 输出：身体的姿态 ─────────────────────────

/**
 * 一个身体这一帧的程序化姿态。各件往里"加"：位移、倾斜、扭转相加，缩放的偏差相加，
 * scale 和 visible 相乘，flash 取绝对值大的。resetBodyPose 回到静止。
 */
export interface BodyPose {
  /** 位移（米，世界方向） */
  x: number;
  y: number;
  z: number;
  /**
   * 平面上的缩放：世界 XZ 里的对称 2×2（静止 = 1, 0, 1）。能表示沿任意水平方向的压扁 / 拉长，
   * 不随身体的朝向转（受击方向、速度方向都是世界方向）。几件叠在一起只是相加
   */
  sxx: number;
  sxz: number;
  szz: number;
  /** 竖直方向的缩放（静止 = 1） */
  sy: number;
  /** 整体缩放（出生、死亡用；静止 = 1，相乘） */
  scale: number;
  /** 倾斜：身体的上方朝世界 +X / +Z 倒了多少（弧度）。两个分量合成转轴 + 角度，大角度也成立（翻滚） */
  tiltX: number;
  tiltZ: number;
  /** 倾斜的支点离底多高（米；0 = 绕脚底倒，翻滚时设成身体中心） */
  pivotY: number;
  /** 绕 Y 的附加扭转（弧度，加在朝向上） */
  yaw: number;
  /** 闪 −1..1（同 Instance.flash：正 = 打中的亮闪，负 = 挨打的红闪） */
  flash: number;
  /** 可见度 0..1（1 = 完全可见；Instance.dissolve = 1 − visible） */
  visible: number;
}

export function createBodyPose(): BodyPose {
  return { x: 0, y: 0, z: 0, sxx: 1, sxz: 0, szz: 1, sy: 1, scale: 1, tiltX: 0, tiltZ: 0, pivotY: 0, yaw: 0, flash: 0, visible: 1 };
}

export function resetBodyPose(p: BodyPose): BodyPose {
  p.x = 0;
  p.y = 0;
  p.z = 0;
  p.sxx = 1;
  p.sxz = 0;
  p.szz = 1;
  p.sy = 1;
  p.scale = 1;
  p.tiltX = 0;
  p.tiltZ = 0;
  p.pivotY = 0;
  p.yaw = 0;
  p.flash = 0;
  p.visible = 1;
  return p;
}

/** 体积大致守恒的补偿：一个方向放大到 1 + q 时，另外两个方向各是 1/√(1+q) */
function compensate(q: number): number {
  return 1 / Math.sqrt(Math.max(0.05, 1 + q)) - 1;
}

/** 平面上沿单位方向 (dx, dz) 加 along、垂直方向加 across（缩放的偏差） */
export function addPlanarScale(p: BodyPose, dx: number, dz: number, along: number, across: number): void {
  const d = along - across;
  p.sxx += across + d * dx * dx;
  p.sxz += d * dx * dz;
  p.szz += across + d * dz * dz;
}

/** 竖直压扁（q < 0）/ 拉长（q > 0），水平方向按体积补偿 */
export function addSquashY(p: BodyPose, q: number): void {
  const w = compensate(q);
  p.sy += q;
  p.sxx += w;
  p.szz += w;
}

/** 沿水平单位方向 (dx, dz) 拉长（s > 0）/ 压扁（s < 0），另外两个方向按体积补偿 */
export function addStretch(p: BodyPose, dx: number, dz: number, s: number): void {
  const w = compensate(s);
  addPlanarScale(p, dx, dz, s, w);
  p.sy += w;
}

export function addFlash(p: BodyPose, f: number): void {
  if (Math.abs(f) > Math.abs(p.flash)) p.flash = f;
}

const MIN_SCALE = 0.04;
const MAX_SCALE = 3;

/** 把叠出来的结果收进合理范围：缩放的每个主轴在 [0.04, 3] 里（不会翻面、不会没厚度），闪和可见度在各自的范围里 */
export function clampBodyPose(p: BodyPose): BodyPose {
  const a = p.sxx;
  const b = p.sxz;
  const c = p.szz;
  const m = (a + c) * 0.5;
  const h = (a - c) * 0.5;
  const r = Math.sqrt(h * h + b * b);
  const l1 = m + r;
  const l2 = m - r;
  if (l1 > MAX_SCALE || l2 < MIN_SCALE) {
    const k1 = clampNum(l1, MIN_SCALE, MAX_SCALE);
    const k2 = clampNum(l2, MIN_SCALE, MAX_SCALE);
    // 主方向 (cos θ, sin θ)，θ = ½ atan2(2b, a − c)
    const t = 0.5 * Math.atan2(b, h);
    const co = Math.cos(t);
    const si = Math.sin(t);
    p.sxx = k1 * co * co + k2 * si * si;
    p.sxz = (k1 - k2) * co * si;
    p.szz = k1 * si * si + k2 * co * co;
  }
  p.sy = clampNum(p.sy, MIN_SCALE, MAX_SCALE);
  p.scale = clampNum(p.scale, 0, MAX_SCALE);
  p.flash = clampNum(p.flash, -1, 1);
  p.visible = clampNum(p.visible, 0, 1);
  return p;
}

/**
 * 合成世界矩阵（列主序，写进 out[o..o+16)）：
 *   平移(底 + 位移) · 倾斜(绕 pivotY) · 挤压(世界 XZ 的 2×2 和 sy) · 绕 Y 转(facing + yaw) · 等比缩放(baseScale × scale)
 * 先收一遍范围（clampBodyPose）。facing 按本模块的约定：0 面朝 +Z。
 */
export function composeBodyMatrix(p: BodyPose, baseX: number, baseY: number, baseZ: number, facing: number, baseScale: number, out: Float32Array | number[], o = 0): void {
  clampBodyPose(p);
  // 绕 Y：列 0 = (c, 0, −s)，列 2 = (s, 0, c)
  const yaw = facing + p.yaw;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  // A = S · Ry（S 对称：[[sxx, 0, sxz], [0, sy, 0], [sxz, 0, szz]]）
  const a00 = p.sxx * cy - p.sxz * sy;
  const a20 = p.sxz * cy - p.szz * sy;
  const a02 = p.sxx * sy + p.sxz * cy;
  const a22 = p.sxz * sy + p.szz * cy;
  const a11 = p.sy;
  // 倾斜：转轴 (tz, 0, −tx)/θ，角度 θ
  const tx = p.tiltX;
  const tz = p.tiltZ;
  const th = Math.sqrt(tx * tx + tz * tz);
  let r00 = 1, r01 = 0, r02 = 0, r10 = 0, r11 = 1, r12 = 0, r20 = 0, r21 = 0, r22 = 1;
  if (th > 1e-9) {
    const ax = tz / th;
    const az = -tx / th;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const k = 1 - c;
    r00 = c + k * ax * ax;
    r01 = -s * az;
    r02 = k * ax * az;
    r10 = s * az;
    r11 = c;
    r12 = -s * ax;
    r20 = r02;
    r21 = s * ax;
    r22 = c + k * az * az;
  }
  const g = baseScale * p.scale;
  // L = R · A · g（A 的第 1 行、第 1 列只有 a11）
  out[o] = (r00 * a00 + r02 * a20) * g;
  out[o + 1] = (r10 * a00 + r12 * a20) * g;
  out[o + 2] = (r20 * a00 + r22 * a20) * g;
  out[o + 3] = 0;
  out[o + 4] = r01 * a11 * g;
  out[o + 5] = r11 * a11 * g;
  out[o + 6] = r21 * a11 * g;
  out[o + 7] = 0;
  out[o + 8] = (r00 * a02 + r02 * a22) * g;
  out[o + 9] = (r10 * a02 + r12 * a22) * g;
  out[o + 10] = (r20 * a02 + r22 * a22) * g;
  out[o + 11] = 0;
  // 绕支点倾斜：平移再加 pivot · (上 − R·上)
  const pv = p.pivotY;
  out[o + 12] = baseX + p.x - pv * r01;
  out[o + 13] = baseY + p.y + pv * (1 - r11);
  out[o + 14] = baseZ + p.z - pv * r21;
  out[o + 15] = 1;
}

// ───────────────────────── 1 走法：只看速度 ─────────────────────────

/**
 * walk 走：一步一颠，重心左右换，前倾、加速时倾得更多
 * hop 蹦：落地压扁、起跳拉长；离地时间和速度成正比（跑得快蹦得远）
 * waddle 摇摆：左右晃着走（企鹅、土豆）
 * float 飘：慢慢上下浮，转弯时朝弯里压（蝙蝠、幽灵）
 * scuttle 爬：又快又碎的小颤（虫子）
 * charge 冲：顺着冲的方向拉得很长，急停时压扁；冲之前的蓄势用 windupBody
 */
export type GaitStyle = 'walk' | 'hop' | 'waddle' | 'float' | 'scuttle' | 'charge';

export interface GaitOptions {
  /** 身体的高（米），缺省 1 */
  size?: number;
  /** 整体的幅度系数，缺省 1 */
  amount?: number;
  /** 算"全速"的速度（米/秒，缺省按走法：walk 2、hop 2.5、waddle 1.5、float 2.5、scuttle 3、charge 7） */
  refSpeed?: number;
  /** 一个周期走多远（米；walk 是两步），缺省按走法和 size */
  stride?: number;
}

const GAIT_REF: Record<GaitStyle, number> = { walk: 2, hop: 2.5, waddle: 1.5, float: 2.5, scuttle: 3, charge: 7 };
const GAIT_STRIDE: Record<GaitStyle, number> = { walk: 1.1, hop: 1, waddle: 0.6, float: 1, scuttle: 0.16, charge: 1 };

export interface Gait {
  readonly style: GaitStyle;
  size: number;
  amount: number;
  refSpeed: number;
  stride: number;
  /** 步态的相位（周期数，0..1）。只按走过的路程累加，速度怎么变都连续 */
  phase: number;
  /** 自己的计时（float 的浮动用） */
  time: number;
  /** 平滑后的速度、加速度 */
  vx: number;
  vz: number;
  ax: number;
  az: number;
  /** 最近一次在动时的方向（单位向量） */
  dirX: number;
  dirZ: number;
  /** 动起来的程度 0..1：停下时淡到 0，所有起伏跟着收 */
  act: Spring;
  tiltX: Spring;
  tiltZ: Spring;
  /** 竖直的挤压（hop 的落地、起跳） */
  squash: Spring;
  /** 顺着速度的拉长（charge、float） */
  stretch: Spring;
  /** hop：在空中、这一跳过了多久、这一跳多长、落地后过了多久 */
  air: boolean;
  hopT: number;
  hopDur: number;
  groundT: number;
}

export function createGait(style: GaitStyle, o: GaitOptions = {}): Gait {
  const size = o.size ?? 1;
  return {
    style,
    size,
    amount: o.amount ?? 1,
    refSpeed: o.refSpeed ?? GAIT_REF[style] * Math.sqrt(size),
    stride: o.stride ?? GAIT_STRIDE[style] * size,
    phase: 0,
    time: 0,
    vx: 0,
    vz: 0,
    ax: 0,
    az: 0,
    dirX: 0,
    dirZ: 1,
    act: createSpring(),
    tiltX: createSpring(),
    tiltZ: createSpring(),
    squash: createSpring(),
    stretch: createSpring(),
    air: false,
    hopT: 0,
    hopDur: 0,
    groundT: 1,
  };
}

/** 速度、加速度低于这个就当零（落到精确的静止） */
const STILL = 1e-4;

/**
 * 按身体这一帧的平面速度（米/秒，世界方向）推进步态，把它的份额加进 out。
 * 停下来后所有起伏收回到零（float 的浮动除外：飘着的东西本来就一直在浮）。
 */
export function stepGait(g: Gait, vx: number, vz: number, dt: number, out: BodyPose): BodyPose {
  if (dt > 0) {
    const k = follow(dt, 0.06);
    let nvx = g.vx + (vx - g.vx) * k;
    let nvz = g.vz + (vz - g.vz) * k;
    if (Math.abs(nvx - vx) < STILL) nvx = vx;
    if (Math.abs(nvz - vz) < STILL) nvz = vz;
    const ka = follow(dt, 0.08);
    let ax = g.ax + ((nvx - g.vx) / dt - g.ax) * ka;
    let az = g.az + ((nvz - g.vz) / dt - g.az) * ka;
    if (Math.abs(ax) < STILL) ax = 0;
    if (Math.abs(az) < STILL) az = 0;
    g.vx = nvx;
    g.vz = nvz;
    g.ax = ax;
    g.az = az;
    g.time += dt;
  }
  const speed = Math.sqrt(g.vx * g.vx + g.vz * g.vz);
  if (speed > 1e-3) {
    g.dirX = g.vx / speed;
    g.dirZ = g.vz / speed;
  }
  const ref = g.refSpeed;
  const rel = Math.min(speed / ref, 1.5);
  // 步频随速度长得比线性慢（跑快了步子变大），不然快的时候碎得像抖
  g.phase += (speed / (g.stride * Math.max(1, Math.sqrt(speed / ref)))) * dt;
  g.phase -= Math.floor(g.phase);
  stepSpring(g.act, speed > 0.02 * ref ? Math.min(1, speed / (0.3 * ref)) : 0, 3, 1, dt);
  const A = g.act.x * g.amount;
  const size = g.size;
  const dx = g.dirX;
  const dz = g.dirZ;
  // 右手边（面朝 (dx, dz) 时）
  const rx = dz;
  const rz = -dx;
  const s = Math.sin(TAU * g.phase);
  const as = Math.abs(s);
  // 往加速度方向倾（转弯时朝弯里压，起步前倾、急停后仰），各走法的系数不同
  let lean = 0.012;
  let leanMax = 0.22;
  let fwd = 0.07;
  let tf = 3.2;
  let tz = 0.5;
  switch (g.style) {
    case 'hop':
      fwd = 0.06;
      break;
    case 'waddle':
      fwd = 0.04;
      lean = 0.008;
      break;
    case 'float':
      lean = 0.02;
      leanMax = 0.45;
      fwd = 0.14;
      tf = 1.4;
      tz = 0.4;
      break;
    case 'scuttle':
      lean = 0.004;
      leanMax = 0.08;
      fwd = 0.02;
      tf = 5;
      tz = 0.7;
      break;
    case 'charge':
      lean = 0.006;
      leanMax = 0.3;
      fwd = 0.12;
      tf = 4;
      tz = 0.45;
      break;
  }
  let lx = g.ax * lean;
  let lz = g.az * lean;
  const lm = Math.sqrt(lx * lx + lz * lz);
  if (lm > leanMax) {
    lx *= leanMax / lm;
    lz *= leanMax / lm;
  }
  const f = fwd * Math.min(rel, 1.2) * g.amount;
  out.tiltX += stepSpring(g.tiltX, (lx + dx * f) * g.amount, tf, tz, dt);
  out.tiltZ += stepSpring(g.tiltZ, (lz + dz * f) * g.amount, tf, tz, dt);

  switch (g.style) {
    case 'walk': {
      out.y += 0.045 * size * A * as;
      addSquashY(out, 0.07 * A * (as - 0.55));
      const sway = 0.06 * A * s;
      out.tiltX += rx * sway;
      out.tiltZ += rz * sway;
      out.yaw += 0.05 * A * Math.cos(TAU * g.phase);
      break;
    }
    case 'waddle': {
      out.y += 0.03 * size * A * as;
      const rock = 0.2 * A * s;
      out.tiltX += rx * rock;
      out.tiltZ += rz * rock;
      out.yaw += 0.12 * A * s;
      addSquashY(out, 0.05 * A * (as - 0.5));
      break;
    }
    case 'scuttle': {
      const p = TAU * g.phase;
      out.y += 0.018 * size * A * as;
      out.yaw += A * (0.07 * Math.sin(p * 1.7 + 1.1) + 0.04 * Math.sin(p * 3.1 + 0.3));
      const j = A * 0.05 * Math.sin(p * 2.3 + 2.0);
      out.tiltX += rx * j;
      out.tiltZ += rz * j;
      addSquashY(out, 0.06 * A * (as - 0.5));
      break;
    }
    case 'float': {
      const b = 0.5 + 0.5 * Math.sin(TAU * 0.45 * g.time);
      out.y += 0.08 * size * g.amount * b;
      addSquashY(out, 0.03 * g.amount * Math.sin(TAU * 0.45 * g.time + 1.2));
      addStretch(out, dx, dz, stepSpring(g.stretch, 0.08 * Math.min(rel, 1.2) * g.amount, 2, 0.6, dt));
      break;
    }
    case 'charge': {
      // 顺着速度拉长；急停（加速度和速度反向）压扁
      const brake = Math.min(0, g.ax * dx + g.az * dz);
      const target = (0.42 * Math.min(rel, 1.2) + clampNum(brake * 0.012, -0.3, 0)) * g.amount;
      addStretch(out, dx, dz, stepSpring(g.stretch, target, 4.5, 0.4, dt));
      out.y += 0.015 * size * A * as;
      break;
    }
    case 'hop': {
      // 落地 → 地上待一小会 → 起跳；这一跳多长在起跳时定下，所以速度怎么变都不会跳帧
      let target = 0;
      if (g.air) {
        g.hopT += dt;
        if (g.hopT >= g.hopDur) {
          g.air = false;
          g.groundT = 0;
          // 落地：不管空中拉得多长，直接压到这么扁
          g.squash.x = -Math.min(0.5, (0.15 + 0.8 * g.hopDur) * g.amount);
          g.squash.v = 0;
        }
      } else g.groundT += dt;
      const ground = 0.07;
      if (!g.air && g.groundT >= ground && speed > 0.12 * ref) {
        g.air = true;
        g.hopT = 0;
        g.hopDur = clampNum((0.2 * speed) / Math.sqrt(size), 0.18, 0.5);
        punch(g.squash, 0.1 * g.amount, 2.5 * g.amount, 0.5, 5);
      }
      if (g.air) {
        const u = g.hopT / g.hopDur;
        const h = (20 * g.hopDur * g.hopDur * size) / 8;
        out.y += 4 * h * u * (1 - u);
        // 上升和下落时拉长，顶点时圆
        target = 0.14 * g.amount * Math.abs(1 - 2 * u);
      } else if (speed > 0.12 * ref) {
        // 要起跳了：蹲一下
        target = -0.12 * g.amount * Math.min(1, g.groundT / ground);
      }
      addSquashY(out, stepSpring(g.squash, target, 6.5, 0.35, dt));
      break;
    }
  }
  return out;
}

// ───────────────────────── 2 受击 ─────────────────────────

export interface HitOptions {
  size?: number;
  /** 一下打满时沿打击方向压扁多少（比例），缺省 0.32 */
  squash?: number;
  /** 被推开多远（米 / 单位身高），缺省 0.07 */
  shove?: number;
  /** 往后仰多少（弧度），缺省 0.22；0 不仰 */
  tilt?: number;
  /** 闪多亮（带符号，同 Instance.flash），缺省 1 */
  flash?: number;
  /** 闪多久（秒），缺省 0.12 */
  flashTime?: number;
  /** 挤压回弹的频率（赫兹）和阻尼，缺省 5、0.32（冲过、回弹两三下） */
  freq?: number;
  damping?: number;
}

export interface HitReact {
  size: number;
  squash: number;
  shove: number;
  tilt: number;
  flash: number;
  flashTime: number;
  freq: number;
  damping: number;
  /** 平面缩放偏差的三个分量 + 竖直，各一根弹簧 */
  exx: Spring;
  exz: Spring;
  ezz: Spring;
  ey: Spring;
  ox: Spring;
  oz: Spring;
  tx: Spring;
  tz: Spring;
  /** 这一闪的峰值和过了多久 */
  flashPeak: number;
  flashT: number;
}

export function createHitReact(o: HitOptions = {}): HitReact {
  return {
    size: o.size ?? 1,
    squash: o.squash ?? 0.32,
    shove: o.shove ?? 0.07,
    tilt: o.tilt ?? 0.22,
    flash: o.flash ?? 1,
    flashTime: o.flashTime ?? 0.12,
    freq: o.freq ?? 5,
    damping: o.damping ?? 0.32,
    exx: createSpring(),
    exz: createSpring(),
    ezz: createSpring(),
    ey: createSpring(),
    ox: createSpring(),
    oz: createSpring(),
    tx: createSpring(),
    tz: createSpring(),
    flashPeak: 0,
    flashT: 1e9,
  };
}

const SHOVE_FREQ = 4;
const TILT_FREQ = 3.5;

/**
 * 挨了一下：沿 (dirX, dirZ)（力的去向）立刻压扁再弹回、往那边被推开几厘米、往那边仰、闪一下。strength 1 = 一般的一下。
 * 几帧里连挨好几下：每个量都有上限，叠起来有界、不抖。
 */
export function hitBody(h: HitReact, dirX: number, dirZ: number, strength = 1): void {
  const st = clampNum(strength, 0, 2);
  const len = Math.sqrt(dirX * dirX + dirZ * dirZ);
  const a = h.squash * st;
  if (len > 1e-6) {
    const dx = dirX / len;
    const dz = dirZ / len;
    // 沿方向 −a，垂直方向 +a/2，竖直 +a·0.35
    const across = a * 0.5;
    const d = -a - across;
    punch(h.exx, across + d * dx * dx, 0, 0.45);
    punch(h.exz, d * dx * dz, 0, 0.45);
    punch(h.ezz, across + d * dz * dz, 0, 0.45);
    punch(h.ey, a * 0.35, 0, 0.35);
    // 临界阻尼的弹簧被甩一下，最远到 v / (ω·e)
    const w = TAU * SHOVE_FREQ;
    const v = h.shove * h.size * st * w * Math.E;
    const lim = h.shove * h.size * 2;
    // 速度的上限是两下满力的一下：连挨几下推得远一点，但有界
    const vl = (v / Math.max(st, 1e-6)) * 2;
    punch(h.ox, 0, dx * v, lim, vl);
    punch(h.oz, 0, dz * v, lim, vl);
    const vt = h.tilt * st * TAU * TILT_FREQ * 0.75;
    const vtl = h.tilt * 2 * TAU * TILT_FREQ * 0.75;
    punch(h.tx, 0, dx * vt, 0.5, vtl);
    punch(h.tz, 0, dz * vt, 0.5, vtl);
  } else {
    // 没有方向：竖直压扁
    punch(h.ey, -a, 0, 0.45);
    const w = compensate(-a);
    punch(h.exx, w, 0, 0.45);
    punch(h.ezz, w, 0, 0.45);
  }
  const peak = h.flash * Math.min(1, 0.6 + 0.4 * st);
  if (h.flashT >= h.flashTime || Math.abs(peak) >= Math.abs(h.flashPeak)) h.flashPeak = peak;
  h.flashT = 0;
}

export function stepHit(h: HitReact, dt: number, out: BodyPose): BodyPose {
  const f = h.freq;
  const z = h.damping;
  out.sxx += stepSpring(h.exx, 0, f, z, dt);
  out.sxz += stepSpring(h.exz, 0, f, z, dt);
  out.szz += stepSpring(h.ezz, 0, f, z, dt);
  out.sy += stepSpring(h.ey, 0, f, z, dt);
  // 推开的距离按长度限制（状态本身也收回来，不会贴在上限上停一会）
  const lim = h.shove * h.size * 2;
  let ox = stepSpring(h.ox, 0, SHOVE_FREQ, 1, dt);
  let oz = stepSpring(h.oz, 0, SHOVE_FREQ, 1, dt);
  const om = Math.sqrt(ox * ox + oz * oz);
  if (om > lim) {
    const k = lim / om;
    ox *= k;
    oz *= k;
    h.ox.x = ox;
    h.oz.x = oz;
  }
  out.x += ox;
  out.z += oz;
  out.tiltX += stepSpring(h.tx, 0, TILT_FREQ, 0.45, dt);
  out.tiltZ += stepSpring(h.tz, 0, TILT_FREQ, 0.45, dt);
  if (h.flashT < h.flashTime) {
    // 前 40% 满亮，之后线性淡掉
    const u = h.flashT / h.flashTime;
    addFlash(out, h.flashPeak * (u < 0.4 ? 1 : (1 - u) / 0.6));
    h.flashT += dt;
  }
  return out;
}

// ───────────────────────── 3 出生和死亡 ─────────────────────────

/** pop 从地里弹出来（冲过一点再回）；drop 从上面掉下来，落地压扁 */
export type SpawnStyle = 'pop' | 'drop';
/** pop 先鼓一下再没了；shrink 缩没；squashFlat 拍扁在地上再淡掉；flyAway 顺着致命一击的方向打着转飞走、缩小 */
export type DeathStyle = 'pop' | 'shrink' | 'squashFlat' | 'flyAway';

export interface Life {
  /** alive 平常；spawning、dying 在演；gone 演完了，可以删掉实例 */
  state: 'alive' | 'spawning' | 'dying' | 'gone';
  style: SpawnStyle | DeathStyle;
  /** 这一段演完了（出生演完回到 alive；死亡演完是 gone） */
  done: boolean;
  t: number;
  size: number;
  dirX: number;
  dirZ: number;
  power: number;
}

export function createLife(size = 1): Life {
  return { state: 'alive', style: 'pop', done: true, t: 0, size, dirX: 0, dirZ: 0, power: 1 };
}

/** 各段的时长（秒） */
export const LIFE_DURATION: Readonly<Record<'spawnPop' | 'dropFall' | 'dropLand' | 'pop' | 'shrink' | 'squashFlat' | 'flyAway', number>> = {
  spawnPop: 0.42,
  dropFall: 0.36,
  dropLand: 0.42,
  pop: 0.2,
  shrink: 0.4,
  squashFlat: 1.0,
  flyAway: 0.7,
};

export function spawnBody(l: Life, style: SpawnStyle = 'pop'): void {
  l.state = 'spawning';
  l.style = style;
  l.done = false;
  l.t = 0;
}

/** 死。(dirX, dirZ) 是致命一击的去向（flyAway 往那边飞），strength 越大飞得越远 */
export function killBody(l: Life, style: DeathStyle = 'pop', dirX = 0, dirZ = 0, strength = 1): void {
  if (l.state === 'dying' || l.state === 'gone') return;
  const len = Math.sqrt(dirX * dirX + dirZ * dirZ);
  l.state = 'dying';
  l.style = style;
  l.done = false;
  l.t = 0;
  l.dirX = len > 1e-6 ? dirX / len : 0;
  l.dirZ = len > 1e-6 ? dirZ / len : 0;
  l.power = clampNum(strength, 0.2, 3);
}

/** 推进出生 / 死亡，把份额加进 out。返回 l.done */
export function stepLife(l: Life, dt: number, out: BodyPose): boolean {
  if (l.state === 'alive') return true;
  if (l.state === 'gone') {
    out.visible = 0;
    out.scale = 0;
    return true;
  }
  l.t += Math.max(0, dt);
  const t = l.t;
  const D = LIFE_DURATION;
  const size = l.size;
  if (l.state === 'spawning') {
    if (l.style === 'drop') {
      const fall = D.dropFall;
      if (t < fall) {
        const u = t / fall;
        out.y += 2.5 * size * (1 - u * u);
        addSquashY(out, 0.3 * u);
        out.visible *= Math.min(1, u * 12);
      } else {
        const tau = t - fall;
        const L = D.dropLand;
        const w = 1 - Math.min(1, tau / L);
        addSquashY(out, -0.42 * Math.exp(-5 * tau) * Math.cos(15 * tau) * w * w);
        if (tau >= L) l.done = true;
      }
    } else {
      const u = Math.min(1, t / D.spawnPop);
      out.scale *= Math.max(0, backOut(u, 2.2));
      addSquashY(out, 0.3 * Math.sin(Math.PI * u) * (1 - u));
      out.visible *= Math.min(1, u * 8);
      if (u >= 1) l.done = true;
    }
    if (l.done) l.state = 'alive';
    return l.done;
  }
  // 死亡
  let end = 1;
  switch (l.style) {
    case 'pop': {
      const T = D.pop;
      const u = Math.min(1, t / T);
      out.scale *= 1 + 0.45 * easeOut(Math.min(1, u / 0.7));
      addSquashY(out, 0.1 * Math.sin(Math.PI * Math.min(1, u / 0.7)));
      addFlash(out, 1);
      out.visible *= u < 0.7 ? 1 : 1 - (u - 0.7) / 0.3;
      end = T;
      break;
    }
    case 'shrink': {
      const T = D.shrink;
      const u = Math.min(1, t / T);
      out.scale *= (1 - u * u) * (1 + 0.8 * u);
      out.yaw += 5 * u * u;
      if (u >= 1) out.visible = 0;
      end = T;
      break;
    }
    case 'squashFlat': {
      const T = D.squashFlat;
      const flat = Math.min(1, t / 0.1);
      const e = backOut(flat, 1.6);
      out.sy += -0.86 * e;
      out.sxx += 0.55 * e;
      out.szz += 0.55 * e;
      addFlash(out, t < 0.08 ? 0.8 : 0);
      if (t > 0.5) out.visible *= Math.max(0, 1 - (t - 0.5) / (T - 0.5));
      end = T;
      break;
    }
    case 'flyAway': {
      const T = D.flyAway;
      const tt = Math.min(t, T);
      const u = tt / T;
      const v = 6 * l.power * size;
      out.x += l.dirX * v * tt;
      out.z += l.dirZ * v * tt;
      out.y += Math.max(0, 6 * size * tt - 0.5 * 16 * size * tt * tt);
      // 绕身体中心朝飞的方向翻滚；没有方向时只转
      const spin = 13 * tt;
      out.tiltX += l.dirX * spin;
      out.tiltZ += l.dirZ * spin;
      out.pivotY = 0.5 * size;
      out.yaw += 9 * tt;
      out.scale *= 1 - 0.85 * u * u;
      out.visible *= u < 0.7 ? 1 : 1 - (u - 0.7) / 0.3;
      addFlash(out, t < 0.1 ? 1 : 0);
      end = T;
      break;
    }
  }
  if (t >= end) {
    l.done = true;
    l.state = 'gone';
    out.visible = 0;
  }
  return l.done;
}

// ───────────────────────── 4 出手：前摇和扑出 ─────────────────────────

export interface Act {
  size: number;
  /** 在蓄势（windupBody 之后、releaseBody 之前） */
  winding: boolean;
  t: number;
  duration: number;
  dirX: number;
  dirZ: number;
  /** 前摇的警示闪的峰值（带符号；0 不闪） */
  warn: number;
  /** 前摇的目标往这些弹簧上走，扑出时弹簧被甩一下，所以两段之间是连着的 */
  leanX: Spring;
  leanZ: Spring;
  sq: Spring;
  st: Spring;
  ox: Spring;
  oz: Spring;
}

export function createAct(size = 1): Act {
  return {
    size,
    winding: false,
    t: 0,
    duration: 0.5,
    dirX: 0,
    dirZ: 1,
    warn: 0,
    leanX: createSpring(),
    leanZ: createSpring(),
    sq: createSpring(),
    st: createSpring(),
    ox: createSpring(),
    oz: createSpring(),
  };
}

/**
 * 前摇：duration 秒里往 (dirX, dirZ) 的反方向后仰、蹲下、稍往后缩，末尾抖一抖；warn ≠ 0 时闪一个逐渐变亮的警示（缺省 −0.7，红）。
 * 到时间之后保持在蓄满的姿势，直到 releaseBody。
 */
export function windupBody(a: Act, duration: number, dirX: number, dirZ: number, warn = -0.7): void {
  const len = Math.sqrt(dirX * dirX + dirZ * dirZ);
  if (len > 1e-6) {
    a.dirX = dirX / len;
    a.dirZ = dirZ / len;
  }
  a.winding = true;
  a.t = 0;
  a.duration = Math.max(0.05, duration);
  a.warn = warn;
}

/** 扑出：顺着 (dirX, dirZ) 拉长、往前冲一下（缺省用前摇的方向）、前倾，再弹回原样 */
export function releaseBody(a: Act, dirX = a.dirX, dirZ = a.dirZ, strength = 1): void {
  const len = Math.sqrt(dirX * dirX + dirZ * dirZ);
  if (len > 1e-6) {
    a.dirX = dirX / len;
    a.dirZ = dirZ / len;
  }
  a.winding = false;
  const st = clampNum(strength, 0, 2);
  // 拉长从前摇的压扁直接翻过来
  punch(a.st, 0.5 * st, 0, 0.6);
  punch(a.sq, 0.15 * st, 0, 0.4);
  const v = 0.28 * a.size * st * TAU * 4 * Math.E * 0.6;
  const vl = 0.28 * a.size * 2 * TAU * 4 * Math.E * 0.6;
  punch(a.ox, 0, a.dirX * v, 0.6 * a.size, vl);
  punch(a.oz, 0, a.dirZ * v, 0.6 * a.size, vl);
  const vt = 0.3 * st * TAU * 3;
  punch(a.leanX, 0, a.dirX * vt, 0.6, 0.6 * TAU * 3);
  punch(a.leanZ, 0, a.dirZ * vt, 0.6, 0.6 * TAU * 3);
}

export function stepAct(a: Act, dt: number, out: BodyPose): BodyPose {
  let lean = 0;
  let sq = 0;
  let back = 0;
  if (a.winding) {
    a.t += Math.max(0, dt);
    const u = Math.min(1, a.t / a.duration);
    const e = easeOut(u);
    lean = -0.32 * e;
    sq = -0.24 * e;
    back = -0.08 * e * a.size;
    // 末尾抖：快到的时候越抖越厉害
    if (u > 0.6) out.yaw += 0.05 * ((u - 0.6) / 0.4) * Math.sin(a.t * 70);
    if (a.warn !== 0) addFlash(out, a.warn * u * u * (0.8 + 0.2 * Math.sin(a.t * 40)));
  }
  const fl = a.winding ? 7 : 3.5;
  out.tiltX += stepSpring(a.leanX, a.dirX * lean, fl, a.winding ? 0.8 : 0.45, dt);
  out.tiltZ += stepSpring(a.leanZ, a.dirZ * lean, fl, a.winding ? 0.8 : 0.45, dt);
  addSquashY(out, stepSpring(a.sq, sq, a.winding ? 7 : 5, a.winding ? 0.8 : 0.4, dt));
  addStretch(out, a.dirX, a.dirZ, stepSpring(a.st, 0, 5, 0.42, dt));
  out.x += stepSpring(a.ox, a.dirX * back, 4, a.winding ? 1 : 0.75, dt);
  out.z += stepSpring(a.oz, a.dirZ * back, 4, a.winding ? 1 : 0.75, dt);
  return out;
}

// ───────────────────────── 一个身体的全套 ─────────────────────────

export interface FeedbackBodyOptions extends GaitOptions {
  hit?: HitOptions;
}

/** 一个身体用的全套：步态、受击、出手、生死，加一份输出 */
export interface FeedbackBody {
  gait: Gait;
  hit: HitReact;
  act: Act;
  life: Life;
  pose: BodyPose;
}

export function createFeedbackBody(style: GaitStyle, o: FeedbackBodyOptions = {}): FeedbackBody {
  const size = o.size ?? 1;
  return {
    gait: createGait(style, o),
    hit: createHitReact({ size, ...o.hit }),
    act: createAct(size),
    life: createLife(size),
    pose: createBodyPose(),
  };
}

/** 推进全套，返回 fb.pose（同一个对象，每帧改写） */
export function stepFeedbackBody(fb: FeedbackBody, vx: number, vz: number, dt: number): BodyPose {
  const p = resetBodyPose(fb.pose);
  // 死了不再走路（飞走、拍扁时不该还在颠）
  if (fb.life.state === 'dying' || fb.life.state === 'gone') stepGait(fb.gait, 0, 0, dt, p);
  else stepGait(fb.gait, vx, vz, dt, p);
  stepAct(fb.act, dt, p);
  stepHit(fb.hit, dt, p);
  stepLife(fb.life, dt, p);
  return clampBodyPose(p);
}

// ───────────────────────── 5 绕身的兵器 ─────────────────────────

export interface OrbitSlot {
  /** 这一格算不算在用（下标 < count） */
  active: boolean;
  /** 绕主人的角度（同 yaw 的约定）、它的角速度 */
  angle: number;
  av: number;
  /** 兵器自己的朝向、角速度 */
  facing: number;
  fv: number;
  /** 瞄的目标（hasAim = false 时朝外） */
  hasAim: boolean;
  aimX: number;
  aimZ: number;
  /** 挥：进行中、过了多久、多长、弧（0 = 直刺）、目标 */
  swinging: boolean;
  swingT: number;
  swingDur: number;
  arc: number;
  swingX: number;
  swingZ: number;
  /** 挥的时候举多高（米，0 = 平着挥） */
  lift: number;
  /** 后坐：沿枪管往后的位移（米） */
  kick: Spring;
  /** 输出：世界位置、朝向（yaw）、抬头（后坐时枪口上扬，弧度）、伸出的程度 0..1 */
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  reach: number;
}

export interface OrbitOptions {
  /** 离主人多远（米），缺省 0.9 */
  radius?: number;
  /** 离地多高（米），缺省 0.6 */
  height?: number;
  /** 上下浮动的幅度（米），缺省 0.04 */
  bob?: number;
  /** 整圈转动的角速度（弧度/秒），缺省 0：各格待在原位 */
  spin?: number;
  /** 瞄准时最多从自己的位置往目标那边挪多少（占相邻两格间隔一半的比例），缺省 0.8 */
  shift?: number;
}

export interface Orbit {
  slots: OrbitSlot[];
  count: number;
  radius: number;
  height: number;
  bob: number;
  spin: number;
  shift: number;
  time: number;
}

function createSlot(): OrbitSlot {
  return {
    active: false,
    angle: 0,
    av: 0,
    facing: 0,
    fv: 0,
    hasAim: false,
    aimX: 0,
    aimZ: 0,
    swinging: false,
    swingT: 0,
    swingDur: 0.3,
    arc: 0,
    swingX: 0,
    swingZ: 0,
    lift: 0,
    kick: createSpring(),
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    reach: 0,
  };
}

/** maxSlots 是最多几格（格子一次分好，之后不再分配） */
export function createOrbit(maxSlots = 8, o: OrbitOptions = {}): Orbit {
  const slots: OrbitSlot[] = [];
  for (let i = 0; i < maxSlots; i++) slots.push(createSlot());
  return { slots, count: 0, radius: o.radius ?? 0.9, height: o.height ?? 0.6, bob: o.bob ?? 0.04, spin: o.spin ?? 0, shift: o.shift ?? 0.8, time: 0 };
}

/** 第 i 格瞄准世界里的 (x, z) */
export function aimSlot(o: Orbit, i: number, x: number, z: number): void {
  const s = o.slots[i];
  if (!s) return;
  s.hasAim = true;
  s.aimX = x;
  s.aimZ = z;
}

export function clearAim(o: Orbit, i: number): void {
  const s = o.slots[i];
  if (s) s.hasAim = false;
}

/**
 * 近战的一下：伸到 (x, z) 再收回来，duration 秒（缺省 0.3）。arc = 0 直刺；arc ≠ 0 是绕主人扫过的一刀，
 * 扫过的角度是 arc（弧度，正负决定方向），中间经过目标。
 * lift > 0 是"举起来再砸下去"：前两成的时间举到 lift 米高（兵器往后仰），接着砸到贴地（往前栽），落地的那一刻正好伸到头，
 * 然后收回来。lift = 0（缺省）和原来一样平着挥。arc 和 lift 可以一起用（斜着劈下来）。
 */
export function swingSlot(o: Orbit, i: number, x: number, z: number, duration = 0.3, arc = 0, lift = 0): void {
  const s = o.slots[i];
  if (!s) return;
  s.swinging = true;
  s.swingT = 0;
  s.swingDur = Math.max(0.05, duration);
  s.arc = arc;
  s.lift = Math.max(0, lift);
  s.swingX = x;
  s.swingZ = z;
}

/** 开枪的后坐：沿枪管往后弹一下再回来。strength 1 ≈ 退 0.12 米 */
export function kickSlot(o: Orbit, i: number, strength = 1): void {
  const s = o.slots[i];
  if (!s) return;
  punch(s.kick, 0, 0.12 * clampNum(strength, 0, 2) * TAU * 9 * 1.6, 0.3, 0.24 * TAU * 9 * 1.6);
}

/** 挥出去的程度：前 35% 快速伸出，之后慢慢收回 */
/** 举起来的挥：举到头的时刻、砸到底的时刻（占整个挥的比例；砸到底 = swingReach 伸到头） */
const SWING_RAISE = 0.2;
const SWING_HIT = 0.35;

function swingReach(u: number): number {
  return u < 0.35 ? easeOut(u / 0.35) : 1 - smooth((u - 0.35) / 0.65);
}

/**
 * 推进各格：count 格均匀排在主人 (ownerX, ownerY, ownerZ) 周围。count 变了，原来的格子顺着弹簧滑到新的位置（不跳），
 * 新的格子从自己的位置出现。结果写在 o.slots[i] 的 x / y / z / yaw / pitch / reach。
 */
export function stepOrbit(o: Orbit, ownerX: number, ownerY: number, ownerZ: number, count: number, dt: number): void {
  const n = Math.max(0, Math.min(count, o.slots.length));
  o.count = n;
  o.time += Math.max(0, dt);
  const base = o.spin * o.time;
  const maxShift = n > 0 ? ((Math.PI / n) * o.shift) : 0;
  for (let i = 0; i < o.slots.length; i++) {
    const s = o.slots[i]!;
    if (i >= n) {
      s.active = false;
      continue;
    }
    const home = base + (TAU * i) / n;
    let want = home;
    if (s.hasAim) {
      const phi = Math.atan2(s.aimX - ownerX, s.aimZ - ownerZ);
      want = home + clampNum(wrapPi(phi - home), -maxShift, maxShift);
    }
    if (!s.active) {
      s.active = true;
      s.angle = want;
      s.av = 0;
      s.facing = want;
      s.fv = 0;
    }
    // 角度弹簧：按最近的一圈算差
    const tmp = SCRATCH_SPRING;
    tmp.x = wrapPi(s.angle - want);
    tmp.v = s.av;
    stepSpring(tmp, 0, 3, 0.9, dt);
    s.angle = want + tmp.x;
    s.av = tmp.v;
    const r = o.radius;
    let px = ownerX + r * Math.sin(s.angle);
    let pz = ownerZ + r * Math.cos(s.angle);
    let wantFacing = s.angle;
    if (s.hasAim) wantFacing = Math.atan2(s.aimX - px, s.aimZ - pz);
    s.reach = 0;
    let liftY = 0;
    let liftPitch = 0;
    if (s.swinging) {
      s.swingT += Math.max(0, dt);
      const u = Math.min(1, s.swingT / s.swingDur);
      const e = swingReach(u);
      s.reach = e;
      const tx = s.swingX - ownerX;
      const tz = s.swingZ - ownerZ;
      const dist = Math.sqrt(tx * tx + tz * tz);
      if (s.arc === 0) {
        // 直刺：从格子的位置往目标伸（不越过目标）
        const ex = s.swingX - px;
        const ez = s.swingZ - pz;
        wantFacing = Math.atan2(ex, ez);
        px += ex * e;
        pz += ez * e;
      } else {
        // 扫：绕主人从目标的一侧扫到另一侧，半径从格子伸到目标的距离
        const phi = Math.atan2(tx, tz);
        const a = phi + s.arc * (0.5 - smooth(Math.min(1, u / 0.5)));
        const rr = r + (Math.max(dist, r) - r) * e;
        px = ownerX + rr * Math.sin(a);
        pz = ownerZ + rr * Math.cos(a);
        wantFacing = a;
      }
      if (s.lift > 0) {
        // 举（0 → SWING_RAISE）、砸（→ SWING_HIT，落到贴地）、收
        const low = -(o.height - 0.12);
        if (u < SWING_RAISE) {
          const k = easeOut(u / SWING_RAISE);
          liftY = s.lift * k;
          liftPitch = 0.7 * k;
        } else if (u < SWING_HIT) {
          const k = (u - SWING_RAISE) / (SWING_HIT - SWING_RAISE);
          const kk = k * k;
          liftY = s.lift + (low - s.lift) * kk;
          liftPitch = 0.7 - 1.7 * kk;
        } else {
          const k = smooth((u - SWING_HIT) / (1 - SWING_HIT));
          liftY = low * (1 - k);
          liftPitch = -1.0 * (1 - k);
        }
      }
      if (u >= 1) s.swinging = false;
    }
    const fTmp = SCRATCH_SPRING;
    fTmp.x = wrapPi(s.facing - wantFacing);
    fTmp.v = s.fv;
    // 挥的时候朝向几乎跟死，平时慢一点转
    stepSpring(fTmp, 0, s.swinging ? 14 : 5, 0.85, dt);
    s.facing = wrapPi(wantFacing + fTmp.x);
    s.fv = fTmp.v;
    const k = stepSpring(s.kick, 0, 9, 0.55, dt);
    const fx = Math.sin(s.facing);
    const fz = Math.cos(s.facing);
    s.x = px - fx * k;
    s.z = pz - fz * k;
    s.y = ownerY + o.height + o.bob * Math.sin(TAU * 0.7 * o.time + i * 1.3) + liftY;
    s.yaw = s.facing;
    s.pitch = clampNum(k * 2.5, -0.5, 0.8) + liftPitch;
  }
}

const SCRATCH_SPRING: Spring = { x: 0, v: 0 };

// ───────────────────────── 6 拾取物 ─────────────────────────

export interface Magnet {
  x: number;
  y: number;
  z: number;
  speed: number;
  /** 到了（位置已经落在目标上） */
  done: boolean;
}

export function createMagnet(x = 0, y = 0, z = 0): Magnet {
  return { x, y, z, speed: 0, done: false };
}

export function resetMagnet(m: Magnet, x: number, y: number, z: number): void {
  m.x = x;
  m.y = y;
  m.z = z;
  m.speed = 0;
  m.done = false;
}

/**
 * 往一个会动的目标吸：从静止开始越来越快（accel 米/秒²，缺省 40；最快 maxSpeed，缺省 30），
 * 每帧最多走到目标，绝不越过。到了返回 true（m.done）。
 */
export function stepMagnet(m: Magnet, tx: number, ty: number, tz: number, dt: number, accel = 40, maxSpeed = 30): boolean {
  if (m.done) {
    m.x = tx;
    m.y = ty;
    m.z = tz;
    return true;
  }
  if (!(dt > 0)) return false;
  m.speed = Math.min(maxSpeed, m.speed + accel * dt);
  const dx = tx - m.x;
  const dy = ty - m.y;
  const dz = tz - m.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const step = m.speed * dt;
  if (step >= d) {
    m.x = tx;
    m.y = ty;
    m.z = tz;
    m.done = true;
    return true;
  }
  const k = step / d;
  m.x += dx * k;
  m.y += dy * k;
  m.z += dz * k;
  return false;
}

/** 地上的物件：慢慢上下浮、自转。time 是秒，seed 错开相位（同一时刻掉的一堆不齐步）。加进 out */
export function idleItem(time: number, seed: number, out: BodyPose, size = 1): BodyPose {
  out.y += 0.06 * size * (0.5 + 0.5 * Math.sin(TAU * 0.8 * time + seed * 2.3));
  out.yaw += 1.8 * time + seed;
  return out;
}
