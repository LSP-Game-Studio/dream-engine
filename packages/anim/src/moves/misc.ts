// 掌击、受击、闪避、引导架势、死亡。

import { ClipBuilder, pose } from '../author';
import type { PoseSpec } from '../author';
import type { HumanoidRig } from '../skeleton';
import { FOOT_L, FOOT_R, GUARD, GUARD_UNARMED } from './stance';

/** 推掌：右掌自腰间直推而出。0.52 秒 */
export function palmStrike(rig: HumanoidRig): ClipBuilder {
  const g = GUARD_UNARMED;
  // 蓄势：沉身后坐，右掌收到腰间，左掌在身前划弧护住
  const windup = pose(g, {
    hips: { at: [0.04, -0.21, -0.1], twist: 46, bend: 4 },
    torso: { twist: 24, bend: 2 },
    legL: { at: FOOT_L, yaw: -4, heel: 12 },
    legR: { at: FOOT_R, yaw: 54 },
    armR: { dir: [0.35, -0.75, -0.42], reach: 0.52, pole: [0.5, -0.3, -0.8], fingers: [0, 0, 1], fist: 0 },
    armL: { dir: [0.2, -0.12, 1], reach: 0.84, fingers: [0.3, 0.8, 0.5], palm: [0.4, -0.3, 0.85], fist: 0 },
  });
  // 命中：左弓步，右掌直推，掌心向前、指尖朝上；左拳收回腰间
  const contact = pose(g, {
    hips: { at: [-0.02, -0.24, 0.2], twist: -28, bend: 10 },
    torso: { twist: -22, bend: 8 },
    legL: { at: [-0.15, 0.54], yaw: -4 },
    legR: { at: FOOT_R, yaw: 40, heel: 10 },
    armR: { dir: [-0.1, -0.03, 1], reach: 0.983, fingers: [0, 0.94, 0.34], palm: [0, 0.1, 1], fist: 0, forward: 10 },
    armL: { dir: [-0.3, -0.75, -0.45], reach: 0.55, pole: [-0.2, 0.1, -1], fist: 0.9 },
  });
  const hold = pose(contact, {
    hips: { at: [-0.02, -0.245, 0.215], twist: -30, bend: 11 },
  });
  const pull = pose(g, {
    hips: { at: [0, -0.16, 0.07], twist: 6, bend: 6 },
    torso: { twist: 0, bend: 6 },
    legL: { at: [-0.15, 0.4], yaw: -5 },
    armR: { dir: [0.1, -0.5, 0.75], reach: 0.72, fingers: [0, 0.7, 0.7], palm: [-0.2, -0.3, 0.9], fist: 0 },
    armL: { dir: [-0.4, -0.4, 0.6], reach: 0.6, fingers: [0.1, 0.8, 0.5], fist: 0.2 },
  });
  return new ClipBuilder(rig, 'palm_strike')
    .key(0, g)
    .key(0.15, windup, { ease: 'inOutSine', delay: { hips: -0.016, torso: -0.008 } })
    .key(0.22, contact, { ease: 'in', step: { legL: 0.04 }, easeFor: { legL: 'out' }, delay: { hips: -0.012, torso: -0.006 } })
    .key(0.28, hold, { ease: 'out' })
    .key(0.425, pull, { ease: 'spline', step: { legL: 0.03 } })
    .key(0.52, g, { ease: 'spline', step: { legL: 0.02 } })
    .marker('windup_end', 0.15)
    .marker('hit', 0.22)
    .marker('recover_end', 0.43);
}

