// 逐根的发丝：数据和打包（纯数学，不碰 GPU）。画的那一侧在 strandsgpu.ts，着色器是 shaders.ts 的 STRANDS_SHADER。
// 一份发丝 = N 根 × 每根 K 个点。每个点在 GPU 上是左右两个顶点，顶点着色器里朝镜头摊成一条窄带。
// 着色照 Marschner 的三瓣（R 白的反射、TT 逆光透过来的、TRT 带发色的二次反射）的常用近似，外加一个假的自遮挡（越靠里越暗）。

import { toHalf } from './meshpack';

type Vec3 = readonly [number, number, number];

export interface StrandSet {
  /** 每根几个点（≥ 2） */
  pointsPerStrand: number;
  /** N × K × 3：发丝的点，从发根到发梢 */
  positions: Float32Array;
  /** N × K × 3：这个点处"朝外"的方向（头皮的法线那一类；大面的明暗和环境光照着它算） */
  normals: Float32Array;
  /** N × K：埋得多深，0 = 最外面一层，1 = 贴着头皮（假的自遮挡用） */
  depth: Float32Array;
  /** N：每根一个 0..1 的随机数（逐根的明暗、偏色） */
  rand: Float32Array;
  /**
   * 会动的头发（马尾、披发）：每个点跟着哪几根"骨头"走。joints / weights 都是 N × K × 4（权重 0..255，四个加起来 255）。
   * 骨头的矩阵每帧用 Strands.setBones 给（和 positions 同一个空间里的"静止 → 现在"）；0 号留给"不动"（单位矩阵）。
   * 不给 = 整份发丝都只跟 model 矩阵走。
   */
  skin?: { joints: Uint8Array; weights: Uint8Array };
}

export interface StrandLook {
  /** 发根、发梢的颜色（线性 rgb） */
  rootColor?: Vec3;
  tipColor?: Vec3;
  /** 发根、发梢的粗细（米；缺省 0.00008 / 0.00004。画的时候不会细过 minPixels 个像素，细过的按比例变透明） */
  rootWidth?: number;
  tipWidth?: number;
  /** 白的那瓣反光（R）的强度（缺省 1）和纵向的宽度（弧度，缺省 0.12；越小越亮越窄 = 越顺越油） */
  shine?: number;
  roughness?: number;
  /** 带发色的那瓣（TRT）和逆光透光（TT）的强度（缺省 1、1） */
  glint?: number;
  backlight?: number;
  /** 鳞片的倾角（弧度，缺省 0.05）：两瓣高光沿发丝错开多少 */
  shift?: number;
  /** 逐根的明暗差（0..1，缺省 0.25） */
  variation?: number;
  /** 自遮挡的强度（0..1，缺省 0.8） */
  selfShadow?: number;
  /** 最细画几个像素（缺省 1） */
  minPixels?: number;
  /**
   * 细过一像素的发丝怎么只盖住一部分采样点（要多重采样；单采样时两种都是抖动）：
   * 'noise'（缺省）逐像素随机挑，几十根叠着填得满，但外圈和发梢是一片抖点；
   * 'line' 逐根挑、整根用同一个，每根都是一条连着的淡线，外圈和发梢是顺的。
   */
  coverage?: 'noise' | 'line';
  /** 从梢上算起多长一段收成尖（占全长的几成，0..1）。0（缺省）= 照旧：粗细到 tipWidth 为止，最后 15% 只是变淡 */
  taper?: number;
  /**
   * 远了合并：发丝投到屏幕上细过这么多像素时，少画几根、每根按比例加粗，盖住的面积不变（顶点和重叠也跟着省）。
   * 合并了几根，根和根之间的明暗差也照着收小。给 1.5–2 时每根都宽过一个像素，边上靠多重采样抹匀，远看最稳。
   * 0（缺省）= 不合并。add 的时候就要给：抽掉的要匀，索引是那时候排的
   */
  merge?: number;
  /** 天光在发丝上的那圈反光（头顶顺着头形的一道带），阴天、背光时也在（缺省 0） */
  halo?: number;
  /** 逆着光时轮廓上那一圈亮边，颜色跟着光走（缺省 0；深色头发的 backlight 收小了也还有） */
  rim?: number;
  /** 投影子时每根按多粗算（米，缺省 0.0015：阴影图一格有两三毫米，照真实的粗细画进去大半落不到格心上） */
  shadowWidth?: number;
  /** 投影子时顺着光往后挪多少（米，缺省 0.012）：头发最外面那一层不被自己的影子盖住 */
  shadowBias?: number;
}

