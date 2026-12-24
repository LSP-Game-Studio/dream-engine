// 截图的号牌：同一台渲染机器上同时最多开几个浏览器，多出来的排队。
// 按渲染的机器分组（本机一组，SHOT_REMOTE 的每台主机各一组），画在两台机器上的不互相等。
// 号牌放在本机的公共临时目录里，所以几个仓库、几个进程之间也排得上。排的是从这台电脑发起的；别的电脑发起的看不见。
//   SHOT_SLOTS     每组几块（缺省 2）
//   SHOT_LOCK_DIR  放在哪（缺省 <系统临时目录>/dream-shot-lock）
// 约定：
//   - 一块号牌是一个目录（建目录是原子的），里面的 owner.json 写着谁拿着；拿着的人每 15 秒碰一下目录的修改时间
//   - 主人的进程不在了、或者 90 秒没有心跳，就算没人要了，后来的人收走
//   - exclusive：把一组全占住（量帧时间用，旁边有人截图读数就不准）
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BEAT = 15_000;
const STALE = 90_000;

/** 这台机器上的哪一组：host 是远程主机名，null = 本机 */
export const slotGroup = (host) => (host ? `remote-${host.replace(/[^\w.-]/g, '_')}` : 'local');

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH'; // EPERM = 有这个进程，只是不归我管
  }
};

const readOwner = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8'));
  } catch {
    return null; // 刚建好还没写，或者刚放掉
  }
};

/** 这块号牌还有没有人要 */
function abandoned(dir, stale) {
  let mtime;
  try {
    mtime = statSync(dir).mtimeMs;
  } catch {
    return false; // 已经放掉了，直接去抢
  }
  const owner = readOwner(dir);
  return Date.now() - mtime > stale || (owner !== null && !alive(owner.pid));
}

/** 收走没人要的号牌。两个人同时看见它没人要时只让一个去收，不然后收的那个会把先收的人刚拿到的也删了 */
function reclaim(dir, stale) {
  const gate = `${dir}.reclaim`;
  try {
    mkdirSync(gate);
  } catch {
    try {
      if (Date.now() - statSync(gate).mtimeMs > 10_000) rmSync(gate, { recursive: true, force: true }); // 收到一半死掉的
    } catch {
      /* 别人收完了 */
    }
    return;
  }
  try {
    if (abandoned(dir, stale)) rmSync(dir, { recursive: true, force: true });
  } finally {
    rmSync(gate, { recursive: true, force: true });
  }
}

/** 试着拿一块：拿到返回 { release() }，有人拿着返回 null */
export function trySlot(dir, { what = '', beat = BEAT, stale = STALE } = {}) {
  const take = () => {
    try {
      mkdirSync(dir);
      return true;
    } catch (e) {
      // Windows 上正在被删的目录报 EPERM / EACCES：和有人拿着一样，等下一轮
      if (e.code === 'EEXIST' || e.code === 'EPERM' || e.code === 'EACCES') return false;
      throw e;
    }
  };
  if (!take()) {
    if (!abandoned(dir, stale)) return null;
    reclaim(dir, stale);
    if (!take()) return null;
  }
  const token = randomUUID();
  writeFileSync(join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, what, since: Date.now(), token }));
  const mine = () => readOwner(dir)?.token === token;
  const timer = setInterval(() => {
    try {
      if (mine()) utimesSync(dir, new Date(), new Date());
    } catch {
      /* 被收走了：画面已经在画，不打断 */
    }
  }, beat);
  timer.unref();
  const release = () => {
    clearInterval(timer);
    process.removeListener('exit', release);
    if (mine()) rmSync(dir, { recursive: true, force: true });
  };
  process.once('exit', release);
  return { release };
}

/**
 * 排队拿号牌，拿到为止。返回 { release() }，用完一定要放。
 * o.group 哪一组（slotGroup）；o.what 写给别人看的"在干什么"；o.exclusive 全占住；o.wait 最多等多少毫秒（缺省 15 分钟）
 * o.say 打印在等谁（缺省写到标准错误，不混进标准输出的 JSON）
 */
export async function takeSlot(o = {}) {
  const slots = Math.max(1, Math.floor(Number(o.slots ?? process.env.SHOT_SLOTS ?? 2)) || 2);
  const root = o.dir ?? process.env.SHOT_LOCK_DIR ?? join(tmpdir(), 'dream-shot-lock');
  const { group = 'local', what = '', exclusive = false, wait = 900_000, poll = 400, say = (s) => console.error(s), beat, stale } = o;
  mkdirSync(root, { recursive: true });
  const dirs = Array.from({ length: slots }, (_, i) => join(root, `${group}.${i}`));
  const held = [];
  const release = () => {
    for (const h of held.splice(0)) h.release();
  };
  const start = Date.now();
  let told = -Infinity;
  try {
    for (;;) {
      // 全占时按号从小到大一块块拿、拿到的不放：两个都要全占的人不会互相卡死
      while (held.length < (exclusive ? slots : 1)) {
        let got = null;
        for (const d of exclusive ? [dirs[held.length]] : dirs) if ((got = trySlot(d, { what, beat, stale }))) break;
        if (!got) break;
        held.push(got);
      }
      if (held.length === (exclusive ? slots : 1)) return { release };
      const now = Date.now();
      const who = () =>
        dirs
          .slice(held.length && exclusive ? held.length : 0)
          .map(readOwner)
          .filter(Boolean)
          .map((w) => `进程 ${w.pid}${w.what ? `（${w.what}）` : ''}，拿了 ${Math.round((now - w.since) / 1000)} 秒`)
          .join('；') || '刚放掉';
      if (now - start > wait) throw new Error(`等不到截图的号牌（${group}，等了 ${Math.round(wait / 1000)} 秒）：${who()}`);
      if (now - told > 30_000) {
        told = now;
        say(`在等截图的号牌（${group}）：${who()}`);
      }
      await new Promise((r) => setTimeout(r, poll));
    }
  } catch (e) {
    release();
    throw e;
  }
}
