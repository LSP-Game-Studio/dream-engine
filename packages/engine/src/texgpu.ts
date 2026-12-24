// 贴图在显卡上现压成块格式（RendererOptions.compressTextures: 'gpu'）：下载的还是原来的 webp / png，浏览器解开、传上显卡、
// 生成 mip 之后，用计算着色器压成 4×4 的块，原来那张不压的随即丢掉。显存是 RGBA8 的四分之一。
//
// 和另外两路比（2026-12 量的，1024 / 2048 的石头、木头贴图，桌面显卡）：
//   · 后台线程里现压（texcompress.ts）用的是同一套拟合，底色画质一样，但一张要零点几秒到一两秒的处理器时间；
//     这里一张 2048 的连 mip 一到两毫秒的显卡时间，不用存本地缓存。
//   · 预先压好的 KTX2（ktx2.ts）下载是 webp 的两到四倍，底色的误差还大一截（先压成 ASTC 再转一道 BC7）；它的好处在手机上（直接是 ASTC）。
//
// 两种块，都是每块 16 字节：
//   bc7  底色、遮蔽粗糙金属：只用模式 6（一条色线、16 档），算法和 texcodec.ts 的 encodeBc7 一样：主轴 → 端点 → 最小二乘修两轮
//   bc5  法线：只存 xy，各自一套端点、8 档，x 和 y 互不牵连——法线的 xy 是一片二维的点，挤在模式 6 的一条线上角度误差要大两三倍（岩石 5.3° 对 1.8°）。
//        压之前先归一化，着色器里 z 由 √(1 − x² − y²) 补回来（shaders.ts 的 tangentNormal，靠蓝通道是零认出来）
// 只管有 texture-compression-bc 的设备（桌面）。宽高不是 4 的倍数的压不了，调用方照旧用不压的那张。
import { BLOCK_BYTES } from './texcodec';

export type GpuBlock = 'bc7' | 'bc5';

/** 一级 mip 在暂存缓冲里的位置：绑定的偏移要是 256 的倍数，拷进贴图时一行也要是 256 字节（16 块）的倍数 */
export interface LevelSlot {
  width: number;
  height: number;
  /** 横竖各几块 */
  bw: number;
  bh: number;
  offset: number;
  bytesPerRow: number;
}

export function blockLayout(width: number, height: number, levels: number): { slots: LevelSlot[]; bytes: number } {
  const slots: LevelSlot[] = [];
  let bytes = 0;
  for (let l = 0; l < levels; l++) {
    const w = Math.max(1, width >> l), h = Math.max(1, height >> l), bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
    const bytesPerRow = Math.ceil((bw * BLOCK_BYTES) / 256) * 256;
    slots.push({ width: w, height: h, bw, bh, offset: bytes, bytesPerRow });
    bytes += bytesPerRow * bh;
  }
  return { slots, bytes };
}

/** 压好的整条 mip 链在显存里占多少字节（不算暂存缓冲里补齐的） */
export function blockChainBytes(width: number, height: number, levels: number): number {
  return blockLayout(width, height, levels).slots.reduce((n, s) => n + s.bw * s.bh * BLOCK_BYTES, 0);
}

export const TEX_BLOCK_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> blocks: array<vec4u>;

fn texel(p: vec2u, size: vec2u) -> vec4f {
  // 出了图的边（小于 4 的那几级）就取边上的像素
  return textureLoad(src, min(p, size - 1u), 0);
}
fn slot(id: vec2u, size: vec2u) -> u32 {
  let bw = (size.x + 3u) / 4u;
  return id.y * ((bw + 15u) / 16u * 16u) + id.x;
}

// ---- BC7 模式 6 ----

const W4 = array<f32, 16>(0.0, 4.0, 9.0, 13.0, 17.0, 21.0, 26.0, 30.0, 34.0, 38.0, 43.0, 47.0, 51.0, 55.0, 60.0, 64.0);

/** 端点量化成 7 位 + 共用的低位。不透明的块低位固定是 1（alpha 才正好是 255），有透明度的两种低位取误差小的 */
fn quant(e: vec4f, translucent: bool) -> vec4f {
  let q1 = clamp(round((e - 1.0) * 0.5), vec4f(0.0), vec4f(127.0)) * 2.0 + 1.0;
  if (!translucent) { return vec4f(q1.rgb, 255.0); }
  let q0 = clamp(round(e * 0.5), vec4f(0.0), vec4f(127.0)) * 2.0;
  return select(q0, q1, dot(q1 - e, q1 - e) < dot(q0 - e, q0 - e));
}

