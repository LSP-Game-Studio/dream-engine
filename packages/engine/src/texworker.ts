// 压贴图的后台线程（texcompress.ts 起它）：收一个 TexJob，回一个 TexResult。
// 解图：createImageBitmap + OffscreenCanvas（2D 画布读像素时会把预乘还原回来：带透明度的像素有一点舍入，不透明的原样）。
// 缓存：IndexedDB（库 dream-texcache，一条 = 一张贴图压好的整条 mip 链），四十五天没用过的在开库时清掉。
import BASIS from '../vendor/basis/basis_transcoder.mjs';
import { transcodeKtx2 } from './ktx2';
import type { Ktx2Module } from './ktx2';
import { runJob } from './texjob';
import type { CachedTex, TexEnv, TexJob, TexResult } from './texjob';

const DB_NAME = 'dream-texcache';
const STORE = 'tex';
const KEEP_MS = 45 * 24 * 3600 * 1000;
/** 命中时隔这么久才回写一次"最近用过"的时间（每次都写白费磁盘） */
const TOUCH_MS = 24 * 3600 * 1000;

interface Stored extends CachedTex {
  used: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
    req.onsuccess = () => {
      const db = req.result;
      sweep(db);
      resolve(db);
    };
  });
  return dbPromise;
}

/** 清掉很久没用过的（别的线程也在清：删两遍没关系） */
function sweep(db: IDBDatabase): void {
  try {
    const cutoff = Date.now() - KEEP_MS;
    const cursor = db.transaction(STORE, 'readwrite').objectStore(STORE).openCursor();
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (c === null) return;
      if (((c.value as Stored).used ?? 0) < cutoff) c.delete();
      c.continue();
    };
  } catch {
    // 清不了就不清
  }
}

/**
 * KTX2 的转码器（Basis Universal，vendor/basis）。胶水代码（50 KB）跟着这个线程的脚本一起来：静态引入，
 * 游戏的打包配置不用为它改（线程脚本里的动态引入要求把线程打成 ES 模块）。一兆的 WebAssembly 到第一张 KTX2 贴图来了才下载、
 * 才编译；不用 KTX2 贴图的游戏不下载它。每个线程各载一份
 */
let basis: Promise<Ktx2Module> | null = null;
function loadBasis(): Promise<Ktx2Module> {
  basis ??= (async () => {
    // 字节自己取了再给它：让它自己取的话走的是边下边编译，服务器没把 .wasm 标成 application/wasm 时会先报两行错再退回来
    // （功能不受影响，但游戏的错误日志会记上一笔）；一兆的模块整块编译也就几十毫秒
    const res = await fetch(new URL('../vendor/basis/basis_transcoder.wasm', import.meta.url));
    if (!res.ok) throw new Error(`KTX2 转码器取不到（${res.status}）`);
    const mod = await BASIS({ wasmBinary: new Uint8Array(await res.arrayBuffer()) });
    mod.initializeBasis();
    return mod;
  })();
  return basis;
}

const env: TexEnv = {
  async transcode(bytes, caps) {
    return transcodeKtx2(await loadBasis(), bytes, caps);
  },
  async decode(bytes, mimeType) {
    const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('后台线程里拿不到 2D 画布');
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    bitmap.close();
    return { pixels: new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength), width: img.width, height: img.height };
  },
  async cacheGet(key) {
    const db = await openDb();
    if (db === null) return null;
    return new Promise<CachedTex | null>((resolve) => {
      const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      const req = store.get(key);
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const v = req.result as Stored | undefined;
        if (v === undefined) {
          resolve(null);
          return;
        }
        const now = Date.now();
        if (now - (v.used ?? 0) > TOUCH_MS) store.put({ ...v, used: now }, key);
        resolve({ width: v.width, height: v.height, alpha: v.alpha, levels: v.levels });
      };
    });
  },
  async cachePut(key, value) {
    const db = await openDb();
    if (db === null) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ ...value, used: Date.now() } satisfies Stored, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  },
  now: () => performance.now(),
};

const scope = self as unknown as { onmessage: ((e: MessageEvent<TexJob>) => void) | null; postMessage(message: TexResult, transfer: Transferable[]): void };
scope.onmessage = (e) => {
  void runJob(e.data, env).then((result) => {
    // 块的缓冲直接转给主线程（不复制）。缓存里存的是 put 时克隆的那一份，不受影响
    const transfer: Transferable[] = [];
    for (const l of result.levels) if (l.blocks.byteOffset === 0 && l.blocks.byteLength === l.blocks.buffer.byteLength) transfer.push(l.blocks.buffer as ArrayBuffer);
    scope.postMessage(result, transfer);
  });
};
