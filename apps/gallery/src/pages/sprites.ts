// 引擎测试页 · 图片精灵（sprites.ts）：2D 取景（fit2d，一个世界单位 = 一个 CSS 像素）下的三段——
//   上：用 2D 画布现画的六边形棋子排成一片（paint），其中一格上面叠一块加色的光（add = 1、tint > 1，进泛光）；
//   中：一张现成的图（image，这里用画布画一个小人再转成 ImageBitmap）摆五次：原样、受击白闪、染色、左右翻、转一个角度；
//       一道光束和一把粒子画在它们上面（特效在精灵之上）；
//   下：一个立着的方块（3D 网格，顶面离相机更近）。左边那张是"朝相机"的层（缺省比深度）：伸到方块底下的那一半被挡住；
//       右边那张是平面层（不比深度）：整张盖在方块上面。
// 检查：棋子边缘不串色、数字清楚；白闪保留轮廓；翻转、转角绕脚下；加色的光有泛光；光束和粒子盖在小人上面；深度遮挡的对错。
// 参数：t=秒（冻结时间，截图用）  n=个数（另外铺 n 个来回动的棋子，量开销用；读数在状态行和 window.__stats）
//       bloom=0 关泛光  q=auto|low|mid|high 画质档（见 main.ts 的 pageQuality）
import { Renderer, createFrameLoop, createGpuContext } from '@dream/engine';
import type { SpriteImage, SpritePainter } from '@dream/engine';
import { MeshBuilder, addBox } from '@dream/engine/testkit';
import { mat4 } from 'wgpu-matrix';
import type { PageContext } from '../main';
import { pageQuality, rendererOptions } from '../main';

export const title = '引擎 · 图片精灵';

const TILE_COLORS = ['#2f4a6b', '#2d6a5c', '#7a6a2a', '#8a4a2e', '#6a3a7a', '#3a3f55'];

/** 平顶六边形的路径：在 (0,0)–(w,h) 里 */
function hexPath(g: SpritePainter, w: number, h: number, inset: number): void {
  const cx = w / 2, cy = h / 2, rx = w / 2 - inset, ry = h / 2 - inset;
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i;
    const x = cx + rx * Math.cos(a), y = cy + ry * Math.sin(a);
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
}

