// 导入之后在目标骨架上对片段做的几样后处理（hymotion.ts 的 importMotion 按选项调）：
//   贴地的接触点（整段贴地、逐帧贴地、渐变时保持离地高度都用它）；
//   逐帧贴地（--ground per-frame）：哪一帧陷进地面就把髋抬上来，只抬不压、前后抹平；
//   交叉淡化循环（--loop-mode crossfade）：首尾各取一段叠起来淡化，循环点接得上，片段短一个窗口；
//   开头 / 结尾渐变到给定的姿势（--blend-in / --blend-out）：参考片段某一刻的姿势，第一帧 / 最后一帧和它完全一样。
// 片段要求：每条轨道按同一组等间隔的时刻采样（retargetClip 给了 fps 时就是这样）。
import type { ClipData, JointTracks, Quat, SkeletonData, Vec3 } from '@dream/format';
import {
  computeWorldMatrices,
  createPose,
  identityMap,
  invertAffine,
  matPosition,
  matTransformPoint,
  qSlerp,
  retargetClip,
  sampleClip,
  type Pose,
} from '@dream/anim';

// ───────────────────────── 接触点 ─────────────────────────

/** 目标骨架上用来贴地的一个点：关节下标 + 关节局部坐标里的点；slack 是许它陷进地面多深（米） */
export interface ContactPoint {
  joint: number;
  local: Vec3;
  /** 膝盖前沿（跪地时着地的那一点） */
  knee: boolean;
  slack: number;
}

/** 脚底（脚跟、脚掌、脚尖）和膝盖前沿：整段贴地按它们里最低的那一点 */
export function contactPoints(target: SkeletonData): ContactPoint[] {
  const pose = createPose(target);
  const world = computeWorldMatrices(target, pose);
  const inv = new Float32Array(16);
  const index = (n: string): number => target.joints.findIndex((j) => j.name === n);
  const out: ContactPoint[] = [];
  const add = (joint: number, p: Vec3, knee = false): void => {
    invertAffine(inv, 0, world, joint * 16);
    out.push({ joint, local: matTransformPoint(inv, 0, p), knee, slack: 0 });
  };
  for (const s of ['l', 'r']) {
    const foot = index(`foot_${s}`), toe = index(`toe_${s}`), calf = index(`calf_${s}`), thigh = index(`thigh_${s}`);
    if (foot < 0 || toe < 0 || calf < 0 || thigh < 0) throw new Error(`目标骨架 ${target.name} 缺腿的关节`);
    const A = matPosition(world, foot * 16), T = matPosition(world, toe * 16), K = matPosition(world, calf * 16), H = matPosition(world, thigh * 16);
    const dz = T[2] - A[2];
    // 静止姿势下脚底在 y = 0：脚跟（踝后方）、脚掌（趾根正下方）、脚尖（趾根往前）
    add(foot, [A[0], 0, A[2] - 0.5 * dz]);
    add(toe, [T[0], 0, T[2]]);
    add(toe, [T[0], 0, A[2] + dz / 0.6]);
    // 膝盖前沿（跪地时着地的那一点）：膝关节往前约 1/16 腿长（标准身高下约 5 厘米）
    const leg = Math.hypot(H[0] - K[0], H[1] - K[1], H[2] - K[2]) + Math.hypot(K[0] - A[0], K[1] - A[1], K[2] - A[2]);
    add(calf, [K[0], K[1], K[2] + leg / 16], true);
  }
  return out;
}

/** 逐帧贴地查的关节中心（同游戏里装载时的 liftOutOfGround）：髋、脊柱、头、腿脚不进地面 */
const BODY_JOINTS = /^(hips|spine|chest|upper_chest|neck|head|(thigh|calf|foot|toe)_[lr])$/;
/** 手臂许陷 ARM_SLACK 米：重定向不锁手，撑地的手、肘陷一点是已知的毛病，为它把整个人抬起来不值 */
const ARM_JOINTS = /^(clavicle|upperarm|lowerarm|hand)_[lr]$/;
export const ARM_SLACK = 0.08;

