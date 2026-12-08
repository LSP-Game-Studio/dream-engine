// 大头照：从角色的立绘（<charactersDir>/<id>/concept.jpg，目录见宿主配置：A 字站姿、正面、居中、纯浅灰底，头在最上面）截出方形的头像，
// 去掉浅灰底（变透明）、裁成圆，拼成一张小图集 + 一份索引，给界面的头像（队伍屏、布阵、战斗 HUD 的头像牌）用。
//
//   去底      底色 = 四条边的中位数。从边上往里漫水：和底色差得少的连成一片的算底（透明）；没连到边、但几乎就是底色的大块
//            （胳膊和身体围出来的空当）也算底。贴着底的那一圈像素是描边和底混出来的：按"底色 → 旁边实心像素"这条线
//            估出混了多少（alpha），再把底色从颜色里减掉——边缘不留灰边；浅色的头发、衣服被描边围着，漫水进不去，不会被吃掉
//   找头      去底以后最大的一块是人物，取它的包围盒（高 H）。从头顶往下 8 %–22 % H 里人物最窄的那一行当脖子（下巴收窄、
//            脖子最细，再往下是肩），头高 = 脖子 − 头顶（怪物的头不一定在正中：横向取头那几行的重心）。截取框边长 = 头高 × 2，
//            头顶留 8 % 的边。头高不在 10 %–24 % H 里（没脖子的怪物）时按 15 % H 算。
//            meta.json 的 portrait: { x, y, size }（立绘像素，可以另写 note）盖过自动的结果
//   产物      .cache/generated/portraits/portraits.png（每个角色一大一小两格：128 和 64 像素，圆形、透明底）
//            + portraits.json（格子的位置、出处：哪张立绘、截取框、是不是手写的）；接触表 tools/shot/out/assets/portraits.png
//
// 来源标签：头像是立绘（generated）的派生物，索引里照写 generated 和出处。
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostConfig } from './host';
import { cacheDir, ensureDir, repoRoot, shotDir, writeJson } from './paths';

/** 一张 RGBA8（不预乘）的图 */
export interface RgbaImage {
  data: Uint8Array;
  width: number;
  height: number;
}

/** 方形截取框（立绘像素：左上角 + 边长；可以伸到图外，伸出去的部分透明） */
export interface CropBox {
  x: number;
  y: number;
  size: number;
}

export interface CutoutOptions {
  /** 和底色差多少以内算底（RGB 欧氏距离），缺省 22 */
  fill?: number;
  /** 没连到边的空当：至少多少像素、平均差多少以内才算底，缺省 120 像素、差 8 以内 */
  holeArea?: number;
  holeMean?: number;
}

const DEFAULT_FILL = 22;

/** 底色：四条边（各 2 像素宽）上每个通道的中位数 */
export function estimateBackground(img: RgbaImage): [number, number, number] {
  const { data, width: w, height: h } = img;
  const ch: number[][] = [[], [], []];
  const push = (x: number, y: number): void => {
    const o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) ch[c]!.push(data[o + c]!);
  };
  for (let x = 0; x < w; x++) for (const y of [0, 1, h - 2, h - 1]) if (y >= 0 && y < h) push(x, y);
  for (let y = 2; y < h - 2; y++) for (const x of [0, 1, w - 2, w - 1]) if (x >= 0 && x < w) push(x, y);
  return ch.map((v) => {
    v.sort((a, b) => a - b);
    return v[v.length >> 1] ?? 0;
  }) as [number, number, number];
}

/**
 * 去底：返回一张新图（底的 alpha = 0；贴着底的一圈按混合比例给 alpha、减掉底色；别的原样）。
 * 详见文件头
 */
