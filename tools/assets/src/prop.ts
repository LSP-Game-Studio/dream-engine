// 静态道具（场景摆件、兵器、建筑——不带骨架的生成模型）的后处理：GLB 转成 ModelData 之后，按预算收拾成进游戏的样子。
//
// 为什么要（2026-12 在 Pixel 9a 上量的，数字在 README 的"静态道具"一节）：
//   图生模型的产出是"形状全做在几何里"的网格——一只 1.9 米的石灯笼一万六千个三角形、0.9 米的石头六千个，配 2048 的贴图。
//   同一只灯笼减到两千五百个三角形，贴着看轮廓和窗框都在；一个场景的道具整体减到五分之一，手机显卡的帧时间少四成。
//
// 这里做四件事，都不挪动 UV（贴图不用重烘）：
//   1. reduceStatic  减面到目标三角形数：先按接缝减，卡住再跨接缝折叠并把角挑回原来的 UV 岛（同角色的 LOD，见 lod.ts 的 reduce）；
//                    减完包围盒缩了（细的东西减没了）就加面重减。着色法线按位置焊起来重算（生成模型接缝两侧的法线是劈开的）。
//                    减掉的细节靠法线贴图补：生成器照高模烘的那张留着（UV 没动，还对得上），两千五百个三角形带着它比一万六千个不带的细节多。
//   2. （重排不在这里：写文件时 writeModel 统一做，见 reorder.ts）
//   3. fitTextures   贴图按角色定尺寸（底色一个上限、遮蔽粗糙金属一个更小的上限）；底色在最终分辨率上做岛外扩边
//                    （减面之后接缝边切进岛外一点点，低的 mip 级也会从岛外渗色）；
//                    遮蔽粗糙金属贴图三个通道在岛内都近似常数时不带贴图，换成材质上的粗糙度、金属度两个数。
//   4. processProp   贴图、减面按顺序做完，给一份报告。
//
// 约定：只处理 model.meshes[0]（convertDocument 把图元并成一个网格）；带骨架的模型不走这里（角色用 char-rig / char-lod）。
//   扩边量岛用的是减面之前的 UV 三角形（岛的原样）。确定的：同样的输入出同样的字节。
import type { MaterialData, MeshData, ModelData, SubMesh, TextureData, Vec3 } from '@dream/format';
import sharp from 'sharp';
import { computeBounds, computeSmoothNormals } from './convert';
import { dilateRgba, islandMask } from './dilate';
import { appendVertices, extentOf, reduce, survives } from './lod';
import type { NewVerts } from './lod';
import { computeOutlineNormals } from './outline';
import { compactMesh } from './simplify';

export interface ReduceReport {
  before: number;
  after: number;
  /** 顶点数（减面之后） */
  vertices: number;
  /** 跨接缝折叠过（接缝处的贴图会抹一点） */
  permissive: boolean;
  /** 包围盒缩了、加面重减过 */
  retried: boolean;
  extent: { before: Vec3; after: Vec3 };
}

export interface ReduceOptions {
  /** 法线、UV、顶点色参与误差度量的权重（缺省 0.5 / 1 / 0） */
  normalWeight?: number;
  uvWeight?: number;
  colorWeight?: number;
  /** 着色法线：'smooth'（缺省）按减面后的几何、跨接缝焊接后重算；'keep' 留原顶点的 */
  normals?: 'smooth' | 'keep';
}