/** 逐帧贴地、渐变保持离地高度用的全部接触点：脚底和膝盖前沿 + 身体的关节中心 + 手臂（许陷 ARM_SLACK） */
export function groundProbes(target: SkeletonData): ContactPoint[] {
  const out = contactPoints(target);
  target.joints.forEach((j, i) => {
    if (BODY_JOINTS.test(j.name)) out.push({ joint: i, local: [0, 0, 0], knee: false, slack: 0 });
    else if (ARM_JOINTS.test(j.name)) out.push({ joint: i, local: [0, 0, 0], knee: false, slack: ARM_SLACK });
  });
  return out;
}

/** 一个姿势的最低接触点（带 slack 的点按 y + slack 算）。world 是 computeWorldMatrices 的结果 */
export function lowestPoint(world: Float32Array, probes: readonly ContactPoint[]): { y: number; knee: boolean } {
  let y = Infinity, knee = false;
  for (const p of probes) {
    const h = matTransformPoint(world, p.joint * 16, p.local)[1] + p.slack;
    if (h < y) {
      y = h;
      knee = p.knee;
    }
  }
  return { y, knee };
}

/** 片段每一帧（按轨道的采样时刻）的最低接触点 */
export function lowestPerFrame(target: SkeletonData, clip: ClipData, probes: readonly ContactPoint[]): { y: number; knee: boolean }[] {
  const times = frameTimes(clip);
  const pose = createPose(target);
  const world = new Float32Array(target.joints.length * 16);
  const out: { y: number; knee: boolean }[] = [];
  for (let f = 0; f < times.length; f++) {
    sampleClip(target, clip, times[f]!, pose);
    computeWorldMatrices(target, pose, world);
    out.push(lowestPoint(world, probes));
  }
  return out;
}

// ───────────────────────── 帧 ─────────────────────────

/** 片段的采样时刻（取第一条轨道的；全部轨道要同一组时刻） */
export function frameTimes(clip: ClipData): Float32Array {
  const first = clip.tracks.find((t) => t.r ?? t.t)!;
  const times = (first.r ?? first.t)!.times;
  for (const jt of clip.tracks) {
    for (const tr of [jt.r, jt.t, jt.s]) {
      if (tr && tr.times.length !== times.length) throw new Error(`片段 ${clip.name} 的轨道不是按同一组时刻采样的`);
    }
  }
  return times;
}

const smoothstep = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

function hipsIndex(target: SkeletonData): number {
  const hips = target.joints.findIndex((j) => j.name === 'hips');
  if (hips < 0) throw new Error(`目标骨架 ${target.name} 没有 hips`);
  return hips;
}

// ───────────────────────── 逐帧贴地 ─────────────────────────

/** 抬起来的那一段前后各扩这么多秒再抹平（同 liftOutOfGround）：不是一帧一帧地跳 */
export const LIFT_SPREAD = 0.15;

export interface LiftReport {
  /** 抬得最多的那一帧抬了多少（米） */
  max: number;
  /** 抬了的帧数（抹平之后高于 0.1 毫米的） */
  frames: number;
}

/**
 * 逐帧贴地：某一帧的最低接触点（groundProbes）在地面以下，就把髋往上抬这么多；只抬不压，前后 LIFT_SPREAD 秒抹平。
 * 先往两边扩（窗口里的最大值）再抹平（窗口平均）：抹完每一帧仍不低于它自己的缺口；离陷下去的帧超过两个窗口的帧不动。
 * 循环片段按首尾相接算（最后一帧 = 第 0 帧）。
 */
