// 引擎测试页 · 薄料（材质的 sheer）：左边一个人台，不透明的里衣外头罩着纱——开襟的外披（蒙皮，跟着风摆）、两只大袖、一条绕身的飘带；
// 右边三张颜色不一样的纱互相穿插。身后有柱子、远山和天。
// 检查：纱后头的衣裳、柱子、山、天都透得出来，颜色对；几层叠着、互相穿插时没有哪一层忽然没了；褶的侧面和轮廓变密；
//       背着光时透亮；影子比不透明的淡；边缘和不透明的一样干净。
// 参数：yaw / pitch / dist / fov（角度制，米）相机  y=注视点多高  x=注视点左右  t=秒（冻结时间）  a=0.42 一层遮住几成
//       sun=back 太阳在身后（看透光）| side  sheer=0 换成不透明的（对照）  none=1 不放布  glow= grazing= shadow= 同材质的选项
//       vol=1 体积光  cloud=1 云海（身后低处）  fade=0.5 整个人淡出到几成  fill=N 满屏叠 N 层纱（量显卡时间，配 passes=1）
import { Renderer, attachCameraControls, buildEnvMap, createFrameLoop, createGpuContext, skyEnv } from '@dream/engine';
import type { Material } from '@dream/engine';
import { MeshBuilder, addBox, addSphere, planeMesh } from '@dream/engine/testkit';
import type { MeshData, Rgba, Vec3 } from '@dream/format';
import { mat4 } from 'wgpu-matrix';
import { rendererOptions } from '../main';
import type { PageContext } from '../main';

export const title = '引擎 · 薄料';

