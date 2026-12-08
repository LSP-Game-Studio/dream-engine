// 把 CC0 动作库（Quaternius Universal Animation Library，glb）里的片段重定向到标准骨架。
// 用法（在 packages/anim 下）：
//   pnpm exec tsx scripts/cc0.ts [glb 路径] [--out <wxm 路径>] [--clips Sword_Attack,Roll,...]
// 缺省读 .cache/cc0/quaternius-ual/UAL1_Standard.glb，写 .cache/cc0/ual_retargeted.wxm
// （一个只含标准骨架和片段的 ModelData，陈列页可以用 /cache/cc0/ual_retargeted.wxm 取到）。
// 之后可用资产工具的 `strip <wxm 路径> --clip <片段名>` 画小样图检查（tools/assets）。
//
// 这里的 glb 读取只覆盖"骨架 + 动画"，不是通用加载器；网格由 tools/assets 负责。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeModel } from '@dream/format';
import type { ClipData, JointData, JointTracks, SkeletonData, Track } from '@dream/format';
import { buildHumanoid, resolveJointMap, retargetClip, unrealMap } from '../src/index';
import { hostRoot } from './root';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = hostRoot(here);

/** 默认搬这些：近战、受击、翻滚、死亡，以及对照用的待机和跑 */
const DEFAULT_CLIPS = [
  'Sword_Attack',
  'Sword_Idle',
  'Punch_Jab',
  'Punch_Cross',
  'Hit_Chest',
  'Hit_Head',
  'Roll',
  'Death01',
  'Idle_Loop',
  'Jog_Fwd_Loop',
  'Sprint_Loop',
  'Spell_Simple_Shoot',
];

interface GltfNode {
  name?: string;
  children?: number[];
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
}

interface GltfAccessor {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: 'SCALAR' | 'VEC3' | 'VEC4';
}

interface Gltf {
  nodes: GltfNode[];
  scenes: { nodes: number[] }[];
  scene?: number;
  accessors: GltfAccessor[];
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  animations: {
    name?: string;
    channels: { sampler: number; target: { node?: number; path: string } }[];
    samplers: { input: number; output: number; interpolation?: string }[];
  }[];
}

function readGlb(path: string): { gltf: Gltf; bin: Uint8Array } {
  const data = readFileSync(path);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error(`不是 glb 文件：${path}`);
  let offset = 12;
  let gltf: Gltf | undefined;
  let bin: Uint8Array | undefined;
  while (offset < data.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const chunk = data.subarray(offset + 8, offset + 8 + length);
    if (type === 0x4e4f534a) gltf = JSON.parse(new TextDecoder().decode(chunk)) as Gltf;
    else if (type === 0x004e4942) bin = chunk;
    offset += 8 + length;
  }
  if (!gltf || !bin) throw new Error('glb 缺少 JSON 或 BIN 块');
  return { gltf, bin };
}

