// 写实特效的着色器：投影贴花、特效网格。公共的片段（帧 uniform、阴影、噪声、雾、光照、特效贴图）取自 shaders.ts。
import { FX_COMMON, FX_MAX_CELLS, FX_SCREEN, LIGHTING, MARK_SHADER, SHADOW_BINDINGS, SMOKE_LIGHT } from './shaders';

/** 屏幕上一点（像素坐标）和它的 1/深度 → 世界位置 */
const WORLD_AT = /* wgsl */ `
fn worldAt(fragPos: vec2f, invDepth: f32) -> vec3f {
  let z = 1.0 / invDepth;
  let uv = fragPos * frame.viewport.zw;
  return (frame.invView * vec4f((uv.x * 2.0 - 1.0) * z / frame.proj[0][0], (1.0 - uv.y * 2.0) * z / frame.proj[1][1], -z, 1.0)).xyz;
}
`;

/**
 * 贴花实例的浮点数个数：中心 3 + 投影方向的半深, 横轴 3 + 半宽, 纵轴 3 + 半高, 薄处的底色 3 + 不透明度, 厚处的底色 3 + 湿,
 * 格子（< 0：−1 飞溅 −2 焦痕 −3 裂纹 −4 霜）/ 洇开的阈值 / 起伏 / 粗糙度, 自发光 3 + 边的软硬
 */
export const DECAL_INSTANCE_FLOATS = 28;

/**
 * 投影贴花分两遍。第一遍：每个实例画一个盒子（只画背面：镜头钻进盒子里也在），片元从 G 缓冲反算世界位置，落在盒子外面的丢掉；
 * 只把料叠起来（预乘、新的盖旧的）：底色 + 不透明度、法线的偏移 xz + 粗糙度、自发光。光照留给第二遍 DECAL_LIGHT_SHADER：
 * 一个像素上叠了几十滩血也只算一次光（以前一层算一次，场上灯多、血多的时候这一项能到十几毫秒）。
 */
