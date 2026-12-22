// 引擎测试页 · 人群：N 个会动的人在一块场地里乱走，俯视镜头。量"几百上千个只放一两个循环片段的小怪"CPU 和显卡各花在哪。
// 参数：n=人数（缺省 300）
//       mode=each   每个人每帧自己采样片段、自己算蒙皮矩阵（现在游戏里的做法）
//            shared 按相位分 k 档（k=，缺省 16），每档每帧算一份，同档的人共用（@dream/anim 的 PhaseBank + sharePaletteWith）
//            rigid  不蒙皮：刚体网格，只靠实例矩阵上下颠（下限）
//            half   同 each，但离场地中心超过 far=（米，缺省 10）的人隔帧才更新动画
//       body=figure（缺省，测试小人，7 个关节）| mannequin（标准人形骨架的人台，45 个关节）| swordsman（.cache/models/swordsman.wxm，45 个关节）
//       shadow=0|1（缺省 1）  shadowRes=阴影图边长  cascades=2…4 阴影分成几张级联  outline=0|1|hull|edge|mixed（缺省 1 = 渲染器的缺省）
//       lights=N 撒 N 盏点光（最多 r.lights.max = 2048）  lightgrid=0 不分格（对照）
//       samples= compact= ratio= compress=（各页共用，见 main.ts 的 rendererOptions）
//       q=auto|low|mid|high 画质档（不给 = 不用，和原来一样；另认 sr= rt= dr=，见 main.ts 的 pageQuality）：状态行写档和此刻的 3D 像素比
//        t=秒（冻结，截图用）  arena=场地半宽（米，缺省 20）
// 读数挂在 window.__crowd：reset() 清零重新攒，summary() 给各项的平均 / p50 / p99（毫秒）、每帧上传的字节、绘制次数、三角形。
// CPU 的分项：sample 采样片段 · palette 世界矩阵 + 蒙皮矩阵 · feed 写进渲染器的副本（setPalette、setMatrix）·
//             upload render 里的 writeBuffer · render 其余的 render（剔除、编命令、提交）· other 走位
import { Renderer, createFrameLoop, createGpuContext } from '@dream/engine';
import type { Material, Mesh, SkinnedInstance, Instance } from '@dream/engine';
import { skinnedFigure } from '@dream/engine/testkit';
import { PhaseBank, buildHumanoid, computeSkinPalette, computeWorldMatrices, createPose, rigFromSkeleton, sampleClip } from '@dream/anim';
import type { Pose } from '@dream/anim';
import { run as runClip } from '@dream/anim/moves/locomotion';
import { buildMannequin } from '@dream/procgen/mannequin';
import { decodeModel } from '@dream/format';
import type { ClipData, MeshData, SkeletonData } from '@dream/format';
import { pageQuality, rendererOptions } from '../main';
import type { PageContext } from '../main';

export const title = '引擎 · 人群压测';

type Mode = 'each' | 'shared' | 'rigid' | 'half';
const COLUMNS = ['sample', 'palette', 'feed', 'upload', 'render', 'other', 'total', 'interval'] as const;
type Column = (typeof COLUMNS)[number];

interface CrowdApi {
  config: Record<string, unknown>;
  reset(): void;
  summary(): unknown;
}
declare global {
  interface Window {
    __crowd?: CrowdApi;
    /** check=1：共用调色板的自检（借着的块不被回收、usePalette 换借、最后一个借的人走了才回收）；每条是一句话，全过为空 */
    __crowdCheck?: string[];
  }
}

// 几种小怪：同一个网格染不同的色
const TINTS: [number, number, number][] = [
  [0.85, 0.32, 0.25],
  [0.3, 0.55, 0.85],
  [0.45, 0.75, 0.35],
  [0.85, 0.7, 0.3],
  [0.65, 0.4, 0.8],
];

// ───────────── 测试小人的骨架和走路片段（小人自己只有 poseFigure，没有骨架；这里照它的支点搭一副） ─────────────

