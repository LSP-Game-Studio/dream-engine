// 空手：左键三段（刺拳、摆拳、冲拳）、太祖长拳的两招（双龙出海、按住连打）、金刚不坏体的护体架和反震。
// 拳都不单独给手的朝向：握拳时手顺着前臂就是对的，腕上不吃力。

import { ClipBuilder, pose } from '../author';
import type { PoseSpec } from '../author';
import type { HumanoidRig } from '../skeleton';
import { FOOT_L, FOOT_R, GUARD_UNARMED } from './stance';

const g = GUARD_UNARMED;

/** 一段：左刺拳（前手直拳）。0.44 秒：蓄 0.1 → 命中 0.16 → 收 0.36 */
export function fistCombo1(rig: HumanoidRig): ClipBuilder {
  // 蓄势：前手收到颌前握拳，后手护在肋侧，重心略后坐
  const windup = pose(g, {
    hips: { at: [0.02, -0.17, -0.06], twist: 22, bend: 4 },
    torso: { twist: 2, bend: 5 },
    legL: { at: FOOT_L, yaw: -4, heel: 8 },
    armL: { space: 'chest', hand: [-0.13, 0.0, 0.3], fist: 1 },
    armR: { space: 'chest', hand: [0.14, -0.14, 0.26], fist: 1 },
  });
  // 命中：前脚滑进半步，左肩送出去，左臂打直；后手护颌
  const contact = pose(g, {
    hips: { at: [-0.02, -0.2, 0.14], twist: 46, bend: 9 },
    torso: { twist: 22, bend: 7 },
    legL: { at: [-0.15, 0.42], yaw: -4 },
    legR: { at: FOOT_R, yaw: 46, heel: 16 },
    armL: { dir: [0.14, -0.05, 1], reach: 0.982, fist: 1, forward: 10 },
    armR: { space: 'chest', hand: [0.13, -0.02, 0.3], fist: 1 },
  });
  const hold = pose(contact, {
    hips: { at: [-0.02, -0.205, 0.15], twist: 48, bend: 10 },
  });
  const pull = pose(g, {
    hips: { at: [0, -0.15, 0.06], twist: 32, bend: 6 },
    torso: { twist: 10, bend: 6 },
    legL: { at: [-0.15, 0.36], yaw: -5 },
    armL: { space: 'chest', hand: [-0.12, -0.04, 0.36], fist: 0.8 },
    armR: { space: 'chest', hand: [0.14, -0.14, 0.28], fist: 0.8 },
  });
  return new ClipBuilder(rig, 'fist_combo_1')
    .key(0, g)
    .key(0.1, windup, { ease: 'inOutSine', delay: { hips: -0.012, torso: -0.006 } })
    .key(0.16, contact, { ease: 'in', step: { legL: 0.03 }, easeFor: { legL: 'out' }, delay: { hips: -0.01, torso: -0.005 } })
    .key(0.21, hold, { ease: 'out' })
    .key(0.335, pull, { ease: 'spline', step: { legL: 0.02 } })
    .key(0.44, g, { ease: 'spline' })
    .marker('windup_end', 0.1)
    .marker('hit', 0.16)
    .marker('recover_end', 0.36);
}

