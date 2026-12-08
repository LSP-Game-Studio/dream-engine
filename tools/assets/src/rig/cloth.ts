// 生成角色的布料权重：长袍的下摆挂到标准骨架的四条下摆弹簧链上（skirt_f / skirt_l / skirt_b / skirt_r），
// 另有一道检查：绑在胳膊上、却离胳膊很远的顶点（垂在手边的腰带头、衣角——绑骨模型常把它们绑到胳膊上）。
//
// 下摆的做法（在重绑之后、静止姿势里算；单位米，k = 身高 / 1.75）：
//   1. 下摆的下沿 hem：从裆往下每 2 cm 切一层 4 cm 厚的片，看两腿之间那一条（|x| 小于腿轴间距的三分之一）上有没有离腿够远的顶点——
//      裤子在裆以下这里是空的，袍子的前后片横着跨过去；连着往下数到没有为止（允许断两层）。meta.json 可以直接写 hem 覆盖。
//   2. 关节：每条链两节，_1 在腰（骨盆往下 2 cm），_2 在腰和下沿的正中，末端（弹簧链的 tip）在下沿；
//      前后左右各一条，贴着网格在那个方向的外沿往里 1 cm。
//   3. 权重：顶点离最近一条腿的轴越远，越多地交给下摆（贴着腿的照旧跟腿走，两腿之间、袍子外沿的跟下摆走）；
//      腰带以上淡出。交给下摆的那一份按方位角在相邻两条链之间插值，按高度在骨盆 → _1 → _2 之间插值。
//      归一后取前 4 个影响。
// 运行时 rig.json 的 springs 列出这四条链，spring.ts 模拟它们（腿是胶囊碰撞体，不让下摆穿腿）。
import type { Vec3 } from '@dream/format';
import type { HumanoidJointName, Landmarks } from '@dream/anim';

/** meta.json 的 cloth */
export interface ClothSpec {
  /** 长袍的下摆：true 自动找下沿；写对象可以给下沿的高度（米，离地） */
  skirt?: boolean | { hem?: number; stiffness?: number; damping?: number };
  /** 胳膊上的离群顶点：'report'（缺省，只打印）或 'fix'（改绑到最近的躯干、腿上的关节） */
  strayArms?: 'report' | 'fix';
}

