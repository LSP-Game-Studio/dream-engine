// 公共开页：哪些错重试、哪些马上报；浏览器断了换一个；关掉时号牌、服务、浏览器都放掉。浏览器和服务是假的。
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error 工具是纯 JS，没有类型声明
import { pickShots, shootBatch } from '../batch.mjs';
// @ts-expect-error 同上
import { PageError, addQuery, openGame, pickViews, readArgs, retryKind, shotRoot } from '../open.mjs';

const root = mkdtempSync(join(tmpdir(), 'dream-open-'));
mkdirSync(join(root, 'apps', 'web'), { recursive: true });
writeFileSync(join(root, 'apps', 'web', 'index.html'), '');
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** 每次打开地址时的剧本：null = 就绪；字符串 = __error；函数 = 自己来（可以抛错，或者永远等着） */
type Step = null | string | ((page: FakePage) => Promise<void> | void);

class FakePage extends EventEmitter {
  error: string | null = null;
  constructor(private readonly steps: Step[], readonly seen: string[]) {
    super();
  }
  connected = true;
  browser(): { connected: boolean } {
    return { connected: this.connected };
  }
  async bringToFront(): Promise<void> {}
  async goto(url: string): Promise<void> {
    this.seen.push(url);
    const s = this.steps.length > 1 ? this.steps.shift()! : this.steps[0]!;
    this.error = typeof s === 'string' ? s : null;
    if (typeof s === 'function') await s(this);
  }
  async waitForFunction(): Promise<void> {}
  async evaluate(): Promise<string | null> {
    return this.error;
  }
}

function rig(steps: Step[]): { deps: object; pages: FakePage[]; seen: string[]; open: () => { browsers: number; servers: number; slots: number } } {
  const pages: FakePage[] = [], seen: string[] = [];
  const n = { browsers: 0, servers: 0, slots: 0 };
  return {
    pages,
    seen,
    open: () => n,
    deps: {
      launch: async () => {
        n.browsers++;
        const page = new FakePage(steps, seen);
        pages.push(page);
        return { page, origin: async (p: number) => `http://127.0.0.1:${p}`, close: async () => void n.browsers-- };
      },
      start: async () => (n.servers++, { port: 5000, close: async () => void n.servers-- }),
      slot: async () => (n.slots++, { release: () => void n.slots-- }),
      adapter: async () => {},
      pause: async () => {},
    },
  };
}
const quiet = { root, app: 'web', say: () => {} };
const never = (): Promise<void> => new Promise(() => {});

describe('retryKind', () => {
  it('分得清显卡断了、浏览器断了和页面自己的错', () => {
    expect(retryKind(new PageError('拿不到显卡适配器'))).toBe('page');
    expect(retryKind(new PageError('A valid external Instance reference no longer exists.'))).toBe('page');
    expect(retryKind(new Error('Protocol error: Target closed'))).toBe('browser');
    // 游戏自己的联网断了，不是浏览器断了
    expect(retryKind(new PageError('WebSocket disconnected'))).toBeNull();
    expect(retryKind(new PageError('着色器编译不过：unresolved identifier'))).toBeNull();
    expect(retryKind(new Error('找不到 Chrome 或 Edge，请设置环境变量 CHROME_PATH'))).toBeNull();
  });
});

describe('openGame', () => {
  it('一次就好：同一个浏览器里能接着开别的地址，关掉全放', async () => {
    const r = rig([null]);
    const g = await openGame({ ...quiet, deps: r.deps, path: '/?a=1' });
    await g.open('/?a=2');
    expect(r.seen).toEqual(['http://127.0.0.1:5000/?a=1', 'http://127.0.0.1:5000/?a=2']);
    expect(r.pages).toHaveLength(1);
    expect(r.open()).toEqual({ browsers: 1, servers: 1, slots: 1 });
    await g.close();
    await g.close();
    expect(r.open()).toEqual({ browsers: 0, servers: 0, slots: 0 });
  });

  it('要不到适配器就再开；连着两次还不行就换浏览器；次数用完报原来的错', async () => {
    const r = rig(['拿不到显卡适配器', '拿不到显卡适配器', '拿不到显卡适配器', null]);
    const g = await openGame({ ...quiet, deps: r.deps });
    expect(r.seen).toHaveLength(4);
    expect(r.pages).toHaveLength(2);
    await g.close();
    const bad = rig(['拿不到显卡适配器']);
    await expect(openGame({ ...quiet, deps: bad.deps, retries: 2 })).rejects.toThrow(/拿不到显卡适配器/);
    expect(bad.seen).toHaveLength(3);
    expect(bad.open()).toEqual({ browsers: 0, servers: 0, slots: 0 });
  });

  it('显卡进程断了：页面先抛的是别的错，看收到的警告也认得出来', async () => {
    const lost = { type: () => 'warn', text: () => 'A valid external Instance reference no longer exists.' };
    const r = rig([(p) => (p.emit('console', lost), p.emit('pageerror', new Error('mapAsync failed')), never()), null]);
    await (await openGame({ ...quiet, deps: r.deps })).close();
    expect(r.seen).toHaveLength(2);
  });

  it('浏览器断了换一个新的，page 跟着换', async () => {
    const r = rig([null, () => Promise.reject(new Error('Target closed')), null]);
    const g = await openGame({ ...quiet, deps: r.deps });
    const old = g.page;
    await g.open('/?b=1');
    expect(g.page).not.toBe(old);
    // 两次打开之间断的：下一次打开前就发现
    g.page.connected = false;
    await g.open('/?b=2');
    expect(r.pages).toHaveLength(3);
    expect(r.open().browsers).toBe(1);
    await g.close();
  });

  it('页面抛错、服务器 500 马上报，不等超时、不重试', async () => {
    const thrown = rig([(p) => (p.emit('pageerror', new Error('x is not a function')), never())]);
    await expect(openGame({ ...quiet, deps: thrown.deps })).rejects.toThrow(/x is not a function/);
    expect(thrown.seen).toHaveLength(1);
    const res = (status: number, body: string): object => ({ status: () => status, url: () => 'http://x/a.ts', text: async () => body });
    const broken = rig([(p) => (p.emit('response', res(500, '<pre>Unexpected token</pre>')), never())]);
    await expect(openGame({ ...quiet, deps: broken.deps })).rejects.toThrow(/500 .*\n.*Unexpected token/);
    expect(broken.open()).toEqual({ browsers: 0, servers: 0, slots: 0 });
    // 依赖重新打包的 504 再开一次就好
    const stale = rig([(p) => (p.emit('response', res(504, '')), never()), null]);
    await (await openGame({ ...quiet, deps: stale.deps })).close();
    expect(stale.seen).toHaveLength(2);
  });

  it('报错和警告收着、去重，换地址时清掉', async () => {
    const say = (type: string, text: string): object => ({ type: () => type, text: () => text });
    const r = rig([(p) => ['log', 'warn', 'warn', 'error'].forEach((t) => p.emit('console', say(t, t))), null]);
    const g = await openGame({ ...quiet, deps: r.deps });
    expect(g.problems).toEqual(['[warn] warn', '[error] error']);
    await g.open('/');
    expect(g.problems).toEqual([]);
    await g.close();
  });
});

