// 贴图压缩的调度：开几个后台线程（texworker.ts），把"压这一张"的活排给空着的那个；主线程只管把压好的块传给显卡。
// 线程起不来、坏了、这张图压不了（尺寸不是 4 的倍数……）都返回 null：调用方退回不压缩的老路，画面一样只是多占显存。
// 这里不碰 GPU（格式名和上传在 resources.ts）；线程由调用方给的 spawn 起，测试里给替身。
import type { BlockFormat } from './texcodec';
import type { BlockCaps } from './ktx2';
import type { TexJob, TexResult } from './texjob';

/** 用到的 Worker 的那几样（浏览器的 Worker 满足） */
export interface TexWorkerLike {
  postMessage(message: TexJob, transfer?: Transferable[]): void;
  onmessage: ((e: { data: TexResult }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  terminate(): void;
}

export interface CompressStats {
  /** 压好的贴图张数；其中从本地缓存取的 */
  done: number;
  cached: number;
  /** 没压成（退回老路）的张数 */
  failed: number;
  /** 后台线程一共花了多少毫秒（几个线程的加起来） */
  workerMs: number;
  /** 最近一次没压成的原因 */
  lastFailure: string | null;
}

/** 设备支持哪种就用哪种：桌面 BC7，手机 ASTC；都没有 = null（不压） */
export function pickBlockFormat(features: { has(name: string): boolean }): BlockFormat | null {
  if (features.has('texture-compression-bc')) return 'bc7';
  if (features.has('texture-compression-astc')) return 'astc4x4';
  return null;
}

/** 开几个线程：留两个核给主线程和浏览器，最多 8 个、至少 1 个（第一次启动要压几十张贴图：线程多一倍，等的时间少一半） */
export function defaultWorkerCount(cores: number | undefined): number {
  return Math.min(8, Math.max(1, (cores ?? 4) - 2));
}

interface Slot {
  worker: TexWorkerLike;
  /** 正在干的活；空着是 null */
  job: { id: number; resolve: (r: TexResult | null) => void } | null;
}

interface Pending {
  job: TexJob;
  transfer: Transferable[];
  resolve: (r: TexResult | null) => void;
}

export class TextureCompressor {
  readonly stats: CompressStats = { done: 0, cached: 0, failed: 0, workerMs: 0, lastFailure: null };
  private readonly slots: Slot[] = [];
  private readonly queue: Pending[] = [];
  private nextId = 1;
  /** 线程起不来或者坏过：之后的活都直接返回 null */
  private broken = false;

  constructor(
    readonly format: BlockFormat,
    private readonly spawn: () => TexWorkerLike,
    private readonly size: number,
    /** 压好的记不记在本地（IndexedDB）：记了下次启动不用重新压 */
    private readonly cache: boolean,
  ) {}

  /** 图片文件的字节（webp / png / jpeg）→ 压好的 mip 链；null = 没压成 */
  encodeImage(bytes: Uint8Array, mimeType: string, srgb: boolean): Promise<TexResult | null> {
    // 字节多半是大文件里的一段：拷出来再转给线程（转移的是这一份拷贝，原来的还在）
    const copy = bytes.slice();
    return this.submit({ id: 0, format: this.format, srgb, cache: this.cache, bytes: copy, mimeType }, [copy.buffer]);
  }

  /** RGBA8 的像素 → 压好的 mip 链；null = 没压成。像素会被拷一份（调用方的那份不动） */
  encodePixels(pixels: Uint8Array, width: number, height: number, srgb: boolean): Promise<TexResult | null> {
    const copy = pixels.slice();
    return this.submit({ id: 0, format: this.format, srgb, cache: this.cache, pixels: copy, width, height }, [copy.buffer]);
  }

  /** 一张 KTX2（ktx2.ts）→ 按设备支持的格式转码；结果的 format 是实际转成的格式。null = 没转成 */
  transcodeKtx2(bytes: Uint8Array, caps: BlockCaps): Promise<TexResult | null> {
    const copy = bytes.slice();
    return this.submit({ id: 0, format: this.format, srgb: false, cache: false, bytes: copy, ktx2: caps }, [copy.buffer]);
  }

  /** 关掉所有线程；还在排队、在干的活都返回 null */
  dispose(): void {
    this.fail('已关闭');
  }

  private submit(job: TexJob, transfer: Transferable[]): Promise<TexResult | null> {
    if (this.broken) {
      this.stats.failed++;
      return Promise.resolve(null);
    }
    job.id = this.nextId++;
    return new Promise((resolve) => {
      this.queue.push({ job, transfer, resolve });
      this.pump();
    });
  }

  private pump(): void {
    while (this.queue.length > 0 && !this.broken) {
      let slot: Slot | null = this.slots.find((s) => s.job === null) ?? null;
      if (slot === null) {
        if (this.slots.length >= this.size) return;
        slot = this.start();
        if (slot === null) return;
      }
      const next = this.queue.shift()!;
      slot.job = { id: next.job.id, resolve: next.resolve };
      try {
        slot.worker.postMessage(next.job, next.transfer);
      } catch (e) {
        slot.job = null;
        next.resolve(null);
        this.fail(e instanceof Error ? e.message : String(e));
      }
    }
  }

  private start(): Slot | null {
    let worker: TexWorkerLike;
    try {
      worker = this.spawn();
    } catch (e) {
      this.fail(e instanceof Error ? e.message : String(e));
      return null;
    }
    const slot: Slot = { worker, job: null };
    worker.onmessage = (e) => {
      const result = e.data;
      const job = slot.job;
      if (job === null || job.id !== result.id) return;
      slot.job = null;
      this.stats.workerMs += result.ms;
      if (result.ok) {
        this.stats.done++;
        if (result.cached) this.stats.cached++;
        job.resolve(result);
      } else {
        this.stats.failed++;
        this.stats.lastFailure = result.reason ?? null;
        job.resolve(null);
      }
      this.pump();
    };
    worker.onerror = (e) => {
      const text = typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : '后台线程出错';
      this.fail(text);
    };
    this.slots.push(slot);
    return slot;
  }

  /** 线程用不了了：全部关掉，在干的、在排的都返回 null，之后不再用 */
  private fail(reason: string): void {
    this.broken = true;
    this.stats.lastFailure = reason;
    for (const s of this.slots) {
      try {
        s.worker.terminate();
      } catch {
        // 关不掉就算了
      }
      if (s.job !== null) {
        this.stats.failed++;
        s.job.resolve(null);
        s.job = null;
      }
    }
    this.slots.length = 0;
    for (const p of this.queue) {
      this.stats.failed++;
      p.resolve(null);
    }
    this.queue.length = 0;
  }
}
