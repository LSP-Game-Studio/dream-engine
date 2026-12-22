// 棍：持棍待机、左键三段（横扫、反扫、下劈）、横扫千军的旋棍架。
//
// 握法：两手并握在棍的后段，像握长柄兵器——右手在前（挂点 weapon_r，棍身方向 = blade），左手紧挨着在后（往棍尾 STAFF_REAR 米）。
// 棍的模型握点在正中（全长 1.8 米）；表现数据里把模型沿棍身前移 0.55 米（WeaponLook.offset），右手后面只剩 0.35 米，
// 和剑柄差不多长，不会从身体里穿出去；手前面 1.45 米，抡起来是一大圈。
//
// 第一稿写的是"一手在前一手在后、相隔 0.38 米的支点握法"：两只手被一根定长的杆连着，后手得贴在腹前，
// 前手够到正前方时离肩 0.7 米（臂长 0.53 米）——关节体检里腕尺偏 55°–72°、肘偏出铰链面 13°、棍尾扎进肩膀。改成并握之后两臂一起动。
//
// 手的位置和棍身方向都按**上胸的坐标系**写（space: chest）：两只手始终在胸前够得着的那一块里，
// 横扫靠拧腰带出来，棍在胸前只是从一侧倒到另一侧——拧腰多少、手在哪儿是分开调的。
// 左腕的位置给出肘向的初值，烘焙时用两手的握点把左拳贴回柄上。
//
// 三段的衔接：一段从右肩后抡出来扫到左侧 → 二段从左侧反手扫回右边 → 三段举过头顶当头劈下。

import { ClipBuilder, pose } from '../author';
import type { ArmSpec, PoseSpec, Ruf } from '../author';
import type { HumanoidRig } from '../skeleton';
import { FOOT_L, FOOT_R, GUARD } from './stance';

/** 左手（后手）离右手多远（米，沿棍身往棍尾） */
export const STAFF_REAR = 0.18;

/** 双手持棍：给右手腕的位置和棍身方向（都在上胸的坐标系里），左手挂点在棍身上往后 STAFF_REAR 米处 */
function grip(hand: Ruf, blade: Ruf, right: ArmSpec = {}, left: ArmSpec = {}): Pick<PoseSpec, 'armL' | 'armR'> {
  const len = Math.hypot(blade[0], blade[1], blade[2]) || 1;
  const rear: Ruf = [hand[0] - (blade[0] / len) * STAFF_REAR, hand[1] - (blade[1] / len) * STAFF_REAR, hand[2] - (blade[2] / len) * STAFF_REAR];
  return {
    armR: { space: 'chest', hand, blade, ...right },
    armL: { space: 'chest', hand: rear, gripAlong: -STAFF_REAR, fist: 1, ...left },
  };
}

/** 持棍戒备：左脚在前，两手并握在胸腹之间，棍梢指向前上方偏右（身子是侧着的，棍正好指向正前） */
export const GUARD_STAFF: PoseSpec = pose(GUARD, {
  hips: { at: [0, -0.12, -0.02], twist: 26, bend: 4 },
  torso: { twist: 6, bend: 5 },
  ...grip([0.02, -0.11, 0.36], [0.3, 0.72, 0.62]),
});

/** 持棍待机：2.6 秒一次呼吸，棍梢跟着起伏 */
export function idleStaff(rig: HumanoidRig): ClipBuilder {
  const inhale = pose(GUARD_STAFF, {
    hips: { at: [0, -0.11, -0.02] },
    torso: { twist: 6, bend: 3 },
    ...grip([0.02, -0.1, 0.36], [0.3, 0.74, 0.6], { shrug: 3 }, { shrug: 3 }),
  });
  const exhale = pose(GUARD_STAFF, {
    hips: { at: [0.004, -0.13, -0.016] },
    torso: { twist: 7, bend: 6.5 },
    ...grip([0.02, -0.12, 0.365], [0.3, 0.69, 0.65]),
  });
  return new ClipBuilder(rig, 'idle_staff', { loop: true })
    .key(0, GUARD_STAFF)
    .key(0.7, inhale, { ease: 'spline', delay: { armL: 0.1, armR: 0.1 } })
    .key(1.4, GUARD_STAFF, { ease: 'spline' })
    .key(2.0, exhale, { ease: 'spline', delay: { armL: 0.1, armR: 0.1 } })
    .key(2.6, GUARD_STAFF, { ease: 'spline' });
}