export function removeBackground(img: RgbaImage, bg: readonly [number, number, number], o: CutoutOptions = {}): RgbaImage {
  const { data, width: w, height: h } = img;
  const n = w * h;
  const fill = o.fill ?? DEFAULT_FILL;
  const holeArea = o.holeArea ?? 120;
  const holeMean = o.holeMean ?? 8;
  const dist = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dr = data[i * 4]! - bg[0];
    const dg = data[i * 4 + 1]! - bg[1];
    const db = data[i * 4 + 2]! - bg[2];
    dist[i] = Math.sqrt(dr * dr + dg * dg + db * db);
  }
  // 1 = 底
  const isBg = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const seed = (i: number): void => {
    if (isBg[i] === 0 && dist[i]! < fill) {
      isBg[i] = 1;
      queue[tail++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  while (head < tail) {
    const i = queue[head++]!;
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w);
    if (y < h - 1) seed(i + w);
  }
  // 没连到边的空当：一块一块地看，够大、几乎就是底色的也算底
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (isBg[s] === 1 || seen[s] === 1 || dist[s]! >= fill) continue;
    head = 0;
    tail = 0;
    queue[tail++] = s;
    seen[s] = 1;
    let sum = 0;
    while (head < tail) {
      const i = queue[head++]!;
      sum += dist[i]!;
      const x = i % w;
      const y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || seen[j] === 1 || isBg[j] === 1 || dist[j]! >= fill) continue;
        seen[j] = 1;
        queue[tail++] = j;
      }
    }
    if (tail >= holeArea && sum / tail < holeMean) for (let k = 0; k < tail; k++) isBg[queue[k]!] = 1;
  }
  // 离底几步（8 邻接）：1 = 贴着底，2 = 隔一圈，3 = 更里面
  const step = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (isBg[i] === 1) continue;
    const x = i % w;
    const y = (i - x) / w;
    let near = 3;
    for (let dy = -2; dy <= 2 && near > 1; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h || isBg[yy * w + xx] !== 1) continue;
        near = Math.min(near, Math.max(Math.abs(dx), Math.abs(dy)));
      }
    }
    step[i] = near;
  }
  const out = new Uint8Array(data);
  for (let i = 0; i < n; i++) {
    if (isBg[i] === 1) {
      out[i * 4 + 3] = 0;
      continue;
    }
    const st = step[i]!;
    if (st >= 3) continue;
    // 混合比例：在半径 2 里找"实心"的邻居 F（不贴着底的；细得没有实心邻居时退到任何不是底的），
    // 当前像素 c 投到 底 → F 这条线上，离线最近的那个 F 给出 alpha
    const x = i % w;
    const y = (i - x) / w;
    const c0 = data[i * 4]!;
    const c1 = data[i * 4 + 1]!;
    const c2 = data[i * 4 + 2]!;
    let best = -1;
    let bestA = 1;
    let bestRes = Infinity;
    for (const solidOnly of [true, false]) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = yy * w + xx;
          if (j === i || isBg[j] === 1 || (solidOnly && step[j]! < 2)) continue;
          // 和底色太像的邻居分不出混合比例
          if (dist[j]! < fill * 1.5) continue;
          const f0 = data[j * 4]! - bg[0];
          const f1 = data[j * 4 + 1]! - bg[1];
          const f2 = data[j * 4 + 2]! - bg[2];
          const ff = f0 * f0 + f1 * f1 + f2 * f2;
          const v0 = c0 - bg[0];
          const v1 = c1 - bg[1];
          const v2 = c2 - bg[2];
          const a = Math.max(0, Math.min(1, (v0 * f0 + v1 * f1 + v2 * f2) / ff));
          const r0 = v0 - a * f0;
          const r1 = v1 - a * f1;
          const r2 = v2 - a * f2;
          const res = Math.sqrt(r0 * r0 + r1 * r1 + r2 * r2);
          // 离线差不多近的，取 alpha 大的（宁可多留）
          if (res < bestRes - 4 || (res < bestRes + 4 && a > bestA && best >= 0)) {
            if (res < bestRes) bestRes = res;
            best = j;
            bestA = a;
          }
        }
      }
      if (best >= 0) break;
    }
    if (best < 0) continue;
    // 隔一圈的像素：只有确实落在 底 → F 的线上（是混出来的）才改；离线远的是别的颜色（皮肤、衣服），不动
    if (st === 2 && bestRes > 16) continue;
    const a = bestA;
    if (a < 0.04) {
      out[i * 4 + 3] = 0;
      continue;
    }
    if (a >= 0.999) continue;
    for (let c = 0; c < 3; c++) {
      const v = a < 0.5 ? data[best * 4 + c]! : bg[c]! + (data[i * 4 + c]! - bg[c]!) / a;
      out[i * 4 + c] = Math.max(0, Math.min(255, Math.round(v)));
    }
    out[i * 4 + 3] = Math.round(a * data[i * 4 + 3]!);
  }
  return { data: out, width: w, height: h };
}