/** 受击后仰：0.25 秒。也当叠加脉冲用（参考帧 = 第 0 帧，只叠 HURT_ADDITIVE_JOINTS） */
export function hurt(rig: HumanoidRig): ClipBuilder {
  // 贴上模型、按游戏相机看，初稿的后仰几乎看不出来：幅度加大约一倍，肩被打得往后拧，头后甩，后脚跟撑地
  const snap = pose(GUARD, {
    hips: { at: [0.05, -0.17, -0.17], twist: 44, bend: -14 },
    torso: { twist: 22, bend: -24, side: 9 },
    look: [0.35, 0.55, 1],
    legL: { at: FOOT_L, yaw: -5, heel: 22 },
    legR: { at: [0.2, -0.33], yaw: 52 },
    armR: { hand: [0.5, 1.0, -0.2], blade: [0.45, 0.12, 0.89], shrug: 16 },
    armL: { hand: [-0.34, 1.3, 0.1], fingers: [-0.3, 0.85, 0.4], fist: 0.3, shrug: 16 },
  });
  const rebound = pose(GUARD, {
    hips: { at: [0, -0.14, 0.0], twist: 30, bend: 9 },
    torso: { twist: 6, bend: 10 },
    look: [0, -0.1, 1],
  });
  return new ClipBuilder(rig, 'hurt')
    .key(0, GUARD)
    .key(0.06, snap, { ease: 'outCubic', delay: { head: 0.015, armL: 0.02, armR: 0.02 }, step: { legR: 0.02 } })
    .key(0.17, rebound, { ease: 'inOut', delay: { head: 0.02 }, step: { legR: 0.02 } })
    .key(0.25, GUARD, { ease: 'inOutSine' })
    .marker('recover_end', 0.25);
}

/**
 * 闪身滑步：压低前窜，双臂后掠、剑拖在身后。0.45 秒。位移由内核给。
 * 右手是正握：手臂向后掠时拳眼朝下，剑身自然指向斜下方——所以剑是向右后外侧斜掠出去的，
 * 不是顺着手臂的延长线平拖在身后（那样腕要尺偏 50° 以上，做不到；初版就是那样写的，
 * 求解器只好把肩拧过去凑）。蹬地、落地两拍剑也在右外侧，整段剑路是连着的一道弧。
 */
export function dodge(rig: HumanoidRig): ClipBuilder {
  // 蹬地：压低，身体前倾
  const load = pose(GUARD, {
    hips: { at: [0, -0.25, 0.02], twist: 12, bend: 26 },
    torso: { twist: 4, bend: 14 },
    look: [0, 0, 1],
    legL: { at: [-0.14, 0.24], yaw: -4 },
    legR: { at: [0.17, -0.3], yaw: 30, heel: 40 },
    armR: { dir: [0.62, -0.72, -0.2], reach: 0.9, blade: [0.72, -0.2, -0.66] },
    armL: { dir: [-0.25, -0.55, 0.7], reach: 0.65, fist: 0.5 },
  });
  // 腾空：身体拉平前窜，后腿蹬直，前膝提起，双臂后掠
  // （按游戏相机 45° 俯视看，初稿的前倾 40° + 14° 读起来还是"站着滑出去"：胯再沉 8 厘米，躯干一共前倾到 70° 上下）
  const glide = pose(GUARD, {
    hips: { at: [0, -0.3, 0.14], twist: 0, bend: 50 },
    torso: { twist: -6, bend: 20 },
    look: [0, 0.02, 1],
    legL: { at: [-0.1, 0.34], lift: 0.22, heel: 15, yaw: 0 },
    legR: { at: [0.13, -0.66], lift: 0.14, heel: 75, yaw: 8 },
    armR: { dir: [0.4, -0.3, -0.87], reach: 0.96, pole: [0.3, 0.9, -0.3], blade: [0.66, -0.64, -0.38] },
    armL: { dir: [-0.4, -0.35, -0.85], reach: 0.92, fist: 0.4 },
  });
  // 腾空后半：前腿伸出去找地、后腿收上来，身体再压低一点并拧向落地那一侧——这 0.1 秒不能是定住的
  const glide2 = pose(glide, {
    hips: { at: [0, -0.33, 0.1], twist: 10, bend: 42 },
    torso: { twist: 2, bend: 16 },
    legL: { at: [-0.12, 0.44], lift: 0.05, heel: -12 },
    legR: { at: [0.15, -0.5], lift: 0.24, heel: 60, yaw: 16 },
    armR: { dir: [0.48, -0.45, -0.75], reach: 0.94, pole: [0.3, 0.9, -0.3], blade: [0.71, -0.62, -0.33] },
    armL: { dir: [-0.45, -0.5, -0.6], reach: 0.85, fist: 0.4 },
  });
  // 落地：前脚着地屈膝缓冲，后腿跟进
  const land = pose(GUARD, {
    hips: { at: [0, -0.27, 0.05], twist: 16, bend: 22 },
    torso: { twist: 6, bend: 10 },
    legL: { at: [-0.15, 0.32], yaw: -6 },
    legR: { at: [0.18, -0.36], yaw: 42, heel: 48 },
    armR: { dir: [0.6, -0.75, -0.1], reach: 0.88, blade: [0.8, -0.2, -0.56] },
    armL: { dir: [-0.3, -0.5, 0.65], reach: 0.66, fingers: [0, 0.6, 0.8], fist: 0.2 },
  });
  return new ClipBuilder(rig, 'dodge')
    .key(0, GUARD)
    .key(0.07, load, { ease: 'out' })
    .key(0.17, glide, { ease: 'outCubic', delay: { armL: 0.02, armR: 0.02 } })
    .key(0.27, glide2, { ease: 'inOutSine' })
    .key(0.35, land, { ease: 'in' })
    .key(0.45, GUARD, { ease: 'out' })
    .marker('windup_end', 0.07)
    .marker('recover_end', 0.37);
}

