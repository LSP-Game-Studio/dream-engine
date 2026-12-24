// 三向投影的石头（pbr3）远看用的那一层：MaterialOptions.far 给了才有。
//
// 一张贴图铺三四十米管近看，隔着几百米一个像素盖住半米到两米，它缩成一片匀的颜色，剩下的只有网格的大块形状——像一张糊掉的贴图。
// 这里另外给一张（最好两张）一铺一两百米的整面崖：几米到几十米的劈面、石缝、台子，底色、法线、遮蔽一起上。
// 远层一直在；近层（原来那几层纹理）按一个像素盖多大一点点加进去，加的是相对平均色的深浅，所以换的时候没有一圈接缝，也不重影。
// 两张按大片的噪声换、各自错开、取样的位置再慢慢地歪一点，不露出一格格重复。
// 石头的颜色也在这儿按像素算（锈、新崩的面、往下挂的黑水、朝上的面和缝里的苔和枯草）：都只看世界坐标、法线和遮蔽，不挑网格粗细。
//
// 编成单独的一种着色器（MeshKind 'pbr3far'）、单独的一套绑定：没给 far 的材质一条指令、一个绑定都不多。只管不蒙皮的网格。
import type { Vec3 } from '@dream/format';
import type { Texture } from './mesh';

/** 一整面崖的三张：底色（sRGB）、法线、遮蔽粗糙金属（都是图片的上方朝天） */
export interface FarSheet {
  texture: Texture;
  normalTexture: Texture;
  ormTexture: Texture;
  /** 一铺多少米 */
  metres: number;
}
/** 颜色是乘在石头上的倍数（线性），后头那个是量 0..1 */
export interface FarSurface extends FarSheet {
  /** 第二张：另一种岩性。不给就用第一张 */
  second?: FarSheet;
  /** 第二张占几成（缺省 0.3）、一片多大（米，缺省 260） */
  share?: number;
  patch?: number;
  /** 一个像素盖住多少米时近层开始淡、淡完（缺省 0.03、0.2） */
  blend?: readonly [number, number];
  /** 凑近了远层还留几成（缺省 0.6）：还看得出这面崖的大缝 */
  keep?: number;
  /** 底色的反差（缺省 1.2）、法线的强度（缺省 1.3）、缝里压暗多少（0..1，缺省 0.75） */
  contrast?: number;
  normalStrength?: number;
  cavity?: number;
  /** 同一张再放大三四倍的那一份凹凸：十几到几十米的大劈面（缺省 0.8；0 = 不取） */
  broad?: number;
  /** 凹凸里上下起伏的那一半留几成（缺省 1）：太阳高的时候崖面是擦着照的，朝上朝下歪一点明暗就差一倍，一面崖全是横着的黑白斑；竖着劈开的石头该收一些 */
  grain?: number;
  /** 网格烘的遮蔽（柱子之间的沟、檐底下）把底色压暗几成（0..1，缺省 0.5） */
  groove?: number;
  /**
   * 迎风的一边 [x, z, 几成]（缺省不上）：朝这边的面风吹日晒、发白，背着的面常年潮、长黑色的地衣。
   * 太阳在头顶、阴天的时候，看得出一根柱子有几个面全靠它
   */
  bleach?: readonly [number, number, number];
  /** 取样的位置歪多少米（缺省 14） */
  warp?: number;
  /** 新崩的浅面：[r, g, b, 量] */
  pale?: readonly [number, number, number, number];
  /** 铁锈的赭色 */
  rust?: readonly [number, number, number, number];
  /** 往下挂的黑水渍 */
  stain?: readonly [number, number, number, number];
  /** 苔、枯草：这两样是颜色本身（线性），不是倍数 */
  moss?: readonly [number, number, number, number];
  straw?: Vec3;
}

