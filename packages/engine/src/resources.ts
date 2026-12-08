// GPU 资源：网格顶点打包与上传、贴图解码与 mip 生成。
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

/** 块压缩的贴图格式名：桌面 BC7，手机 ASTC 4×4；颜色贴图用 sRGB 的那一种 */
export function blockTextureFormat(format: BlockFormat, srgb: boolean): GPUTextureFormat {
  if (format === 'bc7') return srgb ? 'bc7-rgba-unorm-srgb' : 'bc7-rgba-unorm';
  return srgb ? 'astc-4x4-unorm-srgb' : 'astc-4x4-unorm';
}

/** 一条压好的 mip 链占多少字节 */
export function blockBytes(levels: readonly EncodedLevel[]): number {
  let n = 0;
  for (const l of levels) n += l.blocks.byteLength;
  return n;
}

/** 把压好的 mip 链（texcodec.ts 的 encodeMipChain）传成一张压缩贴图。第 0 级的宽高得是 4 的倍数 */
export function uploadBlocks(device: GPUDevice, levels: readonly EncodedLevel[], format: BlockFormat, srgb: boolean, label: string): GPUTexture {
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
    const bw = Math.ceil(l.width / 4), bh = Math.ceil(l.height / 4);
    // 小于一块的那几级：写的范围按整块算（显卡里这一级实际就是一整块）
    device.queue.writeTexture({ texture, mipLevel: i }, l.blocks as Uint8Array<ArrayBuffer>, { bytesPerRow: bw * BLOCK_BYTES, rowsPerImage: bh }, [bw * 4, bh * 4]);
  }
  return texture;
}
