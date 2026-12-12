// GPU 资源：网格顶点打包与上传、贴图解码与 mip 生成。
import { blockSizeOf } from './ktx2';
import type { GpuBlockFormat } from './ktx2';
import type { MeshData, TextureData } from '@dream/format';
import { BLOCK_BYTES } from './texcodec';
import type { BlockFormat, EncodedLevel } from './texcodec';
import { MIP_SHADER } from './shaders';

/** 顶点流 0 的浮点数个数：位置 3, 法线 3, 描边法线 3, 颜色 4, uv 2 + AO 1 */
export const VERTEX_FLOATS = 16;
export const VERTEX_STRIDE = VERTEX_FLOATS * 4;
/** 顶点流 1（蒙皮）：关节下标 uint16×4 + 权重 float32×4 */
export const SKIN_STRIDE = 24;

export const VERTEX_LAYOUT_STATIC: GPUVertexBufferLayout[] = [
  {
    arrayStride: VERTEX_STRIDE,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x3' },
      { shaderLocation: 3, offset: 36, format: 'float32x4' },
      { shaderLocation: 4, offset: 52, format: 'float32x3' },
    ],
  },
];

export const VERTEX_LAYOUT_SKINNED: GPUVertexBufferLayout[] = [
  VERTEX_LAYOUT_STATIC[0]!,
  {
    arrayStride: SKIN_STRIDE,
    attributes: [
      { shaderLocation: 5, offset: 0, format: 'uint16x4' },
      { shaderLocation: 6, offset: 8, format: 'float32x4' },
    ],
  },
];

/** 把 MeshData 的分离属性交错打包成顶点流 0。缺省属性按格式约定补默认值（白色、AO = 1、描边法线 = 着色法线） */
export function packVertices(mesh: MeshData): Float32Array {
  const n = mesh.positions.length / 3;
  const out = new Float32Array(n * VERTEX_FLOATS);
  const { positions, normals, colors, uvs, ao } = mesh;
  const outline = mesh.outlineNormals ?? normals;
  for (let i = 0; i < n; i++) {
    const o = i * VERTEX_FLOATS;
    const i3 = i * 3;
    out[o] = positions[i3]!;
    out[o + 1] = positions[i3 + 1]!;
    out[o + 2] = positions[i3 + 2]!;
    out[o + 3] = normals[i3]!;
    out[o + 4] = normals[i3 + 1]!;
    out[o + 5] = normals[i3 + 2]!;
    out[o + 6] = outline[i3]!;
    out[o + 7] = outline[i3 + 1]!;
    out[o + 8] = outline[i3 + 2]!;
    if (colors) {
      out[o + 9] = colors[i * 4]!;
      out[o + 10] = colors[i * 4 + 1]!;
      out[o + 11] = colors[i * 4 + 2]!;
      out[o + 12] = colors[i * 4 + 3]!;
    } else {
      out[o + 9] = 1;
      out[o + 10] = 1;
      out[o + 11] = 1;
      out[o + 12] = 1;
    }
    if (uvs) {
      out[o + 13] = uvs[i * 2]!;
      out[o + 14] = uvs[i * 2 + 1]!;
    }
    out[o + 15] = ao ? ao[i]! : 1;
  }
  return out;
}

/** 打包蒙皮流：关节下标 + 权重（权重重新归一化，防止数据里的和不为 1） */
export function packSkin(mesh: MeshData): ArrayBuffer {
  const joints = mesh.joints;
  const weights = mesh.weights;
  if (!joints || !weights) throw new Error(`网格 ${mesh.name} 没有蒙皮数据`);
  const n = mesh.positions.length / 3;
  const buf = new ArrayBuffer(n * SKIN_STRIDE);
  const view = new DataView(buf);
  for (let i = 0; i < n; i++) {
    const o = i * SKIN_STRIDE;
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += weights[i * 4 + k]!;
    const inv = sum > 1e-8 ? 1 / sum : 0;
    for (let k = 0; k < 4; k++) {
      view.setUint16(o + k * 2, joints[i * 4 + k]!, true);
      // 全零权重的顶点整个绑到第一个关节，免得塌到原点
      const w = sum > 1e-8 ? weights[i * 4 + k]! * inv : k === 0 ? 1 : 0;
      view.setFloat32(o + 8 + k * 4, w, true);
    }
  }
  return buf;
}

/**
 * 阴影遍和外壳描边遍用的那一份精简顶点（"深度流"）：这两遍只读位置、描边法线和蒙皮，
 * 把这几样逐位相同的顶点并成一个（留第一个的整条记录），索引跟着换。平面着色的程序化网格（方块拼的兵、房子：
 * 每个面各有自己的四个顶点）并完只剩三分之一上下；贴图接缝上重复的顶点同理。三角形的集合、每个角的位置都不变，画出来逐像素相同。
 * 并完还剩七成五以上的不值得多存一份：返回 null。
 * vertices = packVertices 的产出，skin = packSkin 的产出（静态网格给 null）。
 */
