// 薄料（材质的 sheer）：纱、绡这种真的半透明的布。
// 画在哪：主遍画完之后单独一遍，深度只读（被身子、头发、山石挡住的照样挡住），画到自己的两张目标上；
//   等合成遍把天、云海、体积光都铺好，再整个盖上去——所以透得见的是最后的画面，不会被后画的天和云抹掉。
// 几层怎么叠：不排序。每层的颜色按"离镜头多近"加权累加（accum），另记一共透过来几成（reveal，一层层相乘）；
//   盖的时候颜色 = 累加 ÷ 权重和，遮住 1 − reveal。乘法和加法都不看先后，转身、布叠来叠去时没有哪一层会忽然没了。
//   颜色差不多的几层看不出和真排序的差别；颜色差得远的，前头那层占大头，但不是全部。
// 边缘：跟着主遍的采样数走，4 采样时两张目标也是 4 采样，解析以后再盖。
// 显存：颜色那张多重采样的借主遍用完的（msaaColor），另要一张 rgba16float、一张 r8unorm（和它的多重采样）。头一次有薄料在画面里才建。
// 没有薄料时：不建目标、不编管线、不多一遍，画面逐像素不变。
import type { Layouts } from './pipelines';
import { HDR_FORMAT } from './settings';
import type { TargetFormats } from './settings';
import type { Targets } from './targets';

/** 记"透过来几成"的那张：一个通道就够 */
export const REVEAL_FORMAT: GPUTextureFormat = 'r8unorm';
/** 颜色累加的那张：要 alpha（权重和），不跟着 compactHdr 换 */
export const ACCUM_FORMAT: GPUTextureFormat = HDR_FORMAT;

/** 这一遍两张目标怎么混：accum 直接加；reveal 乘上 (1 − 遮住几成) */
export const SHEER_TARGETS: GPUColorTargetState[] = [
  { format: ACCUM_FORMAT, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } },
  { format: REVEAL_FORMAT, blend: { color: { srcFactor: 'zero', dstFactor: 'one-minus-src' }, alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' } } },
];

/** 权重：离 anchor（最近的那件薄料的中心）近 x 米时是 2 的几次方。5 厘米差两倍，30 厘米差十几倍，再远收住——半精度的目标装得下 */
export const sheerPower = (x: number): number => (24 * x) / (1 + 3 * Math.abs(x));

/** 一层在这个像素上遮住几成：正对着看遮 a，斜着看（cos = 视线和表面法线夹角的余弦）料子里走的路长，遮得多。grazing 0 = 不管 */
export const sheerCover = (a: number, cos: number, grazing: number): number => 1 - (1 - a) ** (1 + grazing * (1 / Math.max(Math.abs(cos), 0.16) - 1));

/** 主遍的片元里薄料用的几个函数（shaders.ts 的 meshShader 拼进去）。和上面两个纯函数是同一条式子 */
export const SHEER_FNS = /* wgsl */ `
fn sheerWeight(z: f32) -> f32 {
  let x = frame.wet.z - z;
  return exp2(24.0 * x / (1.0 + 3.0 * abs(x)));
}
fn sheerCover(a: f32, c: f32) -> f32 {
  return 1.0 - pow(1.0 - saturate(a), 1.0 + material.params9.x * (1.0 / max(abs(c), 0.16) - 1.0));
}
// 灯在布的背后：散着透过来的那一份。登记了投影的灯查影子（身子挡在当中的地方不透），没登记的不查
fn sheerLamps(n: vec3f, worldPos: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  let cell = lightCell(worldPos);
  for (var j = 0u; j < cell.y; j++) {
    let l = pointLightData[lightGridData[cell.x + j]];
    let d = l.posRadius.xyz - worldPos;
    let d2 = dot(d, d);
    let k = saturate(1.0 - d2 / (l.posRadius.w * l.posRadius.w));
    let back = saturate(-dot(n, d) * inverseSqrt(max(d2, 1e-6)));
    if (k <= 0.0 || back <= 0.0) { continue; }
    let vis = select(1.0, pointShadow(l.color.w, d, -n), l.color.w > 0.5);
    sum += l.color.rgb * (vis * back * k * k * select(lampFocus(l.color.w, 1.0 - k), 1.0, l.color.w < -0.5));
  }
  return sum;
}
`;

/**
 * 阴影遍：隔着点投。2 × 2 的格子里留几个（params9.z，四分之一一档），一半就是棋盘格——受影面的软影一糊就匀了；
 * 格子再大（4 × 4 能分十六档）糊不掉，地上、衣裳上看得出一片网眼
 */
export const SHEER_SHADOW = /* wgsl */ `{
    let q = vec2u(in.clip.xy) & vec2u(1u);
    if ((f32((q.x ^ q.y) * 2u + q.y) + 0.5) * 0.25 >= material.params9.z) { discard; }
  }`;

/** 盖上去：混合是 颜色 × 1 + 底 × alpha，alpha = 透过来几成 */
export const SHEER_BLEND_SHADER = /* wgsl */ `
@group(1) @binding(0) var accumTex: texture_2d<f32>;
@group(1) @binding(1) var revealTex: texture_2d<f32>;
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let at = vec2i(pos.xy);
  let through = textureLoad(revealTex, at, 0).r;
  if (through >= 0.999) { discard; }
  let sum = textureLoad(accumTex, at, 0);
  return vec4f(sum.rgb / max(sum.a, 1e-6) * (1.0 - through), through);
}
`;

export interface SheerLayer {
  color: GPURenderPassColorAttachment[];
  /** 盖上去那一步读的两张 */
  group: GPUBindGroup;
}

/** 这一遍的目标：没有就建，跟着这一套渲染目标一起销毁 */
export function sheerLayer(device: GPUDevice, layouts: Layouts, t: Targets, formats: TargetFormats): SheerLayer {
  if (t.sheer !== null) return t.sheer;
  const make = (label: string, format: GPUTextureFormat, sampleCount: number): GPUTextureView => {
    const tex = device.createTexture({ label, size: [t.width, t.height], format, sampleCount, usage: GPUTextureUsage.RENDER_ATTACHMENT | (sampleCount > 1 ? 0 : GPUTextureUsage.TEXTURE_BINDING) });
    t.textures.push(tex);
    return tex.createView();
  };
  const multi = formats.samples > 1;
  const accum = make('sheer-accum', ACCUM_FORMAT, 1), reveal = make('sheer-reveal', REVEAL_FORMAT, 1);
  const attach = (view: GPUTextureView, resolveTarget: GPUTextureView, one: number): GPURenderPassColorAttachment =>
    ({ view, ...(multi ? { resolveTarget } : {}), clearValue: [one, one, one, one], loadOp: 'clear', storeOp: multi ? 'discard' : 'store' });
  return (t.sheer = {
    color: [
      // 主遍的多重采样颜色解析完就不要了，格式一样就借来用
      attach(!multi ? accum : formats.color === ACCUM_FORMAT ? t.msaaColor : make('sheer-accum-msaa', ACCUM_FORMAT, formats.samples), accum, 0),
      attach(!multi ? reveal : make('sheer-reveal-msaa', REVEAL_FORMAT, formats.samples), reveal, 1),
    ],
    group: device.createBindGroup({ label: 'sheer', layout: layouts.distort, entries: [{ binding: 0, resource: accum }, { binding: 1, resource: reveal }] }),
  });
}
