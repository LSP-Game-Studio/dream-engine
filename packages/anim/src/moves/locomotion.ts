// 待机与跑步循环。

import { ClipBuilder, pose } from '../author';
import type { ArmSpec, PoseSpec, Ruf } from '../author';
import type { HumanoidRig } from '../skeleton';
import { GUARD, GUARD_UNARMED } from './stance';

/**
 * 跑步循环一个周期（左右各一步）对应的位移（米）。
 * 播放速率 = 移动速度 × 片段时长 ÷ RUN_METRES_PER_CYCLE 时脚不滑。
 * 1 倍速对应 2.6 ÷ 0.6 ≈ 4.33 米/秒。
 */
export const RUN_METRES_PER_CYCLE = 2.6;

const RUN_DURATION = 0.6;
const RUN_FRAMES = 36;
/** 脚落在重心略前，落点按身高缩放，步长固定。 */
const RUN_CONTACT = 0.2;
/** 骨盆相对根的前送（米） */
const RUN_HIPS_FORWARD = 0.05;
/** 跑动时的前俯参数（度）。骨架上量出来的髋到颈连线前倾约为它的七成多（脊柱三节分担的那部分折不满） */
const RUN_LEAN = 20;
/** 前俯里骨盆出的份额，其余由脊柱三节出。骨盆出大头：整条躯干一起前倾，而不是弓背 */
const RUN_LEAN_HIPS = 0.7;

// ───────────────────────── 待机 ─────────────────────────

/** 持剑待机：2.6 秒一次呼吸，胸口起伏带动肩、手、剑尖 */
export function idleSword(rig: HumanoidRig): ClipBuilder {
  const inhale = pose(GUARD, {
    hips: { at: [0, -0.09, -0.02] },
    torso: { twist: 8, bend: 3 },
    armR: { hand: [0.305, 0.915, 0.02], blade: [0.06, -0.39, 0.92], shrug: 3 },
    armL: { hand: [-0.08, 1.218, 0.385], fingers: [0.1, 0.8, 0.6], fist: 0.1, shrug: 3 },
  });
  const exhale = pose(GUARD, {
    hips: { at: [0.004, -0.108, -0.016] },
    torso: { twist: 9, bend: 6.5 },
    armR: { hand: [0.297, 0.89, 0.024], blade: [0.065, -0.45, 0.89] },
    armL: { hand: [-0.078, 1.188, 0.376], fingers: [0.1, 0.8, 0.6], fist: 0.1 },
  });
  return new ClipBuilder(rig, 'idle_sword', { loop: true })
    .key(0, GUARD)
    .key(0.7, inhale, { ease: 'spline', delay: { armL: 0.08, armR: 0.1 } })
    .key(1.4, GUARD, { ease: 'spline' })
    .key(2.0, exhale, { ease: 'spline', delay: { armL: 0.08, armR: 0.1 } })
    .key(2.6, GUARD, { ease: 'spline' });
}

/** 空手待机 */
export function idleUnarmed(rig: HumanoidRig): ClipBuilder {
  const g = GUARD_UNARMED;
  const inhale = pose(g, {
    hips: { at: [0, -0.11, -0.02] },
    torso: { twist: 6, bend: 3 },
    armL: { ...g.armL, hand: [-0.09, 1.238, 0.425], shrug: 3 },
    armR: { ...g.armR, hand: [0.2, 1.035, 0.12], shrug: 3 },
  });
  const exhale = pose(g, {
    hips: { at: [0.004, -0.128, -0.016] },
    torso: { twist: 7, bend: 6.5 },
    armL: { ...g.armL, hand: [-0.088, 1.208, 0.415] },
    armR: { ...g.armR, hand: [0.2, 1.01, 0.124] },
  });
  return new ClipBuilder(rig, 'idle_unarmed', { loop: true })
    .key(0, g)
    .key(0.7, inhale, { ease: 'spline', delay: { armL: 0.08, armR: 0.1 } })
    .key(1.4, g, { ease: 'spline' })
    .key(2.0, exhale, { ease: 'spline', delay: { armL: 0.08, armR: 0.1 } })
    .key(2.6, g, { ease: 'spline' });
}

// ───────────────────────── 跑 ─────────────────────────

/** 周期性的分段三次插值（Catmull-Rom）。knots 的相位升序，首个为 0 */
export function cyclic(knots: [number, number][], phase: number): number {
  const n = knots.length;
  const p = ((phase % 1) + 1) % 1;
  let i = n - 1;
  for (let k = 0; k < n; k++) {
    if (knots[k]![0] <= p) i = k;
  }
  const at = (k: number): [number, number] => {
    const w = Math.floor(k / n);
    const m = ((k % n) + n) % n;
    return [knots[m]![0] + w, knots[m]![1]];
  };
  const [t0, v0] = at(i - 1);
  const [t1, v1] = at(i);
  const [t2, v2] = at(i + 1);
  const [t3, v3] = at(i + 2);
  const dt = t2 - t1;
  const s = (p - t1) / dt;
  const m1 = (v2 - v0) / (t2 - t0);
  const m2 = (v3 - v1) / (t3 - t1);
  const s2 = s * s;
  const s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * v1 + (s3 - 2 * s2 + s) * dt * m1 + (-2 * s3 + 3 * s2) * v2 + (s3 - s2) * dt * m2;
}

