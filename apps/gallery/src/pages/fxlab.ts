// 引擎测试页 · 特效实验台：一块又暗又湿的废墟（坡、台阶、石头、矮墙、火盆、几个蒙皮的人），逐个看特效和光照能力。
// 参数：fx=名字（见下面的 LAB；不给 = smoke）  t=秒（从 0 按 1/60 秒走到这一刻后冻结；不给 = 循环播放）  sun=0..1 主光倍数
//       dist / pitch / yaw / fov（角度制）tx / tz 注视点  off=1 不放特效（对照）  n=数量（压测）  shadows=0..4 投影的点光盏数（缺省 2） sres=每面的边长
// 每一样都写在 LAB 里：start 放一次；step 每个 1/60 秒调一次（持续冒的）；every 循环播放时隔几秒重放一次。
import { Renderer, attachCameraControls, buildEnvMap, createFrameLoop, createGpuContext, normalFromHeight, packOrm, sampleTerrain, skyEnv } from '@dream/engine';
import type { SkinnedInstance, TerrainGrid } from '@dream/engine';
import { MeshBuilder, addBox, addCylinder, addSphere, poseFigure, skinnedFigure } from '@dream/engine/testkit';
import type { Rgba, Vec3 } from '@dream/format';
import { mat4 } from 'wgpu-matrix';
import { fbm, labTextures } from '../fxart';
import { rendererOptions } from '../main';
import type { PageContext } from '../main';

export const title = '引擎 · 特效实验台';

const deg = (v: number): number => (v * Math.PI) / 180;
const WHITE: Rgba = [1, 1, 1, 1];

interface Lab {
  r: Renderer;
  /** 地面高度 */
  ground(x: number, z: number): number;
  figures: SkinnedInstance[][];
  /** 每次放之前按同一个种子重来 */
  rnd(): number;
  params: URLSearchParams;
}
interface Entry {
  every?: number;
  cam?: { dist?: number; pitch?: number; tx?: number; tz?: number; yaw?: number };
  start?(lab: Lab): void;
  step?(lab: Lab, t: number, dt: number): void;
}

/** 一团受光的烟（各条目共用） */
function puff(lab: Lab, at: Vec3, o: { count: number; size: number; end: number; life: number; albedo: number; speed: number; alpha?: number }): void {
  const { r } = lab;
  const a = o.albedo;
  r.particles.burst({
    position: at, count: o.count, radius: o.size * 0.5, speed: [o.speed * 0.3, o.speed], life: [o.life * 0.6, o.life], size: [o.size * 0.7, o.size], sizeEnd: o.end,
    color: [a, a * 0.95, a * 0.88, 0], colorMid: [a, a * 0.95, a * 0.88, o.alpha ?? 0.55], midAt: 0.15, colorEnd: [a * 1.1, a * 1.05, a, 0],
    drag: 2.4, gravity: -0.25, sprite: r.fx.cell('smoke'), flip: 1, lit: 1, soft: 0.8, ease: 3, spin: 0.25,
  });
}

