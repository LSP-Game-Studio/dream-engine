// 动作初稿的分镜：把片段放到一个生成的角色身上，等间隔取若干格，四行——正面、右侧面、俯角 55°（游戏镜头）、
// 右侧面 + 骨架对照（黄 = 目标骨架，青 = 源 SMPL-H 骨架按腿长缩放后摆在目标的髋上：两副骨架贴得越紧，重定向越忠实）。
// 全部格子用同一个取景（整段动作的包围盒），所以位移、下蹲、跳起都看得出来；地面画成 y = 0 的方框。
import type { ClipData, ModelData, Vec3 } from '@dream/format';
import { transformPoint } from '../math';
import type { Camera, OverlayLine } from '../raster';
import { prepare, renderSheet, type ViewSpec } from '../render';
import { sampleLocalPose, worldMatrices } from '../pose';
import { sourceSkeletonLines, type HyMotion } from './hymotion';

export interface MotionSheetOptions {
  /** 每行几格（等间隔，含首尾），缺省 8 */
  frames?: number;
  footer?: string;
  /** 源动作：给了才画骨架对照那一行的青色骨架 */
  motion?: HyMotion;
  cellW?: number;
  cellH?: number;
}

const GROUND: [number, number, number] = [0.45, 0.62, 0.45];
const SOURCE: [number, number, number] = [0.2, 0.9, 1];
const TARGET: [number, number, number] = [1, 0.85, 0.1];

export async function writeMotionSheet(file: string, character: ModelData, clip: ClipData, options: MotionSheetOptions = {}): Promise<void> {
  const frames = Math.max(2, options.frames ?? 8);
  const model: ModelData = { ...character, clips: [clip] };
  const r = await prepare(model);
  const times = Array.from({ length: frames }, (_, i) => (clip.duration * i) / (frames - 1));

  // 取景：整段里身体关节（不含弹簧链）的包围盒，外扩一圈，连同地面。按关节而不是按顶点取，
  // 是为了不让长兵器把人挤成一小点（兵器出画就出画）
  const sk = character.skeleton!;
  const body = sk.joints.map((j, i) => (/^(hair|skirt|sash|sleeve)_/.test(j.name) || j.parent < 0 ? -1 : i)).filter((i) => i >= 0);
  const min: Vec3 = [Infinity, 0, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const t of times) {
    const world = worldMatrices(sk, sampleLocalPose(sk, clip, t));
    for (const i of body) {
      const p = transformPoint(world[i]!, [0, 0, 0]);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, p[k]!);
        max[k] = Math.max(max[k]!, p[k]!);
      }
    }
  }
  min[1] = 0;
  max[1] += 0.25;
  const pad = 0.2;
  const g0: Vec3 = [min[0] - pad, 0, min[2] - pad], g1: Vec3 = [max[0] + pad, 0, max[2] + pad];
  const ground: OverlayLine[] = [
    { a: [g0[0], 0, g0[2]], b: [g1[0], 0, g0[2]], color: GROUND },
    { a: [g1[0], 0, g0[2]], b: [g1[0], 0, g1[2]], color: GROUND },
    { a: [g1[0], 0, g1[2]], b: [g0[0], 0, g1[2]], color: GROUND },
    { a: [g0[0], 0, g1[2]], b: [g0[0], 0, g0[2]], color: GROUND },
  ];
  const frame = { min: [g0[0], 0, g0[2]] as Vec3, max: [g1[0], max[1], g1[2]] as Vec3 };

  const label = (t: number, row: string): string => {
    const step = clip.duration / (frames - 1);
    const marks = clip.markers.filter((m) => m.time >= t - step / 2 - 1e-6 && m.time < t + step / 2 - 1e-6).map((m) => m.name);
    return `${row} ${t.toFixed(2)}s${marks.length ? ' ' + marks.join(' ') : ''}`;
  };
  const views: ViewSpec[] = [];
  const rows: { name: string; yaw: number; pitch: number; compare?: boolean }[] = [
    { name: '正面', yaw: 0, pitch: 6 },
    { name: '右侧', yaw: -90, pitch: 6 },
    { name: '俯55°', yaw: 35, pitch: 55 },
    { name: '对照', yaw: -90, pitch: 6, compare: true },
  ];
  for (const row of rows) {
    for (const t of times) {
      const overlay = [...ground];
      if (row.compare) {
        // 目标骨架只画身体（弹簧链的线会把腿糊住）
        const world = worldMatrices(sk, sampleLocalPose(sk, clip, t));
        for (const i of body) {
          const parent = sk.joints[i]!.parent;
          if (!body.includes(parent)) continue;
          overlay.push({ a: transformPoint(world[parent]!, [0, 0, 0]), b: transformPoint(world[i]!, [0, 0, 0]), color: TARGET, dot: 1 });
        }
        if (options.motion) for (const l of sourceSkeletonLines(options.motion, sk, clip, t)) overlay.push({ ...l, color: SOURCE, dot: 1 });
      }
      views.push({
        yaw: row.yaw,
        pitch: row.pitch,
        clip: clip.name,
        frac: clip.duration > 0 ? t / clip.duration : 0,
        label: label(t, row.name),
        camera: orthoCamera(frame, row.yaw, row.pitch, (options.cellW ?? 240) / (options.cellH ?? 300)),
        draw: { overlay, ...(row.compare ? { clay: true } : {}) },
      });
    }
  }
  await renderSheet(file, r, views, options.cellW ?? 240, options.cellH ?? 300, frames, options.footer);
}

/** 正交相机：按这个视角下包围盒八个角的投影取景（比 fitCamera 的通用估计紧，人在格子里大一些） */
function orthoCamera(box: { min: Vec3; max: Vec3 }, yawDeg: number, pitchDeg: number, aspect: number, margin = 1.06): Camera {
  const yaw = (yawDeg * Math.PI) / 180, pitch = (pitchDeg * Math.PI) / 180;
  // 同 raster.ts 的 makeProjector：dir 是相机相对目标的方向，right = fwd × up，up = right × fwd
  const dir: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const right: Vec3 = [dir[2], 0, -dir[0]];
  const rl = Math.hypot(right[0], right[2]) || 1;
  right[0] /= rl;
  right[2] /= rl;
  const up: Vec3 = [right[2] * dir[1], right[0] * dir[2] - right[2] * dir[0], -right[0] * dir[1]];
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < 8; i++) {
    const p: Vec3 = [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]];
    const cx = p[0] * right[0] + p[2] * right[2];
    const cy = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
    x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
  }
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  const target: Vec3 = [right[0] * mx + up[0] * my, up[1] * my, right[2] * mx + up[2] * my];
  return { yaw: yawDeg, pitch: pitchDeg, target, halfHeight: Math.max((y1 - y0) / 2, (x1 - x0) / 2 / aspect) * margin };
}