/** 参数块占几个数 */
export const FAR_FLOATS = 36;
/** 参数排进 uniform（纯函数） */
export function packFar(o: Omit<FarSurface, keyof FarSheet> & { metres: number }): Float32Array<ArrayBuffer> {
  const d = new Float32Array(FAR_FLOATS), [b0, b1] = o.blend ?? [0.03, 0.2];
  d.set([1 / o.metres, 1 / (o.second?.metres ?? o.metres), o.warp ?? 14, 1 / (o.patch ?? 260)], 0);
  d.set([b0, Math.max(b1, b0 * 1.01), o.normalStrength ?? 1.3, Math.min(1, Math.max(0, o.cavity ?? 0.75))], 4);
  d.set([o.second ? Math.min(1, Math.max(0, o.share ?? 0.3)) : 0, o.contrast ?? 1.2, o.keep ?? 0.6, o.broad ?? 0.8], 8);
  d.set(o.pale ?? [1, 1, 1, 0], 12);
  d.set(o.rust ?? [1, 1, 1, 0], 16);
  d.set(o.stain ?? [1, 1, 1, 0], 20);
  d.set(o.moss ?? [0.03, 0.04, 0.012, 0], 24);
  d.set(o.straw ?? [0.12, 0.1, 0.045], 28);
  d[31] = o.grain ?? 1;
  const [bx, bz, much] = o.bleach ?? [1, 0, 0], l = Math.hypot(bx, bz) || 1;
  d.set([bx / l, bz / l, Math.min(1, Math.max(0, much)), Math.min(1, Math.max(0, o.groove ?? 0.5))], 32);
  return d;
}