export function liftPerFrame(target: SkeletonData, clip: ClipData, probes = groundProbes(target)): { clip: ClipData; lift: LiftReport } {
  const hips = hipsIndex(target);
  const track = clip.tracks.find((t) => t.joint === hips);
  const none = { clip, lift: { max: 0, frames: 0 } };
  if (!track?.t || track.t.times.length < 2) return none;
  const times = track.t.times;
  const lows = lowestPerFrame(target, clip, probes);
  // 循环片段：最后一帧就是第 0 帧，按 0..n-1 首尾相接
  const n = clip.loop ? times.length - 1 : times.length;
  const deficit = new Float64Array(n);
  let any = false;
  for (let f = 0; f < n; f++) {
    if (lows[f]!.y < 0) {
      deficit[f] = -lows[f]!.y;
      any = true;
    }
  }
  if (!any) return none;
  const dt = (times[times.length - 1]! - times[0]!) / (times.length - 1);
  const w = Math.max(1, Math.round(LIFT_SPREAD / dt));
  const span = (f: number): number[] => {
    const ks: number[] = [];
    for (let k = f - w; k <= f + w; k++) {
      if (clip.loop) ks.push(((k % n) + n) % n);
      else if (k >= 0 && k < n) ks.push(k);
    }
    return ks;
  };
  const grown = new Float64Array(n);
  for (let f = 0; f < n; f++) for (const k of span(f)) grown[f] = Math.max(grown[f]!, deficit[k]!);
  const values = new Float32Array(track.t.values);
  let max = 0, frames = 0;
  for (let f = 0; f < n; f++) {
    const ks = span(f);
    const lift = ks.reduce((s, k) => s + grown[k]!, 0) / ks.length;
    values[f * 3 + 1] = values[f * 3 + 1]! + lift;
    max = Math.max(max, lift);
    if (lift > 1e-4) frames++;
  }
  if (clip.loop) values.set(values.subarray(0, 3), n * 3);
  return { clip: { ...clip, tracks: clip.tracks.map((t) => (t === track ? { ...t, t: { times, values } } : t)) }, lift: { max, frames } };
}

// ───────────────────────── 跟着地面走 ─────────────────────────

/** 跟着地面走时看多宽的一段（前后各这么多秒）：比一次腾空长，比慢慢的漂移短 */
export const FOLLOW_WINDOW = 0.5;

/**
 * 跟着地面走（视频里采的动作用）：单目估计的前后位移不准，转正之后人会慢慢"飘起来"或者"沉下去"几厘米到二十几厘米。
 * 每一帧的最低接触点（脚底、膝盖前沿）在前后 FOLLOW_WINDOW 秒里取中位数、再抹平，当成"这一刻地面在哪"，整个人按它挪回去。
 * 取中位数是为了留住腾空：一次跳起在窗口里只占一小半，中位数还是踩在地上的那些帧的高度。
 * 之后还陷进地面的帧再走 liftPerFrame。max 是挪得最多的那一帧挪了多少（米）
 */
export function followGround(target: SkeletonData, clip: ClipData, probes = contactPoints(target)): { clip: ClipData; follow: { max: number } } {
  const hips = hipsIndex(target);
  const track = clip.tracks.find((t) => t.joint === hips);
  if (!track?.t || track.t.times.length < 2) return { clip, follow: { max: 0 } };
  const times = track.t.times;
  const lows = lowestPerFrame(target, clip, probes).map((l) => l.y);
  const n = times.length;
  const dt = (times[n - 1]! - times[0]!) / (n - 1);
  const w = Math.max(1, Math.round(FOLLOW_WINDOW / dt));
  const window = (f: number, half: number): number[] => {
    const out: number[] = [];
    for (let k = Math.max(0, f - half); k <= Math.min(n - 1, f + half); k++) out.push(k);
    return out;
  };
  const med = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    const v = window(f, w).map((k) => lows[k]!).sort((a, b) => a - b);
    med[f] = v[v.length >> 1]!;
  }
  const values = new Float32Array(track.t.values);
  let max = 0;
  for (let f = 0; f < n; f++) {
    const ks = window(f, Math.max(1, w >> 1));
    const ground = ks.reduce((s, k) => s + med[k]!, 0) / ks.length;
    values[f * 3 + 1] = values[f * 3 + 1]! - ground;
    max = Math.max(max, Math.abs(ground));
  }
  return { clip: { ...clip, tracks: clip.tracks.map((t) => (t === track ? { ...t, t: { times, values } } : t)) }, follow: { max } };
}

// ───────────────────────── 循环 ─────────────────────────

