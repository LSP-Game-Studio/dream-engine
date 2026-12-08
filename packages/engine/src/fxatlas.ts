// 特效贴图的格子表（M5 特效优化 E1）：名字 → 格子编号，和传给着色器的格子数据。
// 贴图是一张单通道的贴图数组（每层 size × size，亮度 = 浓度）；一格 = 某一层上的一个矩形，序列帧的一格再按 cols × rows 分帧。
// 名字只是贴图的名字（ink_bloom、crack_radial），不是游戏内容——引擎只认编号。这里不碰 GPU，可在 Node 里测试。
import { FX_CELL_FLOATS, FX_MAX_CELLS } from './shaders';

/** 一格在贴图里的位置（像素）。序列帧：cols × rows 个等大的帧，行优先，共 frames 帧 */
export interface FxCellSpec {
  layer: number;
  x: number;
  y: number;
  w: number;
  h: number;
  cols?: number;
  rows?: number;
  frames?: number;
}

export interface FxTextureSet {
  /** 每层的边长（像素，方的） */
  size: number;
  /** 各层的像素：单通道，size × size 字节，行优先、第一行在上 */
  layers: readonly Uint8Array[];
  cells: Readonly<Record<string, FxCellSpec>>;
}

export class FxAtlas {
  /** 换一套贴图加一（调用方缓存了编号的据此作废） */
  version = 0;
  /** 有没有贴图。没有时 cell() 一律 −1：粒子、笔触退回解析形状，贴花不画 */
  ready = false;
  /** @internal 传给着色器的格子数据 */
  readonly data = new Float32Array(FX_MAX_CELLS * FX_CELL_FLOATS);
  private readonly index = new Map<string, number>();
  private readonly specs: FxCellSpec[] = [];

  /** 名字 → 格子编号；没有这张贴图（或贴图还没设）为 −1 */
  cell(name: string): number {
    return this.index.get(name) ?? -1;
  }

  /** 这一格的帧数（静帧 1；没有为 0） */
  frames(name: string): number {
    const i = this.index.get(name);
    return i === undefined ? 0 : (this.specs[i]!.frames ?? 1);
  }

  /** 一帧的宽 ÷ 高（没有为 1） */
  aspect(name: string): number {
    const i = this.index.get(name);
    if (i === undefined) return 1;
    const c = this.specs[i]!;
    return c.w / (c.cols ?? 1) / (c.h / (c.rows ?? 1));
  }

  /** 全部名字（陈列页列清单用） */
  names(): string[] {
    return [...this.index.keys()];
  }

  /** @internal 换一套格子（null = 清空）。名字按字典序编号，同一套贴图两次设编号相同；超过上限的丢掉 */
  set(set: FxTextureSet | null): void {
    this.index.clear();
    this.specs.length = 0;
    this.data.fill(0);
    this.version++;
    this.ready = set !== null && set.layers.length > 0;
    if (set === null) return;
    const names = Object.keys(set.cells).sort();
    for (const name of names) {
      const c = set.cells[name]!;
      const i = this.specs.length;
      if (i >= FX_MAX_CELLS) break;
      if (c.layer < 0 || c.layer >= set.layers.length) continue;
      this.specs.push(c);
      this.index.set(name, i);
      const o = i * FX_CELL_FLOATS;
      this.data[o] = c.x / set.size;
      this.data[o + 1] = c.y / set.size;
      this.data[o + 2] = c.w / set.size;
      this.data[o + 3] = c.h / set.size;
      this.data[o + 4] = c.layer;
      this.data[o + 5] = c.cols ?? 1;
      this.data[o + 6] = c.rows ?? 1;
      this.data[o + 7] = c.frames ?? 1;
    }
  }
}

/** 单通道贴图的 mip 链（2 × 2 取平均）：第 0 级是原图，一直缩到 1 × 1。size 要是 2 的幂 */
export function fxMips(base: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [base];
  let src = base;
  let n = size;
  while (n > 1) {
    const m = n >> 1;
    const dst = new Uint8Array(m * m);
    for (let y = 0; y < m; y++) {
      const r0 = y * 2 * n;
      const r1 = r0 + n;
      for (let x = 0; x < m; x++) {
        const c = x * 2;
        dst[y * m + x] = (src[r0 + c]! + src[r0 + c + 1]! + src[r1 + c]! + src[r1 + c + 1]! + 2) >> 2;
      }
    }
    out.push(dst);
    src = dst;
    n = m;
  }
  return out;
}
