// 给攻击片段估算分段标记。占位包没有任何判定数据，只能从动作本身猜：
// 采样全身关节的世界速度，把"末端最快的那一下"当作判定时刻。
//  - 'hit'：第一次显著的速度峰（多段攻击后续的峰记为 'hit_2'、'hit_3'…，属于纯表现标记）
//  - 'windup_end'：第一击之前，速度最后一次低于峰值 35% 的时刻（挥击开始加速）
//  - 'recover_end'：最后一击之后，速度最后一次高于 min(峰值 15%, 0.8 米/秒) 的时刻（之后基本是收势的静止帧）
// 动作几乎不动时退回固定比例 0.30 / 0.45 / 0.85。
import type { ClipData, ClipMarker, SkeletonData } from '@dream/format';
import { sampleLocalPose, worldMatrices } from './pose';

export interface SpeedProfile {
  /** 采样时刻 */
  times: number[];
  /** 每个时刻"最快的 3 个关节"的平均速度（米/秒），已做 3 点平滑 */
  speed: number[];
}

export function speedProfile(clip: ClipData, skeleton: SkeletonData, rate = 60): SpeedProfile {
  const steps = Math.max(2, Math.round(clip.duration * rate));
  const dt = clip.duration / steps;
  const n = skeleton.joints.length;
  let prev: Float64Array | undefined;
  const raw: number[] = [];
  const times: number[] = [];
  // 采样时不走循环取模，末帧要取到 duration 本身
  const flat: ClipData = { ...clip, loop: false };
  for (let s = 0; s <= steps; s++) {
    const world = worldMatrices(skeleton, sampleLocalPose(skeleton, flat, s * dt));
    const pos = new Float64Array(n * 3);
    for (let j = 0; j < n; j++) {
      pos[j * 3] = world[j]![12]!;
      pos[j * 3 + 1] = world[j]![13]!;
      pos[j * 3 + 2] = world[j]![14]!;
    }
    if (prev) {
      const speeds: number[] = [];
      for (let j = 0; j < n; j++) speeds.push(Math.hypot(pos[j * 3]! - prev[j * 3]!, pos[j * 3 + 1]! - prev[j * 3 + 1]!, pos[j * 3 + 2]! - prev[j * 3 + 2]!) / dt);
      speeds.sort((a, b) => b - a);
      const top = speeds.slice(0, 3);
      raw.push(top.reduce((a, b) => a + b, 0) / top.length);
      times.push((s - 0.5) * dt);
    }
    prev = pos;
  }
  const speed = raw.map((v, i) => (raw[Math.max(0, i - 1)]! + v + raw[Math.min(raw.length - 1, i + 1)]!) / 3);
  return { times, speed };
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

export function attackMarkers(clip: ClipData, skeleton: SkeletonData): ClipMarker[] {
  const d = clip.duration;
  const fallback: ClipMarker[] = [
    { name: 'windup_end', time: Math.min(d, round3(d * 0.3)) },
    { name: 'hit', time: Math.min(d, round3(d * 0.45)) },
    { name: 'recover_end', time: Math.min(d, round3(d * 0.85)) },
  ];
  if (d <= 0) return fallback;
  const { times, speed } = speedProfile(clip, skeleton);
  const peak = Math.max(...speed);
  if (!(peak > 0.5)) return fallback; // 末端最快也不到 0.5 米/秒：不像攻击

  // 显著的局部峰：不低于全局峰的 65%，彼此至少隔 0.3 秒（同一挥里的抖动并掉）
  const peaks: number[] = [];
  for (let i = 0; i < speed.length; i++) {
    const v = speed[i]!;
    if (v < peak * 0.65) continue;
    if (v < (speed[i - 1] ?? -1) || v < (speed[i + 1] ?? -1)) continue;
    const last = peaks[peaks.length - 1];
    if (last !== undefined && times[i]! - times[last]! < 0.3) {
      if (v > speed[last]!) peaks[peaks.length - 1] = i;
    } else peaks.push(i);
  }
  if (peaks.length === 0) return fallback;
  const first = peaks[0]!, lastPeak = peaks[peaks.length - 1]!;

  let w = first;
  while (w > 0 && speed[w]! >= peak * 0.35) w--;
  let r = speed.length - 1;
  // 收势阈值：峰值的 15%，但不超过 0.8 米/秒（跳劈这种峰值特别高的动作，15% 还是很快，不能算收完了）
  const settle = Math.min(peak * 0.15, 0.8);
  while (r > lastPeak && speed[r]! < settle) r--;

  const frame = 1 / 30;
  const hit = Math.min(d, Math.max(frame, times[first]!));
  const windup = Math.min(hit - frame / 2, Math.max(0, times[w]!));
  let recover = Math.min(d, Math.max(times[lastPeak]! + frame, times[Math.min(speed.length - 1, r + 1)]!));
  if (recover > d * 0.97) recover = d;

  const out: ClipMarker[] = [
    { name: 'windup_end', time: Math.min(d, round3(Math.max(0, windup))) },
    { name: 'hit', time: Math.min(d, round3(hit)) },
  ];
  peaks.slice(1).forEach((p, i) => out.push({ name: `hit_${i + 2}`, time: Math.min(d, round3(times[p]!)) }));
  out.push({ name: 'recover_end', time: Math.min(d, round3(recover)) });
  return out;
}
