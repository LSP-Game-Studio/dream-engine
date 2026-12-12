// 宿主仓库内的固定路径，以及 .wxm 读写。
import { reorderModel } from './reorder';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeModel, encodeModel, type ModelData } from '@dream/format';
import { hostRoot } from './root';

/** 宿主仓库的根（root.ts）：挂在游戏的 engine/ 下时是游戏仓库，引擎单独检出时是引擎自己 */
export const repoRoot = hostRoot(dirname(fileURLToPath(import.meta.url)));
/** 被 git 忽略的转换产物目录。占位素材只许落在这里 */
export const cacheDir = resolve(repoRoot, '.cache');
/** 自检截图目录 */
export const shotDir = resolve(repoRoot, 'tools', 'shot', 'out', 'assets');

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function firstExisting(candidates: string[]): string | undefined {
  return candidates.find((p) => existsSync(p));
}

/**
 * 写一个 .wxm，返回字节数。写之前把三角形和顶点重排一遍（reorder.ts：画面不变，显卡省时间）；
 * reorder: false 不排（对照用，或者别处按顶点编号存了数据的时候）
 */
export function writeModel(file: string, model: ModelData, options: { reorder?: boolean } = {}): number {
  const bytes = encodeModel(options.reorder === false ? model : reorderModel(model));
  ensureDir(dirname(file));
  writeFileSync(file, bytes);
  return bytes.byteLength;
}

export function readModel(file: string): ModelData {
  return decodeModel(new Uint8Array(readFileSync(file)));
}

export function writeJson(file: string, data: unknown): void {
  ensureDir(dirname(file));
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
