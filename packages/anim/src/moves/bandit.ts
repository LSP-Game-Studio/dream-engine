// 黑风寨的几种喽啰：弓手（左手弓）、盾手（左手盾）、鼓手（腰前一面战鼓、两手鼓槌）、点了引线的火药匪。
// 道具由另一个代理做成程序化模型、烘在角色网格的挂点上：弓、盾在 weapon_l，鼓槌两只手各一根（weapon_r / weapon_l），
// 鼓挎在腰前、火药桶背在背上（不在手里，片段只让手别穿过去）。挂点的轴：+Y = 柄（剑身）方向、+X = 指节方向、+Z = 剑面法线。
//
//   弓   握把在挂点原点，弓臂沿 +Y 上下各伸 BOW_EXTENT；弓弦在 −X 一侧（朝着拉弓的人），弓身平面 = 挂点的 XY 平面。
//        拉满时左臂平伸指向前方，指节（+X）朝前，弓竖着（上弓臂略往右倾）。
//   短刀 盾手的右手：刀身沿 +Y（SHORT_BLADE_EXTENT），右臂垂着、刀尖斜指前下方，从盾的下沿外面过去
//   盾   把手攥在拳里（+Y 朝上、略往右倾），左小臂横在胸前、指节（+X）朝右；盾面在挂点的 XY 平面里，
//        **盾面朝外 = 挂点的 −Z**（举盾的两个片段里 −Z 正对前方，clips/bandit.test.ts 卡着）。盾的中心就在握点上。
//   鼓槌 柄攥在拳里，槌头在 +Y 方向 MALLET_EXTENT.tip 处。
//   鼓   鼓面中心、法线见 DRUM_FACE（身体空间，按 1.75 米身高）：擂鼓命中时两根鼓槌的槌头落在鼓面上。

import { ClipBuilder, pose } from '../author';
import type { ArmSpec, PoseSpec, Ruf } from '../author';
import { defaultProportions } from '../skeleton';
import type { HumanoidRig } from '../skeleton';
import { cyclic, run } from './locomotion';

/** 弓沿挂点 +Y 的范围（米，相对握把）：上下各 0.7 米 */
export const BOW_EXTENT = { butt: -0.7, tip: 0.7 } as const;
/** 盾手右手的短刀沿挂点 +Y 的范围（procgen 的短刀全长约 0.72 米，柄首在拳后 0.1 米） */
export const SHORT_BLADE_EXTENT = { butt: -0.1, tip: 0.62 } as const;
/** 盾沿挂点 +Y 的范围（盾的竖直直径，米，相对把手）：上下各 0.42 米 */
export const SHIELD_EXTENT = { butt: -0.42, tip: 0.42 } as const;
/** 鼓槌沿挂点 +Y 的范围（米，相对握点）：tip 是槌头的中心 */
export const MALLET_EXTENT = { butt: -0.1, tip: 0.36 } as const;
/** 槌头的半径：命中时槌头中心离鼓面这么高，正好贴着 */
export const MALLET_HEAD_RADIUS = 0.045;
/**
 * 腰前那面鼓的鼓面（身体空间，按 1.75 米身高；别的身高等比）：center = 鼓面中心，normal = 鼓面朝外的法线（朝上、往前倾 28°），
 * radius = 能敲的那一圈的半径。鼓挂在髋上：别的身材按髋高平移（片段里两手的高度也跟着髋平移，见 onDrum）。
 *照 bandit_drum 的挂法（assets/角色/bandit_drum/meta.json：att_drum 挂在 hips 上、偏移 [0, 0.12, 0.24]；
 * procgen 的战鼓直径 0.72 米、厚 0.3 米、鼓面前倾 28°）在 1.86 米的身上量出来，再按身高折回 1.75 米：鼓面中心在髋上 0.235 米、身前 0.64 米。
 */
export const DRUM_FACE = { center: [0, 1.225, 0.64] as Ruf, normal: [0, 0.883, 0.469] as Ruf, radius: 0.26 } as const;

/**
 * 举盾小步走：一个周期（左右各一步）走多少米。播放速率 = 移动速度 × 片段时长 ÷ 它时脚不滑；
 * 表现数据里 run 的 speed 写 runCycle ÷ SHIELD_WALK_METRES_PER_CYCLE（runCycle 缺省 2.6 时是 2.6 ÷ 1.4 ≈ 1.86）。
 */
export const SHIELD_WALK_METRES_PER_CYCLE = 1.4;
const SHIELD_WALK_DURATION = 0.8;