/** 第 1 组里接在材质那几样后头的（0–4 同 pbr3） */
export const FAR_STRUCT = /* wgsl */ `
struct Far {
  scale: vec4f,   // 两张各每米几遍, 取样歪多少米, 岩性每米几片
  blend: vec4f,   // 近层从一个像素几米开始淡、几米淡完, 法线强度, 缝里压暗多少
  look: vec4f,    // 第二张占几成, 底色反差, 凑近了还留几成, 大劈面的强度
  pale: vec4f,
  rust: vec4f,
  stain: vec4f,
  moss: vec4f,
  straw: vec4f,   // 颜色, 上下起伏留几成
  lie: vec4f,     // 迎风的一边（x、z）、几成, 沟里压暗几成
};
@group(1) @binding(5) var farBaseA: texture_2d<f32>;
@group(1) @binding(6) var farNormalA: texture_2d<f32>;
@group(1) @binding(7) var farOrmA: texture_2d<f32>;
@group(1) @binding(8) var farBaseB: texture_2d<f32>;
@group(1) @binding(9) var farNormalB: texture_2d<f32>;
@group(1) @binding(10) var farOrmB: texture_2d<f32>;
@group(1) @binding(11) var<uniform> far: Far;

/** 一个方向上取出来的：底色相对平均色的倍数, 表面往横、往上歪多少, 遮蔽和粗糙度 */
struct FarTap { tone: vec3f, slope: vec2f, orm: vec2f, crack: f32 };
/** p = 横着、往上（米）；贴图的上方朝天，所以 v 取反，法线的绿也跟着反 */
fn farSheet(second: bool, p: vec2f, dx: vec2f, dy: vec2f) -> FarTap {
  let f = vec2f(1.0, -1.0);
  var t: FarTap;
  if (second) {
    let uv = p * f * far.scale.y + vec2f(0.37, 0.61);
    let gx = dx * f * far.scale.y;
    let gy = dy * f * far.scale.y;
    // 横着的层理黑缝多，压淡三成，不抢竖着的劈面
    t.tone = mix(vec3f(1.0), textureSampleGrad(farBaseB, baseSampler, uv, gx, gy).rgb / max(textureSampleLevel(farBaseB, baseSampler, vec2f(0.5), 16.0).rgb, vec3f(0.02)), 0.7);
    t.slope = (textureSampleGrad(farNormalB, baseSampler, uv, gx, gy).xy * 2.0 - 1.0) * f;
    t.orm = textureSampleGrad(farOrmB, baseSampler, uv, gx, gy).rg;
    t.orm.x = mix(1.0, t.orm.x, 0.8);
    return t;
  }
  let uv = p * f * far.scale.x;
  let gx = dx * f * far.scale.x;
  let gy = dy * f * far.scale.x;
  t.tone = textureSampleGrad(farBaseA, baseSampler, uv, gx, gy).rgb / max(textureSampleLevel(farBaseA, baseSampler, vec2f(0.5), 16.0).rgb, vec3f(0.02));
  t.slope = (textureSampleGrad(farNormalA, baseSampler, uv, gx, gy).xy * 2.0 - 1.0) * f;
  t.orm = textureSampleGrad(farOrmA, baseSampler, uv, gx, gy).rg;
  return t;
}
/** calm = 离得太远、一铺里的石缝只剩一两个像素宽时把它压淡几成，让给大劈面：不然远山是一排排匀匀的条绒 */
fn farPlane(b: f32, p: vec2f, dx: vec2f, dy: vec2f, calm: f32) -> FarTap {
  var t: FarTap;
  if (b < 0.999) { t = farSheet(false, p, dx, dy); }
  if (b > 0.001) {
    let u = farSheet(true, p, dx, dy);
    if (b >= 0.999) { t = u; } else {
      t.tone = mix(t.tone, u.tone, b);
      t.slope = mix(t.slope, u.slope, b);
      t.orm = mix(t.orm, u.orm, b);
    }
  }
  t.tone = mix(t.tone, vec3f(1.0), calm);
  t.slope *= 1.0 - calm;
  t.orm.x = mix(t.orm.x, 0.9, calm);
  // 放大三倍多的那一份：一整根柱子、一整块面自己的深浅和朝向。只取糊过的几级——原样放大，砂粒大的坑变成几米一个的疙瘩，像化了的蜡
  if (far.look.w > 0.0) {
    let f = vec2f(1.0, -1.0);
    let k = far.scale.x * 0.29;
    let uv = p * f * k + vec2f(0.18, 0.43);
    let lod = max(3.2, log2(max(max(length(dx), length(dy)) * k * f32(textureDimensions(farNormalA).x), 1.0)) + 0.8);
    let much = min(far.look.w, 1.0);
    t.slope += (textureSampleLevel(farNormalA, baseSampler, uv, lod).xy * 2.0 - 1.0) * f * far.look.w;
    t.tone *= mix(vec3f(1.0), textureSampleLevel(farBaseA, baseSampler, uv, lod - 1.0).rgb / max(textureSampleLevel(farBaseA, baseSampler, vec2f(0.5), 16.0).rgb, vec3f(0.02)), 0.8 * much);
    t.orm.x *= mix(1.0, textureSampleLevel(farOrmA, baseSampler, uv, lod - 1.0).r, 0.85 * much);
  }
  return t;
}
/** 近层在一个方向上：原来的三层纹理（worldScale、detailScale、nearScale），深浅都按相对平均色的倍数乘起来 */
fn nearPlane(p: vec2f, dx: vec2f, dy: vec2f, close: f32) -> FarTap {
  let ts = material.params3.y;
  let ns = material.params3.x;
  let avg = max(textureSampleLevel(baseTex, baseSampler, vec2f(0.5), 16.0).rgb, vec3f(0.02));
  var t: FarTap;
  t.tone = textureSampleGrad(baseTex, baseSampler, p * ts, dx * ts, dy * ts).rgb / avg;
  t.slope = (textureSampleGrad(normalTex, baseSampler, p * ts, dx * ts, dy * ts).xy * 2.0 - 1.0) * ns * (1.0 - 0.72 * close);
  t.orm = textureSampleGrad(ormTex, baseSampler, p * ts, dx * ts, dy * ts).rg;
  t.crack = t.orm.x;   // 压暗只认最粗的那一层：细的两层跟着压，近看是一片黑白麻点
  if (material.params5.z > 0.0) {
    let ms = ts * material.params5.z;
    let mac = textureSampleGrad(baseTex, baseSampler, p * ms, dx * ms, dy * ms).rgb / avg;
    t.tone *= mix(vec3f(1.0), clamp(mac, vec3f(0.35), vec3f(2.2)), min(material.params5.w, 1.0));
    t.slope += (textureSampleGrad(normalTex, baseSampler, p * ms, dx * ms, dy * ms).xy * 2.0 - 1.0) * (material.params5.y * (1.0 + 0.9 * close));
    t.orm.x *= mix(1.0, textureSampleGrad(ormTex, baseSampler, p * ms, dx * ms, dy * ms).r, min(material.params5.y, 1.0));
  }
  return t;
}
/** 贴脸的那一层：十几米以内 */
fn facePlane(p: vec2f, dx: vec2f, dy: vec2f, k: f32) -> FarTap {
  let s = material.params3.y * material.params7.x;
  let avg = max(textureSampleLevel(baseTex, baseSampler, vec2f(0.5), 16.0).rgb, vec3f(0.02));
  var t: FarTap;
  t.tone = mix(vec3f(1.0), clamp(textureSampleGrad(baseTex, baseSampler, p * s, dx * s, dy * s).rgb / avg, vec3f(0.3), vec3f(2.4)), k * min(material.params7.y, 1.0));
  t.slope = (textureSampleGrad(normalTex, baseSampler, p * s, dx * s, dy * s).xy * 2.0 - 1.0) * (k * material.params7.y);
  return t;
}
`;