/** 循环的窗口（帧数）：缺省 0.25 秒，最多全片的 1/3，至少 1 帧 */
function loopWindow(frames: number, seconds: number, fps: number): number {
  return Math.max(1, Math.min(Math.floor((frames - 1) / 3), Math.round(seconds * fps)));
}

/** 末尾 seconds 秒渐变回第 0 帧（平滑步）：首尾接得上，长度不变（老办法：晃得大时渐变那一截会"缩"一下） */
export function blendLoop(clip: ClipData, seconds: number, fps: number): ClipData {
  const times = frameTimes(clip);
  const n = times.length - 1;
  const k = loopWindow(times.length, seconds, fps);
  for (const jt of clip.tracks) {
    for (const tr of [jt.r, jt.t]) {
      if (!tr) continue;
      const w = tr === jt.r ? 4 : 3;
      const first = Array.from(tr.values.subarray(0, w));
      for (let f = n - k + 1; f <= n; f++) {
        const x = (f - (n - k)) / k;
        const s = x * x * (3 - 2 * x);
        const cur = Array.from(tr.values.subarray(f * w, f * w + w));
        const v = w === 4 ? qSlerp(cur as Quat, first as Quat, s) : cur.map((c, i) => c + (first[i]! - c) * s);
        tr.values.set(v, f * w);
      }
    }
  }
  return { ...clip, loop: true };
}

/**
 * 交叉淡化循环：窗口 k 帧，输出 L = n − k 段（n 是原来的段数，短一个窗口）。
 * 输出的第 i 帧（0 ≤ i ≤ k）= 原来第 L + i 帧（尾巴）和第 i 帧（开头）按平滑步从尾巴淡到开头，其余照原来的第 i 帧；
 * 第 L 帧 = 原来第 L 帧 = 输出第 0 帧，所以绕回去时是原动作里本来相邻的两帧，接缝看不出来；
 * 叠在一起的两段都是"真的"动作，不会像往第 0 帧插值那样在大幅晃动时缩一截。
 */
export function crossfadeLoop(clip: ClipData, seconds: number, fps: number): ClipData {
  const times = frameTimes(clip);
  const n = times.length - 1;
  const k = loopWindow(times.length, seconds, fps);
  const L = n - k;
  const dt = (times[n]! - times[0]!) / n;
  const outTimes = new Float32Array(L + 1).map((_, f) => times[0]! + f * dt);
  const fade = <T extends { times: Float32Array; values: Float32Array }>(tr: T, w: number, quat: boolean): T => {
    const values = new Float32Array((L + 1) * w);
    for (let i = 0; i <= L; i++) {
      const head = Array.from(tr.values.subarray(i * w, i * w + w));
      if (i > k) {
        values.set(head, i * w);
        continue;
      }
      const tail = Array.from(tr.values.subarray((L + i) * w, (L + i) * w + w));
      const s = smoothstep(i / k);
      values.set(quat ? qSlerp(tail as Quat, head as Quat, s) : tail.map((c, j) => c + (head[j]! - c) * s), i * w);
    }
    // 最后一帧和第 0 帧逐值相同（上面两条公式给的就是同一帧，这里免得浮点差一点）
    values.set(values.subarray(0, w), L * w);
    return { ...tr, times: outTimes, values };
  };
  const tracks: JointTracks[] = clip.tracks.map((jt) => ({
    ...jt,
    ...(jt.r ? { r: fade(jt.r, 4, true) } : {}),
    ...(jt.t ? { t: fade(jt.t, 3, false) } : {}),
    ...(jt.s ? { s: fade(jt.s, 3, false) } : {}),
  }));
  return { ...clip, duration: L * dt, loop: true, tracks };
}

// ───────────────────────── 渐变到给定的姿势 ─────────────────────────

/** 参考姿势：某个片段（在它自己的骨架上）的某一刻；duration 是渐变多长（秒） */
export interface PoseRef {
  clip: ClipData;
  skeleton: SkeletonData;
  time: number;
  duration: number;
  /** 从哪个文件来的（报错、报告里用） */
  label?: string;
}

