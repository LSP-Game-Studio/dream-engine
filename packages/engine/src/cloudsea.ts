// 云海：一层有厚度的云，铺在两个高度之间，从上面看是翻滚的海，从下面看是压着的顶，也能飞进去、穿过去。
// 做法：半分辨率的一遍沿视线走一段段（只走夹在两个高度之间的那一截），每一段取一次三维噪声当密度，朝主光再走几步算自己挡自己的影子；
// 结果（光、透过率）按深度放大叠到合成结果上，在特效之前——剑光、粒子叠在云的上面。
// 缺省关（enabled = false）：关着时贴图、管线都不建。
//
// 云的光照到主光、天光（r.light）；远处融进雾的颜色（r.fog.color），天边的界线由它藏住。

import type { Layouts } from './pipelines';
import { FRAME_STRUCT, SHADOW_BINDINGS } from './shaders';

/** 云海的设置（Renderer.clouds） */
export interface CloudSea {
  enabled: boolean;
  /** 下沿、上沿（世界高度，米） */
  bottom: number;
  top: number;
  /** 盖住多少：0 = 没有云，1 = 铺满，没有缝 */
  coverage: number;
  /** 多浓（每米挡掉几成；0.02 = 五十米就看不透） */
  density: number;
  /** 一团云多大（米） */
  size: number;
  /** 边上被撕碎多少（0 = 光滑的团，1 = 丝丝缕缕） */
  ragged: number;
  /** 往哪飘、多快（世界 x、z，米 / 秒） */
  wind: [number, number];
  /** 云自己的颜色（线性），乘在光上 */
  color: [number, number, number];
  /** 离镜头多远开始融进雾的颜色、多远完全融进去（米） */
  fade: [number, number];
  /** 沿视线最多走几步。24 = 省，48 = 细 */
  steps: number;
  /** 开一片天窗：这一圈（世界 x、z、半径）里云稀下来，amount 0..1 = 稀掉多少（1 = 当中没有云）。山门上空给它，抬头见得到峰顶 */
  clearing: { at: [number, number]; radius: number; amount: number };
  /** 总的不透明度：进洞、进屋时调到 0（0 时这一遍不跑） */
  opacity: number;
}
export const defaultCloudSea = (): CloudSea => ({
  enabled: false,
  bottom: 500,
  top: 620,
  coverage: 0.7,
  density: 0.03,
  size: 420,
  ragged: 0.5,
  wind: [6, 2],
  color: [1, 1, 1],
  fade: [2500, 9000],
  steps: 40,
  clearing: { at: [0, 0], radius: 0, amount: 0 },
  opacity: 1,
});

export const CLOUD_FORMAT: GPUTextureFormat = 'rgba16float';
const FLOATS = 24;
const NOISE_SIZE = 64;

/** 设置 → uniform（wind 已经乘了时间；测试也用它对字段） */
export function packCloudSea(s: Readonly<CloudSea>, time: number, out: Float32Array): Float32Array {
  const top = Math.max(s.top, s.bottom + 1);
  // 偏移绕着噪声的周期转，跑一整天精度也不掉。周期 = 盖度那一层的一遍（size × 16）
  const wrap = Math.max(1, s.size) * 16, m = (v: number): number => ((v % wrap) + wrap) % wrap;
  out.set([s.bottom, top, Math.min(1, Math.max(0, s.coverage)), Math.max(0, s.density)], 0);
  out.set([1 / Math.max(1, s.size), Math.min(1, Math.max(0, s.ragged)), m(s.wind[0] * time), m(s.wind[1] * time)], 4);
  out.set([s.color[0], s.color[1], s.color[2], Math.min(1, Math.max(0, s.opacity))], 8);
  out.set([s.fade[0], Math.max(s.fade[0] + 1, s.fade[1]), Math.max(4, Math.min(96, Math.round(s.steps))), 0], 12);
  out.set([s.clearing.at[0], s.clearing.at[1], 1 / Math.max(1, s.clearing.radius), s.clearing.radius > 0 ? Math.min(1, Math.max(0, s.clearing.amount)) : 0], 16);
  return out;
}