export function depthStream(vertices: Float32Array, skin: ArrayBuffer | null, indices: Uint32Array): { vertices: Float32Array; skin: ArrayBuffer | null; indices: Uint32Array; count: number } | null {
  const n = vertices.length / VERTEX_FLOATS;
  if (n === 0) return null;
  const vw = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);
  const SKIN_WORDS = SKIN_STRIDE / 4;
  const sw = skin ? new Uint32Array(skin) : null;
  // 开放寻址的哈希表：槽里记"并到哪个顶点"的原编号 + 1（0 = 空）
  let cap = 16;
  while (cap < n * 2) cap *= 2;
  const table = new Uint32Array(cap);
  const remap = new Uint32Array(n);
  const first: number[] = [];
  const same = (a: number, b: number): boolean => {
    const oa = a * VERTEX_FLOATS;
    const ob = b * VERTEX_FLOATS;
    if (vw[oa] !== vw[ob] || vw[oa + 1] !== vw[ob + 1] || vw[oa + 2] !== vw[ob + 2]) return false;
    if (vw[oa + 6] !== vw[ob + 6] || vw[oa + 7] !== vw[ob + 7] || vw[oa + 8] !== vw[ob + 8]) return false;
    if (sw) for (let k = 0; k < SKIN_WORDS; k++) if (sw[a * SKIN_WORDS + k] !== sw[b * SKIN_WORDS + k]) return false;
    return true;
  };
  for (let v = 0; v < n; v++) {
    const o = v * VERTEX_FLOATS;
    let h = (Math.imul(vw[o]!, 73856093) ^ Math.imul(vw[o + 1]!, 19349663) ^ Math.imul(vw[o + 2]!, 83492791)) >>> 0;
    if (sw) h = (h ^ Math.imul(sw[v * SKIN_WORDS]!, 2654435761)) >>> 0;
    let slot = h & (cap - 1);
    for (;;) {
      const e = table[slot]!;
      if (e === 0) {
        table[slot] = v + 1;
        remap[v] = first.length;
        first.push(v);
        break;
      }
      if (same(e - 1, v)) {
        remap[v] = remap[e - 1]!;
        break;
      }
      slot = (slot + 1) & (cap - 1);
    }
  }
  const count = first.length;
  if (count > n * 0.75) return null;
  const outV = new Float32Array(count * VERTEX_FLOATS);
  for (let i = 0; i < count; i++) outV.set(vertices.subarray(first[i]! * VERTEX_FLOATS, first[i]! * VERTEX_FLOATS + VERTEX_FLOATS), i * VERTEX_FLOATS);
  let outS: ArrayBuffer | null = null;
  if (skin) {
    outS = new ArrayBuffer(count * SKIN_STRIDE);
    const src = new Uint8Array(skin);
    const dst = new Uint8Array(outS);
    for (let i = 0; i < count; i++) dst.set(src.subarray(first[i]! * SKIN_STRIDE, first[i]! * SKIN_STRIDE + SKIN_STRIDE), i * SKIN_STRIDE);
  }
  const outI = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) outI[i] = remap[indices[i]!]!;
  return { vertices: outV, skin: outS, indices: outI, count };
}

/** 网格里关节下标的最大值 + 1（校验调色板长度用） */
export function maxJointIndex(mesh: MeshData): number {
  let m = -1;
  const j = mesh.joints;
  if (j) for (let i = 0; i < j.length; i++) if (j[i]! > m) m = j[i]!;
  return m + 1;
}

export function mipLevelCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(width, height))) + 1;
}

/** 逐级缩小采样生成 mip。同一个设备上复用管线 */
export class MipGenerator {
  private readonly module: GPUShaderModule;
  private readonly sampler: GPUSampler;
  private readonly pipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

  constructor(
    private readonly device: GPUDevice,
    /** 新建了一条管线（每种格式第一次生成 mip 时；renderer 的热身计数用） */
    private readonly onPipeline?: (format: GPUTextureFormat) => void,
  ) {
    this.module = device.createShaderModule({ label: 'mip', code: MIP_SHADER });
    this.sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  }

  generate(texture: GPUTexture): void {
    if (texture.mipLevelCount <= 1) return;
    let pipeline = this.pipelines.get(texture.format);
    if (!pipeline) {
      pipeline = this.device.createRenderPipeline({
        label: `mip ${texture.format}`,
        layout: 'auto',
        vertex: { module: this.module, entryPoint: 'vs' },
        fragment: { module: this.module, entryPoint: 'fs', targets: [{ format: texture.format }] },
      });
      this.pipelines.set(texture.format, pipeline);
      this.onPipeline?.(texture.format);
    }
    const encoder = this.device.createCommandEncoder({ label: 'mip' });
    for (let level = 1; level < texture.mipLevelCount; level++) {
      const bind = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) },
          { binding: 1, resource: this.sampler },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
  }
}

