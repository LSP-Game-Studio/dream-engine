// 同行的人：被打倒、爬起来、接住一坛酒仰头喝。
// 三段都是空手写的（同行的人都空着手），站架是 GUARD_UNARMED。
//   knockdown  1.1 秒，不循环：中招 → 腿软 → 坐地 → 仰面躺平，停在最后一帧（倒地的状态挂多久就躺多久）。
//              和 death 的区别：两手是空的、摊开的，躺下的姿势留着一条屈起的腿——"还会起来"，不是尸体的"大"字
//   getup      1.5 秒：从 knockdown 的最后一帧起——撑地坐起、收腿、单膝跪、站起来回到空手的站架
//   drink      2.0 秒：右手攥着坛口提着酒坛，举到嘴边、坛底朝上翘，仰头灌；喝完把坛子往身侧一甩。
//              坛子是道具（表现数据给 weapon_r 挂一只缩小的酒坛，倒过来挂：坛口在握点、坛底沿 +Y），片段里不画
// 标记：knockdown 的 ground（躺到地上的那一刻）；getup 的 stand（站直的那一刻）；drink 的 sip_start / sip_end（灌的那一段）、
// toss（甩坛子的那一刻）。

import { ClipBuilder, pose } from '../author';
import type { PoseSpec } from '../author';
import type { HumanoidRig } from '../skeleton';
import { FOOT_L, FOOT_R, GUARD_UNARMED } from './stance';

const g = GUARD_UNARMED;

/** 酒坛沿 weapon_r +Y 的范围（米，相对握点；缩小后的酒坛约 0.3 米高，坛口攥在拳里、坛底沿 +Y） */
export const JAR_EXTENT = { butt: -0.03, tip: 0.3 } as const;

/** 仰面躺平（knockdown 的最后一帧，getup 的第一帧） */
export const LYING: PoseSpec = pose(g, {
  hips: { at: [0.02, -0.87, -0.58], twist: 6, bend: -86 },
  torso: { twist: -3, bend: -2 },
  look: null,
  neck: { bend: -3 },
  head: { bend: -4, twist: 22 },
  // 两手摊在身侧的地上（肘不低于地、肩外旋不过 90°：同 death 的躺平）
  armR: { hand: [0.66, 0.06, -1.0], pole: [0.2, 1, 0.3], fingers: [0.9, 0, -0.4], palm: [0, 1, 0], fist: 0.25 },
  armL: { hand: [-0.66, 0.06, -1.0], pole: [-0.2, 1, 0.3], fingers: [-0.9, 0, -0.4], palm: [0, 1, 0], fist: 0.25 },
  // 左腿伸着，右腿屈起——还有力气
  legL: { at: [-0.17, 0.24], yaw: -14, knee: [-0.35, 1, 0.2] },
  legR: { at: [0.22, 0.02], yaw: 26, heel: -20, knee: [0.4, 1, 0.3] },
});

