// 找"宿主仓库"的根：往上走，取最外面那个带 pnpm-workspace.yaml 的目录。
// 引擎单独检出时是引擎自己；作为子模块挂在游戏仓库的 engine/ 下时是游戏仓库（.cache/、assets/、tools/shot/out/ 都在那边）。
// 同 tools/shot/root.mjs、packages/anim/scripts/root.ts。
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function hostRoot(from: string): string {
  let found = from;
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) found = dir;
    if (dirname(dir) === dir) return found;
  }
}