// ───────────────────────── 弓 ─────────────────────────

/** 持弓站着：左手提弓斜在身前左侧（上弓臂朝前上），右手垂着 */
export const GUARD_BOW: PoseSpec = {
  hips: { at: [0, -0.06, 0], twist: 14, bend: 3 },
  torso: { twist: 2, bend: 3 },
  legL: { at: [-0.14, 0.14], yaw: -8 },
  legR: { at: [0.16, -0.12], yaw: 26 },
  armL: { hand: [-0.24, 1.0, 0.3], blade: [-0.1, 0.55, 0.83] },
  armR: { dir: [0.12, -1, 0.04], reach: 0.9, fist: 0.4 },
};

/** 持弓待机：2.6 秒一次呼吸 */
export function idleBow(rig: HumanoidRig): ClipBuilder {
  const inhale = pose(GUARD_BOW, {
    hips: { at: [0, -0.05, 0] },
    torso: { twist: 2, bend: 1 },
    armL: { hand: [-0.24, 1.015, 0.305], blade: [-0.1, 0.57, 0.82], shrug: 3 },
    armR: { dir: [0.13, -1, 0.05], reach: 0.9, fist: 0.4, shrug: 3 },
  });
  const exhale = pose(GUARD_BOW, {
    hips: { at: [0.004, -0.072, 0.004] },
    torso: { twist: 3, bend: 4.5 },
    armL: { hand: [-0.24, 0.99, 0.31], blade: [-0.1, 0.52, 0.85] },
  });
  return new ClipBuilder(rig, 'idle_bow', { loop: true })
    .key(0, GUARD_BOW)
    .key(0.7, inhale, { ease: 'spline', delay: { armL: 0.08, armR: 0.1 } })
    .key(1.4, GUARD_BOW, { ease: 'spline' })
    .key(2.0, exhale, { ease: 'spline', delay: { armL: 0.08, armR: 0.1 } })
    .key(2.6, GUARD_BOW, { ease: 'spline' });
}

/**
 * 拉弓放箭：侧过身、举弓搭箭，左臂平伸指向前方，右手把弦拉到下巴边上，松手时右手往后一弹。
 * 1.25 秒：搭箭 0.26 → 拉满 0.62（windup_end）→ 放箭 0.68（hit）→ 举着弓看箭 0.95 → 回待机 1.25（recover_end = 片段末尾）。
 * 内核的前摇 0.7 秒从 0 播到 hit，正好一倍速。
 */
export function bowShot(rig: HumanoidRig): ClipBuilder {
  // 搭箭：身子转过来一半，弓举到身前，右手到弓边上
  const nock = pose(GUARD_BOW, {
    hips: { at: [0, -0.08, 0], twist: 40, bend: 3 },
    torso: { twist: 12, bend: 2 },
    legL: { at: [-0.1, 0.2], yaw: 20 },
    legR: { at: [0.16, -0.14], yaw: 70 },
    armL: { dir: [-0.05, 0.05, 1], reach: 0.85, blade: [0.05, 1, 0.04], pole: [-0.7, -0.6, -0.2] },
    armR: { hand: [0.06, 1.3, 0.36], fist: 0.5 },
  });
  // 拉满：侧身对着前方（左肩在前），左臂平伸，右手勾着弦到下巴，右肘抬平往后
  const draw = pose(GUARD_BOW, {
    hips: { at: [0, -0.1, 0], twist: 60, bend: 2 },
    torso: { twist: 24, bend: -2 },
    look: [0, 0.02, 1],
    legL: { at: [-0.1, 0.2], yaw: 24 },
    legR: { at: [0.16, -0.14], yaw: 74 },
    armL: { dir: [0, 0.06, 1], reach: 0.99, blade: [0.08, 1, 0], pole: [-0.6, -0.7, 0], shrug: 4 },
    armR: { hand: [0.03, 1.47, 0.04], fist: 0.6, pole: [0.15, 0.25, -1], shrug: 6 },
  });
  // 放箭：右手松开往后一弹，弓梢往前一点
  const loose = pose(draw, {
    armL: { dir: [0, 0.04, 1], reach: 0.99, blade: [0.12, 0.98, 0.12], pole: [-0.6, -0.7, 0], shrug: 4 },
    armR: { hand: [0.08, 1.46, -0.1], fist: 0.1, pole: [0.15, 0.25, -1], shrug: 6 },
  });
  const follow = pose(loose, {
    hips: { at: [0, -0.1, 0], twist: 58, bend: 3 },
    armL: { dir: [0, 0.0, 1], reach: 0.97, blade: [0.12, 0.98, 0.12], pole: [-0.6, -0.7, 0], shrug: 2 },
    armR: { hand: [0.14, 1.38, -0.08], fist: 0.2, pole: [0.15, 0.25, -1], shrug: 4 },
  });
  return new ClipBuilder(rig, 'bow_shot')
    .key(0, GUARD_BOW)
    .key(0.26, nock, { ease: 'inOut', step: { legL: 0.03, legR: 0.02 } })
    .key(0.62, draw, { ease: 'inOutSine', delay: { armR: 0.03 } })
    .key(0.68, loose, { ease: 'outCubic' })
    .key(0.95, follow, { ease: 'inOutSine' })
    .key(1.25, GUARD_BOW, { ease: 'inOut', step: { legL: 0.03, legR: 0.02 } })
    .marker('windup_end', 0.62)
    .marker('hit', 0.68)
    .marker('recover_end', 1.25);
}

