// 引擎测试页 · 块压缩的码流对不对：把自己编的 BC7 / ASTC 块传给显卡，让显卡解出来，和自己的解码器逐字节比。
// 自己的解码器和编码器是同一个人写的，可能错到一块去；显卡的解码器是规范的另一份实现。
// 每种格式各试线性和 sRGB 两种贴图格式；这台机器的显卡没有那种格式时换软件适配器（forceFallbackAdapter）再试，两个都没有就标"没测"。
// 再试在显卡上现压的那一路（texgpu.ts）：同一张图压成 BC7、BC5，画出来和原图比；BC7 该和自己的编码器差不多。
// 结果写在 window.__texcodec 和页面上：maxDiff = 和显卡解出来的最大相差（0–255 的一档算 1）。
import { GpuTexEncoder, decodeAstc4x4, decodeBc7, encodeAstc4x4, encodeBc7, psnr } from '@dream/engine';
import type { PageContext } from '../main';

export const title = '引擎 · 块压缩码流核对';

interface Result {
  format: string;
  adapter: string;
  maxDiff: number;
  /** 相差超过 1 档的字节数 */
  off: number;
  bytes: number;
  /** 编出来的和原图比（分贝） */
  psnr: number;
}

declare global {
  interface Window {
    __texcodec?: { results: Result[]; skipped: string[] };
  }
}

const SIZE = 64;

/** 测试图：四个象限——平滑渐变、噪声、硬边的色块、透明度渐变（alpha = true 时） */
function testImage(alpha: boolean): Uint8Array {
  const px = new Uint8Array(SIZE * SIZE * 4);
  let seed = 12345;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4;
      const qx = x < SIZE / 2, qy = y < SIZE / 2;
      let r = 0, g = 0, b = 0, a = 255;
      if (qx && qy) {
        r = x * 8;
        g = y * 8;
        b = 255 - (x + y) * 4;
      } else if (!qx && qy) {
        r = Math.floor(rnd() * 256);
        g = Math.floor(rnd() * 256);
        b = Math.floor(rnd() * 256);
      } else if (qx && !qy) {
        const k = ((x >> 3) + (y >> 3) * 3) % 5;
        r = [255, 0, 40, 250, 128][k]!;
        g = [0, 255, 40, 250, 128][k]!;
        b = [0, 0, 220, 250, 128][k]!;
      } else {
        r = 200;
        g = 120 + (x - SIZE / 2) * 4;
        b = 60;
        if (alpha) a = (y - SIZE / 2) * 8;
      }
      px[i] = Math.min(255, Math.max(0, r));
      px[i + 1] = Math.min(255, Math.max(0, g));
      px[i + 2] = Math.min(255, Math.max(0, b));
      px[i + 3] = Math.min(255, Math.max(0, a));
    }
  }
  return px;
}

/** 把一张压缩贴图画到 rgba8 的目标上读回来。srgb 的贴图画到 srgb 的目标上：读回来的是 sRGB 的字节 */
async function gpuDecode(device: GPUDevice, format: GPUTextureFormat, blocks: Uint8Array, srgb: boolean): Promise<Uint8Array> {
  const tex = device.createTexture({ size: [SIZE, SIZE], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: tex }, blocks as Uint8Array<ArrayBuffer>, { bytesPerRow: (SIZE / 4) * 16, rowsPerImage: SIZE / 4 }, [SIZE, SIZE]);
  return readBack(device, tex, srgb);
}

async function readBack(device: GPUDevice, tex: GPUTexture, srgb: boolean): Promise<Uint8Array> {
  const outFormat: GPUTextureFormat = srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
  const target = device.createTexture({ size: [SIZE, SIZE], format: outFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const module = device.createShaderModule({
    code: /* wgsl */ `
@group(0) @binding(0) var t: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return textureLoad(t, vec2i(p.xy), 0);
}`,
  });
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format: outFormat }] } });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: tex.createView() }] });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.draw(3);
  pass.end();
  const buffer = device.createBuffer({ size: SIZE * SIZE * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow: SIZE * 4 }, [SIZE, SIZE]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const out = new Uint8Array(buffer.getMappedRange().slice(0));
  buffer.unmap();
  tex.destroy();
  target.destroy();
  buffer.destroy();
  return out;
}