function readFloats(gltf: Gltf, bin: Uint8Array, index: number): Float32Array {
  const acc = gltf.accessors[index]!;
  if (acc.componentType !== 5126) throw new Error('只支持浮点访问器');
  const bv = gltf.bufferViews[acc.bufferView]!;
  const width = acc.type === 'SCALAR' ? 1 : acc.type === 'VEC3' ? 3 : 4;
  const start = bin.byteOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Float32Array(acc.count * width);
  const view = new DataView(bin.buffer, start, acc.count * width * 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** 场景里的全部节点按"父在前"排成一副骨架 */
function readSkeleton(gltf: Gltf): { skeleton: SkeletonData; jointOfNode: Map<number, number> } {
  const joints: JointData[] = [];
  const jointOfNode = new Map<number, number>();
  const visit = (node: number, parent: number): void => {
    const n = gltf.nodes[node]!;
    const index = joints.length;
    jointOfNode.set(node, index);
    joints.push({
      name: n.name ?? `node_${node}`,
      parent,
      rest: { t: n.translation ?? [0, 0, 0], r: n.rotation ?? [0, 0, 0, 1], s: n.scale ?? [1, 1, 1] },
    });
    for (const c of n.children ?? []) visit(c, index);
  };
  for (const root of gltf.scenes[gltf.scene ?? 0]!.nodes) visit(root, -1);
  return {
    skeleton: { name: 'source', joints, inverseBind: new Float32Array(joints.length * 16), sockets: [] },
    jointOfNode,
  };
}

function readClip(gltf: Gltf, bin: Uint8Array, anim: Gltf['animations'][number], jointOfNode: Map<number, number>): ClipData {
  const byJoint = new Map<number, JointTracks>();
  let duration = 0;
  for (const ch of anim.channels) {
    if (ch.target.node === undefined) continue;
    const joint = jointOfNode.get(ch.target.node);
    if (joint === undefined) continue;
    const sampler = anim.samplers[ch.sampler]!;
    const times = readFloats(gltf, bin, sampler.input);
    let values = readFloats(gltf, bin, sampler.output);
    const width = ch.target.path === 'rotation' ? 4 : 3;
    if (sampler.interpolation === 'CUBICSPLINE') {
      // 每帧存了 入切线 / 值 / 出切线，只取值
      const only = new Float32Array(times.length * width);
      for (let i = 0; i < times.length; i++) {
        for (let c = 0; c < width; c++) only[i * width + c] = values[(i * 3 + 1) * width + c]!;
      }
      values = only;
    }
    if (times.length > 0) duration = Math.max(duration, times[times.length - 1]!);
    const track: Track = { times, values };
    let jt = byJoint.get(joint);
    if (!jt) {
      jt = { joint };
      byJoint.set(joint, jt);
    }
    if (ch.target.path === 'translation') jt.t = track;
    else if (ch.target.path === 'rotation') jt.r = track;
    else if (ch.target.path === 'scale') jt.s = track;
  }
  const name = anim.name ?? 'clip';
  return { name, duration, loop: /_Loop$/.test(name), tracks: [...byJoint.values()], markers: [] };
}

function main(): void {
  const argv = process.argv.slice(2);
  let input = join(repoRoot, '.cache', 'cc0', 'quaternius-ual', 'UAL1_Standard.glb');
  let output = join(repoRoot, '.cache', 'cc0', 'ual_retargeted.wxm');
  let wanted = DEFAULT_CLIPS;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--out') output = resolve(argv[++i]!);
    else if (a === '--clips') wanted = argv[++i]!.split(',');
    else input = resolve(a);
  }

  const { gltf, bin } = readGlb(input);
  const { skeleton: source, jointOfNode } = readSkeleton(gltf);
  const rig = buildHumanoid();
  const map = unrealMap();
  const resolved = resolveJointMap(source, rig.skeleton, map);
  const mapped = rig.skeleton.joints.filter((_, i) => resolved[i]! >= 0).map((j) => j.name);
  console.log(`源骨架 ${source.joints.length} 个节点；映射上 ${mapped.length} 个标准关节：${mapped.join(' ')}`);

  const clips: ClipData[] = [];
  for (const name of wanted) {
    const anim = gltf.animations.find((a) => a.name === name);
    if (!anim) {
      console.warn(`没有这个片段：${name}`);
      continue;
    }
    const src = readClip(gltf, bin, anim, jointOfNode);
    // 库里是 30 帧/秒的密集关键帧；按 60 帧/秒重采样，快动作不丢
    const out = retargetClip(source, src, rig.skeleton, { map, fps: 60, name: `ual_${name.toLowerCase()}` });
    clips.push(out);
    console.log(`${name.padEnd(22)} ${src.duration.toFixed(2)}s  ${src.tracks.length} 轨 → ${out.name}`);
  }

  mkdirSync(dirname(output), { recursive: true });
  const bytes = encodeModel({
    name: 'ual_retargeted',
    source: 'licensed',
    meshes: [],
    materials: [],
    textures: [],
    skeleton: rig.skeleton,
    clips,
  });
  writeFileSync(output, bytes);
  console.log(`写出 ${output}（${(bytes.byteLength / 1024).toFixed(0)} KB，${clips.length} 个片段）`);
}

main();