/** 一份发丝最多几根骨头（含 0 号的"不动"） */
export const STRAND_BONES = 96;
/** uniform 里骨头矩阵从第几个 float 起：model 16 + 6 个 vec4 */
export const STRAND_BONE_OFFSET = 40;
/** 合并之后每根加粗几倍（more.w） */
export const STRAND_WIDEN_INDEX = 31;
/** 一份发丝的 uniform 有几个 float */
export const STRAND_FLOATS = STRAND_BONE_OFFSET + STRAND_BONES * 16;
/** 每个顶点几个 float：位置 3、切线 3、朝外 3、(左右, 沿发丝 0..1, 随机数, 深度) 4 */
export const STRAND_VERTEX_FLOATS = 13;

/**
 * 紧凑的发丝顶点（创建选项 compactVertices）一个几个字节（原来 52）：
 * 0 位置 float32×3 · 12 切线 snorm16×4（末一个空着）· 20 朝外 snorm8×4（末一个空着）· 24 (左右, 沿发丝, 随机数, 深度) float16×4
 */
export const STRAND_COMPACT_STRIDE = 32;
/** buildStrandMesh 的顶点压成紧凑的一份 */
export function compactStrands(from: Float32Array): Float32Array {
  const n = from.length / STRAND_VERTEX_FLOATS, F = STRAND_COMPACT_STRIDE / 4, out = new Float32Array(n * F), i16 = new Int16Array(out.buffer), u16 = new Uint16Array(out.buffer), i8 = new Int8Array(out.buffer);
  const pack = (v: number, most: number): number => Math.round(Math.max(-1, Math.min(1, v)) * most);
  for (let i = 0; i < n; i++) {
    const a = i * STRAND_VERTEX_FLOATS, b = i * F;
    for (let k = 0; k < 3; k++) {
      out[b + k] = from[a + k]!;
      i16[b * 2 + 6 + k] = pack(from[a + 3 + k]!, 32767);
      i8[b * 4 + 20 + k] = pack(from[a + 6 + k]!, 127);
    }
    for (let k = 0; k < 4; k++) u16[b * 2 + 12 + k] = toHalf(from[a + 9 + k]!);
  }
  return out;
}

/** 把外观写进 uniform 的 CPU 副本（从第 16 个 float 起；前 16 个是 model 矩阵）。没给的用缺省值 */
export function packStrandLook(data: Float32Array, o: StrandLook): Float32Array {
  const root = o.rootColor ?? [0.02, 0.016, 0.014];
  const tip = o.tipColor ?? root;
  data.set([root[0], root[1], root[2], Math.max(0, o.rootWidth ?? 0.00008)], 16);
  data.set([tip[0], tip[1], tip[2], Math.max(0, o.tipWidth ?? 0.00004)], 20);
  data.set([Math.max(0, o.shine ?? 1), Math.min(1, Math.max(0.02, o.roughness ?? 0.12)), Math.max(0, o.glint ?? 1), Math.max(0, o.backlight ?? 1)], 24);
  data.set([Math.min(1, Math.max(0, o.variation ?? 0.25)), Math.min(1, Math.max(0, o.selfShadow ?? 0.8)), o.shift ?? 0.05, 1], 28);
  data.set([Math.max(0.25, o.minPixels ?? 1), Math.max(0, o.shadowWidth ?? 0.0015), Math.max(0, o.shadowBias ?? 0.012), 0], 32);
  data.set([o.coverage === 'line' ? 1 : 0, Math.min(1, Math.max(0, o.taper ?? 0)), Math.max(0, o.halo ?? 0), Math.max(0, o.rim ?? 0)], 36);
  return data;
}