const FIGURE_PIVOTS: [number, number, number][] = [
  [0, 0.86, 0],
  [0, 0.86, 0],
  [0, 1.46, 0],
  [0.3, 1.36, 0],
  [-0.3, 1.36, 0],
  [0.11, 0.86, 0],
  [-0.11, 0.86, 0],
];
const FIGURE_PARENTS = [-1, 0, 1, 1, 1, 0, 0];

function figureSkeleton(): SkeletonData {
  const names = ['hips', 'torso', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r'];
  const inverseBind = new Float32Array(16 * names.length);
  const joints = names.map((name, j) => {
    const p = FIGURE_PIVOTS[j]!;
    const parent = FIGURE_PARENTS[j]!;
    const q = parent < 0 ? [0, 0, 0] : FIGURE_PIVOTS[parent]!;
    inverseBind.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], j * 16);
    return { name, parent, rest: { t: [p[0] - q[0]!, p[1] - q[1]!, p[2] - q[2]!] as [number, number, number], r: [0, 0, 0, 1] as [number, number, number, number], s: [1, 1, 1] as [number, number, number] } };
  });
  return { name: 'figure', joints, inverseBind, sockets: [] };
}

/** 走路循环：0.8 秒，腿和胳膊反相摆，髋上下颠 */
function figureWalk(): ClipData {
  const keys = 17;
  const duration = 0.8;
  const times = new Float32Array(keys);
  for (let i = 0; i < keys; i++) times[i] = (duration * i) / (keys - 1);
  const swing = (amp: number, shift: number, bias = 0): Float32Array => {
    const v = new Float32Array(keys * 4);
    for (let i = 0; i < keys; i++) {
      const a = bias + amp * Math.sin(((i / (keys - 1)) + shift) * Math.PI * 2);
      v.set([Math.sin(a / 2), 0, 0, Math.cos(a / 2)], i * 4);
    }
    return v;
  };
  const hipsT = new Float32Array(keys * 3);
  for (let i = 0; i < keys; i++) hipsT.set([0, 0.86 + 0.04 * Math.cos((i / (keys - 1)) * Math.PI * 4), 0], i * 3);
  const r = (values: Float32Array) => ({ times, values });
  return {
    name: 'figure-walk',
    duration,
    loop: true,
    markers: [],
    tracks: [
      { joint: 0, t: { times, values: hipsT } },
      { joint: 1, r: r(swing(0.05, 0.25, 0.12)) },
      { joint: 2, r: r(swing(0.06, 0.5)) },
      { joint: 3, r: r(swing(0.6, 0.5)) },
      { joint: 4, r: r(swing(0.6, 0)) },
      { joint: 5, r: r(swing(0.55, 0)) },
      { joint: 6, r: r(swing(0.55, 0.5)) },
    ],
  };
}

/** 去掉蒙皮数据：刚体模式用 */
function rigidCopy(data: MeshData): MeshData {
  const copy = { ...data, name: `${data.name}-rigid` };
  delete copy.joints;
  delete copy.weights;
  return copy;
}

interface Body {
  mesh: MeshData;
  skeleton: SkeletonData;
  clip: ClipData;
  meshFor(r: Renderer, rigid: boolean): Mesh;
}