// ───────────────────────── 盾 ─────────────────────────

/** 举盾：蹲在盾后面，左小臂横在胸前把盾顶在身前（盾沿到鼻子），右手的短刀垂在右腿外侧、刀尖斜指前下方（从盾的下沿外面过去，不扎穿盾） */
const SHIELD_ARM_L: ArmSpec = { hand: [0.0, 1.04, 0.4], blade: [0.3, 0.95, 0.0], edge: [0.95, -0.3, 0.1], pole: [-0.9, -0.3, 0.3], fist: 1 };
export const GUARD_SHIELD: PoseSpec = {
  hips: { at: [0, -0.2, 0], twist: 8, bend: 14 },
  torso: { twist: 0, bend: 6 },
  look: [0, 0.05, 1],
  legL: { at: [-0.2, 0.24], yaw: -10 },
  legR: { at: [0.22, -0.22], yaw: 30 },
  armL: SHIELD_ARM_L,
  armR: { hand: [0.32, 0.74, 0.1], blade: [0.2, -0.38, 0.9] },
};

/** 举盾站姿：1.8 秒一次呼吸，盾跟着一起一伏 */
export function idleShield(rig: HumanoidRig): ClipBuilder {
  const breathe = pose(GUARD_SHIELD, {
    hips: { at: [0.003, -0.215, -0.005], twist: 8, bend: 15 },
    torso: { twist: 0, bend: 8 },
    armL: { ...SHIELD_ARM_L, hand: [0.0, 1.025, 0.4] },
    armR: { hand: [0.32, 0.725, 0.1], blade: [0.2, -0.4, 0.89] },
  });
  return new ClipBuilder(rig, 'idle_shield', { loop: true })
    .key(0, GUARD_SHIELD)
    .key(0.9, breathe, { ease: 'spline', delay: { armL: 0.06, armR: 0.08 } })
    .key(1.8, GUARD_SHIELD, { ease: 'spline' });
}

/** 举盾走的一条腿：phase 0 = 这只脚落地。着地段占一半，脚钉在地上匀速后移；腾空段贴着地面迈过去 */
function shieldLeg(phase: number, side: number): PoseSpec['legL'] {
  const stance = 0.5;
  const half = (SHIELD_WALK_METRES_PER_CYCLE * stance) / 2;
  const p = ((phase % 1) + 1) % 1;
  const fwd =
    p <= stance
      ? half - 2 * half * (p / stance)
      : cyclic(
          [
            [0, half],
            [stance / 2, 0],
            [stance, -half],
            [0.66, -half * 0.55],
            [0.84, half * 0.6],
            [0.95, half],
          ],
          p,
        );
  const lift = p <= stance ? 0 : Math.max(0, 0.09 * Math.sin((Math.PI * (p - stance)) / (1 - stance)));
  const heel = p <= stance ? 26 * Math.max(0, (p - 0.3) / 0.2) : cyclic([[0, -6], [0.3, 0], [stance, 26], [0.7, 18], [0.9, -6]], p);
  return { at: [side * 0.17, fwd], lift, heel, yaw: side * 8, knee: [side * 0.15, 0.1, 1] };
}

