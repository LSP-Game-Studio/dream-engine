// Vite 插件：把仓库里别处的素材目录挂到页面的地址上。开发时直接从原目录读，构建时拷进 dist，两边的地址一样。
//
// 约定：
//  · 一条挂载 = 地址前缀 at + 目录 from + 收哪些文件 keep（对挂载内的相对路径测，用 / 分隔）。keep 必须写：没写清楚的东西不该跟着发布出去。
//    以点开头的文件和目录、node_modules 一律不收。
//  · from 是绝对路径，或者相对 Vite 的 root（放 index.html 的那个目录）。
//  · copy 只在构建时用，缺省和 keep 一样；页面用不到、只是开发时想看的，用它筛掉，写 false 就完全不拷。
//  · 几条挂载可以叠在一起（同一个前缀、或者一个在另一个里面）：先写的优先，开发和构建一致。
//  · 开发服务器上，挂载底下没有的文件回 404，不会落到单页应用的首页上（200 加一页 HTML，解码器只会报一句看不懂的错）。
//    Vite 自己的 root 和 public 目录里真有这个文件时让给 Vite。
//  · 带 Range 的请求回 206：有的浏览器没有它就不放视频。
//  · 拷贝只在构建把产物写完之后做（writeBundle）。关掉开发服务器也会触发 closeBundle，所以不用那个钩子：
//    那时去动 dist，会拿原文件盖掉压过的（files.mjs）。
//
// 用法（游戏的 vite.config）：
//   import { mountFiles } from '@dream/release/mount';
//   export default defineConfig({
//     appType: 'mpa',
//     plugins: [mountFiles([
//       { at: 'props/', from: '../../assets/props/', keep: /^[a-z0-9_-]+\.(wxm|json|webp)$/ },
//       { at: 'tex/', from: '../../assets/tex/', keep: /\.(webp|png)$/, copy: /\.webp$/ },
//     ])],
//   });
//
// 这个文件是给 Node 用的纯 JS（Vite 读配置时直接加载，不过编译），类型在旁边的 mount.d.ts。没有依赖。
import { copyFileSync, createReadStream, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

const TYPES = {
  json: 'application/json', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', svg: 'image/svg+xml', ktx2: 'image/ktx2',
  ogg: 'audio/ogg', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
};

const statFile = (p) => {
  const s = statSync(p, { throwIfNoEntry: false });
  return s?.isFile() ? s : null;
};
const hidden = (name) => name.startsWith('.') || name === 'node_modules';

/** 正则或函数 → 函数。去掉 g、y：带着它们的正则每次 test 的起点不一样 */
function tester(rule) {
  if (typeof rule === 'function') return rule;
  const re = new RegExp(rule.source, rule.flags.replace(/[gy]/g, ''));
  return (name) => re.test(name);
}

/** 目录下所有文件，相对路径、用 / 分隔 */
function* walk(dir, rel = '') {
  for (const f of readdirSync(join(dir, rel)).sort()) {
    if (hidden(f)) continue;
    const p = rel + f;
    // 断掉的链接当没有
    const s = statSync(join(dir, p), { throwIfNoEntry: false });
    if (s?.isDirectory()) yield* walk(dir, `${p}/`);
    else if (s?.isFile()) yield p;
  }
}

/** "bytes=a-b" → [起, 止]（含两头）；没写、看不懂、一次要几段的返回 null（整个给）；超出文件的返回 false（416） */
function range(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  const from = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const to = m[1] === '' || m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
  return from < size && from <= to ? [from, to] : false;
}

function send(req, res, file, size) {
  res.setHeader('Content-Type', TYPES[file.split('.').pop().toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Accept-Ranges', 'bytes');
  const part = range(req.headers?.range, size);
  if (part === false) {
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${size}`);
    return res.end();
  }
  const [start, end] = part ?? [0, size - 1];
  if (part) {
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  res.setHeader('Content-Length', String(end - start + 1));
  if (req.method === 'HEAD' || size === 0) return res.end();
  const body = createReadStream(file, { start, end });
  // 读到一半文件被删、页面中途走掉：断开这一条，别让开发服务器跟着倒
  body.on('error', (e) => res.destroy(e));
  res.on('close', () => body.destroy());
  body.pipe(res);
}

/** 挂载素材目录（见文件头）。返回值直接放进 plugins */
export function mountFiles(mounts) {
  const all = mounts.map((m) => {
    const at = m.at.replace(/^(\.?\/)+|\/+$/g, '');
    if (at === '' || at.split('/').includes('..')) throw new Error(`mountFiles: at 要写一个地址前缀，例如 'props/'，现在是 ${JSON.stringify(m.at)}`);
    if (!m.keep) throw new Error(`mountFiles: ${at}/ 没写 keep（收哪些文件）`);
    return { at: `${at}/`, from: m.from, dir: '', keep: tester(m.keep), copy: m.copy === false ? null : tester(m.copy ?? m.keep), optional: m.optional === true };
  });
  let config = null;
  return {
    name: 'dream-mount-files',
    configResolved(c) {
      config = c;
      for (const m of all) m.dir = resolve(c.root, m.from);
    },
    configureServer(server) {
      // Vite 的前缀（base）这时还没从地址里去掉
      const base = config.base.startsWith('/') ? config.base : '/';
      server.middlewares.use((req, res, next) => {
        let path = (req.url ?? '').split(/[?#]/)[0];
        path = path.startsWith(base) ? path.slice(base.length) : path.replace(/^\/+/, '');
        try {
          path = decodeURIComponent(path);
        } catch {
          return next();
        }
        const on = all.filter((m) => path.startsWith(m.at));
        if (on.length === 0) return next();
        for (const m of on) {
          const name = path.slice(m.at.length);
          const file = resolve(m.dir, name);
          // 用 .. 或反斜杠绕出目录的、藏着的都不给
          if (!file.startsWith(m.dir.endsWith(sep) ? m.dir : m.dir + sep) || name.split(/[\\/]/).some(hidden) || !m.keep(name)) continue;
          const s = statFile(file);
          if (s) return send(req, res, file, s.size);
        }
        if ([config.root, config.publicDir].some((d) => d && statFile(join(d, path)))) return next();
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(`没有 ${path}`);
      });
    },
    writeBundle() {
      if (config.command !== 'build' || config.build.ssr) return;
      const out = resolve(config.root, config.build.outDir);
      const done = new Set();
      for (const m of all) {
        if (!m.copy) continue;
        if (!statSync(m.dir, { throwIfNoEntry: false })?.isDirectory()) {
          const why = `mountFiles: 没有 ${m.from}，${m.at} 底下的文件会缺`;
          if (!m.optional) throw new Error(why);
          config.logger.warn(why);
          continue;
        }
        let n = 0;
        for (const name of walk(m.dir)) {
          if (!m.copy(name)) continue;
          n++;
          const to = join(out, m.at, name);
          if (done.has(to)) continue;
          done.add(to);
          mkdirSync(dirname(to), { recursive: true });
          copyFileSync(join(m.dir, name), to);
        }
        if (n === 0) config.logger.warn(`mountFiles: ${m.from} 里没有一个文件对得上 ${m.at} 的规则`);
      }
      config.logger.info(`mountFiles: 拷了 ${done.size} 个文件`);
    },
  };
}
