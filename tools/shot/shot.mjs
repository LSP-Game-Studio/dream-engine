// 截图自检：起一个 Vite 开发服务器，用本机 Chrome/Edge 无头打开页面，
// 等页面置 window.__ready（或 window.__error），截图并输出 JSON 结果。
//
// 用法：
//   node tools/shot/shot.mjs --app gallery --path "/?page=pbr&bare=1&t=1" --out tools/shot/out/pbr.png   （--app 缺省是 web；环境变量 SHOT_APP 可以换缺省）
//   node tools/shot/shot.mjs --app web --out tools/shot/out/web.png   （--app 是宿主仓库 apps/ 下的目录名）
//   node tools/shot/shot.mjs --url https://example.pages.dev/?page=pbr --out tools/shot/out/deployed.png   （不起 Vite，直接打开地址）
//   陈列页的简写：--page pbr --query t=1,outline=hull   → --path "/?page=pbr&bare=1&t=1&outline=hull"，缺省输出 tools/shot/out/<页>.png
//     （Windows 上 pnpm 经 cmd 转发参数，地址里的 & 会被 cmd 当成命令分隔符；--query 里用逗号分隔就不用操心引号）
//   可选：--path "/?scene=x"  --size 1600x900  --wait-ms 500  --timeout-ms 30000  --headed
//   真机：--device 在 USB 上的安卓手机的 Chrome 里打开（见 device.mjs；--size 不起作用，画多大由手机定）
//         --rotate landscape|portrait 锁屏幕朝向（用完放回去）  --screen 截整块屏幕（含系统栏和地址栏）而不只是页面
//
// 约定：页面在首帧画完后设置 window.__ready = true；失败时设置 window.__error = '原因'。
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openBrowser } from './browser.mjs';
import { screencap } from './device.mjs';
import { configLoaderOf, hostRoot } from './root.mjs';
import { createServer } from 'vite';

const root = hostRoot();

function parseArgs(argv) {
  const args = { app: process.env.SHOT_APP ?? 'web', path: '/', 'wait-ms': '0', 'timeout-ms': '30000' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = 'true';
    else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
// 手机的页（参数里有 phone=1）缺省按手机横屏截：852 × 393、3 倍像素；不然页面把画布缩成手机大小、只占大视口的左上角
const phoneShot = args.size === undefined && /(^|[,&?])phone=1($|[,&])/.test(`${args.query ?? ''}&${args.path}`);
const [width, height] = (args.size ?? (phoneShot ? '852x393' : '1600x900')).split('x').map(Number);
const scaleFactor = phoneShot ? 3 : 1;
if (args.page !== undefined) {
  const q = new URLSearchParams({ page: args.page, bare: '1' });
  for (const kv of (args.query ?? '').split(/[,&]/)) {
    if (kv === '') continue;
    const i = kv.indexOf('=');
    q.set(i < 0 ? kv : kv.slice(0, i), i < 0 ? '' : kv.slice(i + 1));
  }
  args.path = `/?${q.toString()}`;
}
const out = resolve(root, args.out ?? `tools/shot/out/${args.page ?? args.app}.png`);
// --app 指的是 apps/<名字>；没有这个应用就直接说清楚有哪些，别让 Vite 对着一个空目录起服务器
if (!args.url && !existsSync(join(root, 'apps', args.app, 'index.html'))) {
  const apps = existsSync(join(root, 'apps')) ? readdirSync(join(root, 'apps')).filter((n) => existsSync(join(root, 'apps', n, 'index.html'))) : [];
  console.error(`没有这个应用：apps/${args.app}。现有：${apps.join('、') || '（无）'}`);
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });

const device = args.device === 'true';
const result = { url: args.url ?? null, out, ready: false, error: null, console: [] };
let exitCode = 0;
let server = null;
let target = null;
try {
  target = await openBrowser({ device, rotate: args.rotate, width, height, scaleFactor, mobile: phoneShot, headed: args.headed === 'true' });
  if (target.device) result.device = target.device;
  // --url 给了完整地址就直接打开它（构建产物的预览服务器、已部署的站点），不起 Vite
  let url = args.url;
  if (!url) {
    server = await createServer({
      root: join(root, 'apps', args.app),
      logLevel: 'error',
      server: { port: 0, host: '127.0.0.1' },
      ...configLoaderOf(join(root, 'apps', args.app)),
    });
    await server.listen();
    url = `${await target.origin(server.httpServer.address().port)}${args.path}`;
  }
  result.url = url;
  const page = target.page;
  page.on('console', (m) => {
    // puppeteer 报警告的类型是 'warn'（老版本是 'warning'）：两个都收
    if (m.type() === 'error' || m.type() === 'warn' || m.type() === 'warning') result.console.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => result.console.push(`[pageerror] ${e.message}`));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', {
    timeout: Number(args['timeout-ms']),
  });
  result.ready = await page.evaluate('window.__ready === true');
  result.error = await page.evaluate('window.__error ?? null');
  const waitMs = Number(args['wait-ms']);
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  if (device && args.screen === 'true') writeFileSync(out, screencap());
  else await page.screenshot({ path: out });
  if (!result.ready) exitCode = 2;
} catch (e) {
  result.error = String(e);
  exitCode = 1;
} finally {
  await target?.close().catch(() => {});
  await server?.close();
}
console.log(JSON.stringify(result, null, 2));
process.exit(exitCode);
