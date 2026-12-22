// 引擎测试页 · 形变和衣柜：拖滑杆捏脸、调身材，换发型和衣服，染色。
// 用来看 @dream/anim 的 applyShapes 和 dress（wardrobe.ts）在真的渲染器里什么样。
// 文件从仓库的 .cache/ 下读（开发服务器把它挂在 /cache/）。
// 参数：set=相对 .cache 的 wardrobe.json（一个角色拆成几件：同目录下每件一个 <件名>.wxm + <件名>.shapes）
//       或者 src=相对 .cache 的 .wxm（整个人一个文件；形变文件是同名的 .shapes），两个给一个
//       v=滑杆名:值,滑杆名:值…（值 -1…1）
//       wear=槽位:件名,槽位:（冒号后面空着 = 这个槽位不穿）  dye=件名.染色处:rrggbb,@组名:rrggbb,…（sRGB 十六进制；@hair 是所有头发）
//       pitch / yaw / dist / fov（角度制）相机  ty=看向多高（米）  t=秒（冻结时间，截图用；这时不出面板）
//       clip=相对 .cache 的 .wxm 放一段动作  clipname=片段名  （髋的平移按腿长比例换算，和模型查看页一样）
//       panel=0 不出面板
// 面板改了什么都写回地址栏，所以一个样子就是一个地址。
import { computeSkinPalette, computeWorldMatrices, createPose, defaultLook, dress, lookItems, sampleClip, shapeSliders, wardrobeSlots, wrapClipTime, type Look, type Wardrobe } from '@dream/anim';
import { Renderer, attachCameraControls, buildEnvMap, createFrameLoop, createGpuContext, studioEnv, type Material, type Mesh, type SkinnedInstance } from '@dream/engine';
import { planeMesh } from '@dream/engine/testkit';
import { decodeModel, decodeShapes } from '@dream/format';
import type { ClipData, MeshData, ShapeSet, SkeletonData, Vec3 } from '@dream/format';
import type { PageContext } from '../main';

export const title = '引擎 · 形变和衣柜（捏脸、身材、换装、染色）';