/** 二段：右摆拳（后手横着抡过来）。0.46 秒：蓄 0.11 → 命中 0.18 → 收 0.38 */
export function fistCombo2(rig: HumanoidRig): ClipBuilder {
  // 蓄势：拧腰向右，右拳拉到右肩外侧、肘抬平；左拳护颌
  const windup = pose(g, {
    hips: { at: [0.05, -0.19, -0.08], twist: 50, bend: 3 },
    torso: { twist: 26, bend: 2, side: 3 },
    legL: { at: FOOT_L, yaw: -2, heel: 12 },
    legR: { at: FOOT_R, yaw: 54 },
    armR: { dir: [0.9, -0.1, -0.1], reach: 0.6, pole: [0.5, -0.2, -0.85], fist: 1, shrug: 6 },
    armL: { space: 'chest', hand: [-0.13, 0.0, 0.3], fist: 1 },
  });
  // 命中：胯先转，带着肩甩过去，右拳横着扫到正前方，肘弯成直角、和拳一样高
  const contact = pose(g, {
    hips: { at: [-0.03, -0.22, 0.12], twist: -22, bend: 8 },
    torso: { twist: -24, bend: 6 },
    legL: { at: [-0.15, 0.36], yaw: -10 },
    legR: { at: FOOT_R, yaw: 30, heel: 40 },
    armR: { hand: [-0.06, 1.38, 0.5], pole: [1, -0.15, 0.1], fist: 1, forward: 8, shrug: 4 },
    armL: { space: 'chest', hand: [-0.14, -0.06, 0.28], fist: 1 },
  });
  // 收势：拳带过中线，身体拧到左边
  const follow = pose(contact, {
    hips: { at: [-0.05, -0.24, 0.13], twist: -36, bend: 10 },
    torso: { twist: -30, bend: 8 },
    armR: { hand: [-0.2, 1.24, 0.48], pole: [0.6, -1, -0.3], fist: 1, forward: 7 },
  });
  const pull = pose(g, {
    hips: { at: [0, -0.16, 0.05], twist: 8, bend: 6 },
    torso: { twist: 0, bend: 6 },
    legL: { at: [-0.15, 0.33], yaw: -6 },
    armR: { space: 'chest', hand: [0.14, -0.12, 0.3], fist: 0.8 },
    armL: { space: 'chest', hand: [-0.13, -0.02, 0.34], fist: 0.8 },
  });
  return new ClipBuilder(rig, 'fist_combo_2')
    .key(0, g)
    .key(0.11, windup, { ease: 'inOutSine', delay: { hips: -0.014, torso: -0.006 } })
    .key(0.18, contact, { ease: 'in', step: { legL: 0.02 }, delay: { hips: -0.012, torso: -0.006 } })
    .key(0.25, follow, { ease: 'out' })
    .key(0.385, pull, { ease: 'spline', step: { legL: 0.02 } })
    .key(0.46, g, { ease: 'spline' })
    .marker('windup_end', 0.11)
    .marker('hit', 0.18)
    .marker('recover_end', 0.38);
}

/** 三段：冲拳（上步弓步，后手直拳打到底）。0.52 秒：蓄 0.14 → 命中 0.22 → 收 0.43 */
export function fistCombo3(rig: HumanoidRig): ClipBuilder {
  // 蓄势：沉身后坐，右拳收到腰间拳心朝上，左掌前探
  const windup = pose(g, {
    hips: { at: [0.04, -0.22, -0.11], twist: 48, bend: 4 },
    torso: { twist: 24, bend: 2 },
    legL: { at: FOOT_L, yaw: -4, heel: 14 },
    legR: { at: FOOT_R, yaw: 54 },
    armR: { dir: [0.35, -0.75, -0.42], reach: 0.52, pole: [0.5, -0.3, -0.8], fist: 1 },
    armL: { dir: [0.2, -0.12, 1], reach: 0.86, fingers: [0.3, 0.8, 0.5], palm: [0.4, -0.3, 0.85], fist: 0 },
  });
  // 命中：左弓步，右拳直臂冲出；左拳收回腰间
  const contact = pose(g, {
    hips: { at: [-0.02, -0.26, 0.24], twist: -32, bend: 12 },
    torso: { twist: -24, bend: 9 },
    legL: { at: [-0.15, 0.58], yaw: -4 },
    legR: { at: FOOT_R, yaw: 38, heel: 18 },
    armR: { dir: [-0.1, -0.04, 1], reach: 0.983, fist: 1, forward: 12 },
    armL: { dir: [-0.3, -0.75, -0.45], reach: 0.55, pole: [-0.2, 0.1, -1], fist: 1 },
  });
  const hold = pose(contact, {
    hips: { at: [-0.02, -0.27, 0.255], twist: -34, bend: 13 },
  });
  const pull = pose(g, {
    hips: { at: [0, -0.16, 0.08], twist: 6, bend: 6 },
    torso: { twist: 0, bend: 6 },
    legL: { at: [-0.15, 0.42], yaw: -5 },
    armR: { dir: [0.1, -0.5, 0.75], reach: 0.7, fist: 0.8 },
    armL: { dir: [-0.4, -0.4, 0.6], reach: 0.6, fist: 0.5 },
  });
  return new ClipBuilder(rig, 'fist_combo_3')
    .key(0, g)
    .key(0.14, windup, { ease: 'inOutSine', delay: { hips: -0.016, torso: -0.008 } })
    .key(0.22, contact, { ease: 'in', step: { legL: 0.05 }, easeFor: { legL: 'out' }, delay: { hips: -0.012, torso: -0.006 } })
    .key(0.28, hold, { ease: 'out' })
    .key(0.425, pull, { ease: 'spline', step: { legL: 0.03 } })
    .key(0.52, g, { ease: 'spline', step: { legL: 0.02 } })
    .marker('windup_end', 0.14)
    .marker('hit', 0.22)
    .marker('recover_end', 0.43);
}

