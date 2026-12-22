// 引擎测试页 · 模型查看：读一个 .wxm，按它自己的材质（带法线 / 遮蔽粗糙金属贴图的走 pbr，别的走 toon）画在一块地上。
// 用来看资产管线出来的模型在真的渲染器里什么样：法线贴图的朝向对不对、金属度分得清不清。静止姿势，不放动作。
// 文件从仓库的 .cache/ 下读（开发服务器把它挂在 /cache/）。
// 参数：src=相对 .cache 的路径（必填，例如 src=models/zhenyue.wxm）
//       pitch / yaw / dist / fov（角度制）相机  ty=看向多高（米，缺省模型的一半高）  scale=整体放大
//       env=studio（缺省）| sky | none   sun=方位角_仰角（角度制，缺省 -40_55）  t=秒（冻结时间）
//       nm=0 不用法线贴图  ns=法线贴图的强度（缺省 1）  orm=0 不用遮蔽粗糙金属贴图  toon=1 全按卡通材质画（带法线贴图的照样用它；对比用）
//       rough= metal= 覆盖粗糙度、金属度的系数   ao=强度 开屏幕空间环境遮蔽
//       clip=相对 .cache 的 .wxm（资产工具 motion-import 写的那种：骨架 + 片段；骨架的关节顺序要和模型的一样）放一段动作（髋的平移按两副骨架的腿长比例换算），
//         clipname=片段名（缺省第一个）  speed=倍速（缺省 1）  t= 冻结时就是片段里的时刻；不给 clip 还是静止姿势
//       weapon=相对 .cache 的 .wxm 挂一件兵器  socket=挂点名（缺省 weapon_r）
import { computeSkinPalette, computeWorldMatrices, createPose, sampleClip, socketMatrix, wrapClipTime } from '@dream/anim';
import { Renderer, attachCameraControls, buildEnvMap, createFrameLoop, createGpuContext, skyEnv, studioEnv } from '@dream/engine';
import { planeMesh } from '@dream/engine/testkit';
import { decodeModel } from '@dream/format';
import type { Vec3 } from '@dream/format';
import { mat4 } from 'wgpu-matrix';
import type { PageContext } from '../main';

export const title = '引擎 · 模型查看';