const deg = (v: number): number => (v * Math.PI) / 180;
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encode = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const fromHex = (hex: string): [number, number, number] => [0, 2, 4].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
const toHex = (c: readonly number[]): string => c.map((x) => Math.round(Math.max(0, Math.min(1, encode(x))) * 255).toString(16).padStart(2, '0')).join('');

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx;
  const fail = (m: string): void => {
    ctx.setMessage(m);
    window.__error = m;
  };
  const get = async (rel: string): Promise<Uint8Array | null> => {
    const res = await fetch(`/cache/${rel}`);
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  };
  // —— 清单：拆成几件的读 wardrobe.json；整个人一个文件的当成只有身体的衣柜 ——
  const setSrc = params.get('set');
  const src = params.get('src');
  let wardrobe: Wardrobe;
  let dir = '';
  if (setSrc) {
    const bytes = await get(setSrc);
    if (!bytes) return fail(`读不到 .cache/${setSrc}`);
    wardrobe = JSON.parse(new TextDecoder().decode(bytes)) as Wardrobe;
    dir = setSrc.replace(/[^/]*$/, '');
  } else if (src) {
    const id = src.replace(/^.*\//, '').replace(/\.wxm$/, '');
    dir = src.replace(/[^/]*$/, '');
    wardrobe = { name: id, height: 1.75, zones: [], items: { [id]: { slot: 'body', parts: [], covers: [], default: true, dyes: {}, tints: {} } } };
  } else return fail('要给 set=相对 .cache 的 wardrobe.json，或者 src=相对 .cache 的 .wxm');

  // —— 样子 ——
  const look: Look = defaultLook(wardrobe);
  for (const item of (params.get('v') ?? '').split(',')) {
    const [name, v] = item.split(':');
    if (name && v !== undefined && Number.isFinite(Number(v))) look.shapes[name] = Number(v);
  }
  for (const item of (params.get('wear') ?? '').split(',')) {
    const [slot, id] = item.split(':');
    if (slot && id !== undefined) look.wear[slot] = id;
  }
  for (const item of (params.get('dye') ?? '').split(',')) {
    const [name, hex] = item.split(':');
    if (name && hex && /^[0-9a-f]{6}$/i.test(hex)) (look.dyes as Record<string, [number, number, number]>)[name] = fromHex(hex);
  }

  const gpu = await createGpuContext(ctx.canvas);
  const r = await Renderer.create(gpu, { onError: fail });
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
  const sun: Vec3 = [Math.sin(deg(-40)) * Math.cos(deg(55)), Math.sin(deg(55)), Math.cos(deg(-40)) * Math.cos(deg(55))];
  r.light.direction = sun;
  r.light.color = [2.4, 2.25, 2.0];
  r.light.ambientSky = [0.16, 0.19, 0.25];
  r.light.ambientGround = [0.07, 0.065, 0.06];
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

  // —— 文件：用到哪一件才读哪一件；贴图、材质每件只上传一次，网格每改一次重建 ——
  interface Loaded {
    mesh: MeshData;
    set: ShapeSet;
    materials: Material[];
  }
  const files: Record<string, Loaded> = {};
  let baseSkeleton: SkeletonData | null = null;
  const load = async (id: string): Promise<void> => {
    if (files[id]) return;
    const [m, s] = await Promise.all([get(`${dir}${id}.wxm`), get(`${dir}${id}.shapes`)]);
    if (!m || !s) throw new Error(`读不到 .cache/${dir}${id}.wxm 或 .shapes`);
    const data = decodeModel(m);
    const mesh = data.meshes[0];
    if (!mesh || !data.skeleton) throw new Error(`${id}.wxm 没有网格或骨架`);
    for (const mat of data.materials) mat.outline = false;
    const up = await r.uploadModel({ ...data, meshes: [] });
    files[id] = { mesh, set: decodeShapes(s), materials: up.materials };
    if (wardrobe.items[id]!.slot === 'body') baseSkeleton = data.skeleton;
  };
  try {
    await Promise.all(lookItems(wardrobe, look).map(load));
  } catch (e) {
    return fail((e as Error).message);
  }
  const skel0 = baseSkeleton as SkeletonData | null;
  if (!skel0) return fail('没有读到身体');
  const nj = skel0.joints.length;

  let drawn: { mesh: Mesh; inst: SkinnedInstance }[] = [];
  let skeleton: SkeletonData = skel0;
  const palette = new Float32Array(nj * 16);
  for (let j = 0; j < nj; j++) palette.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], j * 16);
  const rebuild = (): void => {
    const d = dress(wardrobe, look, files, skel0);
    for (const x of drawn) x.inst.remove();
    for (const x of drawn) x.mesh.destroy();
    drawn = [];
    let tris = 0;
    for (const { item, mesh: data } of d.meshes) {
      if (data.indices.length === 0) continue;
      tris += data.indices.length / 3;
      const mesh = r.createMesh(data, files[item]!.materials);
      // 所有的件共用身体那一份关节矩阵
      const inst = r.addSkinned(mesh, drawn.length === 0 ? { jointCount: nj } : { sharePaletteWith: drawn[0]!.inst });
      drawn.push({ mesh, inst });
    }
    drawn[0]?.inst.setPalette(palette);
    skeleton = d.skeleton;
    ctx.setMessage(`${wardrobe.name} · ${d.meshes.length} 件 ${tris} 三角形 · 身高 ${d.height.toFixed(3)} 米`);
    (window as unknown as { __shapes?: unknown }).__shapes = { height: d.height, triangles: tris, look: JSON.parse(JSON.stringify(look)) };
  };
  rebuild();

  // —— 动作（可选）——
  let clip: ClipData | null = null;
  let clipSkeleton: SkeletonData | null = null;
  const clipSrc = params.get('clip');
  if (clipSrc !== null) {
    const bytes = await get(clipSrc);
    if (!bytes) return fail(`读不到 .cache/${clipSrc}`);
    const file = decodeModel(bytes);
    clip = (params.get('clipname') ? file.clips.find((c) => c.name === params.get('clipname')) : file.clips[0]) ?? null;
    clipSkeleton = file.skeleton ?? null;
    if (!clip) return fail(`.cache/${clipSrc} 里没有片段（有：${file.clips.map((c) => c.name).join('、') || '无'}）`);
  }
  const legOf = (s: SkeletonData): number => {
    let sum = 0;
    for (const name of ['calf_l', 'foot_l', 'calf_r', 'foot_r']) sum += Math.hypot(...(s.joints.find((j) => j.name === name)?.rest.t ?? [0, 0, 0]));
    return sum;
  };
  const hips = skel0.joints.findIndex((j) => j.name === 'hips');
  const world = new Float32Array(nj * 16);
  const pose = (time: number): void => {
    if (!clip || drawn.length === 0) return;
    // 骨架是按当前滑杆值重摆过的：片段照它采样，髋的平移按腿长比例换算
    const p = createPose(skeleton);
    sampleClip(skeleton, clip, clip.loop ? wrapClipTime(clip, time) : time % (clip.duration + 0.5), p);
    const hipsModel = skeleton.joints[hips]?.rest.t;
    const hipsFile = clipSkeleton?.joints[hips]?.rest.t;
    if (hipsModel && hipsFile && clipSkeleton) {
      const k = legOf(skeleton) / legOf(clipSkeleton);
      for (let c = 0; c < 3; c++) p.t[hips * 3 + c] = hipsModel[c]! + (p.t[hips * 3 + c]! - hipsFile[c]!) * k;
    }
    computeWorldMatrices(skeleton, p, world);
    computeSkinPalette(skeleton, world, palette);
    drawn[0]!.inst.setPalette(palette);
  };

  const ground = r.createMaterial({ name: 'ground', kind: 'pbr', baseColor: [0.22, 0.215, 0.21, 1], roughness: 0.75, outline: false });
  r.addStatic(r.createMesh(planeMesh('ground', 40), [ground]), { castShadow: false });
  r.shadow.bounds = { min: [-2.2, 0, -2.2], max: [2.2, 2.4, 2.2] };
  r.shadow.softRadius = 2;
  const cam = r.camera;
  cam.near = 0.05;
  cam.far = 200;
  cam.distance = Number(params.get('dist') ?? 5.6);
  cam.pitch = deg(Number(params.get('pitch') ?? 8));
  cam.yaw = deg(Number(params.get('yaw') ?? 25));
  cam.fov = deg(Number(params.get('fov') ?? 30));
  cam.target = [0, Number(params.get('ty') ?? 0.9), 0];

  await r.ready();
  const frozen = params.get('t');
  if (frozen !== null) {
    pose(Number(frozen));
    r.render(Number(frozen));
    requestAnimationFrame(() => {
      r.render(Number(frozen));
      window.__ready = true;
    });
    return;
  }

  // —— 面板 ——
  if (params.get('panel') !== '0') {
    const panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;top:0;right:0;bottom:0;width:270px;overflow-y:auto;background:rgba(16,17,20,.86);color:#ddd;font:12px/1.5 system-ui,sans-serif;padding:8px 10px;box-sizing:border-box';
    // 面板上的操作不要落到画布的相机控制上
    for (const ev of ['pointerdown', 'wheel']) panel.addEventListener(ev, (e) => e.stopPropagation());
    const sync = (): void => {
      const u = new URL(location.href);
      const put = (key: string, v: string): void => {
        if (v) u.searchParams.set(key, v);
        else u.searchParams.delete(key);
      };
      const base = defaultLook(wardrobe);
      put('v', Object.entries(look.shapes).filter(([, x]) => x !== 0).map(([k, x]) => `${k}:${x}`).join(','));
      put('wear', Object.entries(look.wear).filter(([k, x]) => x !== base.wear[k]).map(([k, x]) => `${k}:${x}`).join(','));
      put('dye', Object.entries(look.dyes).map(([k, c]) => `${k}:${toHex(c)}`).join(','));
      history.replaceState(null, '', u);
    };
    let pending = false;
    const changed = (): void => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        rebuild();
        sync();
      });
    };
    const head = (text: string, into: HTMLElement = panel): void => {
      const h = document.createElement('div');
      h.textContent = text;
      h.style.cssText = 'margin:8px 0 2px;color:#fff;font-weight:600';
      into.append(h);
    };
    const row = (label: string, control: HTMLElement, into: HTMLElement): void => {
      const el = document.createElement('label');
      el.style.cssText = 'display:flex;align-items:center;gap:6px';
      const name = document.createElement('span');
      name.textContent = label;
      name.style.cssText = 'flex:0 0 92px;overflow:hidden;text-overflow:ellipsis';
      control.style.cssText += ';flex:1;min-width:0';
      el.append(name, control);
      into.append(el);
    };
    // 穿什么、染什么色：换了件之后染色的行跟着重排
    const wearBox = document.createElement('div');
    const drawWear = (): void => {
      wearBox.replaceChildren();
      const slots = wardrobeSlots(wardrobe);
      if (slots.length) head('穿着', wearBox);
      for (const { slot, items } of slots) {
        const select = document.createElement('select');
        for (const id of ['', ...items]) {
          const o = document.createElement('option');
          o.value = id;
          o.textContent = id || '（不穿）';
          select.append(o);
        }
        select.value = look.wear[slot] ?? '';
        select.onchange = () => {
          look.wear[slot] = select.value;
          void Promise.all(lookItems(wardrobe, look).map(load)).then(() => {
            drawWear();
            changed();
          }, (e: Error) => fail(e.message));
        };
        row(slot, select, wearBox);
      }
      // 染色：同一组的（头发）一个色块，其余每处一个
      const dyes = new Map<string, readonly number[]>();
      for (const id of lookItems(wardrobe, look)) {
        for (const [name, dye] of Object.entries(wardrobe.items[id]!.dyes)) {
          const key = dye.group ? `@${dye.group}` : `${id}.${name}`;
          if (!dyes.has(key)) dyes.set(key, dye.color);
        }
      }
      if (dyes.size) head('染色', wearBox);
      for (const [key, color] of dyes) {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = `#${toHex(look.dyes[key] ?? color)}`;
        input.oninput = () => {
          (look.dyes as Record<string, [number, number, number]>)[key] = fromHex(input.value.slice(1));
          changed();
        };
        row(key, input, wearBox);
      }
    };
    drawWear();
    panel.append(wearBox);
    const inputs: HTMLInputElement[] = [];
    const reset = document.createElement('button');
    reset.textContent = '滑杆全部归零';
    reset.style.marginTop = '8px';
    reset.onclick = () => {
      for (const k of Object.keys(look.shapes)) delete look.shapes[k];
      for (const i of inputs) i.value = '0';
      changed();
    };
    panel.append(reset);
    head('滑杆');
    const bodySet = files[lookItems(wardrobe, look)[0]!]!.set;
    for (const sl of shapeSliders(bodySet)) {
      const input = document.createElement('input');
      input.type = 'range';
      input.min = sl.neg >= 0 ? '-1' : '0';
      input.max = sl.pos >= 0 ? '1' : '0';
      input.step = '0.05';
      input.value = String(look.shapes[sl.name] ?? 0);
      input.oninput = () => {
        look.shapes[sl.name] = Number(input.value);
        changed();
      };
      inputs.push(input);
      row(sl.name, input, panel);
    }
    document.body.append(panel);
  }

  attachCameraControls(ctx.canvas, cam);
  const loop = createFrameLoop((clock) => {
    pose(clock.fxTime);
    r.updateFx(clock.fxDt);
    r.render(clock.fxTime);
    if (clock.frame === 3) window.__ready = true;
  });
  loop.start();
}
