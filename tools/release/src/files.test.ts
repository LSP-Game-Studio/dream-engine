// 给素材加版本：标记、gzip、写进首页的那张表；再把首页里那段脚本真的跑起来，从一个本机的小服务器取文件。
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { injectFiles, releaseFiles } from '../files.mjs';

const HTML = '<!doctype html>\n<html>\n  <head>\n    <!-- <script type="module"> 由构建工具写 -->\n    <script>boot()</script>\n    <script type="module" crossorigin src="./assets/index-abc.js"></script>\n  </head>\n</html>\n';
const model = Buffer.from('顶点 '.repeat(4000));
const noise = Buffer.from(Array.from({ length: 4000 }, (_, i) => createHash('sha256').update(`${i >> 5}`).digest()[i & 31]!));
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex').slice(0, 8);

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
});

function dist(files: Record<string, string | Uint8Array> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'release-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [p, body] of Object.entries({ 'index.html': HTML, 'props/pine.wxm': model, 'props/sub/noise.wxm': noise, 'props/pine.json': '{"a":1}', 'tex/moss.webp': noise, 'assets/index-abc.js': '1', ...files })) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}
const html = (root: string, page = 'index.html'): string => readFileSync(join(root, page), 'utf8');

describe('releaseFiles', () => {
  it('列到的目录里每个文件一个标记；能压的压，压不动的和贴图不碰', () => {
    const root = dist();
    const r = releaseFiles(root, { roots: ['props/', './tex'] });
    expect(Object.keys(r.table).sort()).toEqual(['props/pine.json', 'props/pine.wxm', 'props/sub/noise.wxm', 'tex/moss.webp']);
    const packed = readFileSync(join(root, 'props/pine.wxm'));
    expect(gunzipSync(packed).equals(model)).toBe(true);
    expect(r.table['props/pine.wxm']).toBe(`z${sha(packed)}`);
    expect(readFileSync(join(root, 'props/sub/noise.wxm')).equals(noise)).toBe(true);
    expect(r.table['props/sub/noise.wxm']).toBe(sha(noise));
    expect(r.table['tex/moss.webp']).toBe(sha(noise));
    expect(r.files).toBe(4);
    expect(r.before - r.after).toBe(model.length - packed.length);
  });

  it('跑两遍结果一样：不再压一次，首页里也只有一段', () => {
    const root = dist();
    const a = releaseFiles(root, { roots: ['props', 'tex'] });
    const page = html(root);
    const b = releaseFiles(root, { roots: ['props', 'tex'] });
    expect(b.table).toEqual(a.table);
    expect(html(root)).toBe(page);
    expect(page.match(/id="file-versions"/g)).toHaveLength(1);
  });

  it('改一个文件，只有它的标记变', () => {
    const root = dist();
    const a = releaseFiles(root, { roots: ['props', 'tex'] }).table;
    writeFileSync(join(root, 'props/pine.json'), '{"a":2}');
    const b = releaseFiles(root, { roots: ['props', 'tex'] }).table;
    expect(Object.keys(b).filter((k) => a[k] !== b[k])).toEqual(['props/pine.json']);
  });

  it('gzip: false 一个文件都不改；别处压过的也不标 z（页面自己解）', () => {
    const z = gzipSync(model);
    const root = dist({ 'props/done.wxm': z });
    const r = releaseFiles(root, { roots: ['props'], gzip: false });
    expect(readFileSync(join(root, 'props/pine.wxm')).equals(model)).toBe(true);
    expect(r.table['props/done.wxm']).toBe(sha(z));
    expect(r.before).toBe(r.after);
  });

  it('带 g 的正则不会隔一个漏一个', () => {
    const root = dist({ 'props/a.wxm': model, 'props/b.wxm': model, 'props/c.wxm': model });
    const { table } = releaseFiles(root, { roots: ['props'], gzip: /\.wxm$/g });
    expect(['a', 'b', 'c', 'pine'].map((n) => table[`props/${n}.wxm`]![0])).toEqual(['z', 'z', 'z', 'z']);
  });

  it('目录不在、首页没有脚本：报错，而且一个文件都没动', () => {
    const root = dist();
    expect(() => releaseFiles(root, { roots: ['props', 'maps'] })).toThrow('没有 maps/');
    writeFileSync(join(root, 'index.html'), '<html></html>');
    expect(() => releaseFiles(root, { roots: ['props'] })).toThrow('没有找到页面脚本');
    expect(readFileSync(join(root, 'props/pine.wxm')).equals(model)).toBe(true);
    for (const roots of [[], ['.'], ['../x']]) expect(() => releaseFiles(root, { roots })).toThrow('roots');
  });

  it('那段脚本插在页面第一个脚本之前，注释里的不算；文件名里的 < 不会提前结束脚本', () => {
    const page = injectFiles(HTML, { 'tex/</script>.webp': 'abc' });
    expect(page.indexOf('id="file-versions"')).toBeGreaterThan(page.indexOf('-->'));
    expect(page.indexOf('id="file-versions"')).toBeLessThan(page.indexOf('boot()'));
    expect(page).toContain('tex/\\u003c/script>.webp');
    expect(page.replace(/<script id="file-versions">[\s\S]*?<\/script>\s*/, '')).toBe(HTML);
  });

  it('命令行和函数出一样的结果；参数不对时退出码是 1', () => {
    const tool = fileURLToPath(new URL('../files.mjs', import.meta.url));
    const a = dist(), b = dist();
    const out = execFileSync(process.execPath, [tool, a, '--roots', 'props,tex', '--missing', '404'], { encoding: 'utf8' });
    releaseFiles(b, { roots: ['props', 'tex'], missing: '404' });
    expect(out).toContain('4 个文件');
    // 只比表和选项那一行：函数的文字在测试里被转写过，标点不一样
    const args = (root: string): string => /}\)\((\{.*)\)<\/script>/.exec(html(root))![1]!;
    expect(args(a)).toBe(args(b));
    expect(() => execFileSync(process.execPath, [tool, a], { stdio: 'pipe' })).toThrow();
  });
});

