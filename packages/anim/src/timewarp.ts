// 按标记分段变速：时间轴归内核，片段只标出各段边界。
//
// 片段上的标记（都可缺省）：
//   windup_end   前摇结束（蓄势到位）
//   hit          判定时刻（兵器/手掌到达目标）
//   recover_end  后摇结束（之后到片段末尾是"回到待机"的尾巴，可以被下一个动作的淡入打断）
//   hold_start / hold_end  可循环的保持段（蓄力、引导）；两端姿势必须相同
//
// 内核给出：前摇 windup、判定段 active、后摇 recovery 三段时长，以及保持了多久 hold。
// 映射规则（分段线性，过锚点）：
//   内核 0                         ↔ 片段 0
//   内核 windup                    ↔ windup_end
//   内核 hitAt（缺省 windup+active/2）↔ hit
//   内核 windup+active+recovery    ↔ recover_end
//   之后按 1 倍速播到片段结尾。
// 保持段不占上面的时间：内核时间走到 hold_start 对应的时刻后，片段在
// [hold_start, hold_end) 里按原速循环，直到保持结束（hold 秒后），再从 hold_end 接着按锚点走。
// 蓄力片段的 windup 因此只对应"进入蓄力姿势"那一小段。

import type { ClipData } from '@dream/format';

export interface ActionTiming {
  /** 前摇时长（秒） */
  windup: number;
  /** 判定段时长（秒） */
  active: number;
  /** 后摇时长（秒） */
  recovery: number;
  /** 判定时刻（自动作开始的秒数，不含保持段）。缺省 windup + active / 2 */
  hitAt?: number;
  /** 保持段的总时长（秒）。还在保持、不知道何时结束时不传 */
  hold?: number;
}

/** 片段里第一个叫 name 的标记的时间；没有返回 undefined */
export function markerTime(clip: ClipData, name: string): number | undefined {
  for (const m of clip.markers) if (m.name === name) return m.time;
  return undefined;
}

interface Anchor {
  /** 内核时间（不含保持段） */
  k: number;
  /** 片段时间（保持段已折叠掉） */
  c: number;
}

interface WarpPlan {
  anchors: Anchor[];
  holdStart: number;
  holdLength: number;
  hasHold: boolean;
}

function plan(clip: ClipData, timing: ActionTiming): WarpPlan {
  const hs = markerTime(clip, 'hold_start');
  const he = markerTime(clip, 'hold_end');
  const hasHold = hs !== undefined && he !== undefined && he > hs;
  const holdStart = hasHold ? hs : 0;
  const holdLength = hasHold ? he - hs : 0;
  const collapse = (c: number): number => {
    if (!hasHold || c <= holdStart) return c;
    if (c >= holdStart + holdLength) return c - holdLength;
    return holdStart;
  };
  const windup = Math.max(0, timing.windup);
  const active = Math.max(0, timing.active);
  const recovery = Math.max(0, timing.recovery);
  const hitAt = Math.min(windup + active, Math.max(windup, timing.hitAt ?? windup + active / 2));
  const anchors: Anchor[] = [{ k: 0, c: 0 }];
  const push = (name: string, k: number): void => {
    const m = markerTime(clip, name);
    if (m === undefined) return;
    const c = collapse(m);
    const last = anchors[anchors.length - 1]!;
    // 片段时间必须严格递增，内核时间不能倒退；不满足的标记忽略
    if (c <= last.c + 1e-6 || k < last.k) return;
    anchors.push({ k, c });
  };
  push('windup_end', windup);
  push('hit', hitAt);
  push('recover_end', windup + active + recovery);
  return { anchors, holdStart, holdLength, hasHold };
}

function forward(anchors: Anchor[], k: number): number {
  let i = anchors.length - 1;
  while (i > 0 && anchors[i]!.k > k) i--;
  const a = anchors[i]!;
  const b = anchors[i + 1];
  if (!b) return a.c + (k - a.k);
  return a.c + ((k - a.k) / (b.k - a.k)) * (b.c - a.c);
}

function inverse(anchors: Anchor[], c: number): number {
  let i = anchors.length - 1;
  while (i > 0 && anchors[i]!.c > c) i--;
  const a = anchors[i]!;
  const b = anchors[i + 1];
  if (!b) return a.k + (c - a.c);
  return a.k + ((c - a.c) / (b.c - a.c)) * (b.k - a.k);
}

/**
 * 内核时间（自动作开始的秒数）→ 片段时间。结果夹在 [0, clip.duration]。
 * 没有任何标记的片段原样返回（1 倍速）。
 */
export function warpActionTime(clip: ClipData, timing: ActionTiming, kernelTime: number): number {
  const p = plan(clip, timing);
  const t = Math.max(0, kernelTime);
  let c: number;
  if (!p.hasHold) {
    c = forward(p.anchors, t);
  } else {
    const kHold = inverse(p.anchors, p.holdStart);
    if (t <= kHold) {
      c = forward(p.anchors, t);
    } else if (timing.hold === undefined || t < kHold + timing.hold) {
      c = p.holdStart + ((t - kHold) % p.holdLength);
    } else {
      c = forward(p.anchors, t - Math.max(0, timing.hold)) + p.holdLength;
    }
  }
  return c < 0 ? 0 : c > clip.duration ? clip.duration : c;
}

/**
 * 按给定时长播完整个片段需要多少内核时间（含保持段）。
 * 还在保持（hold 未给）时返回 Infinity。
 */
export function warpedDuration(clip: ClipData, timing: ActionTiming): number {
  const p = plan(clip, timing);
  if (p.hasHold && timing.hold === undefined) return Infinity;
  const base = inverse(p.anchors, clip.duration - p.holdLength);
  return base + (p.hasHold ? Math.max(0, timing.hold ?? 0) : 0);
}

/**
 * 通用版：给出若干（标记名 → 目标时刻）锚点，分段线性映射；最后一个锚点之后 1 倍速。
 * 不处理保持段。用于内核的时间轴不是"前摇/判定/后摇"三段式的场合。
 */
export function warpByMarkers(clip: ClipData, targets: Record<string, number>, time: number): number {
  const anchors: Anchor[] = [{ k: 0, c: 0 }];
  const entries = Object.entries(targets)
    .map(([name, k]) => ({ k, c: markerTime(clip, name) }))
    .filter((e): e is { k: number; c: number } => e.c !== undefined)
    .sort((a, b) => a.c - b.c);
  for (const e of entries) {
    const last = anchors[anchors.length - 1]!;
    if (e.c <= last.c + 1e-6 || e.k < last.k) continue;
    anchors.push(e);
  }
  const c = forward(anchors, Math.max(0, time));
  return c < 0 ? 0 : c > clip.duration ? clip.duration : c;
}