/** 举盾小步走：蹲着、上身和盾不动，两脚贴地快步往前挪。0.8 秒一个周期，SHIELD_WALK_METRES_PER_CYCLE 米 */
export function walkShield(rig: HumanoidRig): ClipBuilder {
  const b = new ClipBuilder(rig, 'walk_shield', { loop: true });
  const n = 24;
  const TAU = Math.PI * 2;
  for (let i = 0; i <= n; i++) {
    const phase = i / n;
    const c = Math.cos(TAU * phase);
    const bob = -0.21 - 0.012 * Math.cos(TAU * 2 * (phase - 0.08));
    const spec: PoseSpec = pose(GUARD_SHIELD, {
      hips: { at: [0.012 * Math.cos(TAU * (phase - 0.15)), bob, 0.02], twist: 4 - 4 * c, bend: 16 },
      torso: { twist: 4 * c, bend: 6 },
      legR: shieldLeg(phase, 1),
      legL: shieldLeg(phase + 0.5, -1),
    });
    b.key(SHIELD_WALK_DURATION * phase, spec, { ease: 'linear' });
  }
  b.marker('foot_r', 0).marker('foot_l', SHIELD_WALK_DURATION / 2);
  return b;
}

/**
 * 盾击：把盾高高抡过头顶（身前整个空出来——打它的窗口），上步把盾砸下去。
 * 1.05 秒：抡到顶 0.36（windup_end）→ 砸下 0.46（hit）→ 起盾回到身前 0.8 → 回举盾站姿 1.05（recover_end = 片段末尾）。
 */
export function shieldBash(rig: HumanoidRig): ClipBuilder {
  const raise = pose(GUARD_SHIELD, {
    hips: { at: [0.02, -0.12, -0.08], twist: 12, bend: -2 },
    torso: { twist: 2, bend: -10 },
    look: [0, 0.2, 1],
    legL: { at: [-0.2, 0.24], yaw: -10, heel: 10 },
    armL: { hand: [-0.08, 1.72, 0.3], blade: [0.35, 0.9, 0.2], pole: [-0.8, 0, -0.2], fist: 1, shrug: 16 },
    armR: { hand: [0.32, 0.8, -0.04], blade: [0.2, -0.4, 0.9] },
  });
  const slam = pose(GUARD_SHIELD, {
    hips: { at: [-0.02, -0.3, 0.2], twist: 2, bend: 20 },
    torso: { twist: -4, bend: 14 },
    look: [0, -0.15, 1],
    legL: { at: [-0.2, 0.52], yaw: -8 },
    legR: { at: [0.22, -0.26], yaw: 30, heel: 30 },
    armL: { hand: [0.06, 1.0, 0.55], blade: [0.2, 0.75, 0.6], pole: [-0.8, -0.3, 0], fist: 1 },
    armR: { hand: [0.32, 0.78, 0.14], blade: [0.25, -0.25, 0.93] },
  });
  const settle = pose(slam, {
    hips: { at: [-0.02, -0.32, 0.2], twist: 2, bend: 21 },
    armL: { hand: [0.06, 0.99, 0.55], blade: [0.2, 0.78, 0.58], pole: [-0.8, -0.3, 0], fist: 1 },
  });
  const back = pose(GUARD_SHIELD, {
    hips: { at: [0, -0.24, 0.1], twist: 6, bend: 16 },
    legL: { at: [-0.2, 0.36], yaw: -10 },
  });
  return new ClipBuilder(rig, 'shield_bash')
    .key(0, GUARD_SHIELD)
    .key(0.36, raise, { ease: 'out', delay: { armL: 0.02 } })
    .key(0.46, slam, { ease: 'inCubic', step: { legL: 0.05 }, easeFor: { legL: 'out' }, delay: { hips: -0.015 } })
    .key(0.56, settle, { ease: 'out' })
    .key(0.8, back, { ease: 'inOut', step: { legL: 0.03 } })
    .key(1.05, GUARD_SHIELD, { ease: 'inOutSine', step: { legL: 0.02 } })
    .marker('windup_end', 0.36)
    .marker('hit', 0.46)
    .marker('recover_end', 1.05);
}

// ───────────────────────── 鼓 ─────────────────────────

/** 两只手各一根鼓槌：右手在 hand，左手在它的镜像；mallet = 右手鼓槌的方向（左手镜像） */
function mallets(hand: Ruf, mallet: Ruf, extra: ArmSpec = {}): Pick<PoseSpec, 'armL' | 'armR'> {
  return {
    armR: { hand, blade: mallet, pole: [1, -0.3, -0.2], ...extra },
    armL: { hand: [-hand[0], hand[1], hand[2]], blade: [-mallet[0], mallet[1], mallet[2]], pole: [-1, -0.3, -0.2], ...extra },
  };
}

