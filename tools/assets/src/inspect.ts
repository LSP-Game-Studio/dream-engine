// .wxm 的摘要：给人看的文本，和给 manifest 用的结构化数据。
import type { ModelData, Vec3 } from '@dream/format';
import { transformRatio } from './reorder';
import { textureSize } from './textures';

export interface ModelSummary {
  name: string;
  source: string;
  tris: number;
  verts: number;
  joints: number;
  /** 包围盒高度（米）：max.y − min.y */
  height: number;
  bounds: { min: Vec3; max: Vec3 };
  /** transformRatio：顶点变换比（reorder.ts；排过的在 1.3 以下） */
  meshes: { name: string; tris: number; verts: number; submeshes: number; attributes: string[]; transformRatio: number }[];
  materials: { name: string; alphaMode: string; doubleSided: boolean; outline: boolean; unlit: boolean; texture: number | null; normal: number | null; orm: number | null; baseColor: number[] }[];
  textures: { name: string; mimeType: string; width: number; height: number; bytes: number }[];
  clips: { name: string; duration: number; loop: boolean; tracks: number; keys: number; markers: { name: string; time: number }[] }[];
  sockets: { name: string; joint: string }[];
  jointNames: string[];
}

const r4 = (v: number): number => Math.round(v * 10000) / 10000;

export async function summarize(model: ModelData): Promise<ModelSummary> {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const m of model.meshes) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, m.bounds.min[k]!);
      max[k] = Math.max(max[k]!, m.bounds.max[k]!);
    }
  }
  const textures = await Promise.all(
    model.textures.map(async (t) => ({ name: t.name, mimeType: t.mimeType, ...(await textureSize(t.bytes)), bytes: t.bytes.byteLength })),
  );
  return {
    name: model.name,
    source: model.source,
    tris: model.meshes.reduce((n, m) => n + m.indices.length / 3, 0),
    verts: model.meshes.reduce((n, m) => n + m.positions.length / 3, 0),
    joints: model.skeleton?.joints.length ?? 0,
    height: r4(max[1] - min[1]),
    bounds: { min: min.map(r4) as Vec3, max: max.map(r4) as Vec3 },
    meshes: model.meshes.map((m) => ({
      name: m.name,
      tris: m.indices.length / 3,
      verts: m.positions.length / 3,
      submeshes: m.submeshes.length,
      attributes: ['positions', 'normals', ...(['uvs', 'colors', 'outlineNormals', 'ao', 'joints', 'weights'] as const).filter((k) => m[k] !== undefined)],
      transformRatio: Math.round(transformRatio(m.indices) * 100) / 100,
    })),
    materials: model.materials.map((m) => ({
      name: m.name,
      alphaMode: m.alphaMode === 'mask' ? `mask(${m.alphaCutoff ?? 0.5})` : 'opaque',
      doubleSided: m.doubleSided,
      outline: m.outline,
      unlit: m.unlit === true,
      texture: m.texture ?? null,
      normal: m.normalTexture ?? null,
      orm: m.ormTexture ?? null,
      baseColor: m.baseColor.map(r4),
    })),
    textures,
    clips: model.clips.map((c) => ({
      name: c.name,
      duration: r4(c.duration),
      loop: c.loop,
      tracks: c.tracks.length,
      keys: c.tracks.reduce((n, t) => n + (t.t?.times.length ?? 0) + (t.r?.times.length ?? 0) + (t.s?.times.length ?? 0), 0),
      markers: c.markers.map((m) => ({ name: m.name, time: r4(m.time) })),
    })),
    sockets: (model.skeleton?.sockets ?? []).map((s) => ({ name: s.name, joint: model.skeleton!.joints[s.joint]?.name ?? `#${s.joint}` })),
    jointNames: model.skeleton?.joints.map((j) => j.name) ?? [],
  };
}

export function formatSummary(s: ModelSummary, fileBytes?: number): string {
  const lines: string[] = [];
  const v = (a: number[]): string => a.map((x) => x.toFixed(3)).join(', ');
  lines.push(`${s.name}  [${s.source}]${fileBytes !== undefined ? `  ${(fileBytes / 1024).toFixed(1)} KB` : ''}`);
  lines.push(`  三角形 ${s.tris}  顶点 ${s.verts}  关节 ${s.joints}  高 ${s.height.toFixed(3)} m`);
  lines.push(`  包围盒 min (${v(s.bounds.min)})  max (${v(s.bounds.max)})`);
  for (const m of s.meshes) lines.push(`  网格 ${m.name}: ${m.tris} 三角形, ${m.verts} 顶点, ${m.submeshes} 个 submesh, 属性 ${m.attributes.join('/')}, 顶点变换比 ${m.transformRatio.toFixed(2)}`);
  s.materials.forEach((m, i) => lines.push(`  材质 #${i} ${m.name}: ${m.alphaMode}${m.doubleSided ? ' 双面' : ''}${m.outline ? ' 描边' : ''}${m.unlit ? ' 无光照' : ''} 底色 (${v(m.baseColor)}) 贴图 ${m.texture ?? '无'}${m.normal !== null ? ` 法线 ${m.normal}` : ''}${m.orm !== null ? ` 遮蔽粗糙金属 ${m.orm}` : ''}`));
  s.textures.forEach((t, i) => lines.push(`  贴图 #${i} ${t.name}: ${t.width}×${t.height} ${t.mimeType} ${(t.bytes / 1024).toFixed(1)} KB`));
  if (s.sockets.length) lines.push(`  挂点 ${s.sockets.map((k) => `${k.name}→${k.joint}`).join(', ')}`);
  if (s.clips.length) {
    lines.push(`  片段 ${s.clips.length} 个:`);
    for (const c of s.clips) {
      const marks = c.markers.length ? `  标记 ${c.markers.map((m) => `${m.name}@${m.time.toFixed(2)}`).join(' ')}` : '';
      lines.push(`    ${c.name.padEnd(12)} ${c.duration.toFixed(3)} s ${c.loop ? '循环' : '单次'}  ${c.tracks} 轨 ${c.keys} 帧${marks}`);
    }
  }
  return lines.join('\n');
}
