// 城里的 NPC：全是循环的待机，幅度小、看着是个活人——站着说话、打铁、看书卷、翻账簿、拄着幡、按刀站岗、背着货架。
// 关节体检按"舒服"的范围（ARM_LIMITS_RELAXED）查：这些姿势一站就是一整局。
//
// 手里的东西（另一个代理做成程序化模型、烘在挂点上；挂点轴 +Y = 柄的方向、+X = 指节方向、+Z = 剑面法线）：
//   铁匠   右手方锤：柄攥在拳里，锤头在 +Y 方向 HAMMER_EXTENT.tip 处。左手攥着火钳（没有模型也行，就是一只拳头按在砧上）
//   老者   书卷（卷着的一轴）：右拳攥在卷身中段，卷身沿 +Y 横着往左伸、略往上翘，左手扶在卷身上离右拳 0.15 米处
//   管事   账簿攥在左拳里（拳握在书的下沿正中，书沿 +Y 立起来），上沿往前右倾、书面对着脸；右手在书旁边点点划划
//   道士   右手攥着幡杆，杆沿 +Y 朝上，杆底沿 −Y 一直到地面（BANNER_EXTENT.butt）
//   守卫   佩刀带鞘挂在左胯（hip 挂点），左手按在刀柄上，右手垂着（见 SENTRY_HILT）
//   货郎   货架背在背上（烘在上身），两手攥着胸前的背带

import { ClipBuilder, pose } from '../author';
import type { ArmSpec, PoseSpec, Ruf } from '../author';
import type { HumanoidRig } from '../skeleton';

/** 铁匠的方锤沿挂点 +Y 的范围（米，相对握点） */
export const HAMMER_EXTENT = { butt: -0.06, tip: 0.4 } as const;
/** 道士的幡杆：握点往下 1.36 米是杆底（按 1.75 米身高，落到离地两三厘米处），往上 1.0 米是杆头（幡挂在上面） */
export const BANNER_EXTENT = { butt: -1.36, tip: 1.0 } as const;
/**
 * 守卫的佩刀带鞘挂在左胯（hip 挂点，不在手里）：刀柄从挂点往前上方伸出来，柄的中段大约在 SENTRY_HILT（身体空间，按 1.75 米身高）。
 * 站岗时左手掌心向下按在刀柄上（手腕在 SENTRY_HAND_L），右手垂着、拇指勾在腰带上。
 */
export const SENTRY_HILT = [-0.135, 1.02, 0.065] as const;
export const SENTRY_HAND_L = [-0.15, 1.1, 0.02] as const;
/** 书卷（卷着的一轴，拳握在中段）沿挂点 +Y 的范围：procgen 的书卷长约 0.44 米，连轴头 ±0.26 */
export const SCROLL_EXTENT = { butt: -0.26, tip: 0.26 } as const;
/** 账簿（拳握在下沿正中，书沿 +Y 立起来）沿挂点 +Y 的范围：procgen 的账簿高 0.3 米，下沿在拳下 0.03 */
export const LEDGER_EXTENT = { butt: -0.04, tip: 0.27 } as const;

// 肩稍沉，肘尖向后略向外。掌心向腿、拇指朝前，手指顺着前臂留一点弧度。
const relaxedArm = (side: number): ArmSpec => ({
  dir: [side * 0.15, -1, 0.065], reach: 0.978, pole: [side * 0.42, -0.1, -1],
  fingers: [-side * 0.035, -1, 0.15], palm: [-side, 0, -0.12], fist: 0.2, shrug: -3, forward: 3,
});

/** 平常站着：两脚稍错开，膝盖留一点弯，两臂自然垂着 */
export const STAND: PoseSpec = {
  hips: { at: [0.012, -0.009, -0.004], twist: 2, bend: 3, side: -0.7 },
  torso: { twist: -2, bend: -3, side: 1 },
  legL: { at: [-0.11, 0.04], yaw: -8 },
  legR: { at: [0.12, -0.03], yaw: 12 },
  armL: relaxedArm(-1),
  armR: relaxedArm(1),
};

