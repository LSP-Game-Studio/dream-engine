// 构建版本号：把"这一轮叫什么 + 是哪一次提交"变成一个到处都一样的版本号，贯穿构建、页面、线上的产物。
//
// 约定：
//  · 轮次（round）写在游戏仓库根的 package.json 里：{ "round": "m2" }。环境变量 BUILD_ROUND 可以盖过它。
//    只能是字母、数字和点（不能有连字符：版本号按连字符拆）。没写的话是 "r0"。
//  · 版本号（id）= <round>-<短哈希>，工作区有没提交的改动时再加 -dirty。例：m2-a3f9c12、m2-a3f9c12-dirty。
//  · 给人看的（label）= <round> · <短哈希>，有没提交的改动时加 *；开发服务器是 dev · <round>。
//  · full 多带一个构建日期（构建那台机器当地的 月-日；builtAt 是 UTC 的时刻）：m2 · a3f9c12 · 12-08。
//  · 没有 git（或者不在仓库里）时提交是 "nogit"。
//
// 用法（游戏的 vite.config）：
//   import { buildInfo } from '@dream/buildinfo';
//   export default defineConfig({ plugins: [buildInfo()] });
// 插件做三件事：注入编译期常量 __BUILD__（一个 BuildInfo 对象）；构建时在产物根目录写 build.json；开发服务器上 /build.json 也能取到。
// 页面里用 '@dream/buildinfo/badge' 的 mountBuildBadge(__BUILD__) 把它挂到 window.__BUILD__ 并在角上显示。
//
// 这个文件是给 Node 用的纯 JS（Vite 读配置时直接加载，不过编译），类型在旁边的 index.d.ts。没有依赖。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROUND_OK = /^[A-Za-z0-9][A-Za-z0-9.]*$/;

/** 从 from 往上找第一个写了 round 的 package.json。找不到返回 null */
export function findRound(from) {
  let dir = resolve(from);
  for (let i = 0; i < 12; i++) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      try {
        const round = JSON.parse(readFileSync(file, 'utf8')).round;
        if (typeof round === 'string' && round !== '') return round;
      } catch {
        // 读不了的 package.json 当它没有
      }
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** 把几个量拼成版本号（纯函数，测试用得上） */
export function formatBuild({ round, commit, dirty, builtAt, day, dev = false }) {
  if (!ROUND_OK.test(round)) throw new Error(`buildinfo: 轮次只能是字母、数字和点，现在是 ${JSON.stringify(round)}`);
  const date = day ?? builtAt.slice(5, 10);
  if (dev) return { id: `${round}-dev`, round, commit, dirty, builtAt, dev: true, label: `dev · ${round}`, full: `dev · ${round}` };
  const id = `${round}-${commit}${dirty ? '-dirty' : ''}`;
  const label = `${round} · ${commit}${dirty ? '*' : ''}`;
  return { id, round, commit, dirty, builtAt, dev: false, label, full: `${label} · ${date}` };
}

/** 读出这一次构建的版本号。root 是游戏仓库里的任意一个目录（缺省是当前目录） */
export function readBuild(root = process.cwd(), { dev = false, now = new Date(), env = process.env } = {}) {
  const round = (env.BUILD_ROUND || findRound(root) || 'r0').trim();
  const commit = git(root, ['rev-parse', '--short', 'HEAD']) ?? 'nogit';
  const status = commit === 'nogit' ? '' : (git(root, ['status', '--porcelain']) ?? '');
  const day = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return formatBuild({ round, commit, dirty: status !== '', builtAt: now.toISOString().replace(/\.\d+Z$/, 'Z'), day, dev });
}

/** build.json 里写什么（不带给人看的那两个：它们能从别的量拼出来） */
export function buildJson(info) {
  return `${JSON.stringify({ id: info.id, round: info.round, commit: info.commit, dirty: info.dirty, builtAt: info.builtAt }, null, 2)}\n`;
}

/** 检查一份 build.json 的内容。返回问题的清单（空 = 没问题） */
export function checkBuildJson(json) {
  const bad = [];
  if (json === null || typeof json !== 'object') return ['不是一个对象'];
  if (typeof json.round !== 'string' || !ROUND_OK.test(json.round)) bad.push('round 缺了或者不合规矩');
  if (typeof json.commit !== 'string' || json.commit === '') bad.push('commit 缺了');
  if (typeof json.dirty !== 'boolean') bad.push('dirty 缺了');
  if (typeof json.id !== 'string' || (bad.length === 0 && json.id !== `${json.round}-${json.commit}${json.dirty ? '-dirty' : ''}`)) bad.push('id 和 round、commit、dirty 对不上');
  if (typeof json.builtAt !== 'string' || Number.isNaN(Date.parse(json.builtAt))) bad.push('builtAt 不是一个时刻');
  return bad;
}

/** Vite 插件：注入 __BUILD__、写 build.json、开发服务器上给 /build.json */
export function buildInfo({ root } = {}) {
  let info = null;
  return {
    name: 'dream-buildinfo',
    config(config, { command }) {
      info = readBuild(root ?? config.root ?? process.cwd(), { dev: command !== 'build' });
      return { define: { __BUILD__: JSON.stringify(info) } };
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (info === null || (req.url ?? '').split('?')[0] !== '/build.json') return next();
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(buildJson(info));
      });
    },
    generateBundle() {
      if (info !== null) this.emitFile({ type: 'asset', fileName: 'build.json', source: buildJson(info) });
    },
  };
}
