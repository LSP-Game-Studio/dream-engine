// 导入的片段落盘：.wxm（同 .cache/cc0/ual_retargeted.wxm：只有标准骨架和片段的 ModelData，陈列页、客户端的装载器能直接读）
// 或 .json（按关节名存轨道，给人看、给脚本改；带上提示词和种子）。
import { existsSync, readFileSync } from 'node:fs';
import type { ClipData, ModelData, SkeletonData } from '@dream/format';
import { decodeModel } from '@dream/format';
import { hostConfig } from '../host';
import { writeJson, writeModel } from '../paths';

export interface MotionMeta {
  /** 提示词 */
  text: string;
  seed: number;
  /** 源文件（NPZ 的文件名） */
  source: string;
  generator: string;
}

export interface ClipJson {
  /** 片段文件的标记：按游戏定（宿主配置的 clipKind，例如 tide-clip、wuxia-clip） */
  kind: string;
  version: 1;
  /** 轨道按这副骨架的关节名对上 */
  skeleton: string;
  meta?: MotionMeta;
  clip: {
    name: string;
    duration: number;
    loop: boolean;
    markers: { name: string; time: number }[];
    tracks: { joint: string; t?: { times: number[]; values: number[] }; r?: { times: number[]; values: number[] } }[];
  };
}

const round = (a: Float32Array, digits: number): number[] => Array.from(a, (v) => Number(v.toFixed(digits)));

/** kind 缺省取宿主配置的 clipKind（不传时才读配置） */
export function clipToJson(clip: ClipData, skeleton: SkeletonData, meta?: MotionMeta, kind: string = hostConfig().clipKind): ClipJson {
  return {
    kind,
    version: 1,
    skeleton: skeleton.name,
    ...(meta ? { meta } : {}),
    clip: {
      name: clip.name,
      duration: Number(clip.duration.toFixed(5)),
      loop: clip.loop,
      markers: clip.markers.map((m) => ({ name: m.name, time: Number(m.time.toFixed(4)) })),
      tracks: clip.tracks.map((t) => ({
        joint: skeleton.joints[t.joint]!.name,
        ...(t.t ? { t: { times: round(t.t.times, 5), values: round(t.t.values, 5) } } : {}),
        ...(t.r ? { r: { times: round(t.r.times, 5), values: round(t.r.values, 6) } } : {}),
      })),
    },
  };
}

export function clipFromJson(json: ClipJson, skeleton: SkeletonData, kind: string = hostConfig().clipKind): ClipData {
  if (json.kind !== kind) throw new Error(`不是片段文件（kind 不是 ${kind}）`);
  return {
    name: json.clip.name,
    duration: json.clip.duration,
    loop: json.clip.loop,
    markers: json.clip.markers.map((m) => ({ ...m })),
    tracks: json.clip.tracks.map((t) => {
      const joint = skeleton.joints.findIndex((j) => j.name === t.joint);
      if (joint < 0) throw new Error(`骨架 ${skeleton.name} 里没有关节 ${t.joint}`);
      return {
        joint,
        ...(t.t ? { t: { times: new Float32Array(t.t.times), values: new Float32Array(t.t.values) } } : {}),
        ...(t.r ? { r: { times: new Float32Array(t.r.times), values: new Float32Array(t.r.values) } } : {}),
      };
    }),
  };
}

/**
 * 写出片段。.wxm：append 时并进已有的文件（同名片段替换），否则新写一份只含骨架和这一个片段的模型。
 * 返回文件里现有的片段名。
 */
export function writeMotion(file: string, clip: ClipData, skeleton: SkeletonData, meta: MotionMeta, append = false): string[] {
  if (file.endsWith('.json')) {
    writeJson(file, clipToJson(clip, skeleton, meta));
    return [clip.name];
  }
  if (!file.endsWith('.wxm')) throw new Error(`输出要是 .json 或 .wxm（实际 ${file}）`);
  let clips: ClipData[] = [clip];
  if (append && existsSync(file)) {
    const old = decodeModel(new Uint8Array(readFileSync(file)));
    if (old.skeleton && old.skeleton.joints.map((j) => j.name).join() !== skeleton.joints.map((j) => j.name).join())
      throw new Error(`${file} 的骨架和标准骨架对不上，不能并进去`);
    clips = [...old.clips.filter((c) => c.name !== clip.name), clip];
  }
  const model: ModelData = { name: 'motion_drafts', source: 'generated', meshes: [], materials: [], textures: [], skeleton, clips };
  writeModel(file, model);
  return clips.map((c) => c.name);
}
