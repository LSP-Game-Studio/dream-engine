// 截图脚本共用的开页：排队拿号牌 → 起服务 → 开浏览器 → 等到显卡适配器 → 打开页面 → 等 __ready，中间的报错收着。
// 游戏自己的脚本也用它，不用每个脚本再抄一遍：
//
//   import { openGame } from '../../engine/tools/shot/open.mjs';
//   const game = await openGame({ app: 'web', path: '/?seed=7&t=3', width: 1280, height: 720 });
//   try {
//     await game.page.screenshot({ path: 'a.png' });
//     await game.open('/?seed=7&t=9');            // 同一个浏览器里换一个地址，等到就绪
//   } finally { await game.close(); }             // 一定要关：号牌、浏览器、服务都在它手里
//
// 选项（都可以不给）：
//   root      宿主仓库的根（下面有 apps/ 的那个目录）。缺省看环境变量 SHOT_ROOT，再没有就用 hostRoot()：
//             它取最外面那个工作区，引擎的检出放在别的仓库目录里面时会认成外面那个，这时要自己指定
//   app       apps/ 下的目录名（缺省 SHOT_APP 或 web）
//   path      打开的地址；null = 只把服务和浏览器备好，地址之后用 open() 给
//   width / height / scaleFactor / mobile / headed / device / rotate   见 browser.mjs 的 openBrowser（device 时不排队）
//   timeout   等就绪最多多少毫秒（缺省 60000）
//   dist      true = 看打包好的正式包（先打包），不跑源码
//   gpu       false = 页面不用 WebGPU，不等适配器
//   exclusive true = 占住这台渲染机器的全部号牌（量帧时间用）
//   before    (page) => …  每次有了新的一页、打开地址之前跑（装探针、造假手柄）
//   what      排队时给别人看的名字
//   say       打印进度（缺省写标准错误）
// 返回 { page, origin, root, url, problems, open(path), close() }：
//   - problems 是当前这一页的报错和警告（去重，最多 60 条）
//   - 浏览器断掉重开之后 page 是新的一页：每次都从 game.page 取，不要存起来
// 约定：
//   - 开发服务器的 5xx（源码编译不过）、页面抛错、__error 会马上报错退出，不等到超时
//   - 要不到适配器、显卡进程重启过、浏览器断线：自己重试，最多 retries 次（缺省 4）；别的错不重试
//   - 开发服务器不看文件变化：拍到一半有人改源码，不会把页面刷掉
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer, preview } from 'vite';
import { openBrowser } from './browser.mjs';
import { remoteHost } from './remote.mjs';
import { configLoaderOf, hostRoot } from './root.mjs';
import { slotGroup, takeSlot } from './src/lock.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 宿主仓库的根：给了就用给的（相对路径从当前目录算），再看 SHOT_ROOT，最后自己找。给了 app 就顺便查有没有这个应用 */
export function shotRoot(given, app) {
  const from = given ?? process.env.SHOT_ROOT;
  const root = from ? resolve(from) : hostRoot();
  if (!existsSync(join(root, 'apps'))) throw new Error(`${root} 下面没有 apps/：用 --root 或环境变量 SHOT_ROOT 指定放着 apps/ 的那个目录`);
  if (app !== undefined && !existsSync(join(root, 'apps', app, 'index.html'))) {
    const apps = readdirSync(join(root, 'apps')).filter((n) => existsSync(join(root, 'apps', n, 'index.html')));
    throw new Error(`${root} 下面没有应用 ${app}（有：${apps.join('、') || '无'}）。根目录认错了的话用 --root 或环境变量 SHOT_ROOT 指定`);
  }
  return root;
}

/** 页面自己报的错（抛错、__error、服务器的 5xx），和浏览器、隧道断了的错分开：游戏自己的"连接断开"不该当成浏览器断了 */
export class PageError extends Error {}

/** 这个错值不值得重试：'page' = 等一会儿重新打开就行；'browser' = 要换一个浏览器；null = 重试也没用 */
export function retryKind(error) {
  const message = error?.message ?? String(error);
  if (!(error instanceof PageError) && /Target closed|Session closed|Connection closed|Page crashed|detached|disconnected|ECONNRESET|WebSocket|浏览器没起来/i.test(message)) return 'browser';
  // 显卡进程重启过：旧的 GPU 实例都作废，要重新打开页面
  if (/external Instance|Instance dropped|GPU connection lost|显卡设备丢失|适配器|no.{0,20}adapter|adapter.{0,30}(null|unavailable|not (found|available))/i.test(message)) return 'page';
  // 开发服务器头一次见到某个依赖，重新打包了：旧地址作废，再开一次就好
  if (/Outdated Optimize Dep/i.test(message)) return 'page';
  return null;
}

