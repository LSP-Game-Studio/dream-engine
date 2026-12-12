// 命令行：char-lod（一个模型出 LOD1 / LOD2 + 对照接触表）、chars（全部角色：重绑 + LOD，一条命令重出 .cache 里的角色）。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ModelData } from '@dream/format';
import { buildLod, lodPath, lodSpecs, parseLodSpec } from './lod';
import type { LodLevelSpec, LodResult } from './lod';
import { hostConfig, ktx2For, parseSheetClips } from './host';
import { cacheDir, readModel, repoRoot, writeModel } from './paths';

export interface CharLodOptions {
  /** meta.json 的 lod（parseLodSpec 的结果）；null = 按比例 */
  spec: LodLevelSpec[] | null;
  /** 出对照接触表（<base 去掉 .wxm>.lods.png） */
  render: boolean;
  sheet?: string;
}

/** meta.json 的路径：<charactersDir>/<id>/meta.json（id = 文件名去掉 .wxm；目录见宿主配置） */
export function metaPathFor(base: string): string {
  return join(repoRoot, hostConfig().charactersDir, basename(base).replace(/\.wxm$/, ''), 'meta.json');
}

function fmtPiece(r: LodResult['pieces'][number]): string {
  if (r.kind === 'body') return `身体 ${r.before}→${r.after}${r.permissive ? '（跨接缝）' : ''}`;
  const e = r.extent!;
  const keep = e.before.map((b, i) => (b > 0.02 ? Math.round((e.after[i]! / b) * 100) : 100));
  return `道具@${r.joint} ${r.before}→${r.after}${r.retried ? '（加过面）' : ''} 包围盒 ${keep.join('/')}%`;
}

/** 一个重绑好的 <id>.wxm → <id>.lod1.wxm、<id>.lod2.wxm（和对照接触表） */
export async function runCharLod(base: string, o: CharLodOptions): Promise<LodResult[]> {
  const model = readModel(base);
  const tris = model.meshes[0]!.indices.length / 3;
  const specs = lodSpecs(tris, o.spec);
  const results: LodResult[] = [];
  for (let i = 0; i < specs.length; i++) {
    const r = await buildLod(model, specs[i]!, i + 1);
    const file = lodPath(base, i + 1);
    const bytes = writeModel(file, r.model);
    results.push(r);
    console.log(`${model.name} LOD${i + 1}：${r.triangles} 三角形（LOD0 的 ${Math.round((r.triangles / tris) * 100)} %，目标 ${specs[i]!.triangles}${specs[i]!.thicken ? `，道具加粗 ${specs[i]!.thicken}` : ''}）${(bytes / 1024).toFixed(0)} KB · ${r.pieces.map(fmtPiece).join(' · ')}`);
  }
  if (o.render) {
    const { writeLodSheet } = await import('./sheets');
    const { sheetClipsFor } = await import('./host');
    const sheet = o.sheet ?? base.replace(/\.wxm$/, '.lods.png');
    const metaPath = metaPathFor(base);
    const meta = existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>) : undefined;
    const slots = new Map(sheetClipsFor(meta, metaPath));
    // 接触表要贴图：LOD 文件里不带，画的时候借 LOD0 的
    const withTex = (m: ModelData): ModelData => ({ ...m, materials: model.materials, textures: model.textures });
    await writeLodSheet(sheet, [model, ...results.map((r) => withTex(r.model))], `${model.name} | LOD0 ${tris} · ${results.map((r, i) => `LOD${i + 1} ${r.triangles}`).join(' · ')} 三角形`, {
      ...(slots.has('Idle') ? { idle: slots.get('Idle')! } : {}),
      ...(slots.has('Attack1') ? { attack: slots.get('Attack1')! } : {}),
    });
    console.log(`接触表 ${sheet}`);
  }
  return results;
}

