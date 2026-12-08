// 持枪的基础动作：手枪（双手前伸）和长枪（抵肩）各一套——举枪站定、举枪跑、开枪的后坐、换弹。
//
// 握法：枪把在拳心里，所以握把的轴就是挂点的 +Y（拳眼朝上），**枪管沿挂点的 +X（指节的方向）**。
// 枪的模型按"握把心在原点、枪管朝 +X、枪的顶面朝 +Y、枪身的侧面朝 ±Z"建模，挂在 weapon_r 上就是端着的样子。
// （和剑不同：剑身从拳眼伸出去，是挂点的 +Y。）
//
// 开枪是叠加用的脉冲片段（ClipPlayer.pulse，参考帧 = 第 0 帧的举枪姿势），不打断脚下在跑还是站着。
// 位移、朝向归内核：片段原地播放，角色永远面朝枪口。

import { ClipBuilder, pose } from '../author';
import type { ArmSpec, PoseSpec } from '../author';
import type { HumanoidRig } from '../skeleton';
import { RUN_CYCLE_SECONDS, run } from './locomotion';

export type FirearmKind = 'pistol' | 'long';

/** 手枪：两脚开立、略屈膝，双臂前伸，枪在眼前偏下 */
export const PISTOL_HOLD: PoseSpec = {
  hips: { at: [0, -0.07, 0], twist: 6, bend: 5 },
  torso: { twist: 2, bend: 7 },
  look: [0, -0.08, 1],
  legL: { at: [-0.17, 0.14], yaw: -6 },
  legR: { at: [0.18, -0.16], yaw: 24 },
  armR: { hand: [0.06, 1.33, 0.5], blade: [0.04, 1, 0.1], edge: [0, 0, 1], pole: [0.7, -0.7, -0.2], fist: 1, forward: 8 },
  armL: { hand: [-0.03, 1.3, 0.47], fingers: [0.55, -0.1, 0.83], palm: [0.9, 0.1, -0.2], pole: [-0.7, -0.7, -0.2], fist: 0.7, forward: 8 },
};

/** 长枪：左肩在前的侧身架，右手握把收在右胸前，左手托着护木 */
export const LONG_HOLD: PoseSpec = {
  hips: { at: [0, -0.08, 0], twist: 26, bend: 5 },
  torso: { twist: 12, bend: 8 },
  look: [0, -0.06, 1],
  legL: { at: [-0.15, 0.22], yaw: -4 },
  legR: { at: [0.2, -0.22], yaw: 46 },
  armR: { hand: [0.13, 1.3, 0.2], blade: [0.05, 1, 0.05], edge: [0, 0, 1], pole: [0.8, -0.6, -0.3], fist: 1 },
  armL: { hand: [0.02, 1.27, 0.56], fingers: [0.5, 0.1, 0.85], palm: [0.2, 1, 0], pole: [-0.5, -0.85, 0], fist: 0.6, forward: 10 },
};

const hold = (kind: FirearmKind): PoseSpec => (kind === 'pistol' ? PISTOL_HOLD : LONG_HOLD);

/** 手位整体挪一下（后坐、呼吸）：[右, 上, 前] */
function shift(arm: ArmSpec | undefined, d: [number, number, number]): ArmSpec {
  const h = arm?.hand ?? [0, 0, 0];
  return { ...arm, hand: [h[0] + d[0], h[1] + d[1], h[2] + d[2]] };
}

/** 举枪站定：2.4 秒一次呼吸，枪口跟着胸口轻轻起伏 */
export function firearmAim(rig: HumanoidRig, kind: FirearmKind): ClipBuilder {
  const g = hold(kind);
  const inhale = pose(g, {
    hips: { ...g.hips, at: [0, (g.hips?.at?.[1] ?? 0) + 0.008, 0] },
    armR: shift(g.armR, [0, 0.008, -0.004]),
    armL: shift(g.armL, [0, 0.008, -0.004]),
  });
  return new ClipBuilder(rig, `${kind}_aim`, { loop: true })
    .key(0, g)
    .key(1.2, inhale, { ease: 'inOutSine' })
    .key(2.4, g, { ease: 'inOutSine' });
}

