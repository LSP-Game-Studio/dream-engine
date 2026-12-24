// 改动前后逐像素比：同一份清单各拍一套，一张张比，有一张超过门槛就退出码 2。
// 引擎的规矩是"新功能缺省关，只升级引擎的游戏画面不变"——一两档颜色的差别人眼看不出来，用这个查。
//
// 用法：
//   node tools/shot/same.mjs --app gallery --root D:/a --with D:/b        两个工作区各拍一套，马上比（a 是新的，b 是旧的）
//   node tools/shot/same.mjs --app gallery --tag before                   先拍一套存着，不比
//   node tools/shot/same.mjs --app gallery --tag after --against before   改完再拍一套，和那一套比
//   node tools/shot/same.mjs --app gallery --root D:/a --with D:/a        自己比自己：不是全 0 说明页面没定住，先把它定住
// 选项：
//   --list views.json  清单，相对当前目录：[{ name, path, js?, crop? }]。陈列页有自带的（GALLERY_VIEWS），别的应用必须给
//                      path 里要把时间和随机数定住（t= 、seed= ）；js 在就绪后跑（g = window.__game）；crop [x, y, 宽, 高]
//   --only a,b         只拍其中几张        --query taa=0,dr=0   给每个地址再加几个参数（逗号或 & 分隔）
//   --root 目录        要拍的工作区（缺省见 open.mjs）；--with 目录 = 拿来对照的旧工作区
//   --out 目录         存在哪（缺省 <root>/tools/shot/out/same；每套一个子目录，名字是 tag）
//   --size 1280x720    --timeout-ms 60000    --dist 比打包好的正式包
//   门槛：--mean 0 平均差（0–255 的档）  --over 0 差得多的像素占几成（0–1）  --max 0 差得最多几档  --big 24 差过几档算"差得多"
//         缺省全是 0 = 一个像素都不许差
// 只能比同一台机器、同一个显卡驱动前后拍的两套；meta.json 里记着显卡和尺寸，对不上会在 warn 里说。
// 标准输出是一份 JSON；有差别的另存一张标红的 <名字>.diff.png。退出码：0 一样，2 有差别或者有一张没拍成，1 工具自己出错。
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp'; // 仓库根的开发依赖（sheet.mjs 也用它），这里不另外声明
import { addQuery, openGame, pickViews, readArgs, retryKind, runJs, settle, shotRoot, snap } from './open.mjs';
import { comparePixels, diffImage, isFlat } from './src/compare.mjs';

const gallery = (name, page, query) => ({ name, path: `/?page=${page}&bare=1&${query}` });

/** 陈列页的缺省清单：只收不要外部素材、时间定得住的页 */
export const GALLERY_VIEWS = [
  gallery('pbr', 'pbr', 't=1'),
  gallery('pbr-sky', 'pbr', 't=1&env=sky&sky=1&ground=stone&ao=0.8'),
  gallery('pbr-wet', 'pbr', 't=1&ssr=1&vol=1&cascades=3'),
  gallery('nature-day', 'nature', 't=2&time=9.5&weather=clear'),
  gallery('nature-rain', 'nature', 't=2&time=15&weather=rain'),
  gallery('nature-night', 'nature', 't=2&time=21&weather=clear'),
  gallery('crowd', 'crowd', 't=1&n=120'),
  gallery('crowd-each', 'crowd', 't=1&n=60&body=mannequin&lights=64&cascades=2'),
  gallery('feedback', 'feedback', 't=2.5'),
  ...['smoke', 'fireball', 'brazier', 'blood', 'decals', 'fxmesh', 'debris', 'tint', 'bolt', 'heat'].map((fx) => gallery(`fx-${fx}`, 'fxlab', `fx=${fx}&t=0.6`)),
  gallery('ui', 'ui', 'at=0.4'),
  gallery('sprites', 'sprites', 't=1'),
];

