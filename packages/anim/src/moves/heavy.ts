// 双手重兵器：头目的大刀、寨主的双刃大斧（另一个代理做成程序化模型，烘在角色网格的 weapon_r 挂点上）。
// 待机、扛着跑、端着冲、竖劈、横斩、蓄力横扫、架势，以及寨主的怒吼、跃起砸地、发令、瘫痪。
//
// 握法照棍（staff.ts）：右拳的握点是 weapon_r，柄身方向 = blade（柄尾 → 兵器头）；左手握在离右手 along 米的地方，
// 负的往柄尾（两手并握，抡的时候用），正的往兵器头（一前一后分开握，端着、架着的时候用）。
// 一拍和一拍之间左手的 along 不同，插值出来就是左手顺着柄滑过去——真人换握法也是这么滑的。
// 兵器沿柄身的范围见 HEAVY_EXTENT（右手后面 0.36 米柄尾，前面 1.3 米到兵器头的尖），关节体检按它查兵器不穿身、不入地。
//
// 手的位置和柄身方向都按**身体空间**写（角色根的坐标系，绝对坐标、按 1.75 米身高）：重兵器的几个落点（劈到地、横在胸前、
// 扛在肩上）是对着地面和身体定的，不跟着上身拧。抡的过程靠拍与拍之间插值局部旋转，手照样走弧线。
//
// 片段的起止姿势都是 GUARD_HEAVY（单手发令、怒吼也是：开头和结尾把左手放回柄上），所以同一个人的几招可以互相衔接。
// 出招片段的 recover_end 一律写在片段末尾：内核的收招相位（最后一个相位）匀速播到 recover_end，播完人已经回到站架，
// 出招结束后淡回 idle_heavy（首帧也是 GUARD_HEAVY）看不出接缝。收招比片段里那一段长得多的（首领 0.9–1.5 秒的破绽），
// 片段里的收招就写长、写成一直在动（拄着喘、拽、拔出来），别让一小段被拉成定格。

import { ClipBuilder, pose } from '../author';
import type { ArmSpec, PoseSpec, Ruf } from '../author';
import type { HumanoidRig } from '../skeleton';
import { run } from './locomotion';
import { STAFF_REAR } from './staff';

/**
 * 重兵器沿柄身的范围（米，相对右手的握点；按 1.75 米身高，别的身高等比）：柄尾在右手后 0.36 米，兵器头的尖在前 1.3 米。
 * procgen 的大刀、大斧木柄到 −0.34，铁鐏再往后伸到 −0.41——抡的时候会擦着腰胯，铁鐏宜收到 0.36 以内（报告里提了）
 */
export const HEAVY_EXTENT = { butt: -0.36, tip: 1.3 } as const;