/** 合并时最少留几成 */
export const STRAND_LEAST = 0.06;
/** 离镜头 distance 米、每像素在一米处占 pixel 米：画几成。width = 每根多粗（米），merge 见 StrandLook */
export function strandShare(width: number, merge: number, distance: number, pixel: number): number {
  if (!(merge > 0) || !(width > 0)) return 1;
  return Math.min(1, Math.max(STRAND_LEAST, width / Math.max(1e-9, merge * pixel * Math.max(0, distance))));
}
/** 画几根换不换：和现在画的差不到一成就照旧画。镜头、人轻轻一晃就多一根少一根的话，发梢一直在闪 */
export function strandHold(now: number, want: number): number {
  return now > 0 && Math.abs(want / now - 1) < 0.1 ? now : want;
}
/** 匀着跳的次序：取头上任意几成，都是从整份里匀着抽的 */
export function spreadOrder(n: number): Uint32Array {
  // 二进制倒过来数：0、一半、四分之一、四分之三……超出的跳过
  const out = new Uint32Array(n);
  let bits = 0;
  while (1 << bits < n) bits++;
  for (let i = 0, at = 0; at < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    if (r < n) out[at++] = r;
  }
  return out;
}

/** 摊成顶点和索引：每个点两个顶点（左、右），相邻两点之间两个三角形。切线取前后两点的差。spread：索引按 spreadOrder 排，好只画头上几成 */
export function buildStrandMesh(set: StrandSet, spread = false): { vertices: Float32Array; indices: Uint32Array; skin: Uint8Array; strands: number } {
  const k = set.pointsPerStrand;
  if (k < 2) throw new Error('发丝每根至少两个点');
  const n = set.rand.length;
  if (set.positions.length !== n * k * 3 || set.normals.length !== n * k * 3 || set.depth.length !== n * k) throw new Error('发丝的几个数组长度对不上');
  const sk = set.skin;
  if (sk && (sk.joints.length !== n * k * 4 || sk.weights.length !== n * k * 4)) throw new Error('发丝的骨头数组长度对不上');
  // 每个顶点 8 个字节：4 个骨头号、4 个权重；没给的都是 0 号骨头（不动）权重 255
  const skin = new Uint8Array(n * k * 2 * 8);
  const F = STRAND_VERTEX_FLOATS;
  const vertices = new Float32Array(n * k * 2 * F);
  const indices = new Uint32Array(n * (k - 1) * 6);
  const p = set.positions;
  let vi = 0;
  // 第 s 根排在索引里的第几个
  let rank: Uint32Array | null = null;
  if (spread) {
    rank = new Uint32Array(n);
    spreadOrder(n).forEach((s, i) => (rank![s] = i));
  }
  for (let s = 0; s < n; s++) {
    for (let i = 0; i < k; i++) {
      const a = (s * k + Math.max(i - 1, 0)) * 3;
      const b = (s * k + Math.min(i + 1, k - 1)) * 3;
      const c = (s * k + i) * 3;
      let tx = p[b]! - p[a]!;
      let ty = p[b + 1]! - p[a + 1]!;
      let tz = p[b + 2]! - p[a + 2]!;
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      for (let side = -1; side <= 1; side += 2) {
        // 一个个写，不攒小数组：一头头发几十万个顶点，攒数组要慢好几倍
        for (let a = 0; a < 3; a++) {
          vertices[vi + a] = p[c + a]!;
          vertices[vi + 6 + a] = set.normals[c + a]!;
        }
        vertices[vi + 3] = tx;
        vertices[vi + 4] = ty;
        vertices[vi + 5] = tz;
        vertices[vi + 9] = side;
        vertices[vi + 10] = i / (k - 1);
        vertices[vi + 11] = set.rand[s]!;
        vertices[vi + 12] = set.depth[s * k + i]!;
        const so = (vi / F) * 8;
        if (sk) {
          const q = (s * k + i) * 4;
          for (let j = 0; j < 4; j++) {
            skin[so + j] = Math.min(STRAND_BONES - 1, sk.joints[q + j]!);
            skin[so + 4 + j] = sk.weights[q + j]!;
          }
        } else skin[so + 4] = 255;
        vi += F;
      }
      if (i < k - 1) {
        const v0 = (s * k + i) * 2, o = ((rank ? rank[s]! : s) * (k - 1) + i) * 6;
        indices[o] = v0;
        indices[o + 1] = indices[o + 3] = v0 + 1;
        indices[o + 2] = indices[o + 5] = v0 + 2;
        indices[o + 4] = v0 + 3;
      }
    }
  }
  return { vertices, indices, skin, strands: n };
}
