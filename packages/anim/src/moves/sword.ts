// 剑招：三连击与蓄力劈。
// 三连击的衔接：一式劈到左下 → 二式从左侧反手横斩到右 → 三式从右腰收剑后弓步直刺。
// 每一式都是：蓄势（拧腰、坐胯，手臂晚到）→ 出手（胯先回转，带动肩、臂、剑）→ 收势（过冲后稳住）→ 回到戒备。

import { ClipBuilder, pose } from '../author';
import type { HumanoidRig } from '../skeleton';
import { FOOT_L, FOOT_R, GUARD } from './stance';

/** 一式：斜劈（右上 → 左下）。0.52 秒 */
export function swordCombo1(rig: HumanoidRig): ClipBuilder {
  // 蓄势：拧腰向右，重心坐到后腿，剑举到右肩后上方；左手剑指前指
  const windup = pose(GUARD, {
    hips: { at: [0.06, -0.18, -0.12], twist: 50, bend: -6, side: 5 },
    torso: { twist: 28, bend: -8, side: 5 },
    legL: { at: FOOT_L, yaw: -2, heel: 20 },
    legR: { at: FOOT_R, yaw: 54 },
    armR: { hand: [0.4, 1.54, -0.46], pole: [0.8, -0.5, -0.3], blade: [-0.15, 0.55, -0.82], shrug: 8 },
    armL: { dir: [0.12, -0.05, 1], reach: 0.92, fingers: [0.05, 0.15, 1], fist: 0.1 },
  });
  // 命中：腰已回正，手臂伸到身前，剑身略滞后于手
  const contact = pose(GUARD, {
    hips: { at: [-0.02, -0.21, 0.1], twist: 4, bend: 11 },
    torso: { twist: -10, bend: 11 },
    legL: { at: [-0.15, 0.34], yaw: -8 },
    legR: { at: FOOT_R, yaw: 42, heel: 26 },
    armR: { dir: [-0.1, -0.12, 1], reach: 0.965, blade: [0.1, 0.34, 0.95], shrug: 2 },
    armL: { dir: [-0.55, -0.55, 0.05], reach: 0.6, fist: 0.5 },
  });
  // 收势：拧到左边，剑落在左膝外侧，左臂向后上方展开；重心压在前腿
  const follow = pose(GUARD, {
    hips: { at: [-0.08, -0.28, 0.17], twist: -40, bend: 15, side: -4 },
    torso: { twist: -28, bend: 17 },
    legL: { at: [-0.15, 0.38], yaw: -12 },
    legR: { at: FOOT_R, yaw: 22, heel: 50 },
    armR: { dir: [-0.62, -0.74, 0.25], reach: 0.97, blade: [-0.62, -0.42, -0.38] },
    armL: { dir: [-0.55, 0.45, -0.7], reach: 0.96, fingers: [-0.55, 0.45, -0.7], fist: 0.1 },
  });
  const settle = pose(follow, {
    hips: { at: [-0.07, -0.25, 0.15], twist: -34, bend: 13, side: -3 },
    torso: { twist: -22, bend: 14 },
    armL: { dir: [-0.62, 0.3, -0.72], reach: 0.92, fingers: [-0.62, 0.3, -0.72], fist: 0.1 },
  });
  // 回收：剑从左下提回身前
  const pull = pose(GUARD, {
    hips: { at: [-0.02, -0.15, 0.05], twist: 6, bend: 7 },
    torso: { twist: 0, bend: 7 },
    legL: { at: [-0.15, 0.33], yaw: -6 },
    legR: { at: FOOT_R, yaw: 46, heel: 8 },
    armR: { dir: [-0.05, -0.8, 0.6], reach: 0.82, blade: [-0.28, -0.12, 0.95] },
    armL: { dir: [-0.5, -0.3, 0.5], reach: 0.7, fingers: [-0.1, 0.5, 0.85], fist: 0.1 },
  });
  return new ClipBuilder(rig, 'sword_combo_1')
    .key(0, GUARD)
    .key(0.13, windup, { ease: 'inOutSine', delay: { hips: -0.014, torso: -0.006, head: 0.008 } })
    .key(0.2, contact, { ease: 'in', delay: { hips: -0.012 }, step: { legL: 0.03 }, easeFor: { legL: 'out' } })
    .key(0.275, follow, { ease: 'out', delay: { armL: 0.008 } })
    .key(0.325, settle, { ease: 'inOutSine' })
    .key(0.44, pull, { ease: 'spline', step: { legL: 0.02 } })
    .key(0.52, GUARD, { ease: 'spline', step: { legL: 0.02 } })
    .marker('windup_end', 0.13)
    .marker('trail_on', 0.14)
    .marker('hit', 0.2)
    .marker('trail_off', 0.29)
    .marker('recover_end', 0.42);
}

