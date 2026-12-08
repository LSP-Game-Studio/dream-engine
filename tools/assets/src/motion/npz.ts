// NumPy 的 .npz（np.savez / np.savez_compressed）读写：一个 zip，里面每个数组一个 .npy。
// 只覆盖文生动作导入要用的那几种 dtype：<f4 <f8 <i4 <i8 和 <U（UTF-32 字符串），小端、C 顺序。
// 写出只给测试和合成夹具用（不压缩的 zip）。
import { inflateRawSync } from 'node:zlib';

export interface NpyArray {
  /** NumPy 的 dtype 描述，例如 '<f4'、'<U114' */
  dtype: string;
  shape: number[];
  /** 数值数组一律转成 Float64Array（整数也是）；字符串数组是 string[] */
  data: Float64Array | string[];
}

const u16 = (b: Uint8Array, o: number): number => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number): number => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

/** 解析 zip 的中央目录，返回 文件名 → 解压后的字节 */
export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  // 中央目录结尾记录（EOCD）：从尾部往前找签名 PK\5\6（后面可能跟最长 65535 字节的注释）
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是 zip 文件（找不到中央目录）');
  const count = u16(bytes, eocd + 10);
  let p = u32(bytes, eocd + 16);
  const out = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (u32(bytes, p) !== 0x02014b50) throw new Error('zip 中央目录损坏');
    const method = u16(bytes, p + 10);
    const compressed = u32(bytes, p + 20);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const local = u32(bytes, p + 42);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (compressed === 0xffffffff || local === 0xffffffff) throw new Error(`${name}：不支持 zip64`);
    // 本地文件头的文件名、扩展字段长度可能和中央目录里的不同，按本地头的算
    if (u32(bytes, local) !== 0x04034b50) throw new Error(`${name}：本地文件头损坏`);
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    const raw = bytes.subarray(start, start + compressed);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, new Uint8Array(inflateRawSync(raw)));
    else throw new Error(`${name}：不支持的压缩方式 ${method}`);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 解析一个 .npy */
export function readNpy(bytes: Uint8Array): NpyArray {
  if (bytes[0] !== 0x93 || String.fromCharCode(...bytes.subarray(1, 6)) !== 'NUMPY') throw new Error('不是 .npy');
  const major = bytes[6]!;
  const headerLen = major === 1 ? u16(bytes, 8) : u32(bytes, 8);
  const headerStart = major === 1 ? 10 : 12;
  const header = new TextDecoder('latin1').decode(bytes.subarray(headerStart, headerStart + headerLen));
  const descr = /'descr'\s*:\s*'([^']+)'/.exec(header)?.[1];
  const fortran = /'fortran_order'\s*:\s*(True|False)/.exec(header)?.[1];
  const shapeText = /'shape'\s*:\s*\(([^)]*)\)/.exec(header)?.[1];
  if (!descr || fortran === undefined || shapeText === undefined) throw new Error(`读不懂 .npy 头：${header}`);
  if (fortran === 'True') throw new Error('不支持 Fortran 顺序的数组');
  const shape = shapeText
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number);
  const count = shape.reduce((a, b) => a * b, 1);
  const body = bytes.subarray(headerStart + headerLen);
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  if (descr.startsWith('>')) throw new Error(`不支持大端数组 ${descr}`);
  const kind = descr.replace(/^[<|=]/, '');
  if (kind.startsWith('U')) {
    // UTF-32 小端，每个元素定长 n 个码位，尾部补 0
    const n = Number(kind.slice(1));
    const data: string[] = [];
    for (let e = 0; e < count; e++) {
      let s = '';
      for (let c = 0; c < n; c++) {
        const cp = view.getUint32((e * n + c) * 4, true);
        if (cp === 0) break;
        s += String.fromCodePoint(cp);
      }
      data.push(s);
    }
    return { dtype: descr, shape, data };
  }
  const data = new Float64Array(count);
  const read: Record<string, [number, (o: number) => number]> = {
    f4: [4, (o) => view.getFloat32(o, true)],
    f8: [8, (o) => view.getFloat64(o, true)],
    i4: [4, (o) => view.getInt32(o, true)],
    i8: [8, (o) => Number(view.getBigInt64(o, true))],
    u1: [1, (o) => view.getUint8(o)],
    b1: [1, (o) => view.getUint8(o)],
  };
  const r = read[kind];
  if (!r) throw new Error(`不支持的 dtype ${descr}`);
  for (let i = 0; i < count; i++) data[i] = r[1](i * r[0]);
  return { dtype: descr, shape, data };
}

/** 读整个 .npz：数组名（去掉 .npy 后缀）→ 数组 */
export function readNpz(bytes: Uint8Array): Map<string, NpyArray> {
  const out = new Map<string, NpyArray>();
  for (const [name, data] of readZip(bytes)) out.set(name.replace(/\.npy$/, ''), readNpy(data));
  return out;
}

// ───────────────────────── 写出（测试、合成夹具用） ─────────────────────────

/** 写一个 .npy：数值写成 <f4（f8: true 时 <f8），字符串写成 <U */
export function encodeNpy(array: { shape: number[]; data: ArrayLike<number> | string[]; f8?: boolean }): Uint8Array {
  let descr: string;
  let body: Uint8Array;
  if (Array.isArray(array.data) && typeof array.data[0] === 'string') {
    const strings = array.data as string[];
    const n = Math.max(1, ...strings.map((s) => [...s].length));
    descr = `<U${n}`;
    body = new Uint8Array(strings.length * n * 4);
    const v = new DataView(body.buffer);
    strings.forEach((s, e) => [...s].forEach((ch, c) => v.setUint32((e * n + c) * 4, ch.codePointAt(0)!, true)));
  } else {
    const nums = array.data as ArrayLike<number>;
    const w = array.f8 ? 8 : 4;
    descr = array.f8 ? '<f8' : '<f4';
    body = new Uint8Array(nums.length * w);
    const v = new DataView(body.buffer);
    for (let i = 0; i < nums.length; i++) {
      if (array.f8) v.setFloat64(i * 8, nums[i]!, true);
      else v.setFloat32(i * 4, nums[i]!, true);
    }
  }
  const shape = array.shape.length === 1 ? `(${array.shape[0]},)` : `(${array.shape.join(', ')})`;
  let header = `{'descr': '${descr}', 'fortran_order': False, 'shape': ${shape}, }`;
  // 头部连同前 10 个字节补齐到 64 的倍数，以换行结尾
  const pad = 64 - ((10 + header.length + 1) % 64);
  header += ' '.repeat(pad % 64) + '\n';
  const out = new Uint8Array(10 + header.length + body.length);
  out.set([0x93, ...[...'NUMPY'].map((c) => c.charCodeAt(0)), 1, 0, header.length & 0xff, header.length >> 8]);
  for (let i = 0; i < header.length; i++) out[10 + i] = header.charCodeAt(i);
  out.set(body, 10 + header.length);
  return out;
}

/** 不压缩的 zip（CRC 照算，numpy 读的时候会校验） */
export function encodeZip(files: Map<string, Uint8Array>): Uint8Array {
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (b: Uint8Array): number => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const [name, data] of files) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    chunks.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.size, true);
  ev.setUint16(10, files.size, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of all) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function encodeNpz(arrays: Record<string, { shape: number[]; data: ArrayLike<number> | string[]; f8?: boolean }>): Uint8Array {
  const files = new Map<string, Uint8Array>();
  for (const [name, a] of Object.entries(arrays)) files.set(`${name}.npy`, encodeNpy(a));
  return encodeZip(files);
}