/** 被打倒：1.1 秒，停在躺平的那一帧 */
export function knockdown(rig: HumanoidRig): ClipBuilder {
  // 中招：上身后仰，两臂被震开
  const hit = pose(g, {
    hips: { at: [0.02, -0.12, -0.12], twist: 26, bend: -10 },
    torso: { twist: 8, bend: -16, side: 4 },
    look: null,
    neck: { bend: -10 },
    head: { bend: -18, twist: 6 },
    armR: { dir: [0.75, -0.2, 0.35], reach: 0.88, fingers: [0.7, 0.3, 0.6], fist: 0.2, shrug: 12 },
    armL: { dir: [-0.7, 0.05, 0.45], reach: 0.85, fist: 0.2, shrug: 12 },
    legL: { at: FOOT_L, yaw: -5, heel: 12 },
  });
  // 腿软：膝盖弯下去，人往后坐
  const buckle = pose(hit, {
    hips: { at: [0.02, -0.4, -0.3], twist: 18, bend: -22 },
    torso: { twist: 5, bend: -10 },
    neck: { bend: 6 },
    head: { bend: 12, twist: 4 },
    armR: { dir: [0.85, 0.1, 0.2], reach: 0.9, fist: 0.2 },
    armL: { dir: [-0.85, 0.2, 0.25], reach: 0.9, fist: 0.2 },
    legL: { at: [-0.16, 0.24], yaw: -10 },
    legR: { at: [0.2, -0.2], yaw: 40, heel: 30 },
  });
  // 坐地：臀部着地，两手往身后一撑没撑住
  const sit = pose(hit, {
    hips: { at: [0.02, -0.82, -0.52], twist: 8, bend: -42 },
    torso: { twist: 2, bend: -14 },
    neck: { bend: 8 },
    head: { bend: 16 },
    armR: { dir: [0.9, -0.2, -0.2], reach: 0.9, fist: 0.2 },
    armL: { dir: [-0.9, -0.15, -0.25], reach: 0.9, fist: 0.2 },
    legL: { at: [-0.16, 0.22], yaw: -12, heel: -15 },
    legR: { at: [0.22, 0.0], yaw: 30, heel: -10 },
  });
  const bounce = pose(LYING, {
    hips: { at: [0.02, -0.85, -0.58], bend: -83 },
    head: { bend: 3, twist: 14 },
  });
  return new ClipBuilder(rig, 'knockdown')
    .key(0, g)
    .key(0.1, hit, { ease: 'outCubic', delay: { head: 0.02, armL: 0.02, armR: 0.02 } })
    .key(0.3, buckle, { ease: 'inOutSine', step: { legL: 0.03 }, delay: { armL: 0.03, armR: 0.03 } })
    .key(0.54, sit, { ease: 'linear', delay: { head: 0.02 } })
    .key(0.74, LYING, { ease: 'out', delay: { head: 0.03, armL: 0.04, armR: 0.03 } })
    .key(0.86, bounce, { ease: 'inOutSine' })
    .key(1.0, LYING, { ease: 'inOutSine' })
    .key(1.1, LYING, { ease: 'linear' })
    .marker('ground', 0.72);
}

/** 爬起来：1.5 秒，从躺平起、回到空手的站架 */
export function getup(rig: HumanoidRig): ClipBuilder {
  // 仰卧起坐：上身抬起来，两手往前够膝盖，头先抬
  const prop = pose(LYING, {
    hips: { at: [0.02, -0.84, -0.5], twist: 4, bend: -58 },
    torso: { twist: 0, bend: 12 },
    neck: { bend: 10 },
    head: { bend: 14, twist: 0 },
    armR: { dir: [0.28, 0.25, 0.93], reach: 0.9, fist: 0.3 },
    armL: { dir: [-0.28, 0.25, 0.93], reach: 0.9, fist: 0.3 },
  });
  // 坐起：上身前俯，收腿、脚踩到身下，两手搭在膝前
  const sit = pose(LYING, {
    hips: { at: [0.02, -0.8, -0.42], twist: 10, bend: -8 },
    torso: { twist: 4, bend: 26 },
    look: [0, -0.2, 1],
    neck: { bend: 0 },
    head: { bend: 0, twist: 0 },
    armR: { dir: [0.3, -0.45, 0.84], reach: 0.85, fist: 0.4 },
    armL: { dir: [-0.3, -0.45, 0.84], reach: 0.85, fist: 0.4 },
    legL: { at: [-0.18, 0.38], yaw: -10, heel: -10 },
    legR: { at: [0.18, -0.12], yaw: 20, heel: 20 },
  });
  // 单膝跪：重心挪到前脚上，右膝点地，两手垂在身前
  const kneel = pose(g, {
    hips: { at: [0.02, -0.5, -0.08], twist: 14, bend: 22 },
    torso: { twist: 4, bend: 18 },
    look: [0, 0, 1],
    armR: { dir: [0.35, -0.7, 0.6], reach: 0.82, fist: 0.5 },
    armL: { dir: [-0.3, -0.75, 0.58], reach: 0.82, fist: 0.5 },
    legL: { at: [-0.16, 0.36], yaw: -6 },
    legR: { at: [0.18, -0.42], yaw: 30, heel: 40 },
  });
  // 起身：前脚蹬地，人往上拔
  const rise = pose(g, {
    hips: { at: [0.01, -0.24, -0.04], twist: 22, bend: 10 },
    torso: { twist: 4, bend: 8 },
    legL: { at: FOOT_L, yaw: -5 },
    legR: { at: [0.19, -0.32], yaw: 46, heel: 14 },
  });
  return new ClipBuilder(rig, 'getup')
    .key(0, LYING)
    .key(0.3, prop, { ease: 'inOutSine', delay: { head: -0.04 } })
    .key(0.62, sit, { ease: 'inOutSine', step: { legR: 0.06 }, delay: { armL: 0.04 } })
    .key(0.95, kneel, { ease: 'inOut', step: { legL: 0.06, legR: 0.05 } })
    .key(1.25, rise, { ease: 'out', step: { legR: 0.04 } })
    .key(1.5, g, { ease: 'inOutSine' })
    .marker('stand', 1.25);
}