/** 抱剑守势（引导循环）：进入 0.26 秒，循环 1.6 秒，退出 0.25 秒 */
export function channel(rig: HumanoidRig): ClipBuilder {
  const stance: PoseSpec = {
    hips: { at: [0, -0.15, 0], twist: 0, bend: 2 },
    torso: { bend: 2 },
    legL: { at: [-0.23, 0.04], yaw: -16 },
    legR: { at: [0.23, -0.04], yaw: 16 },
    armR: { hand: [0.05, 1.1, 0.3], blade: [0, 1, 0.08] },
    armL: { hand: [-0.07, 1.24, 0.25], fingers: [0.08, 1, 0.05], fist: 0.1 },
  };
  // 一呼一吸：整个人沉下去两三厘米、含胸，剑尖往前点一下。幅度太小的话在游戏相机下就是一尊不动的像
  const breathe = pose(stance, {
    hips: { at: [0, -0.19, 0.01], bend: 4 },
    torso: { bend: 7 },
    armR: { hand: [0.05, 1.06, 0.32], blade: [0.03, 1, 0.2] },
    armL: { hand: [-0.07, 1.2, 0.27], fingers: [0.08, 1, 0.12], fist: 0.1 },
  });
  const t0 = 0.26;
  const t1 = t0 + 1.6;
  return new ClipBuilder(rig, 'channel')
    .key(0, GUARD)
    .key(t0 - 0.04, stance, { ease: 'outCubic', step: { legL: 0.04, legR: 0.03 }, delay: { armL: 0.03 } })
    .key(t0, stance, { ease: 'linear' })
    .key(t0 + 0.8, breathe, { ease: 'inOutSine' })
    .key(t1, stance, { ease: 'inOutSine' })
    .key(t1 + 0.25, GUARD, { ease: 'inOut', step: { legL: 0.03, legR: 0.03 } })
    .marker('hold_start', t0)
    .marker('hold_end', t1);
}

