// AI 生成命令组（Stable Diffusion 出图、Tripo 图生模型）。
// 目前是占位：只约定密钥从哪里读、怎么保证不泄露；不发任何网络请求。
//
// 密钥约定：
//  - SD_API_KEY     Stable Diffusion 服务的密钥
//  - TRIPO_API_KEY  Tripo API 的密钥
//  读取顺序：进程环境变量 → 仓库根的 .env.local → 仓库根的 .env（两个文件都已被 .gitignore 忽略）。
//  密钥的值绝不写进日志、报错信息、manifest 或任何产物；需要提示时只说"已设置 / 未设置"和来源。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './paths';

export type SecretName = 'SD_API_KEY' | 'TRIPO_API_KEY';

/** 解析 .env 文本：KEY=VALUE，一行一条，# 开头是注释，值两端的引号去掉。不做变量展开。 */
export function parseEnvFile(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
    out.set(key, value);
  }
  return out;
}

export interface Secret {
  /** 密钥本身。只许传给发请求的代码，不许打印 */
  value: string;
  /** 来源，可以打印 */
  from: 'env' | '.env.local' | '.env';
}

/** 读取密钥；没有时返回 undefined。root 仅测试用。 */
export function readSecret(name: SecretName, env: NodeJS.ProcessEnv = process.env, root: string = repoRoot): Secret | undefined {
  const direct = env[name];
  if (direct) return { value: direct, from: 'env' };
  for (const file of ['.env.local', '.env'] as const) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const value = parseEnvFile(readFileSync(path, 'utf8')).get(name);
    if (value) return { value, from: file };
  }
  return undefined;
}

/** 可以安全打印的状态描述：绝不包含密钥内容，连长度和前后缀都不给 */
export function describeSecret(name: SecretName, secret: Secret | undefined): string {
  return secret ? `${name}: 已设置（来自 ${secret.from === 'env' ? '环境变量' : secret.from}）` : `${name}: 未设置`;
}

export function genHelp(): string {
  return `gen 命令组（占位，尚未实现，不发网络请求）:
  gen sd    --prompt <文本> [--negative <文本>] [--out <png>]   Stable Diffusion 出参考图
  gen tripo --image <png> [--out <glb>]                          Tripo 图生模型，之后接 hero-tripo 同款的减面流程
  gen help                                                        显示本说明和当前密钥状态

  密钥: 环境变量 SD_API_KEY / TRIPO_API_KEY，或仓库根的 .env.local（已被 git 忽略），形如
        SD_API_KEY=...
        TRIPO_API_KEY=...
  读取顺序: 环境变量 → .env.local → .env。密钥的值不会出现在任何日志或产物里。`;
}

export function runGen(positional: string[], _flags: Map<string, string>): void {
  const sub = positional[0] ?? 'help';
  console.log(genHelp());
  console.log('');
  console.log(describeSecret('SD_API_KEY', readSecret('SD_API_KEY')));
  console.log(describeSecret('TRIPO_API_KEY', readSecret('TRIPO_API_KEY')));
  if (sub !== 'help') {
    console.log(`\ngen ${sub} 还没有实现：M1 只约定接口和密钥读取方式。`);
    process.exitCode = 2;
  }
}