const deg = (v: number): number => (v * Math.PI) / 180;
const WHITE: Rgba = [1, 1, 1, 1];
const step = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 一张布：u、v 各走 0..1，at 给位置，tone 给颜色和遮住几成；sway 给了就蒙皮（第 1 根骨头带几成）；size 是摊平了大约几米见方（贴图坐标一格一米，织纹才不拉长） */
function sheet(name: string, nu: number, nv: number, at: (u: number, v: number) => Vec3, tone: (u: number, v: number) => Rgba, sway?: (u: number, v: number) => number, size: readonly [number, number] = [2, 1.4]): MeshData {
  const b = new MeshBuilder(), e = 1e-3;
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const u = i / nu, v = j / nv, p = at(u, v), a = at(u + e, v), c = at(u, v + e);
      const x: Vec3 = [a[0] - p[0], a[1] - p[1], a[2] - p[2]], y: Vec3 = [c[0] - p[0], c[1] - p[1], c[2] - p[2]];
      const n: Vec3 = [y[1] * x[2] - y[2] * x[1], y[2] * x[0] - y[0] * x[2], y[0] * x[1] - y[1] * x[0]], l = Math.hypot(...n) || 1;
      b.vertex(p, [n[0] / l, n[1] / l, n[2] / l], tone(u, v), 1, [u * size[0], v * size[1]]);
      if (sway) {
        const w = Math.min(1, Math.max(0, sway(u, v)));
        b.skin([0, 1, 0, 0], [1 - w, w, 0, 0]);
      }
    }
  }
  const row = nu + 1;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const q = j * row + i;
    b.tri(q, q + row, q + 1);
    b.tri(q + 1, q + row, q + row + 1);
  }
  return b.build(name, { outlineNormals: false });
}

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx, num = (k: string, d: number): number => Number(params.get(k) ?? d);
  const gpu = await createGpuContext(ctx.canvas);
  const r = await Renderer.create(gpu, {
    ...rendererOptions(params),
    onError: (m) => {
      window.__error = m;
      ctx.setMessage(m);
    },
  });
  window.__stats = () => r.stats;
  (window as unknown as { __renderer?: unknown }).__renderer = r;

  r.outline.mode = 'none';
  Object.assign(r.post, { tonemap: 'agx', palette: 0, paper: 0, contrast: 1, saturation: 1.1, vignette: 0.2, sky: 1 });
  r.post.skyEdges = true;
  r.fog.opacity = 0;
  r.bloom.strength = 0.25;
  r.bloom.threshold = 1.4;
  const sun: Vec3 = params.get('sun') === 'back' ? [0.25, 0.5, -1] : params.get('sun') === 'side' ? [1, 0.6, 0.2] : [-0.5, 0.9, 0.8];
  r.light.direction = sun;
  r.light.color = [2.3, 2.05, 1.75];
  r.light.ambientSky = [0.3, 0.36, 0.46];
  r.light.ambientGround = [0.14, 0.13, 0.11];
  r.setEnvironment(buildEnvMap(256, skyEnv({ zenith: [0.1, 0.24, 0.62], horizon: [0.62, 0.72, 0.86], ground: [0.2, 0.2, 0.18], sunDir: sun, sunColor: [30, 27, 22] })));
  r.shadow.bounds = { min: [-3, 0, -3], max: [3, 2.6, 3] };
  if (params.get('vol') !== null) Object.assign(r.post, { volumetric: num('vol', 1), volumetricDistance: 40, volumetricTop: 7 });

  const cam = r.camera;
  cam.near = 0.1;
  cam.far = 900;
  cam.distance = num('dist', 5.2);
  cam.pitch = deg(num('pitch', 5));
  cam.yaw = deg(num('yaw', 12));
  cam.fov = deg(num('fov', 30));
  cam.target = [num('x', 0.35), num('y', 1), 0];

  // —— 身后的东西 ——
  const solid = (name: string, c: Vec3, roughness = 0.8): Material => r.createMaterial({ name, kind: 'pbr', baseColor: [...c, 1], roughness, outline: false, doubleSided: true });
  const pillar = new MeshBuilder();
  addBox(pillar, 0.34, 3.4, 0.34, WHITE);
  const red = solid('pillar', [0.42, 0.06, 0.035], 0.5), pale = solid('stone', [0.5, 0.49, 0.46]);
  const post = r.createMesh(pillar.build('pillar'), [red]);
  for (let i = 0; i < 7; i++) r.addStatic(post, { matrix: mat4.translation([-4.2 + i * 1.4, 0, -3.4]) });
  r.addStatic(r.createMesh(planeMesh('ground', 26), [pale]), { castShadow: false });
  const hills = r.createMesh(
    sheet('hills', 160, 3, (u, v) => [(u - 0.5) * 900, -40 + (1 - v) * (70 + 42 * Math.sin(u * 23) * Math.sin(u * 7 + 1) + 18 * Math.sin(u * 61)), -420 - 30 * Math.sin(u * 17)], (_, v) => [0.1 + 0.16 * v, 0.17 + 0.15 * v, 0.17 + 0.2 * v, 1]),
    [solid('hills', [1, 1, 1], 1)],
  );
  r.addStatic(hills, { castShadow: false });
  if (params.get('cloud') === '1') Object.assign(r.clouds, { enabled: true, bottom: -60, top: -22, coverage: 0.75, density: 0.05 });

  // —— 料子 ——
  const a = num('a', 0.42), glass = params.get('sheer') !== '0';
  const look = { ...(params.has('glow') ? { glow: num('glow', 0) } : {}), ...(params.has('grazing') ? { grazing: num('grazing', 0) } : {}), ...(params.has('shadow') ? { shadow: num('shadow', 0) } : {}) };
  const gauze = (name: string, c: Vec3, cover = a): Material =>
    r.createMaterial({ name, kind: 'pbr', baseColor: [...c, glass ? cover : 1], roughness: 0.7, specular: 0.03, sheen: 0.35, detail: 'weave', detailScale: 420, detailStrength: 0.6, doubleSided: true, sheer: glass && look });

  // —— 人台 ——
  const waist = (y: number): number => 0.115 + 0.075 * step(1.05, 1.4, y) * (1 - step(1.42, 1.5, y)) + 0.13 * step(1.0, 0.05, y);
  const inner = sheet('inner', 72, 40, (u, v) => {
    const y = 1.5 - 1.47 * v, t = u * 6.28318, k = waist(y) * (1 + 0.05 * v * Math.sin(t * 14));
    return [Math.sin(t) * k * 1.25, y, Math.cos(t) * k];
  }, (_, v) => (v > 0.3 && v < 0.38 ? [0.55, 0.05, 0.06, 1] : v > 0.94 ? [0.12, 0.2, 0.42, 1] : [0.85, 0.84, 0.8, 1]));
  const rest = num('fade', 1), people = [] as { fade: number }[];
  people.push(r.addStatic(r.createMesh(inner, [solid('inner', [1, 1, 1], 0.6)]), { rim: false }));
  const head = new MeshBuilder();
  addSphere(head, 0.105, 32, 24, [0.75, 0.53, 0.42, 1], {}, [0, 1.52, 0.01]);
  addSphere(head, 0.115, 32, 24, [0.02, 0.018, 0.02, 1], {}, [0, 1.535, -0.025]);
  people.push(r.addStatic(r.createMesh(head.build('head'), [solid('head', [1, 1, 1], 0.5)]), { rim: false }));

  const palette = new Float32Array(32);
  palette.set(mat4.identity(), 0);
  const sway = (t: number): Float32Array => {
    palette.set(mat4.translation([0.05 * Math.sin(t * 1.3), 0.01 * Math.sin(t * 2.1), 0.07 * Math.sin(t * 0.9 + 1)]), 16);
    return palette;
  };
  const drapes = [] as { setPalette(p: Float32Array): void }[];
  if (params.get('none') !== '1' && num('fill', 0) === 0) {
    const blue: Vec3 = [0.2, 0.42, 0.62];
    // 外披：前面敞着，越往下越宽、褶越深；领襟一条实的边，下摆化开
    const coat = sheet('coat', 220, 60, (u, v) => {
      const t = 0.42 + u * (6.28318 - 0.84), y = 1.45 - 1.36 * v, flare = 0.215 + 0.33 * v * v + 0.05 * v;
      const k = flare + 0.055 * v * Math.sin(t * 13 + Math.sin(t * 3) * 1.5) + 0.02 * v * Math.sin(t * 29);
      return [Math.sin(t) * k * 1.18, y, Math.cos(t) * k - 0.12 * v * v];
    }, (u, v) => {
      const edge = Math.min(u, 1 - u);
      return edge < 0.022 ? [0.45, 0.6, 0.9, 2.1] : [1, 1, 1, 1 - 0.55 * step(0.55, 1, v)];
    }, (_, v) => v * v, [3, 1.5]);
    const c = r.addSkinned(r.createMesh(coat, [gauze('coat', blue)]), { jointCount: 2, rim: false, boundsScale: 1.3 });
    drapes.push(c);
    people.push(c);
    // 大袖：胳膊往两边斜着抬，袖子是一个扁的筒，从臂上垂下来——看过去总有两层
    for (const side of [-1, 1]) {
      const sleeve = sheet(`sleeve${side}`, 96, 40, (u, v) => {
        const t = u * 6.28318, along = 0.2 + 0.5 * v, drop = 0.07 + 0.5 * v * v, up = Math.cos(t);
        return [side * (along + 0.03 * Math.sin(t * 5) * v), 1.36 - 0.12 * v + (up > 0 ? up * 0.05 : up * drop), 0.05 + 0.12 * v + Math.sin(t) * (0.05 + 0.035 * v) + 0.02 * v * Math.sin(up * 9)];
      }, (_, v) => (v > 0.93 ? [0.45, 0.6, 0.9, 2.1] : [1, 1, 1, 1]), (_, v) => v * 0.8, [1, 0.6]);
      const s = r.addSkinned(r.createMesh(sleeve, [gauze('sleeve', blue)]), { jointCount: 2, rim: false, boundsScale: 1.3 });
      drapes.push(s);
      people.push(s);
    }
    // 飘带：绕身一圈，和外披来回穿
    const ribbon = sheet('ribbon', 200, 6, (u, v) => {
      const t = u * 8.2 - 1.2, k = 0.42 + 0.1 * Math.sin(u * 19);
      return [Math.sin(t) * k * 1.3, 0.55 + 0.75 * u + 0.05 * Math.sin(u * 26) + 0.09 * (v - 0.5), Math.cos(t) * k + 0.03 * Math.sin(v * 5 + u * 40)];
    }, (_, v) => [1, 1, 1, 1 - 0.5 * Math.abs(v - 0.5)], undefined, [4, 0.1]);
    people.push(r.addStatic(r.createMesh(ribbon, [gauze('ribbon', [0.78, 0.3, 0.14], Math.min(1, a * 1.3))]), { rim: false }));
    // 三张互相穿插的
    const hue: Vec3[] = [[0.65, 0.07, 0.05], [0.06, 0.2, 0.6], [0.7, 0.5, 0.05]];
    hue.forEach((h, i) => {
      const panel = sheet(`panel${i}`, 60, 40, (u, v) => [(u - 0.5) * 0.95, 1.75 - 1.5 * v, 0.03 * Math.sin(u * 24 + i) * (0.3 + v)], () => WHITE);
      r.addStatic(r.createMesh(panel, [gauze(`panel${i}`, h)]), { rim: false, matrix: mat4.rotateY(mat4.translation([1.55 + i * 0.12, 0, (i - 1) * 0.1]), (i - 1) * 0.5) });
    });
  }
  for (let i = 0; i < num('fill', 0); i++) {
    const wall = sheet('fill', 40, 24, (u, v) => [(u - 0.5) * 6, 2.8 - 3.6 * v, 0.02 * Math.sin(u * 60)], () => WHITE);
    r.addStatic(r.createMesh(wall, [gauze('fill', [0.2, 0.42, 0.62])]), { rim: false, matrix: mat4.translation([0, 0, 1 + i * 0.06]) });
  }
  if (rest < 1) for (const p of people) p.fade = rest;

  await r.ready();
  const draw = (t: number): void => {
    for (const d of drapes) d.setPalette(sway(t));
    r.render(t);
  };
  const frozen = params.get('t');
  if (frozen !== null) {
    draw(Number(frozen));
    requestAnimationFrame(() => {
      draw(Number(frozen));
      window.__ready = true;
    });
    return;
  }
  attachCameraControls(ctx.canvas, cam);
  createFrameLoop((clock) => {
    r.updateFx(clock.fxDt);
    draw(clock.fxTime);
    if (clock.frame % 30 === 0) ctx.setMessage(`薄料 ${r.stats.sheers} 次绘制 · 显卡 ${r.stats.gpuMs?.toFixed(2) ?? '?'} 毫秒`);
    if (clock.frame === 3) window.__ready = true;
  }).start();
}