/** 二式：反手横斩（左 → 右）。0.50 秒 */
export function swordCombo2(rig: HumanoidRig): ClipBuilder {
  // 蓄势：拧腰向左，剑收到左肩前，剑尖指向左后；身体压低
  const windup = pose(GUARD, {
    hips: { at: [-0.07, -0.23, 0.07], twist: -38, bend: 10, side: -5 },
    torso: { twist: -32, bend: 9, side: -3 },
    legL: { at: FOOT_L, yaw: -10 },
    legR: { at: FOOT_R, yaw: 28, heel: 36 },
    armR: { dir: [-0.85, 0, 0.5], reach: 0.62, blade: [-0.6, 0.35, -0.72] },
    armL: { dir: [0.25, -0.75, 0.6], reach: 0.7, fist: 0.4 },
  });
  // 命中：剑扫到正前方胸口高度，剑尖仍略偏左（剑身滞后于手）
  const contact = pose(GUARD, {
    hips: { at: [0.01, -0.22, 0.05], twist: 0, bend: 7 },
    torso: { twist: 8, bend: 6 },
    legL: { at: FOOT_L, yaw: -4 },
    legR: { at: FOOT_R, yaw: 46, heel: 10 },
    armR: { dir: [0.12, -0.1, 1], reach: 0.965, blade: [-0.38, 0.05, 0.92] },
    armL: { dir: [-0.7, -0.25, 0.4], reach: 0.8, fist: 0.2 },
  });
  // 收势：身体随剑拧向右并沉下去，剑向右后上方撩出；左手剑指压向左下，与剑成一条斜线（不是平举的十字）
  const follow = pose(GUARD, {
    hips: { at: [0.12, -0.26, -0.07], twist: 44, bend: 3, side: 8 },
    torso: { twist: 30, bend: 3, side: 8 },
    legL: { at: FOOT_L, yaw: 10, heel: 22 },
    legR: { at: [0.24, -0.3], yaw: 66 },
    armR: { dir: [0.86, 0.28, -0.42], reach: 0.98, blade: [0.42, 0.45, -0.79] },
    armL: { dir: [-0.72, -0.5, 0.48], reach: 0.95, fingers: [-0.72, -0.5, 0.48], fist: 0.1 },
  });
  const settle = pose(follow, {
    hips: { at: [0.11, -0.23, -0.06], twist: 40, bend: 3, side: 6 },
    torso: { twist: 25, bend: 2, side: 5 },
    armR: { dir: [0.86, 0.16, -0.46], reach: 0.95, blade: [0.36, 0.34, -0.87] },
  });
  // 回收：剑从右后方经体侧带回身前
  const pull = pose(GUARD, {
    hips: { at: [0.03, -0.12, -0.03], twist: 34, bend: 3 },
    torso: { twist: 14, bend: 4 },
    armR: { dir: [0.5, -0.8, -0.1], reach: 0.9, blade: [0.3, -0.35, 0.3] },
    armL: { dir: [-0.45, -0.3, 0.75], reach: 0.72, fingers: [0, 0.6, 0.8], fist: 0.1 },
  });
  return new ClipBuilder(rig, 'sword_combo_2')
    .key(0, GUARD)
    .key(0.12, windup, { ease: 'inOutSine', delay: { hips: -0.014, torso: -0.006 } })
    .key(0.19, contact, { ease: 'in', delay: { hips: -0.012 } })
    .key(0.265, follow, { ease: 'out', step: { legR: 0.02 }, delay: { armL: 0.008 } })
    .key(0.31, settle, { ease: 'inOutSine' })
    .key(0.42, pull, { ease: 'spline', step: { legR: 0.02 } })
    .key(0.5, GUARD, { ease: 'spline' })
    .marker('windup_end', 0.12)
    .marker('trail_on', 0.13)
    .marker('hit', 0.19)
    .marker('trail_off', 0.28)
    .marker('recover_end', 0.4);
}

