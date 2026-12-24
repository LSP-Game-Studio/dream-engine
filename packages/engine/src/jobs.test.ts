// 一次性的后台任务：正常做完、线程那边抛错、脚本坏了、结果读不出来、超时……每一种都会结束，而且线程恰好关一次。线程用替身。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeshData } from '@dream/format';
import { runJob, serveJobs } from './jobs';
import type { JobScopeLike, JobWorkerLike } from './jobs';
import { packForTransfer, packMesh } from './meshpack';

// 类型检查：浏览器的 Worker 能直接交给 runJob
export const workerFits = (w: Worker): JobWorkerLike => w;

/** 假线程：消息照真的那样克隆 / 转移一遍，异步送到。serve 装上线程那一侧 */
class FakeWorker implements JobWorkerLike {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessageerror: ((e: unknown) => void) | null = null;
  terminated = 0;
  readonly scope: JobScopeLike = {
    onmessage: null,
    postMessage: (message, transfer) => {
      const data = structuredClone(message, { transfer });
      queueMicrotask(() => this.onmessage?.({ data }));
    },
  };
  constructor(serve?: (scope: JobScopeLike) => void) {
    serve?.(this.scope);
  }
  postMessage(message: unknown, transfer: Transferable[] = []): void {
    const data = structuredClone(message, { transfer });
    queueMicrotask(() => (this.scope.onmessage as ((e: { data: unknown }) => void) | null)?.({ data }));
  }
  terminate(): void {
    this.terminated++;
  }
}

afterEach(() => vi.useRealTimers());

describe('runJob + serveJobs', () => {
  it('做完：拿到结果，线程关一次；同步、异步的活都行', async () => {
    for (const work of [(n: number) => n * 2, async (n: number) => n * 2]) {
      const w = new FakeWorker((s) => serveJobs(work, undefined, s));
      expect(await runJob<number, number>(() => w, 21)).toBe(42);
      expect(w.terminated).toBe(1);
    }
  });

  it('不用给东西的活也会开工', async () => {
    const w = new FakeWorker((s) => serveJobs(() => 'ok', undefined, s));
    expect(await runJob<undefined, string>(() => w, undefined)).toBe('ok');
  });

  it('活里抛错（同步、异步）：拒绝，错误的话照原样，线程里的调用栈在 cause 里', async () => {
    const boom = (): never => {
      throw new Error('石头长不出来');
    };
    for (const work of [boom, async () => boom()]) {
      const w = new FakeWorker((s) => serveJobs(work, undefined, s));
      const err = await runJob(() => w, null).catch((e: unknown) => e as Error);
      expect(err).toMatchObject({ message: '石头长不出来' });
      expect(String((err as Error).cause)).toContain('jobs.test');
      expect(w.terminated).toBe(1);
    }
  });

  it('结果传不回来（里面有函数）：当出错送回来，不会干等', async () => {
    const w = new FakeWorker((s) => serveJobs(() => ({ f: () => 1 }), undefined, s));
    await expect(runJob(() => w, null)).rejects.toThrow(/clone/);
    expect(w.terminated).toBe(1);
  });

  it('线程报错、脚本加载不到、消息读不出来、回的话不是 serveJobs 的：都拒绝并关一次', async () => {
    const cases: [(w: FakeWorker) => void, RegExp][] = [
      [(w) => w.onerror?.({ message: '语法错' }), /语法错/],
      [(w) => w.onerror?.({}), /加载不到/],
      [(w) => w.onmessageerror?.({}), /读不出来/],
      [(w) => w.onmessage?.({ data: { patches: [] } }), /serveJobs/],
      [(w) => w.onmessage?.({ data: null }), /serveJobs/],
    ];
    for (const [act, why] of cases) {
      const w = new FakeWorker();
      const p = runJob(() => w, null);
      act(w);
      act(w); // 后面再来的不理
      await expect(p).rejects.toThrow(why);
      expect(w.terminated).toBe(1);
    }
  });

  it('起不来、活交不过去：拒绝', async () => {
    await expect(
      runJob(() => {
        throw new Error('不让起线程');
      }, null),
    ).rejects.toThrow('不让起线程');
    const w = new FakeWorker();
    await expect(runJob(() => w, { f: () => 1 })).rejects.toThrow(/clone/);
    expect(w.terminated).toBe(1);
  });

  it('超时：拒绝并关掉；做完了的不会再超时', async () => {
    vi.useFakeTimers();
    const stuck = new FakeWorker();
    const p = expect(runJob(() => stuck, null, { timeout: 500 })).rejects.toThrow(/500 毫秒/);
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(stuck.terminated).toBe(1);
    const quick = new FakeWorker((s) => serveJobs(() => 1, undefined, s));
    expect(await runJob(() => quick, null, { timeout: 500 })).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('缓冲是转移过去的，重复列的不会抛', async () => {
    const sent = new Float32Array([1, 2, 3]);
    let made: Float32Array | null = null;
    const w = new FakeWorker((s) =>
      serveJobs(
        (a: Float32Array) => (made = a.map((x) => x + 1)),
        (out) => [out.buffer as ArrayBuffer, out.buffer as ArrayBuffer],
        s,
      ),
    );
    const out = await runJob<Float32Array, Float32Array>(() => w, sent, { transfer: [sent.buffer, sent.buffer] });
    expect([...out]).toEqual([2, 3, 4]);
    expect(sent.length).toBe(0);
    expect(made!.length).toBe(0);
  });

  it('打包好的网格走一趟：和直接打包的一样', async () => {
    const tri = (): MeshData => ({
      name: 'tri',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      submeshes: [{ start: 0, count: 3, material: 0 }],
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    });
    const w = new FakeWorker((s) => serveJobs(() => [packForTransfer(tri())], (out) => out.flatMap((p) => p.transfer), s));
    const [got] = await runJob<null, ReturnType<typeof packForTransfer>[]>(() => w, null);
    expect(got!.packed).toEqual(packMesh(tri()));
    expect(got!.mesh.positions).toEqual(tri().positions);
  });
});