/** 向后倒地：1.2 秒，停在最后一帧 */
export function death(rig: HumanoidRig): ClipBuilder {
  // 中招：上身后仰，两臂被震开
  const hit = pose(GUARD, {
    hips: { at: [0.02, -0.11, -0.12], twist: 30, bend: -10 },
    torso: { twist: 10, bend: -16, side: 4 },
    look: null,
    neck: { bend: -10 },
    head: { bend: -20, twist: 8 },
    armR: { dir: [0.75, -0.25, 0.35], reach: 0.88, blade: [0.5, 0.35, 0.75], shrug: 12 },
    armL: { dir: [-0.7, 0.05, 0.45], reach: 0.85, shrug: 12, fist: 0 },
    legL: { at: FOOT_L, yaw: -5, heel: 12 },
  });
  // 腿软：膝盖弯下去，人往后坐
  const buckle = pose(hit, {
    hips: { at: [0.02, -0.4, -0.3], twist: 20, bend: -22 },
    torso: { twist: 6, bend: -10 },
    neck: { bend: 6 },
    head: { bend: 14, twist: 4 },
    armR: { dir: [0.85, 0.15, 0.2], reach: 0.9, blade: [0.6, 0.55, 0.4] },
    armL: { dir: [-0.85, 0.25, 0.25], reach: 0.9, fist: 0 },
    legL: { at: [-0.16, 0.24], yaw: -10 },
    legR: { at: [0.2, -0.2], yaw: 40, heel: 30 },
  });
  // 坐地：臀部着地，上身继续后倒
  const sit = pose(hit, {
    hips: { at: [0.02, -0.82, -0.52], twist: 8, bend: -42 },
    torso: { twist: 2, bend: -14 },
    neck: { bend: 8 },
    head: { bend: 18 },
    armR: { dir: [0.9, -0.2, -0.2], reach: 0.9, blade: [0.75, 0.3, 0.4] },
    armL: { dir: [-0.9, -0.15, -0.25], reach: 0.9, fist: 0 },
    legL: { at: [-0.16, 0.22], yaw: -12, heel: -15 },
    legR: { at: [0.22, 0.0], yaw: 30, heel: -10 },
  });
  // 躺平：仰面，剑脱力落在右手边，左膝微屈
  const flat = pose(hit, {
    hips: { at: [0.02, -0.87, -0.58], twist: 5, bend: -86 },
    torso: { twist: -3, bend: -2 },
    neck: { bend: -3 },
    // 不对称：头歪向一边，右臂甩得更开、左臂收近一些，一条腿屈着——四肢摊成"大"字像摆出来的
    head: { bend: -5, twist: 30 },
    // 两条手臂都摊在地上：肘不能低于地面，肩外旋不能过 90°（anatomy.ts 的体检按这两条卡）。
    // 左臂摊得比初版开（手更靠外、肘只微屈）：初版手在头顶、肘屈过直角，等于仰卧举手投降，肩外旋 115°
    armR: { hand: [0.66, 0.075, -0.7], pole: [0.4, 0.3, -1], blade: [0.98, 0.0, 0.2], fist: 0.45 },
    armL: { hand: [-0.66, 0.06, -1.0], pole: [-0.2, 1, 0.3], fingers: [-0.9, 0, -0.4], palm: [0, 1, 0], fist: 0.3 },
    legL: { at: [-0.17, 0.2], yaw: -16, knee: [-0.35, 1, 0.2] },
    legR: { at: [0.27, 0.36], yaw: 42, heel: -64, knee: [0.7, 0.6, 0.2] },
  });
  const bounce = pose(flat, {
    hips: { at: [0.02, -0.85, -0.58], bend: -83 },
    head: { bend: 4, twist: 16 },
  });
  return new ClipBuilder(rig, 'death')
    .key(0, GUARD)
    .key(0.1, hit, { ease: 'outCubic', delay: { head: 0.02, armL: 0.02, armR: 0.02 } })
    // 腿软之后是自由下落：匀速偏快地坐下去（之前用 in 缓动，人会在半空坐住一拍）
    .key(0.3, buckle, { ease: 'inOutSine', step: { legL: 0.03 }, delay: { armL: 0.03, armR: 0.03 } })
    .key(0.54, sit, { ease: 'linear', delay: { head: 0.02 } })
    .key(0.74, flat, { ease: 'out', delay: { head: 0.03, armL: 0.04, armR: 0.03 } })
    .key(0.86, bounce, { ease: 'inOutSine' })
    .key(1.0, flat, { ease: 'inOutSine' })
    .key(1.2, flat, { ease: 'linear' })
    .marker('ground', 0.72);
}