/** 三式：弓步直刺。0.56 秒 */
export function swordCombo3(rig: HumanoidRig): ClipBuilder {
  // 蓄势：剑收到右腰，剑尖对准前方；身体后坐下沉，左手前指
  const windup = pose(GUARD, {
    hips: { at: [0.04, -0.23, -0.13], twist: 46, bend: 8 },
    torso: { twist: 22, bend: 6 },
    legL: { at: FOOT_L, yaw: -4, heel: 12 },
    legR: { at: FOOT_R, yaw: 52 },
    armR: { dir: [0.3, -0.72, -0.5], reach: 0.56, pole: [0.2, 0.1, -1], blade: [0, 0.05, 1] },
    armL: { dir: [0.1, -0.1, 1], reach: 0.92, fingers: [0.05, 0.1, 1], fist: 0.1 },
  });
  // 命中：左弓步，右肩送出，臂与剑成一线；左臂向后上方甩开
  const contact = pose(GUARD, {
    hips: { at: [-0.02, -0.25, 0.22], twist: -34, bend: 14 },
    torso: { twist: -26, bend: 10 },
    legL: { at: [-0.15, 0.58], yaw: -4 },
    legR: { at: FOOT_R, yaw: 40, heel: 12 },
    armR: { dir: [-0.06, -0.12, 1], reach: 0.986, pole: [0.6, -0.75, -0.2], blade: [0.06, 0.12, 1], forward: 10 },
    armL: { dir: [-0.4, 0.34, -0.85], reach: 0.97, fingers: [-0.4, 0.34, -0.85], fist: 0.1 },
  });
  // 定势：再往前送一点后停住
  const hold = pose(contact, {
    hips: { at: [-0.02, -0.255, 0.235], twist: -36, bend: 15 },
    armL: { dir: [-0.42, 0.4, -0.82], reach: 0.97, fingers: [-0.42, 0.4, -0.82], fist: 0.1 },
  });
  const pull = pose(GUARD, {
    hips: { at: [0, -0.15, 0.08], twist: 8, bend: 6 },
    torso: { twist: 0, bend: 6 },
    legL: { at: [-0.15, 0.42], yaw: -5 },
    legR: { at: FOOT_R, yaw: 46 },
    armR: { dir: [0.15, -0.6, 0.65], reach: 0.72, pole: [0.3, -0.4, -0.85], blade: [0.03, 0.1, 0.99] },
    armL: { dir: [-0.5, -0.2, 0.55], reach: 0.72, fingers: [0, 0.6, 0.8], fist: 0.1 },
  });
  return new ClipBuilder(rig, 'sword_combo_3')
    .key(0, GUARD)
    .key(0.16, windup, { ease: 'inOutSine', delay: { hips: -0.016, torso: -0.008 } })
    .key(0.24, contact, { ease: 'in', step: { legL: 0.05 }, easeFor: { legL: 'out' }, delay: { hips: -0.012, torso: -0.006 } })
    .key(0.31, hold, { ease: 'out' })
    .key(0.45, pull, { ease: 'spline', step: { legL: 0.03 } })
    .key(0.56, GUARD, { ease: 'spline', step: { legL: 0.02 } })
    .marker('windup_end', 0.16)
    // 直刺时剑沿自身轴线走，带状拖尾扫不出面积；只在剑尖送出去的最后几帧画一道细痕
    // 'thrust' 是纯表现标记：告诉客户端这一招的拖尾沿剑尖轨迹画一道直线，而不是按剑身拉面
    .marker('trail_on', 0.19)
    .marker('thrust', 0.24)
    .marker('hit', 0.24)
    .marker('trail_off', 0.3)
    .marker('recover_end', 0.46);
}

