// 分镜：把游戏冻结在某个 tick，逐 tick 单步（window.__game.step），每到指定的偏移截一张，拼成一张图。
// 用来对着看"出手 → 命中 → 收招"这几帧里动作、刀光、数字、顿帧是不是对得上。
//
// 用法：
//   node tools/shot/sheet.mjs --path "/?auto=1&seed=1&mute=1&until=hit" --offsets -12,-8,-4,0,3,8 --out tools/shot/out/slice/sheet.png
//   可选：--app web（缺省）  --crop 640x480（每格从画面正中裁多大，缺省 640x480；主角总在画面正中）
//         --cols 3  --size 1600x900  --url <完整地址>（不起 Vite）  --timeout-ms 60000
// 偏移相对于地址冻结的那个 tick（?tick=N 或 ?until=<时刻>）。负偏移 = 先重新打开停在更早的 tick，再往后单步，
// 所以整条分镜是同一局、同一段连续的画面。每格左上角标着 tick。
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { configLoaderOf, hostRoot } from './root.mjs';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp'; // 仓库根的开发依赖（tools/assets 也用它），这里不另外声明
import { createServer } from 'vite';

const root = hostRoot();

function parseArgs(argv) {
  const args = { app: 'web', path: '/', size: '1600x900', crop: '640x480', cols: '3', offsets: '0', 'timeout-ms': '60000' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    // 偏移可以是负数开头（-12,-8）：只有 "--" 开头的才算下一个选项
    if (next === undefined || next.startsWith('--')) args[a.slice(2)] = 'true';
    else {
      args[a.slice(2)] = next;
      i++;
    }
  }
  return args;
}

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('找不到 Chrome 或 Edge，请设置环境变量 CHROME_PATH');
  return found;
}

const args = parseArgs(process.argv.slice(2));
const [width, height] = args.size.split('x').map(Number);
const [cropW, cropH] = args.crop.split('x').map(Number);
const cols = Number(args.cols);
const offsets = args.offsets.split(',').map(Number).sort((a, b) => a - b);
const out = resolve(root, args.out ?? 'tools/shot/out/sheet.png');
mkdirSync(dirname(out), { recursive: true });

let server = null;
let base = args.url;
if (!base) {
  server = await createServer({ root: join(root, 'apps', args.app), logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, ...configLoaderOf(join(root, 'apps', args.app)) });
  await server.listen();
  base = `http://127.0.0.1:${server.httpServer.address().port}${args.path}`;
}

const browser = await puppeteer.launch({
  executablePath: findBrowser(),
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-gpu-sandbox', `--window-size=${width},${height}`],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
});

const result = { url: base, out, ticks: [], error: null, console: [] };
let exitCode = 0;
try {
  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') result.console.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => result.console.push(`[pageerror] ${e.message}`));
  const open = async (url) => {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: Number(args['timeout-ms']) });
    const error = await page.evaluate('window.__error ?? null');
    if (error !== null) throw new Error(error);
    return page.evaluate('window.__game.tick');
  };
  const settle = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))))');

  // 第一遍：地址冻结在哪个 tick
  let tick = await open(base);
  const anchor = tick;
  const first = anchor + offsets[0];
  if (first < anchor) {
    // 要从更早的 tick 开始：同样的参数，把冻结点换成 ?tick=
    const u = new URL(base);
    for (const k of ['until', 'skip', 'after', 'demo', 'tick']) u.searchParams.delete(k);
    const demo = new URL(base).searchParams.get('demo');
    if (demo !== null) throw new Error('负偏移不能和 ?demo= 一起用：把 demo 展开成具体参数再给');
    u.searchParams.set('tick', String(Math.max(0, first)));
    tick = await open(u.toString());
  }

  const cells = [];
  for (const offset of offsets) {
    const target = Math.max(0, anchor + offset);
    if (target > tick) {
      await page.evaluate(`window.__game.step(${target - tick})`);
      await page.waitForFunction(`window.__game.tick >= ${target}`, { timeout: Number(args['timeout-ms']) });
      tick = target;
    }
    await settle();
    const shot = await page.screenshot({ type: 'png' });
    const left = Math.max(0, Math.round((width - cropW) / 2));
    const top = Math.max(0, Math.round((height - cropH) / 2));
    const label = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${cropW}" height="${cropH}"><rect x="0" y="0" width="150" height="26" fill="#1c1c1c" fill-opacity="0.8"/>` +
        `<text x="8" y="19" font-family="Consolas, monospace" font-size="16" fill="#ede3cf">tick ${tick} (${offset >= 0 ? '+' : ''}${offset})</text></svg>`,
    );
    cells.push(await sharp(shot).extract({ left, top, width: Math.min(cropW, width), height: Math.min(cropH, height) }).composite([{ input: label, left: 0, top: 0 }]).png().toBuffer());
    result.ticks.push(tick);
  }

  const rows = Math.ceil(cells.length / cols);
  const gap = 4;
  await sharp({ create: { width: cols * cropW + (cols - 1) * gap, height: rows * cropH + (rows - 1) * gap, channels: 3, background: '#1c1c1c' } })
    .composite(cells.map((input, i) => ({ input, left: (i % cols) * (cropW + gap), top: Math.floor(i / cols) * (cropH + gap) })))
    .png()
    .toFile(out);
} catch (e) {
  result.error = String(e);
  exitCode = 1;
} finally {
  await browser.close();
  await server?.close();
}
console.log(JSON.stringify(result, null, 2));
process.exit(exitCode);