/** 显卡上现压：BC7（带不带透明度、是不是 sRGB）和 BC5（把图当法线：归一化以后的 xy） */
async function onGpu(device: GPUDevice, adapter: string, results: Result[]): Promise<void> {
  const enc = new GpuTexEncoder(device);
  const source = (px: Uint8Array, srgb: boolean): GPUTexture => {
    const t = device.createTexture({ size: [SIZE, SIZE], format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', viewFormats: ['rgba8unorm'], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: t }, px as Uint8Array<ArrayBuffer>, { bytesPerRow: SIZE * 4 }, [SIZE, SIZE]);
    return t;
  };
  for (const alpha of [false, true]) for (const srgb of [false, true]) {
    const image = testImage(alpha), cpu = decodeBc7(encodeBc7(image, SIZE, SIZE, alpha), SIZE, SIZE), out = await readBack(device, enc.encode(source(image, srgb), 'bc7', srgb), srgb);
    let maxDiff = 0, off = 0;
    for (let i = 0; i < out.length; i++) {
      const d = Math.abs(out[i]! - cpu[i]!);
      maxDiff = Math.max(maxDiff, d);
      if (d > 1) off++;
    }
    results.push({ format: `显卡压 bc7 ${alpha ? 'RGBA' : 'RGB'} ${srgb ? 'srgb' : '线性'}（和处理器压的比）`, adapter, maxDiff, off, bytes: out.length, psnr: Math.round(psnr(image, out, alpha ? 4 : 3) * 10) / 10 });
  }
  const image = testImage(false), want = image.slice();
  for (let i = 0; i < image.length; i += 4) {
    const x = image[i]! / 127.5 - 1, y = image[i + 1]! / 127.5 - 1, z = Math.max(0, image[i + 2]! / 127.5 - 1), l = Math.hypot(x, y, z);
    want[i] = Math.round((l > 1e-3 ? x / l : 0) * 127.5 + 127.5);
    want[i + 1] = Math.round((l > 1e-3 ? y / l : 0) * 127.5 + 127.5);
  }
  const out = await readBack(device, enc.encode(source(image, false), 'bc5', false), false);
  let maxDiff = 0, off = 0;
  for (let i = 0; i < out.length; i++) if (i % 4 < 2) {
    const d = Math.abs(out[i]! - want[i]!);
    maxDiff = Math.max(maxDiff, d);
    if (d > 1) off++;
  }
  results.push({ format: '显卡压 bc5（和原图归一化以后的 xy 比）', adapter, maxDiff, off, bytes: out.length / 2, psnr: Math.round(psnr(want, out, 2) * 10) / 10 });
}

export async function run(ctx: PageContext): Promise<void> {
  const results: Result[] = [];
  const skipped: string[] = [];
  const adapters: { name: string; adapter: GPUAdapter }[] = [];
  const main = await navigator.gpu.requestAdapter();
  if (main) adapters.push({ name: '显卡', adapter: main });
  const soft = await navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
  if (soft) adapters.push({ name: '软件适配器', adapter: soft });

  const kinds = [
    { name: 'bc7', feature: 'texture-compression-bc' as GPUFeatureName, linear: 'bc7-rgba-unorm' as GPUTextureFormat, srgb: 'bc7-rgba-unorm-srgb' as GPUTextureFormat },
    { name: 'astc4x4', feature: 'texture-compression-astc' as GPUFeatureName, linear: 'astc-4x4-unorm' as GPUTextureFormat, srgb: 'astc-4x4-unorm-srgb' as GPUTextureFormat },
  ];
  for (const kind of kinds) {
    const host = adapters.find((a) => a.adapter.features.has(kind.feature));
    if (host === undefined) {
      skipped.push(`${kind.name}：这台机器上没有适配器支持 ${kind.feature}（没测）`);
      continue;
    }
    const device = await host.adapter.requestDevice({ requiredFeatures: [kind.feature] });
    for (const alpha of [false, true]) {
      const image = testImage(alpha);
      const blocks = kind.name === 'bc7' ? encodeBc7(image, SIZE, SIZE, alpha) : encodeAstc4x4(image, SIZE, SIZE, alpha);
      for (const srgb of [false, true]) {
        const mine = kind.name === 'bc7' ? decodeBc7(blocks, SIZE, SIZE) : decodeAstc4x4(blocks, SIZE, SIZE, srgb);
        const theirs = await gpuDecode(device, srgb ? kind.srgb : kind.linear, blocks, srgb);
        let maxDiff = 0, off = 0;
        for (let i = 0; i < mine.length; i++) {
          const d = Math.abs(mine[i]! - theirs[i]!);
          if (d > maxDiff) maxDiff = d;
          if (d > 1) off++;
        }
        results.push({ format: `${kind.name} ${alpha ? 'RGBA' : 'RGB'} ${srgb ? 'srgb' : '线性'}`, adapter: host.name, maxDiff, off, bytes: mine.length, psnr: Math.round(psnr(image, mine, alpha ? 4 : 3) * 10) / 10 });
      }
    }
    if (kind.name === 'bc7') await onGpu(device, host.name, results);
    device.destroy();
  }
  window.__texcodec = { results, skipped };
  ctx.setMessage([...results.map((r) => `${r.format}（${r.adapter}）：最大相差 ${r.maxDiff}，超过 1 档的 ${r.off} / ${r.bytes}，PSNR ${r.psnr}`), ...skipped].join('\n'));
  window.__ready = true;
}