const NOISE_WGSL = /* wgsl */ `
@group(0) @binding(0) var dst: texture_storage_3d<rgba8unorm, write>;
const N = ${NOISE_SIZE};
fn hash3(p: vec3i, per: i32) -> vec3f {
  let q = vec3u(((p % per) + per) % per);
  var h = (q.x * 1597334673u) ^ (q.y * 3812015801u) ^ (q.z * 2798796415u) ^ (u32(per) * 1013904223u);
  h = (h ^ (h >> 15u)) * 2246822519u;
  h = h ^ (h >> 13u);
  let a = h * 3266489917u;
  let b = a * 668265263u + 374761393u;
  let c = b * 2246822519u + 3266489917u;
  return vec3f(f32(a >> 8u), f32((b ^ (b >> 14u)) >> 8u), f32((c ^ (c >> 13u)) >> 8u)) / 16777215.0;
}
/** 一格一个点，到最近的点多远（翻过来：点上是 1） */
fn worley(p: vec3f, per: i32) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  var d = 1.0;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let o = vec3i(x, y, z);
    let v = vec3f(o) + hash3(i + o, per) - f;
    d = min(d, dot(v, v));
  } } }
  return 1.0 - sqrt(d);
}
fn grad(i: vec3i, per: i32, f: vec3f) -> f32 { return dot(normalize(hash3(i, per) * 2.0 - 1.0001), f); }
fn perlin(p: vec3f, per: i32) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let o = vec2i(0, 1);
  let a = mix(mix(grad(i + o.xxx, per, f), grad(i + o.yxx, per, f - vec3f(o.yxx)), u.x), mix(grad(i + o.xyx, per, f - vec3f(o.xyx)), grad(i + o.yyx, per, f - vec3f(o.yyx)), u.x), u.y);
  let b = mix(mix(grad(i + o.xxy, per, f - vec3f(o.xxy)), grad(i + o.yxy, per, f - vec3f(o.yxy)), u.x), mix(grad(i + o.xyy, per, f - vec3f(o.xyy)), grad(i + o.yyy, per, f - vec3f(o.yyy)), u.x), u.y);
  return mix(a, b, u.z);
}
@compute @workgroup_size(4, 4, 4)
fn cs(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + 0.5) / f32(N);
  let pn = 0.5 + 0.5 * (perlin(p * 4.0, 4) * 0.9 + perlin(p * 8.0, 8) * 0.5 + perlin(p * 16.0, 16) * 0.25);
  let w0 = worley(p * 4.0, 4) * 0.625 + worley(p * 8.0, 8) * 0.25 + worley(p * 16.0, 16) * 0.125;
  let w1 = worley(p * 8.0, 8) * 0.6 + worley(p * 16.0, 16) * 0.4;
  let low = 0.5 + 0.5 * (perlin(p * 2.0 + 3.0, 2) * 1.0 + perlin(p * 4.0 + 7.0, 4) * 0.5) * 1.3;
  textureStore(dst, vec3i(id), vec4f(saturate(pn), saturate(w0), saturate(w1), saturate(low)));
}`;

const COMMON = /* wgsl */ `${FRAME_STRUCT}${SHADOW_BINDINGS}
struct Sea {
  slab: vec4f,   // 下沿, 上沿, 盖住多少, 多浓
  shape: vec4f,  // 1 / 一团多大, 撕碎多少, 飘了多远 x、z
  tint: vec4f,   // 颜色, 总的不透明度
  reach: vec4f,  // 融进雾：从多远, 到多远；步数, 未用
  clearing: vec4f, // 天窗：x、z, 1 / 半径, 稀掉多少
  spare: vec4f,
};
@group(1) @binding(0) var<uniform> sea: Sea;
@group(1) @binding(1) var gbufTex: texture_2d<f32>;
@group(1) @binding(2) var noiseTex: texture_3d<f32>;
@group(1) @binding(3) var noiseSampler: sampler;
struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex
fn vs(@builtin(vertex_index) i: u32) -> FsIn {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return FsIn(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}`;