const LAB: Record<string, Entry> = {
  // A 受光粒子：一团尘土里先后亮两盏技能的点光；左边同样的尘土不受光（对照）
  smoke: {
    every: 3.2,
    cam: { dist: 11 },
    start(lab) {
      const { r } = lab;
      puff(lab, [1.4, 0.7, 0.4], { count: 26, size: 0.55, end: 1.5, life: 3, albedo: 0.17, speed: 2.6 });
      r.particles.burst({ position: [-3.2, 0.7, 0.4], count: 26, radius: 0.3, speed: [0.8, 2.6], life: [1.8, 3], size: [0.4, 0.55], sizeEnd: 1.5, color: [0.12, 0.115, 0.105, 0.5], drag: 2.4, gravity: -0.25, sprite: r.fx.cell('smoke'), flip: 1 });
      r.lights.flash({ position: [2.6, 0.9, 0.2], color: [1, 0.45, 0.14], intensity: 9, radius: 6, life: 2.4 });
      r.lights.flash({ position: [0.2, 1.3, 1.4], color: [0.25, 0.5, 1], intensity: 4, radius: 5, life: 3 });
    },
  },
  // 火团烧成黑烟：芯色自己发光、凉下来，外面是受光的烟
  fireball: {
    every: 2.6,
    cam: { dist: 11 },
    start(lab) {
      const { r } = lab;
      const at: Vec3 = [0, 0.8, 0];
      r.particles.burst({ position: at, count: 34, radius: 0.35, speed: [1, 5], life: [0.7, 1.7], size: [0.4, 0.8], sizeEnd: 1.9, color: [0.09, 0.08, 0.075, 0.9], colorMid: [0.1, 0.09, 0.085, 0.6], midAt: 0.35, colorEnd: [0.13, 0.12, 0.11, 0], core: [14, 4.2, 0.9], coreLife: 0.42, drag: 3.4, gravity: -1.1, sprite: r.fx.cell('smoke'), flip: 1, lit: 1, soft: 0.7, ease: 3, spin: 0.5 });
      r.particles.burst({ position: at, count: 90, spread: 2.2, speed: [3, 11], life: [0.4, 1.2], size: [0.012, 0.03], color: [9, 4, 1.2, 1], colorEnd: [3, 0.5, 0.05, 0], gravity: 9, drag: 1.2, additive: 1, shape: 'spark', stretch: 0.03 });
      r.lights.flash({ position: [0, 1.4, 0], color: [1, 0.5, 0.18], intensity: 14, radius: 9, life: 1.1 });
    },
  },
  // 火盆：持续的火舌、火星和被火照亮的烟
  brazier: {
    cam: { dist: 9, tx: -4.2, tz: -1.6 },
    step(lab, t) {
      const { r, rnd } = lab;
      const at: Vec3 = [-4.2, 1.02, -1.6];
      const k = Math.round(t * 60);
      if (k % 3 === 0) r.particles.emit({ position: [at[0] + (rnd() - 0.5) * 0.3, at[1] + 0.25, at[2] + (rnd() - 0.5) * 0.3], velocity: [0, 0.9, 0], life: 0.55 + rnd() * 0.3, size: 0.42, sizeEnd: 0.3, color: [2.6, 0.75, 0.12, 0.8], core: [7, 3.4, 1.1], colorEnd: [1.2, 0.2, 0.02, 0], additive: 1, sprite: r.fx.cell('fire'), flip: 1, soft: 0.1, fadeIn: 0.15 });
      if (k % 7 === 0) r.particles.emit({ position: [at[0], at[1] + 0.9, at[2]], velocity: [0.25 + rnd() * 0.2, 0.9, 0.1], life: 3, size: 0.25, sizeEnd: 1.1, color: [0.16, 0.15, 0.14, 0], colorMid: [0.16, 0.15, 0.14, 0.32], midAt: 0.25, colorEnd: [0.2, 0.19, 0.18, 0], sprite: r.fx.cell('smoke'), flip: 1, lit: 1, soft: 0.5, rotation: rnd() * 6.28, spin: 0.3 });
      if (k % 9 === 0) r.particles.emit({ position: [at[0] + (rnd() - 0.5) * 0.3, at[1] + 0.3, at[2]], velocity: [(rnd() - 0.4) * 0.8, 1.6 + rnd(), (rnd() - 0.5) * 0.6], life: 1.4, size: 0.012, color: [8, 3, 0.7, 1], gravity: -0.4, drag: 0.6, additive: 1, shape: 'spark', stretch: 0.02 });
    },
  },
  // C 投影贴花：血溅在平地、台阶、石头、坡上，人脚下洇开一摊；人身上不印；预警圈画在血的上面
  blood: {
    every: 6,
    start(lab) {
      const { r, rnd, ground } = lab;
      const blood = { color: [0.075, 0.003, 0.002] as Vec3, core: [0.02, 0.001, 0.001] as Vec3, wet: 0.9, dry: 40, hard: 0.85, bump: 0.5 };
      const spots: [number, number, number, number][] = [[-2.4, -0.6, 1.0, 0], [-1.6, 0.2, 0.7, 1], [1.9, 1.5, 0.9, 2], [-0.8, -3.7, 1.1, 0], [0.6, -4.2, 0.9, 1], [6.4, 0.6, 1.3, 2], [7.4, -1.2, 1.1, 0], [1.0, -1.7, 1.2, 2], [-5.2, 1.0, 0.8, 1], [0.2, 0.7, 0.5, 0]];
      for (const [x, z, size, k] of spots) r.decals.add({ ...blood, position: [x, ground(x, z) + (z < -3.4 && Math.abs(x + 0.6) < 2.2 ? 0.4 : 0.1), z], size, depth: 0.9, sprite: r.fx.cell(`blood${k}`), rotation: rnd() * 6.28 });
      for (let i = 0; i < 26; i++) {
        const x = (rnd() - 0.5) * 9, z = (rnd() - 0.4) * 6;
        r.decals.add({ ...blood, position: [x, ground(x, z), z], size: 0.12 + rnd() * 0.3, sprite: r.fx.cell(`blood${i % 3}`), rotation: rnd() * 6.28 });
      }
      r.decals.add({ ...blood, position: [-1.2, ground(-1.2, 1.9), 1.9], size: 1.35, sprite: r.fx.cell('pool'), grow: 2.5, bump: 0.3, wet: 1 });
      // 墙上的一片：投影方向是墙的法线
      r.decals.add({ ...blood, position: [-6.35, 0.75, 1.4], normal: [1, 0, 0], size: 0.7, sprite: r.fx.cell('blood0') });
      r.marks.add({ kind: 'circle', x: 0.6, y: 0.6, radius: 1.5 }, { color: [1.1, 0.12, 0.05], pattern: 'telegraph', opacity: 0.8, fill: 0.5, interior: 0.1, life: 5 } as never);
    },
  },
  // 贴花的几种：上排贴图、下排没有贴图时的解析形状；裂纹带凉下来的火光
  decals: {
    every: 5,
    cam: { dist: 13, tz: 0.4 },
    start(lab) {
      const { r, ground } = lab;
      const put = (x: number, z: number, o: object): void => void r.decals.add({ position: [x, ground(x, z), z], size: 1.1, depth: 0.5, color: [0.1, 0.1, 0.1], ...o });
      const c = (n: string): number => r.fx.cell(n);
      const kinds = [
        ['blood0', 'splat', { color: [0.075, 0.003, 0.002], core: [0.02, 0.001, 0.001], wet: 0.9 }],
        ['scorch', 'scorch', { color: [0.03, 0.027, 0.024], core: [0.008, 0.007, 0.007], hard: 0.1, emissive: [1.1, 0.13, 0.015], emissiveLife: 2 }],
        ['crack', 'crack', { color: [0.02, 0.018, 0.016], core: [0.006, 0.006, 0.006], hard: 0.9, bump: -0.7, emissive: [6, 1.6, 0.25], emissiveLife: 3 }],
        ['frost', 'frost', { color: [0.3, 0.36, 0.42], core: [0.5, 0.58, 0.66], hard: 0.25, wet: 0.55, bump: 0.5 }],
      ] as const;
      kinds.forEach(([sprite, pattern, o], i) => {
        put(-3.6 + i * 2.35, 0.1, { sprite: c(sprite), pattern, ...o });
        put(-3.6 + i * 2.35, 2.5, { pattern, ...o });
      });
    },
  },
  // D 特效网格：前排护体罩、旋风、光柱；后排斩波、吐息、震波；中间一圈受光的尘墙
  fxmesh: {
    every: 2.4,
    cam: { dist: 14 },
    start(lab) {
      const { r, ground, rnd } = lab;
      const at = (x: number, z: number, y = 0): Vec3 => [x, ground(x, z) + y, z];
      r.fxMeshes.add({ mesh: 'hemisphere', position: at(-1.2, 1.9), scale: [1.25, 2.1, 1.25], color: [0.5, 0.26, 0.07], core: [2.6, 1.7, 0.7], fresnel: 2.2, fresnelMin: 0.05, tile: [9, 5], scroll: [0.1, 0.35], contact: 0.9, soft: 0.22, life: 2.2, fadeOut: 0.3 });
      r.fxMeshes.add({ mesh: 'helix', position: at(2.2, 2.2), scale: [1.1, 2.3, 1.1], scaleEnd: [1.7, 2.8, 1.7], spin: -9, color: [0.32, 0.42, 0.5], core: [0.9, 1.15, 1.3], tile: [10, 2], scroll: [1.5, 0], erode: [0.05, 0.7], life: 1.6 });
      r.fxMeshes.add({ mesh: 'cylinder', position: at(4.6, 1.2), scale: [0.55, 3.4, 0.55], color: [0.2, 0.5, 1.2], core: [1.4, 2.4, 4], tile: [7, 1.2], scroll: [0.15, -1.3], fresnel: 0.7, fresnelMin: 0.35, life: 2, contact: 0.8 });
      r.fxMeshes.add({ mesh: 'crescent', position: at(-3.6, 0.4, 0.95), yaw: 0.9, roll: 0.35, scale: [1.4, 1, 1.4], scaleEnd: [2.1, 1, 2.1], velocity: [3.2, 0, 2.4], color: [0.8, 0.9, 1.1], core: [4.5, 5, 6], tile: [4, 5], scroll: [0.6, 1.5], erode: [0, 0.7], life: 0.9 });
      r.fxMeshes.add({ mesh: 'cone', position: at(-0.4, -1.4, 0.9), yaw: 1.3, pitch: Math.PI / 2, scale: [0.95, 2.9, 0.95], color: [2.2, 0.55, 0.08], core: [9, 4, 1.1], tile: [7, 1.4], scroll: [0.1, -2.4], erode: [0.1, 0.55], fresnel: 0.5, fresnelMin: 0.4, life: 1.5 });
      r.fxMeshes.add({ mesh: 'ring', position: at(-2.8, 3.4, 0.12), scale: 0.4, scaleEnd: 2.6, color: [1.2, 0.5, 0.14], core: [5, 2.6, 0.9], tile: [9, 4], scroll: [0, -1.2], erode: [0, 0.75], life: 0.9 });
      // 尘墙：不加色、受光（圆柱往外推开，侵蚀着散掉）
      r.fxMeshes.add({ mesh: 'cylinder', position: at(1.6, -1.2), scale: [0.8, 0.9, 0.8], scaleEnd: [2.4, 1.3, 2.4], color: [0.16, 0.145, 0.125], additive: 0, lit: 1, tile: [12, 1.6], scroll: [0, 0.3], erode: [0, 0.6], soft: 0.5, opacity: 2, life: 1.8, edge: [0, 0, 0.05, 0.85] });
      r.lights.flash({ position: at(1.2, -1.1, 0.7), color: [1, 0.5, 0.18], intensity: 5, radius: 5, life: 2 });
      void rnd;
    },
  },
  // F 碎块：四种材质各崩一堆，着地扬一点尘；左边一堆砸在台阶上
  debris: {
    every: 7,
    start(lab) {
      const { r, ground } = lab;
      const dust = (p: Vec3, v: number): void => {
        if (v > 3) puff(lab, [p[0], p[1] + 0.05, p[2]], { count: 2, size: 0.12, end: 0.45, life: 0.9, albedo: 0.14, speed: 0.6, alpha: 0.35 });
      };
      const kinds = ['stone', 'wood', 'metal', 'bone'] as const;
      kinds.forEach((mesh, i) => {
        const x = -3 + i * 2.1, z = 1.2 - (i % 2) * 1.2;
        r.debris.burst({ mesh, position: [x, ground(x, z) + 0.6, z], count: 16, size: mesh === 'stone' ? [0.1, 0.4] : [0.18, 0.55], speed: [2.5, 7], castShadow: true, onLand: dust });
      });
      r.debris.burst({ mesh: 'stone', position: [-0.6, 1.8, -5], direction: [0, 0.3, 1], spread: 0.5, count: 20, size: [0.1, 0.3], speed: [2, 6], castShadow: true, onLand: dust });
    },
  },
  // 压测：n 块碎块（缺省 512）
  debrisstress: {
    start(lab) {
      const { r } = lab;
      const n = Number(lab.params.get('n') ?? 512);
      for (let i = 0; i < 8; i++) r.debris.burst({ mesh: (['stone', 'wood', 'metal', 'bone'] as const)[i % 4]!, position: [-5 + (i % 4) * 3.3, 1.5, -1 + Math.floor(i / 4) * 3], count: Math.round(n / 8), speed: [2, 8], castShadow: true, rest: 60 });
    },
  },
  // G 每个人自己的颜色：左边烧成灰（橙）、中间冻碎（青）、右边挨了一下毒（绿闪）；没给颜色的走全局
  tint: {
    every: 3,
    cam: { dist: 8, tx: -1 },
    step(lab, t) {
      const [a, b, c] = lab.figures as [SkinnedInstance[], SkinnedInstance[], SkinnedInstance[]];
      for (const f of a) { f.dissolveColor = [6, 1.6, 0.2]; f.dissolve = Math.min(0.95, t / 2.4); }
      for (const f of b) { f.dissolveColor = [0.4, 2.2, 4]; f.dissolve = Math.min(0.95, t / 2.4); }
      for (const f of c) { f.flashColor = [0.25, 1.6, 0.15]; f.flash = Math.max(0, 1 - (t % 0.8) / 0.5); }
    },
  },
  // I 闪电：从人手里打出去的一条常驻的 + 几道一次性的落雷；左边火盆上有热浪（看后面的台阶抖）
  bolt: {
    every: 1.6,
    cam: { dist: 11 },
    start(lab) {
      const { r, ground } = lab;
      r.beams.clear();
      const c: Vec3 = [1.6, 2.4, 6];
      r.beams.bolt([-2.2, 1.3, -0.4], [2.4, 0.9, 1.3], { color: c, width: 0.16, segments: 16, seed: 3 });
      const hit: Vec3 = [3.2, ground(3.2, -0.8), -0.8];
      r.beams.bolt([2.2, 7, -2.2], hit, { color: [3, 4, 9], width: 0.3, segments: 22, branches: 4, amplitude: 0.07, life: 0.5, seed: 8 });
      r.beams.bolt([hit[0] + 0.4, 6, -1.6], hit, { color: c, width: 0.12, segments: 18, branches: 2, life: 0.35, seed: 21 });
      const zig = r.beams.add({ color: [4, 1.2, 0.2], width: 0.14 });
      zig.path([-4.4, 0.4, 2.2, -3.6, 1.1, 2.2, -2.9, 0.3, 2.4, -2.1, 1.0, 2.6, -1.4, 0.4, 2.8]);
      r.lights.flash({ position: [hit[0], 0.8, hit[2]], color: [0.45, 0.6, 1], intensity: 11, radius: 8, life: 0.6 });
      r.lights.flash({ position: [2.4, 1.1, 1.3], color: [0.45, 0.6, 1], intensity: 4, radius: 4, life: 1.6, shadow: false });
    },
  },
  heat: {
    cam: { dist: 9, tx: -3.2, tz: -2.6 },
    start(lab) {
      lab.r.distort.add({ x: -4.2, y: 2.1, z: -1.6, radius: 0.9, height: 1.5, noise: 5, rise: 1.2, strength: 0.14, life: Infinity });
      lab.r.distort.add({ x: -0.6, y: 1.5, z: -4.4, radius: 1.8, height: 1, noise: 7, rise: 1, strength: 0.12, life: Infinity });
    },
    step(lab, t, dt) {
      LAB.brazier!.step!(lab, t, dt);
    },
  },
  // 压测：n 个特效网格（缺省 64）
  meshstress: {
    start(lab) {
      const { r, rnd, ground } = lab;
      const shapes = ['hemisphere', 'cylinder', 'cone', 'helix', 'crescent', 'ring'] as const;
      for (let i = 0; i < Number(lab.params.get('n') ?? 64); i++) {
        const x = (rnd() - 0.5) * 14, z = (rnd() - 0.5) * 10;
        r.fxMeshes.add({ mesh: shapes[i % 6]!, position: [x, ground(x, z) + 0.2, z], scale: 0.7 + rnd() * 0.7, yaw: rnd() * 6, color: [0.15, 0.08, 0.03], core: [0.6, 0.3, 0.1], fresnel: 1, erode: [0.2, 0.2] });
      }
    },
  },
  // 压测：n 个贴花铺满一地（缺省 1024）
  decalstress: {
    start(lab) {
      const { r, rnd, ground } = lab;
      const n = Number(lab.params.get('n') ?? 1024);
      for (let i = 0; i < n; i++) {
        const x = (rnd() - 0.5) * 18, z = (rnd() - 0.5) * 14;
        r.decals.add({ position: [x, ground(x, z), z], size: 0.3 + rnd() * 0.7, sprite: r.fx.cell(`blood${i % 3}`), rotation: rnd() * 6.28, color: [0.075, 0.003, 0.002], core: [0.02, 0.001, 0.001], wet: 0.8 });
      }
    },
  },
};

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx;
  const num = (k: string, d: number): number => (params.get(k) !== null ? Number(params.get(k)) : d);
  const name = params.get('fx') ?? 'smoke';
  const entry = LAB[name];
  if (entry === undefined) throw new Error(`没有这一样：${name}。有：${Object.keys(LAB).join('、')}`);
  const gpu = await createGpuContext(ctx.canvas);
  const r = await Renderer.create(gpu, { ...rendererOptions(params), onError: (m) => { window.__error = m; ctx.setMessage(m); } });
  window.__stats = () => r.stats;
  (window as unknown as { __r?: unknown }).__r = r;

  // 沉、暗、低饱和的写实画面
  r.outline.mode = 'none';
  r.post.tonemap = 'filmic';
  r.post.palette = 0;
  r.post.paper = 0;
  r.post.contrast = 1.05;
  r.post.saturation = 0.95;
  r.post.vignette = 0.35;
  r.post.ao = 0.9;
  r.post.aoRadius = 0.45;
  r.post.ssr = 1;
  r.fog.opacity = 0;
  r.bloom.strength = 0.5;
  r.bloom.threshold = 1.2;
  const sun = num('sun', 1);
  r.light.direction = [-0.55, 1, -0.45];
  r.light.color = [0.42 * sun, 0.52 * sun, 0.72 * sun];
  r.light.ambientSky = [0.07, 0.085, 0.12];
  r.light.ambientGround = [0.025, 0.025, 0.03];
  r.setEnvironment(buildEnvMap(64, skyEnv({ zenith: [0.05, 0.07, 0.11], horizon: [0.1, 0.12, 0.15], ground: [0.02, 0.02, 0.02], sunDir: [-0.55, 1, -0.45], sunColor: [1.6 * sun, 1.9 * sun, 2.4 * sun], sunSize: 6 })));
  r.shadow.bounds = { min: [-14, -0.5, -14], max: [14, 4, 14] };
  r.toon.flashStrength = 0.75;
  r.lights.shadows.count = num('shadows', 2);
  r.lights.shadows.resolution = num('sres', 512);
  r.particles.sorted = true;

  const textures = labTextures();
  r.setFxTextures(textures);

  // 地面：高度场（右边一道坡、小起伏）+ 三向投影的碎石泥地
  const N = 97;
  const grid: TerrainGrid = { x0: -24, z0: -24, step: 0.5, cols: N, rows: N, heights: new Float32Array(N * N) };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = grid.x0 + i * 0.5, z = grid.z0 + j * 0.5;
    const s = Math.min(1, Math.max(0, (x - 4) / 5));
    grid.heights[j * N + i] = s * s * (3 - 2 * s) * 2.2 + (fbm(x * 0.35 + 40, z * 0.35 + 40, 5, 3) - 0.5) * 0.3 * Math.min(1, Math.hypot(x, z) / 5);
  }
  r.setTerrain(grid);
  const ground = (x: number, z: number): number => sampleTerrain(grid, x, z);
  const T = 512;
  const h = new Float32Array(T * T), rough = new Float32Array(T * T), occ = new Float32Array(T * T);
  const rgb = new Uint8Array(T * T * 4);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const u = x / T, v = y / T, i = y * T + x;
    const stones = fbm(u * 48, v * 48, 201, 3, 48);
    const dirt = fbm(u * 8, v * 8, 211, 5, 8);
    h[i] = dirt * 0.75 + stones * 0.3;
    const wet = 1 - Math.min(1, Math.max(0, (dirt - 0.36) / 0.14));
    rough[i] = 0.92 - wet * 0.55;
    occ[i] = 0.6 + 0.4 * Math.min(1, h[i]!);
    const k = (0.45 + 0.7 * dirt + 0.35 * stones) * (1 - 0.3 * wet);
    rgb[i * 4] = 66 * k; rgb[i * 4 + 1] = 60 * k; rgb[i * 4 + 2] = 54 * k; rgb[i * 4 + 3] = 255;
  }
  const groundMat = r.createMaterial({ name: 'mud', kind: 'pbr3', texture: r.createTextureFromPixels(rgb, T, T, true), normalTexture: r.createTextureFromPixels(normalFromHeight(h, T, T, 9), T, T, false), ormTexture: r.createTextureFromPixels(packOrm(T, T, { roughness: rough, occlusion: occ }), T, T, false), roughness: 1, worldScale: 0.28, normalStrength: 0.8, outline: false, reflect: 2 });
  const gb = new MeshBuilder();
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = grid.x0 + i * 0.5, z = grid.z0 + j * 0.5, e = 0.25;
    const nx = ground(x - e, z) - ground(x + e, z), nz = ground(x, z - e) - ground(x, z + e), l = Math.hypot(nx, 2 * e, nz);
    gb.vertex([x, grid.heights[j * N + i]!, z], [nx / l, (2 * e) / l, nz / l], WHITE);
  }
  for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
    const a = j * N + i;
    gb.tri(a, a + N, a + 1);
    gb.tri(a + 1, a + N, a + N + 1);
  }
  r.addStatic(r.createMesh(gb.build('ground', { outlineNormals: false }), [groundMat]), { castShadow: false, terrain: true });

  const stoneMat = r.createMaterial({ name: 'stone', kind: 'pbr3', baseColor: [1.25, 1.28, 1.35, 1], texture: r.createTextureFromPixels(rgb, T, T, true), normalTexture: r.createTextureFromPixels(normalFromHeight(h, T, T, 8), T, T, false), ormTexture: r.createTextureFromPixels(packOrm(T, T, { roughness: rough }), T, T, false), roughness: 1, worldScale: 0.7, outline: false });
  const box = (w: number, hh: number, d: number): ReturnType<Renderer['createMesh']> => {
    const b = new MeshBuilder();
    addBox(b, w, hh, d, WHITE);
    return r.createMesh(b.build('box'), [stoneMat]);
  };
  // 台阶（往北上四级）、矮墙、断柱、石头
  for (let i = 0; i < 4; i++) r.addStatic(box(4.4, 0.2 * (i + 1), 0.55), { matrix: mat4.translation([-0.6, -0.02, -3.4 - i * 0.55]) });
  r.addStatic(box(4.4, 0.8, 3), { matrix: mat4.translation([-0.6, -0.02, -7]) });
  r.addStatic(box(0.5, 1.3, 3.2), { matrix: mat4.translation([-6.6, 0, 1.6]) });
  const pb = new MeshBuilder();
  addCylinder(pb, 0.34, 2.3, 18, WHITE, { radiusTop: 0.3 });
  const pillar = r.createMesh(pb.build('pillar'), [stoneMat]);
  for (const [x, z] of [[2.6, -3.2], [-3.6, -3.4], [3.4, 2.6]] as const) r.addStatic(pillar, { matrix: mat4.translation([x, ground(x, z) - 0.05, z]) });
  for (let k = 0; k < 9; k++) {
    const b = new MeshBuilder();
    addSphere(b, 0.32 + 0.1 * (k % 4), 20, 14, WHITE);
    for (let i = 0; i < b.positions.length; i += 3) {
      const p = b.positions;
      const f = 0.72 + 0.6 * fbm(p[i]! * 2.2 + 20 + k * 7, p[i + 1]! * 2.2 + p[i + 2]! * 2.2 + 30, 301 + k, 3);
      p[i] = p[i]! * f * 1.25; p[i + 1] = p[i + 1]! * f * 0.75; p[i + 2] = p[i + 2]! * f;
    }
    const x = [1.9, 2.5, -2.4, -5.4, 5.2, 0.9, -1.6, 6.4, -4.9][k]!, z = [1.5, 1.1, 2.6, -3, -0.5, 3.4, -1.8, 2, 3.6][k]!;
    r.addStatic(r.createMesh(b.build(`rock${k}`), [stoneMat]), { matrix: mat4.rotateY(mat4.translation([x, ground(x, z) + 0.08, z]), k * 1.3) });
  }
  // 火盆：三条腿一只碗，碗里一盏灯
  const iron = r.createMaterial({ name: 'iron', kind: 'pbr', baseColor: [0.06, 0.055, 0.05, 1], roughness: 0.6, metallic: 0.8, outline: false, doubleSided: true });
  const bb = new MeshBuilder();
  addCylinder(bb, 0.24, 0.26, 18, WHITE, { radiusTop: 0.42 }, [0, 0.74, 0]);
  for (let i = 0; i < 3; i++) addCylinder(bb, 0.035, 0.8, 6, WHITE, {}, [Math.cos(i * 2.09) * 0.24, 0, Math.sin(i * 2.09) * 0.24]);
  const brazier = r.createMesh(bb.build('brazier'), [iron]);
  const fires = ([[-4.2, -1.6], [4.6, -3.4]] as const).map(([x, z]) => {
    r.addStatic(brazier, { matrix: mat4.translation([x, ground(x, z), z]) });
    return r.lights.add({ position: [x, ground(x, z) + 1.35, z], color: [1, 0.5, 0.2], intensity: 2.6, radius: 8.5, shadowNear: 0.55 });
  });
  // 三个人：各是一个蒙皮网格
  const rig = skinnedFigure([1, 1, 1, 1]);
  const cloth = r.createMaterial({ name: 'cloth', kind: 'pbr', baseColor: [0.09, 0.075, 0.065, 1], roughness: 0.75, outline: false });
  const mesh = r.createMesh(rig.mesh, [cloth]);
  const figures = ([[-2.4, -0.6, 0.6], [-1.2, 1.9, 2.4], [1.0, -1.7, -0.5]] as const).map(([x, z, yaw], i) => {
    const f = r.addSkinned(mesh, { outline: 'edge', rim: false, matrix: mat4.rotateY(mat4.translation([x, ground(x, z), z]), yaw) });
    f.setPalette(poseFigure({ lean: 0.15, armR: 0.9 - i * 0.5, armL: -0.4, legL: 0.35, legR: -0.35 }, new Float32Array(16 * rig.jointCount)));
    return [f];
  });

  const cam = r.camera;
  const c = entry.cam ?? {};
  cam.near = 0.2;
  cam.far = 120;
  cam.distance = num('dist', c.dist ?? 15);
  cam.pitch = deg(num('pitch', c.pitch ?? 50));
  cam.yaw = deg(num('yaw', c.yaw ?? 0));
  cam.fov = deg(num('fov', 35));
  cam.target = [num('tx', c.tx ?? 0), 0.4, num('tz', c.tz ?? 0)];

  let seed = 7;
  const lab: Lab = { r, ground, figures, params, rnd: () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; } };
  const off = params.get('off') === '1';
  const reset = (): void => {
    seed = 7;
    r.particles.seed(12345);
    r.debris.seed(3);
    // 碎块的地面：高度图加上台阶
    r.debris.ground = (x, z) => (Math.abs(x + 0.6) < 2.2 && z < -3.125 ? 0.18 + 0.2 * Math.min(3, Math.floor((-3.125 - z) / 0.55)) : ground(x, z));
    if (!off) entry.start?.(lab);
  };
  const flicker = (t: number): void => fires.forEach((l, i) => { l.intensity = 2.6 + Math.sin(t * 11 + i * 3) * 0.25 + Math.sin(t * 23.7 + i) * 0.2; });

  await r.ready();
  reset();
  const DT = 1 / 60;
  const frozen = params.get('t');
  if (frozen !== null) {
    const end = Number(frozen);
    const steps = Math.round(end * 60);
    for (let i = 0; i < steps; i++) {
      if (!off) entry.step?.(lab, i * DT, DT);
      r.updateFx(DT);
    }
    flicker(end);
    r.render(end);
    await r.ready();
    requestAnimationFrame(() => {
      r.render(end);
      window.__ready = true;
    });
    return;
  }
  attachCameraControls(ctx.canvas, cam);
  let time = 0, last = 0, acc = 0;
  createFrameLoop((clock) => {
    acc += clock.fxDt;
    while (acc >= DT) {
      if (!off) entry.step?.(lab, time, DT);
      r.updateFx(DT);
      acc -= DT;
      time += DT;
      if (entry.every !== undefined && time - last > entry.every) { last = time; reset(); }
    }
    flicker(time);
    r.render(time);
    if (clock.frame % 20 === 0) ctx.setMessage(`${name} · CPU ${r.stats.cpuMs.toFixed(2)} ms · GPU ${r.stats.gpuMs?.toFixed(2) ?? '—'} ms · 粒子 ${r.stats.particles}`);
    if (clock.frame === 3) window.__ready = true;
  }).start();
}
