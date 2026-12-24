// 地址带标记、解开 gzip：页面上、后台线程里、开发时没有表，三种情形。
import { afterEach, describe, expect, it } from 'vitest';
import { pageFiles, unpackBytes, useFiles, versioned } from './fetch';

const table = { 'props/pine.wxm': 'zabc', 'tex/moss 1.webp': 'def' };
const g = globalThis as { document?: unknown; __FILES?: unknown; __FILES_BASE?: unknown };
/** 装成一个页面 */
const page = (baseURI: string, files?: object, base?: string): void => {
  g.document = { baseURI };
  if (files) g.__FILES = files;
  if (base) g.__FILES_BASE = base;
};
afterEach(() => {
  useFiles(null);
  delete g.document;
  delete g.__FILES;
  delete g.__FILES_BASE;
});

describe('versioned', () => {
  it('没有页面也没有表（Node）：原样', () => {
    expect(pageFiles()).toBeNull();
    expect(versioned('./props/pine.wxm')).toBe('./props/pine.wxm');
  });

  it('开发时的页面没有表：原样，一个字都不改', () => {
    page('http://x.test/game/?a=1');
    for (const u of ['./props/pine.wxm', '/props/a b.wxm', 'http://y.test/a', 'data:,x']) expect(versioned(u)).toBe(u);
    expect(pageFiles()).toEqual({ base: 'http://x.test/game/', table: null });
  });

  it('页面上：表里有的带标记，原有的参数留着；没有的、别的站的、data: 和 blob: 原样', () => {
    page('http://x.test/game/index.html?a=1', table);
    expect(versioned('./props/pine.wxm')).toBe('http://x.test/game/props/pine.wxm?v=zabc');
    expect(versioned('/game/tex/moss%201.webp?w=2#t')).toBe('http://x.test/game/tex/moss%201.webp?w=2&v=def#t');
    expect(versioned(versioned('props/pine.wxm'))).toBe('http://x.test/game/props/pine.wxm?v=zabc');
    for (const u of ['./props/none.wxm', './constructor', '/props/pine.wxm', 'http://y.test/game/props/pine.wxm', 'data:,x', 'blob:http://x.test/game/props/pine.wxm', '%zz']) expect(versioned(u)).toBe(u);
  });

  it('不在根上的页面：根由首页里那段脚本给', () => {
    page('http://x.test/game/tools/view.html', table, 'http://x.test/game/');
    expect(versioned('../props/pine.wxm')).toBe('http://x.test/game/props/pine.wxm?v=zabc');
  });

  it('后台线程：页面把表传过来，相对地址按页面的根算；开发时没有表也一样算', () => {
    page('http://x.test/game/', table);
    const sent = structuredClone(pageFiles());
    delete g.document;
    delete g.__FILES;
    useFiles(sent);
    expect(versioned('./props/pine.wxm')).toBe('http://x.test/game/props/pine.wxm?v=zabc');
    expect(versioned('./props/none.wxm')).toBe('http://x.test/game/props/none.wxm');
    useFiles({ base: 'http://x.test/game/', table: null });
    expect(versioned('./props/pine.wxm')).toBe('http://x.test/game/props/pine.wxm');
    expect(versioned('http://y.test/a')).toBe('http://y.test/a');
  });
});

describe('unpackBytes', () => {
  const plain = new TextEncoder().encode('顶点 '.repeat(500));
  const gzip = async (b: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> => new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

  it('压过的解开，ArrayBuffer 和切出来的一段都行', async () => {
    const z = await gzip(plain);
    expect(z.byteLength).toBeLessThan(plain.length);
    expect(await unpackBytes(z)).toEqual(plain);
    const wide = new Uint8Array(z.byteLength + 7);
    wide.set(new Uint8Array(z), 5);
    expect(await unpackBytes(wide.subarray(5, 5 + z.byteLength))).toEqual(plain);
  });

  it('没压过的原样返回（同一个数组），空文件也是', async () => {
    expect(await unpackBytes(plain)).toBe(plain);
    expect(await unpackBytes(new ArrayBuffer(0))).toHaveLength(0);
    expect(await unpackBytes(Uint8Array.of(0x1f, 0x8b))).toHaveLength(2);
  });

  it('压过但下载断了的要报错，不能给半截', async () => {
    const z = new Uint8Array(await gzip(plain));
    await expect(unpackBytes(z.slice(0, z.length - 9))).rejects.toThrow();
  });
});