const MARCH_WGSL = /* wgsl */ `${COMMON}
/** 这一点的密度 0..1。detail = 0 时不撕边（走影子、远处用） */
fn cloudAt(p: vec3f, detail: f32) -> f32 {
  let k = sea.shape.x;
  let q = (p + vec3f(sea.shape.z, 0.0, sea.shape.w)) * k;
  let h = (p.y - sea.slab.x) / (sea.slab.y - sea.slab.x);
  if (h <= 0.0 || h >= 1.0) { return 0.0; }
  // 大片的疏密、起伏：几团之内有高有低，云顶不是一个平面
  let broad = textureSampleLevel(noiseTex, noiseSampler, vec3f(q.x, 0.37, q.z) / 16.0, 0.0);
  let mid = textureSampleLevel(noiseTex, noiseSampler, vec3f(q.x, q.y * 1.2, q.z) / 4.0, 0.0);
  let crest = 0.42 + 0.58 * smoothstep(0.3, 0.75, broad.w * 0.6 + mid.x * 0.4);
  // 云底也有高有低，不是一刀切平的
  let floorAt = 0.4 * saturate(1.15 - broad.y * 0.9 - mid.w * 0.55);
  let profile = smoothstep(floorAt, floorAt + 0.2, h) * (1.0 - smoothstep(crest * 0.55, crest, h));
  let body = mid.x * 0.55 + mid.y * 0.45;
  let r = length(p.xz - sea.clearing.xy) * sea.clearing.z;
  let cover = sea.slab.z * (1.0 - sea.clearing.w * (1.0 - smoothstep(0.45, 1.0, r + 0.35 * (broad.w - 0.5))));
  var d = body * profile - (1.0 - cover) * 0.62 * (1.25 - 0.5 * broad.w);
  if (d <= 0.0) { return 0.0; }
  if (detail > 0.0) {
    let e = textureSampleLevel(noiseTex, noiseSampler, q * vec3f(1.3, 1.7, 1.3) + vec3f(0.0, -frame.cameraPos.w * 0.006, 0.0), 0.0);
    d -= (1.0 - e.z) * 0.34 * sea.shape.y * detail * (0.35 + 0.65 * h);
  }
  return saturate(d * 3.2);
}
fn ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }
fn hg(c: f32, g: f32) -> f32 { return (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * c, 1e-3), 1.5) * 0.25; }
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let inv = textureSampleLevel(gbufTex, noiseSampler, in.uv, 0.0).b;
  let ray = (frame.invView * vec4f((in.uv.x * 2.0 - 1.0) / frame.proj[0][0], (1.0 - in.uv.y * 2.0) / frame.proj[1][1], -1.0, 0.0)).xyz;
  let len = length(ray);
  let dir = ray / len;
  let eye = frame.cameraPos.xyz;
  // 夹在两个高度之间的那一截
  var t0 = 0.0;
  var t1 = sea.reach.y;
  if (abs(dir.y) > 1e-4) {
    let a = (sea.slab.x - eye.y) / dir.y;
    let b = (sea.slab.y - eye.y) / dir.y;
    t0 = max(t0, min(a, b));
    t1 = min(t1, max(a, b));
  } else if (eye.y < sea.slab.x || eye.y > sea.slab.y) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  if (inv > 0.0) { t1 = min(t1, len / inv); }
  if (t1 <= t0) { return vec4f(0.0, 0.0, 0.0, 1.0); }

  let L = frame.lightDir.xyz;
  let c = dot(dir, L);
  // 朝着光看，云边一圈亮；背着光也不全黑
  let phase = mix(hg(c, 0.72), hg(c, -0.18), 0.45) * 2.4 + 0.42;
  let thick = sea.slab.y - sea.slab.x;
  let steps = sea.reach.z;
  // 步子越走越大：近处细（飞在云里时），远处粗
  let grow = 1.0 + 3.2 / steps;
  let first = (t1 - t0) * (grow - 1.0) / (pow(grow, steps) - 1.0);
  var stepLen = max(first, min(thick * 0.035, (t1 - t0) / steps));
  var t = t0 + stepLen * ign(in.pos.xy);
  var light = vec3f(0.0);
  var through = 1.0;
  var depthSum = 0.0;
  var weight = 0.0;
  for (var i = 0; i < i32(steps); i++) {
    if (t >= t1 || through < 0.015) { break; }
    let p = eye + dir * t;
    let near = 1.0 - smoothstep(900.0, 3200.0, t);
    let d = cloudAt(p, near);
    if (d > 0.0) {
      let h = saturate((p.y - sea.slab.x) / thick);
      // 朝光走四步，越走越远
      var shade = 0.0;
      var s = thick * 0.09;
      var at = s * 0.6;
      for (var j = 0; j < 4; j++) {
        shade += cloudAt(p + L * at, 0.0) * s;
        s *= 1.7;
        at += s;
      }
      let od = shade * sea.slab.w;
      // 多次散射的近似：一份直直透过来的、一份散开了的
      var sun = exp(-od) * 0.75 + exp(-od * 0.22) * 0.32;
      // 山挡住的地方云也在影子里
      let sp = shadowPick(p, vec3f(0.0), 1);
      if (sp.layer >= 0 && frame.ambientGround.w > 0.5) { sun *= mix(1.0, textureSampleCompareLevel(shadowMap, shadowSampler, sp.uv, sp.layer, sp.depth), 0.8); }
      let edge = 1.0 - exp(-d * 7.0) * 0.45;
      let amb = mix(frame.ambientGround.rgb * 0.8 + frame.ambientSky.rgb * 0.25, frame.ambientSky.rgb * 1.25, 0.25 + 0.75 * h);
      let lit = sea.tint.rgb * (frame.lightColor.rgb * (sun * phase * edge * 0.5) + amb * (0.55 + 0.45 * h));
      let far = smoothstep(sea.reach.x, sea.reach.y, t);
      let col = mix(lit, frame.fogColor.rgb, far * 0.92);
      let keep = exp(-d * sea.slab.w * min(stepLen, t1 - t + stepLen));
      let a = through * (1.0 - keep);
      light += col * a;
      depthSum += t * a;
      weight += a;
      through *= keep;
    }
    t += stepLen;
    stepLen *= grow;
  }
  // 走到头还没融完的，天边补一层
  through = mix(1.0, through, sea.tint.w);
  return vec4f(light * sea.tint.w, through);
}`;