/**
 * 说话：站着，右手在身前比划（掌心朝上往外一摊、往前点一点），左手搭在腰带上，中间换一次手，头跟着点、歪。
 * 4 秒循环。向导用。
 */
export function npcTalk(rig: HumanoidRig): ClipBuilder {
  const restL = { hand: [-0.15, 0.98, 0.14] as [number, number, number], fist: 0.5, pole: [-0.6, -0.4, -0.6] as [number, number, number] };
  const a = pose(STAND, {
    hips: { at: [0.01, -0.025, 0], twist: -2, bend: 2, side: 1 },
    look: [0, -0.02, 1],
    armR: { hand: [0.22, 1.03, 0.26], fingers: [0.15, 0.1, 1], palm: [-0.1, 1, 0], fist: 0.1 },
    armL: restL,
  });
  const b = pose(a, {
    hips: { at: [0.015, -0.025, 0.005], twist: -4, bend: 3, side: 1.5 },
    torso: { twist: 3, bend: 1 },
    look: [0.12, 0.02, 1],
    head: { side: 4 },
    armR: { hand: [0.24, 1.05, 0.3], fingers: [0.25, 0.1, 0.96], palm: [-0.1, 1, 0], fist: 0.05 },
  });
  const c = pose(a, {
    hips: { at: [-0.01, -0.03, 0], twist: 2, bend: 2, side: -1 },
    torso: { twist: -2, bend: 2 },
    look: [-0.06, -0.04, 1],
    head: { side: -2 },
    armR: { hand: [0.2, 1.0, 0.22], fingers: [0.1, -0.1, 1], palm: [-0.4, 0.9, 0], fist: 0.2 },
    armL: { hand: [-0.24, 1.04, 0.32], fingers: [-0.2, 0.1, 1], palm: [0.1, 1, 0], fist: 0.1 },
  });
  const d = pose(a, {
    hips: { at: [0.005, -0.028, 0], twist: -1, bend: 3, side: 0.5 },
    look: [0.03, -0.06, 1],
    armR: { hand: [0.23, 1.12, 0.32], fingers: [0.05, 0.25, 1], palm: [-1, 0.1, 0], fist: 0.25 },
  });
  return new ClipBuilder(rig, 'npc_talk', { loop: true })
    .key(0, a)
    .key(1.0, b, { ease: 'spline', delay: { armR: 0.08, head: 0.1 } })
    .key(2.0, c, { ease: 'spline', delay: { armL: 0.1, head: 0.1 } })
    .key(3.0, d, { ease: 'spline', delay: { armR: 0.06, head: 0.08 } })
    .key(4.0, a, { ease: 'spline', delay: { armL: 0.05 } });
}

/**
 * 打铁：两脚分开站在砧后面、俯着身，左手攥火钳按在砧上，右手抡方锤——提起来、砸下去、弹一下。1.2 秒一锤（hit 标记是锤头落在砧上的那一刻）。
 * 锤头落点在身前 0.68 米、离地 0.76 米左右（按 1.75 米身高），砧面要摆在那儿。
 */