/** 喝酒：2.0 秒。0.35 秒把坛子举起来，0.55–1.45 仰头灌，1.7 秒往身侧一甩，回到站架 */
export function drink(rig: HumanoidRig): ClipBuilder {
  // 接住：右手攥着坛口提在身前（坛子垂在拳下往前斜），左手护在胸前
  const catchJar = pose(g, {
    hips: { at: [0, -0.16, -0.04], twist: 18, bend: 4 },
    torso: { twist: 4, bend: 6 },
    armR: { dir: [0.22, -0.96, 0.15], reach: 0.95, blade: [0.05, -0.35, 0.94], fist: 1 },
    armL: { hand: [-0.08, 1.16, 0.4], fist: 0.2 },
  });
  // 举到嘴边：坛口凑到嘴上，坛底往前上翘；仰头、挺胸，重心略后坐
  const lift = pose(g, {
    hips: { at: [0, -0.13, -0.04], twist: 12, bend: -2 },
    torso: { twist: 2, bend: -5 },
    look: null,
    neck: { bend: -16 },
    head: { bend: -26 },
    armR: { hand: [0.09, 1.5, 0.2], blade: [-0.1, 0.95, 0.1], fist: 1, shrug: 10 },
    armL: { dir: [-0.3, -0.85, 0.35], reach: 0.93, fist: 0.3 },
  });
  // 灌的那一段：头再仰一点，坛底翘得更高（来回两口）
  const gulp = pose(lift, {
    hips: { at: [0, -0.14, -0.05], twist: 12, bend: -3 },
    torso: { twist: 2, bend: -8 },
    neck: { bend: -20 },
    head: { bend: -32 },
    armR: { hand: [0.08, 1.52, 0.18], blade: [-0.1, 0.98, -0.05], fist: 1, shrug: 12 },
  });
  // 甩：坛子往右后方一甩，人顺势拧过去
  const toss = pose(g, {
    hips: { at: [0.03, -0.16, -0.02], twist: 40, bend: 4 },
    torso: { twist: 22, bend: 2 },
    armR: { dir: [0.85, 0.1, -0.35], reach: 0.95, fist: 0.6, shrug: 6 },
    armL: { dir: [-0.3, -0.9, 0.25], reach: 0.95, fist: 0.2 },
    legR: { at: FOOT_R, yaw: 54, heel: 8 },
  });
  return new ClipBuilder(rig, 'drink')
    .key(0, g)
    .key(0.18, catchJar, { ease: 'out', delay: { armL: 0.03 } })
    .key(0.48, lift, { ease: 'inOutSine', delay: { head: 0.06, armL: 0.02 } })
    .key(0.8, gulp, { ease: 'inOutSine' })
    .key(1.05, lift, { ease: 'inOutSine' })
    .key(1.35, gulp, { ease: 'inOutSine' })
    .key(1.7, toss, { ease: 'inOut', delay: { armL: -0.04, head: 0.02 } })
    .key(2.0, g, { ease: 'inOutSine' })
    .marker('sip_start', 0.55)
    .marker('sip_end', 1.45)
    .marker('toss', 1.7);
}