/** 站在鼓后面：身子略往后仰（肚子顶着鼓），两手的鼓槌悬在鼓面上方 */
export const GUARD_DRUM: PoseSpec = {
  hips: { at: [0, -0.06, -0.02], twist: 0, bend: 2 },
  torso: { twist: 0, bend: -3 },
  legL: { at: [-0.16, 0.06], yaw: -12 },
  legR: { at: [0.16, -0.06], yaw: 12 },
  ...mallets([0.3, 1.46, 0.42], [-0.84, -0.26, 0.48]),
};

/** 1.75 米标准身材的髋高（米） */
const REF_HIPS = ((p) => p.ankleHeight + p.calfLength + p.thighLength + p.pelvisRise)(defaultProportions(1.75));

/**
 * 鼓挎在髋上：两手（鼓槌）的高度要跟着髋走，不跟着身高走。胖大汉腿短、髋低，按身高等比缩放的手位会悬在鼓的上方三十厘米。
 * 这里把姿势里两只手的高度按这副骨架的髋高平移（按 1.75 米身高折算后和标准身材的差）。
 */
function onDrum(rig: HumanoidRig, p: PoseSpec): PoseSpec {
  const k = rig.proportions.height / 1.75;
  const dy = rig.restPositions[rig.index.hips]![1] / k - REF_HIPS;
  if (Math.abs(dy) < 1e-4) return p;
  const shift = (a: ArmSpec | undefined): ArmSpec | undefined => (a?.hand && a.space !== 'chest' ? { ...a, hand: [a.hand[0], a.hand[1] + dy, a.hand[2]] } : a);
  const out: PoseSpec = { ...p };
  const l = shift(p.armL);
  const r = shift(p.armR);
  if (l) out.armL = l;
  if (r) out.armR = r;
  return out;
}

/** 鼓手待机：2.4 秒一次呼吸，鼓槌跟着点一点 */
export function idleDrum(rig: HumanoidRig): ClipBuilder {
  const breathe = pose(GUARD_DRUM, {
    hips: { at: [0, -0.075, -0.02], twist: 0, bend: 3 },
    torso: { twist: 0, bend: -1 },
    ...mallets([0.3, 1.45, 0.425], [-0.84, -0.28, 0.47]),
  });
  const g = onDrum(rig, GUARD_DRUM);
  return new ClipBuilder(rig, 'idle_drum', { loop: true })
    .key(0, g)
    .key(1.2, onDrum(rig, breathe), { ease: 'spline', delay: { armL: 0.08, armR: 0.06 } })
    .key(2.4, g, { ease: 'spline' });
}

/** 鼓手跑：腿照常跑，两手提着鼓槌架在鼓上方不摆（摆臂会穿过鼓），前俯少一点（鼓挎在肚子前） */
export function runDrum(rig: HumanoidRig): ClipBuilder {
  return run(rig, 'run_drum', false, {
    lean: -8,
    armR: (phase) => ({ space: 'chest', hand: [0.3, 0.1 + 0.015 * Math.cos(Math.PI * 4 * phase), 0.38], blade: [-0.85, -0.2, 0.48], pole: [1, -0.3, -0.2] }),
    armL: (phase) => ({ space: 'chest', hand: [-0.3, 0.1 + 0.015 * Math.cos(Math.PI * 4 * phase), 0.38], blade: [0.85, -0.2, 0.48], pole: [-1, -0.3, -0.2] }),
  });
}

/**
 * 擂鼓：两槌高高举起，一齐砸在鼓面上，弹起来再举、再砸。1.06 秒：举到顶 0.3（windup_end）→ 第一槌 0.38（hit）
 * → 再举 0.62 → 第二槌 0.72（beat2）→ 弹起 0.8 → 回待机 1.06（recover_end = 片段末尾）。命中的两拍两根槌头都落在 DRUM_FACE 上。
 * 内核的收招只有 0.4 秒（从第一槌之后 0.2 秒起），第二槌和收回都在里面：收回写得短，铺下来差不多 1.2 倍速。
 */