/** 起服务：开发服务器，或者打包好的正式包。返回 { port, close() } */
async function serve({ root, app, dist }) {
  const dir = join(root, 'apps', app);
  const base = { root: dir, logLevel: 'error', ...configLoaderOf(dir) };
  const server = dist ? await preview({ ...base, preview: { port: 0, host: '127.0.0.1' } }) : await createServer({ ...base, server: { port: 0, host: '127.0.0.1', hmr: false, watch: null, forwardConsole: false } }); // 页面的报错已经收在 problems 里，不用 Vite 再转印一遍
  if (!dist) await server.listen();
  return { port: server.httpServer.address().port, close: () => server.close() };
}

/** 另开一页等到显卡适配器：浏览器刚起来、显卡正忙时会要不到。这一页的报错不算页面的 */
async function waitAdapter(browser, origin, limit) {
  const probe = await browser.newPage();
  try {
    // 只要一个本机地址下的空页（about:blank 里没有 navigator.gpu），不能真去开游戏
    await probe.setRequestInterception(true);
    probe.on('request', (q) => void q.respond({ status: 200, contentType: 'text/html', body: '<!doctype html>' }).catch(() => {}));
    await probe.goto(`${origin}/`);
    for (const end = Date.now() + limit; ; await sleep(500)) {
      const got = await probe.evaluate('navigator.gpu ? navigator.gpu.requestAdapter().then((a) => !!a, () => false) : null');
      if (got === null) throw new Error('这个浏览器没有 WebGPU');
      if (got) return;
      if (Date.now() > end) throw new Error('等不到显卡适配器');
    }
  } finally {
    await probe.close().catch(() => {});
  }
}

export async function openGame(o = {}) {
  const { app = process.env.SHOT_APP ?? 'web', path = '/', width = 1600, height = 900, timeout = 60_000, dist = false, gpu = true, retries = 4, say = (s) => console.error(s) } = o;
  // 测试里换成假的浏览器、服务和排队
  const { launch = openBrowser, start = serve, slot = takeSlot, adapter = waitAdapter, pause = sleep } = o.deps ?? {};
  const root = shotRoot(o.root, app);
  const problems = [];
  let held = null, server = null, target = null, origin = null, url = null, fail = null, closed = false;

  const note = (s) => {
    if (problems.length < 60 && !problems.includes(s)) problems.push(s);
  };
  const drop = async () => {
    const t = target;
    target = null;
    await t?.close().catch(() => {});
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    await drop();
    await server?.close().catch(() => {});
    held?.release();
  };

  /** 开浏览器、等适配器、给新页接上收报错的 */
  async function connect() {
    target = await launch({ device: o.device, rotate: o.rotate, width, height, scaleFactor: o.scaleFactor ?? 1, mobile: o.mobile, headed: o.headed });
    origin = await target.origin(server.port);
    const page = target.page;
    if (gpu) {
      await adapter(page.browser(), origin, 30_000);
      await page.bringToFront(); // 后台的页面不跑动画帧
    }
    page.on('console', (m) => {
      if (['error', 'warn', 'warning'].includes(m.type())) note(`[${m.type()}] ${m.text().slice(0, 800)}`);
    });
    page.on('pageerror', (e) => {
      const text = e?.message ?? String(e);
      note(`[pageerror] ${text}`);
      if (!/ResizeObserver loop/.test(text)) fail?.(new PageError(`页面抛错：${text}`));
    });
    page.on('error', (e) => fail?.(e)); // 整页崩了
    page.on('response', (q) => {
      if (q.status() < 500) return;
      const stop = fail; // 读正文要一会儿，别把错记到下一次打开头上
      q.text().then(
        (t) => stop?.(new PageError(`${q.status()} ${q.url()}\n${q.status() === 504 ? 'Outdated Optimize Dep ' : ''}${t.replace(/<[^>]+>/g, '').trim().slice(0, 800)}`)),
        () => stop?.(new PageError(`${q.status()} ${q.url()}`)),
      );
    });
    await o.before?.(page);
  }

  async function visit(to) {
    if (target && target.page.browser().connected === false) await drop();
    if (!target) {
      try {
        await connect();
      } catch (e) {
        await drop(); // 接到一半的浏览器没有收报错的，不能留着用
        throw e;
      }
    }
    const page = target.page;
    problems.length = 0;
    url = `${origin}${to}`;
    const broken = new Promise((_, no) => (fail = no));
    broken.catch(() => {});
    try {
      const ready = (async () => {
        await page.goto(url, { waitUntil: 'load', timeout });
        await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout });
      })();
      ready.catch(() => {});
      await Promise.race([broken, ready]);
      const error = await page.evaluate('window.__error ?? null');
      if (error !== null) throw new PageError(error);
    } finally {
      fail = null;
    }
  }

  async function open(to) {
    if (closed) throw new Error('已经关掉了');
    for (let k = 0; ; k++) {
      try {
        await visit(to);
        return;
      } catch (e) {
        const text = e?.message ?? String(e);
        // 显卡进程一断，页面里先冒出来的可能是随便哪一句报错：前后收到过断线的话也算断线
        const kind = retryKind(e) ?? (problems.some((p) => retryKind(new PageError(p))) ? 'page' : null);
        if (kind === null || k >= retries) {
          const late = e?.name === 'TimeoutError' ? `等了 ${timeout / 1000} 秒，页面没有置 __ready，也没有置 __error` : text;
          const more = problems.filter((p) => !p.includes(text)).slice(0, 5);
          throw new Error([`${to}：${late}`, ...more].join('\n'), { cause: e });
        }
        say(`${to}：${text.split('\n')[0].slice(0, 200)}——第 ${k + 1} 次重试`);
        // 重新打开两次还不行，就连浏览器一起换
        if (kind === 'browser' || k >= 2) await drop();
        await pause(kind === 'browser' ? 2500 : 5000);
      }
    }
  }

  try {
    if (!o.device) held = await slot({ group: slotGroup(o.headed ? null : remoteHost()), what: o.what ?? `${app} ${path ?? ''}`.trim(), exclusive: o.exclusive, say });
    server = await start({ root, app, dist });
    if (path !== null) await open(path);
  } catch (e) {
    await close();
    throw e;
  }
  return {
    get page() {
      return target?.page ?? null;
    },
    get origin() {
      return origin;
    },
    get url() {
      return url;
    },
    root,
    problems,
    open,
    close,
  };
}