/** 开枪的后坐（叠加）：0.16 秒，枪口上跳、手往回顶、肩被推一下 */
export function firearmFire(rig: HumanoidRig, kind: FirearmKind): ClipBuilder {
  const g = hold(kind);
  const k = kind === 'pistol' ? 1 : 0.7;
  const recoil = pose(g, {
    torso: { ...g.torso, bend: (g.torso?.bend ?? 0) - 3 * k },
    armR: { ...shift(g.armR, [0, 0.035 * k, -0.06 * k]), blade: [0.04, 1, -0.12 * k] },
    armL: shift(g.armL, [0, 0.03 * k, -0.055 * k]),
  });
  return new ClipBuilder(rig, `${kind}_fire`)
    .key(0, g)
    .key(0.035, recoil, { ease: 'outCubic' })
    .key(0.16, g, { ease: 'inOutSine' })
    .marker('hit', 0);
}

/**
 * 换弹：1.25 秒（时长归内核：ClipPlayer.speed = 片段时长 ÷ 内核的换弹时间）。
 * 枪收到胸前、枪口上抬 → 左手到腰间摸弹匣 → 拍进去 → 回到举枪。
 */
export function firearmReload(rig: HumanoidRig, kind: FirearmKind): ClipBuilder {
  const g = hold(kind);
  const tuck = pose(g, {
    torso: { ...g.torso, bend: 10 },
    look: [0.1, -0.5, 1],
    armR: { hand: [0.14, 1.24, 0.3], blade: [0.25, 0.9, -0.2], edge: [-0.1, 0.35, 0.93], pole: [0.8, -0.6, -0.2], fist: 1 },
    armL: { hand: [-0.2, 1.0, 0.12], fingers: [0.1, -0.9, 0.3], palm: [0.9, 0, 0.3], fist: 0.5 },
  });
  const feed = pose(tuck, {
    armL: { hand: [0.06, 1.1, 0.3], fingers: [0.5, 0.2, 0.85], palm: [0.1, 1, 0], fist: 0.5 },
  });
  const slap = pose(tuck, {
    armR: { hand: [0.14, 1.27, 0.3], blade: [0.25, 0.9, -0.2], edge: [-0.1, 0.35, 0.93], pole: [0.8, -0.6, -0.2], fist: 1 },
    armL: { hand: [0.06, 1.16, 0.3], fingers: [0.5, 0.2, 0.85], palm: [0.1, 1, 0], fist: 0.7 },
  });
  return new ClipBuilder(rig, `${kind}_reload`)
    .key(0, g)
    .key(0.22, tuck, { ease: 'outCubic', delay: { armL: 0.04 } })
    .key(0.62, feed, { ease: 'inOut' })
    .key(0.74, slap, { ease: 'outCubic' })
    .key(0.92, tuck, { ease: 'inOutSine' })
    .key(1.25, g, { ease: 'inOut' })
    .marker('mag_out', 0.22)
    .marker('mag_in', 0.74);
}

/**
 * 举枪跑：腿照跑步循环走，两只手不摆臂、端着枪（随步子轻轻起伏），上身比空手跑直。
 * 一个周期 RUN_CYCLE_SECONDS 秒、RUN_METRES_PER_CYCLE 米（播放速率的算法同 locomotion.run）。
 */
export function firearmRun(rig: HumanoidRig, kind: FirearmKind): ClipBuilder {
  const g = hold(kind);
  const bob = (phase: number): number => 0.012 * Math.cos(Math.PI * 4 * (phase - 0.08));
  return run(rig, `${kind}_run`, false, {
    lean: -15,
    look: () => [0, -0.05, 1],
    armR: (phase) => shift(g.armR, [0, -0.05 + bob(phase), -0.04]),
    armL: (phase) => shift(g.armL, [0, -0.05 + bob(phase), -0.04]),
    twist: () => (kind === 'long' ? 10 : 0),
  });
}

/** 一个周期的时长（秒）：转出来，游戏算播放速率时不用再去翻 locomotion */
export const FIREARM_RUN_SECONDS = RUN_CYCLE_SECONDS;