export function drumBeat(rig: HumanoidRig): ClipBuilder {
  const raise = pose(GUARD_DRUM, {
    hips: { at: [0, -0.04, -0.04], twist: 0, bend: -2 },
    torso: { twist: 0, bend: -8 },
    look: [0, 0.15, 1],
    ...mallets([0.27, 1.7, 0.16], [-0.12, 0.8, -0.58], { shrug: 14 }),
  });
  const strike = pose(GUARD_DRUM, {
    hips: { at: [0, -0.11, 0.0], twist: 0, bend: 8 },
    torso: { twist: 0, bend: 5 },
    look: [0, -0.3, 1],
    ...mallets([0.3, 1.37, 0.44], [-0.84, -0.26, 0.48]),
  });
  const rebound = pose(strike, {
    hips: { at: [0, -0.09, -0.01], twist: 0, bend: 5 },
    torso: { twist: 0, bend: 1 },
    ...mallets([0.3, 1.47, 0.42], [-0.86, 0.0, 0.5], { shrug: 4 }),
  });
  const raise2 = pose(raise, {
    hips: { at: [0, -0.05, -0.03], twist: 0, bend: 0 },
    torso: { twist: 0, bend: -6 },
    ...mallets([0.25, 1.64, 0.2], [-0.12, 0.75, -0.65], { shrug: 10 }),
  });
  const g = onDrum(rig, GUARD_DRUM);
  return new ClipBuilder(rig, 'drum_beat')
    .key(0, g)
    .key(0.3, onDrum(rig, raise), { ease: 'out', delay: { armL: 0.02 } })
    .key(0.38, onDrum(rig, strike), { ease: 'inCubic', delay: { hips: -0.01 } })
    .key(0.46, onDrum(rig, rebound), { ease: 'out' })
    .key(0.62, onDrum(rig, raise2), { ease: 'inOut', delay: { armR: 0.015 } })
    .key(0.72, onDrum(rig, strike), { ease: 'inCubic', delay: { hips: -0.01 } })
    .key(0.8, onDrum(rig, rebound), { ease: 'out' })
    .key(1.06, g, { ease: 'inOutSine' })
    .marker('windup_end', 0.3)
    .marker('hit', 0.38)
    .marker('beat2', 0.72)
    .marker('recover_end', 1.06);
}

// ───────────────────────── 火药匪 ─────────────────────────

/**
 * 点着引线之后原地跺脚发抖：弓着背、两手攥着胸前的背带，两只脚轮流飞快地跺（脚不往后蹬——人不动，不能像跑步那样滑），
 * 浑身哆嗦。0.4 秒循环（左右各跺一下）。原来用跑步片段加速循环：原地播跑步时着地的脚是往后滑的，像在冰上蹬。
 */
export function fuseJitter(rig: HumanoidRig): ClipBuilder {
  const base: PoseSpec = {
    hips: { at: [0, -0.16, 0.02], twist: 4, bend: 18 },
    torso: { twist: 0, bend: 10 },
    look: [0, 0, 1],
    legL: { at: [-0.14, 0.04], yaw: -10 },
    legR: { at: [0.14, -0.02], yaw: 14 },
    armR: { hand: [0.12, 1.02, 0.32], fist: 1, pole: [0.3, -1, -0.2], shrug: 10 },
    armL: { hand: [-0.12, 1.02, 0.32], fist: 1, pole: [-0.3, -1, -0.2], shrug: 10 },
  };
  const upR = pose(base, {
    hips: { at: [-0.012, -0.15, 0.02], twist: 1, bend: 18, side: -3 },
    torso: { twist: 3, bend: 11, side: 2 },
    legR: { at: [0.14, -0.02], yaw: 14, lift: 0.09, heel: 10 },
    armR: { hand: [0.12, 1.03, 0.32], fist: 1, pole: [0.3, -1, -0.2], shrug: 13 },
  });
  const down = pose(base, { hips: { at: [0, -0.18, 0.02], twist: 4, bend: 19 }, torso: { twist: 0, bend: 11 } });
  const upL = pose(base, {
    hips: { at: [0.012, -0.15, 0.02], twist: 7, bend: 18, side: 3 },
    torso: { twist: -3, bend: 11, side: -2 },
    legL: { at: [-0.14, 0.04], yaw: -10, lift: 0.09, heel: 10 },
    armL: { hand: [-0.12, 1.03, 0.32], fist: 1, pole: [-0.3, -1, -0.2], shrug: 13 },
  });
  return new ClipBuilder(rig, 'fuse_jitter', { loop: true })
    .key(0, down)
    .key(0.1, upR, { ease: 'spline' })
    .key(0.2, down, { ease: 'spline' })
    .key(0.3, upL, { ease: 'spline' })
    .key(0.4, down, { ease: 'spline' })
    .marker('foot_l', 0)
    .marker('foot_r', 0.2);
}