export function npcForge(rig: HumanoidRig): ClipBuilder {
  const base: PoseSpec = {
    hips: { at: [0, -0.1, 0.02], twist: 8, bend: 14 },
    torso: { twist: 0, bend: 6 },
    look: [0, -0.5, 1],
    legL: { at: [-0.2, 0.18], yaw: -10 },
    legR: { at: [0.2, -0.18], yaw: 22 },
    armL: { hand: [-0.12, 0.9, 0.42], fist: 1, pole: [-0.6, -0.5, -0.5] },
    armR: { hand: [0.2, 1.15, 0.3], blade: [0.1, 0.45, 0.89], pole: [0.7, -0.5, -0.5] },
  };
  const top = pose(base, {
    hips: { at: [0.01, -0.09, 0.0], twist: 12, bend: 10 },
    torso: { twist: 4, bend: 3 },
    look: [0, -0.45, 1],
    armR: { hand: [0.34, 1.46, 0.22], blade: [-0.87, 0.5, 0.05], pole: [0.9, -0.4, 0], shrug: 6 },
  });
  const strike = pose(base, {
    hips: { at: [0, -0.12, 0.03], twist: 6, bend: 16 },
    torso: { twist: -2, bend: 8 },
    armR: { hand: [0.13, 0.98, 0.32], blade: [-0.05, -0.1, 0.99], pole: [0.7, -0.5, -0.5] },
  });
  const rebound = pose(strike, {
    hips: { at: [0, -0.115, 0.03], twist: 6, bend: 15 },
    armR: { hand: [0.14, 1.0, 0.35], blade: [0, 0.12, 0.99], pole: [0.7, -0.5, -0.5] },
  });
  return new ClipBuilder(rig, 'npc_forge', { loop: true })
    .key(0, base)
    .key(0.45, top, { ease: 'spline', delay: { hips: -0.03 } })
    .key(0.72, strike, { ease: 'inCubic' })
    .key(0.82, rebound, { ease: 'out' })
    .key(1.2, base, { ease: 'spline' })
    .marker('hit', 0.72);
}

/**
 * 看书卷：两手在胸前横托着一卷书（右拳攥中段、左手扶着），低着头从右往左看，看完一行头回到右边、点一下，手里把卷身捻一捻。
 * 4.8 秒循环。藏经先生用。
 */
export function npcRead(rig: HumanoidRig): ClipBuilder {
  /** 两手横托着书卷：右拳攥在卷身中段，卷身往左伸（略往上翘），左手扶在离右拳 0.15 米的卷身上 */
  const scroll = (hand: Ruf, blade: Ruf, right: ArmSpec = {}): Pick<PoseSpec, 'armL' | 'armR'> => {
    const len = Math.hypot(blade[0], blade[1], blade[2]);
    const along = 0.15 / len;
    return {
      armR: { hand, blade, ...right },
      armL: { hand: [hand[0] + blade[0] * along, hand[1] + blade[1] * along, hand[2] + blade[2] * along], fist: 0.7, pole: [-0.6, -0.6, -0.4] },
    };
  };
  const base: PoseSpec = {
    hips: { at: [0, -0.03, 0], twist: 0, bend: 4 },
    torso: { twist: 0, bend: 8 },
    look: null,
    neck: { bend: 16 },
    head: { bend: 14, twist: 6 },
    legL: STAND.legL,
    legR: STAND.legR,
    ...scroll([0.1, 1.12, 0.32], [-0.95, 0.3, 0.1]),
  };
  // 往左看：头转过去一点，两手跟着把卷身捻一下（略往上翻）
  const left = pose(base, {
    hips: { at: [0.004, -0.032, 0], twist: -1, bend: 4 },
    torso: { twist: -2, bend: 9 },
    head: { bend: 15, twist: -6 },
    ...scroll([0.1, 1.125, 0.325], [-0.95, 0.26, 0.16]),
  });
  // 看完一行：头回到右边、点一下
  const nod = pose(base, {
    torso: { twist: 0, bend: 7 },
    neck: { bend: 18 },
    head: { bend: 20, twist: 6 },
    ...scroll([0.1, 1.13, 0.33], [-0.95, 0.3, 0.1]),
  });
  return new ClipBuilder(rig, 'npc_read', { loop: true })
    .key(0, base)
    .key(1.9, left, { ease: 'spline' })
    .key(2.4, nod, { ease: 'spline', delay: { head: 0.05 } })
    .key(4.3, left, { ease: 'spline' })
    .key(4.8, base, { ease: 'spline', delay: { head: 0.05 } });
}

