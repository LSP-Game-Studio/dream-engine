// 排队编译：不限条数时和直接调用一样；限了就先进先出；编译进程断了才重编
import { describe, expect, it } from 'vitest';
import { compileJobs, createCompileQueue } from './compile';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));
const wait = (): Promise<void> => Promise.resolve();

describe('createCompileQueue', () => {
  it('缺省不限条数：交来的那一刻就同步执行，不排队', () => {
    const q = createCompileQueue();
    const ran: number[] = [];
    for (let i = 0; i < 20; i++) void q.run(async () => void ran.push(i));
    expect(ran).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(q.waiting).toBe(0);
  });

  it('一条一条：同时只编一条，先进先出；没轮到的 make 一次都没被调用', async () => {
    const q = createCompileQueue({ jobs: 1 });
    const started: number[] = [];
    let busy = 0;
    let most = 0;
    const all = [0, 1, 2, 3].map((i) =>
      q.run(async () => {
        started.push(i);
        most = Math.max(most, ++busy);
        await tick();
        busy--;
        return i * 10;
      }),
    );
    expect(started).toEqual([0]);
    expect(q.waiting).toBe(3);
    expect(await Promise.all(all)).toEqual([0, 10, 20, 30]);
    expect(started).toEqual([0, 1, 2, 3]);
    expect(most).toBe(1);
    expect(q.waiting).toBe(0);
  });

  it('两条：最多同时两条', async () => {
    const q = createCompileQueue({ jobs: 2 });
    let busy = 0;
    let most = 0;
    await Promise.all(Array.from({ length: 7 }, () => q.run(async () => {
      most = Math.max(most, ++busy);
      await tick();
      busy--;
    })));
    expect(most).toBe(2);
  });

  it('断了就歇一下重编，一次比一次歇得久；一直断试四次；别的错不重编；都不挡后面的', async () => {
    const naps: number[] = [];
    const q = createCompileQueue({ jobs: 1, pause: 300, wait: async (ms) => void naps.push(ms) });
    const tries: Record<string, number> = {};
    const ask = (name: string): Promise<string> =>
      q.run(async () => {
        const n = (tries[name] = (tries[name] ?? 0) + 1);
        if (name === '断两次' && n < 3) throw new Error('XPC_ERROR_CONNECTION_INTERRUPTED');
        if (name === '一直断') throw new Error('connection interrupted');
        if (name === '写错了') throw new Error('语法不对');
        return name;
      });
    const got = await Promise.allSettled(['甲', '断两次', '写错了', '一直断', '乙'].map(ask));
    expect(got.map((g) => g.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'rejected', 'fulfilled']);
    expect(tries).toEqual({ 甲: 1, 断两次: 3, 写错了: 1, 一直断: 4, 乙: 1 });
    expect(naps).toEqual([300, 600, 300, 600, 900]);
  });

  it('歇着的时候占着位子：后面的等它重编完', async () => {
    const order: string[] = [];
    let wake = (): void => undefined;
    const q = createCompileQueue({ jobs: 1, wait: () => new Promise((r) => (wake = r)) });
    let n = 0;
    const a = q.run(async () => {
      order.push('甲');
      if (n++ === 0) throw new Error('interrupted');
    });
    const b = q.run(async () => void order.push('乙'));
    await tick();
    expect(order).toEqual(['甲']);
    wake();
    await Promise.all([a, b]);
    expect(order).toEqual(['甲', '甲', '乙']);
  });

  it('make 当场抛错也算这一条失败，位子照样让出来', async () => {
    const q = createCompileQueue({ jobs: 1, wait });
    const bad = q.run((): Promise<void> => {
      throw new Error('坏了');
    });
    const good = q.run(async () => 1);
    await expect(bad).rejects.toThrow('坏了');
    expect(await good).toBe(1);
  });

  it('条数填得不像话（0、负数、NaN）当 1，不会卡死', async () => {
    for (const jobs of [0, -3, NaN]) expect(await createCompileQueue({ jobs }).run(async () => 7)).toBe(7);
  });
});

describe('compileJobs', () => {
  it("'auto' 和不给：苹果触屏设备 1 条，别的不限；给了数就用那个数", () => {
    const phone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 };
    const pc = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0 };
    expect(compileJobs(undefined, phone)).toBe(1);
    expect(compileJobs('auto', phone)).toBe(1);
    expect(compileJobs(undefined, pc)).toBe(Infinity);
    expect(compileJobs(4, phone)).toBe(4);
  });
});
