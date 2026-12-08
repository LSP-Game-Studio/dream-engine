// 贴图压缩的活（runJob：缓存、尺寸检查）和调度（TextureCompressor：排活、线程坏了退回）。线程和解图都用替身。
import { describe, expect, it } from 'vitest';
import { blockTextureFormat } from './resources';
import { TextureCompressor, defaultWorkerCount, pickBlockFormat } from './texcompress';
import type { TexWorkerLike } from './texcompress';
import { cacheKey, fingerprint, runJob } from './texjob';
import type { CachedTex, TexEnv, TexJob, TexResult } from './texjob';

function solid(w: number, h: number, a = 255): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < px.length; i += 4) px.set([120, 60, 30, a], i);
  return px;
}

function fakeEnv(decoded: { pixels: Uint8Array; width: number; height: number }): TexEnv & { store: Map<string, CachedTex>; decodes: number } {
  const store = new Map<string, CachedTex>();
  let t = 0;
  const env = {
    store,
    decodes: 0,
    async decode() {
      env.decodes++;
      return decoded;
    },
    async cacheGet(key: string) {
      return store.get(key) ?? null;
    },
    async cachePut(key: string, value: CachedTex) {
      store.set(key, value);
    },
    now: () => (t += 5),
  };
  return env;
}

describe('runJob', () => {
  const job = (o: Partial<TexJob> = {}): TexJob => ({ id: 7, format: 'bc7', srgb: true, cache: true, bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/webp', ...o });

  it('第一次：解图、压整条 mip 链、记进缓存；第二次同样的输入直接取缓存、不再解图', async () => {
    const env = fakeEnv({ pixels: solid(16, 8), width: 16, height: 8 });
    const first = await runJob(job(), env);
    expect(first).toMatchObject({ id: 7, ok: true, width: 16, height: 8, alpha: false, cached: false });
    expect(first.levels.map((l) => l.width)).toEqual([16, 8, 4, 2, 1]);
    expect(env.store.size).toBe(1);
    const second = await runJob(job({ id: 8 }), env);
    expect(second).toMatchObject({ id: 8, ok: true, cached: true, width: 16, height: 8 });
    expect(env.decodes).toBe(1);
  });

  it('cache = false：不读也不写缓存', async () => {
    const env = fakeEnv({ pixels: solid(8, 8), width: 8, height: 8 });
    await runJob(job({ cache: false }), env);
    await runJob(job({ cache: false }), env);
    expect(env.store.size).toBe(0);
    expect(env.decodes).toBe(2);
  });

  it('直接给像素：不解图；图里有透明的像素会报出来', async () => {
    const env = fakeEnv({ pixels: solid(4, 4), width: 4, height: 4 });
    const r = await runJob({ id: 1, format: 'astc4x4', srgb: false, cache: false, pixels: solid(8, 8, 100), width: 8, height: 8 }, env);
    expect(r).toMatchObject({ ok: true, alpha: true, width: 8, height: 8 });
    expect(env.decodes).toBe(0);
  });

  it('尺寸不是 4 的倍数、像素数对不上、解图出错：ok = false 带原因，不抛', async () => {
    const odd = await runJob(job(), fakeEnv({ pixels: solid(10, 8), width: 10, height: 8 }));
    expect(odd.ok).toBe(false);
    expect(odd.reason).toContain('4 的倍数');
    const short = await runJob(job(), fakeEnv({ pixels: new Uint8Array(12), width: 8, height: 8 }));
    expect(short.ok).toBe(false);
    const env = fakeEnv({ pixels: solid(8, 8), width: 8, height: 8 });
    env.decode = async () => {
      throw new Error('坏图');
    };
    const bad = await runJob(job(), env);
    expect(bad).toMatchObject({ ok: false, reason: '坏图' });
  });

  it('缓存读写出错不影响结果', async () => {
    const env = fakeEnv({ pixels: solid(8, 8), width: 8, height: 8 });
    env.cacheGet = async () => {
      throw new Error('库打不开');
    };
    env.cachePut = async () => {
      throw new Error('满了');
    };
    expect((await runJob(job(), env)).ok).toBe(true);
  });

  it('缓存的键：格式、sRGB、内容变了都不一样；同样的输入一样', () => {
    const a = cacheKey(job());
    expect(cacheKey(job())).toBe(a);
    expect(cacheKey(job({ format: 'astc4x4' }))).not.toBe(a);
    expect(cacheKey(job({ srgb: false }))).not.toBe(a);
    expect(cacheKey(job({ bytes: new Uint8Array([1, 2, 4]) }))).not.toBe(a);
    // 同样的像素、不同的宽高是两张图
    const p = solid(8, 4);
    expect(cacheKey(job({ bytes: undefined, pixels: p, width: 8, height: 4 }))).not.toBe(cacheKey(job({ bytes: undefined, pixels: p, width: 4, height: 8 })));
    expect(fingerprint(new Uint8Array([0]))).not.toBe(fingerprint(new Uint8Array([0, 0])));
  });
});

/** 线程的替身：收到活记下来，测试自己决定什么时候回 */
class FakeWorker implements TexWorkerLike {
  onmessage: ((e: { data: TexResult }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  jobs: TexJob[] = [];
  terminated = false;
  postMessage(job: TexJob): void {
    this.jobs.push(job);
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(ok = true, cached = false): void {
    const job = this.jobs.shift()!;
    this.onmessage?.({ data: { id: job.id, ok, reason: ok ? undefined : '压不了', width: 8, height: 8, alpha: false, cached, levels: [], ms: 10 } });
  }
}

describe('TextureCompressor', () => {
  const make = (size = 2): { c: TextureCompressor; workers: FakeWorker[] } => {
    const workers: FakeWorker[] = [];
    const c = new TextureCompressor('bc7', () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }, size, true);
    return { c, workers };
  };
  const bytes = new Uint8Array([9, 9, 9]);

  it('线程用到才起，最多起 size 个；多出来的活排队，有线程空了接着干', async () => {
    const { c, workers } = make(2);
    expect(workers).toHaveLength(0);
    const a = c.encodeImage(bytes, 'image/webp', true);
    const b = c.encodeImage(bytes, 'image/webp', true);
    const d = c.encodeImage(bytes, 'image/webp', false);
    expect(workers).toHaveLength(2);
    expect(workers[0]!.jobs).toHaveLength(1);
    expect(workers[1]!.jobs).toHaveLength(1);
    workers[0]!.reply();
    expect((await a)?.ok).toBe(true);
    // 第三个活排给了刚空出来的那个线程
    expect(workers[0]!.jobs).toHaveLength(1);
    expect(workers[0]!.jobs[0]).toMatchObject({ srgb: false, format: 'bc7', cache: true, mimeType: 'image/webp' });
    workers[1]!.reply(true, true);
    workers[0]!.reply();
    expect((await b)?.cached).toBe(true);
    expect((await d)?.ok).toBe(true);
    expect(c.stats).toMatchObject({ done: 3, cached: 1, failed: 0, workerMs: 30 });
  });

  it('送去线程的是一份拷贝：调用方的字节不动', async () => {
    const { c, workers } = make(1);
    const src = new Uint8Array([1, 2, 3, 4]);
    void c.encodeImage(src, 'image/png', true);
    expect(workers[0]!.jobs[0]!.bytes).not.toBe(src);
    expect([...workers[0]!.jobs[0]!.bytes!]).toEqual([1, 2, 3, 4]);
    expect([...src]).toEqual([1, 2, 3, 4]);
  });

  it('这张压不了：返回 null、记下原因，线程接着用', async () => {
    const { c, workers } = make(1);
    const a = c.encodePixels(new Uint8Array(16), 2, 2, true);
    workers[0]!.reply(false);
    expect(await a).toBeNull();
    expect(c.stats).toMatchObject({ failed: 1, lastFailure: '压不了' });
    const b = c.encodeImage(bytes, 'image/webp', true);
    workers[0]!.reply();
    expect((await b)?.ok).toBe(true);
  });

  it('线程坏了：在干的、在排的都返回 null，之后的活直接返回 null、不再起线程', async () => {
    const { c, workers } = make(1);
    const a = c.encodeImage(bytes, 'image/webp', true);
    const b = c.encodeImage(bytes, 'image/webp', true);
    workers[0]!.onerror?.({ message: '加载不了脚本' });
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    expect(workers[0]!.terminated).toBe(true);
    expect(await c.encodeImage(bytes, 'image/webp', true)).toBeNull();
    expect(workers).toHaveLength(1);
    expect(c.stats.lastFailure).toBe('加载不了脚本');
  });

  it('线程起不来（spawn 抛错）：返回 null', async () => {
    const c = new TextureCompressor('astc4x4', () => {
      throw new Error('没有 Worker');
    }, 2, false);
    expect(await c.encodeImage(bytes, 'image/webp', true)).toBeNull();
    expect(c.stats.lastFailure).toBe('没有 Worker');
  });
});

describe('选格式', () => {
  const features = (...names: string[]): { has(n: string): boolean } => ({ has: (n) => names.includes(n) });
  it('桌面 BC7，手机 ASTC，都没有不压', () => {
    expect(pickBlockFormat(features('texture-compression-bc', 'texture-compression-astc'))).toBe('bc7');
    expect(pickBlockFormat(features('texture-compression-astc', 'texture-compression-etc2'))).toBe('astc4x4');
    expect(pickBlockFormat(features('texture-compression-etc2'))).toBeNull();
  });
  it('贴图格式名：颜色贴图用 sRGB 的那一种', () => {
    expect(blockTextureFormat('bc7', true)).toBe('bc7-rgba-unorm-srgb');
    expect(blockTextureFormat('bc7', false)).toBe('bc7-rgba-unorm');
    expect(blockTextureFormat('astc4x4', true)).toBe('astc-4x4-unorm-srgb');
    expect(blockTextureFormat('astc4x4', false)).toBe('astc-4x4-unorm');
  });
  it('线程数：留两个核，最多 8 个，至少 1 个', () => {
    expect(defaultWorkerCount(32)).toBe(8);
    expect(defaultWorkerCount(8)).toBe(6);
    expect(defaultWorkerCount(4)).toBe(2);
    expect(defaultWorkerCount(1)).toBe(1);
    expect(defaultWorkerCount(undefined)).toBe(2);
  });
});