/** 一块像素的包围盒（含两端） */
export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** alpha ≥ 128 的最大一块（8 邻接）：1 = 在块里。零星的噪点、飘在外面的碎块不算人物 */
export function largestBlob(alpha: Uint8Array, w: number, h: number): { mask: Uint8Array; bounds: Bounds | null; area: number } {
  const n = w * h;
  const label = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let bestLabel = -1;
  let bestArea = 0;
  let next = 0;
  for (let s = 0; s < n; s++) {
    if (alpha[s]! < 128 || label[s] !== -1) continue;
    const id = next++;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    label[s] = id;
    while (head < tail) {
      const i = queue[head++]!;
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = yy * w + xx;
          if (label[j] !== -1 || alpha[j]! < 128) continue;
          label[j] = id;
          queue[tail++] = j;
        }
      }
    }
    if (tail > bestArea) {
      bestArea = tail;
      bestLabel = id;
    }
  }
  const mask = new Uint8Array(n);
  if (bestLabel < 0) return { mask, bounds: null, area: 0 };
  const b: Bounds = { x0: w, y0: h, x1: -1, y1: -1 };
  for (let i = 0; i < n; i++) {
    if (label[i] !== bestLabel) continue;
    mask[i] = 1;
    const x = i % w;
    const y = (i - x) / w;
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  return { mask, bounds: b, area: bestArea };
}

export interface HeadResult {
  box: CropBox;
  /** 人物的包围盒 */
  figure: Bounds;
  /** 估出来的头高（像素）和它是不是退回了缺省比例 */
  headHeight: number;
  fallback: boolean;
}

/** 头高的常理范围（占人物高的比例）和退回的缺省 */
const HEAD_MIN = 0.1;
const HEAD_MAX = 0.24;
const HEAD_DEFAULT = 0.15;

/**
 * 找头：去完底的 alpha → 方形截取框。详见文件头。人物都找不到（整张是底）时返回 null
 */
export function findHead(alpha: Uint8Array, w: number, h: number): HeadResult | null {
  const { mask, bounds } = largestBlob(alpha, w, h);
  if (bounds === null) return null;
  const top = bounds.y0;
  const H = bounds.y1 - bounds.y0 + 1;
  const width = (y: number): number => {
    let c = 0;
    for (let x = 0; x < w; x++) c += mask[y * w + x]!;
    return c;
  };
  // 脖子：头顶往下 8 %–22 % 里最窄的一行（第一次出现的）。下巴收窄、脖子最细，再往下是肩
  let neck = -1;
  let narrowest = Infinity;
  for (let y = top + Math.floor(H * 0.08); y <= Math.min(bounds.y1, top + Math.floor(H * 0.22)); y++) {
    const wy = width(y);
    if (wy < narrowest) {
      narrowest = wy;
      neck = y;
    }
  }
  let headH = neck - top;
  let fallback = false;
  if (neck < 0 || headH < H * HEAD_MIN || headH > H * HEAD_MAX) {
    headH = Math.round(H * HEAD_DEFAULT);
    fallback = true;
  }
  // 横向：头那几行的重心
  let sx = 0;
  let cnt = 0;
  for (let y = top; y < top + headH; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] === 1) {
        sx += x;
        cnt++;
      }
    }
  }
  const cx = cnt > 0 ? sx / cnt : (bounds.x0 + bounds.x1) / 2;
  const size = Math.round(headH * 2);
  const box: CropBox = { x: Math.round(cx - size / 2), y: Math.round(top - size * 0.08), size };
  return { box, figure: bounds, headHeight: headH, fallback };
}

/** 截一块方形（伸到图外的部分透明） */
export function cropSquare(img: RgbaImage, box: CropBox): RgbaImage {
  const s = box.size;
  const out = new Uint8Array(s * s * 4);
  for (let y = 0; y < s; y++) {
    const sy = box.y + y;
    if (sy < 0 || sy >= img.height) continue;
    for (let x = 0; x < s; x++) {
      const sx = box.x + x;
      if (sx < 0 || sx >= img.width) continue;
      const si = (sy * img.width + sx) * 4;
      out.set(img.data.subarray(si, si + 4), (y * s + x) * 4);
    }
  }
  return { data: out, width: s, height: s };
}

/** 圆形裁切（就地）：圆心在正中、直径 = 边长，边上按覆盖率抗锯齿 */
export function circleMask(img: RgbaImage): RgbaImage {
  const { data, width: w, height: h } = img;
  const r = Math.min(w, h) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2);
      const cover = Math.max(0, Math.min(1, r - d + 0.5));
      const o = (y * w + x) * 4 + 3;
      data[o] = Math.round(data[o]! * cover);
    }
  }
  return img;
}

