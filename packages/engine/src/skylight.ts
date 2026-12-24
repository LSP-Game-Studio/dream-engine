// 天光（renderer.skylight）：每个地方看得到多少天、旁边的地面晒没晒着，算成镜头周围的一块三维贴图，环境光照着它变。
// 屋檐底下、巷子里、城门洞里自然暗下来，开阔处亮；太阳晒着的地面把光反到旁边的墙根和人身上。
//
// 从那张天空遮挡图（正上方往下看的深度图，renderer.ts 的 sky-shelter）推：每一格只知道最高的那个面，所以
//   · 头顶没东西：四周八个方向各找最高的遮挡，往上都是天；
//   · 头顶有东西（屋檐、树冠、门洞）：沿每个方向走到遮盖的边，边外面、远处遮挡以上的那一截是看得到的天；走不出去的方向当是墙。
// 会动的东西不在那张图里。图每重画一次（镜头挪开几米）重算一次，三遍计算着色器，几十万个点。
import { FRAME } from './shaders';
import type { Vec3 } from '@dream/format';

export interface SkylightSettings {
  /** 0 = 不算（缺省，环境光处处一样）；1 = 全按算出来的 */
  strength: number;
  /** 一点天都看不到的地方还留几成环境光（墙和家具之间来回反射的那些）。缺省 0.24 */
  floor: number;
  /** 晒着的地面反出来的光：地面的反照率（线性）。缺省浅土色 */
  bounce: Vec3;
  /** 算镜头周围多远（米）。缺省 60；和 weather.shelter 取大的 */
  range: number;
  /**
   * 网格顶点里烘的遮蔽（uvAo 的第三个数）和天光重不重：0（缺省）= 两样相乘；1 = 取暗的那个。
   * 顶点遮蔽是"往外探几米到几十米看开不开阔"的（@dream/volume 的地形）时，它和天光量的是同一件事，相乘等于暗两遍，给 1；
   * 只画了衣褶、器物的缝的，两样不是一回事，留 0
   */
  overlap: number;
  /** 立着的面收到几成天光：1（缺省）= 照半球色；阴天头顶的云比天边亮得多，0.45–0.6 更像（踏面亮、立面沉）。人（蒙皮的）不受影响 */
  side: number;
  /** 朝敞的那边再偏多少（缺省 0）：0.5–1 时背着敞处的面明显暗，一面崖、一面谷的地方看得出光从哪边来 */
  lean: number;
  /** 环境反射按反射的方向看不看得到天来压（缺省 0 = 不管，1 = 全按）：湿石头朝着天的那边亮，朝着崖的那边黑 */
  mirror: number;
}
export const defaultSkylight = (): SkylightSettings => ({ strength: 0, floor: 0.24, bounce: [0.36, 0.3, 0.22], range: 60, overlap: 0, side: 1, lean: 0, mirror: 0 });

const FLAT = 256;
export const SKYLIGHT_SIZE: readonly [number, number, number] = [96, 32, 96];
/** 每层多高（米）；最底下一层在镜头下面多少 */
const LAYER = 1;
const BELOW = 11;
const UNIFORM_FLOATS = 28;

