// 找"宿主仓库"的根：往上走，取最外面那个带 pnpm-workspace.yaml 的目录。
// 引擎单独检出时是引擎自己；作为子模块挂在游戏仓库的 engine/ 下时是游戏仓库（apps/、tools/shot/out/ 都在那边）。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function hostRoot(from = dirname(fileURLToPath(import.meta.url))) {
  let found = from;
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) found = dir;
    if (dirname(dir) === dir) return found;
  }
}

/**
 * 这个应用的 Vite 配置要用哪种装载器：读它 package.json 里 dev 脚本的 --configLoader（没写就是 Vite 的缺省）。
 * 配置里引了工作区的 TypeScript 包（比如内容的虚拟模块插件）的应用要 runner；截图时得和它平时起服务器用同一种
 */
export function configLoaderOf(appDir) {
  try {
    const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
    const m = /--configLoader[ =](\w+)/.exec(pkg.scripts?.dev ?? '');
    return m ? { configLoader: m[1] } : {};
  } catch {
    return {};
  }
}