/** 一条腿在相位 phase（0 = 这只脚落地）时的脚位。side：右 +1，左 −1 */
function runLeg(phase: number, side: number, scale: number, stance: number, push: number): PoseSpec['legL'] {
  const p = ((phase % 1) + 1) % 1;
  // 和移动速度用同一段世界距离。摆腿前半段先收小腿，后半段再伸脚、回扒。
  const u = Math.max(0, (p - stance) / (1 - stance));
  const fwd = RUN_CONTACT + RUN_METRES_PER_CYCLE * (u * u * (3 - 2 * u) - p) / scale;
  const lift =
    p <= stance
      ? 0
      : Math.max(
          0,
          cyclic(
            [
              [0, 0],
              [0.15, 0],
              [stance, 0],
              [0.35, 0.14],
              [0.42, 0.22],
              [0.57, 0.315],
              [0.74, 0.205],
              [0.9, 0.065],
            ],
            p,
          ),
        );
  const heel = cyclic(
    [
      [0, -5],
      [0.07, 0],
      [stance * 0.62, 10],
      [stance, push],
      [0.42, 77],
      [0.58, 48],
      [0.74, 12],
      [0.9, -10],
    ],
    p,
  );
  return { at: [side * 0.065, fwd], lift, heel, yaw: side * 4, knee: [side * 0.08, 0.1, 1] };
}