const COMMON = /* wgsl */ `
struct Sky { mat: mat4x4f, origin: vec4f, size: vec4f, sun: vec4f };
@group(0) @binding(0) var<uniform> sky: Sky;
`;
/** 第一遍：俯视深度图 → 每格最高的面有多高（四个样去掉最高的一个再平均：旗杆、绳子不算遮挡） */
const HEIGHT = /* wgsl */ `${COMMON}
@group(0) @binding(1) var depth: texture_depth_2d_array;
@group(0) @binding(2) var out: texture_storage_2d<r32float, write>;
fn top(xz: vec2f) -> f32 {
  let p = sky.mat * vec4f(xz.x, 0.0, xz.y, 1.0);
  let dim = vec2f(textureDimensions(depth));
  let d = textureLoad(depth, vec2i(clamp(p.xy * dim, vec2f(0.0), dim - 1.0)), i32(sky.size.w), 0);
  return (d - p.z) / sky.mat[1][2];
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let cell = sky.size.x / ${FLAT}.0;
  let xz = sky.origin.xz + (vec2f(id.xy) + 0.5) * cell;
  let e = cell * 0.27;
  let a = top(xz + vec2f(e, e * 0.6));
  let b = top(xz + vec2f(-e * 0.6, e));
  let c = top(xz + vec2f(-e, -e * 0.6));
  let d = top(xz + vec2f(e * 0.6, -e));
  textureStore(out, id.xy, vec4f((a + b + c + d - max(max(a, b), max(c, d))) / 3.0, 0.0, 0.0, 0.0));
}`;
/** 第二遍：每格那个面晒不晒得到太阳（沿着太阳的方向走一段，看有没有更高的挡着） */
const LIT = /* wgsl */ `${COMMON}
@group(0) @binding(1) var height: texture_2d<f32>;
@group(0) @binding(2) var out: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let cell = sky.size.x / ${FLAT}.0;
  let y = textureLoad(height, id.xy, 0).r;
  var lit = 1.0;
  var t = cell * 1.6;
  for (var i = 0; i < 22 && sky.sun.w > 0.0; i++) {
    let q = vec2i(vec2f(id.xy) + 0.5 + sky.sun.xz * t / cell);
    if (any(q < vec2i(0)) || any(q >= vec2i(${FLAT}))) { break; }
    if (textureLoad(height, q, 0).r > y + sky.sun.y * t + 0.25) { lit = 0.0; break; }
    t *= 1.24;
  }
  textureStore(out, id.xy, vec4f(lit, 0.0, 0.0, 0.0));
}`;
/** 第三遍：每个点看得到多少天（余弦加权）、旁边的地晒着几成、哪一边敞 */
const PROBE = /* wgsl */ `${COMMON}
@group(0) @binding(1) var height: texture_2d<f32>;
@group(0) @binding(2) var lit: texture_2d<f32>;
@group(0) @binding(3) var out: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = sky.origin.xyz + (vec3f(id) + 0.5) * vec3f(sky.size.x / ${SKYLIGHT_SIZE[0]}.0, ${LAYER}.0, sky.size.x / ${SKYLIGHT_SIZE[2]}.0);
  let cell = sky.size.x / ${FLAT}.0;
  let at = (p.xz - sky.origin.xz) / cell;
  let here = textureLoad(height, clamp(vec2i(at), vec2i(0), vec2i(${FLAT - 1})), 0).r;
  let covered = here > p.y + 0.4;
  var vis = 0.0;
  var bounce = 0.0;
  var weight = 0.0;
  var bent = vec2f(0.0);
  for (var k = 0; k < 12; k++) {
    let a = (f32(k) + 0.37) * 0.5235988;
    let dir = vec2f(cos(a), sin(a));
    var out0 = !covered;
    var roof = here;
    var lo = 0.0;
    var hi = select(0.0, 1.0, out0);
    var s = 0.7;
    for (var i = 0; i < 11; i++) {
      let q = vec2i(at + dir * s / cell);
      if (any(q < vec2i(0)) || any(q >= vec2i(${FLAT}))) { break; }
      let h = textureLoad(height, q, 0).r;
      let w = exp(-s * 0.16);
      weight += w;
      if (!out0) {
        if (h > p.y + 0.4) { roof = h; s *= 1.5; continue; }
        out0 = true;
        let up = max(roof - 0.35 - p.y, 0.0);
        hi = up / sqrt(up * up + s * s);
      }
      let rise = h - p.y;
      if (rise > 0.0) { lo = max(lo, rise / sqrt(rise * rise + s * s)); }
      // 看得见的地面：不比这个点高多少的。晒着就往这边反光
      if (rise < 1.0 && lo < 0.5) { bounce += w * textureLoad(lit, q, 0).r; }
      s *= 1.5;
    }
    let open = max(hi * hi - lo * lo, 0.0);
    vis += open;
    bent += dir * open;
  }
  textureStore(out, id, vec4f(vis / 12.0, bounce / max(weight, 1e-3), bent / 12.0));
}`;

/** 一块天光：贴图、三条计算管线、它的 uniform。开了才建 */
export class Skylight {
  readonly view: GPUTextureView;
  /** 这块贴图盖住哪里：原点（最小角）和边长 */
  readonly origin: Vec3 = [0, 0, 0];
  size = 0;
  private readonly texture: GPUTexture;
  private readonly flat: [GPUTexture, GPUTexture];
  private readonly uniform: GPUBuffer;
  private readonly pipes: GPUComputePipeline[];
  private readonly groups: (GPUBindGroup | null)[] = [null, null, null];
  private depthView: GPUTextureView | null = null;
  private readonly data = new Float32Array(UNIFORM_FLOATS);

