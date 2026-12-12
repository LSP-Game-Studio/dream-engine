// 引擎测试页 · 程序化反馈（@dream/anim 的 feedback）：没有片段，只靠实例矩阵、闪和溶解做出来的手感。
// 从后往前四排：
//   1 走法：walk（测试小人）、hop（团子）、waddle（土豆）、float（蝙蝠）、scuttle（甲虫）、charge（方块），各自绕一个圈走，走一阵停一下
//   2 受击：五个身体轮流挨子弹，方向一直在变；最右边的一下挨三发（叠加不抖）；再两个做前摇 → 扑出
//   3 生死：四个身体轮流出生（弹出 / 掉落交替）再死（pop、shrink、squashFlat、flyAway）
//   4 右边：一个主人带六件绕身的兵器（三把近战挥、三把远程开枪后坐），打周围几个会动的靶子；左边：一个主人把掉在地上的东西吸过来
// 参数：t=秒（从 0 按 1/60 秒一步确定地推到这一刻，冻结，截图用）
//       n=个数：压测，换成 n 个乱蹦的团子（隔帧有几个挨打），状态栏显示反馈层每帧花的 CPU（不加 bare=1 才看得见）
//       dist / pitch / yaw（角度制）/ tx / tz（看向哪，米）相机；例如看第一排的特写：dist=8,tx=-4.5,tz=-4.6
import { Renderer, attachCameraControls, createFrameLoop, createGpuContext } from '@dream/engine';
import type { Instance, Mesh, SkinnedInstance } from '@dream/engine';
import { MeshBuilder, addBox, addCylinder, addSphere, planeMesh, poseFigure, skinnedFigure } from '@dream/engine/testkit';
import {
  aimSlot,
  composeBodyMatrix,
  createBodyPose,
  createFeedbackBody,
  createMagnet,
  createOrbit,
  hitBody,
  idleItem,
  killBody,
  kickSlot,
  releaseBody,
  resetBodyPose,
  resetMagnet,
  spawnBody,
  stepFeedbackBody,
  stepMagnet,
  stepOrbit,
  swingSlot,
  windupBody,
} from '@dream/anim';
import type { DeathStyle, FeedbackBody, GaitStyle } from '@dream/anim';
import type { MeshData, Rgba } from '@dream/format';
import { mat4 } from 'wgpu-matrix';
import { rendererOptions } from '../main';
import type { PageContext } from '../main';

export const title = '引擎 · 程序化反馈（走法、受击、生死、绕身兵器、拾取）';

const deg = (v: number): number => (v * Math.PI) / 180;
const WHITE: Rgba = [1, 1, 1, 1];
const DT = 1 / 60;

/** 这一帧（(t − dt, t]）有没有跨过 k·period + at 这个时刻。按跨过算而不是按"相位 < dt"算：浮点取余不会漏掉 */
function crossed(t: number, dt: number, period: number, at: number): boolean {
  return Math.floor((t - at) / period) > Math.floor((t - dt - at) / period);
}

/** 一个身体：反馈状态 + 实例 + 底座位置、朝向 */
interface Body {
  fb: FeedbackBody;
  inst: Instance;
  x: number;
  z: number;
  facing: number;
  scale: number;
  /** 蒙皮小人：按步态摆手脚 */
  figure?: SkinnedInstance;
}

// ───────────── 网格：原点都在底 ─────────────

function blob(): MeshData {
  const b = new MeshBuilder();
  addSphere(b, 0.4, 20, 14, WHITE, { baseAo: 0.6 }, [0, 0.4, 0]);
  // 两只眼睛：看得出朝向和扭转
  addSphere(b, 0.07, 8, 6, [0.08, 0.08, 0.1, 1], {}, [0.14, 0.52, 0.33]);
  addSphere(b, 0.07, 8, 6, [0.08, 0.08, 0.1, 1], {}, [-0.14, 0.52, 0.33]);
  return b.build('blob');
}