export const DECAL_SHADER = /* wgsl */ `${FX_COMMON}${SHADOW_BINDINGS}${LIGHTING}${WORLD_AT}
struct VIn {
  @builtin(vertex_index) vertex: u32,
  @location(0) centre: vec4f,
  @location(1) axisU: vec4f,
  @location(2) axisV: vec4f,
  @location(3) color: vec4f,
  @location(4) core: vec4f,
  @location(5) shape: vec4f,
  @location(6) emissive: vec4f,
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) @interpolate(flat) centre: vec4f,
  @location(1) @interpolate(flat) axisU: vec4f,
  @location(2) @interpolate(flat) axisV: vec4f,
  @location(3) @interpolate(flat) color: vec4f,
  @location(4) @interpolate(flat) core: vec4f,
  @location(5) @interpolate(flat) shape: vec4f,
  @location(6) @interpolate(flat) emissive: vec4f,
  @location(7) @interpolate(flat) rect: vec4f,
  @location(8) @interpolate(flat) info: vec4f,
};
@vertex
fn vs(in: VIn) -> VOut {
  // 盒子的六个面、十二个三角形：角的编号按位是 x、y、z
  var idx = array<u32, 36>(0u,2u,1u,1u,2u,3u, 4u,5u,6u,5u,7u,6u, 0u,1u,4u,1u,5u,4u, 2u,6u,3u,3u,6u,7u, 0u,4u,2u,2u,4u,6u, 1u,3u,5u,3u,7u,5u);
  let c = idx[in.vertex];
  let p = vec3f(f32(c & 1u), f32((c >> 1u) & 1u), f32((c >> 2u) & 1u)) * 2.0 - 1.0;
  let n = cross(in.axisV.xyz, in.axisU.xyz);
  let world = in.centre.xyz + in.axisU.xyz * (p.x * in.axisU.w) + n * (p.y * in.centre.w) + in.axisV.xyz * (p.z * in.axisV.w);
  var out: VOut;
  out.clip = frame.viewProj * vec4f(world, 1.0);
  out.centre = in.centre;
  out.axisU = in.axisU;
  out.axisV = in.axisV;
  out.color = in.color;
  out.core = in.core;
  out.shape = in.shape;
  out.emissive = in.emissive;
  out.rect = vec4f(0.0);
  out.info = vec4f(0.0);
  if (in.shape.x > -0.5) {
    let cell = fxCells.cells[u32(clamp(in.shape.x, 0.0, ${FX_MAX_CELLS - 1}.0))];
    out.rect = cell.rect;
    out.info = cell.info;
  }
  return out;
}
/** 厚薄 0..1：贴图的亮度，或者解析形状。uv 0..1，seed 让每一处不一样 */
fn thickness(in: VOut, uv: vec2f, lod: f32, seed: vec2f) -> f32 {
  if (in.shape.x > -0.5) { return fxSample(in.rect, in.info, uv, 0.0, lod); }
  let p = uv * 2.0 - 1.0;
  let r = length(p);
  let edge = 1.0 - smoothstep(0.86, 1.0, r);
  let q = p * 2.3 + seed;
  if (in.shape.x > -1.5) {
    // 飞溅：中间一滩，四周撒着大小不一的点
    let n = fbm2(q);
    let blob = 1.0 - smoothstep(0.0, 0.3, r - 0.2 - 0.45 * (n - 0.25));
    let c = p * 6.5 + seed;
    let i = floor(c);
    let h = detailHash2(i);
    let drop = 1.0 - smoothstep(0.03 + 0.12 * h.y, 0.06 + 0.22 * h.y, length(c - i - 0.3 - 0.4 * h));
    return max(blob, drop * step(r, 0.35 + 0.6 * h.x)) * edge;
  }
  if (in.shape.x > -2.5) {
    // 焦痕：往外化开，边上一缕一缕
    let n = fbm2(q) * 0.7 + fbm2(vec2f(atan2(p.y, p.x) * 3.0, r) + seed) * 0.3;
    return (1.0 - smoothstep(0.15, 0.95, r + (n - 0.5) * 0.7)) * edge;
  }
  if (in.shape.x > -3.5) {
    // 裂纹：碎块的边界，越往外越细
    let w = vec2f(vnoise2(q * 1.7), vnoise2(q * 1.7 + 9.0)) * 0.5;
    let d = detailCells(p * 2.4 + w + seed);
    return (1.0 - smoothstep(0.0, 0.11 * (1.15 - r), d)) * (1.0 - smoothstep(0.55, 0.95, r + (vnoise2(q * 2.0) - 0.5) * 0.4));
  }
  // 霜：几层羽状的脊
  let a = abs(vnoise2(q * 1.6) * 2.0 - 1.0);
  let b = abs(vnoise2(q * 4.7 + 3.0) * 2.0 - 1.0);
  let c2 = detailCells(q * 3.1);
  return saturate((1.0 - a) * 0.5 + (1.0 - b) * 0.35 + c2 * 0.5) * (1.0 - smoothstep(0.35, 0.95, r + (vnoise2(q * 1.3) - 0.5) * 0.7));
}
struct DecalOut {
  @location(0) base: vec4f,
  @location(1) surface: vec4f,
  @location(2) emissive: vec4f,
};
@fragment
fn fs(in: VOut) -> DecalOut {
  let g = textureLoad(gbufTex, vec2i(in.clip.xy), 0);
  if (g.b <= 0.0) { discard; }
  // 角色身上不印（G 缓冲第四路的记号；边缘检测的描边占着这一路时没有）
  if (frame.outline.z < 1.5 && g.a < -0.2) { discard; }
  let pos = worldAt(in.clip.xy, g.b);
  let up = cross(in.axisV.xyz, in.axisU.xyz);
  let d = pos - in.centre.xyz;
  let l = vec3f(dot(d, in.axisU.xyz) / in.axisU.w, dot(d, up) / in.centre.w, dot(d, in.axisV.xyz) / in.axisV.w);
  if (max(abs(l.x), max(abs(l.y), abs(l.z))) >= 1.0) { discard; }
  let n0 = normalize((frame.invView * vec4f(g.xy, sqrt(max(1.0 - dot(g.xy, g.xy), 0.0)), 0.0)).xyz);
  var n = n0;
  // 侧着的面上贴图会拉成一条条：斜过六十度开始淡，立面上没有；盒子的上下沿也收住
  let facing = smoothstep(0.12, 0.45, dot(n, up)) * (1.0 - smoothstep(0.7, 1.0, abs(l.y)));
  let uv = l.xz * 0.5 + 0.5;
  let seed = fract(in.centre.xz * vec2f(0.731, 0.917)) * 40.0;
  let texels = in.rect.w / max(in.info.z, 1.0) * f32(textureDimensions(fxAtlas).y) * frame.lightDir.w / (g.b * 2.0 * in.axisV.w);
  let lod = clamp(log2(max(texels, 1.0)), 0.0, 6.0);
  let raw = thickness(in, uv, lod, seed);
  let m = saturate((raw - in.shape.y) / max(1.0 - in.shape.y, 0.05));
  let a = mix(m, smoothstep(0.02, mix(0.5, 0.12, in.emissive.w), m), in.emissive.w) * in.color.a * facing;
  if (a < 0.004) { discard; }
  // 浓淡当高度：血的边缘鼓起来接得住高光，裂纹是凹的
  if (in.shape.z != 0.0) {
    let e = 0.012;
    let gx = thickness(in, uv + vec2f(e, 0.0), lod, seed) - raw;
    let gy = thickness(in, uv + vec2f(0.0, e), lod, seed) - raw;
    // 厚的液体把底下的小坑填平一些
    n = normalize(mix(n, up, 0.5 * in.core.w * smoothstep(0.1, 0.7, m)));
    n = normalize(n - (in.axisU.xyz * gx + in.axisV.xyz * gy) * (in.shape.z / e * 0.12));
  }
  let base = mix(in.color.rgb, in.core.rgb, smoothstep(0.15, 0.85, m));
  let wet = in.core.w * smoothstep(0.05, 0.4, m);
  let rough = mix(in.shape.w, 0.08, wet);
  var out: DecalOut;
  out.base = vec4f(base * a, a);
  out.surface = vec4f((n.xz - n0.xz) * a, rough * a, a);
  // 自发光另外叠：后来的血盖得住先前的火缝
  out.emissive = vec4f(in.emissive.rgb * (m * m * facing * in.color.a), a);
  return out;
}
`;