  constructor(private readonly device: GPUDevice) {
    this.texture = device.createTexture({ label: 'skylight', size: [...SKYLIGHT_SIZE], dimension: '3d', format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    this.view = this.texture.createView({ dimension: '3d' });
    const flat = (label: string): GPUTexture => device.createTexture({ label, size: [FLAT, FLAT], format: 'r32float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    this.flat = [flat('skylight-height'), flat('skylight-lit')];
    this.uniform = device.createBuffer({ label: 'skylight', size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pipes = [HEIGHT, LIT, PROBE].map((code, i) => device.createComputePipeline({ label: `skylight-${i}`, layout: 'auto', compute: { module: device.createShaderModule({ label: `skylight-${i}`, code }), entryPoint: 'main' } }));
  }

  /**
   * 照刚画好的天空遮挡图重算。depth 是整个阴影图数组的视图，layer 是第几层，mat 是那张图的"世界 → (u, v, 深度)"；
   * sun 是指向太阳的单位向量（贴着地平线以下就当没有太阳）
   */
  update(encoder: GPUCommandEncoder, depth: GPUTextureView, layer: number, mat: Float32Array, camera: ArrayLike<number>, range: number, sun: Vec3): void {
    const size = range * 2;
    const step = size / SKYLIGHT_SIZE[0];
    // 对齐到格子：镜头挪了之后同一个地方还是同一个点算出来的，不闪
    this.origin[0] = Math.round((camera[0]! - range) / step) * step;
    this.origin[1] = Math.round(camera[1]! / LAYER) * LAYER - BELOW;
    this.origin[2] = Math.round((camera[2]! - range) / step) * step;
    this.size = size;
    const d = this.data;
    d.set(mat, 0);
    d.set([...this.origin, 0, size, SKYLIGHT_SIZE[1] * LAYER, 0, layer, sun[0], sun[1], sun[2], sun[1] > 0.02 ? 1 : 0], 16);
    this.device.queue.writeBuffer(this.uniform, 0, d);
    if (this.depthView !== depth) {
      this.depthView = depth;
      const make = (i: number, views: GPUTextureView[]): GPUBindGroup => this.device.createBindGroup({
        label: `skylight-${i}`,
        layout: this.pipes[i]!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniform } }, ...views.map((v, k) => ({ binding: k + 1, resource: v }))],
      });
      const [h, l] = [this.flat[0].createView(), this.flat[1].createView()];
      this.groups[0] = make(0, [depth, h]);
      this.groups[1] = make(1, [h, l]);
      this.groups[2] = make(2, [h, l, this.view]);
    }
    const pass = encoder.beginComputePass({ label: 'skylight' });
    for (let i = 0; i < 3; i++) {
      pass.setPipeline(this.pipes[i]!);
      pass.setBindGroup(0, this.groups[i]!);
      if (i < 2) pass.dispatchWorkgroups(FLAT / 8, FLAT / 8);
      else pass.dispatchWorkgroups(SKYLIGHT_SIZE[0] / 4, SKYLIGHT_SIZE[1] / 4, SKYLIGHT_SIZE[2] / 4);
    }
    pass.end();
  }

  /** 写进帧 uniform：盖住哪里、几成、反光的颜色 */
  write(f: Float32Array, s: SkylightSettings): void {
    f.set([this.origin[0], this.origin[1], this.origin[2], this.size], FRAME.skylight);
    f.set([SKYLIGHT_SIZE[1] * LAYER, Math.min(1, Math.max(0, s.strength)), Math.min(1, Math.max(0, s.floor)), Math.min(1, Math.max(0, s.overlap))], FRAME.skylight + 4);
    f.set([s.bounce[0], s.bounce[1], s.bounce[2], 0], FRAME.skylight + 8);
    f.set([Math.min(1, Math.max(0, s.side)), Math.max(0, s.lean), Math.min(1, Math.max(0, s.mirror))], FRAME.skyShape);
  }

  destroy(): void {
    this.texture.destroy();
    this.flat[0].destroy();
    this.flat[1].destroy();
    this.uniform.destroy();
  }
}
