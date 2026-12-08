// 基础站架：所有片段的起止姿势。方向是 RUF = [右, 上, 前]，见 author.ts。

import type { PoseSpec } from '../author';

/** 前脚（左）与后脚（右）的落点 [右, 前] */
export const FOOT_L: [number, number] = [-0.15, 0.28];
export const FOOT_R: [number, number] = [0.19, -0.28];

/** 持剑戒备：左脚在前的侧身架，剑低垂指向前下，左手剑指护胸 */
export const GUARD: PoseSpec = {
  hips: { at: [0, -0.1, -0.02], twist: 30, bend: 4 },
  torso: { twist: 8, bend: 5 },
  legL: { at: FOOT_L, yaw: -5 },
  legR: { at: FOOT_R, yaw: 50 },
  armR: { hand: [0.3, 0.9, 0.02], blade: [0.06, -0.42, 0.9] },
  armL: { hand: [-0.08, 1.2, 0.38], fingers: [0.1, 0.8, 0.6], fist: 0.1 },
};

/** 空手戒备：同样的步子，左掌在前，右掌收在腰侧 */
export const GUARD_UNARMED: PoseSpec = {
  hips: { at: [0, -0.12, -0.02], twist: 28, bend: 4 },
  torso: { twist: 6, bend: 5 },
  legL: { at: FOOT_L, yaw: -5 },
  legR: { at: FOOT_R, yaw: 50 },
  // 两只手的掌心和指尖都写死了，肘向也要写：让求解器自己挑的话，立掌那只手的肘会抬到肩外侧，
  // 腰间那只手的肘会别到背后去（anatomy.ts 的体检能查出来）
  armL: { hand: [-0.09, 1.22, 0.42], pole: [-0.5, -0.6, -0.6], fingers: [0.1, 0.85, 0.5], palm: [0.4, -0.1, 0.9], fist: 0 },
  armR: { hand: [0.2, 1.02, 0.12], pole: [0.5, -0.3, -0.8], fingers: [-0.2, 0.2, 0.96], palm: [-0.7, 0.7, 0], fist: 0 },
};
