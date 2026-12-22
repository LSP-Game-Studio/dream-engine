// 引擎测试页 · 户外（@dream/nature）：起伏的草地、三种树、天光和天气，全部没有外部素材（贴图是现画的，树是代码拼的）。
// 检查：草叶到草片的接续、远近的草色、树的明暗和影子、一天里的光、雨雪雾、烟花。
// 参数：time=0…24 钟点（缺省 9.5）  weather=clear|cloudy|fog|rain|snow  eye=x,z 站在哪（缺省 0,0）  up=离地多高（1.7）
//       yaw / pitch 角度制  trees=0 不要树  grass=0 不要草  n=树的棵数（缺省 4000）  fireworks=1 夜里放烟花
//       auto=0.5 每秒走几小时  t=秒（冻结时间）
import { Renderer, attachCameraControls, createFrameLoop, createGpuContext } from '@dream/engine';
import type { MeshData } from '@dream/format';
import { MEADOW, PLAIN_TREES, WEATHERS, type TreeSpot, type Weather, createFireworks, createGrass, createSky, createTrees, fbm } from '@dream/nature';
import { pageQuality, rendererOptions } from '../main';
import type { PageContext } from '../main';

export const title = '引擎 · 户外';

type V3 = [number, number, number];
const deg = (v: number): number => (v * Math.PI) / 180;
const height = (x: number, z: number): number => {
  const far = Math.hypot(x, z);
  return (fbm(x / 90 + 5, z / 90 - 3, 4) - 0.5) * 16 * Math.min(1, 0.15 + far / 90) + Math.max(0, far - 260) ** 1.35 * 0.09 * fbm(x / 240, z / 240, 3);
};

