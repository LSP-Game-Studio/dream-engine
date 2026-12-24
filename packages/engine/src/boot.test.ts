// 出事之后的几件小事：第一条错误不被盖掉、上回是不是正常退出、显卡断开先存再重载而且不会循环。window 和存储用替身。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBoot } from './boot';
import type { BootOptions, BootWindow } from './boot';

// 类型检查：浏览器的 window 能直接给
export const windowFits = (w: Window): BootWindow => w;

const store = (): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
};

/** 一个标签页：存储跨载入留着，每次 load 是一张新页面 */
function tab() {
  const local = store(), session = store();
  const t = {
    local,
    session,
    reloads: 0,
    time: 0,
    load(o: Partial<BootOptions> = {}) {
      const listeners = new Map<string, ((e: unknown) => void)[]>();
      const w = {
        localStorage: local,
        sessionStorage: session,
        location: { reload: () => (t.reloads++, w.fire('pagehide', {})) },
        addEventListener: (type: string, f: (e: Event) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), f as (e: unknown) => void]),
        fire: (type: string, e: unknown) => listeners.get(type)?.forEach((f) => f(e)),
        __error: undefined as string | undefined,
      };
      return { w, boot: createBoot({ key: 'g', window: w, now: () => t.time, ...o }) };
    },
  };
  return t;
}

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe('错误留底', () => {
  it('只留第一条，写进 window.__error；下回还查得到', () => {
    const t = tab();
    const { w, boot } = t.load();
    expect([boot.error, boot.lastError]).toEqual([null, null]);
    boot.fail('先坏的');
    boot.fail('跟着坏的');
    expect([boot.error, w.__error]).toEqual(['先坏的', '先坏的']);
    expect(console.error).toHaveBeenCalledTimes(2);
    expect(t.load().boot.lastError).toMatch(/^\d{4}-.*Z 先坏的$/);
  });
  it('没人接的错误也记；ResizeObserver 的提醒不算', () => {
    const { w, boot } = tab().load();
    w.fire('error', { message: 'ResizeObserver loop completed with undelivered notifications.' });
    expect(boot.error).toBeNull();
    w.fire('unhandledrejection', { reason: '没人接' });
    w.fire('error', { message: '后来的' });
    expect(boot.error).toBe('没人接');
  });
  it('页面自己已经写过 window.__error 的不盖', () => {
    const { w, boot } = tab().load();
    w.__error = '页面写的';
    boot.fail('后来的');
    expect(w.__error).toBe('页面写的');
  });
});

describe('上回是不是正常退出', () => {
  it('第一次来、正常关掉再来：不算；没走 pagehide 就没了：算', () => {
    const t = tab();
    const first = t.load();
    expect(first.boot.crashed).toBe(false);
    first.w.fire('pagehide', {});
    expect(t.load().boot.crashed).toBe(false);
    expect(t.load().boot.crashed).toBe(true);
  });
  it('从往返缓存里回来之后才崩的，也算', () => {
    const t = tab();
    const { w } = t.load();
    w.fire('pagehide', {});
    w.fire('pageshow', { persisted: false });
    expect(t.local.getItem('g.open')).toBeNull();
    w.fire('pageshow', { persisted: true });
    expect(t.load().boot.crashed).toBe(true);
  });
});

describe('显卡断开', () => {
  it('等存完了才重载；载回来知道是接着上回的；再断就不载了，照样先存', async () => {
    const t = tab();
    const order: string[] = [];
    const save = async (): Promise<void> => {
      await Promise.resolve();
      order.push(`存 ${t.reloads}`);
    };
    const p = t.load().boot.lost('断了', save);
    expect(t.reloads).toBe(0);
    expect(await p).toBe(true);
    const again = t.load().boot;
    expect(again.crashed).toBe(true);
    expect(again.lastError).toContain('断了');
    expect(await again.lost('又断了', save)).toBe(false);
    expect(t.reloads).toBe(1);
    expect(order).toEqual(['存 0', '存 1']);
  });
  it('没存成（同步、异步抛错）：不重载', async () => {
    for (const save of [() => { throw new Error('满了'); }, () => Promise.reject(new Error('满了'))]) {
      const t = tab();
      expect(await t.load().boot.lost('断了', save)).toBe(false);
      expect(t.reloads).toBe(0);
    }
  });
  it('一直存不完：等到时限就当没存成；后来才存完也不再重载', async () => {
    vi.useFakeTimers();
    try {
      const t = tab();
      let finish = (): void => {};
      const done = vi.fn();
      const p = t.load().boot.lost('断了', () => new Promise<void>((ok) => (finish = ok))).then(done);
      await vi.advanceTimersByTimeAsync(4999);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toHaveBeenCalledWith(false);
      finish();
      await p;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.reloads).toBe(0);
      // 时限以内存完的照常重载，不留计时器
      const slow = tab(), q = slow.load({ saveTimeout: 300 }).boot.lost('断了', () => new Promise<void>((ok) => setTimeout(ok, 200)));
      await vi.advanceTimersByTimeAsync(200);
      expect(await q).toBe(true);
      expect([slow.reloads, vi.getTimerCount()]).toEqual([1, 0]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('同一页里叫几次只办一次', async () => {
    const t = tab(), { boot } = t.load(), save = vi.fn();
    expect(await Promise.all([boot.lost('断了', save), boot.lost('断了', save)])).toEqual([true, true]);
    expect([t.reloads, save.mock.calls.length]).toEqual([1, 1]);
  });
  it('稳稳跑了很久才又断的，次数从头数', async () => {
    const t = tab();
    await t.load().boot.lost('断了');
    const { boot } = t.load();
    t.time += 600_001;
    expect(await boot.lost('又断了')).toBe(true);
    expect(t.reloads).toBe(2);
    expect(await t.load().boot.lost('马上又断')).toBe(false);
  });
});

describe('存储用不了', () => {
  it('一读就抛的、写不进的：照常工作，不自动重载', async () => {
    const broken = { get localStorage(): never { throw new Error('不许'); }, get sessionStorage(): never { throw new Error('不许'); } };
    const reload = vi.fn();
    const w = Object.defineProperties({ location: { reload }, addEventListener: () => {} }, Object.getOwnPropertyDescriptors(broken)) as unknown as BootWindow;
    const boot = createBoot({ key: 'g', window: w, now: () => 0 });
    boot.fail('坏了');
    expect([boot.crashed, boot.lastError, boot.error]).toEqual([false, null, '坏了']);
    expect(await boot.lost('断了')).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
  it('persist: false 不读不写，也不重载', async () => {
    const t = tab();
    t.load();
    const before = new Map(t.local.map);
    const { boot } = t.load({ persist: false });
    boot.fail('坏了');
    expect(boot.crashed).toBe(false);
    expect(await boot.lost('断了')).toBe(false);
    expect(t.local.map).toEqual(before);
    expect([t.session.map.size, t.reloads]).toEqual([0, 0]);
  });
});