/** 画一个小人（朝右，举着剑）：现成图片的替身，透明底 */
function drawFigure(g: SpritePainter, w: number, h: number): void {
  g.lineJoin = 'round';
  g.lineWidth = 5;
  g.strokeStyle = '#15131a';
  // 披风
  g.fillStyle = '#9a2f2a';
  g.beginPath();
  g.moveTo(w * 0.42, h * 0.3);
  g.lineTo(w * 0.12, h * 0.82);
  g.lineTo(w * 0.5, h * 0.7);
  g.closePath();
  g.fill();
  g.stroke();
  // 身子
  g.fillStyle = '#d9d2c0';
  g.beginPath();
  g.roundRect(w * 0.36, h * 0.3, w * 0.26, h * 0.42, 8);
  g.fill();
  g.stroke();
  // 腿
  g.fillStyle = '#4a4658';
  g.beginPath();
  g.roundRect(w * 0.37, h * 0.7, w * 0.1, h * 0.28, 4);
  g.roundRect(w * 0.5, h * 0.7, w * 0.1, h * 0.28, 4);
  g.fill();
  g.stroke();
  // 头
  g.fillStyle = '#e8c9a0';
  g.beginPath();
  g.arc(w * 0.5, h * 0.2, w * 0.13, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  // 剑：斜着举向右上
  g.strokeStyle = '#15131a';
  g.lineWidth = 9;
  g.beginPath();
  g.moveTo(w * 0.6, h * 0.42);
  g.lineTo(w * 0.94, h * 0.08);
  g.stroke();
  g.strokeStyle = '#f2f4ff';
  g.lineWidth = 4;
  g.stroke();
}

export async function run(ctx: PageContext): Promise<void> {
  const { params, canvas } = ctx;
  const quality = pageQuality(params);
  const gpu = await createGpuContext(canvas);
  const r = await Renderer.create(gpu, {
    ...rendererOptions(params),
    ...quality?.options,
    onError: (m) => {
      window.__error = m;
      ctx.setMessage(m);
    },
  });
  window.__stats = () => r.stats;

  // 图片要原样出来：不描边、不做水墨的调色、不要雾和暗角
  r.outline.mode = 'none';
  r.post.tonemap = 'soft';
  r.post.palette = 0;
  r.post.paper = 0;
  r.post.contrast = 1;
  r.post.saturation = 1;
  r.post.vignette = 0;
  r.fog.opacity = 0;
  r.background = [0.012, 0.012, 0.02];
  r.bloom.strength = params.get('bloom') === '0' ? 0 : 0.6;
  r.bloom.threshold = 1.05;
  r.light.direction = [0.3, 1, 0.6];

  const W = Math.max(1, canvas.clientWidth), H = Math.max(1, canvas.clientHeight);
  const fit = (): void => r.camera.fit2d(0, 0, Math.max(1, canvas.clientHeight));
  fit();

  const sp = r.sprites;
  // 渲染器要到第一次 render 才把像素比写进 sprites.ratio；这里先照画布算好，棋子一上来就按屏幕的像素画
  const ratio = Math.min(3, globalThis.devicePixelRatio || 1);

  // ── 上：棋子 ──
  const TW = 64, TH = 56;
  const tiles: SpriteImage[] = [];
  TILE_COLORS.forEach((color, i) => {
    const img = sp.paint(
      `tile-${i}`,
      TW,
      TH,
      (g, w, h) => {
        hexPath(g, w, h, 2);
        g.fillStyle = color;
        g.fill();
        g.lineWidth = 2;
        g.strokeStyle = 'rgba(255,255,255,0.28)';
        g.stroke();
        hexPath(g, w, h, 0.5);
        g.lineWidth = 1.5;
        g.strokeStyle = '#0c0b10';
        g.stroke();
        g.font = '800 30px system-ui, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.lineWidth = 4;
        g.strokeStyle = 'rgba(0,0,0,0.55)';
        g.strokeText(String(i + 1), w / 2, h / 2 + 1);
        g.fillStyle = '#f6f3eb';
        g.fillText(String(i + 1), w / 2, h / 2 + 1);
      },
      ratio,
    );
    if (img !== null) tiles.push(img);
  });
  const glow = sp.paint(
    'glow',
    96,
    96,
    (g, w, h) => {
      const grad = g.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
      grad.addColorStop(0, 'rgba(255,220,120,1)');
      grad.addColorStop(0.45, 'rgba(255,170,60,0.5)');
      grad.addColorStop(1, 'rgba(255,140,40,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
    },
    ratio,
  );
  const shadow = sp.paint(
    'shadow',
    80,
    28,
    (g, w, h) => {
      const grad = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
      grad.addColorStop(0, 'rgba(0,0,0,0.6)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.save();
      g.translate(0, h / 2);
      g.scale(1, h / w);
      g.translate(0, -w / 2);
      g.fillStyle = grad;
      g.fillRect(0, 0, w, w);
      g.restore();
    },
    ratio,
  );

  // ── 中：现成的图（先画到一块画布上、转成 ImageBitmap，再 image()） ──
  const FW = 120, FH = 150;
  const fc = new OffscreenCanvas(FW * 2, FH * 2);
  const fg = fc.getContext('2d')!;
  fg.scale(2, 2);
  drawFigure(fg, FW, FH);
  const figure = sp.image('figure', await createImageBitmap(fc));

  // ── 下：立着的方块 ──
  const boxMat = r.createMaterial({ name: 'box', baseColor: [0.32, 0.36, 0.5, 1], outline: false });
  const bb = new MeshBuilder();
  addBox(bb, 90, 70, 90, [1, 1, 1, 1]);
  const boxAt: [number, number] = [0, -H * 0.3];
  r.addStatic(r.createMesh(bb.build('box'), [boxMat]), { matrix: mat4.translation([boxAt[0], 0, -boxAt[1]]), castShadow: false });

  const under = sp.layer(0);
  const board = sp.layer(1);
  const actors = sp.layer(2);
  const lights = sp.layer(3);
  const upright = sp.layer(4, { space: 'billboard' });

  // 特效：一道光束横过小人，一把粒子落在第二个小人身上
  const rowY = -20;
  const beam = r.beams.add({ color: [0.5, 1.6, 2.2], width: 14, opacity: 0.9 });
  beam.set(-W * 0.42, 6, -(rowY + 70), W * 0.42, 6, -(rowY + 40));
  const burst = (): void =>
    r.particles.burst({
      count: 26,
      position: [-W * 0.22, 8, -(rowY + 60)],
      spread: Math.PI,
      speed: [40, 150],
      life: [0.5, 0.9],
      size: [3, 7],
      color: [2.2, 1.5, 0.5, 1],
      additive: 1,
      shape: 'spark',
      stretch: 0.05,
      drag: 2,
    });
  burst();

  const stress = Math.max(0, Math.floor(Number(params.get('n') ?? 0) || 0));

  const frame = (time: number): void => {
    fit();
    for (const l of [under, board, actors, lights, upright]) l.begin();
    // 棋子：三行五列，错开半格
    const top = H * 0.36;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 5; col++) {
        const img = tiles[(row * 5 + col) % tiles.length];
        if (img === undefined) continue;
        const x = (col - 2) * (TW * 0.76), y = top - row * TH - (col % 2) * (TH / 2);
        board.put(img, { x, y, w: TW, h: TH });
        if (row === 1 && col === 2 && glow !== null) lights.put(glow, { x, y, w: 150, h: 150, add: 1, tint: [2.6, 2.2, 1.6] });
      }
    }
    // 小人：原样、白闪、染色、左右翻、转角（都绕脚下）
    if (figure !== null) {
      const xs = [-2, -1, 0, 1, 2].map((i) => i * W * 0.185);
      const feet = { anchorX: 0.5, anchorY: 0.98, w: FW * 0.62, h: FH * 0.62 };
      xs.forEach((x) => {
        if (shadow !== null) under.put(shadow, { x, y: rowY, w: 70, h: 24 });
      });
      actors.put(figure, { x: xs[0]!, y: rowY, ...feet });
      actors.put(figure, { x: xs[1]!, y: rowY, ...feet, flash: 0.85 });
      actors.put(figure, { x: xs[2]!, y: rowY, ...feet, tint: [1.5, 0.55, 0.5] });
      actors.put(figure, { x: xs[3]!, y: rowY, ...feet, flipX: true });
      actors.put(figure, { x: xs[4]!, y: rowY, ...feet, angle: -0.5, opacity: 0.75 });
      // 方块两边：左边朝相机、比深度（被方块挡住一半）；右边平面层、不比深度（盖在方块上）
      upright.put(figure, { x: boxAt[0] - 50, y: 12, z: -boxAt[1], w: FW * 0.62, h: FH * 0.62 });
      actors.put(figure, { x: boxAt[0] + 50, y: boxAt[1], w: FW * 0.62, h: FH * 0.62 });
    }
    // 量开销用：另外铺 n 个来回动的棋子
    for (let i = 0; i < stress; i++) {
      const img = tiles[i % tiles.length];
      if (img === undefined) break;
      const a = i * 2.399963;
      const rad = (0.12 + ((i * 0.61803) % 1) * 0.36) * Math.min(W, H);
      board.put(img, { x: Math.cos(a + time * 0.6) * rad, y: Math.sin(a + time * 0.6) * rad * 1.6, w: TW * 0.6, h: TH * 0.6, angle: a + time, opacity: 0.85 });
    }
    r.render(time);
  };

  await r.ready();
  const status = (): void => {
    if (params.get('bare') === '1') return;
    const s = r.stats;
    ctx.setMessage(`精灵 ${s.sprites} · 绘制调用 ${s.drawCalls} · 图集 ${sp.size}（${sp.cached} 张，放不下 ${sp.rejected}）· CPU ${s.cpuMs.toFixed(2)} ms`);
  };
  const frozen = params.get('t');
  if (frozen !== null) {
    // 冻结：特效时钟走到 t，粒子、光束停在那一刻
    r.updateFx(Number(frozen));
    frame(Number(frozen));
    requestAnimationFrame(() => {
      frame(Number(frozen));
      status();
      window.__ready = true;
    });
    return;
  }
  let nextBurst = 1.2;
  const loop = createFrameLoop((clock) => {
    r.updateFx(clock.fxDt);
    if (clock.fxTime > nextBurst) {
      nextBurst = clock.fxTime + 1.2;
      burst();
    }
    frame(clock.fxTime);
    if (clock.frame % 30 === 0) status();
    if (clock.frame === 3) window.__ready = true;
  });
  loop.start();
}
