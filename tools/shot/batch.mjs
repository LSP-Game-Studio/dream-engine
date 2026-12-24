// 一次载入拍一组：页面只打开一次，按清单换机位、换时刻，一张张拍下来，再拼一张总览（_sheet.png）。
//
// 用法：
//   node tools/shot/batch.mjs --app web --path "/?seed=7" --list shots.json --out tools/shot/out/tour
//   清单每项 { name, …怎么摆 }，下面几样都可以不给，按这个顺序做：
//     path          另开一个地址（接着的几项都在这个地址上，直到下一个 path）
//     js            在页面里跑一段，g = window.__game，可以 await；返回值写进结果的 info
//     t             调 __game.seek(t)
//     eye, target, fov   调 __game.look(eye, target, fov)
//     wait          再等多少毫秒
//     crop          只截 [x, y, 宽, 高]
//   例：[{ "name": "gate", "js": "g.player.teleport(0, 150)" }, { "name": "high", "eye": [0, 40, 60], "target": [0, 0, 0], "fov": 50 }]
// 选项：--only a,b  --cols 3 总览一行几格  --cell 480 总览每格多宽  --sheet false 不要总览  --size 1600x900  --timeout-ms 60000
//       --query k=v,k=v 给每个地址再加几个参数  --root 目录（见 open.mjs）  --dist 看打包好的正式包
//       --out 相对当前目录，缺省 <root>/tools/shot/out/batch
// 页面约定（都是可选的，挂在 window.__game 上；没有的话清单里用 js 摆）：
//   look(eye, target, fov?)  固定机位      seek(t)  走到这一刻并停住      settle()  等加载、流送都到位
// 标准输出是一份 JSON：每张的绘制次数、三角形、CPU / 显卡毫秒（页面有 window.__stats 才有）和这张新冒出来的报错。
// 退出码：0 全拍成，2 有几张没拍成，1 工具自己出错或者页面打不开。
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addQuery, openGame, pickViews, readArgs, retryKind, runJs, settle, shotRoot, snap } from './open.mjs';
import { contactSheet } from './src/contact.mjs';

const STATS = `(() => { const s = window.__stats?.(); if (!s) return null; const n = (v, d) => (typeof v === 'number' ? +v.toFixed(d) : null);
  return { draws: n(s.drawCalls, 0), triangles: n(s.triangles, 0), cpuMs: n(s.cpuMs, 2), gpuMs: n(s.gpuMs, 2) }; })()`;

async function pose(page, s) {
  let info;
  if (s.js) info = await runJs(page, s.js);
  const call = async (name, args) => {
    if (!(await page.evaluate(`typeof window.__game?.${name} === 'function'`))) throw new Error(`页面没有 __game.${name}：这一项改用 js 摆`);
    await page.evaluate(`(async () => { await window.__game.${name}(...${JSON.stringify(args)}); })()`);
  };
  if (s.t !== undefined) await call('seek', [s.t]);
  if (s.eye) await call('look', [s.eye, s.target, ...(s.fov === undefined ? [] : [s.fov])]);
  if (s.wait > 0) await new Promise((r) => setTimeout(r, s.wait));
  await settle(page);
  return info;
}

/** 挑出要拍的几项。挑中的一项用的是前面某一项开的地址、而那一项没挑中时，把地址补给它 */
export function pickShots(list, only) {
  const picked = new Set(pickViews(list, only));
  const out = [];
  let path, opened;
  for (const s of list) {
    if (s.path !== undefined) path = s.path;
    if (!picked.has(s)) continue;
    out.push(s.path === undefined && path !== opened ? { ...s, path } : s);
    opened = path;
  }
  return out;
}

/** 按清单拍，写进 dir。返回每张的记录；cells 是拼总览用的 */
export async function shootBatch(game, list, { path, query, dir, say = (s) => console.error(s) }) {
  let at = path;
  const shots = [], cells = [];
  for (const s of list) {
    const t0 = Date.now();
    const row = { name: s.name, file: join(dir, `${s.name}.png`), error: null };
    shots.push(row);
    try {
      if (s.path !== undefined) {
        at = null; // 打不开的话，后面几项也不能接着在旧页面上拍
        const to = addQuery(s.path, query);
        await game.open(to);
        at = to;
      }
      if (at === null) throw new Error('这一项要用的页面没打开');
      const known = s.path === undefined ? game.problems.length : 0;
      const once = async () => {
        const info = await pose(game.page, s);
        return { info, png: await snap(game.page, s.crop) };
      };
      let got;
      try {
        got = await once();
      } catch (e) {
        if (retryKind(e) === null) throw e;
        // 浏览器或显卡半路断了：重新打开，再摆一次。前面几项留在页面里的东西没有了，所以在结果里写明
        say(`${s.name}：${e.message.split('\n')[0]}——重新打开页面再拍`);
        await game.open(at);
        row.reopened = true;
        got = await once();
      }
      writeFileSync(row.file, got.png);
      cells.push({ png: got.png, label: s.name });
      if (got.info !== undefined) row.info = got.info;
      row.stats = await game.page.evaluate(STATS);
      const fresh = game.problems.slice(row.reopened ? 0 : known);
      if (fresh.length > 0) row.problems = fresh;
    } catch (e) {
      row.error = e?.message ?? String(e);
    }
    const st = row.stats;
    say(`${s.name}：${row.error ? `没拍成 ${row.error.split('\n')[0]}` : st ? `${st.draws} 次绘制，${st.triangles} 个三角形，CPU ${st.cpuMs ?? '—'} ms，显卡 ${st.gpuMs ?? '—'} ms` : '好了'}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
  }
  return { shots, cells };
}

async function main() {
  const args = readArgs(process.argv.slice(2), {
    app: process.env.SHOT_APP ?? 'web', path: '/', query: undefined, list: undefined, only: undefined, root: undefined, out: undefined,
    size: '1600x900', 'timeout-ms': '60000', dist: undefined, sheet: 'true', cols: '3', cell: '480',
  });
  if (!args.list) throw new Error('要给 --list 清单.json');
  const root = shotRoot(args.root, args.app);
  const list = pickShots(JSON.parse(readFileSync(resolve(args.list), 'utf8')), args.only);
  const dir = args.out ? resolve(args.out) : join(root, 'tools', 'shot', 'out', 'batch');
  const [width, height] = args.size.split('x').map(Number);
  mkdirSync(dir, { recursive: true });
  // 第一项自己带地址的话，不用先白开一次
  const path = list[0].path === undefined ? addQuery(args.path, args.query) : null;
  const game = await openGame({ root, app: args.app, path, width, height, timeout: Number(args['timeout-ms']), dist: args.dist === 'true', what: `batch ${args.app}` });
  try {
    const opened = [...game.problems];
    const { shots, cells } = await shootBatch(game, list, { path, query: args.query, dir });
    let sheet = null;
    if (args.sheet !== 'false' && cells.length > 0) {
      sheet = join(dir, '_sheet.png');
      writeFileSync(sheet, await contactSheet(cells, { cols: Number(args.cols), width: Number(args.cell) }));
    }
    console.log(JSON.stringify({ url: game.url, out: dir, sheet, problems: opened, shots }, null, 2));
    return shots.some((s) => s.error) ? 2 : 0;
  } finally {
    await game.close();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e?.message ?? e);
      process.exit(1);
    },
  );
}