/** 主遍里代替 pbr3 的取样：给出 gn、tex、orm、n、smoothN、hollow，另外留下 foot（一个像素几米）和 cavity（0 = 缝里） */
export const FAR_SAMPLE = /* wgsl */ `let gn = normalize(in.normal);
  let foot = distance(in.worldPos, frame.cameraPos.xyz) * frame.lightDir.w;
  // 近层还有几成：按像素脚印的对数走，远近每翻一倍淡掉一样多
  let nearK = 1.0 - smoothstep(0.0, 1.0, log2(max(foot, 1e-4) / far.blend.x) / log2(far.blend.y / far.blend.x));
  let wdx = dpdx(in.worldPos);
  let wdy = dpdy(in.worldPos);
  // 三个方向的份量收得陡一些、小的那份干脆去掉：竖纹叠着竖纹会糊，也省取样
  var tw = pow(abs(gn), vec3f(5.0));
  tw = tw / (tw.x + tw.y + tw.z);
  tw = max(tw - 0.07, vec3f(0.0));
  tw = tw / (tw.x + tw.y + tw.z);
  let bend = vnoise3d(in.worldPos * 0.0071);
  let at = in.worldPos + (bend.yzw * vec3f(1.0, 0.7, 1.0)) * far.scale.z;
  let lith = vnoise3(in.worldPos * vec3f(1.0, 2.4, 1.0) * far.scale.w + 3.1) * 0.72 + bend.x * 0.28;
  let second = select(0.0, smoothstep(-0.045, 0.045, lith - mix(0.78, 0.22, far.look.x)), far.look.x > 0.0);
  var close = 0.0;
  if (material.params7.x > 0.0) { close = 1.0 - smoothstep(0.12, 0.8, foot * material.params3.y * f32(textureDimensions(baseTex).x)); }
  let faceK = select(0.0, 1.0 - smoothstep(5.0, 16.0, distance(in.worldPos, frame.cameraPos.xyz)), material.params7.x > 0.0);
  var tone = vec3f(0.0);
  var own = vec3f(0.0);
  var skin = vec3f(0.0);
  var farOrm = vec2f(0.0);
  var nearOrm = vec2f(0.0);
  var crack = 0.0;
  var bumped = vec3f(0.0);
  // 凑近了远层的凹凸被放大成一团团软疙瘩：一个纹素盖住好几个像素时再收一截
  // 平的地上露出来的石头不是崖：整面崖的那张图不往上铺
  let lying = smoothstep(0.72, 0.93, gn.y);
  let keep = mix(1.0, far.look.z * smoothstep(0.004, 0.03, foot), nearK) * (1.0 - 0.85 * lying);
  let farBump = far.blend.z * keep;
  let calm = 0.6 * smoothstep(1.0, 4.0, foot);
  for (var axis = 0; axis < 3; axis++) {
    let w = tw[axis];
    if (w <= 0.0) { continue; }
    var pf: vec2f;
    var pn: vec2f;
    var dx: vec2f;
    var dy: vec2f;
    if (axis == 0) { pf = at.zy; pn = in.worldPos.zy; dx = wdx.zy; dy = wdy.zy; }
    else if (axis == 1) { pf = at.xz; pn = in.worldPos.xz; dx = wdx.xz; dy = wdy.xz; }
    else { pf = at.xy + vec2f(71.0, 23.0); pn = in.worldPos.xy; dx = wdx.xy; dy = wdy.xy; }
    let f = farPlane(second, pf, dx, dy, calm);
    tone += f.tone * w;
    farOrm += f.orm * w;
    var slope = f.slope * farBump;
    if (axis != 1) { slope.y *= far.straw.w; }
    if (nearK > 0.0) {
      let q = nearPlane(pn, dx, dy, close);
      own += q.tone * w;
      nearOrm += q.orm * w;
      crack += q.crack * w;
      slope += q.slope * nearK;
    }
    if (faceK > 0.0) {
      let q = facePlane(pn, dx, dy, faceK);
      skin += q.tone * w;
      slope += q.slope;
    }
    // 横的一头沿世界的轴、竖的一头朝上，叠在几何法线上
    if (axis == 0) { bumped += vec3f(0.0, slope.y, slope.x) * w; }
    else if (axis == 1) { bumped += vec3f(slope.x, 0.0, slope.y) * w; }
    else { bumped += vec3f(slope.x, slope.y, 0.0) * w; }
  }
  bumped -= gn * dot(bumped, gn);
  var n = normalize(gn + bumped);
  tone = pow(max(tone, vec3f(0.02)), vec3f(far.look.y));
  // cavity：远层的石缝、台子底下（0 = 最深的缝）
  let cavity = smoothstep(0.38, 0.66, farOrm.x);
  tone *= mix(1.0, 0.16 + 0.84 * cavity, far.blend.w);
  // 近层自己的石缝也一样压暗；它那张贴图的杂色收掉一半，颜色由后头按像素给
  let gap = mix(1.0, 0.25 + 0.75 * smoothstep(0.52, 0.7, crack), far.blend.w);
  own = mix(vec3f(dot(own, vec3f(0.3333))), own, 0.5) * gap;
  // 平躺着的石头没有整面崖那层撑着，自己的裂纹就该清楚些
  own = pow(max(own, vec3f(0.02)), vec3f(1.0 + 0.5 * lying));
  var tex = vec4f(mix(vec3f(1.0), tone, keep) * mix(vec3f(1.0), own, nearK), 1.0);
  if (faceK > 0.0) { tex = vec4f(tex.rgb * skin, 1.0); }
  // 粗糙度：法线随 mip 摊平了，剩下的起伏算进粗糙度里，远处不起亮点
  var orm = vec3f(mix(1.0, farOrm.x, keep) * mix(1.0, nearOrm.x, nearK), mix(max(farOrm.y, 0.94), nearOrm.y, nearK), 0.0);
  var smoothN = gn;
  var hollow = 0.5;`;