// ───────────────────────── 太祖长拳 ─────────────────────────

/** 正面的马步拳架（连打、双龙出海共用）：两脚左右分开，胯正对前方 */
const HORSE: PoseSpec = {
  hips: { at: [0, -0.22, 0.02], twist: 0, bend: 6 },
  torso: { twist: 0, bend: 6 },
  legL: { at: [-0.24, 0.1], yaw: -18 },
  legR: { at: [0.24, -0.06], yaw: 22 },
};
/** 右拳打出去、左拳收在腰间；镜像的一拍用下面的 PUNCH_L */
const PUNCH_R: PoseSpec = pose(HORSE, {
  hips: { at: [-0.01, -0.23, 0.06], twist: -20, bend: 8 },
  torso: { twist: -18, bend: 7 },
  armR: { dir: [-0.08, -0.06, 1], reach: 0.99, fist: 1, forward: 10 },
  armL: { dir: [-0.3, -0.75, -0.4], reach: 0.55, pole: [-0.2, 0.1, -1], fist: 1 },
});
const PUNCH_L: PoseSpec = pose(HORSE, {
  hips: { at: [0.01, -0.23, 0.06], twist: 20, bend: 8 },
  torso: { twist: 18, bend: 7 },
  armL: { dir: [0.08, -0.06, 1], reach: 0.99, fist: 1, forward: 10 },
  armR: { dir: [0.3, -0.75, -0.4], reach: 0.55, pole: [0.2, 0.1, -1], fist: 1 },
});
/** 两拳之间的过渡：打出去的那只手收到一半，另一只在腰间蓄着。right = 右拳正在蓄 */
function between(right: boolean): PoseSpec {
  const chambered = { reach: 0.55, fist: 1 } as const;
  const half = { reach: 0.62, fist: 1 } as const;
  return pose(HORSE, {
    hips: { at: [0, -0.21, 0.03], twist: right ? 10 : -10, bend: 6 },
    torso: { twist: right ? 8 : -8, bend: 6 },
    armR: right ? { dir: [0.3, -0.75, -0.4], pole: [0.2, 0.1, -1], ...chambered } : { dir: [0.05, -0.35, 0.94], pole: [0.6, -0.6, -0.4], ...half },
    armL: right ? { dir: [-0.05, -0.35, 0.94], pole: [-0.6, -0.6, -0.4], ...half } : { dir: [-0.3, -0.75, -0.4], pole: [-0.2, 0.1, -1], ...chambered },
  });
}

/**
 * 双龙出海：两拳连出。0.46 秒：蓄 0.05 → 右拳 0.12（hit）→ 左拳 0.24 → 收 0.4。
 * 内核的时间轴是"连打相位（拳数 × 间隔，每个间隔一拳）+ 收招"：第一拳按 hit 标记硬对齐，之后片段 1 倍速往下走，
 * 间隔是缺省的 0.12 秒时第二拳正好落在第二跳上。
 */
export function twinPunch(rig: HumanoidRig): ClipBuilder {
  return new ClipBuilder(rig, 'twin_punch')
    .key(0, g)
    .key(0.05, between(true), { ease: 'out', step: { legL: 0.02, legR: 0.02 } })
    .key(0.12, PUNCH_R, { ease: 'in', delay: { hips: -0.008 } })
    .key(0.18, between(false), { ease: 'spline' })
    .key(0.24, PUNCH_L, { ease: 'in', delay: { hips: -0.008 } })
    .key(0.32, PUNCH_L, { ease: 'out' })
    .key(0.39, between(true), { ease: 'inOutSine' })
    .key(0.46, g, { ease: 'inOutSine', step: { legL: 0.03, legR: 0.03 } })
    .marker('windup_end', 0.05)
    .marker('hit', 0.12)
    .marker('recover_end', 0.4);
}