/**
 * 翻账簿：左手攥着账簿立在胸前，低头看，右手在书边上点点划划；中间抬一次头看看来人。4 秒循环。库房管事用。
 */
export function npcLedger(rig: HumanoidRig): ClipBuilder {
  // 账簿攥在左拳里（拳握在书的下沿正中），书立着、上沿往前右倾，书面朝着脸
  const book: PoseSpec['armL'] = { hand: [-0.08, 1.06, 0.3], blade: [0.2, 0.8, 0.55], edge: [0.85, -0.45, -0.1], pole: [-0.6, -0.6, -0.4] };
  const base: PoseSpec = {
    hips: { at: [0, -0.03, 0], twist: 0, bend: 3 },
    torso: { twist: 0, bend: 6 },
    look: null,
    neck: { bend: 16 },
    head: { bend: 12 },
    legL: STAND.legL,
    legR: STAND.legR,
    armL: book,
    armR: { hand: [0.12, 1.12, 0.3], fingers: [-0.4, 0.1, 0.9], fist: 0.45, pole: [0.6, -0.6, -0.5] },
  };
  const lower = pose(base, {
    head: { bend: 15, twist: -2 },
    armR: { hand: [0.11, 1.09, 0.31], fingers: [-0.4, 0.05, 0.9], fist: 0.45, pole: [0.6, -0.6, -0.5] },
  });
  const up = pose(base, {
    hips: { at: [0, -0.025, 0], twist: 0, bend: 3 },
    torso: { twist: 1, bend: 5 },
    neck: { bend: 4 },
    head: { bend: 2, twist: 6 },
    armR: { hand: [0.17, 1.04, 0.22], fingers: [0, -0.3, 1], fist: 0.5, pole: [0.6, -0.6, -0.5] },
  });
  return new ClipBuilder(rig, 'npc_ledger', { loop: true })
    .key(0, base)
    .key(1.0, lower, { ease: 'spline' })
    .key(2.0, up, { ease: 'spline', delay: { head: 0.08 } })
    .key(3.0, lower, { ease: 'spline', delay: { armR: 0.06 } })
    .key(4.0, base, { ease: 'spline' });
}

/**
 * 拄幡站着：右手攥着竖直的幡杆（杆底在右脚外侧的地上），左手在胸前捏个诀，一呼一吸。3.6 秒循环。秘境使者（游方道士）用。
 * 右手在每一拍都钉在同一个位置，杆底不离地。
 */
export function npcBanner(rig: HumanoidRig): ClipBuilder {
  const pole: PoseSpec['armR'] = { hand: [0.32, 1.34, 0.16], blade: [0, 1, 0], pole: [0.8, -0.4, -0.4] };
  const base: PoseSpec = {
    hips: { at: [0, -0.02, 0], twist: 0, bend: 1 },
    torso: { twist: 0, bend: -1 },
    look: [0, -0.04, 1],
    legL: STAND.legL,
    legR: STAND.legR,
    armR: pole,
    armL: { hand: [-0.08, 1.2, 0.34], fingers: [0.1, 0.7, 0.7], palm: [0.4, -0.1, 0.9], fist: 0.5, pole: [-0.5, -0.6, -0.6] },
  };
  const inhale = pose(base, {
    hips: { at: [0, -0.012, 0], twist: 0, bend: 0 },
    torso: { twist: 0, bend: -2.5 },
    look: [0.04, 0.0, 1],
    armL: { hand: [-0.08, 1.215, 0.345], fingers: [0.1, 0.7, 0.7], palm: [0.4, -0.1, 0.9], fist: 0.5, pole: [-0.5, -0.6, -0.6], shrug: 2 },
  });
  return new ClipBuilder(rig, 'npc_banner', { loop: true })
    .key(0, base)
    .key(1.6, inhale, { ease: 'spline', delay: { armL: 0.1, head: 0.2 } })
    .key(3.6, base, { ease: 'spline' });
}