/** 石头的颜色：接在底色算完之后。都按世界坐标，尺寸小到一两个像素的那几样自己淡掉 */
export const FAR_COLOR = /* wgsl */ `{
    let wq = in.worldPos;
    let grit = vnoise3(wq * 0.23) - 0.5;
    let sway = vnoise3(wq * vec3f(0.031, 0.019, 0.031) + 5.0);
    let slab = vnoise3(wq * vec3f(0.011, 0.007, 0.011) + 17.0);
    let steep = smoothstep(0.72, 0.4, abs(gn.y));
    let fineK = 1.0 - smoothstep(0.5, 1.6, foot);
    // 成片的深浅
    base *= 0.72 + 0.34 * slab + 0.22 * sway + 0.16 * grit * fineK;
    // 大的凹处（网格烘的遮蔽：柱子之间、檐底下）常年潮、积灰，比凸出来的面深一截
    // 朝下的面（岩檐、浮岛的底）本来就照不到，不再压
    let sunk = (1.0 - smoothstep(0.3, 0.97, in.uvAo.z)) * smoothstep(-0.6, -0.1, gn.y) * far.lie.w;
    base *= mix(vec3f(1.0), vec3f(0.17, 0.215, 0.275), sunk);
    // 平躺着的石头落灰、长地衣，比立着的崖面深
    base *= mix(vec3f(1.0), vec3f(0.58, 0.61, 0.6), lying);
    // 迎风面、背风面
    if (far.lie.z > 0.0) {
      let wind = smoothstep(-0.55, 0.6, dot(gn.xz, far.lie.xy) + 0.5 * (slab - 0.5) + 0.12 * grit * fineK);
      base *= mix(vec3f(1.0), mix(vec3f(0.44, 0.48, 0.53), vec3f(1.13, 1.12, 1.09), wind), far.lie.z * steep);
    }
    // 新崩的面：凸出来的地方，边界跟着贴图的石块走
    let lump = clamp(dot(tone, vec3f(0.333)) - 1.0, -0.6, 0.6);
    let fresh = smoothstep(0.56, 0.68, sway + 0.16 * lump + 0.1 * grit) * cavity * far.pale.a;
    base *= mix(vec3f(1.0), far.pale.rgb, fresh);
    // 赭色：顺着层位一片片的，缝边上重
    let iron = smoothstep(0.5, 0.72, vnoise3(wq * vec3f(0.017, 0.029, 0.017) + 41.0) * 0.8 + 0.2 * sway - 0.14 * lump + 0.12 * grit) * (1.0 - 0.7 * fresh) * far.rust.a;
    base *= mix(vec3f(1.0), far.rust.rgb, iron);
    // 黑水：一簇簇地从台子和缝往下挂，竖着拉长
    if (far.stain.a > 0.0 && steep > 0.0) {
      let run = vnoise3(vec3f(wq.x * 0.16, wq.y * 0.0085, wq.z * 0.16) + 23.0) * 0.6 + mix(0.5, vnoise3(vec3f(wq.x * 0.55, wq.y * 0.021, wq.z * 0.55) + 31.0), fineK) * 0.4;
      let wash = smoothstep(0.5, 0.68, run + 0.16 * (0.6 - slab) + 0.1 * (1.0 - cavity) - 0.16 * lump + 0.1 * grit * fineK) * steep * far.stain.a;
      base *= mix(vec3f(1.0), far.stain.rgb, wash);
      orm.g *= 1.0 - 0.12 * wash;
    }
    // 苔和枯草：朝上的面（贴图里的小台子也算）、缝边上
    if (far.moss.a > 0.0) {
      let ledge = 0.5 * n.y + 0.5 * gn.y;
      // 窄缝里横着的坡两边抵掉了，插出来的法线朝天：再问一次这块三角形自己平不平
      let level = smoothstep(0.42, 0.68, abs(normalize(cross(wdx, wdy)).y));
      let seat = ledge + 0.5 * (vnoise3(wq * 0.093 + 13.0) - 0.5) + 0.34 * grit * fineK + 0.12 * (1.0 - cavity);
      // 一大片平地上露出来的石头是踩秃、风刮秃的（长草的地方有草皮那种料），只留四成
      let grown = smoothstep(0.53, 0.8, seat) * level * far.moss.a * (1.0 - 0.6 * smoothstep(0.86, 0.97, gn.y));
      let dry = smoothstep(0.42, 0.66, vnoise3(wq * vec3f(0.041, 0.06, 0.041) + 29.0) + 0.3 * grit);
      base = mix(base, mix(far.moss.rgb, far.straw.rgb, dry) * (0.65 + 0.7 * clamp(dot(tone, vec3f(0.333)), 0.0, 1.4)), grown);
      orm.g = mix(orm.g, 1.0, grown);
    }
  }`;