/** 读 meta.json 的 lod；没有 meta.json 或没写 lod 返回 null */
export function readLodSpec(metaPath: string | undefined): LodLevelSpec[] | null {
  if (metaPath === undefined || !existsSync(metaPath)) return null;
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
  return parseLodSpec(meta.lod, metaPath);
}

export interface CharsOptions {
  only: string[] | null;
  render: boolean;
  /** 只出 LOD，不重绑（.cache 里的 <id>.wxm 已经是新的） */
  lodOnly: boolean;
}

/**
 * 全部角色：<charactersDir>/<id>/（model.glb + meta.json，目录见宿主配置）重绑到 .cache/generated/chars/<id>.wxm 并出 LOD；
 * .cache/generated/chars/ 里没有源的候选造型（比如潮汐群岛的 reef_king_b）只出 LOD。
 * 道具要先烘到宿主配置的 propsDir（dream.assets.json 的 propsBake 写着怎么烘）
 */
export async function runChars(o: CharsOptions): Promise<void> {
  const { runCharRig, parseAttachments } = await import('./rig/char-rig');
  const { parseCloth } = await import('./rig/cloth');
  const charsDir = join(cacheDir, 'generated', 'chars');
  const charsRel = hostConfig().charactersDir;
  const srcRoot = join(repoRoot, charsRel);
  const sources = existsSync(srcRoot) ? readdirSync(srcRoot).filter((d) => existsSync(join(srcRoot, d, 'model.glb')) && existsSync(join(srcRoot, d, 'meta.json'))) : [];
  const want = (id: string): boolean => o.only === null || o.only.includes(id);
  const done = new Set<string>();
  for (const id of sources.sort()) {
    if (!want(id)) continue;
    const metaPath = join(srcRoot, id, 'meta.json');
    const dst = join(charsDir, `${id}.wxm`);
    if (!o.lodOnly) {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
      const cloth = parseCloth(meta.cloth, metaPath);
      const sheetClips = o.render ? parseSheetClips(meta.sheetClips, metaPath) : undefined;
      const triangles = typeof meta.triangles === 'number' ? meta.triangles : undefined;
      const ktx2 = ktx2For(meta, metaPath);
      await runCharRig(join(srcRoot, id, 'model.glb'), dst, {
        name: typeof meta.id === 'string' ? meta.id : id,
        height: typeof meta.height === 'number' ? meta.height : 1.75,
        maxTexture: typeof meta.maxTexture === 'number' ? meta.maxTexture : 1024,
        ...(meta.pbr === true ? { pbr: true } : {}),
        ...(meta.normalMap === true ? { normalMap: true } : {}),
        ...(typeof meta.weldNormals === 'boolean' ? { weldNormals: meta.weldNormals } : {}),
        render: o.render,
        attachments: parseAttachments(meta.attachments, metaPath),
        ...(cloth ? { cloth } : {}),
        ...(triangles !== undefined ? { triangles } : {}),
        ...(sheetClips ? { sheetClips } : {}),
        ...(ktx2 ? { ktx2: { ...ktx2, cacheDir: join(cacheDir, 'ktx2') } } : {}),
      });
      console.log(`${id}：重绑 → ${dst}`);
    }
    if (!existsSync(dst)) throw new Error(`${dst} 不存在（先去掉 --lod-only 重绑一次）`);
    await runCharLod(dst, { spec: readLodSpec(metaPath), render: o.render });
    done.add(id);
  }
  // 没有源的候选造型：只出 LOD
  if (existsSync(charsDir)) {
    for (const f of readdirSync(charsDir).sort()) {
      if (!f.endsWith('.wxm') || /\.lod\d+\.wxm$/.test(f) || /\.delit\.wxm$/.test(f)) continue;
      const id = f.replace(/\.wxm$/, '');
      if (done.has(id) || !want(id)) continue;
      console.log(`${id}：${charsRel}/ 里没有源，只出 LOD`);
      await runCharLod(join(charsDir, f), { spec: null, render: o.render });
    }
  }
}