/** 这几个命令行工具共用的参数读法：--名字 值；后面没有值的算 'true' */
export function readArgs(argv, defaults = {}) {
  const args = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`看不懂的参数：${argv[i]}`);
    const key = argv[i].slice(2), next = argv[i + 1];
    if (!(key in args)) throw new Error(`没有这个选项：--${key}（有：${Object.keys(args).map((k) => `--${k}`).join(' ')}）`);
    if (next === undefined || next.startsWith('--')) args[key] = 'true';
    else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

/** 截一张：crop [x, y, 宽, 高]（CSS 像素）。截完再看一眼 __error——画着画着才出的错也算 */
export async function snap(page, crop) {
  const png = Buffer.from(await page.screenshot({ type: 'png', ...(crop ? { clip: { x: crop[0], y: crop[1], width: crop[2], height: crop[3] } } : {}) }));
  const error = await page.evaluate('window.__error ?? null');
  if (error !== null) throw new PageError(error);
  return png;
}

/** 等页面把手上的画完：页面给了 __game.settle 就等它，再过两帧 */
export const settle = (page) => page.evaluate('(async () => { await window.__game?.settle?.(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))); })()');

/** 在页面里跑清单上的一段 js：g = window.__game，可以 await，返回值带回来 */
export const runJs = (page, js) => page.evaluate(`(async (g) => { ${js}\n })(window.__game)`);

/** 按 --only a,b 挑，并查清单写得对不对：名字要有、能当文件名、不重复（只差大小写也算重复：Windows 和 macOS 上是同一个文件），也不和工具自己写的图撞名 */
export function pickViews(list, only) {
  if (!Array.isArray(list) || list.length === 0) throw new Error('清单是空的');
  const seen = new Map(); // 小写的名字 → 清单里的写法
  for (const v of list) {
    if (typeof v.name !== 'string' || !/^[\p{L}\p{N}_.-]+$/u.test(v.name)) throw new Error(`清单里的名字不能当文件名：${JSON.stringify(v.name)}`);
    const key = v.name.toLowerCase();
    if (key === '_sheet' || key.endsWith('.diff')) throw new Error(`清单里不能叫 ${v.name}：_sheet 是总览，结尾 .diff 是标红的对比图`);
    if (seen.has(key)) throw new Error(`清单里有两项都叫 ${v.name}${seen.get(key) === v.name ? '' : `（另一项写作 ${seen.get(key)}，只差大小写，会存成同一个文件）`}`);
    seen.set(key, v.name);
  }
  if (!only) return list;
  const want = only.split(','), names = [...seen.values()];
  for (const n of want) if (!names.includes(n)) throw new Error(`清单里没有 ${n}（有：${names.join('、')}）`);
  return list.filter((v) => want.includes(v.name));
}

/** 在地址后面再加几个参数（同名的盖掉）：addQuery('/?a=1', 'taa=0&dr=0') */
export function addQuery(path, extra) {
  if (!extra) return path;
  const u = new URL(path, 'http://x');
  for (const [k, v] of new URLSearchParams(extra.replaceAll(',', '&'))) u.searchParams.set(k, v);
  return `${u.pathname}${u.search}${u.hash}`;
}