// ───────────────────────── 命令行：portraits ─────────────────────────

/** 图集里的格子：大的 128（详情页、卡片），小的 64（战斗 HUD、布阵的筹码：显卡缩小时没有 mipmap，太大的格子缩到 30 像素会起锯齿） */
export const PORTRAIT_CELLS = [128, 64] as const;
const BIG_COLS = 4;
const SMALL_COLS = 8;
/** 格子之间、图集四边留的透明缝（像素）：界面图集没有 mipmap、按双线性采样，格子贴得太紧会把邻居的边带进来 */
const GUTTER = 2;

export interface PortraitIndexEntry {
  /** 格子大小（像素，字符串的键）→ 在图集里的左上角 */
  cells: Record<string, { x: number; y: number }>;
  /** 出处：立绘（相对仓库根）和截取框（立绘像素）；manual = meta.json 的 portrait 写的 */
  concept: string;
  crop: CropBox;
  manual: boolean;
}

export interface PortraitIndex {
  source: 'generated';
  note: string;
  /** 图集的像素尺寸 */
  width: number;
  height: number;
  cells: readonly number[];
  /** 角色 id（= 表现数据 models 的键）→ 格子 */
  portraits: Record<string, PortraitIndexEntry>;
}

export interface PortraitsOptions {
  /** 出接触表（缺省出） */
  sheet?: boolean;
  /** 图集和索引写到哪（缺省 .cache/generated/portraits/） */
  outDir?: string;
}

function readOverride(meta: Record<string, unknown>, file: string): CropBox | null {
  const p = meta.portrait;
  if (p === undefined) return null;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (typeof p !== 'object' || p === null || !ok((p as CropBox).x) || !ok((p as CropBox).y) || !ok((p as CropBox).size) || (p as CropBox).size <= 0) {
    throw new Error(`${file}：portrait 要写成 { "x": 数, "y": 数, "size": 正数 }（立绘像素，方形截取框的左上角和边长）`);
  }
  const q = p as CropBox;
  return { x: Math.round(q.x), y: Math.round(q.y), size: Math.round(q.size) };
}

interface Prepared {
  id: string;
  concept: RgbaImage;
  cutout: RgbaImage;
  crop: CropBox;
  manual: boolean;
  head: HeadResult | null;
  cells: Map<number, RgbaImage>;
}