/** 起一个只给静态文件的服务器；hook 可以改内容和响应头。返回地址和收到的请求 */
async function serve(root: string, hook: (path: string, body: Buffer) => { body: Buffer; headers?: Record<string, string> } = (_, body) => ({ body })): Promise<{ origin: string; hits: string[] }> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(req.url!);
    try {
      const path = decodeURIComponent(req.url!.split('?')[0]!).replace(/^\/game\//, '');
      const r = hook(path, readFileSync(join(root, path)));
      res.writeHead(200, r.headers).end(r.body);
    } catch {
      res.writeHead(404).end('no');
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  cleanup.push(() => (server.closeAllConnections(), server.close()));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

/** 把首页里那段脚本跑起来，返回被它包过的 window */
function boot(root: string, baseURI: string, page = 'index.html'): { fetch: typeof fetch; __FILES: Record<string, string>; __FILES_BASE: string } {
  const code = /<script id="file-versions">([\s\S]*?)<\/script>/.exec(html(root, page))![1]!;
  const window = { fetch: (q: RequestInfo | URL, o?: RequestInit) => fetch(q, o) };
  new Function('window', 'document', code)(window, { baseURI });
  return window as never;
}
const bytes = async (r: Response): Promise<Buffer> => Buffer.from(await r.arrayBuffer());

describe('页面里的 fetch 包装', () => {
  it('地址带上标记，压过的解开，内容和压之前一样；字符串、URL、Request 都管', async () => {
    const root = dist();
    const { table } = releaseFiles(root, { roots: ['props', 'tex'] });
    const { origin, hits } = await serve(root);
    const w = boot(root, `${origin}/game/index.html?seed=7`);
    expect(w.__FILES).toEqual(table);
    expect(w.__FILES_BASE).toBe(`${origin}/game/`);
    expect((await bytes(await w.fetch('./props/pine.wxm'))).equals(model)).toBe(true);
    expect((await bytes(await w.fetch(new URL(`${origin}/game/props/pine.wxm`)))).equals(model)).toBe(true);
    expect((await bytes(await w.fetch(new Request(`${origin}/game/props/pine.wxm?x=1`)))).equals(model)).toBe(true);
    expect((await bytes(await w.fetch('tex/moss.webp'))).equals(noise)).toBe(true);
    const v = table['props/pine.wxm'];
    expect(hits).toEqual([`/game/props/pine.wxm?v=${v}`, `/game/props/pine.wxm?v=${v}`, `/game/props/pine.wxm?x=1&v=${v}`, `/game/tex/moss.webp?v=${table['tex/moss.webp']}`]);
  });

  it('服务器自己解开过的不再解一次', async () => {
    const root = dist();
    releaseFiles(root, { roots: ['props'] });
    const { origin } = await serve(root, (_, body) => ({ body, headers: body[0] === 0x1f ? { 'Content-Encoding': 'gzip' } : {} }));
    const w = boot(root, `${origin}/game/`);
    expect((await bytes(await w.fetch('./props/pine.wxm'))).equals(model)).toBe(true);
  });

  it('内容一个字节一个字节地来也认得出文件头；空文件照样给空的', async () => {
    const root = dist();
    releaseFiles(root, { roots: ['props'] });
    const z = readFileSync(join(root, 'props/pine.wxm'));
    const code = /<script id="file-versions">([\s\S]*?)<\/script>/.exec(html(root))![1]!;
    for (const [sent, want] of [[z, model], [Buffer.alloc(0), Buffer.alloc(0)], [Buffer.from('ab'), Buffer.from('ab')]] as const) {
      const window = {
        fetch: async () => new Response(new ReadableStream({
          start(c) {
            for (const b of sent) c.enqueue(Uint8Array.of(b));
            c.close();
          },
        })),
      };
      new Function('window', 'document', code)(window, { baseURI: 'http://x.test/' });
      const got = await (window.fetch as unknown as typeof fetch)('./props/pine.wxm');
      expect((await bytes(got)).equals(want)).toBe(true);
    }
  });

  it('表里没有的：缺省照常去取；missing: 404 时 roots 底下的不发请求，别处的不受影响', async () => {
    const root = dist();
    const { origin, hits } = await serve(root);
    releaseFiles(root, { roots: ['props'] });
    let w = boot(root, `${origin}/game/`);
    expect((await w.fetch(`${origin}/game/props/none.wxm`)).status).toBe(404);
    expect(hits).toEqual(['/game/props/none.wxm']);
    releaseFiles(root, { roots: ['props'], missing: '404' });
    w = boot(root, `${origin}/game/`);
    expect((await w.fetch('./props/none.wxm')).status).toBe(404);
    expect((await w.fetch('./props/constructor')).status).toBe(404);
    expect(hits).toHaveLength(1);
    expect((await w.fetch(`${origin}/game/tex/moss.webp`)).ok).toBe(true);
    expect((await w.fetch(`${origin}/other/props/none.wxm`)).status).toBe(404);
    expect(hits).toHaveLength(3);
  });

  it('不在根上的页面也对得上同一张表', async () => {
    const root = dist({ 'tools/view.html': HTML });
    const { table } = releaseFiles(root, { roots: ['props'], html: ['index.html', 'tools/view.html'] });
    const { origin, hits } = await serve(root);
    const w = boot(root, `${origin}/game/tools/view.html`, 'tools/view.html');
    expect((await bytes(await w.fetch('../props/pine.wxm'))).equals(model)).toBe(true);
    expect(hits).toEqual([`/game/props/pine.wxm?v=${table['props/pine.wxm']}`]);
  });
});
