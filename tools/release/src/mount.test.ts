// 素材挂载插件：开发服务器上怎么回，构建时拷什么。只用假的 Vite 配置和 Node 自己的 http；真的 Vite 不在引擎根的依赖里。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mountFiles, type Mount } from '../mount.mjs';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
});

/** 仓库根的 assets/ 和 apps/web/（Vite 的 root）。返回仓库根 */
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'mount-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    'secret.json': 'no', 'assets/props/pine.wxm': 'pine', 'assets/props/pine.blend': 'blend', 'assets/props/.env.json': 'no', 'assets/props/node_modules/x.json': 'no', 'assets/props/sub/a.json': '{}',
    'assets/props2/b.json': 'no', 'assets/video/a.mp4': '0123456789', 'more/pine.wxm': 'other', 'more/extra.wxm': 'extra', 'apps/web/index.html': '', 'apps/web/public/props/mine.json': 'public', 'apps/web/dist/index.html': '',
  };
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}
const MOUNTS: Mount[] = [
  { at: '/props/', from: '../../assets/props', keep: /\.(wxm|json|blend)$/g, copy: /\.(wxm|json)$/ },
  { at: 'props', from: '../../more/', keep: (n) => n.endsWith('.wxm') },
  { at: 'video/', from: '../../assets/video/', keep: /\.mp4$/, copy: false },
];

function plugin(root: string, mounts: Mount[], command: string, base = './'): { p: ReturnType<typeof mountFiles>; log: string[] } {
  const p = mountFiles(mounts), web = join(root, 'apps/web'), log: string[] = [];
  p.configResolved({ root: web, base, publicDir: join(web, 'public'), command, build: { outDir: 'dist', ssr: false }, logger: { info: (t) => log.push(t), warn: (t) => log.push(`! ${t}`) } });
  return { p, log };
}

/** 开发服务器：插件没接住的回 200 加一页 HTML，和单页应用模式一样 */
async function dev(root: string, base?: string): Promise<(path: string, headers?: Record<string, string>, method?: string) => Promise<{ status: number; body: string; headers: IncomingMessage['headers'] }>> {
  const { p } = plugin(root, MOUNTS, 'serve', base);
  let handle!: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  p.configureServer({ middlewares: { use: (fn) => (handle = fn) } });
  const server = createServer((req, res) => handle(req, res, () => res.end('<html>')));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  cleanup.push(() => (server.closeAllConnections(), server.close()));
  const { port } = server.address() as AddressInfo;
  // 不用 fetch：它会先把 ../ 收掉
  return (path, headers = {}, method = 'GET') => new Promise((ok, bad) => {
    request({ host: '127.0.0.1', port, path, headers, method }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => ok({ status: res.statusCode!, body, headers: res.headers }));
    }).on('error', bad).end();
  });
}

describe('mountFiles：开发服务器', () => {
  it('从原目录读；叠在一起的先写的优先，前一个没有再看后一个', async () => {
    const get = await dev(repo());
    expect(await get('/props/pine.wxm?v=1')).toMatchObject({ status: 200, body: 'pine', headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-cache' } });
    expect(await get('/props/sub/a.json')).toMatchObject({ status: 200, body: '{}', headers: { 'content-type': 'application/json' } });
    expect((await get('/props/extra.wxm')).body).toBe('extra');
    expect((await get('/props/pine.wxm', {}, 'HEAD')).body).toBe('');
  });

  it('没有的、规则不收的、藏着的、想绕出目录的都是 404，不是首页', async () => {
    const get = await dev(repo());
    for (const p of ['/props/none.wxm', '/props/', '/props/sub', '/props/.env.json', '/props/node_modules/x.json', '/props/../../secret.json', '/props/%2e%2e%2f%2e%2e%2fsecret.json', '/props/..%5c..%5csecret.json', '/props/..%2fprops2/b.json']) {
      expect({ p, status: (await get(p)).status }).toEqual({ p, status: 404 });
    }
  });

  it('不归挂载管的让给 Vite；public 里真有的也让', async () => {
    const get = await dev(repo());
    for (const p of ['/', '/src/main.ts', '/propsy/a.json', '/props/mine.json', '/%zz']) expect((await get(p)).body).toBe('<html>');
  });

  it('Vite 配了前缀时，带前缀的地址也认', async () => {
    const get = await dev(repo(), '/game/');
    expect((await get('/game/props/pine.wxm')).body).toBe('pine');
    expect((await get('/game/props/none.wxm')).status).toBe(404);
  });

  it('要一段给一段（放视频要用）', async () => {
    const get = await dev(repo());
    expect(await get('/video/a.mp4', { range: 'bytes=2-4' })).toMatchObject({ status: 206, body: '234', headers: { 'content-range': 'bytes 2-4/10', 'content-length': '3', 'content-type': 'video/mp4' } });
    expect(await get('/video/a.mp4', { range: 'bytes=7-' })).toMatchObject({ status: 206, body: '789' });
    expect(await get('/video/a.mp4', { range: 'bytes=-2' })).toMatchObject({ status: 206, body: '89' });
    expect(await get('/video/a.mp4', { range: 'bytes=10-' })).toMatchObject({ status: 416 });
    expect(await get('/video/a.mp4')).toMatchObject({ status: 200, body: '0123456789', headers: { 'accept-ranges': 'bytes' } });
  });
});

describe('mountFiles：构建', () => {
  it('按规则拷进 dist，叠在一起的先写的优先，copy: false 不拷', () => {
    const root = repo(), at = (p: string): string => join(root, 'apps/web/dist', p);
    const { p, log } = plugin(root, MOUNTS, 'build');
    p.writeBundle();
    expect(readFileSync(at('props/pine.wxm'), 'utf8')).toBe('pine');
    expect(existsSync(at('props/sub/a.json'))).toBe(true);
    expect(existsSync(at('props/extra.wxm'))).toBe(true);
    for (const f of ['props/pine.blend', 'props/.env.json', 'props/node_modules', 'video']) expect(existsSync(at(f))).toBe(false);
    expect(log).toEqual(['mountFiles: 拷了 3 个文件']);
  });

  it('开发服务器从头到尾不碰 dist：没有 closeBundle 这个钩子，writeBundle 被叫到也不拷', () => {
    const root = repo(), { p } = plugin(root, MOUNTS, 'serve');
    expect('closeBundle' in p).toBe(false);
    p.writeBundle();
    expect(existsSync(join(root, 'apps/web/dist/props'))).toBe(false);
  });

  it('目录不在就报错；optional 的只提醒；一个文件都没对上也提醒', () => {
    const root = repo(), gone = { at: 'maps/', from: '../../assets/maps/', keep: /./ };
    expect(() => plugin(root, [gone], 'build').p.writeBundle()).toThrow('assets/maps');
    const { p, log } = plugin(root, [{ ...gone, optional: true }, { at: 'tex/', from: '../../more/', keep: /\.png$/ }], 'build');
    p.writeBundle();
    expect(log.filter((t) => t.startsWith('!'))).toHaveLength(2);
  });

  it('at、keep 没写对的时候当场报错', () => {
    expect(() => mountFiles([{ at: '/', from: '.', keep: /./ }])).toThrow('at');
    expect(() => mountFiles([{ at: 'a/', from: '.' } as never])).toThrow('keep');
  });
});
