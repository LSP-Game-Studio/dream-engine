// GPU 资源：顶点格式、贴图解码与 mip 生成（网格顶点的打包在 meshpack.ts）。
import { blockSizeOf } from './ktx2';
import type { GpuBlockFormat } from './ktx2';
import type { TextureData } from '@dream/format';
import { BLOCK_BYTES } from './texcodec';
import type { BlockFormat, EncodedLevel } from './texcodec';
import { MIP_SHADER } from './shaders';
import { COMPACT_STRIDE, SKIN_STRIDE, SLIM_STRIDE, VERTEX_STRIDE } from './meshpack';
import type { VertexForm } from './shaders';

export { SKIN_STRIDE, VERTEX_FLOATS, VERTEX_STRIDE, depthStream, maxJointIndex, packSkin, packVertices } from './meshpack';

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

/** 一种顶点存法（shaders.ts 的 VertexForm）对应的布局：编号和着色器里 VertexIn / VertexRaw 的 location 对上 */
export function vertexLayout(form: VertexForm, skinned: boolean): GPUVertexBufferLayout[] {
  if (form === 'full') return skinned ? VERTEX_LAYOUT_SKINNED : VERTEX_LAYOUT_STATIC;
  const first: GPUVertexBufferLayout =
    form === 'slim'
      ? {
          arrayStride: SLIM_STRIDE,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 2, offset: 12, format: 'snorm16x2' },
          ],
        }
      : {
          arrayStride: COMPACT_STRIDE,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            // 四个分量里最后一个是描边法线那两个字节，着色器不看
            { shaderLocation: 1, offset: 12, format: 'snorm16x4' },
            { shaderLocation: 2, offset: 18, format: 'snorm8x2' },
            { shaderLocation: 3, offset: 20, format: 'float16x4' },
            { shaderLocation: 4, offset: 28, format: 'float32x2' },
          ],
        };
  return skinned ? [first, VERTEX_LAYOUT_SKINNED[1]!] : [first];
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

/** 解码图片字节并上传成带 mip 的贴图（rgba8unorm 的视图给 texgpu.ts 现压时读原值用） */
export async function uploadTexture(device: GPUDevice, mips: MipGenerator, data: TextureData, raw = false): Promise<GPUTexture> {
  const blob = new Blob([data.bytes as Uint8Array<ArrayBuffer>], { type: data.mimeType });
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const texture = device.createTexture({
    label: data.name,
    size: [bitmap.width, bitmap.height],
    format: data.srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    mipLevelCount: mipLevelCount(bitmap.width, bitmap.height),
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    ...(raw ? { viewFormats: ['rgba8unorm' as const] } : {}),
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
  raw = false,
): GPUTexture {
  const texture = device.createTexture({
    label,
    size: [width, height],
    format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    mipLevelCount: mipLevelCount(width, height),
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    ...(raw ? { viewFormats: ['rgba8unorm' as const] } : {}),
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