@compute @workgroup_size(8, 8)
fn bc7(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(src);
  if (any(id.xy * 4u >= size)) { return; }
  var px: array<vec4f, 16>;
  var mean = vec4f(0.0);
  var translucent = false;
  for (var i = 0u; i < 16u; i++) {
    let c = round(texel(id.xy * 4u + vec2u(i & 3u, i >> 2u), size) * 255.0);
    px[i] = c;
    mean += c;
    translucent = translucent || c.a < 254.5;
  }
  mean /= 16.0;
  // alpha 全是 255 时它的协方差是零，主轴自然落在 RGB 里
  var cov = mat4x4f();
  for (var i = 0u; i < 16u; i++) {
    let d = px[i] - mean;
    cov += mat4x4f(d * d.x, d * d.y, d * d.z, d * d.w);
  }
  var axis = vec4f(0.5, 0.8, 0.3, select(0.0, 0.4, translucent));
  for (var k = 0; k < 8; k++) {
    let b = cov * axis;
    let l = length(b);
    if (l < 1e-6) { break; }
    axis = b / l;
  }
  var lo = 1e9;
  var hi = -1e9;
  for (var i = 0u; i < 16u; i++) {
    let t = dot(px[i] - mean, axis);
    lo = min(lo, t);
    hi = max(hi, t);
  }
  var e0 = mean + axis * lo;
  var e1 = mean + axis * hi;
  var best = 1e30;
  var q0 = vec4f(0.0);
  var q1 = vec4f(0.0);
  var idx: array<u32, 16>;
  for (var pass_ = 0; pass_ < 3; pass_++) {
    let t0 = quant(e0, translucent);
    let t1 = quant(e1, translucent);
    let d = t1 - t0;
    let dd = max(dot(d, d), 1e-6);
    var err = 0.0;
    var ti: array<u32, 16>;
    var s00 = 0.0;
    var s01 = 0.0;
    var s11 = 0.0;
    var r = vec4f(0.0);
    var u = vec4f(0.0);
    for (var p = 0u; p < 16u; p++) {
      let x = px[p];
      let k = i32(round(saturate(dot(x - t0, d) / dd) * 15.0));
      // 档不是完全均匀的：左右各看一档
      var bk = k;
      var be = 1e30;
      for (var j = max(k - 1, 0); j <= min(k + 1, 15); j++) {
        let y = floor(((64.0 - W4[j]) * t0 + W4[j] * t1 + 32.0) / 64.0);
        let e = dot(x - y, x - y);
        if (e < be) { be = e; bk = j; }
      }
      ti[p] = u32(bk);
      err += be;
      let w = W4[bk] / 64.0;
      let v = 1.0 - w;
      s00 += v * v;
      s01 += v * w;
      s11 += w * w;
      r += v * x;
      u += w * x;
    }
    if (err < best) {
      best = err;
      q0 = t0;
      q1 = t1;
      idx = ti;
    }
    let det = s00 * s11 - s01 * s01;
    if (err == 0.0 || abs(det) < 1e-6) { break; }
    e0 = clamp((r * s11 - u * s01) / det, vec4f(0.0), vec4f(255.0));
    e1 = clamp((u * s00 - r * s01) / det, vec4f(0.0), vec4f(255.0));
  }
  // 第一个像素的档只存三位：最高位是 1 就把两头对调
  let swap = idx[0] >= 8u;
  let a = vec4u(select(q0, q1, swap));
  let b = vec4u(select(q1, q0, swap));
  let a7 = a >> vec4u(1u);
  let b7 = b >> vec4u(1u);
  var o = vec4u(
    0x40u | (a7.r << 7u) | (b7.r << 14u) | (a7.g << 21u) | (b7.g << 28u),
    (b7.g >> 4u) | (a7.b << 3u) | (b7.b << 10u) | (a7.a << 17u) | (b7.a << 24u) | ((a.r & 1u) << 31u),
    b.r & 1u,
    0u,
  );
  for (var p = 0u; p < 16u; p++) {
    let k = select(idx[p], 15u - idx[p], swap);
    let bits = select(k << (4u * (p & 7u)), k << 1u, p == 0u);
    if (p < 8u) { o.z |= bits; } else { o.w |= bits; }
  }
  blocks[slot(id.xy, size)] = o;
}

// ---- BC5：两个通道各一块 BC4 ----

