// 引擎测试页 · PBR 材质：三排球（非金属从光滑到粗糙、金属从光滑到粗糙、台球那样的亮面球）、一块木头、一块绿呢地面。
// 检查：GGX 高光、解析式的环境反射和柔光箱、柔和的影子、按盒子取景的阴影图（压低镜头精度不变）、电影式色调映射、点光。
// 参数：pitch / yaw / dist / fov（角度制）相机  t=秒（冻结时间）  shadow=0 关阴影  tonemap=soft 换回软夹  lamp=0 关柔光箱
//       bounds=0 阴影图换回"贴合看得见的地面"（对比用）；再加 cascades=2…4 分成几张级联，far=米 是 shadow.maxDistance  env=studio（缺省，室内的灯）| sky（室外）| none（没有环境贴图，反射走解析式）
//       ground=stone 地面换成三向投影的石板（法线贴图 + 粗糙度贴图）  ao=0.8 开屏幕空间的环境遮蔽
//       sky=1 把环境贴图画成天空  vol=1 体积光（另立一排柱子挡光）
//       ssr=1 屏幕空间反射：地面变成湿的（光滑、会映出上面的球）；数是强度
//       q=auto|low|mid|high 画质档（不给 = 不用，和原来一样；另认 sr= rt= dr=，见 main.ts 的 pageQuality）：状态行写档和此刻的 3D 像素比
import { Renderer, attachCameraControls, buildEnvMap, createFrameLoop, createGpuContext, normalFromHeight, packOrm, skyEnv, studioEnv, targetBytesPerPixel } from '@dream/engine';
import { MeshBuilder, addBox, addSphere, planeMesh } from '@dream/engine/testkit';
import type { MeshData, Rgba, Vec3 } from '@dream/format';
import { mat4 } from 'wgpu-matrix';
import { pageQuality, rendererOptions } from '../main';
import type { PageContext } from '../main';

export const title = '引擎 · PBR';