/**
 * 连打（按住）：进入 0.1 秒，保持段 0.4 秒循环（右拳 0.2、左拳 0.4 各一拳），松手后 0.14 秒收势。
 * 保持段里 hit 标记是右拳；左拳在半圈之后——表现数据写 beats: 2，一圈对两跳。
 */
export function fistFlurry(rig: HumanoidRig): ClipBuilder {
  const t0 = 0.1;
  return new ClipBuilder(rig, 'fist_flurry')
    .key(0, g)
    .key(t0, between(true), { ease: 'out', step: { legL: 0.02, legR: 0.02 } })
    .key(t0 + 0.1, PUNCH_R, { ease: 'in', delay: { hips: -0.008 } })
    .key(t0 + 0.2, between(false), { ease: 'inOutSine' })
    .key(t0 + 0.3, PUNCH_L, { ease: 'in', delay: { hips: -0.008 } })
    .key(t0 + 0.4, between(true), { ease: 'inOutSine' })
    .key(t0 + 0.54, g, { ease: 'inOutSine', step: { legL: 0.03, legR: 0.03 } })
    .marker('hold_start', t0)
    .marker('hit', t0 + 0.1)
    .marker('hold_end', t0 + 0.4)
    .marker('recover_end', t0 + 0.5);
}

// ───────────────────────── 金刚不坏体 ─────────────────────────

/** 护体架：扎深马步，两臂在胸前交叉成十字 */
const VAJRA: PoseSpec = {
  // 髋的前后位置和架势一样（−0.02）：反震是从这个架子起手、回到架势收的，首尾的髋要在同一个地方
  hips: { at: [0, -0.3, -0.02], twist: 0, bend: 4 },
  torso: { twist: 0, bend: 5 },
  legL: { at: [-0.3, 0.04], yaw: -24 },
  legR: { at: [0.3, -0.04], yaw: 24 },
  armR: { hand: [-0.07, 1.2, 0.3], pole: [0.75, -0.6, -0.1], fist: 1 },
  armL: { hand: [0.07, 1.16, 0.35], pole: [-0.75, -0.6, -0.1], fist: 1 },
};

/** 怒目金刚的引导架（循环 1.2 秒）：十字臂顶着，一呼一吸往下沉 */
export function vajraHold(rig: HumanoidRig): ClipBuilder {
  const brace = pose(VAJRA, {
    hips: { at: [0, -0.34, -0.01], bend: 6 },
    torso: { bend: 8 },
    armR: { hand: [-0.08, 1.14, 0.33], pole: [0.75, -0.6, -0.1], fist: 1, shrug: 6 },
    armL: { hand: [0.08, 1.1, 0.38], pole: [-0.75, -0.6, -0.1], fist: 1, shrug: 6 },
  });
  return new ClipBuilder(rig, 'vajra_hold', { loop: true })
    .key(0, VAJRA)
    .key(0.6, brace, { ease: 'spline' })
    .key(1.2, VAJRA, { ease: 'spline' });
}

/** 怒目金刚的反震：十字臂猛地向两侧震开、挺胸。0.5 秒：命中 0.05 → 收 0.4。从护体架起手 */
export function vajraBurst(rig: HumanoidRig): ClipBuilder {
  const open = pose(VAJRA, {
    hips: { at: [0, -0.24, 0.02], bend: -4 },
    torso: { bend: -8 },
    look: [0, 0.2, 1],
    armR: { dir: [0.85, -0.35, 0.3], reach: 0.97, fist: 1, shrug: 8 },
    armL: { dir: [-0.85, -0.35, 0.3], reach: 0.97, fist: 1, shrug: 8 },
  });
  const settle = pose(open, {
    hips: { at: [0, -0.26, 0.02], bend: -1 },
    torso: { bend: -4 },
    armR: { dir: [0.8, -0.5, 0.25], reach: 0.93, fist: 1, shrug: 4 },
    armL: { dir: [-0.8, -0.5, 0.25], reach: 0.93, fist: 1, shrug: 4 },
  });
  return new ClipBuilder(rig, 'vajra_burst')
    .key(0, VAJRA)
    .key(0.05, open, { ease: 'outCubic', delay: { head: 0.01 } })
    .key(0.22, settle, { ease: 'inOutSine' })
    .key(0.5, g, { ease: 'inOut', step: { legL: 0.04, legR: 0.04 } })
    .marker('hit', 0.05)
    .marker('recover_end', 0.4);
}