/** 蓄力举剑 → 当头劈下。进入 0.28 秒，蓄力循环 0.6 秒，劈 0.10 秒到命中，收势至 1.48 秒 */
export function charge(rig: HumanoidRig): ClipBuilder {
  // 蓄力：深坐后腿，剑举过头顶指向后上，左掌前推
  const raised = pose(GUARD, {
    // 重心坐在后腿上、靠拧腰把剑带到身后；上身不后仰（后仰时骨盆跑到脚前面，人是要倒的样子）
    hips: { at: [0.05, -0.24, -0.13], twist: 54, bend: 5, side: 3 },
    torso: { twist: 26, bend: 3, side: 2 },
    legL: { at: FOOT_L, yaw: -2, heel: 18 },
    legR: { at: FOOT_R, yaw: 56 },
    armR: { hand: [0.26, 1.66, -0.42], pole: [0.85, -0.4, -0.3], blade: [-0.08, 0.7, -0.71], shrug: 12 },
    armL: { dir: [0.14, -0.12, 1], reach: 0.9, fingers: [0.1, 0.9, 0.4], palm: [0.1, -0.2, 1], fist: 0 },
  });
  const strain = pose(raised, {
    // 蓄到顶：再沉下去五六厘米、多拧一点，剑尖往后压，前掌往前送——保持段里人是在"越绷越紧"的
    hips: { at: [0.07, -0.3, -0.15], twist: 60, bend: 7 },
    torso: { twist: 31, bend: 1, side: 4 },
    armR: { hand: [0.3, 1.59, -0.46], pole: [0.85, -0.4, -0.1], blade: [-0.14, 0.42, -0.9], shrug: 18 },
    armL: { dir: [0.16, -0.2, 1], reach: 0.97, fingers: [0.1, 0.9, 0.4], palm: [0.1, -0.2, 1], fist: 0 },
  });
  // 命中：上步，剑自上而下劈到身前
  const contact = pose(GUARD, {
    hips: { at: [-0.02, -0.2, 0.1], twist: 2, bend: 12 },
    torso: { twist: -8, bend: 12 },
    legL: { at: [-0.15, 0.42], yaw: -6 },
    legR: { at: FOOT_R, yaw: 42, heel: 22 },
    armR: { dir: [-0.12, 0.14, 1], reach: 0.98, blade: [0, 0.5, 0.87] },
    armL: { dir: [-0.5, -0.55, 0.05], reach: 0.6, fist: 0.6 },
  });
  // 收势：深弓步，剑劈到膝前，左臂后展
  const follow = pose(GUARD, {
    hips: { at: [-0.03, -0.31, 0.2], twist: -24, bend: 24 },
    torso: { twist: -18, bend: 16 },
    legL: { at: [-0.15, 0.52], yaw: -6 },
    legR: { at: FOOT_R, yaw: 36, heel: 34 },
    armR: { dir: [-0.2, -0.7, 0.68], reach: 0.98, blade: [-0.04, -0.36, 0.93] },
    armL: { dir: [-0.55, 0.32, -0.77], reach: 0.95, fingers: [-0.55, 0.32, -0.77], fist: 0.1 },
  });
  const settle = pose(follow, {
    hips: { at: [-0.03, -0.28, 0.18], twist: -20, bend: 21 },
    torso: { twist: -14, bend: 13 },
  });
  const t0 = 0.28;
  const t1 = t0 + 0.6;
  return new ClipBuilder(rig, 'charge')
    .key(0, GUARD)
    .key(t0 - 0.04, raised, { ease: 'outCubic', delay: { armR: 0.02 } })
    .key(t0, raised, { ease: 'linear' })
    .key(t0 + 0.3, strain, { ease: 'inOutSine' })
    .key(t1, raised, { ease: 'inOutSine' })
    .key(t1 + 0.1, contact, { ease: 'in', step: { legL: 0.05 }, easeFor: { legL: 'out' }, delay: { hips: -0.015, torso: -0.007 } })
    .key(t1 + 0.19, follow, { ease: 'outCubic', delay: { armL: 0.02 } })
    .key(t1 + 0.3, settle, { ease: 'inOutSine' })
    .key(t1 + 0.6, GUARD, { ease: 'inOutSine', step: { legL: 0.03 } })
    .marker('windup_end', t0)
    .marker('hold_start', t0)
    .marker('hold_end', t1)
    .marker('trail_on', t1 + 0.02)
    .marker('hit', t1 + 0.1)
    .marker('trail_off', t1 + 0.2)
    .marker('recover_end', t1 + 0.44);
}