const deg = (v: number): number => (v * Math.PI) / 180;
const WHITE: Rgba = [1, 1, 1, 1];

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx;
  const quality = pageQuality(params);
  const gpu = await createGpuContext(ctx.canvas);
  // samples=1：主遍不做多重采样（最终遍 FXAA）；compact=1：HDR 的中间目标用 rg11b10ufloat。对照显存和画面用
  const r = await Renderer.create(gpu, {
    ...rendererOptions(ctx.params),
    ...quality?.options,
    onError: (m) => {
      window.__error = m;
      ctx.setMessage(m);
    },
  });
  window.__stats = () => r.stats;
  (window as unknown as { __targets?: unknown }).__targets = { ...r.targetFormats, bytesPerPixel: targetBytesPerPixel(r.targetFormats) };

  // 写实的画面：不描边、不做水墨的调色
  r.outline.mode = 'none';
  r.post.tonemap = params.get('tonemap') === 'soft' ? 'soft' : 'filmic';
  r.post.palette = 0;
  r.post.paper = 0;
  r.post.contrast = 1;
  r.post.saturation = 1;
  r.post.vignette = 0.3;
  r.fog.opacity = 0;
  r.bloom.strength = 0.35;
  r.bloom.threshold = 1.2;
  r.light.direction = [-0.35, 1, 0.3];
  r.light.color = [1.55, 1.45, 1.3];
  r.light.ambientSky = [0.12, 0.15, 0.21];
  r.light.ambientGround = [0.05, 0.045, 0.04];
  if (params.get('lamp') === '0') r.env.lamp = 0;
  const envKind = params.get('env') ?? 'studio';
  if (envKind === 'studio') {
    // 台球厅：暗的四壁，顶上一盏长灯和两盏辅灯，墙上一圈暖色的灯带
    r.setEnvironment(
      buildEnvMap(
        128,
        studioEnv({
          walls: [0.035, 0.04, 0.05],
          floor: [0.02, 0.09, 0.05],
          lamps: [
            { dir: [-0.35, 1, 0.3], color: [14, 13, 11.5], size: 16 },
            { dir: [0.7, 0.8, -0.4], color: [3, 3.4, 4], size: 12 },
            { dir: [-0.8, 0.5, -0.6], color: [2.5, 2, 1.4], size: 10 },
          ],
          band: { elevation: 12, width: 7, color: [0.5, 0.33, 0.16] },
        }),
      ),
    );
  } else if (envKind === 'sky') {
    r.setEnvironment(buildEnvMap(128, skyEnv({ zenith: [0.12, 0.25, 0.6], horizon: [0.55, 0.65, 0.8], ground: [0.1, 0.12, 0.08], sunDir: [-0.35, 1, 0.3], sunColor: [22, 20, 17] })));
  }
  if (params.get('shadow') === '0') r.shadow.enabled = false;
  if (params.get('bounds') !== '0') r.shadow.bounds = { min: [-5, 0, -4], max: [5, 1.5, 4] };
  const cascades = Number(params.get('cascades') ?? 1);
  if (cascades === 2 || cascades === 3 || cascades === 4) r.shadow.cascades = cascades;
  if (Number(params.get('far')) > 0) r.shadow.maxDistance = Number(params.get('far'));

  const cam = r.camera;
  cam.near = 0.1;
  cam.far = 120;
  cam.distance = Number(params.get('dist') ?? 9);
  cam.pitch = deg(Number(params.get('pitch') ?? 24));
  cam.yaw = deg(Number(params.get('yaw') ?? 20));
  cam.fov = deg(Number(params.get('fov') ?? 34));
  cam.target = [0, 0.4, 0];

  if (params.get('sky') !== null) r.post.sky = Number(params.get('sky'));
  if (params.get('vol') !== null) {
    // 体积光：再立一排柱子挡光，看得出光柱
    r.post.volumetric = Number(params.get('vol'));
    r.post.volumetricDistance = 30;
    r.post.volumetricTop = 7;
    r.shadow.bounds = { min: [-8, 0, -8], max: [8, 5, 8] };
    const pillarMat = r.createMaterial({ name: 'pillar', kind: 'pbr', baseColor: [0.3, 0.29, 0.27, 1], roughness: 0.8, outline: false });
    const pb = new MeshBuilder();
    addBox(pb, 0.6, 4.5, 0.6, WHITE);
    const pillar = r.createMesh(pb.build('pillar'), [pillarMat]);
    for (let i = 0; i < 6; i++) r.addStatic(pillar, { matrix: mat4.translation([-5 + i * 2, 0, -3.2]) });
  }
  if (params.get('ao') !== null) {
    r.post.ao = Number(params.get('ao'));
    r.post.aoRadius = 0.45;
  }
  const wet = params.get('ssr') !== null;
  if (wet) r.post.ssr = Number(params.get('ssr'));
  let ground;
  if (params.get('ground') === 'stone') {
    // 石板地：高度图是一格格的石板（缝低一点）加一层噪声，算成法线贴图；缝里更粗糙。三向投影，不用网格的 uv
    const S = 256;
    const h = new Float32Array(S * S);
    const rough = new Float32Array(S * S);
    const noise = (x: number, y: number): number => {
      const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      return s - Math.floor(s);
    };
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const gx = (x % 128) / 128;
        const gy = ((y + (Math.floor(x / 128) % 2) * 64) % 128) / 128;
        const edge = Math.min(gx, 1 - gx, gy, 1 - gy);
        const slab = Math.min(1, edge / 0.04);
        const grain = (noise(x >> 2, y >> 2) + noise(x >> 4, y >> 4)) * 0.5;
        h[y * S + x] = slab * 0.6 + grain * 0.12;
        rough[y * S + x] = slab < 1 ? 0.95 : 0.35 + grain * 0.35;
      }
    }
    const normalTexture = r.createTextureFromPixels(normalFromHeight(h, S, S, 6), S, S, false);
    const ormTexture = r.createTextureFromPixels(packOrm(S, S, { roughness: rough }), S, S, false);
    ground = r.createMaterial({ name: 'stone', kind: 'pbr3', baseColor: [0.22, 0.21, 0.2, 1], roughness: wet ? 0.45 : 1, normalTexture, ormTexture, worldScale: 0.5, outline: false, ...(wet ? { reflect: 3 } : {}) });
  } else {
    ground = r.createMaterial({ name: 'cloth', kind: 'pbr', baseColor: [0.03, 0.22, 0.12, 1], roughness: wet ? 0.15 : 0.95, outline: false, ...(wet ? { reflect: 3 } : {}) });
  }
  r.addStatic(r.createMesh(planeMesh('ground', 60), [ground]), { castShadow: false });

  const sphere = ((): MeshData => {
    const b = new MeshBuilder();
    addSphere(b, 0.4, 48, 32, WHITE, {}, [0, 0.4, 0]);
    return b.build('sphere');
  })();
  const ball = (x: number, z: number, color: Vec3, roughness: number, metallic: number, specular = 0.04): void => {
    const m = r.createMaterial({ name: `ball ${x} ${z}`, kind: 'pbr', baseColor: [color[0], color[1], color[2], 1], roughness, metallic, specular, outline: false });
    r.addStatic(r.createMesh(sphere, [m]), { matrix: mat4.translation([x, 0, z]) });
  };
  for (let i = 0; i < 7; i++) {
    const x = (i - 3) * 1.05;
    const rough = 0.05 + (i / 6) * 0.95;
    ball(x, -1.3, [0.75, 0.05, 0.04], rough, 0);
    ball(x, 0, [1.0, 0.77, 0.34], rough, 1);
  }
  // 台球那样的亮面球：很光滑、反射率比一般的非金属高一点
  const colors: Vec3[] = [[0.95, 0.93, 0.86], [0.95, 0.72, 0.05], [0.05, 0.15, 0.6], [0.02, 0.02, 0.02], [0.45, 0.05, 0.5]];
  colors.forEach((c, i) => ball((i - 2) * 1.05, 1.3, c, 0.08, 0, 0.05));

  const wood = r.createMaterial({ name: 'wood', kind: 'pbr', baseColor: [0.32, 0.17, 0.08, 1], roughness: 0.55, outline: false });
  const box = new MeshBuilder();
  addBox(box, 1.2, 0.7, 1.2, WHITE);
  r.addStatic(r.createMesh(box.build('box'), [wood]), { matrix: mat4.translation([4.2, 0, 0.4]) });

  r.lights.add({ position: [-3.6, 1.1, 1.8], color: [1.0, 0.55, 0.2], intensity: 3, radius: 5 });

  await r.ready();
  // 画质档：每帧 render 之前套（窗口变了、动态分辨率改了比例都在这里跟上），状态行写档和 3D 像素比
  // frameMs 不给（冻结时）= 不喂动态分辨率
  let lastNow = 0;
  const render = (time: number, frame: number, frameMs?: number): void => {
    quality?.frame(r, ctx.canvas.clientWidth, ctx.canvas.clientHeight, frameMs);
    r.render(time);
    quality?.rendered(r);
    if (quality !== null && frame % 30 === 0) ctx.setMessage(`画质 ${quality.label()}`);
  };
  const frozen = params.get('t');
  if (frozen !== null) {
    render(Number(frozen), 0);
    requestAnimationFrame(() => {
      render(Number(frozen), 0);
      window.__ready = true;
    });
    return;
  }
  attachCameraControls(ctx.canvas, cam);
  const loop = createFrameLoop((clock) => {
    r.updateFx(clock.fxDt);
    const now = performance.now();
    render(clock.fxTime, clock.frame, lastNow > 0 ? now - lastNow : undefined);
    lastNow = now;
    if (clock.frame === 3) window.__ready = true;
  });
  loop.start();
}
