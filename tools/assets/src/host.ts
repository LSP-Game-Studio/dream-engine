// 宿主配置：宿主仓库根上的 dream.assets.json，写着管线里按游戏定的那几样（角色目录、道具目录、片段文件的标记、
// 元数据里的工具名、游戏的片段登记表在哪）。用到时才读（同步读一次、缓存），引擎单独检出跑测试时没有这个文件也不碍事。
//
//   {
//     "name": "tide",                                         游戏的短名（命令行的帮助里显示）
//     "clipKind": "tide-clip",                                motion-import 写的片段文件（.json）的 kind
//     "charactersDir": "assets/characters",                   生成角色的源：<目录>/<id>/model.glb、concept.jpg、meta.json
//     "propsDir": ".cache/procgen/tide",                      char-rig 烘进网格的道具从这里读（<目录>/<prop>.wxm）
//     "propsBake": "pnpm --filter @tide/procgen exec tsx src/props/bake.ts",   （可选）怎么烘道具：缺道具时的报错里提示
//     "generatedBy": "@tide/assets-tool",                     元数据 generatedBy 的前缀（后面跟命令名）
//     "clipLibrary": "packages/anim/src/index.ts",            游戏的片段登记表模块：要导出 rigFromSkeleton、buildClips、CLIP_NAMES
//     "sheetClips": { "Idle": "idle_sword", "Run": "run_sword", "Attack1": "sword_combo_1", "Death": "death" }
//                                                             （可选）接触表上放哪几段：槽名 → 片段名。不写用 DEFAULT_SHEET_CLIPS；
//                                                             单个角色要换（首领用重兵器那套）在它的 meta.json 里写同名的键
//     "ktx2": true                                            （可选）这个游戏的角色（char-rig、chars）和道具（prop）的贴图缺省压成 KTX2（ktx2.ts；
//                                                             也可以写 { "block": 4, ... }）。单个角色在 meta.json 里写 "ktx2": false 不压，
//                                                             命令行的 --no-ktx2 也不压
//   }
//
// 路径都相对宿主仓库的根，用 / 分隔，不许是绝对路径、不许出根（..）。认不出的键报错（多半是拼错了）。
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ClipData, SkeletonData } from '@dream/format';
import type { HumanoidRig, RigExtras } from '@dream/anim';
import { parseKtx2 } from './ktx2';
import type { Ktx2Options } from './ktx2';
import { repoRoot } from './paths';

/** 宿主配置的文件名（在宿主仓库的根上） */
export const HOST_CONFIG_FILE = 'dream.assets.json';

export interface HostConfig {
  /** 游戏的短名 */
  name: string;
  /** 片段文件（motion-import 写的 .json）的 kind */
  clipKind: string;
  /** 生成角色的源目录（相对宿主根） */
  charactersDir: string;
  /** char-rig 读道具的目录（相对宿主根） */
  propsDir: string;
  /** 怎么烘道具（缺道具时的提示）；没写就只报缺哪个文件 */
  propsBake?: string;
  /** 元数据 generatedBy 的前缀 */
  generatedBy: string;
  /** 游戏的片段登记表模块（相对宿主根） */
  clipLibrary: string;
  /** 接触表上放哪几段（槽名 → 片段名）；没写用 DEFAULT_SHEET_CLIPS */
  sheetClips?: SheetClips;
  /** 角色和道具的贴图缺省压成 KTX2（选项见 ktx2.ts）；没写 = 不压 */
  ktx2?: Ktx2Options;
}

/** 接触表的片段：槽名（Idle / Run / Fight / Attack1 / Death）→ 代码片段名，按写的顺序排 */
export type SheetClips = readonly (readonly [string, string])[];

/** 没人说放哪几段时放的（两个老游戏的片段名） */
export const DEFAULT_SHEET_CLIPS: SheetClips = [
  ['Idle', 'idle_unarmed'],
  ['Run', 'run_unarmed'],
  ['Attack1', 'sword_combo_1'],
  ['Death', 'death'],
];

