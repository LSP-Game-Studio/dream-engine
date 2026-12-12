// 界面换屏压测（陈列页 ?page=ui&churn=1）：无头 Chrome、CPU 降速 4 倍、像素比 2.6、手机横屏的视口，跑 30 秒，打一张表：
// JS 超过 33 / 50 毫秒的帧数、最差的一帧、一共画了几张小图（2D 画布写字）、传了多少图集字节、重排几次、回到看过的屏时画了几张。
//   node apps/gallery/qa/ui-churn.mjs [--seconds 30] [--dpr 2.6] [--size 915x412] [--throttle 4] [--query period=1000,budget=4] [--json 输出路径]
// 口径：JS 是页面每帧回调里（ui.update + draw + submit + render）量的毫秒；预热 2 秒（管线编好）之后清零再攒。
// 量的时候别同时跑别的重活：降速是按比例的，机器忙的时候数字会偏大。表也写一份 JSON 到 tools/shot/out/ui-churn/（不入库）。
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
const seconds = Number(opt('seconds', '30'));
const dpr = Number(opt('dpr', '2.6'));
const [vw, vh] = opt('size', '915x412').split('x').map(Number);
const throttle = Number(opt('throttle', '4'));
const extra = opt('query', '')
  .split(',')
  .filter(Boolean)
  .map((kv) => `&${kv}`)
  .join('');
const outDir = join(root, 'tools', 'shot', 'out', 'ui-churn');
mkdirSync(outDir, { recursive: true });
const jsonOut = opt('json', join(outDir, `churn${extra.replace(/[&=,]/g, '_')}.json`));

const appDir = join(root, 'apps', 'gallery');
const server = await createServer({ root: appDir, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: { ignored: ['**/*'] } }, ...configLoaderOf(appDir) });
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  protocolTimeout: 300000,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-gpu-sandbox', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  defaultViewport: { width: vw, height: vh, deviceScaleFactor: dpr },
});

let failed = false;
let summary = null;
try {
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warn') errs.push(m.text().slice(0, 200));
  });
  const url = `${base}/?page=ui&bare=1&churn=1${extra}`;
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: 120000 });
  const error = await page.evaluate('window.__error ?? null');
  if (error) throw new Error(`页面报错：${error}`);
  const cdp = await page.createCDPSession();
  // 降速真的生效了吗：同一段空转量两次（降速前、后），打出比值
  const spin = () =>
    page.evaluate(() => {
      const t = performance.now();
      let x = 0;
      for (let i = 0; i < 2e7; i++) x = (x + i * 7) % 1000003;
      return [performance.now() - t, x];
    });
  const [plain] = await spin();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  const [slowed] = await spin();
  console.log(`降速校验：同一段空转 ${plain.toFixed(0)} ms → ${slowed.toFixed(0)} ms（×${(slowed / plain).toFixed(1)}）`);
  summary = await page.evaluate(async (ms) => {
    await new Promise((r) => setTimeout(r, 2000));
    const c = window.__churn;
    c.reset();
    await new Promise((r) => setTimeout(r, ms));
    const f = c.frames.slice();
    const js = f.map((x) => x.js);
    const worst = f.reduce((a, b) => (b.js > a.js ? b : a), f[0]);
    const revisits = f.filter((x) => x.revisit);
    const firsts = f.filter((x) => x.switched && !x.revisit);
    return {
      frames: f.length,
      over33: js.filter((x) => x > 33).length,
      over50: js.filter((x) => x > 50).length,
      worst: worst.js,
      worstPainted: worst.painted,
      worstUpload: worst.upload,
      p50: js.slice().sort((a, b) => a - b)[Math.floor(js.length / 2)],
      top: f
        .map((x, i) => ({ i, ...x, js: Math.round(x.js * 10) / 10, gap: Math.round(x.gap) }))
        .sort((a, b) => b.js - a.js)
        .slice(0, 5),
      switches: f.filter((x) => x.switched).length,
      revisitPaintsMax: revisits.reduce((a, x) => Math.max(a, x.painted), 0),
      revisitJsMax: revisits.reduce((a, x) => Math.max(a, x.js), 0),
      firstVisitJsMax: firsts.reduce((a, x) => Math.max(a, x.js), 0),
      paints: c.paints,
      paintMs: c.paintMs,
      uploadBytes: c.uploadBytes,
      maxUpload: c.maxUpload,
      repacks: c.repacks,
      evictions: c.evictions,
      grows: c.grows,
      atlasSize: c.atlasSize,
    };
  }, seconds * 1000);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  if (errs.length > 0) {
    failed = true;
    console.log('报错 / 警告', errs.slice(0, 5));
  }
  await page.close();
} finally {
  await browser.close();
  await server.close();
}
const s = summary;
const kb = (b) => `${(b / 1024).toFixed(0)} KB`;
console.log(`界面换屏压测 ${seconds} 秒 · CPU 降速 ${throttle}× · 像素比 ${dpr} · ${vw}×${vh}${extra}`);
const rows = [
  ['帧数', s.frames],
  ['JS > 33 ms 的帧', s.over33],
  ['JS > 50 ms 的帧', s.over50],
  ['最差一帧 JS', `${s.worst.toFixed(1)} ms（那一帧画 ${s.worstPainted} 张、传 ${kb(s.worstUpload)}）`],
  ['JS 中位数', `${s.p50.toFixed(1)} ms`],
  ['换屏次数', s.switches],
  ['回到看过的屏：那一帧最多画几张', s.revisitPaintsMax],
  ['回到看过的屏：最差 JS', `${s.revisitJsMax.toFixed(1)} ms`],
  ['第一次进屏：最差 JS', `${s.firstVisitJsMax.toFixed(1)} ms`],
  ['一共画的小图', s.paints],
  ['画小图的时间合计', `${s.paintMs.toFixed(0)} ms`],
  ['图集上传合计', kb(s.uploadBytes)],
  ['单帧最大上传', kb(s.maxUpload)],
  ['重排', s.repacks],
  ['挤掉（evict）', s.evictions],
  ['加大', s.grows],
  ['图集边长', s.atlasSize],
];
for (const [k, v] of rows) console.log(`${k}\t${v}`);
console.log('最慢的五帧（帧号、JS 毫秒、画几张、传多少字节、是不是换屏 / 回到看过的屏）');
for (const t of s.top) console.log(`  #${t.i}\t${t.js} ms\t画 ${t.painted}\t传 ${t.upload}\t${t.switched ? (t.revisit ? '回到看过的屏' : '第一次进屏') : ''}`);
writeFileSync(jsonOut, JSON.stringify({ seconds, dpr, size: [vw, vh], throttle, extra, at: new Date().toISOString(), ...s }, null, 2));
console.log(`JSON：${jsonOut}`);
process.exit(failed ? 1 : 0);