/**
 * 连刺：借三式弓步直刺的收剑和送剑，脚不动、只靠拧腰和送肩，
 * 一收一送一剑。0.24 秒一剑，hit 在 0.1 秒，首尾是同一个"收"的姿势：表现数据把它当循环播（PhaseLook.mode = loop），
 * 按技能参数 gap 定一圈多长（剑数、间隔随 A 线变，动作跟着变快）。片段本身不标 loop：它是一招里的几拍，
 * 不是要做几十秒的待机——关节按出招的范围查（直刺送到头时腕的桡偏和三式弓步直刺一样压在 −37° 上）。
 * 左手剑指护在胸前不动（一秒十剑，左臂跟着甩只会是一团乱影）。送到头之后再往前探一点（第二个"送"身子沉一点）才收。
 */
export function swordFlurry(rig: HumanoidRig): ClipBuilder {
  // 收：剑收到右腰、剑尖对着前方；重心略后坐
  const coil = pose(GUARD, {
    hips: { at: [0.03, -0.23, 0.02], twist: 30, bend: 9 },
    torso: { twist: 14, bend: 7 },
    legL: { at: [-0.15, 0.42], yaw: -5 },
    legR: { at: FOOT_R, yaw: 46, heel: 6 },
    armR: { dir: [0.28, -0.7, -0.3], reach: 0.6, pole: [0.2, 0.1, -1], blade: [0, 0.05, 1] },
    armL: { dir: [-0.5, -0.3, 0.55], reach: 0.72, fingers: [0, 0.6, 0.8], fist: 0.1 },
  });
  // 送：右肩送出，臂与剑成一线；low = 送到头之后身子再沉一点的定势
  const jab = (low: boolean) =>
    pose(GUARD, {
      hips: { at: [-0.02, low ? -0.27 : -0.245, 0.15], twist: -32, bend: low ? 15 : 13 },
      torso: { twist: -24, bend: 10 },
      legL: { at: [-0.15, 0.42], yaw: -5 },
      legR: { at: FOOT_R, yaw: 40, heel: 14 },
      armR: { dir: [-0.06, -0.12, 1], reach: 0.98, pole: [0.6, -0.75, -0.2], blade: [0.12, 0.26, 1], forward: 10 },
      armL: { dir: [-0.5, -0.3, 0.55], reach: 0.72, fingers: [0, 0.6, 0.8], fist: 0.1 },
    });
  return new ClipBuilder(rig, 'sword_flurry')
    .key(0, coil)
    .key(0.1, jab(false), { ease: 'in', delay: { hips: -0.008 } })
    .key(0.13, jab(true), { ease: 'out' })
    .key(0.24, coil, { ease: 'inOutSine' })
    // 刺：拖尾沿剑尖的直线画（thrust）
    .marker('trail_on', 0.04)
    .marker('thrust', 0.1)
    .marker('hit', 0.1)
    .marker('trail_off', 0.16);
}