/** 两副骨架是不是同一副（同一组关节名、同样的静止姿势） */
function sameSkeleton(a: SkeletonData, b: SkeletonData): boolean {
  if (a === b) return true;
  if (a.joints.length !== b.joints.length) return false;
  return a.joints.every((j, i) => {
    const k = b.joints[i]!;
    if (j.name !== k.name || j.parent !== k.parent) return false;
    const d = [...j.rest.t.map((v, c) => v - k.rest.t[c]!), ...j.rest.r.map((v, c) => v - k.rest.r[c]!)];
    return d.every((v) => Math.abs(v) < 1e-6);
  });
}

/** 参考片段那一刻在 target 上的局部姿势：同一副骨架直接采样（逐值相同），否则先按关节名重定向过去（同游戏装载时的做法） */
export function referencePose(ref: PoseRef, target: SkeletonData): Pose {
  let clip = ref.clip;
  if (!sameSkeleton(ref.skeleton, target)) {
    clip = retargetClip(ref.skeleton, ref.clip, target, { map: identityMap(), alignFrames: false, rootMotion: 'keep', name: ref.clip.name });
  }
  return sampleClip(target, clip, ref.time, createPose(target));
}

/** 骨盆（髋）在地面上的朝向角（弧度）：髋的 +X 投到地面上，0 = 指向世界 +X。pose 是 target 上的局部姿势 */
export function hipsHeading(target: SkeletonData, pose: Pose): number {
  const world = computeWorldMatrices(target, pose);
  const h = hipsIndex(target);
  const o = h * 16;
  // 世界矩阵的第一列 = 髋的 +X 轴
  return Math.atan2(-world[o + 2]!, world[o]!);
}

const FINGER = /^(fingers|thumb)_[lr]$/;

export interface BlendReport {
  /** 渐变了多少帧 */
  frames: number;
  /** 渐变的那一段为了"不陷进地、不飘起来"髋上下挪过的最大量（米，正 = 抬） */
  maxRaise: number;
  maxLower: number;
  /** 片段那一头和参考姿势髋的朝向差（度） */
  yaw: number;
  /** 参考姿势自己的最低接触点（米）：负的说明参考姿势本身陷在地里，第一帧 / 最后一帧照样陷（要逐值相同） */
  refLow: number;
}

/**
 * 片段开头（at = 'in'）或结尾（'out'）的 ref.duration 秒渐变成参考姿势：权重按平滑步，第一帧 / 最后一帧完全是参考姿势。
 * 每个关节的旋转球面插值、髋的平移线性插值；片段里没有轨道而参考姿势离静止姿势有差别的关节（手指、拇指除外）补一条轨道。
 * 髋的高度：两头的姿势差得多（躺着 ↔ 站着）时，骨方向转到一半的身体线性插髋高会陷进地面或悬空。这里保持"离地高度"连续：
 * 渐变那一帧的最低接触点 = 两头各自最低接触点按同一个权重插出来的高度（两头都贴地就一直贴地），差多少把髋上下挪多少。
 */