describe('命令行的零碎', () => {
  it('根目录：给了就用给的；下面没有 apps/ 就说清楚', () => {
    expect(shotRoot(root)).toBe(root);
    expect(() => shotRoot(join(root, 'apps'))).toThrow(/--root/);
    expect(() => shotRoot(root, 'nope')).toThrow(/没有应用 nope（有：web）/);
  });

  it('参数、清单、地址', () => {
    expect(readArgs(['--dist', '--only', 'a,b'], { dist: undefined, only: undefined })).toEqual({ dist: 'true', only: 'a,b' });
    expect(() => readArgs(['--olny', 'a'], { only: undefined })).toThrow(/没有这个选项/);
    const list = [{ name: 'a' }, { name: '丙_1' }];
    expect(pickViews(list, '丙_1')).toEqual([{ name: '丙_1' }]);
    expect(() => pickViews(list, 'z')).toThrow(/没有 z/);
    expect(() => pickViews([{ name: 'a' }, { name: 'a' }])).toThrow(/两项/);
    expect(() => pickViews([{ name: 'Gate' }, { name: 'gate' }])).toThrow(/只差大小写/);
    expect(() => pickViews([{ name: 'Gate' }], 'gate')).toThrow(/没有 gate（有：Gate）/);
    for (const name of ['_sheet', '_Sheet', 'a.diff', 'a.DIFF']) expect(() => pickViews([{ name }])).toThrow(/不能叫/);
    expect(() => pickViews([{ name: '../a' }])).toThrow(/文件名/);
    expect(addQuery('/?a=1&t=2', 'taa=0,t=3')).toBe('/?a=1&t=3&taa=0');
    expect(addQuery('/?a=1')).toBe('/?a=1');
  });

  it('只挑后面几项时，前面开的地址补给它', () => {
    const list = [{ name: 'a' }, { name: 'b', path: '/?p=1' }, { name: 'c' }, { name: 'd' }];
    expect(pickShots(list)).toEqual(list);
    expect(pickShots(list, 'c,d')).toEqual([{ name: 'c', path: '/?p=1' }, { name: 'd' }]);
    expect(pickShots(list, 'a,d')).toEqual([{ name: 'a' }, { name: 'd', path: '/?p=1' }]);
  });
});

describe('shootBatch', () => {
  it('按次序摆好再拍；页面没有 look 时说清楚；半路断了重开并写明', async () => {
    const calls: string[] = [];
    let cut = false;
    const page = {
      evaluate: async (code: string) => {
        if (code.startsWith('typeof')) return code.includes('.seek');
        if (code.includes('boom') && !cut) {
          cut = true;
          throw new Error('Target closed');
        }
        if (code.includes('__error') || code.includes('__stats')) return null;
        calls.push(/__game\.(\w+)\(\.\.\./.exec(code)?.[1] ?? (code.includes('(async (g)') ? 'js' : 'settle'));
        return code.includes('return 5') ? 5 : undefined;
      },
      screenshot: async () => Buffer.from('png'),
    };
    const opened: string[] = [];
    const game = { page, problems: [] as string[], open: async (p: string) => void opened.push(p) };
    const { shots, cells } = await shootBatch(game, [{ name: 'a', js: 'return 5', t: 2 }, { name: 'b', eye: [0, 0, 0], target: [0, 0, 1] }, { name: 'c', js: 'boom()' }], { path: '/?x=1', dir: root, say: () => {} });
    expect(calls.slice(0, 3)).toEqual(['js', 'seek', 'settle']);
    expect(shots[0]).toMatchObject({ info: 5, error: null });
    expect(shots[1].error).toMatch(/没有 __game\.look/);
    expect(shots[2]).toMatchObject({ reopened: true, error: null });
    expect(opened).toEqual(['/?x=1']);
    expect(cells.map((c: { label: string }) => c.label)).toEqual(['a', 'c']);
  });
});
