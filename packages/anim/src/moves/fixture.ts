// 测试用的一小组片段：引擎自己的单测（播放器、IK、重定向）要有真实的片段可采样，又没有游戏的登记表可用。
// 名字照两个游戏登记表里的叫法。不是给游戏用的。
import type { ClipData } from '@dream/format';
import type { ClipBuilder } from '../author';
import type { HumanoidRig } from '../skeleton';
import { idleSword, run } from './locomotion';
import { channel, death, hurt } from './misc';
import { swordCombo1, swordCombo2, swordCombo3 } from './sword';

const FIXTURE = {
  idle_sword: idleSword,
  run_sword: (rig: HumanoidRig) => run(rig, 'run_sword', true),
  run_unarmed: (rig: HumanoidRig) => run(rig, 'run_unarmed', false),
  sword_combo_1: swordCombo1,
  sword_combo_2: swordCombo2,
  sword_combo_3: swordCombo3,
  hurt,
  channel,
  death,
} satisfies Record<string, (rig: HumanoidRig) => ClipBuilder>;

export type FixtureClipName = keyof typeof FIXTURE;

/** 受击叠加脉冲只作用在这些关节上（下半身不叠，脚不滑）；游戏的登记表里有同一份 */
export const FIXTURE_HURT_JOINTS = ['spine', 'chest', 'upper_chest', 'neck', 'head', 'clavicle_l', 'clavicle_r', 'upperarm_l', 'upperarm_r'] as const;

export function buildFixtureClips(rig: HumanoidRig): Record<FixtureClipName, ClipData> {
  const out = {} as Record<FixtureClipName, ClipData>;
  for (const name of Object.keys(FIXTURE) as FixtureClipName[]) out[name] = FIXTURE[name](rig).build();
  return out;
}