function potato(): MeshData {
  const b = new MeshBuilder();
  addCylinder(b, 0.3, 0.75, 16, WHITE, { radiusTop: 0.22, baseAo: 0.6 });
  addSphere(b, 0.22, 16, 10, WHITE, {}, [0, 0.75, 0]);
  addSphere(b, 0.06, 8, 6, [0.08, 0.08, 0.1, 1], {}, [0.1, 0.8, 0.19]);
  addSphere(b, 0.06, 8, 6, [0.08, 0.08, 0.1, 1], {}, [-0.1, 0.8, 0.19]);
  return b.build('potato');
}

function bat(): MeshData {
  const b = new MeshBuilder();
  addSphere(b, 0.25, 16, 12, WHITE, { baseAo: 0.7 }, [0, 0.25, 0]);
  addBox(b, 0.42, 0.04, 0.26, [0.7, 0.7, 0.75, 1], {}, [0.38, 0.3, -0.02]);
  addBox(b, 0.42, 0.04, 0.26, [0.7, 0.7, 0.75, 1], {}, [-0.38, 0.3, -0.02]);
  addSphere(b, 0.05, 8, 6, [1, 0.9, 0.3, 1], {}, [0.09, 0.33, 0.21]);
  addSphere(b, 0.05, 8, 6, [1, 0.9, 0.3, 1], {}, [-0.09, 0.33, 0.21]);
  return b.build('bat');
}

function beetle(): MeshData {
  const b = new MeshBuilder();
  addBox(b, 0.5, 0.22, 0.62, WHITE, { baseAo: 0.6 });
  addBox(b, 0.3, 0.16, 0.2, [0.25, 0.25, 0.28, 1], {}, [0, 0.02, 0.38]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) addBox(b, 0.22, 0.04, 0.04, [0.15, 0.15, 0.17, 1], {}, [s * 0.32, 0.02, k * 0.2]);
  return b.build('beetle');
}

function brick(): MeshData {
  const b = new MeshBuilder();
  addBox(b, 0.6, 0.55, 0.7, WHITE, { baseAo: 0.6 });
  addBox(b, 0.12, 0.12, 0.2, [0.9, 0.9, 0.85, 1], {}, [0.2, 0.32, 0.4]);
  addBox(b, 0.12, 0.12, 0.2, [0.9, 0.9, 0.85, 1], {}, [-0.2, 0.32, 0.4]);
  return b.build('brick');
}

function gem(): MeshData {
  const b = new MeshBuilder();
  addCylinder(b, 0.12, 0.14, 6, WHITE, { radiusTop: 0, smooth: false });
  addCylinder(b, 0.001, 0.1, 6, WHITE, { radiusTop: 0.12, smooth: false }, [0, -0.1, 0]);
  return b.build('gem');
}