/** 查一份 sheetClips（宿主配置或 meta.json 里的）：{ 槽名: 片段名 }。没写返回 undefined，写错了抛错 */
export function parseSheetClips(raw: unknown, where: string): SheetClips | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${where}：sheetClips 要是 { 槽名: 片段名 } 这样的对象`);
  const out: [string, string][] = [];
  for (const [slot, clip] of Object.entries(raw)) {
    if (typeof clip !== 'string' || clip.trim() === '') throw new Error(`${where}：sheetClips.${slot} 要是片段名（非空字符串）`);
    out.push([slot, clip]);
  }
  if (out.length === 0) throw new Error(`${where}：sheetClips 一段都没写`);
  return out;
}

/** 这个角色的接触表放哪几段：它的 meta.json 写了用它的，没写用宿主配置的，再没有用缺省的 */
export function sheetClipsFor(meta: Record<string, unknown> | undefined, metaWhere = 'meta.json'): SheetClips {
  return parseSheetClips(meta?.sheetClips, metaWhere) ?? hostConfig().sheetClips ?? DEFAULT_SHEET_CLIPS;
}

const REQUIRED = ['name', 'clipKind', 'charactersDir', 'propsDir', 'generatedBy', 'clipLibrary'] as const;
const OPTIONAL = ['propsBake', 'sheetClips', 'ktx2'] as const;
const PATHS = new Set<string>(['charactersDir', 'propsDir', 'clipLibrary']);

/** 查一份宿主配置（JSON.parse 的结果）。不对就抛错，说清楚是哪个键、该怎么写 */
export function parseHostConfig(raw: unknown, file = HOST_CONFIG_FILE): HostConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file} 要是一个 JSON 对象`);
  const o = raw as Record<string, unknown>;
  const known = new Set<string>([...REQUIRED, ...OPTIONAL]);
  for (const k of Object.keys(o)) if (!known.has(k)) throw new Error(`${file}：认不出的键 ${k}（认得的：${[...known].join('、')}）`);
  const str = (k: string, required: boolean): string | undefined => {
    const v = o[k];
    if (v === undefined && !required) return undefined;
    if (typeof v !== 'string' || v.trim() === '') throw new Error(`${file}：${k} 要是非空字符串${v === undefined ? '（缺了）' : ''}`);
    if (PATHS.has(k)) {
      if (isAbsolute(v) || /^[A-Za-z]:/.test(v) || v.includes('\\')) throw new Error(`${file}：${k} 要是相对宿主仓库根的路径，用 / 分隔（实际 ${v}）`);
      if (v.split('/').includes('..')) throw new Error(`${file}：${k} 不许出宿主仓库的根（实际 ${v}）`);
    }
    return v;
  };
  const cfg: HostConfig = {
    name: str('name', true)!,
    clipKind: str('clipKind', true)!,
    charactersDir: str('charactersDir', true)!,
    propsDir: str('propsDir', true)!,
    generatedBy: str('generatedBy', true)!,
    clipLibrary: str('clipLibrary', true)!,
  };
  const bake = str('propsBake', false);
  if (bake !== undefined) cfg.propsBake = bake;
  const sheet = parseSheetClips(o.sheetClips, file);
  if (sheet !== undefined) cfg.sheetClips = sheet;
  const ktx2 = parseKtx2(o.ktx2, file);
  if (ktx2 !== undefined) cfg.ktx2 = ktx2;
  return cfg;
}

/** 从文件读宿主配置：缺文件、不是合法 JSON、字段不对都抛错 */
export function readHostConfig(root = repoRoot): HostConfig {
  const file = join(root, HOST_CONFIG_FILE);
  if (!existsSync(file)) {
    throw new Error(
      `找不到宿主配置 ${file}。资产管线要在宿主仓库（游戏仓库）的根上有一份 ${HOST_CONFIG_FILE}，` +
        '写法见 engine/tools/assets/README.md 的"宿主配置"（或 src/host.ts 开头）',
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} 不是合法的 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  return parseHostConfig(raw, file);
}

let cached: HostConfig | undefined;

/** 宿主配置（第一次用到时读，之后用缓存） */
export function hostConfig(): HostConfig {
  cached ??= readHostConfig();
  return cached;
}

/** 宿主配置里的 KTX2 缺省（没有宿主配置文件时——引擎单独检出——就是不压） */
export function hostKtx2(): Ktx2Options | undefined {
  return existsSync(join(repoRoot, HOST_CONFIG_FILE)) ? hostConfig().ktx2 : undefined;
}

/**
 * 这个角色的贴图压不压 KTX2：它的 meta.json 写了 ktx2（true / false / 选项）用它的，没写用宿主配置的。
 * host 是取宿主缺省的函数（测试里给替身：结果不该跟着跑测试的那个仓库的配置变）
 */
export function ktx2For(meta: Record<string, unknown> | undefined, metaWhere = 'meta.json', host: () => Ktx2Options | undefined = hostKtx2): Ktx2Options | undefined {
  return meta?.ktx2 !== undefined ? parseKtx2(meta.ktx2, metaWhere) : host();
}

/** 宿主仓库里的一个路径（配置里的相对路径 → 绝对路径） */
export function fromHost(rel: string): string {
  return resolve(repoRoot, rel);
}

/** 游戏的片段登记表：管线出接触表时要用的那三样 */
export interface ClipLibrary {
  rigFromSkeleton(skeleton: SkeletonData, extras?: RigExtras): HumanoidRig;
  buildClips(rig: HumanoidRig): Record<string, ClipData>;
  CLIP_NAMES: readonly string[];
}

/** 动态载入宿主配置里的 clipLibrary 模块（原来写的是 await import('@<游戏>/anim')） */
export async function loadClipLibrary(): Promise<ClipLibrary> {
  const rel = hostConfig().clipLibrary;
  const file = fromHost(rel);
  if (!existsSync(file)) throw new Error(`${HOST_CONFIG_FILE} 的 clipLibrary 指向的 ${file} 不存在`);
  const mod = (await import(pathToFileURL(file).href)) as Partial<ClipLibrary>;
  if (typeof mod.rigFromSkeleton !== 'function' || typeof mod.buildClips !== 'function' || !Array.isArray(mod.CLIP_NAMES)) {
    throw new Error(`${rel} 要导出 rigFromSkeleton、buildClips、CLIP_NAMES（${HOST_CONFIG_FILE} 的 clipLibrary）`);
  }
  return mod as ClipLibrary;
}