function mix(a: Ruf, b: Ruf, k: number): Ruf {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/**
 * 持剑跑的右臂：提剑疾行。屈肘把剑提在右胯外侧，剑尖斜指前下方偏外；
 * 手随跑动在胯边前后摆二十来厘米（幅度约是空手摆臂的一半），剑尖比手慢小半拍、跟着上下点。
 * k = 摆臂相位（0 = 手在最后，1 = 手在最前），lag = 剑尖用的相位。方向都在身体空间里写。
 *
 * 为什么是这个姿势：正握时剑身从拳眼一侧伸出，与前臂延长线夹 50° 左右（腕在中立位）。
 * 手臂屈肘垂在体侧时拳眼朝前，剑自然指向前下方——腕几乎不用动。
 * 初版是"手臂伸向身后、剑顺着手臂的延长线朝后拖"：拳眼得朝后，肩要内旋到头再加腕尺偏 50° 以上，
 * 人做不到；当时没写肘向，求解器把肩拧了近 180°（肘尖朝前、前臂向后折）来凑，看上去就是剑拿反了、关节扭着。
 * 各关节的读数由 anatomy.test.ts 逐帧卡住：腕屈伸 ≤ 20°、尺偏 ≤ 30°、前臂扭转 ≤ 20°、肘屈 55–90°、肩内外旋 ≤ 15°，剑离身 ≥ 8 厘米。
 */
function runSwordArm(k: number, lag: number): PoseSpec['armR'] {
  return {
    // 肩 → 腕：手在右胯外侧，后摆时略高、前摆时略低并稍稍伸开
    dir: mix([0.15, -0.36, -0.12], [0.17, -0.42, 0.1], k),
    reach: 0.765 + 0.085 * k,
    // 肘朝正后（略偏外）：跑步摆臂的肘向，肩不内外旋
    pole: [0.15, 0.1, -1],
    // 剑尖朝前下方偏外：后摆时压低约 28°，前摆时抬到约 15°
    blade: mix([0.26, -0.47, 0.84], [0.26, -0.27, 0.93], lag),
    shrug: 3,
  };
}

/**
 * 静止姿势里髋到颈的连线相对竖直的倾角（度，前倾为正）。
 * 生成的模型常是挺胸塌腰的站姿（主角约 −9°），不补偿的话跑起来上身是后仰的。
 */
export function restLean(rig: HumanoidRig): number {
  const hips = rig.restPositions[rig.index.hips]!;
  const neck = rig.restPositions[rig.index.neck]!;
  return (Math.atan2(neck[2] - hips[2], neck[1] - hips[1]) * 180) / Math.PI;
}

/**
 * 跑步的变体：手里拿着别的东西时换掉手臂（扛着大刀、双手端着兵器冲、两手提着鼓槌）。
 * 给了 armL / armR 的那只手不再摆臂；phase 是跑步相位（0 = 右脚落地），swing 是这只手摆臂的相位（0 = 最后，1 = 最前），
 * 写成函数是为了让拿着东西的手也能跟着步子起伏一点。lean = 在标准前俯上再加多少度。
 */
export interface RunStyle {
  armL?: (phase: number, swing: number) => ArmSpec;
  armR?: (phase: number, swing: number) => ArmSpec;
  lean?: number;
  /** 头看向哪（身体空间），缺省正前略低。比如诈败的回头跑 */
  look?: (phase: number) => Ruf;
  /** 上身在跑动的拧转上再拧多少度（向右为正）。缺省 0 */
  twist?: (phase: number) => number;
}

function runPose(phase: number, armed: boolean, lean: number, rig: HumanoidRig, style: RunStyle): PoseSpec {
  const TAU = Math.PI * 2;
  // 短腿提前蹬离，不拉直膝盖去够同一个后脚印。着地时长取整帧，避免起落时插值滑脚。
  const scale = rig.proportions.height / 1.75;
  const legLength = rig.proportions.thighLength + rig.proportions.calfLength;
  // 支撑时脚相对髋后移不超过约八成腿长，给刚离地仍向后摆的小腿留出余量。
  const frames = Math.floor(0.78 * legLength * RUN_FRAMES / RUN_METRES_PER_CYCLE);
  const stance = Math.max(7, Math.min(10, frames)) / RUN_FRAMES;
  // 踝高的骨架提踵时脚腕会绕前掌向前移得更多，少提一点才能蹬开膝盖。
  const push = Math.max(34, Math.min(48, 85 - 400 * rig.proportions.ankleHeight / legLength));
  const c = Math.cos(TAU * (phase + 0.045)); // 髋先送到，胸和手稍后反向摆到
  const bob = -0.069 - 0.029 * Math.cos(TAU * 2 * (phase - 0.105));
  // 摆臂：右腿在前时左臂在前
  const swingL = 0.5 + 0.5 * Math.cos(TAU * (phase - 0.03));
  const swingR = 1 - swingL;
  const armSwing = (side: number, k: number): PoseSpec['armL'] => ({
    space: 'chest',
    // 后摆留出肩的余量，前摆时屈肘把拳带到胸前，锁骨跟着送出。
    dir: mix([side * 0.24, -0.91, -0.34], [-side * 0.06, -0.13, 1], k),
    reach: 0.79 - 0.135 * k,
    pole: [side * 0.31, -0.58, -0.86],
    fist: 0.65,
    forward: 8 * k - 3,
    shrug: 1 + k,
  });
  // 剑尖的相位比手晚 0.07 个周期（约 40 毫秒）
  const lagR = 0.5 - 0.5 * Math.cos(TAU * (phase - 0.03 - 0.07));
  const armR: PoseSpec['armR'] = style.armR ? style.armR(phase, swingR) : armed ? runSwordArm(swingR, lagR) : armSwing(1, swingR);
  const sway = Math.cos(TAU * (phase - 0.15));
  return {
    // 骨盆略微前送，重心压在支撑脚之前；前俯量 lean 已扣掉模型静止站姿的后仰
    hips: { at: [0.018 * sway, bob, RUN_HIPS_FORWARD], bend: lean * RUN_LEAN_HIPS, twist: -7 * c, side: -2 * sway },
    torso: { bend: lean * (1 - RUN_LEAN_HIPS), twist: 7 * c + 8 * Math.cos(TAU * phase) + (style.twist ? style.twist(phase) : 0), side: 2.5 * sway },
    look: style.look ? style.look(phase) : [0, -0.06, 1],
    armL: style.armL ? style.armL(phase, swingL) : armSwing(-1, swingL),
    armR,
    legR: runLeg(phase, 1, scale, stance, push),
    legL: runLeg(phase + 0.5, -1, scale, stance, push),
  };
}

/** 跑步循环一个周期的时长（秒）：给自己排时间线的变体用（诈败的回头跑是两个周期） */
export const RUN_CYCLE_SECONDS = RUN_DURATION;

/** 跑步循环里相位 phase（0 = 右脚落地，1 = 一个周期）的那个姿势；armed / style 同 run */
export function runPoseAt(rig: HumanoidRig, phase: number, armed: boolean, style: RunStyle = {}): PoseSpec {
  return runPose(phase, armed, RUN_LEAN + (style.lean ?? 0) - restLean(rig), rig, style);
}

/** 跑步循环：0.6 秒一个周期，RUN_METRES_PER_CYCLE 米。armed = 右手提剑（见 runSwordArm）；style 换手臂、加前俯（见 RunStyle） */
export function run(rig: HumanoidRig, name: string, armed: boolean, style: RunStyle = {}): ClipBuilder {
  const b = new ClipBuilder(rig, name, { loop: true });
  const n = RUN_FRAMES;
  const lean = RUN_LEAN + (style.lean ?? 0) - restLean(rig);
  for (let i = 0; i <= n; i++) {
    b.key((i / n) * RUN_DURATION, runPose(i / n, armed, lean, rig, style), { ease: 'linear' });
  }
  // 表现事件：脚步
  b.marker('foot_r', 0).marker('foot_l', RUN_DURATION / 2);
  return b;
}