export async function run(ctx: PageContext): Promise<void> {
  const { params } = ctx;
  const gpu = await createGpuContext(ctx.canvas);
  const r = await Renderer.create(gpu, {
    ...rendererOptions(ctx.params),
    onError: (m) => {
      window.__error = m;
      ctx.setMessage(m);
    },
  });
  window.__stats = () => r.stats;
  r.post.paper = 0;
  r.fog.opacity = 0;
  const groundMat = r.createMaterial({ name: 'ground', kind: 'ground', baseColor: [0.55, 0.52, 0.46, 1] });
  r.addStatic(r.createMesh(planeMesh('ground', 80), [groundMat]), { castShadow: false, terrain: true });
  const toon = r.createMaterial({ name: 'body', kind: 'toon', baseColor: [1, 1, 1, 1] });
  const mesh = (d: MeshData): Mesh => r.createMesh(d, [toon]);

  const stress = params.get('n') !== null ? Math.max(1, Number(params.get('n'))) : 0;
  const cam = r.camera;
  cam.pitch = deg(Number(params.get('pitch') ?? 42));
  cam.yaw = deg(Number(params.get('yaw') ?? 0));
  cam.fov = deg(30);
  cam.distance = Number(params.get('dist') ?? (stress ? Math.max(20, Math.sqrt(stress) * 1.6) : 20));
  cam.far = 400;
  cam.target = [Number(params.get('tx') ?? 0), 0, Number(params.get('tz') ?? (stress ? 0 : -0.3))];

  const m16 = new Float32Array(16);
  const place = (b: Body): void => {
    composeBodyMatrix(b.fb.pose, b.x, 0, b.z, b.facing, b.scale, m16);
    b.inst.setMatrix(m16);
    b.inst.flash = b.fb.pose.flash;
    b.inst.dissolve = 1 - b.fb.pose.visible;
    b.inst.visible = b.fb.pose.visible > 0 && b.fb.pose.scale > 0;
  };

  const frozen = params.get('t');
  let step: (time: number, dt: number) => void;

  if (stress) {
    // ───────────── 压测：n 个团子乱蹦 ─────────────
    const m = mesh(blob());
    const side = Math.ceil(Math.sqrt(stress));
    const bodies: Body[] = [];
    for (let i = 0; i < stress; i++) {
      const fb = createFeedbackBody('hop', { size: 0.6 });
      const hue = i % 5;
      const inst = r.addStatic(m, { tint: [0.4 + 0.12 * hue, 0.75 - 0.08 * hue, 0.35 + 0.1 * ((i * 7) % 5)], outline: 'hull', rim: true });
      bodies.push({ fb, inst, x: ((i % side) - side / 2) * 1.3, z: (Math.floor(i / side) - side / 2) * 1.3, facing: 0, scale: 0.6 });
    }
    const half = side * 0.65;
    const vx = new Float32Array(stress);
    const vz = new Float32Array(stress);
    let frame = 0;
    let acc = 0;
    let accFrames = 0;
    let shown = 0;
    step = (time, dt) => {
      frame++;
      const t0 = performance.now();
      for (let i = 0; i < stress; i++) {
        const b = bodies[i]!;
        // 走位也算在计时里（几行三角函数，很便宜）；Node 里只量反馈层本身约是这里的一半
        const a = Math.sin(time * 0.37 + i * 1.7) * 3 + i;
        const sp = 1.6 + Math.sin(time * 0.5 + i) * 1.2;
        vx[i] = Math.sin(a) * sp;
        vz[i] = Math.cos(a) * sp;
        if (b.x > half) vx[i] = -Math.abs(vx[i]!);
        if (b.x < -half) vx[i] = Math.abs(vx[i]!);
        if (b.z > half) vz[i] = -Math.abs(vz[i]!);
        if (b.z < -half) vz[i] = Math.abs(vz[i]!);
        b.x += vx[i]! * dt;
        b.z += vz[i]! * dt;
        if ((i + frame) % 97 === 0) hitBody(b.fb.hit, Math.sin(i + time), Math.cos(i + time), 1);
        stepFeedbackBody(b.fb, vx[i]!, vz[i]!, dt);
        b.facing = Math.atan2(b.fb.gait.dirX, b.fb.gait.dirZ);
        composeBodyMatrix(b.fb.pose, b.x, 0, b.z, b.facing, b.scale, m16);
      }
      const t1 = performance.now();
      // 再写一遍进渲染器（这部分是渲染器的，不算反馈层）
      for (const b of bodies) place(b);
      if (frame > 30) {
        acc += t1 - t0;
        accFrames++;
      }
      if (time - shown > 0.5 && accFrames > 0) {
        shown = time;
        const ms = acc / accFrames;
        ctx.setMessage(`压测 ${stress} 个团子 · 反馈层（步进 + 合成矩阵）每帧 ${ms.toFixed(3)} 毫秒 · 每千个 ${((ms * 1000) / stress).toFixed(3)} 毫秒 · 平均了 ${accFrames} 帧`);
        (window as unknown as { __feedback?: unknown }).__feedback = { n: stress, msPerFrame: ms, msPer1000: (ms * 1000) / stress, frames: accFrames };
      }
    };
  } else {
    // ───────────── 陈列 ─────────────
    const meshes = { blob: mesh(blob()), potato: mesh(potato()), bat: mesh(bat()), beetle: mesh(beetle()), brick: mesh(brick()), gem: mesh(gem()) };
    const fig = skinnedFigure(WHITE);
    const figMesh = mesh(fig.mesh);
    const palette = new Float32Array(fig.jointCount * 16);
    const addBody = (style: GaitStyle, kind: keyof typeof meshes | 'figure', x: number, z: number, tint: [number, number, number], size = kind === 'figure' ? 1.15 : 0.8): Body => {
      const fb = createFeedbackBody(style, { size });
      if (kind === 'figure') {
        const inst = r.addSkinned(figMesh, { jointCount: fig.jointCount, tint });
        inst.setPalette(poseFigure({}, palette));
        return { fb, inst, x, z, facing: 0, scale: size / 1.75, figure: inst };
      }
      const inst = r.addStatic(meshes[kind], { tint, outline: 'hull', rim: true });
      return { fb, inst, x, z, facing: 0, scale: size / 0.8, figure: undefined };
    };

    // 1 走法
    const styles: [GaitStyle, keyof typeof meshes | 'figure', [number, number, number]][] = [
      ['walk', 'figure', [0.85, 0.55, 0.35]],
      ['hop', 'blob', [0.45, 0.8, 0.4]],
      ['waddle', 'potato', [0.8, 0.62, 0.35]],
      ['float', 'bat', [0.55, 0.4, 0.75]],
      ['scuttle', 'beetle', [0.35, 0.55, 0.7]],
      ['charge', 'brick', [0.75, 0.35, 0.3]],
    ];
    const ROW1 = -4.6;
    const walkers = styles.map(([s, k, c], i) => ({ b: addBody(s, k, -7.5 + i * 3, ROW1, c), cx: -7.5 + i * 3, style: s, i }));

    // 2 受击 + 前摇
    const ROW2 = -1.6;
    const hitKinds: (keyof typeof meshes | 'figure')[] = ['blob', 'potato', 'figure', 'brick', 'blob'];
    const hitBodies = hitKinds.map((k, i) => addBody('walk', k, -7.5 + i * 2.5, ROW2, [0.8, 0.8 - i * 0.08, 0.5 + i * 0.07]));
    const bulletMesh = r.createMesh(
      (() => {
        const b = new MeshBuilder();
        addSphere(b, 0.07, 10, 8, [1, 0.95, 0.6, 1], {}, [0, 0, 0]);
        return b.build('bullet');
      })(),
      [toon],
    );
    const hitBullets = hitBodies.map(() => r.addStatic(bulletMesh, { castShadow: false }));
    const attackers = [addBody('charge', 'brick', 5, ROW2, [0.85, 0.4, 0.3]), addBody('walk', 'figure', 7.5, ROW2, [0.6, 0.65, 0.85])];

    // 3 生死
    const ROW3 = 1.3;
    const deaths: DeathStyle[] = ['pop', 'shrink', 'squashFlat', 'flyAway'];
    const lifeBodies = deaths.map((_, i) => addBody('hop', i === 1 ? 'potato' : i === 3 ? 'brick' : 'blob', -7.5 + i * 2.5, ROW3, [0.5 + i * 0.1, 0.7, 0.45]));

    // 4 绕身的兵器
    const owner = addBody('walk', 'figure', 3.5, 3.4, [0.95, 0.85, 0.55], 1.1);
    const orbit = createOrbit(6, { radius: 0.95, height: 0.45 });
    const sword = r.createMesh(
      (() => {
        const b = new MeshBuilder();
        addBox(b, 0.07, 0.05, 0.62, [0.85, 0.88, 0.95, 1], {}, [0, -0.025, 0.38]);
        addBox(b, 0.22, 0.06, 0.05, [0.6, 0.45, 0.2, 1], {}, [0, -0.03, 0.07]);
        addBox(b, 0.05, 0.05, 0.1, [0.4, 0.25, 0.15, 1], {}, [0, -0.025, 0]);
        return b.build('sword');
      })(),
      [toon],
    );
    const gun = r.createMesh(
      (() => {
        const b = new MeshBuilder();
        addBox(b, 0.14, 0.12, 0.26, [0.3, 0.32, 0.36, 1], {}, [0, -0.06, 0.02]);
        addBox(b, 0.06, 0.06, 0.24, [0.2, 0.2, 0.22, 1], {}, [0, -0.02, 0.24]);
        return b.build('gun');
      })(),
      [toon],
    );
    const weapons = [0, 1, 2, 3, 4, 5].map((i) => r.addStatic(i % 2 === 0 ? sword : gun, { outline: 'hull' }));
    const shots = [0, 1, 2].map(() => r.addStatic(bulletMesh, { castShadow: false }));
    const shotState = [0, 1, 2].map(() => ({ t: 1, x0: 0, z0: 0, target: 0 }));
    const targets = [0, 1, 2].map((i) => addBody('hop', 'blob', 0, 0, [0.85, 0.35 + i * 0.12, 0.35], 0.6));
    const targetPrev = targets.map(() => [0, 0]);

    // 5 拾取
    const collector = addBody('walk', 'potato', -2.2, 4.4, [0.8, 0.7, 0.4], 0.8);
    const gems = Array.from({ length: 12 }, (_, i) => ({
      inst: r.addStatic(meshes.gem, { tint: i % 3 === 0 ? [0.4, 0.9, 0.5] : [0.45, 0.75, 1.0], outline: 'hull', rim: true }),
      m: createMagnet(),
      pose: createBodyPose(),
      // 掉在地上的时刻、开始吸的时刻
      born: -1,
      pull: 0,
      seed: i * 0.77,
      gen: 0,
    }));

    let frame = 0;
    step = (time, dt) => {
      frame++;
      // 1 走法：绕圈走 3 秒，停 1.2 秒
      for (const w of walkers) {
        const cyc = (time + w.i * 0.6) % 4.2;
        const moving = cyc < 3;
        const speed = w.style === 'charge' ? (cyc < 0.6 ? 0 : 5.5) : w.style === 'scuttle' ? 2.2 : w.style === 'waddle' ? 1.1 : 1.6;
        const radius = 0.85;
        const ang = (time * speed) / radius + w.i;
        const vx = moving ? Math.cos(ang) * speed : 0;
        const vz = moving ? -Math.sin(ang) * speed : 0;
        const b = w.b;
        // 冲的那个在冲之前蓄势
        if (w.style === 'charge') {
          const ct = time + w.i * 0.6;
          if (crossed(ct, dt, 4.2, 0)) windupBody(b.fb.act, 0.55, Math.cos(ang), -Math.sin(ang), 0);
          if (crossed(ct, dt, 4.2, 0.6)) releaseBody(b.fb.act, Math.cos(ang), -Math.sin(ang), 0.6);
        }
        b.x += vx * dt;
        b.z += vz * dt;
        // 别跑远：把位置拉回自己的圈上
        const dx = b.x - w.cx;
        const dz = b.z - ROW1;
        const d = Math.hypot(dx, dz);
        if (d > radius) {
          b.x = w.cx + (dx / d) * radius;
          b.z = ROW1 + (dz / d) * radius;
        }
        stepFeedbackBody(b.fb, vx, vz, dt);
        if (moving) b.facing = Math.atan2(vx, vz);
        if (b.figure) {
          const g = b.fb.gait;
          const sw = Math.sin(Math.PI * 2 * g.phase) * 0.7 * g.act.x;
          poseFigure({ legL: sw, legR: -sw, armL: -sw * 0.8, armR: sw * 0.8 }, palette);
          b.figure.setPalette(palette);
        }
        if (w.style === 'float') b.fb.pose.y += 0.5;
        place(b);
      }

      // 2 受击：每个 1.1 秒挨一发，方向转着来；最右边一次三发
      hitBodies.forEach((b, i) => {
        const period = 1.1;
        const ph = (time + i * 0.23) % period;
        const k = Math.floor((time + i * 0.23) / period);
        const a = k * 2.1 + i;
        const dirX = Math.sin(a);
        const dirZ = Math.cos(a);
        const fly = 0.22;
        const bullet = hitBullets[i]!;
        if (ph > period - fly) {
          const u = (ph - (period - fly)) / fly;
          bullet.visible = true;
          bullet.setMatrix(mat4.translation([b.x - dirX * (1 - u) * 2.2, 0.4, b.z - dirZ * (1 - u) * 2.2]));
        } else bullet.visible = false;
        if (k > 0 && crossed(time + i * 0.23, dt, period, 0)) {
          const pa = (k - 1) * 2.1 + i;
          hitBody(b.fb.hit, Math.sin(pa), Math.cos(pa), 1);
        }
        if (i === hitBodies.length - 1 && k > 0 && crossed(time + i * 0.23, dt, period, 0.04)) {
          const pa = (k - 1) * 2.1 + i;
          hitBody(b.fb.hit, Math.sin(pa + 0.5), Math.cos(pa + 0.5), 1);
          hitBody(b.fb.hit, Math.sin(pa - 0.5), Math.cos(pa - 0.5), 1);
        }
        stepFeedbackBody(b.fb, 0, 0, dt);
        place(b);
      });
      // 前摇 0.7 秒 → 扑出 → 歇，周期 2 秒；朝左边（受击那排）
      attackers.forEach((b, i) => {
        if (crossed(time + i * 0.9, dt, 2, 0)) windupBody(b.fb.act, 0.7, -1, 0.3);
        if (crossed(time + i * 0.9, dt, 2, 0.7)) releaseBody(b.fb.act, -1, 0.3, 1);
        b.facing = Math.atan2(-1, 0.3);
        stepFeedbackBody(b.fb, 0, 0, dt);
        place(b);
      });

      // 3 生死：周期 2.6 秒：出生（弹出 / 掉落交替）→ 1.5 秒时死
      lifeBodies.forEach((b, i) => {
        const period = 2.6;
        const tt = time + i * 0.35;
        const k = Math.floor(tt / period);
        if (crossed(tt, dt, period, 0)) spawnBody(b.fb.life, (k + i) % 2 === 0 ? 'pop' : 'drop');
        if (crossed(tt, dt, period, 1.5)) {
          // 致命一击的方向每轮换一个，总是有横向的分量（飞走的那个看得出往哪飞）
          const a = k * 1.3 + 1;
          killBody(b.fb.life, deaths[i]!, Math.sin(a) > 0 ? 1 : -1, -0.6 * Math.cos(a), 1);
        }
        stepFeedbackBody(b.fb, 0, 0, dt);
        place(b);
      });

      // 4 主人慢慢转圈，靶子绕着主人跑
      const oa = time * 0.35;
      const ovx = -Math.sin(oa) * 0.6;
      const ovz = Math.cos(oa) * 0.6;
      owner.x = 3.5 + Math.cos(oa) * 1.7;
      owner.z = 3.4 + Math.sin(oa) * 0.6;
      stepFeedbackBody(owner.fb, ovx, ovz, dt);
      owner.facing = Math.atan2(ovx, ovz);
      if (owner.figure) {
        const g = owner.fb.gait;
        const sw = Math.sin(Math.PI * 2 * g.phase) * 0.6 * g.act.x;
        poseFigure({ legL: sw, legR: -sw, armL: -sw * 0.6, armR: sw * 0.6 }, palette);
        owner.figure.setPalette(palette);
      }
      place(owner);
      targets.forEach((tb, i) => {
        const a = time * (0.5 + i * 0.17) * (i % 2 ? -1 : 1) + i * 2.1;
        const rad = 2.4 + 0.5 * Math.sin(time * 0.7 + i);
        const nx = owner.x + Math.sin(a) * rad;
        const nz = owner.z + Math.cos(a) * rad;
        const vx = frame > 1 ? (nx - targetPrev[i]![0]!) / Math.max(dt, 1e-6) : 0;
        const vz = frame > 1 ? (nz - targetPrev[i]![1]!) / Math.max(dt, 1e-6) : 0;
        targetPrev[i] = [nx, nz];
        tb.x = nx;
        tb.z = nz;
        stepFeedbackBody(tb.fb, vx, vz, dt);
        if (Math.hypot(vx, vz) > 0.1) tb.facing = Math.atan2(vx, vz);
        place(tb);
      });
      // 每格瞄最近的靶子
      for (let s = 0; s < 6; s++) {
        let best = 0;
        let bd = Infinity;
        const sl = orbit.slots[s]!;
        targets.forEach((tb, i) => {
          const d = Math.hypot(tb.x - sl.x, tb.z - sl.z);
          if (d < bd) {
            bd = d;
            best = i;
          }
        });
        const tb = targets[best]!;
        aimSlot(orbit, s, tb.x, tb.z);
        if (time > 0.3 && crossed(time + s * 0.21, dt, s % 2 === 0 ? 1.2 : 0.45, 0)) {
          if (s % 2 === 0) {
            swingSlot(orbit, s, tb.x, tb.z, 0.32, s === 0 ? 0 : s === 2 ? 1.6 : -1.6);
            hitBody(tb.fb.hit, tb.x - owner.x, tb.z - owner.z, 0.8);
          } else {
            kickSlot(orbit, s, 1);
            const st = shotState[(s - 1) / 2]!;
            st.t = 0;
            st.x0 = sl.x + Math.sin(sl.yaw) * 0.35;
            st.z0 = sl.z + Math.cos(sl.yaw) * 0.35;
            st.target = best;
          }
        }
      }
      stepOrbit(orbit, owner.x, 0, owner.z, 6, dt);
      orbit.slots.forEach((sl, s) => {
        const m = mat4.translation([sl.x, sl.y, sl.z]);
        mat4.rotateY(m, sl.yaw, m);
        mat4.rotateX(m, -sl.pitch, m);
        weapons[s]!.setMatrix(m);
      });
      shotState.forEach((st, i) => {
        const inst = shots[i]!;
        if (st.t >= 1) {
          inst.visible = false;
          return;
        }
        const tb = targets[st.target]!;
        const before = st.t;
        st.t = Math.min(1, st.t + dt / 0.12);
        const u = st.t;
        inst.visible = u < 1;
        inst.setMatrix(mat4.translation([st.x0 + (tb.x - st.x0) * u, 0.45, st.z0 + (tb.z - st.z0) * u]));
        if (u >= 1 && before < 1) hitBody(tb.fb.hit, tb.x - st.x0, tb.z - st.z0, 0.6);
      });

      // 5 拾取：掉在主人周围，在地上浮一会，再被吸过去；到了过一会再掉
      collector.x = -2.2 + Math.sin(time * 0.5) * 0.8;
      const cvx = Math.cos(time * 0.5) * 0.4;
      stepFeedbackBody(collector.fb, cvx, 0, dt);
      collector.facing = Math.atan2(cvx, 0.2);
      place(collector);
      gems.forEach((gm, i) => {
        if (gm.born < 0 || (gm.m.done && time - gm.pull > 0.6)) {
          gm.gen++;
          const a = i * 2.39996 + gm.gen * 1.1;
          const rad = 2 + ((i * 37 + gm.gen * 11) % 10) * 0.12;
          resetMagnet(gm.m, collector.x + Math.sin(a) * rad, 0.15, collector.z + Math.cos(a) * rad * 0.7);
          gm.born = time;
          gm.pull = time + 0.4 + ((i * 13 + gm.gen * 7) % 10) * 0.12;
        }
        resetBodyPose(gm.pose);
        if (time < gm.pull) {
          idleItem(time, gm.seed, gm.pose, 1);
        } else if (!gm.m.done) {
          stepMagnet(gm.m, collector.x, 0.5, collector.z, dt);
          gm.pose.yaw += time * 6;
        }
        gm.inst.visible = !gm.m.done;
        composeBodyMatrix(gm.pose, gm.m.x, gm.m.y, gm.m.z, 0, 1, m16);
        gm.inst.setMatrix(m16);
      });
    };
  }

  await r.ready();
  if (frozen !== null) {
    // 从 0 按固定步长确定地推到 t
    const T = Number(frozen);
    const steps = Math.round(T / DT);
    for (let i = 0; i < steps; i++) step((i + 1) * DT, DT);
    if (steps === 0) step(0, 0);
    r.render(T);
    requestAnimationFrame(() => {
      r.render(T);
      window.__ready = true;
    });
    return;
  }
  attachCameraControls(ctx.canvas, cam);
  const loop = createFrameLoop((clock) => {
    step(clock.time, Math.min(clock.dt, 0.1));
    r.updateFx(clock.fxDt);
    r.render(clock.fxTime);
    if (clock.frame === 3) window.__ready = true;
  });
  loop.start();
}