fn bc4(v: ptr<function, array<f32, 16>>) -> vec2u {
  var lo = 255.0;
  var hi = 0.0;
  for (var i = 0u; i < 16u; i++) {
    lo = min(lo, (*v)[i]);
    hi = max(hi, (*v)[i]);
  }
  var best = 1e30;
  var out = vec2u(0u);
  for (var pass_ = 0; pass_ < 3; pass_++) {
    let e0 = clamp(round(lo), 0.0, 255.0);
    let e1 = clamp(round(hi), 0.0, 255.0);
    // 第一个端点大于第二个才是八档的那一种；一样大时全用 0 号
    let flat_ = e1 <= e0;
    var err = 0.0;
    var bits = vec2u(u32(e1) | (u32(e0) << 8u), 0u);
    var s00 = 0.0;
    var s01 = 0.0;
    var s11 = 0.0;
    var r = 0.0;
    var u = 0.0;
    for (var i = 0u; i < 16u; i++) {
      let x = (*v)[i];
      let k = select(round(saturate((x - e0) / max(e1 - e0, 1.0)) * 7.0), 7.0, flat_);
      let w = k / 7.0;
      let d = x - mix(e0, e1, w);
      err += d * d;
      s00 += (1.0 - w) * (1.0 - w);
      s01 += (1.0 - w) * w;
      s11 += w * w;
      r += (1.0 - w) * x;
      u += w * x;
      let code = select(select(8u - u32(k), 1u, k < 0.5), 0u, k > 6.5);
      let at = 16u + 3u * i;
      if (at < 32u) {
        bits.x |= code << at;
        if (at > 29u) { bits.y |= code >> (32u - at); }
      } else {
        bits.y |= code << (at - 32u);
      }
    }
    if (err < best) {
      best = err;
      out = bits;
    }
    let det = s00 * s11 - s01 * s01;
    if (err < 1e-3 || abs(det) < 1e-6) { break; }
    lo = (r * s11 - u * s01) / det;
    hi = (u * s00 - r * s01) / det;
  }
  return out;
}

@compute @workgroup_size(8, 8)
fn bc5(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(src);
  if (any(id.xy * 4u >= size)) { return; }
  var xs: array<f32, 16>;
  var ys: array<f32, 16>;
  for (var i = 0u; i < 16u; i++) {
    let s = texel(id.xy * 4u + vec2u(i & 3u, i >> 2u), size).xyz * 2.0 - 1.0;
    // 朝里的（z < 0，贴图里不该有）按贴着面算，不然补出来的 z 是反的
    let n = vec3f(s.xy, max(s.z, 0.0));
    let l = length(n);
    let q = select(vec2f(0.0), n.xy / l, l > 1e-3) * 127.5 + 127.5;
    xs[i] = q.x;
    ys[i] = q.y;
  }
  blocks[slot(id.xy, size)] = vec4u(bc4(&xs), bc4(&ys));
}
`;

export class GpuTexEncoder {
  private readonly pipelines = new Map<GpuBlock, GPUComputePipeline>();
  private module: GPUShaderModule | null = null;

  constructor(
    private readonly device: GPUDevice,
    /** 新建了一条管线（渲染器的热身计数用） */
    private readonly onPipeline?: (key: string) => void,
  ) {}

  /** 这张图压得了吗：压缩贴图第 0 级的宽高得是 4 的倍数 */
  static fits(width: number, height: number): boolean {
    return width >= 4 && height >= 4 && width % 4 === 0 && height % 4 === 0;
  }

  /**
   * 一张 RGBA8 的贴图（mip 已经生成好；要能当贴图绑，颜色贴图建的时候要给 viewFormats: ['rgba8unorm']）→ 压好的新贴图。
   * 不丢传进来的那张：命令已经交出去了，调用方随后就可以 destroy
   */
  encode(texture: GPUTexture, kind: GpuBlock, srgb: boolean): GPUTexture {
    const device = this.device, pipeline = this.pipeline(kind), { slots, bytes } = blockLayout(texture.width, texture.height, texture.mipLevelCount);
    const out = device.createTexture({
      label: texture.label,
      size: [texture.width, texture.height],
      format: kind === 'bc5' ? 'bc5-rg-unorm' : srgb ? 'bc7-rgba-unorm-srgb' : 'bc7-rgba-unorm',
      mipLevelCount: slots.length,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const buffer = device.createBuffer({ label: 'tex-blocks', size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const encoder = device.createCommandEncoder({ label: 'tex-blocks' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    slots.forEach((s, l) => {
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          // 颜色按 sRGB 的原值压（显卡解出来再换成线性）
          { binding: 0, resource: texture.createView({ format: 'rgba8unorm', baseMipLevel: l, mipLevelCount: 1 }) },
          { binding: 1, resource: { buffer, offset: s.offset, size: s.bytesPerRow * s.bh } },
        ],
      }));
      pass.dispatchWorkgroups(Math.ceil(s.bw / 8), Math.ceil(s.bh / 8));
    });
    pass.end();
    slots.forEach((s, l) => encoder.copyBufferToTexture({ buffer, offset: s.offset, bytesPerRow: s.bytesPerRow, rowsPerImage: s.bh }, { texture: out, mipLevel: l }, [s.bw * 4, s.bh * 4]));
    device.queue.submit([encoder.finish()]);
    buffer.destroy();
    return out;
  }

  private pipeline(kind: GpuBlock): GPUComputePipeline {
    let p = this.pipelines.get(kind);
    if (p === undefined) {
      this.module ??= this.device.createShaderModule({ label: 'tex-blocks', code: TEX_BLOCK_SHADER });
      p = this.device.createComputePipeline({ label: `tex ${kind}`, layout: 'auto', compute: { module: this.module, entryPoint: kind } });
      this.pipelines.set(kind, p);
      this.onPipeline?.(`tex ${kind}`);
    }
    return p;
  }
}
