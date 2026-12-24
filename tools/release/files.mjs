// 发布前的最后一步：给素材按内容加版本。每个文件按内容算一个标记，整张表写进首页；页面取文件时地址后面自动带上 ?v=<标记>，
// 内容变了地址才变——服务器和浏览器可以放心长期缓存，发布后又不会拿到旧的。
//
// 约定：
//  · 只管 roots 里列的那几个目录（相对 dist）。构建工具自己出的 js、css 文件名里本来就带标记，不用管。
//  · 顶点没压过的格式（缺省 .wxm、.shapes）顺手用 gzip 压一遍，文件名不变，省不到 5% 的不压；标记以 z 开头 = 文件是压过的。
//    gzip: false 时一个文件都不改，也不替页面解开（别的步骤压过、页面自己按文件头解的，用这个）。
//    不要把图片、声音、视频放进 gzip：<img>、<video> 不经过下面的包装，读不了。
//  · 首页里插一段脚本，在页面自己的脚本之前包住 window.fetch：表里有的加标记，压过的边下边解开，读文件的代码不用改。
//    解不解开看内容的头三个字节，不看响应头：有的服务器会替你解开。
//  · 同一段脚本把表挂在 window.__FILES 上（路径 → 标记）。后台线程、图片、视频不经过这层包装，用 @dream/format/fetch 的 versioned。
//  · missing: '404' 时，roots 底下、表里没有的文件直接当 404，省一趟请求（页面靠 404 换一处找的时候有用）。缺省照常去取。
//  · 能重复跑：压过的不再压，首页里那段换成新的。改了 dist 里的素材就要重跑一遍。
//  · 开发时没有这一步：没有表，地址原样，文件也没压过。
//
//   node engine/tools/release/files.mjs apps/web/dist --roots tex,props,wardrobe [--missing 404] [--no-gzip]
//
// 这个文件是给 Node 用的纯 JS，类型在旁边的 files.d.ts。没有依赖。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const GZIP = /\.(wxm|shapes)$/;
const TAG = /<script id="file-versions">[\s\S]*?<\/script>\s*/;

/** 开头是不是 gzip（1f 8b，08 是它唯一的压缩方法） */
const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b && b[2] === 8;

/** 在页面里跑的那一段：整个函数转成文字写进首页，所以只能用浏览器里有的东西，不能引用外面的变量。
 *  table 路径 → 标记；top 是从这一页回到 dist 根的相对路径；strict 是「表里没有就当 404」的那几个目录（不要就是空的） */
