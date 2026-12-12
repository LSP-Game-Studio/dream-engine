// 多语言：在页面上查"这种语言下屏幕上还有没有源语言的文字"。在宿主仓库的根上跑：
//   node engine/tools/i18n/probe.mjs --lang en --path "/?seed=7&at=30" [--path "/?…"] [--app web] [--wait-ms 2000] [--act "<页面里跑的脚本>"] [--out tools/shot/out/i18n]
//   node engine/tools/i18n/probe.mjs --lang en --url https://example.app/ …      （不起 Vite，查已经部署的站）
// 每个地址：带上 lang=<语言> 打开，等页面置 window.__ready，再等 --wait-ms，（给了 --act 就跑它：点开菜单、快进到某一刻），然后收三样东西：
//   canvas  画到 2D 画布上的文字里含源语言文字的（引擎的界面、标签、飘字都是先把字画到 2D 画布再传给显卡——打开页面之前就把
//           fillText / strokeText 包了一层；图集是一个字一个字画的，所以这里多半是单个的字，看 missing 找整句）
//   dom     页面上（标题、正文、按钮的提示）含源语言文字的
//   missing 页面报的漏翻的原文：游戏在启动时放一个 window.__i18n = { language, missing }（都是函数，见 @dream/i18n），这里读它
// 切换语言的按钮上写的是各语言自己的名字（"中文"、"日本語"，见 @dream/i18n 的 languageName），那不是没翻的字：
//   整个名字从文字里去掉再查；图集一个字一个字画，所以单独的一个"中"、一个"文"也不算。
// 截图存到 --out（<序号>-<语言>.png）。三样都空才算过；有一样不空退出码是 1（页面没准备好是 2）。
// 后台线程里画的字（OffscreenCanvas 在 Worker 里）这里看不到。
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { openBrowser } from '../shot/browser.mjs';
import { configLoaderOf, hostRoot } from '../shot/root.mjs';

const root = hostRoot();
const argv = process.argv.slice(2);
const many = (k) => argv.flatMap((a, i) => (a === `--${k}` && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
const one = (k, d) => many(k)[0] ?? d;
const lang = one('lang', 'en');
const app = one('app', process.env.SHOT_APP ?? 'web');
const paths = many('url').length ? many('url') : many('path').length ? many('path') : ['/'];
const direct = many('url').length > 0;
const out = resolve(root, one('out', 'tools/shot/out/i18n'));
const [width, height] = one('size', '1600x900').split('x').map(Number);
mkdirSync(out, { recursive: true });

// 各语言自己的名字里含中日韩文字的那几个（和 packages/i18n/src/index.ts 的 NATIVE_NAMES 对应；那边添了这样的语言，这里也添）
const NATIVE_NAMES = ['中文', '日本語'];
// 页面里用的判断：去掉这些名字之后还有没有中日韩文字。single = 画布上的串（单个的字是图集在画，名字里的字单独出现也不算）
const RESIDUE = `(() => {
  const CJK = /[\\u3400-\\u9fff\\uf900-\\ufaff]/;
  const names = ${JSON.stringify(NATIVE_NAMES)};
  const chars = new Set(names.join(''));
  return (text, single) => {
    if (!CJK.test(text)) return false;
    if (single && text.length === 1 && chars.has(text)) return false;
    let rest = text;
    for (const n of names) rest = rest.split(n).join('');
    return CJK.test(rest);
  };
})()`;

// 打开页面之前装进去：记下画到 2D 画布上的、含中日韩文字的串
const HOOK = `(() => {
  const residue = ${RESIDUE};
  const seen = (window.__i18nCanvasText = new Set());
  const wrap = (proto) => {
    if (!proto) return;
    for (const name of ['fillText', 'strokeText']) {
      const orig = proto[name];
      proto[name] = function (text, ...rest) {
        if (typeof text === 'string' && residue(text, true) && seen.size < 2000) seen.add(text);
        return orig.call(this, text, ...rest);
      };
    }
  };
  wrap(globalThis.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype);
  wrap(globalThis.OffscreenCanvasRenderingContext2D && OffscreenCanvasRenderingContext2D.prototype);
})();`;

const COLLECT = `(() => {
  const residue = ${RESIDUE};
  const dom = new Set();
  const add = (s) => { for (const line of String(s ?? '').split('\\n')) { const t = line.trim(); if (t && residue(t, false)) dom.add(t.slice(0, 120)); } };
  add(document.title);
  add(document.body ? document.body.innerText : '');
  for (const el of document.querySelectorAll('[title],[placeholder],[aria-label],[alt]')) for (const a of ['title', 'placeholder', 'aria-label', 'alt']) add(el.getAttribute(a));
  const i18n = window.__i18n;
  return {
    canvas: [...(window.__i18nCanvasText ?? [])],
    dom: [...dom],
    language: i18n && typeof i18n.language === 'function' ? i18n.language() : null,
    missing: i18n && typeof i18n.missing === 'function' ? i18n.missing() : null,
  };
})()`;

const withLang = (u) => (/[?&]lang=/.test(u) ? u : `${u}${u.includes('?') ? '&' : '?'}lang=${lang}`);

let server = null;
let target = null;
const results = [];
let exitCode = 0;
try {
  target = await openBrowser({ width, height, headed: argv.includes('--headed') });
  let origin = '';
  if (!direct) {
    server = await createServer({ root: join(root, 'apps', app), logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, ...configLoaderOf(join(root, 'apps', app)) });
    await server.listen();
    origin = target.origin(server.httpServer.address().port);
  }
  const page = target.page;
  await page.evaluateOnNewDocument(HOOK);
  const consoleLines = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warn' || m.type() === 'warning') consoleLines.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleLines.push(`[pageerror] ${e.message}`));
  for (const [i, p] of paths.entries()) {
    const url = withLang(direct ? p : `${origin}${p}`);
    const r = { url, ready: false, error: null, canvas: [], dom: [], language: null, missing: null, act: null, console: [], shot: join(out, `${String(i + 1).padStart(2, '0')}-${lang}.png`) };
    consoleLines.length = 0;
    try {
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: Number(one('timeout-ms', '30000')) });
      r.ready = await page.evaluate('window.__ready === true');
      r.error = await page.evaluate('window.__error ?? null');
      await new Promise((res) => setTimeout(res, Number(one('wait-ms', '1500'))));
      const act = one('act', null);
      if (act) {
        r.act = await page.evaluate(act).then((v) => (v === undefined ? null : String(v))).catch((e) => `出错：${e.message}`);
        await new Promise((res) => setTimeout(res, 500));
      }
      Object.assign(r, await page.evaluate(COLLECT));
      await page.screenshot({ path: r.shot });
    } catch (e) {
      r.error = String(e);
    }
    r.console = [...consoleLines];
    results.push(r);
    if (!r.ready) exitCode = 2;
    else if ((r.canvas.length || r.dom.length || (r.missing ?? []).length) && exitCode === 0) exitCode = 1;
  }
} finally {
  await target?.close().catch(() => {});
  await server?.close();
}
console.log(JSON.stringify(results, null, 2));
const bad = results.filter((r) => r.canvas.length || r.dom.length || (r.missing ?? []).length).length;
console.error(`${results.length} 个地址，${bad} 个还有源语言的文字${results.some((r) => r.missing === null) ? '；有的页面没有 window.__i18n（读不到漏翻的原文）' : ''}`);
process.exit(exitCode);