/** 一段：横扫（右 → 左）。0.66 秒：蓄 0.22 → 命中 0.32 → 收 0.56 */
export function staffCombo1(rig: HumanoidRig): ClipBuilder {
  // 蓄势：拧腰向右坐到后腿，两手收到右胸前，棍扛过右肩、棍梢指向后上
  const windup = pose(GUARD_STAFF, {
    hips: { at: [0.06, -0.2, -0.1], twist: 50, bend: 4, side: 4 },
    torso: { twist: 26, bend: 2, side: 3 },
    legL: { at: FOOT_L, yaw: -2, heel: 16 },
    legR: { at: FOOT_R, yaw: 56 },
    ...grip([0.085, 0.025, 0.27], [0.5, 0.82, -0.25], { shrug: 6 }),
  });
  // 命中：腰回正，两臂送出去，棍扫到正前方，棍梢还偏右（棍身滞后于手）
  const contact = pose(GUARD_STAFF, {
    hips: { at: [-0.02, -0.22, 0.1], twist: 0, bend: 9 },
    torso: { twist: -12, bend: 8 },
    legL: { at: [-0.15, 0.36], yaw: -8 },
    legR: { at: FOOT_R, yaw: 42, heel: 24 },
    ...grip([0.025, -0.085, 0.37], [0.54, 0.18, 0.82], { forward: 6 }),
  });
  // 过正前方的那一拍：两臂送直、手抬到肩高——棍身正对前方时棍尾正对着胸口，手不送出去棍尾会扎进身体
  const through = pose(contact, {
    hips: { at: [-0.04, -0.24, 0.12], twist: -14, bend: 10 },
    torso: { twist: -18, bend: 9 },
    ...grip([0.05, 0.04, 0.45], [-0.12, 0.5, 0.88], { forward: 17 }),
  });
  // 收势：身体拧到左边压低，棍带到左侧
  const follow = pose(GUARD_STAFF, {
    hips: { at: [-0.07, -0.27, 0.15], twist: -38, bend: 13, side: -4 },
    torso: { twist: -26, bend: 12 },
    legL: { at: [-0.15, 0.38], yaw: -12 },
    legR: { at: FOOT_R, yaw: 24, heel: 46 },
    ...grip([-0.015, -0.06, 0.37], [-0.59, 0.26, 0.76], { forward: 7 }),
  });
  const settle = pose(follow, {
    hips: { at: [-0.06, -0.24, 0.13], twist: -32, bend: 11, side: -3 },
    torso: { twist: -20, bend: 10 },
    ...grip([-0.01, -0.065, 0.365], [-0.55, 0.32, 0.77], { forward: 7 }),
  });
  // 回架：棍从左侧竖起来带回身前——棍身朝正前的那一刻把棍梢抬高，棍尾朝下而不是朝着胸口
  const raise = pose(GUARD_STAFF, {
    hips: { at: [-0.02, -0.16, 0.06], twist: 0, bend: 7 },
    torso: { twist: -4, bend: 6 },
    legL: { at: [-0.15, 0.33], yaw: -6 },
    ...grip([-0.015, -0.08, 0.35], [-0.2, 0.8, 0.56]),
  });
  return new ClipBuilder(rig, 'staff_combo_1')
    .key(0, GUARD_STAFF)
    .key(0.22, windup, { ease: 'inOutSine', delay: { hips: -0.018, torso: -0.009 } })
    .key(0.32, contact, { ease: 'in', delay: { hips: -0.015 }, step: { legL: 0.03 }, easeFor: { legL: 'out' } })
    .key(0.36, through, { ease: 'spline' })
    .key(0.43, follow, { ease: 'out' })
    .key(0.48, settle, { ease: 'inOutSine' })
    .key(0.575, raise, { ease: 'spline', step: { legL: 0.02 } })
    .key(0.66, GUARD_STAFF, { ease: 'spline' })
    .marker('windup_end', 0.22)
    .marker('trail_on', 0.23)
    .marker('hit', 0.32)
    .marker('trail_off', 0.43)
    .marker('recover_end', 0.56);
}