const BLEND_WGSL = /* wgsl */ `${COMMON}
@group(1) @binding(4) var cloudTex: texture_2d<f32>;
/** 半分辨率 → 整幅：周围几个里挑和自己深浅一样的（山的边上不镶一圈白） */
@fragment
fn fs(in: FsIn) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(cloudTex));
  let own = textureSampleLevel(gbufTex, noiseSampler, in.uv, 0.0).b;
  let g = in.uv * size - 0.5;
  let b = floor(g);
  var sum = vec4f(0.0);
  var w = 0.0;
  for (var y = -1; y <= 2; y++) { for (var x = -1; x <= 2; x++) {
    let c = b + vec2f(f32(x), f32(y));
    let uv = (c + 0.5) / size;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { continue; }
    let d = textureSampleLevel(gbufTex, noiseSampler, uv, 0.0).b;
    let f = c - g;
    // 1/深度 差多少（相对）
    let rel = abs(d - own) / max(max(d, own), 1e-5);
    let k = exp(-dot(f, f) * 0.55) / (0.02 + rel);
    sum += textureLoad(cloudTex, vec2i(c), 0) * k;
    w += k;
  } }
  return sum / max(w, 1e-6);
}`;
export const CLOUD_SHADERS = { noise: NOISE_WGSL, march: MARCH_WGSL, blend: BLEND_WGSL };

export class CloudSeaGpu {
  private readonly uniform: GPUBuffer;
  private readonly data = new Float32Array(FLOATS);
  private readonly noise: GPUTexture;
  private readonly sampler: GPUSampler;
  private readonly marchLayout: GPUBindGroupLayout;
  private readonly blendLayout: GPUBindGroupLayout;
  private marchPipe: GPURenderPipeline | null = null;
  private blendPipe: GPURenderPipeline | null = null;
  private texture: GPUTexture | null = null;
  private source: GPUTextureView | null = null;
  private view: GPUTextureView | null = null;
  private marchGroup: GPUBindGroup | null = null;
  private blendGroup: GPUBindGroup | null = null;
  /** 管线编好没有（编好之前不画） */
  readonly ready: Promise<void>;