export function parseCloth(raw: unknown, who = 'meta.json'): ClothSpec | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${who}：cloth 要是对象`);
  const o = raw as Record<string, unknown>;
  const out: ClothSpec = {};
  for (const key of Object.keys(o)) if (key !== 'skirt' && key !== 'strayArms' && key !== 'note') throw new Error(`${who}：cloth 不认识的字段 ${key}`);
  if (o.skirt !== undefined) {
    if (typeof o.skirt === 'boolean') out.skirt = o.skirt;
    else if (typeof o.skirt === 'object' && o.skirt !== null) {
      const s = o.skirt as Record<string, unknown>;
      const num = (k: string): number | undefined => {
        if (s[k] === undefined) return undefined;
        if (typeof s[k] !== 'number' || !Number.isFinite(s[k])) throw new Error(`${who}：cloth.skirt.${k} 要是数`);
        return s[k] as number;
      };
      const hem = num('hem');
      const stiffness = num('stiffness');
      const damping = num('damping');
      out.skirt = { ...(hem !== undefined ? { hem } : {}), ...(stiffness !== undefined ? { stiffness } : {}), ...(damping !== undefined ? { damping } : {}) };
    } else throw new Error(`${who}：cloth.skirt 要是 true / false 或对象`);
  }
  if (o.strayArms !== undefined) {
    if (o.strayArms !== 'report' && o.strayArms !== 'fix') throw new Error(`${who}：cloth.strayArms 要是 report 或 fix`);
    out.strayArms = o.strayArms;
  }
  return out;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** 点到线段的距离 */
export function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / len2)) : 0;
  const q: Vec3 = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
  const d = sub(p, q);
  return Math.sqrt(dot(d, d));
}

const ARM_JOINTS = ['upperarm', 'lowerarm', 'hand', 'fingers', 'thumb'].flatMap((n) => [`${n}_l`, `${n}_r`]) as HumanoidJointName[];

/** 两条腿的轴（大腿、小腿两段）和按高度插值的腿粗 */
interface Legs {
  segments: [Vec3, Vec3][];
  /** 某个高度上腿的半径估计（大腿根粗、脚踝细） */
  radius(y: number): number;
  thighY: number;
  footY: number;
}

function legs(L: Landmarks, k: number): Legs {
  const need = (n: HumanoidJointName): Vec3 => {
    const p = L[n];
    if (!p) throw new Error(`布料权重要关节 ${n} 的位置`);
    return p;
  };
  const segments: [Vec3, Vec3][] = [];
  for (const s of ['l', 'r'] as const) {
    segments.push([need(`thigh_${s}`), need(`calf_${s}`)]);
    segments.push([need(`calf_${s}`), need(`foot_${s}`)]);
  }
  const thighY = (need('thigh_l')[1] + need('thigh_r')[1]) / 2;
  const footY = (need('foot_l')[1] + need('foot_r')[1]) / 2;
  return {
    segments,
    thighY,
    footY,
    radius: (y) => (0.05 + 0.035 * smooth(footY, thighY, y)) * k,
  };
}

function legDistance(p: Vec3, lg: Legs): number {
  let d = Infinity;
  for (const [a, b] of lg.segments) d = Math.min(d, segmentDistance(p, a, b));
  return d;
}

export interface SkirtFit {
  /** 下沿离地的高度 */
  hem: number;
  /** 腰（_1 所在的高度） */
  waist: number;
  /** 八个下摆关节的位置（加进 fitHumanoid 的参考点） */
  landmarks: Partial<Record<HumanoidJointName, Vec3>>;
  /** 四条链的末端偏移（_2 → 下沿），写进 rig.json 的 springs */
  tips: Record<'skirt_f' | 'skirt_b' | 'skirt_l' | 'skirt_r', Vec3>;
  /** 自动找下沿时每层两腿之间那一条上"袍子顶点"的占比（从裆往下），给人看的 */
  profile: { y: number; fraction: number }[];
}

/**
 * 量下摆：下沿、八个关节的位置、四条链的末端。
 * positions 是重绑后（缩放、落地之后）的顶点；skip[v] 为真的顶点（胳膊上的）不参与量。
 */
export function fitSkirt(positions: Float32Array, skip: Uint8Array, L: Landmarks, height: number, hemOverride?: number): SkirtFit {
  const k = height / 1.75;
  const lg = legs(L, k);
  const hips = L.hips;
  if (!hips) throw new Error('布料权重要 hips 的位置');
  const waist = hips[1] - 0.02 * k;
  const n = positions.length / 3;
  const P = (v: number): Vec3 => [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];

  // —— 下沿 ——
  // 两腿之间那一条（|x| 小于腿轴间距的三分之一）：裤子在裆以下这里是空的，袍子的前后片横着跨过去。
  // 一层（4 cm 厚，每 2 cm 一层）里这一条上有离腿够远的顶点（前片或后片），这一层就还是袍子；允许断两层（减面后网格稀）
  const step = 0.02 * k;
  const hx = Math.abs((L.thigh_l?.[0] ?? 0.09) - (L.thigh_r?.[0] ?? -0.09)) / 2;
  const strip = Math.max(0.02 * k, hx * 0.35);
  const start = lg.thighY - 0.1 * k;
  const profile: { y: number; fraction: number }[] = [];
  let hem = hemOverride;
  if (hem === undefined) {
    hem = start;
    let misses = 0;
    for (let y = start; y > lg.footY; y -= step) {
      let total = 0;
      let cloth = 0;
      for (let v = 0; v < n; v++) {
        if (skip[v]) continue;
        const p = P(v);
        if (p[1] > y || p[1] <= y - 2 * step || Math.abs(p[0]) > strip) continue;
        total++;
        if (legDistance(p, lg) > lg.radius(p[1]) + 0.01 * k) cloth++;
      }
      profile.push({ y, fraction: total ? cloth / total : 0 });
      if (cloth >= 1) {
        hem = y - step;
        misses = 0;
      } else if (++misses > 2) break;
    }
  }
  if (!(hem < Math.min(waist - 0.1 * k, start - step / 2))) throw new Error(`下摆太短（下沿 ${hem.toFixed(2)} 米、腰 ${waist.toFixed(2)} 米）：这件衣服不是长袍？meta.json 的 cloth.skirt 去掉，或写 hem`);
  const mid = (waist + hem) / 2;

  // —— 关节：贴着网格在各方向的外沿 ——
  // 某个高度附近（±4 cm）、在方向 dir 的那一侧窄条里（另一根轴 ±8 cm）的最远点
  const extent = (y: number, axis: 0 | 2, sign: 1 | -1): number => {
    const other = axis === 0 ? 2 : 0;
    let best = 0;
    for (let v = 0; v < n; v++) {
      if (skip[v]) continue;
      const p = P(v);
      if (Math.abs(p[1] - y) > 0.04 * k || Math.abs(p[other]) > 0.08 * k) continue;
      best = Math.max(best, sign * p[axis]);
    }
    return Math.max(best - 0.01 * k, 0.06 * k);
  };
  const landmarks: Partial<Record<HumanoidJointName, Vec3>> = {};
  const tips = {} as SkirtFit['tips'];
  const dirs = [
    ['skirt_f', 2, 1],
    ['skirt_b', 2, -1],
    ['skirt_l', 0, 1],
    ['skirt_r', 0, -1],
  ] as const;
  for (const [name, axis, sign] of dirs) {
    const at = (y: number): Vec3 => {
      const r = sign * extent(y, axis, sign);
      return axis === 0 ? [r, y, 0] : [0, y, r];
    };
    const j1 = at(waist);
    const j2 = at(mid);
    const end = at(Math.max(hem, lg.footY));
    end[1] = hem;
    landmarks[`${name}_1` as HumanoidJointName] = j1;
    landmarks[`${name}_2` as HumanoidJointName] = j2;
    tips[name] = sub(end, j2);
  }
  return { hem, waist, landmarks, tips, profile };
}

/**
 * 把下摆的权重叠到已有的权重上（就地改 joints / weights，每个顶点 4 个影响）。
 * index 是标准关节名 → 下标；positions 同 fitSkirt。返回交给下摆超过一半的顶点数。
 */
export function applySkirtWeights(
  positions: Float32Array,
  joints: Uint16Array,
  weights: Float32Array,
  skip: Uint8Array,
  L: Landmarks,
  fit: SkirtFit,
  index: Record<HumanoidJointName, number>,
  height: number,
): number {
  const k = height / 1.75;
  const lg = legs(L, k);
  const n = positions.length / 3;
  // 方位角 0 = 正前（+Z），90° = 角色左边（+X），按 前 → 左 → 后 → 右 一圈
  const ring = ['skirt_f', 'skirt_l', 'skirt_b', 'skirt_r'] as const;
  let moved = 0;
  const acc = new Map<number, number>();
  for (let v = 0; v < n; v++) {
    if (skip[v]) continue;
    const p: Vec3 = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    if (p[1] > fit.waist + 0.03 * k || p[1] < fit.hem - 0.04 * k) continue;
    // 腰带以上淡出；离腿越远越多交给下摆
    const vertical = 1 - smooth(fit.waist - 0.1 * k, fit.waist + 0.02 * k, p[1]);
    const r = lg.radius(p[1]);
    const s = vertical * smooth(r + 0.005 * k, r + 0.06 * k, legDistance(p, lg));
    if (s <= 0.01) continue;
    if (s > 0.5) moved++;
    acc.clear();
    for (let c = 0; c < 4; c++) {
      const w = weights[v * 4 + c]!;
      if (w > 0) acc.set(joints[v * 4 + c]!, (acc.get(joints[v * 4 + c]!) ?? 0) + w * (1 - s));
    }
    const add = (j: number, w: number): void => {
      if (w > 0) acc.set(j, (acc.get(j) ?? 0) + w);
    };
    const az = Math.atan2(p[0], p[2]); // −π..π，0 正前
    const u = (((az / (Math.PI / 2)) % 4) + 4) % 4; // 0..4：0 前、1 左、2 后、3 右
    const i0 = Math.floor(u) % 4;
    const i1 = (i0 + 1) % 4;
    const f = u - Math.floor(u);
    const t = Math.min(1, Math.max(0, (fit.waist - p[1]) / (fit.waist - fit.hem)));
    for (const [chain, cw] of [
      [ring[i0]!, 1 - f],
      [ring[i1]!, f],
    ] as const) {
      const j1 = index[`${chain}_1` as HumanoidJointName];
      const j2 = index[`${chain}_2` as HumanoidJointName];
      if (t < 0.5) {
        add(index.hips, s * cw * (1 - 2 * t));
        add(j1, s * cw * 2 * t);
      } else {
        add(j1, s * cw * (2 - 2 * t));
        add(j2, s * cw * (2 * t - 1));
      }
    }
    writeTop4(acc, joints, weights, v);
  }
  return moved;
}

function writeTop4(acc: Map<number, number>, joints: Uint16Array, weights: Float32Array, v: number): void {
  const top = [...acc.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4);
  const sum = top.reduce((s, [, w]) => s + w, 0) || 1;
  for (let c = 0; c < 4; c++) {
    const e = top[c];
    joints[v * 4 + c] = e ? e[0] : 0;
    weights[v * 4 + c] = e ? e[1] / sum : 0;
  }
}

/** 胳膊上的顶点（主要影响在胳膊上）：量下摆时跳过 */
export function armMask(joints: Uint16Array, weights: Float32Array, index: Record<HumanoidJointName, number>): Uint8Array {
  const arm = new Set(ARM_JOINTS.map((j) => index[j]));
  const n = joints.length / 4;
  const out = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    let w = 0;
    for (let c = 0; c < 4; c++) if (arm.has(joints[v * 4 + c]!)) w += weights[v * 4 + c]!;
    if (w > 0.3) out[v] = 1;
  }
  return out;
}

export interface StrayReport {
  /** 离群顶点数 */
  count: number;
  /** 离群顶点的包围盒（给人看在哪） */
  min?: Vec3;
  max?: Vec3;
}

/**
 * 胳膊上的离群顶点：胳膊的影响超过三成、比肩低 40 cm 以上、离胳膊的轴（上臂、前臂、手）超过 limit 米（缺省 0.13·k）——
 * 垂到腰胯边、被绑到胳膊上的腰带头和衣角。
 * fix 时把胳膊的那一份改给离它最近的躯干、腿上的关节（按到骨段的距离）。
 */
export function strayArmVertices(
  positions: Float32Array,
  joints: Uint16Array,
  weights: Float32Array,
  L: Landmarks,
  index: Record<HumanoidJointName, number>,
  height: number,
  fix: boolean,
  limit?: number,
): StrayReport {
  const k = height / 1.75;
  const max = limit ?? 0.13 * k;
  const need = (n: HumanoidJointName): Vec3 => {
    const p = L[n];
    if (!p) throw new Error(`胳膊检查要关节 ${n} 的位置`);
    return p;
  };
  const armSegs: [Vec3, Vec3][] = [];
  for (const s of ['l', 'r'] as const) {
    const hand = need(`hand_${s}`);
    const fingers = need(`fingers_${s}`);
    const tip: Vec3 = [hand[0] + (fingers[0] - hand[0]) * 2, hand[1] + (fingers[1] - hand[1]) * 2, hand[2] + (fingers[2] - hand[2]) * 2];
    armSegs.push([need(`upperarm_${s}`), need(`lowerarm_${s}`)], [need(`lowerarm_${s}`), hand], [hand, tip]);
  }
  // 改绑的候选：躯干和腿的骨段（关节 → 它的主子关节）
  const body: [HumanoidJointName, Vec3, Vec3][] = [
    ['hips', need('hips'), need('spine')],
    ['spine', need('spine'), need('chest')],
    ['chest', need('chest'), need('upper_chest')],
    ['upper_chest', need('upper_chest'), need('neck')],
    ['thigh_l', need('thigh_l'), need('calf_l')],
    ['thigh_r', need('thigh_r'), need('calf_r')],
  ];
  const arm = new Set(ARM_JOINTS.map((j) => index[j]));
  const low = (need('upperarm_l')[1] + need('upperarm_r')[1]) / 2 - 0.4 * k;
  const n = positions.length / 3;
  const report: StrayReport = { count: 0 };
  const acc = new Map<number, number>();
  for (let v = 0; v < n; v++) {
    let wa = 0;
    for (let c = 0; c < 4; c++) if (arm.has(joints[v * 4 + c]!)) wa += weights[v * 4 + c]!;
    if (wa <= 0.3) continue;
    const p: Vec3 = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    // 肩下 40 cm 以内的不算：宽袖子垂在胳膊下面、腋下的过渡，本来就该跟胳膊走
    if (p[1] > low) continue;
    let d = Infinity;
    for (const [a, b] of armSegs) d = Math.min(d, segmentDistance(p, a, b));
    if (d <= max) continue;
    report.count++;
    report.min = report.min ? [Math.min(report.min[0], p[0]), Math.min(report.min[1], p[1]), Math.min(report.min[2], p[2])] : [...p];
    report.max = report.max ? [Math.max(report.max[0], p[0]), Math.max(report.max[1], p[1]), Math.max(report.max[2], p[2])] : [...p];
    if (!fix) continue;
    let best = body[0]!;
    let bd = Infinity;
    for (const seg of body) {
      const dd = segmentDistance(p, seg[1], seg[2]);
      if (dd < bd) {
        bd = dd;
        best = seg;
      }
    }
    acc.clear();
    for (let c = 0; c < 4; c++) {
      const j = joints[v * 4 + c]!;
      const w = weights[v * 4 + c]!;
      if (w <= 0) continue;
      const to = arm.has(j) ? index[best[0]] : j;
      acc.set(to, (acc.get(to) ?? 0) + w);
    }
    writeTop4(acc, joints, weights, v);
  }
  return report;
}
