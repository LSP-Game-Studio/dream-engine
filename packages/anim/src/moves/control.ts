// 受控姿态：被击退（stagger）、眩晕（stun）。都是循环片段——内核说这个状态持续多久，画面就循环多久。
// 剑还握在右手里（持剑时不脱手），所以右臂按握剑来写；空手时同一段照用。

import { ClipBuilder, pose } from '../author';
import type { HumanoidRig } from '../skeleton';
import { FOOT_L, FOOT_R, GUARD } from './stance';

/** 被击退：整个人向后仰着滑出去，两臂张开找平衡，后脚跟撑地。0.5 秒循环（小幅晃动） */
export function stagger(rig: HumanoidRig): ClipBuilder {
  const back = pose(GUARD, {
    hips: { at: [0.03, -0.2, -0.16], twist: 36, bend: -10 },
    torso: { twist: 14, bend: -16, side: 5 },
    look: [0.15, 0.2, 1],
    legL: { at: [-0.15, 0.3], yaw: -5, heel: -14 },
    legR: { at: [0.2, -0.36], yaw: 52 },
    armR: { dir: [0.72, -0.5, 0.2], reach: 0.82, blade: [0.3, -0.3, 0.9], shrug: 10 },
    armL: { dir: [-0.7, -0.4, 0.4], reach: 0.82, pole: [-0.4, -0.6, -0.7], fingers: [-0.7, -0.3, 0.6], fist: 0.25, shrug: 10 },
  });
  const sway = pose(back, {
    hips: { at: [0.04, -0.23, -0.19], twist: 40, bend: -13 },
    torso: { twist: 17, bend: -19, side: 7 },
    armR: { dir: [0.78, -0.42, 0.14], reach: 0.86, blade: [0.34, -0.22, 0.91], shrug: 13 },
    armL: { dir: [-0.74, -0.44, 0.36], reach: 0.86, pole: [-0.4, -0.6, -0.7], fingers: [-0.74, -0.4, 0.55], fist: 0.25, shrug: 13 },
  });
  return new ClipBuilder(rig, 'stagger', { loop: true })
    .key(0, back)
    .key(0.25, sway, { ease: 'spline', delay: { armL: 0.03, armR: 0.03 } })
    .key(0.5, back, { ease: 'spline', delay: { armL: 0.03, armR: 0.03 } });
}

/** 眩晕：膝盖发软，头垂着，上身绕着圈晃，手臂垂下来。1.4 秒循环 */
export function stun(rig: HumanoidRig): ClipBuilder {
  const base = pose(GUARD, {
    hips: { at: [0, -0.17, 0], twist: 16, bend: 8 },
    torso: { twist: 4, bend: 12 },
    look: null,
    neck: { bend: 14 },
    head: { bend: 20, side: 8 },
    legL: { at: [-0.17, 0.16], yaw: -10 },
    legR: { at: [0.18, -0.14], yaw: 30 },
    // 手臂垂着：方向按身体空间给（不跟着上身晃——是挂着的），剑尖斜向前下点地
    armR: { dir: [0.3, -0.92, 0.2], reach: 0.95, blade: [0.12, -0.35, 0.93] },
    armL: { dir: [-0.14, -0.96, 0.16], reach: 0.9, fingers: [-0.08, -0.95, 0.3], fist: 0.3 },
  });
  // 四拍绕一圈：右 → 后 → 左 → 前。骨盆带着上身晃，头晚半拍
  const right = pose(base, {
    hips: { at: [0.06, -0.18, 0], twist: 18, bend: 6, side: 5 },
    torso: { twist: 6, bend: 9, side: 8 },
    head: { bend: 16, side: 14 },
  });
  const rear = pose(base, {
    hips: { at: [0.01, -0.16, -0.06], twist: 16, bend: 1 },
    torso: { twist: 4, bend: 2, side: 1 },
    head: { bend: 8, side: 2 },
  });
  const left = pose(base, {
    hips: { at: [-0.06, -0.18, 0], twist: 13, bend: 6, side: -5 },
    torso: { twist: 1, bend: 9, side: -8 },
    head: { bend: 16, side: -12 },
  });
  const front = pose(base, {
    hips: { at: [0, -0.2, 0.06], twist: 16, bend: 12 },
    torso: { twist: 4, bend: 17 },
    head: { bend: 26, side: 3 },
  });
  const o = { ease: 'spline' as const, delay: { head: 0.06, armL: 0.05, armR: 0.05 } };
  return new ClipBuilder(rig, 'stun', { loop: true })
    .key(0, front)
    .key(0.35, right, o)
    .key(0.7, rear, o)
    .key(1.05, left, o)
    .key(1.4, front, o);
}