/** 按清单拍一套，写进 dir：<名字>.png 和 meta.json。有一张没拍成就记下来，接着拍 */
export async function shoot({ root, app, views, dir, width, height, timeout, dist = false, say = (s) => console.error(s), open = openGame }) {
  mkdirSync(dir, { recursive: true });
  // 清掉上一次的图；目录里有别的东西又没有 meta.json，说明不是这个工具写的，不动它
  const old = readdirSync(dir);
  if (old.length > 0 && !old.includes('meta.json')) throw new Error(`${dir} 里有别的东西，不往里写：换一个 --tag 或 --out`);
  for (const f of old) if (f.endsWith('.png')) rmSync(join(dir, f));
  writeFileSync(join(dir, 'meta.json'), '{"done":false}'); // 拍到一半断掉的，下次认得出来
  const meta = { done: true, app, width, height, gpu: null, views: {} };
  const game = await open({ root, app, width, height, timeout, dist, path: null, what: `same ${app}`, say });
  try {
    for (const v of views) {
      const t0 = Date.now();
      const entry = (meta.views[v.name] = { path: v.path, error: null, problems: [] });
      try {
        const once = async () => {
          await game.open(v.path);
          if (v.js) await runJs(game.page, v.js);
          await settle(game.page);
          return snap(game.page, v.crop);
        };
        // 就绪以后浏览器或显卡才断的：从头再来一次
        const png = await once().catch((e) => {
          if (retryKind(e) === null) throw e;
          say(`${v.name}：${e.message.split('\n')[0]}——重新打开页面再拍`);
          return once();
        });
        const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        writeFileSync(join(dir, `${v.name}.png`), png);
        if (isFlat(data, info.channels)) entry.error = '整张只有一个颜色，多半没画出来';
        meta.gpu ??= await game.page.evaluate('navigator.gpu?.requestAdapter().then((a) => a && [a.info.vendor, a.info.architecture, a.info.device, a.info.description].filter(Boolean).join(" ")) ?? null');
      } catch (e) {
        entry.error = e?.message ?? String(e);
      }
      entry.problems = [...game.problems];
      say(`拍 ${v.name}${entry.error ? `：没拍成 ${entry.error.split('\n')[0]}` : ''}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
    }
  } finally {
    await game.close();
  }
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  return meta;
}

const readMeta = (dir) => {
  if (!existsSync(join(dir, 'meta.json'))) throw new Error(`这里没有拍好的一套：${dir}`);
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  if (!meta.done) throw new Error(`这一套没拍完：${dir}`);
  return meta;
};

/** 比两套（都是 shoot 写出来的目录）。names 不给 = 新的那套里的全部。标红的图写在 now 里 */
export async function compareSets(before, now, { names, mean = 0, over = 0, max = 0, big = 24 } = {}) {
  const a = readMeta(before), b = readMeta(now), warn = [];
  if (a.gpu !== b.gpu) warn.push(`两套不是同一块显卡拍的（${a.gpu} / ${b.gpu}），细小的差别不说明问题`);
  if (a.width !== b.width || a.height !== b.height) warn.push(`两套尺寸不一样（${a.width}x${a.height} / ${b.width}x${b.height}）`);
  const views = [];
  for (const name of names ?? Object.keys(b.views)) {
    const va = a.views[name], vb = b.views[name];
    const row = { name, same: false };
    views.push(row);
    rmSync(join(now, `${name}.diff.png`), { force: true });
    if (!va || !vb) {
      row.error = va ? '新的那套里没有' : '旧的那套里没有';
      continue;
    }
    if (va.path !== vb.path) warn.push(`${name} 两次的地址不一样：${va.path} / ${vb.path}`);
    const fresh = vb.problems.filter((p) => !va.problems.includes(p));
    if (fresh.length > 0) row.newProblems = fresh;
    if (va.error || vb.error) {
      row.error = [va.error && `旧的：${va.error}`, vb.error && `新的：${vb.error}`].filter(Boolean).join('；');
      continue;
    }
    const [pa, pb] = await Promise.all([before, now].map((d) => sharp(join(d, `${name}.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
    if (pa.info.width !== pb.info.width || pa.info.height !== pb.info.height) {
      row.error = `两张大小不一样（${pa.info.width}x${pa.info.height} / ${pb.info.width}x${pb.info.height}）`;
      continue;
    }
    const d = comparePixels(pa.data, pb.data, pa.info.channels, big);
    Object.assign(row, d, { same: d.mean <= mean && d.over <= over && d.max <= max });
    if (d.changed > 0) {
      row.diff = join(now, `${name}.diff.png`);
      await sharp(diffImage(pa.data, pb.data, pa.info.channels), { raw: { width: pa.info.width, height: pa.info.height, channels: 3 } }).png().toFile(row.diff);
    }
  }
  return { same: views.every((v) => v.same), warn, views };
}

async function main() {
  const args = readArgs(process.argv.slice(2), {
    app: process.env.SHOT_APP ?? 'gallery', list: undefined, only: undefined, query: undefined, root: undefined, with: undefined, tag: undefined, against: undefined, out: undefined,
    size: '1280x720', 'timeout-ms': '60000', dist: undefined, mean: '0', over: '0', max: undefined, big: '24',
  });
  const root = shotRoot(args.root, args.app), old = args.with === undefined ? null : shotRoot(args.with, args.app);
  if (args.with !== undefined && args.against !== undefined) throw new Error('--with 和 --against 只能给一个');
  if (!args.list && args.app !== 'gallery') throw new Error('只有陈列页有自带的清单，别的应用要给 --list');
  const list = args.list ? JSON.parse(readFileSync(resolve(args.list), 'utf8')) : GALLERY_VIEWS;
  const views = pickViews(list, args.only).map((v) => ({ ...v, path: addQuery(v.path ?? '/', args.query) }));
  const [width, height] = args.size.split('x').map(Number);
  // 放宽了平均差或比例、没提最大差的，最大差就不卡
  const loose = Number(args.mean) > 0 || Number(args.over) > 0;
  const limits = { mean: Number(args.mean), over: Number(args.over), max: args.max !== undefined ? Number(args.max) : loose ? 255 : 0, big: Number(args.big) };
  for (const [k, v] of Object.entries({ width, height, timeout: Number(args['timeout-ms']), ...limits })) if (!Number.isFinite(v)) throw new Error(`${k} 不是数`);
  const out = args.out ? resolve(args.out) : join(root, 'tools', 'shot', 'out', 'same');
  const nameTag = (t) => {
    if (!/^[\p{L}\p{N}_.-]+$/u.test(t) || /^\.+$/.test(t)) throw new Error(`标签不能当目录名：${t}`);
    return join(out, t);
  };
  const now = nameTag(args.tag ?? 'after');
  const before = args.with !== undefined ? nameTag('with') : args.against !== undefined ? nameTag(args.against) : null;
  if (before === now) throw new Error('两套的标签一样，后拍的会盖掉先拍的');
  if (args.against !== undefined) readMeta(before); // 没有就先说，别拍完一套才发现
  const common = { app: args.app, views, width, height, timeout: Number(args['timeout-ms']), dist: args.dist === 'true' };
  if (old !== null) await shoot({ ...common, root: old, dir: before });
  const meta = await shoot({ ...common, root, dir: now });
  if (before === null) {
    const failed = Object.entries(meta.views).filter(([, v]) => v.error).map(([name, v]) => ({ name, error: v.error }));
    console.log(JSON.stringify({ out: now, gpu: meta.gpu, shots: views.length, failed }, null, 2));
    return failed.length > 0 ? 2 : 0;
  }
  const result = await compareSets(before, now, { names: views.map((v) => v.name), ...limits });
  console.log(JSON.stringify({ before, now, gpu: meta.gpu, limits, ...result }, null, 2));
  return result.same ? 0 : 2;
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