/**
 * 按刀站岗：两脚分开站直、挺胸，左手按着左胯佩刀的刀柄，右手垂着，头慢慢左右看一圈。3.2 秒循环。向导（守卫的模样）用。
 */
export function npcSentry(rig: HumanoidRig): ClipBuilder {
  const base: PoseSpec = {
    hips: { at: [0, -0.03, 0], twist: 0, bend: 0 },
    torso: { twist: 0, bend: -2 },
    look: [0, 0, 1],
    legL: { at: [-0.17, 0.03], yaw: -12 },
    legR: { at: [0.17, -0.03], yaw: 12 },
    // 左手掌心向下按在左胯佩刀的刀柄上（刀柄从 hip 挂点往前上方伸出来），右手垂着、拇指勾在腰带上
    armL: { hand: SENTRY_HAND_L as unknown as Ruf, fingers: [0.5, -0.3, 0.8], palm: [0.1, -1, 0.2], fist: 0.4, pole: [-0.8, -0.3, -0.5] },
    armR: { hand: [0.2, 0.98, 0.12], fingers: [-0.3, -0.6, 0.7], fist: 0.5, pole: [0.8, -0.4, -0.4] },
  };
  const right = pose(base, { look: [0.4, 0, 1], torso: { twist: 2, bend: -2 } });
  const left = pose(base, { look: [-0.4, 0, 1], torso: { twist: -2, bend: -2 }, hips: { at: [0, -0.032, 0], twist: 0, bend: 0 } });
  return new ClipBuilder(rig, 'npc_sentry', { loop: true })
    .key(0, base)
    .key(0.8, right, { ease: 'spline', delay: { torso: 0.1 } })
    .key(1.6, base, { ease: 'spline' })
    .key(2.4, left, { ease: 'spline', delay: { torso: 0.1 } })
    .key(3.2, base, { ease: 'spline' });
}

/**
 * 背着货架站着：身子往前倾（货架压着），两手攥着胸前的背带，重心左右换一换，中间耸一下肩把货架往上颠。3 秒循环。货郎用。
 */
export function npcCarry(rig: HumanoidRig): ClipBuilder {
  const strapR: PoseSpec['armR'] = { space: 'chest', hand: [0.11, 0.03, 0.17], fist: 1, pole: [0.6, -0.6, -0.3] };
  const strapL: PoseSpec['armL'] = { space: 'chest', hand: [-0.11, 0.03, 0.17], fist: 1, pole: [-0.6, -0.6, -0.3] };
  const base: PoseSpec = {
    hips: { at: [0, -0.06, -0.03], twist: 0, bend: 12 },
    torso: { twist: 0, bend: 6 },
    look: [0, -0.08, 1],
    legL: { at: [-0.13, 0.06], yaw: -8 },
    legR: { at: [0.13, -0.04], yaw: 12 },
    armR: strapR,
    armL: strapL,
  };
  const right = pose(base, { hips: { at: [0.02, -0.065, -0.03], twist: -2, bend: 12, side: 2 }, torso: { twist: 1, bend: 6, side: -1 } });
  const hitch = pose(base, {
    hips: { at: [0, -0.04, -0.03], twist: 0, bend: 11 },
    torso: { twist: 0, bend: 5 },
    armR: { ...strapR, hand: [0.11, 0.05, 0.17], shrug: 8 },
    armL: { ...strapL, hand: [-0.11, 0.05, 0.17], shrug: 8 },
  });
  const left = pose(base, { hips: { at: [-0.02, -0.065, -0.03], twist: 2, bend: 12, side: -2 }, torso: { twist: -1, bend: 6, side: 1 } });
  return new ClipBuilder(rig, 'npc_carry', { loop: true })
    .key(0, base)
    .key(0.8, right, { ease: 'spline' })
    .key(1.4, hitch, { ease: 'spline', delay: { armL: 0.04, armR: 0.04 } })
    .key(2.2, left, { ease: 'spline' })
    .key(3.0, base, { ease: 'spline' });
}