  constructor(private readonly device: GPUDevice, layouts: Layouts, target: GPUTextureFormat) {
    this.uniform = device.createBuffer({ label: 'clouds', size: FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.noise = device.createTexture({ label: 'cloud-noise', size: [NOISE_SIZE, NOISE_SIZE, NOISE_SIZE], dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    this.sampler = device.createSampler({ label: 'cloud', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat', magFilter: 'linear', minFilter: 'linear' });
    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ];
    this.marchLayout = device.createBindGroupLayout({ label: 'cloud-march', entries });
    this.blendLayout = device.createBindGroupLayout({ label: 'cloud-blend', entries: [...entries, { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } }] });
    const bake = device.createShaderModule({ label: 'cloud-noise', code: NOISE_WGSL });
    const pipe = (label: string, code: string, layout: GPUBindGroupLayout, state: GPUColorTargetState): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({ label, code });
      return device.createRenderPipelineAsync({
        label,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.frameMain, layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [state] },
        primitive: { topology: 'triangle-list' },
      });
    };
    this.ready = Promise.all([
      device.createComputePipelineAsync({ label: 'cloud-noise', layout: 'auto', compute: { module: bake, entryPoint: 'cs' } }).then((p) => {
        const encoder = device.createCommandEncoder({ label: 'cloud-noise' }), pass = encoder.beginComputePass();
        pass.setPipeline(p);
        pass.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: this.noise.createView() }] }));
        const n = NOISE_SIZE / 4;
        pass.dispatchWorkgroups(n, n, n);
        pass.end();
        device.queue.submit([encoder.finish()]);
      }),
      pipe('cloud-march', MARCH_WGSL, this.marchLayout, { format: CLOUD_FORMAT }),
      pipe('cloud-blend', BLEND_WGSL, this.blendLayout, { format: target, blend: { color: { srcFactor: 'one', dstFactor: 'src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }),
    ]).then(([, march, blend]) => {
      this.marchPipe = march;
      this.blendPipe = blend;
    });
  }

  /** 走光线的那一遍。返回 false = 还没编好 */
  march(encoder: GPUCommandEncoder, s: Readonly<CloudSea>, time: number, frameGroup: GPUBindGroup, gbuf: GPUTextureView, width: number, height: number, timestampWrites?: GPURenderPassTimestampWrites): boolean {
    if (!this.marchPipe || !this.blendPipe) return false;
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    if (!this.texture || this.texture.width !== w || this.texture.height !== h || this.source !== gbuf) {
      this.texture?.destroy();
      this.texture = this.device.createTexture({ label: 'clouds', size: [w, h], format: CLOUD_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      this.view = this.texture.createView();
      this.source = gbuf;
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: gbuf },
        { binding: 2, resource: this.noise.createView() },
        { binding: 3, resource: this.sampler },
      ];
      this.marchGroup = this.device.createBindGroup({ label: 'cloud-march', layout: this.marchLayout, entries });
      this.blendGroup = this.device.createBindGroup({ label: 'cloud-blend', layout: this.blendLayout, entries: [...entries, { binding: 4, resource: this.view }] });
    }
    this.device.queue.writeBuffer(this.uniform, 0, packCloudSea(s, time, this.data) as Float32Array<ArrayBuffer>);
    const pass = encoder.beginRenderPass({ label: 'clouds', colorAttachments: [{ view: this.view!, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }], ...(timestampWrites ? { timestampWrites } : {}) });
    pass.setBindGroup(0, frameGroup);
    pass.setBindGroup(1, this.marchGroup!);
    pass.setPipeline(this.marchPipe);
    pass.draw(3);
    pass.end();
    return true;
  }

  /** 在合成遍里叠上去（帧的绑定组已经设好） */
  blend(pass: GPURenderPassEncoder): void {
    pass.setPipeline(this.blendPipe!);
    pass.setBindGroup(1, this.blendGroup!);
    pass.draw(3);
  }

  destroy(): void {
    this.uniform.destroy();
    this.noise.destroy();
    this.texture?.destroy();
  }
}
