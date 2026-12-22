// 哪些格子这一帧写过：按块记，上传时只传动过的块（挨着的并成一段）。
// 几万个不动的实例里夹着几百个会动的时，"最小到最大"那一整段等于每帧把所有东西重传一遍。

/** 一块多少格 */
const BLOCK = 64;
/** 隔着这么多块以内的两段并成一段：少一次上传调用，比多传这点划算 */
const GAP = 3;

export class DirtyBlocks {
  private flags = new Uint8Array(64);
  private lo = Infinity;
  private hi = -1;

  /** 从 first 起的 count 格写过了 */
  mark(first: number, count = 1): void {
    const a = Math.floor(first / BLOCK), b = Math.floor((first + count - 1) / BLOCK);
    if (b >= this.flags.length) {
      const grown = new Uint8Array(Math.max(b + 1, this.flags.length * 2));
      grown.set(this.flags);
      this.flags = grown;
    }
    for (let i = a; i <= b; i++) this.flags[i] = 1;
    if (a < this.lo) this.lo = a;
    if (b > this.hi) this.hi = b;
  }

  /** 一段一段交出来（high = 一共用了多少格，不交出界的），交完清空 */
  flush(high: number, upload: (first: number, count: number) => void): void {
    let from = -1, last = -1;
    const give = (): void => {
      if (from < 0) return;
      const first = from * BLOCK, end = Math.min(high, (last + 1) * BLOCK);
      if (end > first) upload(first, end - first);
    };
    for (let i = this.lo; i <= this.hi; i++) {
      if (this.flags[i] === 0) continue;
      this.flags[i] = 0;
      if (from >= 0 && i - last <= GAP) last = i;
      else {
        give();
        from = last = i;
      }
    }
    give();
    this.lo = Infinity;
    this.hi = -1;
  }
}
