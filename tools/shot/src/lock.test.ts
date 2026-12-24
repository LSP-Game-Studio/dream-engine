// 截图的号牌：拿满了要等、放了就轮到、没人要的收得走、全占住；另开进程真的抢一次。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error 工具是纯 JS，没有类型声明
import { slotGroup, takeSlot, trySlot } from './lock.mjs';

const root = mkdtempSync(join(tmpdir(), 'dream-lock-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = (): string => join(root, `d${n++}`);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('号牌', () => {
  it('拿满了要等，说得出在等谁；放掉就轮到', async () => {
    const dir = fresh(), said: string[] = [];
    const o = { dir, slots: 2, poll: 10, say: (s: string) => said.push(s) };
    const a = await takeSlot({ ...o, what: '甲' });
    const b = await takeSlot({ ...o, what: '乙' });
    let third = false;
    const c = takeSlot(o).then((s: { release(): void }) => ((third = true), s));
    await sleep(80);
    expect(third).toBe(false);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/甲.*乙/);
    a.release();
    (await c).release();
    b.release();
    expect(existsSync(join(dir, 'local.0')) || existsSync(join(dir, 'local.1'))).toBe(false);
  });

  it('不同的渲染机器各排各的', async () => {
    const o = { dir: fresh(), slots: 1, poll: 10, wait: 200, say: () => {} };
    const here = await takeSlot({ ...o, group: slotGroup(null) });
    const there = await takeSlot({ ...o, group: slotGroup('user@some-host') });
    await expect(takeSlot({ ...o, group: slotGroup(null) })).rejects.toThrow(/等不到/);
    here.release();
    there.release();
  });

  it('进程不在了的马上收走，不等心跳超时', async () => {
    const dir = fresh(), slot = join(dir, 'local.0');
    const dead = spawn(process.execPath, ['-e', '0']);
    await new Promise((r) => dead.once('close', r));
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, 'owner.json'), JSON.stringify({ pid: dead.pid, since: 0, token: 'x' }));
    (await takeSlot({ dir, slots: 1, poll: 10, wait: 500, say: () => {} })).release();
  });

  it('心跳断了的收走；有心跳的放多久都不收', async () => {
    mkdirSync(join(root, 'beat'), { recursive: true });
    const slot = join(root, 'beat', 's');
    const a = trySlot(slot, { beat: 20, stale: 300 });
    await sleep(600);
    expect(trySlot(slot, { stale: 300 })).toBeNull();
    a.release();
    const b = trySlot(slot, { beat: 1e6, stale: 300 });
    utimesSync(slot, new Date(Date.now() - 1000), new Date(Date.now() - 1000));
    const c = trySlot(slot, { stale: 300 });
    expect(c).not.toBeNull();
    // 被收走的人后来才放：不能把新主人的也放掉
    b.release();
    expect(existsSync(slot)).toBe(true);
    c.release();
    expect(existsSync(slot)).toBe(false);
  });

  it('全占住：等别人都放了才拿到，拿着时谁也进不来；没等到的不留半块', async () => {
    const dir = fresh(), o = { dir, slots: 2, poll: 10, say: () => {} };
    const a = await takeSlot(o);
    await expect(takeSlot({ ...o, exclusive: true, wait: 100 })).rejects.toThrow(/等不到/);
    a.release();
    const all = await takeSlot({ ...o, exclusive: true, wait: 500 });
    await expect(takeSlot({ ...o, wait: 100 })).rejects.toThrow(/等不到/);
    all.release();
    (await takeSlot({ ...o, exclusive: true, wait: 500 })).release();
  });

  it('几个进程抢一块：同一时刻只有一个拿着', async () => {
    const dir = fresh(), log = join(dir, 'busy');
    mkdirSync(dir, { recursive: true });
    // 拿到以后独占地建一个文件：已经在了就是有两个人同时拿着
    const code = `import { takeSlot } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'lock.mjs')).href)};
      import { closeSync, openSync, rmSync } from 'node:fs';
      for (let i = 0; i < 6; i++) {
        const s = await takeSlot({ dir: ${JSON.stringify(dir)}, slots: 1, poll: 3, wait: 15000, say() {} });
        closeSync(openSync(${JSON.stringify(log)}, 'wx'));
        await new Promise((r) => setTimeout(r, 5));
        rmSync(${JSON.stringify(log)});
        s.release();
      }`;
    const run = (): Promise<string> =>
      new Promise((ok) => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', code]);
        let err = '';
        p.stderr.on('data', (d) => (err += d));
        p.once('close', (c) => ok(c === 0 ? '' : `${c} ${err}`));
      });
    expect(await Promise.all([run(), run(), run()])).toEqual(['', '', '']);
  });
});