/** 二段：反扫（左 → 右）。0.66 秒 */
export function staffCombo2(rig: HumanoidRig): ClipBuilder {
  // 蓄势：棍收在左侧（接一段的收势），身体压低拧向左
  const windup = pose(GUARD_STAFF, {
    hips: { at: [-0.07, -0.24, 0.08], twist: -36, bend: 11, side: -4 },
    torso: { twist: -26, bend: 10 },
    legL: { at: FOOT_L, yaw: -10 },
    legR: { at: FOOT_R, yaw: 28, heel: 36 },
    ...grip([-0.045, -0.045, 0.365], [-0.56, 0.54, 0.64], { forward: 6 }),
  });
  // 带棍的中间拍：棍梢从上面绕到左边（直接插过去棍梢会从左腿边上擦过）
  const carry = pose(GUARD_STAFF, {
    hips: { at: [-0.03, -0.18, 0.03], twist: -4, bend: 8 },
    torso: { twist: -10, bend: 7 },
    ...grip([-0.04, -0.08, 0.36], [-0.4, 0.62, 0.68]),
  });
  // 命中：扫到正前方，棍梢还偏左
  const contact = pose(GUARD_STAFF, {
    hips: { at: [0.01, -0.22, 0.06], twist: 0, bend: 7 },
    torso: { twist: 6, bend: 6 },
    legL: { at: FOOT_L, yaw: -4 },
    legR: { at: FOOT_R, yaw: 46, heel: 10 },
    ...grip([0.035, -0.07, 0.39], [-0.52, 0.29, 0.8], { forward: 5 }),
  });
  // 过正前方的那一拍：同一段，两臂送直、手抬到肩高
  const through = pose(contact, {
    hips: { at: [0.04, -0.23, 0.03], twist: 16, bend: 6 },
    torso: { twist: 12, bend: 5 },
    ...grip([0.065, 0.035, 0.447], [0.22, 0.41, 0.88], { forward: 14 }),
  });
  // 收势：身体随棍拧向右，棍带到右侧偏后
  const follow = pose(GUARD_STAFF, {
    hips: { at: [0.1, -0.25, -0.06], twist: 46, bend: 4, side: 6 },
    torso: { twist: 28, bend: 3, side: 6 },
    legL: { at: FOOT_L, yaw: 8, heel: 20 },
    legR: { at: [0.24, -0.3], yaw: 64 },
    ...grip([0.09, -0.08, 0.32], [0.68, 0.18, 0.71], { shrug: 4 }),
  });
  const settle = pose(follow, {
    hips: { at: [0.09, -0.22, -0.05], twist: 42, bend: 4, side: 5 },
    torso: { twist: 24, bend: 3, side: 4 },
    ...grip([0.085, -0.09, 0.325], [0.64, 0.23, 0.74], { shrug: 3 }),
  });
  return new ClipBuilder(rig, 'staff_combo_2')
    .key(0, GUARD_STAFF)
    .key(0.1, carry, { ease: 'in' })
    .key(0.22, windup, { ease: 'inOutSine', delay: { hips: -0.018, torso: -0.009 } })
    .key(0.32, contact, { ease: 'in', delay: { hips: -0.015 } })
    .key(0.36, through, { ease: 'spline' })
    .key(0.43, follow, { ease: 'out', step: { legR: 0.02 } })
    .key(0.49, settle, { ease: 'inOutSine' })
    .key(0.66, GUARD_STAFF, { ease: 'inOutSine', step: { legR: 0.02 } })
    .marker('windup_end', 0.22)
    .marker('trail_on', 0.23)
    .marker('hit', 0.32)
    .marker('trail_off', 0.43)
    .marker('recover_end', 0.56);
}