/** 一张贴图（带不带 mip）占多少字节：每像素 bpp 字节，mip 链按 4/3 算 */
export function textureBytes(width: number, height: number, bpp: number, mips: boolean): number {
  const base = width * height * bpp;
  return mips ? Math.round((base * 4) / 3) : base;
}

/** 解码图片字节并上传成带 mip 的贴图 */
export async function uploadTexture(device: GPUDevice, mips: MipGenerator, data: TextureData): Promise<GPUTexture> {
  const blob = new Blob([data.bytes as Uint8Array<ArrayBuffer>], { type: data.mimeType });
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const texture = device.createTexture({
    label: data.name,
    size: [bitmap.width, bitmap.height],
    format: data.srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    mipLevelCount: mipLevelCount(bitmap.width, bitmap.height),
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [bitmap.width, bitmap.height]);
  bitmap.close();
  mips.generate(texture);
  return texture;
}

/** 从 RGBA8 像素直接建贴图（测试页、程序化贴图用） */
export function uploadPixels(
  device: GPUDevice,
  mips: MipGenerator,
  pixels: Uint8Array,
  width: number,
  height: number,
  srgb: boolean,
  label = 'pixels',
): GPUTexture {
  const texture = device.createTexture({
    label,
    size: [width, height],
    format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    mipLevelCount: mipLevelCount(width, height),
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.writeTexture({ texture }, pixels as Uint8Array<ArrayBuffer>, { bytesPerRow: width * 4 }, [width, height]);
  mips.generate(texture);
  return texture;
}

/** 块压缩的贴图格式名：桌面 BC7，手机 ASTC（4×4；从 KTX2 转出来的还有 6×6、8×8）；颜色贴图用 sRGB 的那一种 */
export function blockTextureFormat(format: GpuBlockFormat, srgb: boolean): GPUTextureFormat {
  if (format === 'bc7') return srgb ? 'bc7-rgba-unorm-srgb' : 'bc7-rgba-unorm';
  if (format === 'astc6x6') return srgb ? 'astc-6x6-unorm-srgb' : 'astc-6x6-unorm';
  if (format === 'astc8x8') return srgb ? 'astc-8x8-unorm-srgb' : 'astc-8x8-unorm';
  return srgb ? 'astc-4x4-unorm-srgb' : 'astc-4x4-unorm';
}

/** 一条压好的 mip 链占多少字节 */
export function blockBytes(levels: readonly EncodedLevel[]): number {
  let n = 0;
  for (const l of levels) n += l.blocks.byteLength;
  return n;
}

/** 把压好的 mip 链（texcodec.ts 的 encodeMipChain，或者 KTX2 转出来的）传成一张压缩贴图。第 0 级的宽高得是块大小的整数倍 */
export function uploadBlocks(device: GPUDevice, levels: readonly EncodedLevel[], format: GpuBlockFormat, srgb: boolean, label: string): GPUTexture {
  const B = blockSizeOf(format);
  const top = levels[0]!;
  const texture = device.createTexture({
    label,
    size: [top.width, top.height],
    format: blockTextureFormat(format, srgb),
    mipLevelCount: levels.length,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  for (let i = 0; i < levels.length; i++) {
    const l = levels[i]!;
    const bw = Math.ceil(l.width / B), bh = Math.ceil(l.height / B);
    // 不是整块的那几级：写的范围按整块算（显卡里这一级实际就是这么多整块）
    device.queue.writeTexture({ texture, mipLevel: i }, l.blocks as Uint8Array<ArrayBuffer>, { bytesPerRow: bw * BLOCK_BYTES, rowsPerImage: bh }, [bw * B, bh * B]);
  }
  return texture;
}

/** 一条 RGBA8 的 mip 链（KTX2 在不支持块格式的设备上转出来的）传成一张不压缩的贴图 */
export function uploadRgbaLevels(device: GPUDevice, levels: readonly EncodedLevel[], srgb: boolean, label: string): GPUTexture {
  const top = levels[0]!;
  const texture = device.createTexture({
    label,
    size: [top.width, top.height],
    format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    mipLevelCount: levels.length,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  for (let i = 0; i < levels.length; i++) {
    const l = levels[i]!;
    device.queue.writeTexture({ texture, mipLevel: i }, l.blocks as Uint8Array<ArrayBuffer>, { bytesPerRow: l.width * 4, rowsPerImage: l.height }, [l.width, l.height]);
  }
  return texture;
}
