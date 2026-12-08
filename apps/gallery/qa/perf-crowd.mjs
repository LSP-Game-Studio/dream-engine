// 人群压测（陈列页 ?page=crowd）：无头 Chrome 1920×1080 依次打开每个（mode, n），预热之后逐帧攒若干秒，打一张表。
//   node apps/gallery/qa/perf-crowd.mjs [--modes each,shared,half,rigid] [--n 100,300,600,1000,2000,4000] [--seconds 6]
//                                       [--body figure|mannequin|swordsman] [--query shadow=0,outline=0,k=16] [--json 输出路径]
// 口径：CPU 各项是每帧的 平均/p50（毫秒），合计是 平均/p50/p99；显卡是 timestamp-query 的整帧（读回是异步的，不是每帧都有）；
// 上传是 render 里 writeBuffer 每帧的字节（关节矩阵 / 实例）。显卡帧时间受同机别的程序影响，量的时候别同时跑别的重活。
// 表也写一份 JSON 到 tools/shot/out/crowd/（不入库）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { configLoaderOf, hostRoot } from '../../../tools/shot/root.mjs';

const root = hostRoot();
const require = createRequire(join(root, 'tools', 'shot', 'package.json'));
const puppeteer = require('puppeteer-core');
const { createServer } = require('vite');

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const modes = opt('modes', 'each,shared,half,rigid').split(',');
const counts = opt('n', '100,300,600,1000,2000,4000').split(',').map(Number);
const seconds = Number(opt('seconds', '6'));
const body = opt('body', 'figure');
const extra = opt('query', '')
  .split(',')
  .filter(Boolean)
  .map((kv) => `&${kv}`)
  .join('');
const outDir = join(root, 'tools', 'shot', 'out', 'crowd');
mkdirSync(outDir, { recursive: true });
const jsonOut = opt('json', join(outDir, `perf-${body}${extra.replace(/[&=,]/g, '_')}.json`));

const appDir = join(root, 'apps', 'gallery');
// 不要热更新：量的时候别人改了 apps/ 下的文件，页面会整页重载，那一格就白量了
const server = await createServer({ root: appDir, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: { ignored: ['**/*'] } }, ...configLoaderOf(appDir) });
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  protocolTimeout: 300000,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-gpu-sandbox', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=1920,1080'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
});

const f = (x, d = 2) => (x === undefined || x === null ? '—' : x.toFixed(d));
const ap = (s) => `${f(s.avg)}/${f(s.p50)}`;
const rows = [];
console.log(`人群压测 body=${body}${extra} 每格 ${seconds} 秒（CPU 毫秒 平均/p50；合计 平均/p50/p99）`);
console.log(['mode', 'n', 'sample', 'palette', 'feed', 'upload', 'render', 'other', 'total(avg/p50/p99)', 'interval', 'gpu(avg/p50)', 'jointsKB', 'instKB', 'draws', 'shadowDraws', 'Mtris', 'frames'].join('\t'));
let failed = false;
try {
  for (const mode of modes) {
    for (const n of counts) {
      const page = await browser.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errs.push(m.text().slice(0, 200));
      });
      await page.goto(`${base}/?page=crowd&bare=1&mode=${mode}&n=${n}&body=${body}${extra}`, { waitUntil: 'load' });
      await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: 120000 });
      const error = await page.evaluate('window.__error ?? null');
      if (error) {
        console.log(`${mode}\t${n}\t报错 ${error}`);
        failed = true;
        await page.close();
        continue;
      }
      // 预热两秒（管线编好、缓冲长到位），清零再攒。页面中途重载了（执行环境没了）就整格重来一次
      const measure = () =>
        page.evaluate(async (ms) => {
          await new Promise((r) => setTimeout(r, 2000));
          window.__crowd.reset();
          await new Promise((r) => setTimeout(r, ms));
          return window.__crowd.summary();
        }, seconds * 1000);
      let s;
      try {
        s = await measure();
      } catch (e) {
        console.log(`   ${mode} ${n} 重来：${String(e).slice(0, 120)}`);
        await page.goto(`${base}/?page=crowd&bare=1&mode=${mode}&n=${n}&body=${body}${extra}`, { waitUntil: 'load' });
        await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: 120000 });
        s = await measure();
      }
      const c = s.cpu;
      const kb = (key) => f((s.uploadBytesPerFrame[key] ?? 0) / 1024, 0);
      const row = { mode, n, ...s };
      rows.push(row);
      console.log(
        [mode, n, ap(c.sample), ap(c.palette), ap(c.feed), ap(c.upload), ap(c.render), ap(c.other), `${f(c.total.avg)}/${f(c.total.p50)}/${f(c.total.p99)}`, ap(c.interval), s.gpu.samples ? ap(s.gpu) : '—', kb('joints'), kb('instances'), s.drawCalls, s.shadowDraws, f(s.triangles / 1e6), s.frames].join('\t'),
      );
      if (errs.length > 0) {
        failed = true;
        console.log('   报错', errs.slice(0, 3));
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(jsonOut, JSON.stringify({ body, extra, seconds, at: new Date().toISOString(), rows }, null, 2));
console.log(`JSON：${jsonOut}`);
process.exit(failed ? 1 : 0);