/** 三段：下劈（举过头顶当头砸下）。0.72 秒：蓄 0.24 → 命中 0.34 → 收 0.6 */
export function staffCombo3(rig: HumanoidRig): ClipBuilder {
  // 蓄势：两手举到额前，棍梢指向后上；重心坐后腿、上身略后仰
  const windup = pose(GUARD_STAFF, {
    hips: { at: [0.04, -0.18, -0.12], twist: 36, bend: -2, side: 2 },
    torso: { twist: 12, bend: -4 },
    legL: { at: FOOT_L, yaw: -2, heel: 18 },
    legR: { at: FOOT_R, yaw: 56 },
    ...grip([0.08, 0.3, 0.2], [0.1, 0.85, -0.5], { shrug: 12 }, { shrug: 8 }),
  });
  // 命中：上步成弓步，棍从头顶砸到身前
  const contact = pose(GUARD_STAFF, {
    hips: { at: [-0.02, -0.26, 0.2], twist: 4, bend: 16 },
    torso: { twist: -6, bend: 12 },
    legL: { at: [-0.15, 0.52], yaw: -6 },
    legR: { at: FOOT_R, yaw: 40, heel: 26 },
    ...grip([0.035, 0.025, 0.44], [0.18, 0.195, 1], { forward: 13 }, { pole: [-1, -0.1, -0.7] }),
  });
  // 砸实：再压低一点，棍梢点地
  const smash = pose(contact, {
    hips: { at: [-0.02, -0.31, 0.22], twist: 2, bend: 19 },
    torso: { twist: -8, bend: 14 },
    ...grip([0.035, 0.015, 0.44], [0.18, 0.225, 0.985], { forward: 13 }, { pole: [-1, -0.1, -0.7] }),
  });
  const pull = pose(GUARD_STAFF, {
    hips: { at: [0, -0.17, 0.08], twist: 16, bend: 8 },
    torso: { twist: 2, bend: 7 },
    legL: { at: [-0.15, 0.4], yaw: -5 },
    legR: { at: FOOT_R, yaw: 46, heel: 8 },
    ...grip([0.025, -0.06, 0.39], [0.2, 0.5, 0.84]),
  });
  return new ClipBuilder(rig, 'staff_combo_3')
    .key(0, GUARD_STAFF)
    .key(0.24, windup, { ease: 'inOutSine', delay: { hips: -0.018, torso: -0.009 } })
    .key(0.34, contact, { ease: 'in', step: { legL: 0.05 }, easeFor: { legL: 'out' }, delay: { hips: -0.015 } })
    .key(0.42, smash, { ease: 'out' })
    .key(0.58, pull, { ease: 'spline', step: { legL: 0.03 } })
    .key(0.72, GUARD_STAFF, { ease: 'spline', step: { legL: 0.02 } })
    .marker('windup_end', 0.24)
    .marker('trail_on', 0.25)
    .marker('hit', 0.34)
    .marker('trail_off', 0.43)
    .marker('recover_end', 0.6);
}

/**
 * 横扫千军的旋棍架（循环 0.5 秒）：坐低马步，两手并握，棍平端着指向身前偏右。人怎么转由表现数据的 PhaseLook.spin 给
 * （角色层绕竖轴转整个人），片段只管架子和一圈一次的起伏——hit 标记落在起伏的最低点，和每一跳的判定对上。
 */
export function staffWhirl(rig: HumanoidRig): ClipBuilder {
  const base: PoseSpec = {
    hips: { at: [0, -0.26, 0.02], twist: 20, bend: 8 },
    torso: { twist: 14, bend: 6 },
    legL: { at: [-0.24, 0.16], yaw: -14 },
    legR: { at: [0.26, -0.14], yaw: 34 },
    ...grip([0.06, -0.12, 0.36], [0.72, 0.0, 0.69]),
  };
  const sink = pose(base, {
    hips: { at: [0, -0.31, 0.03], twist: 26, bend: 10 },
    torso: { twist: 18, bend: 8 },
    ...grip([0.06, -0.14, 0.36], [0.74, -0.06, 0.67]),
  });
  return new ClipBuilder(rig, 'staff_whirl', { loop: true })
    .key(0, sink)
    .key(0.25, base, { ease: 'spline' })
    .key(0.5, sink, { ease: 'spline' })
    .marker('hit', 0);
}