/** 投影贴花的第二遍：整屏一个三角形，有料的像素按 PBR 算一次光照（主光带影子、点光、天光、环境），预乘盖在画面上 */
export const DECAL_LIGHT_SHADER = /* wgsl */ `${FX_SCREEN}${SHADOW_BINDINGS}${LIGHTING}${WORLD_AT}
@group(2) @binding(0) var decalBase: texture_2d<f32>;
@group(2) @binding(1) var decalSurface: texture_2d<f32>;
@group(2) @binding(2) var decalEmissive: texture_2d<f32>;
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fs(@builtin(position) clip: vec4f) -> @location(0) vec4f {
  let at = vec2i(clip.xy);
  let layer = textureLoad(decalBase, at, 0);
  let a = layer.a;
  if (a < 0.004) { discard; }
  lightJitter = ign(clip.xy);
  let g = textureLoad(gbufTex, at, 0);
  let pos = worldAt(clip.xy, max(g.b, 1e-5));
  let base = layer.rgb / a;
  let s = textureLoad(decalSurface, at, 0);
  let rough = clamp(s.z / max(s.w, 1e-4), 0.05, 1.0);
  let n0 = normalize((frame.invView * vec4f(g.xy, sqrt(max(1.0 - dot(g.xy, g.xy), 0.0)), 0.0)).xyz);
  let nxz = n0.xz + s.xy / max(s.w, 1e-4);
  let n = normalize(vec3f(nxz.x, select(-1.0, 1.0, n0.y >= 0.0) * sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y));
  let v = normalize(frame.cameraPos.xyz - pos);
  let f0 = vec3f(0.04);
  var c = pbrDirect(n, v, frame.lightDir.xyz, rough, f0, base) * frame.lightColor.rgb * shadowSoft(pos, n, clip.xy);
  if (frame.lightInfo.x > 0.5) { c += pbrPointLights(n, v, pos, rough, f0, base); }
  var hemi = mix(frame.ambientGround.rgb, frame.ambientSky.rgb, n.y * 0.5 + 0.5);
  if (frame.lightInfo.y > 1.5) {
    hemi = mix(hemi, textureSampleLevel(envMap, envSampler, n, frame.lightInfo.y - 2.0).rgb * frame.env.x, frame.lightInfo.z);
  }
  let sk = skylightAt(pos, n);
  hemi = hemi * sk.x + sk.yzw;
  let nv = max(dot(n, v), 1e-4);
  let r4 = rough * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
  let a4 = min(r4.x * r4.x, exp2(-9.28 * nv)) * r4.x + r4.y;
  let ab = vec2f(-1.04, 1.04) * a4 + r4.zw;
  c += base * hemi + (f0 * ab.x + ab.y) * envRadiance(reflect(-v, n), rough) * sk.x;
  let fog = fogAmount(pos);
  c = mix(c, frame.fogColor.rgb, fog);
  return vec4f(c * a + textureLoad(decalEmissive, at, 0).rgb * (1.0 - fog), a);
}
`;