function concat(parts: Uint32Array[]): Uint32Array {
  const out = new Uint32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * 静态网格减到 target 个三角形（已经不多于 target 时只重算法线）。多个 submesh 各自按比例减、彼此的边界锁住。
 * 减完整体的包围盒缩过一成（见 lod.ts 的 survives）就把目标乘 1.6 重减，直到不缩或者回到原样
 */
export async function reduceStatic(mesh: MeshData, target: number, o: ReduceOptions = {}): Promise<{ mesh: MeshData; report: ReduceReport }> {
  const total = mesh.indices.length / 3;
  const before = extentOf(mesh.positions, mesh.indices);
  const many = mesh.submeshes.length > 1;
  let goal = Math.max(4, Math.min(total, Math.round(target)));
  let retried = false;
  let permissive = false;
  let parts: Uint32Array[] = [];
  let extra: NewVerts = { base: mesh.positions.length / 3, src: [], uv: [] };
  for (;;) {
    parts = [];
    permissive = false;
    extra = { base: mesh.positions.length / 3, src: [], uv: [] };
    for (const sm of mesh.submeshes) {
      const src = mesh.indices.subarray(sm.start, sm.start + sm.count);
      const share = Math.max(4, goal * (sm.count / 3 / total));
      if (src.length / 3 <= share) {
        parts.push(src);
        continue;
      }
      const r = await reduce(mesh, src, { targetTriangles: share, normalWeight: o.normalWeight ?? 0.5, uvWeight: o.uvWeight ?? 1, colorWeight: o.colorWeight ?? 0, ...(many ? { flags: ['LockBorder'] } : {}) }, mesh.uvs ? extra : null);
      parts.push(r.indices);
      permissive ||= r.permissive;
    }
    const after = extentOf(mesh.positions, concat(parts));
    if (survives(before, after) || goal >= total) break;
    goal = Math.min(total, Math.ceil(goal * 1.6));
    retried = true;
  }
  const submeshes: SubMesh[] = [];
  let offset = 0;
  mesh.submeshes.forEach((sm, i) => {
    submeshes.push({ start: offset, count: parts[i]!.length, material: sm.material });
    offset += parts[i]!.length;
  });
  const indices = concat(parts);
  const out = compactMesh(appendVertices(mesh, extra), indices, submeshes);
  out.name = mesh.name;
  if ((o.normals ?? 'smooth') === 'smooth') out.normals = computeOutlineNormals(out.positions, out.indices, undefined, computeSmoothNormals(out.positions, out.indices));
  out.outlineNormals = computeOutlineNormals(out.positions, out.indices, undefined, out.normals);
  out.bounds = computeBounds(out.positions);
  return { mesh: out, report: { before: total, after: indices.length / 3, vertices: out.positions.length / 3, permissive, retried, extent: { before, after: extentOf(out.positions, out.indices) } } };
}

export interface TextureBudget {
  /** 底色贴图最长边的上限，缺省 1024 */
  maxTexture?: number;
  /** 法线贴图最长边的上限，缺省 maxTexture 的一半（一米多的摆件上 512 和 1024 的法线贴图在游戏的镜头下分不出来，体积差三倍） */
  normalMaxTexture?: number;
  /** 遮蔽粗糙金属贴图最长边的上限，缺省 maxTexture 的一半 */
  ormMaxTexture?: number;
  /** 岛外扩边的像素数（在最终分辨率上），缺省 8；0 = 不扩 */
  pad?: number;
  /** 遮蔽粗糙金属贴图各通道在岛内的标准差都不超过这个数（0–255）就换成材质上的数，缺省 6；0 = 不换 */
  flatten?: number;
  /** webp 的有损质量，缺省 90 */
  quality?: number;
}

export interface TextureReport {
  role: 'color' | 'normal' | 'orm';
  material: string;
  /** 处理前后的边长和字节数；flattened = 贴图拿掉了，换成了材质上的数 */
  from: [number, number];
  to: [number, number];
  bytesBefore: number;
  bytesAfter: number;
  flattened?: { roughness: number; metallic: number; occlusion: number };
}

function potFloor(n: number, cap: number): number {
  let p = 1;
  while (p * 2 <= n && p * 2 <= cap) p *= 2;
  return p;
}

/** 岛内各通道的平均和标准差（RGBA 像素，mask 1 = 岛内；岛是空的就按全图） */
export function channelStats(data: Uint8Array, mask: Uint8Array | null): { mean: [number, number, number]; std: [number, number, number] } {
  const sum = [0, 0, 0];
  const sq = [0, 0, 0];
  let n = 0;
  const count = data.length / 4;
  const any = mask !== null && mask.some((m) => m !== 0);
  for (let i = 0; i < count; i++) {
    if (any && !mask![i]) continue;
    for (let c = 0; c < 3; c++) {
      const v = data[i * 4 + c]!;
      sum[c] = sum[c]! + v;
      sq[c] = sq[c]! + v * v;
    }
    n++;
  }
  if (n === 0) return { mean: [0, 0, 0], std: [0, 0, 0] };
  const mean = sum.map((s) => s / n) as [number, number, number];
  const std = sq.map((s, c) => Math.sqrt(Math.max(0, s / n - mean[c]! * mean[c]!))) as [number, number, number];
  return { mean, std };
}

async function encode(pixels: Uint8Array, width: number, height: number, role: 'color' | 'normal' | 'orm', keepAlpha: boolean, quality: number): Promise<Uint8Array> {
  let img = sharp(Buffer.from(pixels), { raw: { width, height, channels: 4 } });
  if (!keepAlpha) img = img.removeAlpha();
  // 和 textures.ts 的 encodeTexture 同一套：小图无损，法线近无损，别的有损
  const lossless = Math.max(width, height) <= 256;
  const opts = lossless ? { lossless: true, effort: 6 } : role === 'normal' ? { nearLossless: true, quality: 60, effort: 6 } : { quality, alphaQuality: 100, effort: 6 };
  const bytes = await img.webp(opts).toBuffer();
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
}

/**
 * 贴图按预算收拾（见文件头第 3 条）。uvMesh = 量岛用的网格（减面之前的那一份）。
 * 返回新的模型（材质、贴图表是新的，网格原样）和每张贴图的报告
 */
export async function fitTextures(model: ModelData, uvMesh: MeshData, budget: TextureBudget = {}): Promise<{ model: ModelData; report: TextureReport[] }> {
  const maxColor = budget.maxTexture ?? 1024;
  const maxOrm = budget.ormMaxTexture ?? Math.max(1, maxColor >> 1);
  const maxNormal = budget.normalMaxTexture ?? Math.max(1, maxColor >> 1);
  const pad = budget.pad ?? 8;
  const flatten = budget.flatten ?? 6;
  const quality = budget.quality ?? 90;
  const report: TextureReport[] = [];
  // 贴图 → 它的用处（一张贴图只当一种用；同一张被两种材质用到时处理一次）
  const roleOf = new Map<number, 'color' | 'normal' | 'orm'>();
  for (const m of model.materials) {
    if (m.texture !== undefined) roleOf.set(m.texture, 'color');
    if (m.normalTexture !== undefined) roleOf.set(m.normalTexture, 'normal');
    if (m.ormTexture !== undefined) roleOf.set(m.ormTexture, 'orm');
  }
  const done = new Map<number, { texture: TextureData | null; flat?: { roughness: number; metallic: number; occlusion: number } }>();
  const usesAlpha = (m: MaterialData): boolean => m.alphaMode === 'mask';
  for (const [index, role] of roleOf) {
    const src = model.textures[index]!;
    const owner = model.materials.find((m) => m.texture === index || m.normalTexture === index || m.ormTexture === index)!;
    const meta = await sharp(Buffer.from(src.bytes), { failOn: 'none' }).metadata();
    const sw = meta.width ?? 0;
    const sh = meta.height ?? 0;
    const cap = role === 'orm' ? maxOrm : role === 'normal' ? maxNormal : maxColor;
    const w = potFloor(sw, cap);
    const h = potFloor(sh, cap);
    let img = sharp(Buffer.from(src.bytes), { failOn: 'none' }).ensureAlpha();
    if (w !== sw || h !== sh) img = img.resize(w, h, { fit: 'fill', kernel: 'lanczos3' });
    const { data } = await img.raw().toBuffer({ resolveWithObject: true });
    const pixels = new Uint8Array(data.buffer, data.byteOffset, data.length).slice();
    const mask = uvMesh.uvs ? islandMask(uvMesh.uvs, uvMesh.indices, w, h) : null;
    const entry: TextureReport = { role, material: owner.name, from: [sw, sh], to: [w, h], bytesBefore: src.bytes.byteLength, bytesAfter: 0 };
    if (role === 'orm' && flatten > 0) {
      const st = channelStats(pixels, mask);
      if (st.std[0] <= flatten && st.std[1] <= flatten && st.std[2] <= flatten) {
        const flat = { occlusion: st.mean[0] / 255, roughness: st.mean[1] / 255, metallic: st.mean[2] / 255 };
        done.set(index, { texture: null, flat });
        entry.to = [0, 0];
        entry.flattened = flat;
        report.push(entry);
        continue;
      }
    }
    if (mask !== null && pad > 0) dilateRgba(pixels, mask, w, h, pad);
    const bytes = await encode(pixels, w, h, role, role === 'color' && usesAlpha(owner), quality);
    entry.bytesAfter = bytes.byteLength;
    report.push(entry);
    done.set(index, { texture: { ...src, mimeType: 'image/webp', bytes } });
  }
  // 贴图表重排：拿掉的不留，没人用的也不留
  const map = new Map<number, number>();
  const textures: TextureData[] = [];
  for (const [index, d] of [...done].sort((a, b) => a[0] - b[0])) {
    if (d.texture === null) continue;
    map.set(index, textures.length);
    textures.push(d.texture);
  }
  const materials = model.materials.map((m) => {
    const out: MaterialData = { ...m };
    if (m.texture !== undefined) out.texture = map.get(m.texture)!;
    if (m.normalTexture !== undefined) out.normalTexture = map.get(m.normalTexture)!;
    if (m.ormTexture !== undefined) {
      const d = done.get(m.ormTexture)!;
      if (d.flat) {
        // 贴图里的粗糙度、金属度是乘在系数上的：拿掉贴图就把平均值乘进系数。遮蔽是个常数，不记（格式里没有这个数，环境光整体差一点点）
        delete out.ormTexture;
        out.roughness = (m.roughness ?? 1) * d.flat.roughness;
        out.metallic = (m.metallic ?? 1) * d.flat.metallic;
      } else out.ormTexture = map.get(m.ormTexture)!;
    }
    return out;
  });
  return { model: { ...model, materials, textures }, report };
}

export interface PropOptions extends TextureBudget {
  /** 目标三角形数；不给不减面 */
  triangles?: number;
  /** 着色法线按位置焊起来重算（生成的模型用：缺省 true）。false = 顶点法线留原样 */
  weldNormals?: boolean;
  /** 法线贴图留不留，缺省 true（模型带着、转换时又给了 pbr 才有）。false = 拿掉 */
  normalMap?: boolean;
}

export interface PropReport {
  reduce: ReduceReport | null;
  textures: TextureReport[];
  /** 最终的三角形数、顶点数 */
  triangles: number;
  vertices: number;
}

/** 一件静态道具：贴图收拾 → 减面（重排在写文件时）。model 是 convertDocument 的产出（pbr 与否都行） */
export async function processProp(model: ModelData, o: PropOptions = {}): Promise<{ model: ModelData; report: PropReport }> {
  const source = model.meshes[0];
  if (!source) throw new Error(`${model.name}：没有网格`);
  if (model.skeleton) throw new Error(`${model.name}：带骨架的模型不走 prop（角色用 char-rig / char-lod）`);
  const weld = o.weldNormals ?? true;
  let work: ModelData = model;
  if (o.normalMap === false) {
    const materials = work.materials.map((m) => {
      const { normalTexture: _n, ...rest } = m;
      return { ...rest };
    });
    work = { ...work, materials };
  }
  const fitted = await fitTextures(work, source, o);
  work = fitted.model;
  let mesh = source;
  let reduceReport: ReduceReport | null = null;
  if (o.triangles !== undefined && o.triangles < mesh.indices.length / 3) {
    const r = await reduceStatic(mesh, o.triangles, { normals: weld ? 'smooth' : 'keep' });
    mesh = r.mesh;
    reduceReport = r.report;
  } else if (weld) {
    mesh = { ...mesh, normals: computeOutlineNormals(mesh.positions, mesh.indices, undefined, mesh.normals) };
  }
  const out: ModelData = { ...work, meshes: [mesh, ...work.meshes.slice(1)] };
  return { model: out, report: { reduce: reduceReport, textures: fitted.report, triangles: mesh.indices.length / 3, vertices: mesh.positions.length / 3 } };
}

/** 报告的几行字（命令行打印用） */
export function formatPropReport(name: string, r: PropReport): string {
  const lines: string[] = [];
  const vt = (r.vertices / Math.max(1, r.triangles)).toFixed(2);
  if (r.reduce) {
    const e = r.reduce.extent;
    lines.push(
      `${name}：三角形 ${r.reduce.before} → ${r.triangles}，顶点 ${r.vertices}（顶点 ÷ 三角形 ${vt}）${r.reduce.permissive ? '，跨接缝折叠过' : ''}${r.reduce.retried ? '，包围盒缩了、加面重减过' : ''}；` +
        `尺寸 ${e.before.map((v) => v.toFixed(2)).join(' × ')} → ${e.after.map((v) => v.toFixed(2)).join(' × ')}`,
    );
  } else lines.push(`${name}：三角形 ${r.triangles}（没减），顶点 ${r.vertices}（顶点 ÷ 三角形 ${vt}）`);
  for (const t of r.textures) {
    const kb = (n: number): string => `${Math.round(n / 1024)} KB`;
    if (t.flattened) lines.push(`  ${t.role}（${t.material}）：${t.from[0]}×${t.from[1]} → 不带贴图：粗糙度 ${t.flattened.roughness.toFixed(2)}、金属度 ${t.flattened.metallic.toFixed(2)}（遮蔽平均 ${t.flattened.occlusion.toFixed(2)}）`);
    else lines.push(`  ${t.role}（${t.material}）：${t.from[0]}×${t.from[1]} → ${t.to[0]}×${t.to[1]}，${kb(t.bytesAfter)}`);
  }
  return lines.join('\n');
}