async function loadBody(r: Renderer, kind: string): Promise<Body> {
  const toon = r.createMaterial({ name: 'crowd', kind: 'toon', baseColor: [1, 1, 1, 1] });
  const cache = new Map<boolean, Mesh>();
  const make = (data: MeshData, materials: Material[]) => (rr: Renderer, rigid: boolean): Mesh => {
    let m = cache.get(rigid);
    if (!m) cache.set(rigid, (m = rr.createMesh(rigid ? rigidCopy(data) : data, materials)));
    return m;
  };
  if (kind === 'figure') {
    const fig = skinnedFigure([1, 1, 1, 1], 'crowd-figure');
    const skeleton = figureSkeleton();
    return { mesh: fig.mesh, skeleton, clip: figureWalk(), meshFor: make(fig.mesh, [toon]) };
  }
  if (kind === 'mannequin') {
    const rig = buildHumanoid();
    const mesh = buildMannequin(rig.skeleton);
    return { mesh, skeleton: rig.skeleton, clip: runClip(rig, 'run', false).build(), meshFor: make(mesh, [toon]) };
  }
  // 真的绑好骨骼的模型：资产管线出的 .wxm，骨架就是标准人形
  const res = await fetch(`/cache/models/${kind}.wxm`);
  if (!res.ok) throw new Error(`读不到 .cache/models/${kind}.wxm（${res.status}）`);
  const data = decodeModel(new Uint8Array(await res.arrayBuffer()));
  if (!data.skeleton) throw new Error(`${kind}.wxm 没有骨架`);
  const rig = rigFromSkeleton(data.skeleton);
  const model = await r.uploadModel({ ...data, meshes: [] });
  const mesh = data.meshes[0]!;
  return { mesh, skeleton: data.skeleton, clip: runClip(rig, 'run', false).build(), meshFor: make(mesh, model.materials) };
}

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx;
  const n = Math.max(1, Number(params.get('n') ?? 300));
  const mode = (params.get('mode') ?? 'each') as Mode;
  if (!['each', 'shared', 'rigid', 'half'].includes(mode)) throw new Error(`mode 只能是 each / shared / rigid / half：${mode}`);
  const k = Math.max(1, Number(params.get('k') ?? 16));
  const far = Number(params.get('far') ?? 10);
  const arena = Number(params.get('arena') ?? 20);
  const bodyKind = params.get('body') ?? 'figure';
  const frozen = params.get('t');

  const quality = pageQuality(params);
  const gpu = await createGpuContext(ctx.canvas);
  const r = await Renderer.create(gpu, {
    ...rendererOptions(ctx.params),
    ...quality?.options,
    onError: (m) => {
      window.__error = m;
      ctx.setMessage(m);
    },
  });
  window.__stats = () => r.stats;
  r.shadow.enabled = params.get('shadow') !== '0';
  const outline = params.get('outline');
  if (outline === '0') r.outline.mode = 'none';
  else if (outline === 'hull' || outline === 'edge' || outline === 'mixed') r.outline.mode = outline;
  const shadowRes = Number(params.get('shadowRes') ?? '');
  if (shadowRes > 0) r.shadow.resolution = shadowRes;
  const cascades = Number(params.get('cascades') ?? 1);
  if (cascades === 2 || cascades === 3 || cascades === 4) r.shadow.cascades = cascades;
  // 点光：lights=N 在场地里撒 N 盏（位置和半径按序号定，每次一样）；lightgrid=0 不分格（每个像素算全部的灯，对照用）
  const lightCount = Math.max(0, Math.min(r.lights.max, Number(params.get('lights') ?? 0)));
  for (let i = 0; i < lightCount; i++) {
    const a = i * 2.399963;
    const d = arena * 0.75 * Math.sqrt((i + 0.5) / lightCount);
    const hue = [[1, 0.62, 0.3], [0.45, 0.7, 1], [1, 0.4, 0.5], [0.6, 1, 0.55]][i % 4] as [number, number, number];
    r.lights.add({ position: [Math.cos(a) * d, 1.4, Math.sin(a) * d], color: hue, intensity: 1.6, radius: 4 + (i % 3) * 1.5 });
  }
  if (params.get('lightgrid') === '0') r.lights.grid = false;
  r.addGroundPlane({ size: arena * 4 });
  const cam = r.camera;
  cam.pitch = (60 * Math.PI) / 180;
  cam.distance = arena * 2.3;
  cam.far = arena * 8;
  cam.target = [0, 0, 0];

  // 上传的账：render 里每次 writeBuffer 的时间和字节，按缓冲的名字分
  const queue = gpu.device.queue;
  const write = queue.writeBuffer.bind(queue);
  const bytes = new Map<string, number>();
  let uploadMs = 0;
  queue.writeBuffer = ((buffer: GPUBuffer, offset: number, data: BufferSource | ArrayBufferView, dataOffset?: number, size?: number): void => {
    const t = performance.now();
    (write as (...a: unknown[]) => void)(buffer, offset, data, dataOffset, size);
    uploadMs += performance.now() - t;
    const per = ArrayBuffer.isView(data) ? ((data as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1) : 1;
    const len = ArrayBuffer.isView(data) ? data.byteLength / per : (data as ArrayBuffer).byteLength;
    const b = (size ?? len - (dataOffset ?? 0)) * per;
    bytes.set(buffer.label, (bytes.get(buffer.label) ?? 0) + b);
  }) as typeof queue.writeBuffer;

  const body = await loadBody(r, bodyKind);
  const skeleton = body.skeleton;
  const clip = body.clip;
  const J = skeleton.joints.length;
  const rigid = mode === 'rigid';
  const mesh = body.meshFor(r, rigid);

  // check=1：共用调色板的自检（渲染器这一段没有 Node 里的测试台，在真的渲染器上查）
  if (params.get('check') === '1') {
    const bad: string[] = [];
    const want = (ok: boolean, what: string): void => void (ok ? 0 : bad.push(what));
    const a = r.addSkinned(mesh, { jointCount: J });
    const s1 = r.addSkinned(mesh, { sharePaletteWith: a });
    const s2 = r.addSkinned(mesh, { sharePaletteWith: a });
    a.remove();
    // 主人删了、还有人借着：这一块不能给新来的
    const b = r.addSkinned(mesh, { jointCount: J });
    want(b.jointOffset !== s1.jointOffset, '主人删了之后，借着的那一块被新实例拿走了');
    s1.usePalette(b);
    want(s1.jointOffset === b.jointOffset, 'usePalette 之后没有指到新的那一块');
    const c = r.addSkinned(mesh, { jointCount: J });
    want(c.jointOffset !== s2.jointOffset, '还有一个借着，旧的那一块就被回收了');
    const old = s2.jointOffset;
    s2.remove();
    // 最后一个借的人走了：旧的那一块回收，下一个新实例拿到它
    const d = r.addSkinned(mesh, { jointCount: J });
    want(d.jointOffset === old, '最后一个借的人走了，旧的那一块没有回收');
    let threw = false;
    try {
      b.usePalette(c);
    } catch {
      threw = true;
    }
    want(threw, '自己有调色板的实例 usePalette 没有报错');
    for (const x of [s1, b, c, d]) x.remove();
    window.__crowdCheck = bad;
    if (bad.length > 0) window.__error = `共用调色板的自检没过：${bad.join('；')}`;
  }

  // 共享模式：持有者先建（关节矩阵挨在一起），不画
  const bank = mode === 'shared' ? new PhaseBank(skeleton, clip, k) : null;
  const holders: SkinnedInstance[] = [];
  if (bank) {
    for (let i = 0; i < bank.count; i++) {
      const h = r.addSkinned(mesh, { jointCount: J });
      h.visible = false;
      holders.push(h);
    }
  }

  // 每个人：位置、朝向、目标点、相位
  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const heading = new Float32Array(n);
  const tx = new Float32Array(n);
  const tz = new Float32Array(n);
  const phase = new Float32Array(n);
  let seed = 12345;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const depth = arena * 0.6;
  const instances: Instance[] = [];
  const poses: Pose[] = [];
  const palettes: Float32Array[] = [];
  for (let i = 0; i < n; i++) {
    x[i] = (rand() * 2 - 1) * arena;
    z[i] = (rand() * 2 - 1) * depth;
    tx[i] = (rand() * 2 - 1) * arena;
    tz[i] = (rand() * 2 - 1) * depth;
    phase[i] = rand() * clip.duration;
    const tint = TINTS[i % TINTS.length]!;
    let inst: Instance;
    if (rigid) inst = r.addStatic(mesh, { tint, outline: 'hull', rim: true });
    else if (bank) inst = r.addSkinned(mesh, { sharePaletteWith: holders[bank.bucketOf(phase[i]!)]!, tint });
    else {
      inst = r.addSkinned(mesh, { jointCount: J, tint });
      poses.push(createPose(skeleton));
      palettes.push(new Float32Array(J * 16));
    }
    instances.push(inst);
  }
  const world = new Float32Array(J * 16);
  const matrix = new Float32Array(16);
  matrix[15] = 1;
  const SPEED = 1.6;

  // 读数：每帧一条
  const cols: Record<Column, number[]> = Object.fromEntries(COLUMNS.map((c) => [c, [] as number[]])) as Record<Column, number[]>;
  const gpuMs: number[] = [];
  const upBytes: Record<string, number[]> = {};
  let draws = 0;
  let shadowDraws = 0;
  let tris = 0;
  let frames = 0;
  let lastGpu = -1;
  const reset = (): void => {
    for (const c of COLUMNS) cols[c].length = 0;
    gpuMs.length = 0;
    for (const key of Object.keys(upBytes)) delete upBytes[key];
    frames = 0;
  };
  const stat = (xs: number[]): { avg: number; p50: number; p99: number } => {
    if (xs.length === 0) return { avg: 0, p50: 0, p99: 0 };
    const s = [...xs].sort((a, b) => a - b);
    const at = (q: number): number => s[Math.min(s.length - 1, Math.floor(s.length * q))]!;
    return { avg: xs.reduce((a, b) => a + b, 0) / xs.length, p50: at(0.5), p99: at(0.99) };
  };
  const config = { n, mode, k: bank ? bank.count : null, far: mode === 'half' ? far : null, body: bodyKind, joints: J, meshTriangles: body.mesh.indices.length / 3, shadow: r.shadow.enabled, outline: r.outline.mode, timestamps: gpu.device.features.has('timestamp-query') };
  const summary = (): unknown => ({
    config,
    frames,
    cpu: Object.fromEntries(COLUMNS.map((c) => [c, stat(cols[c])])),
    gpu: { ...stat(gpuMs), samples: gpuMs.length },
    uploadBytesPerFrame: Object.fromEntries(Object.entries(upBytes).map(([key, xs]) => [key, Math.round(stat(xs).avg)])),
    drawCalls: draws,
    shadowDraws,
    triangles: tris,
  });
  window.__crowd = { config, reset, summary };

  let lastNow = 0;
  let frameMs: number | undefined;
  const step = (time: number, dt: number, frame: number): void => {
    const t0 = performance.now();
    // 走位：朝目标点走，到了换一个
    for (let i = 0; i < n; i++) {
      const dx = tx[i]! - x[i]!;
      const dz = tz[i]! - z[i]!;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < 0.5) {
        tx[i] = (rand() * 2 - 1) * arena;
        tz[i] = (rand() * 2 - 1) * depth;
        continue;
      }
      const s = Math.min(d, SPEED * dt) / d;
      x[i] = x[i]! + dx * s;
      z[i] = z[i]! + dz * s;
      heading[i] = Math.atan2(dx, dz);
    }
    const t1 = performance.now();
    let t2 = t1;
    // 动画
    if (mode === 'each' || mode === 'half') {
      for (let i = 0; i < n; i++) {
        if (mode === 'half' && (i + frame) & 1 && x[i]! * x[i]! + z[i]! * z[i]! > far * far) continue;
        sampleClip(skeleton, clip, time + phase[i]!, poses[i]!);
      }
      t2 = performance.now();
      for (let i = 0; i < n; i++) {
        if (mode === 'half' && (i + frame) & 1 && x[i]! * x[i]! + z[i]! * z[i]! > far * far) continue;
        computeWorldMatrices(skeleton, poses[i]!, world);
        computeSkinPalette(skeleton, world, palettes[i]!);
      }
    } else if (bank) {
      // 采样和算矩阵在 bank.update 里一起做，记在 palette 那一项
      bank.update(time);
    }
    const t3 = performance.now();
    // 写进渲染器的副本
    if (bank) for (let i = 0; i < holders.length; i++) holders[i]!.setPalette(bank.palette(i));
    for (let i = 0; i < n; i++) {
      const inst = instances[i]!;
      if (mode === 'each' || (mode === 'half' && !((i + frame) & 1 && x[i]! * x[i]! + z[i]! * z[i]! > far * far))) (inst as SkinnedInstance).setPalette(palettes[i]!);
      const h = heading[i]!;
      const c = Math.cos(h);
      const s = Math.sin(h);
      matrix[0] = c;
      matrix[2] = -s;
      matrix[5] = 1;
      matrix[8] = s;
      matrix[10] = c;
      matrix[12] = x[i]!;
      matrix[13] = rigid ? 0.06 * Math.abs(Math.sin((time + phase[i]!) * 7.85)) : 0;
      matrix[14] = z[i]!;
      inst.setMatrix(matrix);
    }
    const t4 = performance.now();
    uploadMs = 0;
    bytes.clear();
    quality?.frame(r, ctx.canvas.clientWidth, ctx.canvas.clientHeight, frameMs);
    r.render(time);
    quality?.rendered(r);
    const t5 = performance.now();
    if (frozen !== null) {
      if (quality !== null) ctx.setMessage(`画质 ${quality.label()}`);
      return;
    }
    frames++;
    cols.other.push(t1 - t0);
    cols.sample.push(t2 - t1);
    cols.palette.push(t3 - t2);
    cols.feed.push(t4 - t3);
    cols.upload.push(uploadMs);
    cols.render.push(t5 - t4 - uploadMs);
    cols.total.push(t5 - t0);
    for (const [key, b] of bytes) (upBytes[key] ??= []).push(b);
    const st = r.stats;
    draws = st.drawCalls;
    shadowDraws = st.shadowDraws;
    tris = st.triangles;
    if (st.gpuSampleMs !== null && st.gpuSamples !== lastGpu) {
      lastGpu = st.gpuSamples;
      gpuMs.push(st.gpuSampleMs);
    }
    if (frame % 30 === 0) {
      const last = (c: Column): string => {
        const xs = cols[c].slice(-120);
        return (xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)).toFixed(2);
      };
      const g = gpuMs.slice(-30);
      const jb = (upBytes.joints?.at(-1) ?? 0) / 1024;
      ctx.setMessage(
        `${bodyKind} × ${n} · ${mode}${bank ? ` k=${bank.count}` : ''} · ${J} 关节 · 绘制 ${draws}（阴影 ${shadowDraws}）· ${(tris / 1e6).toFixed(2)} M 三角形\n` +
          `CPU 毫秒：采样 ${last('sample')} · 矩阵 ${last('palette')} · 写副本 ${last('feed')} · 上传 ${last('upload')}（关节 ${jb.toFixed(0)} KB）· render ${last('render')} · 走位 ${last('other')} · 合计 ${last('total')}\n` +
          `帧间隔 ${last('interval')} ms · 显卡 ${g.length ? (g.reduce((a, b) => a + b, 0) / g.length).toFixed(2) : '—'} ms` +
          (quality !== null ? `\n画质 ${quality.label()}` : ''),
      );
    }
  };

  await r.ready();
  if (frozen !== null) {
    step(Number(frozen), 0, 0);
    requestAnimationFrame(() => {
      step(Number(frozen), 0, 1);
      window.__ready = true;
    });
    return;
  }
  const loop = createFrameLoop((clock) => {
    const now = performance.now();
    if (lastNow > 0) cols.interval.push(now - lastNow);
    frameMs = lastNow > 0 ? now - lastNow : undefined;
    lastNow = now;
    step(clock.time, clock.dt, clock.frame);
    if (clock.frame === 3) window.__ready = true;
  });
  loop.start();
}