/**
 * 地面标记的后画版：场上有投影贴花时，标记改在贴花之后画（不然血会盖住敌人的预警圈）。那时主遍已经结束，
 * 没有深度缓冲，照 G 缓冲的 1/深度手动比。没有贴花的帧不用它，标记照旧在主遍里画
 */
export const MARK_LATE_SHADER = /* wgsl */ `${MARK_SHADER.replace('@fragment\nfn fs(in: VOut) -> FsOut {', 'fn markFs(in: VOut) -> FsOut {')}
@group(3) @binding(0) var gbufTex: texture_2d<f32>;
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let c = markFs(in).color;
  let g = textureLoad(gbufTex, vec2i(in.clip.xy), 0).b;
  if (g <= 0.0) { return c; }
  let scene = 1.0 / g;
  // 半精度的深度有千分之一左右的台阶，留一点余量
  return c * saturate((scene - 1.0 / in.clip.w) / (scene * 0.002 + 0.01) + 1.5);
}
`;


/**
 * 特效网格（fxmesh.ts）实例的浮点数个数：三根轴（已乘大小）各 3 + 位置的一个分量, 颜色 3 + 不透明度, 芯色 3 + 种子,
 * 菲涅尔指数 / 正对着剩几成 / 侵蚀 / 加色, 铺几遍 2 + 滚到哪 2, 格子（< 0 噪声）/ 软深度 / 相交处提亮 / 受光, 四条边收多宽
 */
export const FX_MESH_INSTANCE_FLOATS = 36;