/** 全部角色 → 图集 + 索引（+ 接触表）。返回索引 */
export async function runPortraits(o: PortraitsOptions = {}): Promise<PortraitIndex> {
  const sharp = (await import('sharp')).default;
  // 角色目录按游戏定（宿主配置的 charactersDir）；索引里记的路径也用它
  const charsRel = hostConfig().charactersDir;
  const srcRoot = join(repoRoot, charsRel);
  const outDir = o.outDir ?? join(cacheDir, 'generated', 'portraits');
  const ids = existsSync(srcRoot) ? readdirSync(srcRoot).filter((d) => existsSync(join(srcRoot, d, 'concept.jpg'))).sort() : [];
  if (ids.length === 0) throw new Error(`${charsRel}/ 下没有带 concept.jpg 的角色`);
  const prepared: Prepared[] = [];
  for (const id of ids) {
    const file = join(srcRoot, id, 'concept.jpg');
    const metaPath = join(srcRoot, id, 'meta.json');
    const meta = existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>) : {};
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const concept: RgbaImage = { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
    const bg = estimateBackground(concept);
    const cutout = removeBackground(concept, bg);
    const alpha = new Uint8Array(cutout.width * cutout.height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = cutout.data[i * 4 + 3]!;
    const head = findHead(alpha, cutout.width, cutout.height);
    const override = readOverride(meta, metaPath);
    const crop = override ?? head?.box;
    if (crop === undefined) throw new Error(`${file}：去完底什么都没剩（底色估成了 ${bg.join(',')}）`);
    const square = cropSquare(cutout, crop);
    const cells = new Map<number, RgbaImage>();
    for (const size of PORTRAIT_CELLS) {
      // sharp 缩放时自己预乘 alpha，透明的底不会把颜色带进边缘
      const buf = await sharp(Buffer.from(square.data.buffer, square.data.byteOffset, square.data.byteLength), { raw: { width: square.width, height: square.height, channels: 4 } })
        .resize(size, size, { kernel: 'lanczos3' })
        .raw()
        .toBuffer();
      cells.set(size, circleMask({ data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), width: size, height: size }));
    }
    const fig = head?.figure;
    console.log(
      `${id.padEnd(13)} 底色 ${bg.join(',')} · 人物 ${fig ? `${fig.x0},${fig.y0}–${fig.x1},${fig.y1}` : '—'} · 头高 ${head?.headHeight ?? '—'}${head?.fallback ? '（按缺省比例）' : ''} · 截取 ${crop.x},${crop.y} 边长 ${crop.size}${override ? '（meta.json 手写）' : ''}`,
    );
    prepared.push({ id, concept, cutout, crop, manual: override !== null, head, cells });
  }
  // 图集：大格 4 列在上，小格 8 列在下，格子之间留缝
  const big = PORTRAIT_CELLS[0];
  const small = PORTRAIT_CELLS[1];
  const bigRows = Math.ceil(prepared.length / BIG_COLS);
  const smallRows = Math.ceil(prepared.length / SMALL_COLS);
  const G = GUTTER;
  const W = Math.max(BIG_COLS * (big + G), SMALL_COLS * (small + G)) + G;
  const H = bigRows * (big + G) + smallRows * (small + G) + G;
  const atlas = new Uint8Array(W * H * 4);
  const blit = (img: RgbaImage, x: number, y: number): void => {
    for (let r = 0; r < img.height; r++) atlas.set(img.data.subarray(r * img.width * 4, (r + 1) * img.width * 4), ((y + r) * W + x) * 4);
  };
  const index: PortraitIndex = {
    source: 'generated',
    note: `角色立绘（${charsRel}/<id>/concept.jpg，generated）截出的大头照：去浅灰底、圆形裁切。工具：tools/assets 的 portraits 命令`,
    width: W,
    height: H,
    cells: [...PORTRAIT_CELLS],
    portraits: {},
  };
  prepared.forEach((p, i) => {
    const bx = G + (i % BIG_COLS) * (big + G);
    const by = G + Math.floor(i / BIG_COLS) * (big + G);
    const sx = G + (i % SMALL_COLS) * (small + G);
    const sy = G + bigRows * (big + G) + Math.floor(i / SMALL_COLS) * (small + G);
    blit(p.cells.get(big)!, bx, by);
    blit(p.cells.get(small)!, sx, sy);
    index.portraits[p.id] = {
      cells: { [String(big)]: { x: bx, y: by }, [String(small)]: { x: sx, y: sy } },
      concept: `${charsRel}/${p.id}/concept.jpg`,
      crop: p.crop,
      manual: p.manual,
    };
  });
  ensureDir(outDir);
  const png = await sharp(Buffer.from(atlas.buffer), { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  writeFileSync(join(outDir, 'portraits.png'), png);
  writeJson(join(outDir, 'portraits.json'), index);
  console.log(`头像图集 ${W}×${H}，${prepared.length} 个角色，${(png.byteLength / 1024).toFixed(0)} KB → ${join(outDir, 'portraits.png')}`);
  if (o.sheet !== false) {
    const sheet = join(ensureDir(shotDir), 'portraits.png');
    await writePortraitSheet(sheet, prepared);
    console.log(`接触表 → ${sheet}`);
  }
  return index;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
}

/**
 * 接触表：每个角色一列——立绘缩略图（红框 = 截取框）、去底的方块（棋盘格底，看边缘干不干净）、
 * 圆形头像叠在三种底色上（128）、实际大小（HUD 的 46 和手机的 30，按 64 的格子缩）
 */
async function writePortraitSheet(file: string, list: Prepared[]): Promise<void> {
  const sharp = (await import('sharp')).default;
  const colW = 210;
  const thumbH = 300;
  const rowsY = { label: 4, thumb: 28, cut: 28 + thumbH + 8, circles: 28 + thumbH + 8 + 136, small: 28 + thumbH + 8 + 136 + 136 };
  const H = rowsY.small + 70;
  const W = colW * list.length;
  const COLORS = ['#3E7BD8', '#2FA36B', '#C46BD6'];
  const under: string[] = [];
  const over: string[] = [];
  const composites: { input: Buffer; left: number; top: number }[] = [];
  for (const [i, p] of list.entries()) {
    const x0 = i * colW;
    // 立绘缩略图
    const scale = Math.min((colW - 10) / p.concept.width, thumbH / p.concept.height);
    const tw = Math.round(p.concept.width * scale);
    const th = Math.round(p.concept.height * scale);
    const tx = x0 + Math.round((colW - tw) / 2);
    const thumb = await sharp(Buffer.from(p.concept.data.buffer, p.concept.data.byteOffset, p.concept.data.byteLength), { raw: { width: p.concept.width, height: p.concept.height, channels: 4 } }).resize(tw, th).png().toBuffer();
    composites.push({ input: thumb, left: tx, top: rowsY.thumb });
    const c = p.crop;
    over.push(`<rect x="${tx + c.x * scale}" y="${rowsY.thumb + c.y * scale}" width="${c.size * scale}" height="${c.size * scale}" fill="none" stroke="#ff3b30" stroke-width="2"/>`);
    over.push(`<circle cx="${tx + (c.x + c.size / 2) * scale}" cy="${rowsY.thumb + (c.y + c.size / 2) * scale}" r="${(c.size / 2) * scale}" fill="none" stroke="#ffd60a" stroke-width="1"/>`);
    over.push(`<text x="${x0 + 6}" y="${rowsY.label + 16}" font-family="Consolas, 'Microsoft YaHei', monospace" font-size="14" fill="#fff">${escapeXml(`${p.id}${p.manual ? ' (手写)' : p.head?.fallback ? ' (缺省比例)' : ''}`)}</text>`);
    // 去底的方块：棋盘格底，截取框里的原样（不裁圆）
    const cx = x0 + Math.round((colW - 128) / 2);
    for (let yy = 0; yy < 128; yy += 8) for (let xx = 0; xx < 128; xx += 8) under.push(`<rect x="${cx + xx}" y="${rowsY.cut + yy}" width="8" height="8" fill="${((xx + yy) / 8) % 2 === 0 ? '#9a9a9a' : '#f0f0f0'}"/>`);
    const sq = cropSquare(p.cutout, p.crop);
    const sqPng = await sharp(Buffer.from(sq.data.buffer, sq.data.byteOffset, sq.data.byteLength), { raw: { width: sq.width, height: sq.height, channels: 4 } }).resize(128, 128, { kernel: 'lanczos3' }).png().toBuffer();
    composites.push({ input: sqPng, left: cx, top: rowsY.cut });
    // 圆形头像：底色圆 + 白边，和界面一样
    const colour = COLORS[i % COLORS.length]!;
    under.push(`<circle cx="${cx + 64}" cy="${rowsY.circles + 64}" r="64" fill="#ffffff"/><circle cx="${cx + 64}" cy="${rowsY.circles + 64}" r="61" fill="${colour}"/>`);
    const big = p.cells.get(128)!;
    composites.push({ input: await sharp(Buffer.from(big.data.buffer, big.data.byteOffset, big.data.byteLength), { raw: { width: 128, height: 128, channels: 4 } }).resize(122, 122).png().toBuffer(), left: cx + 3, top: rowsY.circles + 3 });
    // 实际大小：46（桌面 HUD）和 30（手机 HUD），从 64 的格子缩
    const smallCell = p.cells.get(64)!;
    let sx = x0 + 20;
    for (const s of [46, 30]) {
      const inner = s - 4;
      under.push(`<circle cx="${sx + s / 2}" cy="${rowsY.small + 30}" r="${s / 2}" fill="#ffffff"/><circle cx="${sx + s / 2}" cy="${rowsY.small + 30}" r="${s / 2 - 2}" fill="${colour}"/>`);
      composites.push({ input: await sharp(Buffer.from(smallCell.data.buffer, smallCell.data.byteOffset, smallCell.data.byteLength), { raw: { width: 64, height: 64, channels: 4 } }).resize(inner, inner).png().toBuffer(), left: sx + 2, top: rowsY.small + 30 - inner / 2 });
      sx += s + 24;
    }
  }
  const svg = (parts: string[]): Buffer => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${parts.join('')}</svg>`);
  await sharp({ create: { width: W, height: H, channels: 4, background: { r: 40, g: 44, b: 52, alpha: 1 } } })
    .composite([{ input: svg(under), left: 0, top: 0 }, ...composites, { input: svg(over), left: 0, top: 0 }])
    .png()
    .toFile(file);
}