const deg = (v: number): number => (v * Math.PI) / 180;

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx;
  const src = params.get('src');
  if (!src) {
    ctx.setMessage('要给 src=相对 .cache 的路径，例如 ?page=model&src=models/zhenyue.wxm');
    window.__error = 'no src';
    return;
  }
  const res = await fetch(`/cache/${src}`);
  if (!res.ok) {
    const m = `读不到 .cache/${src}（${res.status}）`;
    ctx.setMessage(m);
    window.__error = m;
    return;
  }
  const data = decodeModel(new Uint8Array(await res.arrayBuffer()));
  // 对比用的开关：直接改模型数据里的材质，再交给 uploadModel
  for (const m of data.materials) {
    m.outline = false;
    if (params.get('nm') === '0') delete m.normalTexture;
    if (params.get('orm') === '0') delete m.ormTexture;
    if (params.get('rough') !== null) m.roughness = Number(params.get('rough'));
    if (params.get('metal') !== null) m.metallic = Number(params.get('metal'));
  }

  const gpu = await createGpuContext(ctx.canvas);
  // compress=1：贴图压成块格式再上传（桌面 BC7、手机 ASTC）；读数在 window.__tex
  const r = await Renderer.create(gpu, {
    compressTextures: params.get('compress') === '1',
    onError: (m) => {
      window.__error = m;
      ctx.setMessage(m);
    },
  });
  window.__stats = () => r.stats;
  r.outline.mode = 'none';
  r.post.tonemap = 'filmic';
  r.post.palette = 0;
  r.post.paper = 0;
  r.post.contrast = 1;
  r.post.saturation = 1;
  r.post.vignette = 0.25;
  r.fog.opacity = 0;
  r.bloom.strength = 0.25;
  r.bloom.threshold = 1.3;
  const [az, el] = (params.get('sun') ?? '-40_55').split(/[,_]/).map(Number);
  const sun: Vec3 = [Math.sin(deg(az!)) * Math.cos(deg(el!)), Math.sin(deg(el!)), Math.cos(deg(az!)) * Math.cos(deg(el!))];
  r.light.direction = sun;
  r.light.color = [2.4, 2.25, 2.0];
  r.light.ambientSky = [0.16, 0.19, 0.25];
  r.light.ambientGround = [0.07, 0.065, 0.06];
  const envKind = params.get('env') ?? 'studio';
  if (envKind === 'studio') {
    r.setEnvironment(
      buildEnvMap(
        128,
        studioEnv({
          walls: [0.12, 0.13, 0.15],
          floor: [0.08, 0.075, 0.07],
          lamps: [
            { dir: sun, color: [16, 15, 13], size: 18 },
            { dir: [0.8, 0.5, -0.5], color: [3, 3.6, 4.4], size: 14 },
            { dir: [-0.7, 0.3, -0.7], color: [2.6, 2.0, 1.4], size: 12 },
          ],
          band: { elevation: 8, width: 10, color: [0.3, 0.3, 0.32] },
        }),
      ),
    );
  } else if (envKind === 'sky') {
    r.setEnvironment(buildEnvMap(128, skyEnv({ zenith: [0.12, 0.25, 0.6], horizon: [0.55, 0.65, 0.8], ground: [0.1, 0.1, 0.09], sunDir: sun, sunColor: [22, 20, 17] })));
    r.post.sky = 1;
  }
  if (params.get('ao') !== null) {
    r.post.ao = Number(params.get('ao'));
    r.post.aoRadius = 0.3;
  }

  const uploadStart = performance.now();
  const model = await r.uploadModel(data, params.get('toon') === '1' ? { materialKind: () => 'toon' } : {});
  if (params.get('ns') !== null) for (const m of model.materials) m.setNormalStrength(Number(params.get('ns')));
  (window as unknown as { __tex?: unknown }).__tex = { format: r.textureCompressor?.format ?? null, stats: r.textureCompressor?.stats ?? null, uploadMs: Math.round(performance.now() - uploadStart) };
  const scale = Number(params.get('scale') ?? 1);
  const matrix = mat4.scaling([scale, scale, scale]);
  let top = 0;
  const skinned: { setPalette(p: Float32Array): void }[] = [];
  let palette = new Float32Array(0);
  for (const mesh of model.meshes) {
    top = Math.max(top, mesh.bounds.max[1] * scale);
    if (mesh.jointCount > 0) {
      // 静止姿势：关节矩阵全是单位阵（给了 clip 时每帧重算，见下面的 pose）
      const inst = r.addSkinned(mesh, { matrix });
      palette = new Float32Array(mesh.jointCount * 16);
      for (let j = 0; j < mesh.jointCount; j++) palette.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], j * 16);
      inst.setPalette(palette);
      skinned.push(inst);
    } else r.addStatic(mesh, { matrix });
  }

  // 放一段动作（clip=）、挂一件兵器（weapon=）
  const fetchModel = async (rel: string): Promise<ReturnType<typeof decodeModel>> => {
    const res2 = await fetch(`/cache/${rel}`);
    if (!res2.ok) throw new Error(`读不到 .cache/${rel}（${res2.status}）`);
    return decodeModel(new Uint8Array(await res2.arrayBuffer()));
  };
  const skeleton = data.skeleton;
  let pose: ((time: number) => void) | null = null;
  let clipLabel = '';
  const clipSrc = params.get('clip');
  if (clipSrc !== null && skeleton) {
    const file = await fetchModel(clipSrc);
    const clip = params.get('clipname') ? file.clips.find((c) => c.name === params.get('clipname')) : file.clips[0];
    if (!clip) {
      const m = `.cache/${clipSrc} 里没有片段 ${params.get('clipname') ?? ''}（有：${file.clips.map((c) => c.name).join('、') || '无'}）`;
      ctx.setMessage(m);
      window.__error = m;
      return;
    }
    const bad = file.skeleton ? file.skeleton.joints.findIndex((j, i) => skeleton.joints[i]?.name !== j.name) : -1;
    if (bad >= 0) {
      const m = `片段文件的骨架和模型的对不上（第 ${bad} 个关节：${file.skeleton!.joints[bad]!.name} / ${skeleton.joints[bad]?.name ?? '没有'}）`;
      ctx.setMessage(m);
      window.__error = m;
      return;
    }
    const p = createPose(skeleton);
    // 髋的平移是按片段自己那副骨架的腿长写的：换到这个模型的腿长上，不然腿短的人浮在空中、腿长的人陷进地里
    const hips = skeleton.joints.findIndex((j) => j.name === 'hips');
    const legOf = (s: typeof skeleton): number => {
      let sum = 0;
      for (const name of ['calf_l', 'foot_l', 'calf_r', 'foot_r']) sum += Math.hypot(...(s.joints.find((j) => j.name === name)?.rest.t ?? [0, 0, 0]));
      return sum;
    };
    const legFile = file.skeleton ? legOf(file.skeleton) : 0;
    const legScale = legFile > 0 ? legOf(skeleton) / legFile : 1;
    const hipsModel = skeleton.joints[hips]?.rest.t;
    const hipsFile = file.skeleton?.joints[hips]?.rest.t;
    const world = new Float32Array(skeleton.joints.length * 16);
    const weaponSrc = params.get('weapon');
    let weapon: { setMatrix(m: ArrayLike<number>): void }[] = [];
    const socket = params.get('socket') ?? 'weapon_r';
    if (weaponSrc !== null) {
      const w = await r.uploadModel(await fetchModel(weaponSrc));
      weapon = w.meshes.map((mesh) => r.addStatic(mesh, {}));
    }
    const hand = new Float32Array(16);
    pose = (time) => {
      sampleClip(skeleton, clip, clip.loop ? wrapClipTime(clip, time) : time % (clip.duration + 0.5), p);
      if (hipsModel && hipsFile) for (let k = 0; k < 3; k++) p.t[hips * 3 + k] = hipsModel[k]! + (p.t[hips * 3 + k]! - hipsFile[k]!) * legScale;
      computeWorldMatrices(skeleton, p, world);
      computeSkinPalette(skeleton, world, palette);
      for (const inst of skinned) inst.setPalette(palette);
      if (weapon.length > 0) {
        socketMatrix(skeleton, world, socket, hand);
        mat4.multiply(matrix, hand, hand);
        for (const inst of weapon) inst.setMatrix(hand);
      }
    };
    clipLabel = ` · 片段 ${clip.name} ${clip.duration.toFixed(2)} 秒`;
  }
  const ground = r.createMaterial({ name: 'ground', kind: 'pbr', baseColor: [0.22, 0.215, 0.21, 1], roughness: 0.75, outline: false });
  r.addStatic(r.createMesh(planeMesh('ground', 40), [ground]), { castShadow: false });
  r.shadow.bounds = { min: [-top, 0, -top], max: [top, top * 1.1, top] };
  r.shadow.softRadius = 2;

  const cam = r.camera;
  cam.near = 0.05;
  cam.far = 200;
  cam.distance = Number(params.get('dist') ?? top * 3.2);
  cam.pitch = deg(Number(params.get('pitch') ?? 8));
  cam.yaw = deg(Number(params.get('yaw') ?? 25));
  cam.fov = deg(Number(params.get('fov') ?? 30));
  cam.target = [0, Number(params.get('ty') ?? top * 0.5), 0];

  const tris = data.meshes.reduce((n, m) => n + m.indices.length / 3, 0);
  ctx.setMessage(`${data.name} · ${tris} 三角形 · 材质 ${model.materials.map((m) => `${m.name}:${m.kind}`).join(' ')}${clipLabel}`);

  await r.ready();
  const frozen = params.get('t');
  if (frozen !== null) {
    pose?.(Number(frozen));
    r.render(Number(frozen));
    requestAnimationFrame(() => {
      r.render(Number(frozen));
      window.__ready = true;
    });
    return;
  }
  attachCameraControls(ctx.canvas, cam);
  const speed = Number(params.get('speed') ?? 1);
  const loop = createFrameLoop((clock) => {
    pose?.(clock.fxTime * speed);
    r.updateFx(clock.fxDt);
    r.render(clock.fxTime);
    if (clock.frame === 3) window.__ready = true;
  });
  loop.start();
}