export const FX_MESH_SHADER = /* wgsl */ `${FX_COMMON}${SHADOW_BINDINGS}${LIGHTING}${SMOKE_LIGHT}
struct VIn {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) ax: vec4f,
  @location(4) ay: vec4f,
  @location(5) az: vec4f,
  @location(6) color: vec4f,
  @location(7) core: vec4f,
  @location(8) look: vec4f,
  @location(9) tile: vec4f,
  @location(10) extra: vec4f,
  @location(11) edge: vec4f,
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) color: vec4f,
  @location(4) @interpolate(flat) core: vec4f,
  @location(5) @interpolate(flat) look: vec4f,
  @location(6) @interpolate(flat) tile: vec4f,
  @location(7) @interpolate(flat) extra: vec4f,
  @location(8) @interpolate(flat) edge: vec4f,
  @location(9) @interpolate(flat) rect: vec4f,
  @location(10) @interpolate(flat) info: vec4f,
};
@vertex
fn vs(in: VIn) -> VOut {
  let p = in.position;
  let world = vec3f(in.ax.w, in.ay.w, in.az.w) + in.ax.xyz * p.x + in.ay.xyz * p.y + in.az.xyz * p.z;
  let n = in.normal;
  var out: VOut;
  out.clip = frame.viewProj * vec4f(world, 1.0);
  out.worldPos = world;
  out.normal = in.ax.xyz * (n.x / max(dot(in.ax.xyz, in.ax.xyz), 1e-8)) + in.ay.xyz * (n.y / max(dot(in.ay.xyz, in.ay.xyz), 1e-8)) + in.az.xyz * (n.z / max(dot(in.az.xyz, in.az.xyz), 1e-8));
  out.uv = in.uv;
  out.color = in.color;
  out.core = in.core;
  out.look = in.look;
  out.tile = in.tile;
  out.extra = in.extra;
  out.edge = in.edge;
  out.rect = vec4f(0.0);
  out.info = vec4f(0.0);
  if (in.extra.x > -0.5) {
    let cell = fxCells.cells[u32(clamp(in.extra.x, 0.0, ${FX_MAX_CELLS - 1}.0))];
    out.rect = cell.rect;
    out.info = cell.info;
  }
  return out;
}
/** 值噪声，x 方向按 period 接上（一圈绕回来没有缝） */
fn ringNoise(p: vec2f, period: f32) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let x0 = i.x - floor(i.x / period) * period;
  let x1 = (i.x + 1.0) - floor((i.x + 1.0) / period) * period;
  return mix(mix(hash21(vec2f(x0, i.y)), hash21(vec2f(x1, i.y)), u.x), mix(hash21(vec2f(x0, i.y + 1.0)), hash21(vec2f(x1, i.y + 1.0)), u.x), u.y);
}
fn pattern(in: VOut, uv: vec2f) -> f32 {
  let st = uv * in.tile.xy + in.tile.zw;
  if (in.extra.x > -0.5) { return fxSample(in.rect, in.info, fract(st), 0.0, 0.0); }
  // 三层噪声，后两层被第一层推歪一点：成缕的，不是一块块的
  let per = max(floor(in.tile.x + 0.5), 1.0);
  let q = st + vec2f(0.0, in.core.w);
  let a = ringNoise(q, per);
  let b = ringNoise(q * 2.0 + vec2f(0.0, a * 1.3 + in.tile.w), per * 2.0);
  let c = ringNoise(q * vec2f(4.0, 4.0) + vec2f(0.0, b * 1.7 + in.tile.w * 2.0), per * 4.0);
  return smoothstep(0.2, 0.82, a * 0.48 + b * 0.33 + c * 0.19);
}
@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let e = in.edge;
  var mask = 1.0;
  if (e.x > 0.0) { mask *= smoothstep(0.0, e.x, in.uv.x); }
  if (e.y > 0.0) { mask *= smoothstep(0.0, e.y, 1.0 - in.uv.x); }
  if (e.z > 0.0) { mask *= smoothstep(0.0, e.z, in.uv.y); }
  if (e.w > 0.0) { mask *= smoothstep(0.0, e.w, 1.0 - in.uv.y); }
  var m = 1.0;
  if (in.tile.x + in.tile.y > 0.0) { m = pattern(in, in.uv); }
  // 侵蚀：从薄处开始没，啃出来的边亮一道
  let er = in.look.z;
  var body = m;
  var rim = 0.0;
  if (er > 0.0) {
    body = m * smoothstep(er - 0.02, er + 0.2, m);
    rim = body * (1.0 - smoothstep(er + 0.08, er + 0.3, m)) * saturate(er * 4.0) * 0.6;
  }
  let v = normalize(frame.cameraPos.xyz - in.worldPos);
  let n = normalize(in.normal);
  var f = 1.0;
  if (in.look.x > 0.0) { f = in.look.y + (1.0 - in.look.y) * pow(1.0 - abs(dot(n, v)), in.look.x); }
  // 指数是负的反过来：正对着最浓、轮廓处化掉——柱面看着是一团有厚度的光，不是一根管子
  else if (in.look.x < 0.0) { f = in.look.y + (1.0 - in.look.y) * pow(abs(dot(n, v)), -in.look.x); }
  let fade = depthFade(in.clip.xy, in.clip.w, max(in.extra.y, 0.01));
  if (in.extra.z > 0.0) {
    let scene = textureLoad(gbufTex, vec2i(in.clip.xy), 0).b;
    if (scene > 0.0) {
      let gap = (1.0 / scene - 1.0 / in.clip.w) / max(in.extra.y, 0.01);
      f += in.extra.z * (1.0 - smoothstep(0.0, 1.6, abs(gap)));
    }
  }
  let a = saturate(saturate(body * f * mask) * in.color.a) * fade * (1.0 - fogAmount(in.worldPos));
  if (a < 0.002) { discard; }
  let hot = saturate(smoothstep(0.4, 1.05, body * f * mask) + rim * mask);
  var rgb = mix(in.color.rgb, in.core.rgb, hot);
  if (in.extra.w > 0.0) {
    let facing = n * select(-1.0, 1.0, dot(n, v) >= 0.0);
    rgb = mix(rgb, rgb * smokeLight(in.worldPos, facing, v, 1.0 - a), in.extra.w);
  }
  return vec4f(rgb * a, a * (1.0 - in.look.w));
}
`;