function land(half: number, step: number): MeshData {
  const n = Math.round((half * 2) / step), w = n + 1;
  const positions = new Float32Array(w * w * 3), normals = new Float32Array(w * w * 3), colors = new Float32Array(w * w * 4), uvs = new Float32Array(w * w * 2);
  const indices = new Uint32Array(n * n * 6);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i, x = i * step - half, z = j * step - half;
    const nx = height(x - 1, z) - height(x + 1, z), nz = height(x, z - 1) - height(x, z + 1), l = Math.hypot(nx, 2, nz);
    positions.set([x, height(x, z), z], k * 3);
    normals.set([nx / l, 2 / l, nz / l], k * 3);
    // 地面的颜色和草尖差不多：草画到头的地方看不出边
    const dry = fbm(x / 70 + 3, z / 70 - 6, 3), t = 0.85 + 0.3 * fbm(x / 9, z / 9, 2);
    colors.set(dry > 0.56 ? [0.1 * t, 0.082 * t, 0.036 * t, 1] : [0.05 * t, 0.066 * t, 0.019 * t, 1], k * 4);
    uvs.set([x / 4, z / 4], k * 2);
  }
  let o = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * w + i;
    indices.set([a, a + w, a + 1, a + 1, a + w, a + w + 1], o);
    o += 6;
  }
  return { name: 'land', positions, normals, colors, uvs, indices, submeshes: [{ start: 0, count: indices.length, material: 0 }], bounds: { min: [-half, -40, -half], max: [half, 200, half] } };
}

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx;
  const num = (k: string, v: number): number => (params.has(k) ? Number(params.get(k)) : v);
  const quality = pageQuality(params);
  const gpu = await createGpuContext(ctx.canvas);
  const r = await Renderer.create(gpu, {
    ...rendererOptions(params),
    ...quality?.options,
    onError: (m) => {
      window.__error = m;
      ctx.setMessage(m);
    },
  });
  window.__stats = () => r.stats;
  r.outline.mode = 'none';
  r.post.tonemap = 'agx';
  r.post.palette = 0;
  r.post.paper = 0;
  r.post.contrast = 1.06;
  r.post.saturation = 1;
  r.post.vignette = 0.2;
  r.env.lamp = 0; // 那盏柔光箱是给棚拍用的，户外不要
  r.post.ao = 0.7;
  r.post.aoRadius = 1.2;
  r.post.aoDistance = 250;
  r.shadow.cascades = 4;
  r.shadow.maxDistance = 420;

  const soil = r.createMaterial({ name: 'soil', kind: 'pbr', baseColor: [1, 1, 1, 1], roughness: 1, metallic: 0, specular: 0.02, outline: false });
  r.addStatic(r.createMesh(land(640, 4), [soil]), { castShadow: false });

  const spots: TreeSpot<keyof typeof PLAIN_TREES>[] = [];
  let sd = 7;
  const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = num('n', 4000); i > 0 && params.get('trees') !== '0'; i--) {
    const x = (rnd() - 0.5) * 1200, z = (rnd() - 0.5) * 1200;
    // 成片地长，中间留一块空地
    if (Math.hypot(x, z) < 14 || fbm(x / 80 + 9, z / 80 + 2, 3) < 0.5) continue;
    const y = height(x, z);
    spots.push({ x, y, z, k: rnd(), kind: y > 14 ? 'pine' : rnd() < 0.12 && y < -1 ? 'willow' : 'broadleaf' });
  }
  const trees = spots.length ? await createTrees(r, spots, PLAIN_TREES) : null;
  const grass = params.get('grass') === '0' ? null : createGrass(r, { kinds: MEADOW, height, at: (x, z) => ({ kind: fbm(x / 70 + 3, z / 70 - 6, 3) > 0.56 ? 1 : 0, dense: Math.min(1, 0.35 + fbm(x / 17, z / 17, 2)) }) });

  const weather = params.get('weather') as Weather;
  const sky = createSky(r, { ground: height, falling: [{ from: spots.filter((t) => t.kind === 'broadleaf').map((t) => [t.x, t.y + 7, t.z] as V3), base: 0.05, per: 0.02, most: 0.3, colors: [[0.3, 0.24, 0.05], [0.2, 0.12, 0.04]] }] });
  sky.hour = num('time', 9.5);
  sky.weather = WEATHERS.includes(weather) ? weather : 'clear';
  sky.apply();
  const fireworks = params.get('fireworks') === '1' ? createFireworks(r, [[0, 90, -220], [90, 100, -260]], rnd) : null;

  const cam = r.camera;
  const [ex, ez] = (params.get('eye') ?? '0,0').split(',').map(Number) as [number, number];
  const yaw = deg(num('yaw', 0)), pitch = deg(num('pitch', -2));
  cam.fov = deg(num('fov', 50));
  cam.near = 0.1;
  cam.far = 3000;
  // 镜头绕着眼前 3 米的一点转
  cam.distance = 3;
  cam.yaw = yaw;
  cam.pitch = -pitch;
  const fx = -Math.sin(yaw) * Math.cos(pitch), fz = -Math.cos(yaw) * Math.cos(pitch);
  cam.target = [ex + fx * 3, height(ex, ez) + num('up', 1.7) + Math.sin(pitch) * 3, ez + fz * 3];
  await r.ready();

  const auto = num('auto', 0);
  let last = 0;
  const frame = (time: number, dt: number, ms?: number): void => {
    if (auto > 0) {
      sky.hour = (sky.hour + dt * auto) % 24;
      sky.apply();
    }
    cam.update(ctx.canvas.clientWidth / Math.max(1, ctx.canvas.clientHeight));
    const eye: V3 = [cam.position[0]!, cam.position[1]!, cam.position[2]!], t = cam.target, l = Math.hypot(t[0] - eye[0], t[1] - eye[1], t[2] - eye[2]) || 1;
    trees?.update(eye);
    grass?.update(eye);
    sky.update(dt, eye, [(t[0] - eye[0]) / l, (t[1] - eye[1]) / l, (t[2] - eye[2]) / l]);
    if (sky.day < 0.3) fireworks?.update(dt, eye);
    r.updateFx(dt);
    quality?.frame(r, ctx.canvas.clientWidth, ctx.canvas.clientHeight, ms);
    r.render(time);
    quality?.rendered(r);
  };
  const frozen = params.get('t');
  if (frozen !== null) {
    // 先走四秒：草一块块长出来、雨雪落满
    for (let i = 0; i < 120; i++) {
      frame(Number(frozen) + i / 30 - 4, 1 / 30);
      if (i % 10 === 0) await new Promise((ok) => setTimeout(ok));
    }
    requestAnimationFrame(() => {
      frame(Number(frozen), 0);
      window.__ready = true;
    });
    return;
  }
  attachCameraControls(ctx.canvas, cam);
  const loop = createFrameLoop((clock) => {
    const now = performance.now();
    frame(clock.fxTime, clock.fxDt, last > 0 ? now - last : undefined);
    last = now;
    if (clock.frame % 30 === 0) ctx.setMessage(`${sky.hour.toFixed(1)} 时 · 树 ${trees?.count ?? 0} · 草 ${grass?.shown ?? 0} 块 · 显卡 ${(r.stats.gpuMs ?? 0).toFixed(1)} ms`);
    if (clock.frame === 60) window.__ready = true;
  });
  loop.start();
}
