// 二进制容器 .wxm：一段 JSON 头 + 拼接的二进制块。
// 布局：'WXM1'(4 字节) | u32 小端 JSON 字节数 | JSON(UTF-8，补齐到 4 字节) | 各二进制块(各自补齐到 4 字节)
// JSON 里的类型化数组被替换成 { $buf: [类型名, 相对二进制区的字节偏移, 元素个数] }。
// 形变文件（ShapeSet，*.shapes）用同一种容器：encodeShapes / decodeShapes。
import type { ModelData, ShapeSet } from './types';

const MAGIC = 0x314d5857; // 'WXM1' 小端

const ARRAY_TYPES = {
  f32: Float32Array,
  u32: Uint32Array,
  u16: Uint16Array,
  u8: Uint8Array,
  i16: Int16Array,
  i8: Int8Array,
} as const;

type ArrayTypeName = keyof typeof ARRAY_TYPES;
type AnyTypedArray = Float32Array | Uint32Array | Uint16Array | Uint8Array | Int16Array | Int8Array;

function typeNameOf(value: AnyTypedArray): ArrayTypeName {
  if (value instanceof Float32Array) return 'f32';
  if (value instanceof Uint32Array) return 'u32';
  if (value instanceof Uint16Array) return 'u16';
  if (value instanceof Int16Array) return 'i16';
  if (value instanceof Int8Array) return 'i8';
  return 'u8';
}

function isTypedArray(value: unknown): value is AnyTypedArray {
  return (
    value instanceof Float32Array ||
    value instanceof Uint32Array ||
    value instanceof Uint16Array ||
    value instanceof Uint8Array ||
    value instanceof Int16Array ||
    value instanceof Int8Array
  );
}

const pad4 = (n: number): number => (n + 3) & ~3;

function encode(model: unknown): Uint8Array {
  const blobs: { bytes: Uint8Array; offset: number }[] = [];
  let binLength = 0;

  const replace = (value: unknown): unknown => {
    if (isTypedArray(value)) {
      const offset = binLength;
      blobs.push({ bytes: new Uint8Array(value.buffer, value.byteOffset, value.byteLength), offset });
      binLength = pad4(binLength + value.byteLength);
      return { $buf: [typeNameOf(value), offset, value.length] };
    }
    if (Array.isArray(value)) return value.map(replace);
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (v !== undefined) out[k] = replace(v);
      }
      return out;
    }
    return value;
  };

  const json = new TextEncoder().encode(JSON.stringify(replace(model)));
  const jsonPadded = pad4(json.byteLength);
  const out = new Uint8Array(8 + jsonPadded + binLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, json.byteLength, true);
  out.set(json, 8);
  // JSON 的补齐字节用空格，保持可读
  out.fill(0x20, 8 + json.byteLength, 8 + jsonPadded);
  for (const blob of blobs) out.set(blob.bytes, 8 + jsonPadded + blob.offset);
  return out;
}

function decode(bytes: Uint8Array): unknown {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== MAGIC) {
    throw new Error('不是 .wxm 文件：文件头不匹配');
  }
  const jsonLength = view.getUint32(4, true);
  const binStart = 8 + pad4(jsonLength);
  const header: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLength)));

  const restore = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(restore);
    if (value !== null && typeof value === 'object') {
      const ref = (value as { $buf?: unknown }).$buf;
      if (Array.isArray(ref) && ref.length === 3) {
        const [type, offset, length] = ref as [ArrayTypeName, number, number];
        const Ctor = ARRAY_TYPES[type];
        if (!Ctor) throw new Error(`.wxm 里有未知的数组类型：${String(type)}`);
        const byteLength = length * Ctor.BYTES_PER_ELEMENT;
        // 拷贝一份，保证对齐，并且不持有整个文件的缓冲
        const copy = bytes.slice(binStart + offset, binStart + offset + byteLength);
        return new Ctor(copy.buffer, 0, length);
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = restore(v);
      return out;
    }
    return value;
  };

  return restore(header);
}

export function encodeModel(model: ModelData): Uint8Array {
  return encode(model);
}

export function decodeModel(bytes: Uint8Array): ModelData {
  return decode(bytes) as ModelData;
}

export function encodeShapes(set: ShapeSet): Uint8Array {
  return encode(set);
}

export function decodeShapes(bytes: Uint8Array): ShapeSet {
  const set = decode(bytes) as ShapeSet;
  if (!Array.isArray(set.shapes) || typeof set.vertexCount !== 'number') throw new Error('不是形变文件：没有 shapes');
  return set;
}