function unit(v: Ruf): Ruf {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * 双手握长柄：右手腕在 hand，柄身方向 blade（都在身体空间）；左手握在离右手 along 米处。
 * 左腕给出初始位置，双手握柄的动作再按挂点距离逐帧对齐。
 */
export function twoHand(hand: Ruf, blade: Ruf, along = -STAFF_REAR, right: ArmSpec = {}, left: ArmSpec = {}): Pick<PoseSpec, 'armL' | 'armR'> {
  const b = unit(blade);
  return {
    armR: { hand, blade, ...right },
    armL: { hand: [hand[0] + b[0] * along, hand[1] + b[1] * along, hand[2] + b[2] * along], fist: 1, gripAlong: along, ...left },
  };
}

/**
 * 双手握长柄，手的位置和柄身方向按**上胸的坐标系**写（和棍的 grip 一样）：横着抡的几下靠拧腰带出来，
 * 兵器在胸前只是从一侧倒到另一侧——拧腰多少、手在哪儿分开调。左手握在离右手 along 米处。
 */
export function chestGrip(hand: Ruf, blade: Ruf, along = -STAFF_REAR, right: ArmSpec = {}, left: ArmSpec = {}): Pick<PoseSpec, 'armL' | 'armR'> {
  return twoHand(hand, blade, along, { space: 'chest', ...right }, { space: 'chest', ...left });
}

/**
 * 重兵器戒备：左脚在前，右手握在柄的后段、贴着右胯，左手在前面约 0.34 米处托着柄，兵器头斜指前上方——关刀、长斧的端法。
 * 兵器头在身前偏左（正对着前方的敌人），柄尾收在右胯后面。
 */
export const GUARD_HEAVY: PoseSpec = {
  hips: { at: [0, -0.14, -0.03], twist: 22, bend: 6 },
  torso: { twist: 4, bend: 5 },
  legL: { at: [-0.18, 0.3], yaw: -8 },
  legR: { at: [0.22, -0.26], yaw: 45 },
  ...twoHand([0.16, 1.0, 0.25], [-0.24, 0.5, 0.83], 0.335),
};

// ───────────────────────── 待机、跑 ─────────────────────────

/** 重兵器待机：2.6 秒一次呼吸，兵器头跟着起伏 */
export function idleHeavy(rig: HumanoidRig): ClipBuilder {
  const inhale = pose(GUARD_HEAVY, {
    hips: { at: [0, -0.125, -0.03] },
    torso: { twist: 4, bend: 3 },
    ...twoHand([0.16, 1.015, 0.25], [-0.24, 0.53, 0.81], 0.335, { shrug: 3 }, { shrug: 3 }),
  });
  const exhale = pose(GUARD_HEAVY, {
    hips: { at: [0.004, -0.158, -0.026] },
    torso: { twist: 5, bend: 7 },
    ...twoHand([0.16, 0.985, 0.255], [-0.24, 0.46, 0.85], 0.335),
  });
  return new ClipBuilder(rig, 'idle_heavy', { loop: true })
    .key(0, GUARD_HEAVY)
    .key(0.7, inhale, { ease: 'spline', delay: { armL: 0.1, armR: 0.1 } })
    .key(1.4, GUARD_HEAVY, { ease: 'spline' })
    .key(2.0, exhale, { ease: 'spline', delay: { armL: 0.1, armR: 0.1 } })
    .key(2.6, GUARD_HEAVY, { ease: 'spline' });
}

/** 双手扛刀跑：右手在肩前托柄，左手握住胸前的柄尾，两手一同随胸转动。 */
export function runHeavy(rig: HumanoidRig): ClipBuilder {
  const carry = (phase: number) => chestGrip(
    [0.13, 0.15 + 0.009 * Math.cos(Math.PI * 4 * (phase - 0.1)), 0.21],
    [0.52, 0.58, -0.63], -0.19, { pole: [0.6, -0.7, -0.1], shrug: 5 },
  );
  return run(rig, 'run_heavy', false, {
    armR: (phase) => carry(phase).armR!,
    armL: (phase) => carry(phase).armL!,
  });
}

/**
 * 端着兵器冲（冲撞、冲阵的"冲"）：比跑步多前俯 12 度，两手一前一后端着柄，兵器头压低指向前方偏左，像要把人撞开。
 * 两只手都不摆，按上胸的坐标系写，跟着上身晃。
 */
export function rushHeavy(rig: HumanoidRig): ClipBuilder {
  const hand: Ruf = [0.02, 0.0, 0.38];
  const blade: Ruf = [-0.95, 0.25, 0.18];
  const b = unit(blade);
  const along = 0.25;
  return run(rig, 'rush_heavy', false, {
    lean: 12,
    armR: () => ({ space: 'chest', hand, blade, pole: [0.5, -0.4, -0.8] }),
    armL: () => ({ space: 'chest', hand: [hand[0] + b[0] * along, hand[1] + b[1] * along, hand[2] + b[2] * along], fist: 1 }),
  });
}

// ───────────────────────── 三招 ─────────────────────────

/**
 * 竖劈：兵器举过头顶，上步劈到地上。1.45 秒：举到顶 0.34（windup_end）→ 劈到地 0.44（hit）→ 拄着喘一下 0.8 → 拽 1.0
 * → 拔出来 1.18 → 回到戒备 1.45（recover_end = 片段末尾：收招相位播完人就在站架上，见 heaveOut）。
 * 头目的裂地、寨主的劈山和三斩的第二斩、冲阵停下之后的砸地都用它（内核的前摇把 0 → hit 这一段拉长）。
 * 举到顶之后只留 0.1 秒劈下来：前摇被拉到 1 秒时，劈的那一下仍然是最后两成，抬得慢、落得快。
 */
export function heavyChop(rig: HumanoidRig): ClipBuilder {
  // 提起：左手顺着柄滑下来靠近右手，兵器竖到胸前
  const lift = pose(GUARD_HEAVY, {
    hips: { at: [0.02, -0.15, -0.06], twist: 14, bend: 3 },
    torso: { twist: 2, bend: 0 },
    ...twoHand([0.085, 1.16, 0.29], [-0.23, 0.94, 0.24], 0.2, { shrug: 6 }, { shrug: 4 }),
  });
  // 举起：重心坐到后腿，上身后仰一点，两手举至额前，兵器头斜指后上方
  const raise = pose(GUARD_HEAVY, {
    hips: { at: [0.03, -0.14, -0.1], twist: 12, bend: -3 },
    torso: { twist: 2, bend: -7 },
    look: [0, 0.1, 1],
    legL: { at: [-0.18, 0.3], yaw: -6, heel: 14 },
    legR: { at: [0.22, -0.26], yaw: 48 },
    ...twoHand([0.065, 1.49, 0.205], [-0.18, 0.81, -0.55], 0.15, { shrug: 14, pole: [0.6, -0.5, 0.65] }, { shrug: 12, pole: [-0.6, -0.5, 0.65] }),
  });
  // 往下带的那一拍：两手往前上方送出去，兵器头从头顶上翻到前面（手不送出去，柄尾会从脸前擦过、右上臂会别到身前去）
  const over = pose(raise, {
    hips: { at: [0, -0.22, 0.06], twist: 6, bend: 8 },
    torso: { twist: 0, bend: 4 },
    look: [0, 0, 1],
    ...twoHand([0.15, 1.26, 0.39], [0.025, 0.76, 0.6], 0.14, { shrug: 8, pole: [0.6, -0.8, 0.25] }, { shrug: 6, forward: 10, pole: [-0.6, -0.8, 0.25] }),
  });
  // 下劈到拔刀，右肘始终在柄的同一侧。左肩前送，避免矮个子抬肩去够握点。
  const press = (hand: Ruf, blade: Ruf) => twoHand(hand, blade, 0.14,
    { pole: [1, 0.18, -0.17] }, { forward: 12, pole: [-1, -0.1, -0.8] });
  // 左脚上步成弓步，两手压到膝前，刀头劈向地面。
  const contact = pose(GUARD_HEAVY, {
    hips: { at: [-0.02, -0.36, 0.2], twist: 8, bend: 12 },
    torso: { twist: -4, bend: 10 },
    look: [0, -0.2, 1],
    legL: { at: [-0.18, 0.56], yaw: -6 },
    legR: { at: [0.22, -0.28], yaw: 40, heel: 30 },
    ...press([0.11, 0.82, 0.52], [-0.28, -0.41, 0.84]),
  });
  // 砸实：再往下沉一点，兵器头弹一下
  const smash = pose(contact, {
    hips: { at: [-0.02, -0.39, 0.21], twist: 8, bend: 13 },
    torso: { twist: -4, bend: 10 },
    ...press([0.11, 0.81, 0.52], [-0.28, -0.405, 0.84]),
  });
  // 沿用跃劈的下盘和躯干，回收时左手仍在前，不越过右手。
  const [lean, draw, rise] = heaveOut(contact);
  const brace = pose(lean, press([0.11, 0.81, 0.52], [-0.28, -0.41, 0.84]));
  const tug = pose(draw, press([0.116, 0.875, 0.45], [-0.32, -0.24, 0.89]));
  const pull = pose(rise, twoHand([0.155, 0.95, 0.375], [-0.35, 0.16, 0.92], 0.21));
  return new ClipBuilder(rig, 'heavy_chop')
    .key(0, GUARD_HEAVY)
    .key(0.16, lift, { ease: 'inOut' })
    .key(0.34, raise, { ease: 'out', delay: { armR: 0.02, armL: 0.02 } })
    .key(0.39, over, { ease: 'spline' })
    .key(0.44, contact, { ease: 'in', step: { legL: 0.05 }, easeFor: { legL: 'out' }, delay: { hips: -0.02 } })
    .key(0.52, smash, { ease: 'out' })
    .key(0.8, brace, { ease: 'inOutSine', delay: { torso: 0.03, head: 0.05 } })
    .key(1.0, tug, { ease: 'spline', delay: { armR: 0.02, armL: 0.02 } })
    .key(1.18, pull, { ease: 'spline', step: { legL: 0.04 } })
    .key(1.45, GUARD_HEAVY, { ease: 'spline', step: { legL: 0.02 } })
    .marker('windup_end', 0.34)
    .marker('trail_on', 0.35)
    .marker('hit', 0.44)
    .marker('trail_off', 0.5)
    .marker('recover_end', 1.45);
}

/**
 * 砸进地里之后的收招（竖劈、跃起砸地共用）：拄着兵器喘一下 → 往后坐、把兵器从地里拽起来 → 拔出来带回身前。
 * contact 是砸到地的那一拍（弓步、两手压在膝前、兵器头贴地）。三拍之后接 GUARD_HEAVY。
 * 内核给重兵器的收招 0.9–1.5 秒（首领的"破绽"），片段里这一段就写这么长：收招相位匀速铺下来差不多是一倍速，
 * 人一直在动——原来只有 0.3 秒的"拔起来"，铺满一秒多就成了定格（出手之后一直端着兵器）。
 */
function heaveOut(contact: PoseSpec): [PoseSpec, PoseSpec, PoseSpec] {
  // 拄着：兵器还杵在地上，重心压在前腿上，上身塌下去、头低着，肩膀一耸——喘一口
  const brace = pose(contact, {
    hips: { at: [-0.02, -0.38, 0.2], twist: 9, bend: 12 },
    torso: { twist: -3, bend: 10 },
    look: [0, -0.5, 1],
    ...twoHand([0.03, 0.69, 0.71], [0, -0.44, 0.9], -STAFF_REAR, { pole: [0.7, -0.2, -0.7], shrug: 10 }, { shrug: 8 }),
  });
  // 拽：重心往后带、上身抬起来，两手往上提——兵器头离开地面往上翘（砸实和拔出来两拍的中间，人在使劲）
  const tug = pose(contact, {
    hips: { at: [-0.01, -0.3, 0.14], twist: 12, bend: 12 },
    torso: { twist: -1, bend: 9 },
    look: [0, -0.05, 1],
    legL: { at: [-0.18, 0.5], yaw: -6 },
    legR: { at: [0.22, -0.27], yaw: 42, heel: 20 },
    ...twoHand([0.06, 0.79, 0.6], [-0.07, -0.17, 0.94], -STAFF_REAR, { pole: [0.7, -0.2, -0.7], shrug: 6 }),
  });
  // 拔出来：收回半步，兵器头抬到身前，左手握稳柄身
  const pull = pose(GUARD_HEAVY, {
    hips: { at: [0, -0.22, 0.08], twist: 16, bend: 12 },
    torso: { twist: 2, bend: 9 },
    legL: { at: [-0.18, 0.42], yaw: -7 },
    legR: { at: [0.22, -0.26], yaw: 44, heel: 10 },
    ...twoHand([0.1, 0.88, 0.5], [-0.14, 0.12, 0.98], 0.15),
  });
  return [brace, tug, pull];
}

/**
 * 横斩（不背身）：兵器收到右侧，拧腰从右往左平扫过身前。0.95 秒：收到右侧 0.42（windup_end）→ 扫到正前方 0.5（hit）→ 收势 0.69
 * → 竖起来带回身前 0.83 → 回到戒备 0.95（recover_end = 片段末尾）。
 * 头目、统领、守库头目的普攻和寨主三斩的第一斩。腰最多拧到右边 60 度，背始终不对着前方。
 */
export function heavyCleave(rig: HumanoidRig): ClipBuilder {
  // 蓄势：重心坐到右腿，拧腰向右，两手并握收到右胸前，兵器扛过右肩、兵器头指向后上
  const windup = pose(GUARD_HEAVY, {
    hips: { at: [0.06, -0.22, -0.1], twist: 48, bend: 5, side: 4 },
    torso: { twist: 24, bend: 3, side: 3 },
    legL: { at: [-0.18, 0.3], yaw: -2, heel: 16 },
    legR: { at: [0.24, -0.26], yaw: 56 },
    ...chestGrip([0.12, 0.0, 0.28], [0.5, 0.75, -0.43], -STAFF_REAR, { shrug: 6 }),
  });
  // 命中：腰回正，两臂送出去，兵器扫到身前，兵器头还偏右（兵器比手慢半拍）
  const contact = pose(GUARD_HEAVY, {
    hips: { at: [-0.02, -0.24, 0.1], twist: 0, bend: 9 },
    torso: { twist: -12, bend: 8 },
    legL: { at: [-0.18, 0.38], yaw: -8 },
    legR: { at: [0.22, -0.26], yaw: 42, heel: 24 },
    ...chestGrip([0.0, -0.12, 0.4], [0.5, 0.05, 0.86]),
  });
  // 过正前方的那一拍：两臂送直、手抬到肩高——兵器正对前方时柄尾正对着胸口，手不送出去柄尾会扎进身体
  const through = pose(contact, {
    hips: { at: [-0.04, -0.25, 0.12], twist: -14, bend: 10 },
    torso: { twist: -18, bend: 9 },
    ...chestGrip([-0.03, 0.02, 0.48], [-0.1, 0.28, 0.95]),
  });
  // 收势：拧到左边压低，兵器带到左侧
  const follow = pose(GUARD_HEAVY, {
    hips: { at: [-0.07, -0.29, 0.14], twist: -38, bend: 13, side: -4 },
    torso: { twist: -26, bend: 12 },
    legL: { at: [-0.18, 0.4], yaw: -12 },
    legR: { at: [0.22, -0.26], yaw: 24, heel: 46 },
    ...chestGrip([-0.1, -0.1, 0.32], [-0.75, 0.1, 0.65]),
  });
  const settle = pose(follow, {
    hips: { at: [-0.06, -0.26, 0.12], twist: -32, bend: 11, side: -3 },
    torso: { twist: -20, bend: 10 },
    ...chestGrip([-0.09, -0.1, 0.31], [-0.72, 0.16, 0.67]),
  });
  // 回架：兵器从左侧竖起来带回身前，左手顺着柄往前滑
  const raise = pose(GUARD_HEAVY, {
    hips: { at: [-0.02, -0.18, 0.06], twist: 0, bend: 7 },
    torso: { twist: -4, bend: 6 },
    legL: { at: [-0.18, 0.33], yaw: -6 },
    ...chestGrip([-0.03, -0.1, 0.38], [-0.2, 0.8, 0.56], 0.1),
  });
  return new ClipBuilder(rig, 'heavy_cleave')
    .key(0, GUARD_HEAVY)
    .key(0.42, windup, { ease: 'out', delay: { armR: 0.03, armL: 0.03 } })
    .key(0.5, contact, { ease: 'in', delay: { hips: -0.02 }, step: { legL: 0.03 }, easeFor: { legL: 'out' } })
    .key(0.54, through, { ease: 'spline' })
    .key(0.61, follow, { ease: 'out' })
    .key(0.69, settle, { ease: 'inOutSine' })
    .key(0.83, raise, { ease: 'inOutSine', step: { legL: 0.02 } })
    .key(0.95, GUARD_HEAVY, { ease: 'out' })
    .marker('windup_end', 0.42)
    .marker('trail_on', 0.43)
    .marker('hit', 0.5)
    .marker('trail_off', 0.61)
    .marker('recover_end', 0.95);
}

/**
 * 蓄力横扫：蹲身、兵器扛上右肩蓄力（保持段可循环），再一拧腰把兵器从右肩抡下来贴着腰扫过身前。
 * 2.0 秒：蹲好 0.3（windup_end = hold_start）→ 保持段到 0.9（hold_end，两端姿势相同）→ 扫到正前方 1.04（hit）→ 收势带到左边 1.3
 * → 坠一下、吐口气 1.54 → 兵器竖起来带回身前 1.78 → 回到戒备 2.0（recover_end = 片段末尾；寨主三斩之后 0.9 秒的破绽差不多一倍速播完）。
 * 寨主三斩的第三斩（前摇 1 秒正好从 0 播到 hit）。拧腰：蓄力时腰和肩一共往右拧到 75 度左右，扫完拧到左边 60 度——
 * 一共转过一百三十多度，读得出"转身横扫"。
 */
export function heavySweep(rig: HumanoidRig): ClipBuilder {
  // 蓄力：蹲低，拧腰向右到头，两手并握收到右胸前，兵器扛过右肩、兵器头指向后上
  const coil = pose(GUARD_HEAVY, {
    hips: { at: [0.05, -0.34, -0.1], twist: 50, bend: 10, side: 4 },
    torso: { twist: 28, bend: 6, side: 3 },
    look: [0, -0.05, 1],
    legL: { at: [-0.24, 0.3], yaw: -2, heel: 10 },
    legR: { at: [0.3, -0.22], yaw: 58 },
    ...chestGrip([0.09, 0.105, 0.34], [-0.12, 0.96, -0.25], 0.16, { shrug: 8 }, { shrug: 6 }),
  });
  // 蓄到顶：再沉、再拧一点——保持段里人是越绷越紧的
  const strain = pose(coil, {
    hips: { at: [0.07, -0.38, -0.12], twist: 54, bend: 11, side: 5 },
    torso: { twist: 31, bend: 7, side: 4 },
    ...chestGrip([0.1, 0.12, 0.32], [-0.13, 0.94, -0.32], 0.16, { shrug: 12 }, { shrug: 9 }),
  });
  // 命中：腰拧回来，刀头略过中线，柄尾留在右胯外侧。
  const contact = pose(GUARD_HEAVY, {
    hips: { at: [-0.03, -0.33, 0.12], twist: 0, bend: 12 },
    torso: { twist: -12, bend: 9 },
    legL: { at: [-0.24, 0.34], yaw: -14 },
    legR: { at: [0.3, -0.22], yaw: 34, heel: 30 },
    ...chestGrip([0.14, -0.05, 0.26], [-0.28, 0.27, 0.92], 0.135, {}, { forward: 16 }),
  });
  const through = pose(contact, {
    hips: { at: [-0.05, -0.34, 0.13], twist: -16, bend: 12 },
    torso: { twist: -20, bend: 10 },
    ...chestGrip([0.095, -0.04, 0.286], [-0.54, 0.27, 0.8], 0.135, {}, { forward: 14 }),
  });
  // 收势：拧到左边、压得更低，兵器带到左后方——比横斩多转小半圈
  const follow = pose(GUARD_HEAVY, {
    hips: { at: [-0.08, -0.36, 0.13], twist: -44, bend: 14, side: -5 },
    torso: { twist: -30, bend: 12 },
    legL: { at: [-0.24, 0.36], yaw: -18 },
    legR: { at: [0.3, -0.22], yaw: 16, heel: 52 },
    ...chestGrip([0.015, -0.07, 0.31], [-0.8, 0.19, 0.56], 0.17, {}, { forward: 8 }),
  });
  const settle = pose(follow, {
    hips: { at: [-0.07, -0.32, 0.11], twist: -36, bend: 12, side: -4 },
    torso: { twist: -24, bend: 10 },
    ...chestGrip([0.025, -0.07, 0.3], [-0.77, 0.23, 0.59], 0.17, {}, { forward: 8 }),
  });
  // 扫完的那一下劲没收住：身子再往下坠一点、吐一口气，兵器头垂到左前方的低处——读得出"抡空了、要缓一下"
  const sag = pose(settle, {
    hips: { at: [-0.07, -0.36, 0.12], twist: -34, bend: 12, side: -4 },
    torso: { twist: -21, bend: 10 },
    look: [0, -0.4, 1],
    ...chestGrip([0.04, -0.09, 0.29], [-0.73, 0.21, 0.65], 0.16, { shrug: 5 }, { shrug: 4, forward: 8 }),
  });
  const raise = pose(GUARD_HEAVY, {
    hips: { at: [-0.02, -0.2, 0.06], twist: 0, bend: 8 },
    torso: { twist: -4, bend: 6 },
    legL: { at: [-0.2, 0.32], yaw: -8 },
    legR: { at: [0.24, -0.25], yaw: 40, heel: 8 },
    ...chestGrip([0.08, -0.085, 0.27], [-0.46, 0.73, 0.5], 0.17),
  });
  const t0 = 0.3;
  const t1 = 0.9;
  return new ClipBuilder(rig, 'heavy_sweep')
    .key(0, GUARD_HEAVY)
    .key(t0, coil, { ease: 'inOutSine', step: { legL: 0.04, legR: 0.03 }, easeFor: { hips: 'outCubic', torso: 'out' } })
    .key(t0 + 0.3, strain, { ease: 'inOutSine' })
    .key(t1, coil, { ease: 'inOutSine' })
    .key(t1 + 0.14, contact, { ease: 'in', delay: { hips: -0.03 } })
    .key(t1 + 0.18, through, { ease: 'spline' })
    .key(t1 + 0.27, follow, { ease: 'outCubic' })
    .key(t1 + 0.4, settle, { ease: 'inOutSine' })
    .key(t1 + 0.64, sag, { ease: 'inOutSine', delay: { torso: 0.03, head: 0.05 } })
    .key(t1 + 0.88, raise, { ease: 'spline', step: { legL: 0.03, legR: 0.02 } })
    .key(2.0, GUARD_HEAVY, { ease: 'spline' })
    .marker('windup_end', t0)
    .marker('hold_start', t0)
    .marker('hold_end', t1)
    .marker('trail_on', t1 + 0.06)
    .marker('hit', t1 + 0.14)
    .marker('trail_off', t1 + 0.27)
    .marker('recover_end', 2.0);
}

/**
 * 架势：马步站开，兵器横在胸前（右手在右、左手顺着柄滑到左边，兵器头在左侧），挺胸。号令、冲撞和冲阵的前摇、箭雨令都能用。
 * 0.9 秒：摆好 0.18（windup_end = hold_start）→ 保持到 0.72（hold_end，中间往下一沉再起来）→ 回戒备。
 * 内核的相位按 stretch 铺满时整段匀速；按保持段用时 0.18 → 0.72 循环。
 */
export function heavyGuard(rig: HumanoidRig): ClipBuilder {
  const set: PoseSpec = {
    hips: { at: [0, -0.24, -0.01], twist: 0, bend: 4 },
    torso: { twist: 0, bend: -3 },
    look: [0, 0, 1],
    legL: { at: [-0.3, 0.08], yaw: -22 },
    legR: { at: [0.3, -0.06], yaw: 24 },
    ...twoHand([0.21, 1.17, 0.4], [-1, 0.05, 0.04], 0.46, { pole: [0.6, -0.6, -0.5], shrug: 6 }, { pole: [-0.6, -0.6, -0.5], shrug: 6 }),
  };
  const brace = pose(set, {
    hips: { at: [0, -0.27, -0.01], twist: 0, bend: 5 },
    torso: { twist: 0, bend: -4 },
    ...twoHand([0.21, 1.15, 0.42], [-1, 0.03, 0.05], 0.46, { pole: [0.6, -0.6, -0.5], shrug: 9 }, { pole: [-0.6, -0.6, -0.5], shrug: 9 }),
  });
  const t0 = 0.18;
  const t1 = 0.72;
  return new ClipBuilder(rig, 'heavy_guard')
    .key(0, GUARD_HEAVY)
    .key(t0, set, { ease: 'outCubic', step: { legL: 0.05, legR: 0.04 }, delay: { armL: 0.02 } })
    .key((t0 + t1) / 2, brace, { ease: 'inOutSine' })
    .key(t1, set, { ease: 'inOutSine' })
    .key(0.9, GUARD_HEAVY, { ease: 'inOut', step: { legL: 0.04, legR: 0.03 } })
    .marker('windup_end', t0)
    .marker('hold_start', t0)
    .marker('hold_end', t1);
}

// ───────────────────────── 寨主 ─────────────────────────

/**
 * 怒吼：先缩身攒劲，再一下挺胸仰头、两臂张开（右手的兵器斜举向外上方）。1.5 秒：攒劲 0.28（windup_end）→ 吼出来 0.4（hit）
 * → 张着臂抖到 1.1 → 收回戒备 1.5（recover_end）。
 */
export function heavyRoar(rig: HumanoidRig): ClipBuilder {
  const gather = pose(GUARD_HEAVY, {
    hips: { at: [0, -0.22, -0.04], twist: 8, bend: 14 },
    torso: { twist: 0, bend: 16 },
    look: [0, -0.45, 1],
    legL: { at: [-0.24, 0.24], yaw: -14 },
    legR: { at: [0.26, -0.2], yaw: 34 },
    armR: { hand: [0.22, 1.0, 0.24], blade: [0.1, 0.72, 0.68], pole: [0.6, -0.5, -0.6] },
    armL: { hand: [-0.2, 0.98, 0.24], pole: [-0.6, -0.5, -0.6], fist: 1 },
  });
  const roar: PoseSpec = {
    hips: { at: [0, -0.16, -0.05], twist: 4, bend: -4 },
    torso: { twist: 0, bend: -14 },
    look: [0, 0.5, 1],
    legL: { at: [-0.26, 0.24], yaw: -16 },
    legR: { at: [0.28, -0.2], yaw: 34 },
    armR: { dir: [0.92, 0.3, 0.22], reach: 0.95, blade: [0.42, 0.88, 0.2], shrug: 14 },
    armL: { dir: [-0.92, 0.3, 0.22], reach: 0.95, fist: 1, shrug: 14 },
  };
  const shake = (k: number): PoseSpec =>
    pose(roar, {
      hips: { at: [0.004 * k, -0.16 - 0.006 * k, -0.05], twist: 4 + k, bend: -4 },
      torso: { twist: -k, bend: -14 + 1.5 * k },
      look: [0.03 * k, 0.48, 1],
      armR: { dir: [0.92, 0.3 + 0.03 * k, 0.22], reach: 0.95, blade: [0.42, 0.88, 0.2], shrug: 14 + 2 * k },
      armL: { dir: [-0.92, 0.3 - 0.03 * k, 0.22], reach: 0.95, fist: 1, shrug: 14 - 2 * k },
    });
  return new ClipBuilder(rig, 'heavy_roar')
    .key(0, GUARD_HEAVY)
    .key(0.28, gather, { ease: 'out', step: { legL: 0.04, legR: 0.03 } })
    .key(0.4, roar, { ease: 'outCubic', delay: { head: 0.02, armL: 0.02, armR: 0.02 } })
    .key(0.55, shake(1), { ease: 'inOutSine' })
    .key(0.7, shake(-1), { ease: 'inOutSine' })
    .key(0.85, shake(1), { ease: 'inOutSine' })
    .key(1.0, shake(-1), { ease: 'inOutSine' })
    .key(1.1, roar, { ease: 'inOutSine' })
    .key(1.5, GUARD_HEAVY, { ease: 'inOut', step: { legL: 0.03, legR: 0.03 } })
    .marker('windup_end', 0.28)
    .marker('hit', 0.4)
    .marker('recover_end', 1.5);
}

/**
 * 跃起砸地：深蹲、兵器拉到右肩后，蹬地起跳（takeoff），空中收腿、兵器举过头顶，落地成弓步把兵器砸进地面。
 * 2.1 秒：蹲 0.36 → 起跳 0.52（takeoff）→ 空中最高、兵器在头顶 0.68（windup_end）→ 落地砸实 0.76（hit）→ 拄着喘 1.2 → 拽 1.5
 * → 拔出来 1.76 → 回到戒备 2.1（recover_end = 片段末尾；落地之后的收招和竖劈同一套，见 heaveOut。寨主落地的破绽 1.5 秒）。
 * 人往上的位移不在片段里（片段原地播）：表现数据的 leap 在前摇最后 0.4 秒把整个人沿抛物线挪到落点，片段只管
 * "蹲 → 蹬 → 收腿举刀 → 落地砸"的身形。前摇按 stretch 铺到 hit 时（0.76 秒铺满 1.4 秒），抛物线开始的那一刻正好在起跳上。
 */
export function heavyLeap(rig: HumanoidRig): ClipBuilder {
  // 蹲：两手并握提到右肩前，兵器斜扛向右后上方
  const load = pose(GUARD_HEAVY, {
    hips: { at: [0.02, -0.4, -0.08], twist: 16, bend: 24 },
    torso: { twist: 4, bend: 10 },
    look: [0, 0.1, 1],
    legL: { at: [-0.2, 0.2], yaw: -10 },
    legR: { at: [0.22, -0.18], yaw: 30, heel: 10 },
    ...twoHand([0.26, 1.04, 0.28], [0.3, 0.72, -0.62], -STAFF_REAR, { shrug: 4 }),
  });
  // 蹬地：腿伸直、提踵，兵器竖到胸前往上带
  const takeoff = pose(load, {
    hips: { at: [0, -0.02, 0.04], twist: 10, bend: 6 },
    torso: { twist: 0, bend: -2 },
    look: [0, 0.2, 1],
    legL: { at: [-0.18, 0.2], yaw: -8, heel: 40 },
    legR: { at: [0.2, -0.16], yaw: 26, heel: 50 },
    ...twoHand([0.12, 1.5, 0.34], [0.02, 0.96, 0.28], -STAFF_REAR, { shrug: 10 }, { shrug: 8 }),
  });
  // 空中：收腿（两脚离地、膝盖提到身前），上身后仰，兵器举过头顶、兵器头斜指后上方
  const air = pose(takeoff, {
    hips: { at: [0, -0.04, 0.02], twist: 8, bend: 2 },
    torso: { twist: 0, bend: -8 },
    look: [0, -0.15, 1],
    legL: { at: [-0.16, 0.2], lift: 0.34, yaw: -8, heel: 30 },
    legR: { at: [0.18, -0.04], lift: 0.42, yaw: 20, heel: 40 },
    ...twoHand([0.08, 1.74, 0.06], [0.04, 0.72, -0.69], -STAFF_REAR, { shrug: 14, pole: [0.6, 0, 0.8] }, { shrug: 12, pole: [-0.6, 0, 0.8] }),
  });
  // 往下劈的那一拍（落地前）：两手往前上方送出去，兵器头翻到前面，腿往下找地
  const strike = pose(air, {
    hips: { at: [0, -0.16, 0.08], twist: 6, bend: 8 },
    torso: { twist: 0, bend: 4 },
    look: [0, 0, 1],
    legL: { at: [-0.2, 0.4], lift: 0.08, yaw: -8, heel: 0 },
    legR: { at: [0.2, -0.26], lift: 0.12, yaw: 30, heel: 30 },
    ...twoHand([0.06, 1.42, 0.48], [0.02, 0.8, 0.6], -STAFF_REAR, { shrug: 8, pole: [0.8, -0.5, 0] }, { shrug: 6 }),
  });
  // 落地砸实：深弓步，兵器头砸在身前地面上
  const land = pose(GUARD_HEAVY, {
    hips: { at: [-0.02, -0.4, 0.22], twist: 8, bend: 14 },
    torso: { twist: -4, bend: 10 },
    look: [0, -0.25, 1],
    legL: { at: [-0.2, 0.5], yaw: -8 },
    legR: { at: [0.22, -0.28], yaw: 36, heel: 40 },
    ...twoHand([0.02, 0.66, 0.7], [0, -0.45, 0.89], -STAFF_REAR, { pole: [0.7, -0.2, -0.7] }),
  });
  const absorb = pose(land, {
    hips: { at: [-0.02, -0.43, 0.22], twist: 8, bend: 11 },
    torso: { twist: -4, bend: 8 },
    ...twoHand([0.02, 0.65, 0.71], [0, -0.42, 0.91], -STAFF_REAR, { pole: [0.7, -0.2, -0.7] }),
  });
  const [brace, tug, pull] = heaveOut(land);
  return new ClipBuilder(rig, 'heavy_leap')
    .key(0, GUARD_HEAVY)
    .key(0.36, load, { ease: 'inOut', step: { legL: 0.03 }, delay: { armR: 0.03, armL: 0.03 } })
    .key(0.52, takeoff, { ease: 'outCubic', delay: { armR: 0.02, armL: 0.02 } })
    .key(0.68, air, { ease: 'out', step: { legL: 0.06, legR: 0.06 } })
    .key(0.72, strike, { ease: 'in' })
    .key(0.76, land, { ease: 'inCubic', delay: { hips: -0.01 } })
    .key(0.84, absorb, { ease: 'out' })
    .key(1.2, brace, { ease: 'inOutSine', delay: { torso: 0.04, head: 0.06 } })
    .key(1.5, tug, { ease: 'inOut', delay: { armR: 0.02, armL: 0.02 } })
    .key(1.76, pull, { ease: 'outCubic', step: { legL: 0.04 } })
    .key(2.1, GUARD_HEAVY, { ease: 'inOutSine', step: { legL: 0.02 } })
    .marker('takeoff', 0.52)
    .marker('windup_end', 0.68)
    .marker('trail_on', 0.69)
    .marker('hit', 0.76)
    .marker('trail_off', 0.8)
    .marker('recover_end', 2.1);
}

/**
 * 发令（箭雨令）：右手单手把兵器竖在身侧，左臂高高举起，再朝前一挥——"放箭"。
 * 1.1 秒：举手 0.3（windup_end）→ 挥出去指向前方 0.38（hit）→ 指着停到 0.75 → 收回戒备 1.1（recover_end）。
 */
export function heavySignal(rig: HumanoidRig): ClipBuilder {
  const weapon: ArmSpec = { hand: [0.3, 1.06, 0.26], blade: [0.08, 0.88, 0.45], pole: [0.3, -0.4, -0.9] };
  const raise = pose(GUARD_HEAVY, {
    hips: { at: [0, -0.1, -0.04], twist: 14, bend: -2 },
    torso: { twist: 4, bend: -8 },
    look: [0, 0.35, 1],
    legL: { at: [-0.2, 0.3], yaw: -10 },
    legR: { at: [0.24, -0.24], yaw: 40 },
    armR: weapon,
    armL: { dir: [-0.12, 1, 0.12], reach: 0.97, fingers: [-0.05, 1, 0.1], palm: [0, 0.1, 1], fist: 0, shrug: 18 },
  });
  const point = pose(raise, {
    hips: { at: [-0.01, -0.16, 0.06], twist: 2, bend: 10 },
    torso: { twist: -8, bend: 6 },
    look: [0, 0.05, 1],
    legL: { at: [-0.2, 0.36], yaw: -10 },
    armL: { dir: [-0.05, 0.22, 1], reach: 0.99, fingers: [-0.02, 0.2, 1], palm: [0.1, -1, 0.1], fist: 0, forward: 10 },
  });
  const hold = pose(point, {
    hips: { at: [-0.01, -0.165, 0.065], twist: 2, bend: 11 },
    armL: { dir: [-0.05, 0.19, 1], reach: 0.99, fingers: [-0.02, 0.17, 1], palm: [0.1, -1, 0.1], fist: 0, forward: 10 },
  });
  return new ClipBuilder(rig, 'heavy_signal')
    .key(0, GUARD_HEAVY)
    .key(0.3, raise, { ease: 'out', delay: { armL: 0.02 } })
    .key(0.38, point, { ease: 'inCubic', step: { legL: 0.03 }, delay: { hips: -0.01 } })
    .key(0.75, hold, { ease: 'inOutSine' })
    .key(1.1, GUARD_HEAVY, { ease: 'inOut', step: { legL: 0.02 } })
    .marker('windup_end', 0.3)
    .marker('hit', 0.38)
    .marker('recover_end', 1.1);
}

/**
 * 瘫痪（架势被打崩）：右膝跪地、左脚在前撑着，上身塌下去、头垂着，右手拄着兵器（兵器头杵在右前方地上），
 * 左小臂搭在左膝上，大口喘气。1.6 秒循环：一呼一吸，背一起一伏，头跟着点。
 * 右手撑在身体右侧、柄身朝前往下斜（约 32°），兵器头的尖离地几厘米、一呼一吸都不动——拄着，不是端着：
 * 原来柄身几乎水平（往下只斜 9°），寨主身上斧头悬在离地半米的高度横着伸出去，俯视相机里读成"站着横端着斧子"。
 */
export function heavyStagger(rig: HumanoidRig): ClipBuilder {
  const base: PoseSpec = {
    hips: { at: [0.02, -0.5, -0.04], twist: 12, bend: 26 },
    torso: { twist: 2, bend: 14 },
    look: null,
    neck: { bend: 22 },
    head: { bend: 18, side: 4 },
    legL: { at: [-0.2, 0.34], yaw: -12 },
    legR: { at: [0.16, -0.3], yaw: 18, heel: 62, knee: [0.05, -0.75, 0.65] },
    armR: { hand: [0.54, 0.78, 0.15], blade: [0.15, -0.53, 0.84], pole: [0.5, -0.5, -0.7] },
    armL: { hand: [-0.16, 0.58, 0.46], fist: 0.6, pole: [-0.5, 0.3, -0.8] },
  };
  const gasp = pose(base, {
    hips: { at: [0.02, -0.485, -0.04], twist: 12, bend: 24 },
    torso: { twist: 2, bend: 9 },
    neck: { bend: 16 },
    head: { bend: 10, side: 4 },
    armL: { hand: [-0.16, 0.6, 0.46], fist: 0.6, pole: [-0.5, 0.3, -0.8], shrug: 6 },
  });
  return new ClipBuilder(rig, 'heavy_stagger', { loop: true })
    .key(0, base)
    .key(0.6, gasp, { ease: 'spline', delay: { head: 0.06, armL: 0.04 } })
    .key(1.6, base, { ease: 'spline', delay: { head: 0.06 } });
}
