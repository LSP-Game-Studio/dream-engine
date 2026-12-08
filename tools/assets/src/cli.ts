// 资产管线命令行入口（只有通用命令；游戏自己的命令在游戏的 tools/assets/src/cli.ts 里登记）。
// 用法（在宿主仓库根）：pnpm --filter @dream/assets-tool exec tsx src/cli.ts <命令> [参数]
import { runCli } from './runner';

void runCli();