export function blendToPose(target: SkeletonData, clip: ClipData, ref: PoseRef, at: 'in' | 'out', probes = groundProbes(target)): { clip: ClipData; report: BlendReport } {
  const times = frameTimes(clip);
  const n = times.length;
  const t0 = times[0]!, t1 = times[n - 1]!;
  if (!(ref.duration > 0)) throw new Error(`渐变时长要大于 0（实际 ${ref.duration}）`);
  if (ref.duration > t1 - t0 + 1e-6) throw new Error(`渐变 ${ref.duration} 秒比片段（${(t1 - t0).toFixed(2)} 秒）还长`);
  const hips = hipsIndex(target);
  const goal = referencePose(ref, target);
  const rest = createPose(target);

  // 拷一份轨道（不改调用方的数组）；参考姿势动了而片段没有轨道的关节补一条（全程静止姿势）
  const tracks: JointTracks[] = clip.tracks.map((jt) => ({
    ...jt,
    ...(jt.r ? { r: { times: jt.r.times, values: new Float32Array(jt.r.values) } } : {}),
    ...(jt.t ? { t: { times: jt.t.times, values: new Float32Array(jt.t.values) } } : {}),
  }));
  const hasR = new Set(tracks.filter((t) => t.r).map((t) => t.joint));
  target.joints.forEach((j, i) => {
    if (hasR.has(i) || FINGER.test(j.name) || i === 0) return;
    const g = goal.r.subarray(i * 4, i * 4 + 4), r = rest.r.subarray(i * 4, i * 4 + 4);
    const dot = Math.abs(g[0]! * r[0]! + g[1]! * r[1]! + g[2]! * r[2]! + g[3]! * r[3]!);
    if (dot > 1 - 1e-7) return;
    const values = new Float32Array(n * 4);
    for (let f = 0; f < n; f++) values.set(r, f * 4);
    const existing = tracks.find((t) => t.joint === i);
    if (existing) existing.r = { times, values };
    else tracks.push({ joint: i, r: { times, values } });
  });
  tracks.sort((a, b) => a.joint - b.joint);
  const hipsT = tracks.find((t) => t.joint === hips)?.t;

  const pose = createPose(target);
  const world = new Float32Array(target.joints.length * 16);
  const lowGoal = lowestPoint(computeWorldMatrices(target, goal, world), probes).y;
  const report: BlendReport = { frames: 0, maxRaise: 0, maxLower: 0, yaw: 0, refLow: lowGoal };
  const edge = at === 'in' ? 0 : n - 1;
  sampleClip(target, clip, times[edge]!, pose);
  let yaw = (hipsHeading(target, goal) - hipsHeading(target, pose)) * (180 / Math.PI);
  yaw = ((((yaw + 180) % 360) + 360) % 360) - 180;
  report.yaw = yaw;

  for (let f = 0; f < n; f++) {
    const dist = at === 'in' ? times[f]! - t0 : t1 - times[f]!;
    if (dist >= ref.duration - 1e-6) continue;
    // 参考姿势的权重：边上那一帧是 1，渐变时长处是 0
    const s = f === edge ? 1 : 1 - smoothstep(dist / ref.duration);
    report.frames++;
    // 渐变之前这一帧的最低接触点
    const lowSelf = lowestPoint(computeWorldMatrices(target, sampleClip(target, clip, times[f]!, pose), world), probes).y;
    for (const jt of tracks) {
      const j = jt.joint;
      if (jt.r) {
        const cur = Array.from(jt.r.values.subarray(f * 4, f * 4 + 4)) as Quat;
        let g = Array.from(goal.r.subarray(j * 4, j * 4 + 4)) as Quat;
        // 取和这一帧同一半球的那一个（同一个旋转），相邻帧插值不绕远路
        if (cur[0] * g[0] + cur[1] * g[1] + cur[2] * g[2] + cur[3] * g[3] < 0) g = [-g[0], -g[1], -g[2], -g[3]];
        jt.r.values.set(s === 1 ? g : qSlerp(cur, g, s), f * 4);
      }
      if (jt.t) {
        for (let c = 0; c < 3; c++) {
          const cur = jt.t.values[f * 3 + c]!, g = goal.t[j * 3 + c]!;
          jt.t.values[f * 3 + c] = s === 1 ? g : cur + (g - cur) * s;
        }
      }
    }
    if (s === 1 || !hipsT) continue;
    // 离地高度连续：这一帧（渐变过的）最低接触点挪到两头最低点的插值上
    const blended: ClipData = { ...clip, tracks };
    const lowNow = lowestPoint(computeWorldMatrices(target, sampleClip(target, blended, times[f]!, pose), world), probes).y;
    const want = lowSelf + (lowGoal - lowSelf) * s;
    const dy = want - lowNow;
    hipsT.values[f * 3 + 1] = hipsT.values[f * 3 + 1]! + dy;
    report.maxRaise = Math.max(report.maxRaise, dy);
    report.maxLower = Math.max(report.maxLower, -dy);
  }
  return { clip: { ...clip, tracks }, report };
}
