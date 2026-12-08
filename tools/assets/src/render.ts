// 用软件光栅化器给 ModelData 出自检图：单格渲染、接触表。
import type { ClipData, ModelData, Transform, Vec3 } from '@dream/format';
import { computeBounds } from './convert';
import { transformPoint } from './math';
import { sampleLocalPose, skinModel, skinModelWithPose, worldMatrices } from './pose';
import { decodeModelTextures, drawMesh, fitCamera, Surface, writeSheet, type Camera, type DecodedTexture, type DrawOptions, type OverlayLine, type SheetCell } from './raster';

export interface ViewSpec {
  /** 片段名；缺省或找不到时用静止姿势 */
  clip?: string;
  /** 片段内的时间：0..1 的比例 */
  frac?: number;
  yaw: number;
  pitch: number;
  ortho?: boolean;
  label?: string;
  draw?: DrawOptions;
  /** 直接给局部姿势（优先于 clip） */
  pose?: Transform[];
  /** 画骨架连线 */
  skeleton?: boolean;
  /** 固定取景用的包围盒（多格之间保持同一比例）；缺省按当前姿势自动取景 */
  frame?: { min: Vec3; max: Vec3 };
  camera?: Camera;
}

export interface Renderable {
  model: ModelData;
  textures: DecodedTexture[];
}

export async function prepare(model: ModelData): Promise<Renderable> {
  return { model, textures: await decodeModelTextures(model) };
}

/** 某个姿势下的骨架连线 */
export function skeletonLines(model: ModelData, clip: ClipData | undefined, time: number, pose?: Transform[]): OverlayLine[] {
  const sk = model.skeleton;
  if (!sk) return [];
  const world = worldMatrices(sk, pose ?? sampleLocalPose(sk, clip, time));
  const lines: OverlayLine[] = [];
  sk.joints.forEach((j, i) => {
    const p = transformPoint(world[i]!, [0, 0, 0]);
    const a = j.parent >= 0 ? transformPoint(world[j.parent]!, [0, 0, 0]) : p;
    lines.push({ a, b: p, color: [1, 0.85, 0.1], dot: 2 });
  });
  return lines;
}

export function renderView(r: Renderable, view: ViewSpec, width: number, height: number, ss = 2): Uint8Array {
  return renderViewWithMask(r, view, width, height, ss).rgb;
}

/** 同 renderView，另外返回覆盖图（比较剪影用） */
export function renderViewWithMask(r: Renderable, view: ViewSpec, width: number, height: number, ss = 2): { rgb: Uint8Array; mask: Uint8Array } {
  const { model } = r;
  const clip = view.clip ? model.clips.find((c) => c.name === view.clip) : undefined;
  const time = clip ? clip.duration * (view.frac ?? 0) : 0;
  const posed = view.pose ? skinModelWithPose(model, view.pose) : skinModel(model, clip, time);
  let frame = view.frame;
  if (!frame) {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of posed) {
      const b = computeBounds(p.positions);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, b.min[k]!);
        max[k] = Math.max(max[k]!, b.max[k]!);
      }
    }
    frame = { min, max };
  }
  const cam = view.camera ?? fitCamera(frame, view.yaw, view.pitch, width / height, { ortho: view.ortho });
  const surface = new Surface(width, height, ss);
  const overlay = view.skeleton ? skeletonLines(model, clip, time, view.pose) : undefined;
  model.meshes.forEach((mesh, i) => {
    const last = i === model.meshes.length - 1;
    const lines = last ? [...(view.draw?.overlay ?? []), ...(overlay ?? [])] : [];
    drawMesh(surface, cam, { mesh, positions: posed[i]!.positions, normals: posed[i]!.normals, materials: model.materials, textures: r.textures }, { ...view.draw, overlay: lines });
  });
  return { rgb: surface.resolve(), mask: surface.coverage() };
}

export async function renderSheet(file: string, r: Renderable, views: ViewSpec[], cellW: number, cellH: number, columns: number, footer?: string): Promise<void> {
  const cells: SheetCell[] = views.map((v) => {
    const cell: SheetCell = { rgb: renderView(r, v, cellW, cellH) };
    const label = v.label ?? (v.clip ? `${v.clip} @${Math.round((v.frac ?? 0) * 100)}%` : undefined);
    if (label) cell.label = label;
    return cell;
  });
  await writeSheet(file, cells, cellW, cellH, columns, footer);
}