function wrapFetch(table, top, strict) {
  const get = window.fetch.bind(window);
  const base = new URL(top, document.baseURI);
  window.__FILES = table;
  window.__FILES_BASE = base.href;
  const unpack = async (res) => {
    if (!res.ok || !res.body) return res;
    const reader = res.body.getReader();
    let head = new Uint8Array(0);
    let ended = false;
    while (head.length < 3 && !ended) {
      const { done, value } = await reader.read();
      if (done) ended = true;
      else {
        const both = new Uint8Array(head.length + value.length);
        both.set(head);
        both.set(value, head.length);
        head = both;
      }
    }
    const body = new ReadableStream({
      start(c) {
        if (head.length) c.enqueue(head);
        if (ended) c.close();
      },
      async pull(c) {
        const { done, value } = await reader.read();
        if (done) c.close();
        else c.enqueue(value);
      },
      cancel: (why) => reader.cancel(why),
    });
    const packed = head[0] === 0x1f && head[1] === 0x8b && head[2] === 8;
    return new Response(packed ? body.pipeThrough(new DecompressionStream('gzip')) : body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  window.fetch = (input, init) => {
    const request = input instanceof Request;
    let url, path;
    try {
      url = new URL(request ? input.url : input, document.baseURI);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return get(input, init);
      path = decodeURIComponent(url.pathname.slice(base.pathname.length));
    } catch {
      return get(input, init);
    }
    const mark = Object.hasOwn(table, path) ? table[path] : '';
    if (!mark) return strict.some((d) => path.startsWith(d + '/')) ? Promise.resolve(new Response(null, { status: 404, statusText: 'Not Found' })) : get(input, init);
    url.searchParams.set('v', mark);
    const res = get(request ? new Request(url.href, input) : url.href, init);
    return mark[0] === 'z' ? res.then(unpack) : res;
  };
}

/** 把表和包装写进一页的 html（纯函数）。已经有的那段换掉；插在页面的第一个 <script> 之前 */
export function injectFiles(html, table, { top = './', strict = [] } = {}) {
  const clean = html.replace(TAG, '');
  // 注释里的 <script 不算：盖成一样长的空白再找
  const seen = clean.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
  if (!/<script\b[^>]*\btype="module"/.test(seen)) throw new Error('release: 首页里没有找到页面脚本（<script type="module">）');
  const at = seen.search(/<script\b/);
  // 文件名里的 < 转掉，免得提前结束这段脚本
  const args = [table, top, strict].map((v) => JSON.stringify(v).replaceAll('<', '\\u003c')).join(',');
  return `${clean.slice(0, at)}<script id="file-versions">(${wrapFetch.toString()})(${args})</script>\n    ${clean.slice(at)}`;
}

/** 目录下所有文件，相对 dist、用 / 分隔 */
function* walk(dist, rel) {
  for (const f of readdirSync(join(dist, rel)).sort()) {
    const p = `${rel}/${f}`;
    if (statSync(join(dist, p)).isDirectory()) yield* walk(dist, p);
    else yield p;
  }
}

/** 给 dist 里 roots 底下的文件算标记、压 gzip，把表写进首页。返回文件数、压之前和之后的字节数、那张表 */
export function releaseFiles(dist, { roots, gzip = GZIP, minSaving = 0.05, missing = 'fetch', html = 'index.html' }) {
  const dirs = [...new Set((roots ?? []).map((r) => r.replaceAll('\\', '/').replace(/^(\.?\/)+|\/+$/g, '')))];
  if (dirs.length === 0 || dirs.some((d) => d === '' || d === '.' || d.split('/').includes('..'))) throw new Error('release: roots 要写 dist 里的目录名，至少一个');
  if (missing !== 'fetch' && missing !== '404') throw new Error(`release: missing 只能是 'fetch' 或 '404'，现在是 ${JSON.stringify(missing)}`);
  const pages = [html].flat().map((p) => ({ file: join(dist, p), top: '../'.repeat(p.split(/[\\/]/).length - 1) || './' }));
  // 先确认每一页都插得进去、每个目录都在，再动素材
  for (const p of pages) injectFiles(readFileSync(p.file, 'utf8'), {});
  for (const d of dirs) if (!statSync(join(dist, d), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`release: ${dist} 里没有 ${d}/（素材没拷进来？）`);
  // 去掉 g、y：带着它们的正则每次 test 的起点不一样
  const pack = gzip ? new RegExp(gzip.source, gzip.flags.replace(/[gy]/g, '')) : null;
  const table = {};
  let before = 0;
  let after = 0;
  for (const d of dirs) for (const p of walk(dist, d)) {
    if (Object.hasOwn(table, p)) continue;
    let bytes = readFileSync(join(dist, p));
    before += bytes.length;
    let packed = false;
    if (pack?.test(p)) {
      packed = isGzip(bytes);
      const z = packed ? bytes : gzipSync(bytes, { level: 9 });
      if (!packed && z.length < bytes.length * (1 - minSaving)) {
        writeFileSync(join(dist, p), z);
        bytes = z;
        packed = true;
      }
    }
    after += bytes.length;
    table[p] = (packed ? 'z' : '') + createHash('sha256').update(bytes).digest('hex').slice(0, 8);
  }
  for (const p of pages) writeFileSync(p.file, injectFiles(readFileSync(p.file, 'utf8'), table, { top: p.top, strict: missing === '404' ? dirs : [] }));
  return { files: Object.keys(table).length, before, after, table };
}

const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { values: v, positionals } = parseArgs({
      allowPositionals: true,
      options: { roots: { type: 'string' }, gzip: { type: 'string' }, 'no-gzip': { type: 'boolean' }, 'min-saving': { type: 'string' }, missing: { type: 'string' }, html: { type: 'string' } },
    });
    if (positionals.length !== 1 || !v.roots) throw new Error('用法：node files.mjs <dist> --roots a,b [--gzip <正则> | --no-gzip] [--min-saving 0.05] [--missing 404] [--html index.html,b.html]');
    const o = { roots: list(v.roots) };
    if (v['no-gzip']) o.gzip = false;
    else if (v.gzip) o.gzip = new RegExp(v.gzip);
    if (v['min-saving']) o.minSaving = Number(v['min-saving']);
    if (v.missing) o.missing = v.missing;
    if (v.html) o.html = list(v.html);
    const r = releaseFiles(resolve(positionals[0]), o);
    console.log(`版本标记：${r.files} 个文件，${(r.before / 1e6).toFixed(1)} MB → ${(r.after / 1e6).toFixed(1)} MB`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
