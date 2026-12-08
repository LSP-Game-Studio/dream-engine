// 引擎测试页 · 界面层的条：横条和扇形（技能冷却的遮罩）各几个值，另有一格在转。截图自检用。
// 参数：at=<0–1> 把会动的那一格冻在这个值上（截图要定住）；scale=<数> 1u 等于几个 CSS 像素（缺省 1）；snap=1 对齐到画布像素；gray=1 整页画成灰的。
import { Renderer, createGpuContext } from '@dream/engine';
import { bar, box, canvas as paint, cell, col, createCanvasMeasure, createUi, hex, row, text } from '@dream/ui';
import type { UiNode } from '@dream/ui';
import type { PageContext } from '../main';

export const title = '引擎 · 界面层的条（横条 / 扇形）';

const VALUES = [0, 0.02, 0.125, 0.25, 0.5, 0.75, 0.98, 1];

export async function run(ctx: PageContext): Promise<void> {
  const { canvas, params } = ctx;
  const gpu = await createGpuContext(canvas);
  const r = await Renderer.create(gpu, {});
  const ui = createUi({ measure: createCanvasMeasure(new OffscreenCanvas(8, 8).getContext('2d')!), glyphs: '', sprites: {} });
  const live = cell(0);
  const frozen = params.get('at');
  const font = { family: 'sans-serif', size: 12 };
  const ink = hex('#e8e0d0');
  const shade = hex('#000000', 0.62);
  const pie = (v: number | typeof live, radius: number, key: string): UiNode =>
    box({ key, look: { fill: hex('#7a5a2e'), radius, border: { width: 2, color: hex('#d8b46a') } }, layout: { width: 56, height: 56 } }, [
      bar(v, { shape: 'pie', fill: shade, back: [0, 0, 0, 0], trail: typeof v === 'number' ? Math.min(1, v + 0.08) : undefined, radius, layout: { inset: { left: 0, top: 0, right: 0, bottom: 0 } } }),
    ]);
  const tree = col({ gray: params.get('gray') === '1', look: { fill: hex('#1c1a17') }, layout: { padding: 24, gap: 18, inset: { left: 0, top: 0, right: 0, bottom: 0 } } }, [
    text('扇形（方的）：值 = ' + VALUES.join(' / ') + '；拖影比值多 0.08', { font, color: ink }),
    row({ layout: { gap: 12 } }, VALUES.map((v, i) => pie(v, 0, `sq${i}`))),
    text('扇形（圆角 10、全圆）', { font, color: ink }),
    row({ layout: { gap: 12 } }, [...VALUES.map((v, i) => pie(v, 10, `rd${i}`)), pie(0.6, 28, 'circle'), pie(live, 28, 'live')]),
    text('扇形（逆时针）', { font, color: ink }),
    row({ layout: { gap: 12 } }, VALUES.map((v, i) => box({ key: `cc${i}`, look: { fill: hex('#7a5a2e'), radius: 6 }, layout: { width: 56, height: 56 } }, [bar(v, { shape: 'pie', sweep: 'ccw', fill: shade, back: [0, 0, 0, 0], radius: 6, layout: { inset: { left: 0, top: 0, right: 0, bottom: 0 } } })]))),
    text('横条（对照）', { font, color: ink }),
    col({ layout: { gap: 8, width: 360 } }, VALUES.map((v) => bar(v, { fill: hex('#b33a2e'), back: hex('#000000', 0.5), trail: Math.min(1, v + 0.08), layout: { height: 10 } }))),
    text('自己画的一块（连线、斜盖的印）、裁剪的盒子、换行的横排、不透明度', { font, color: ink }),
    row({ layout: { gap: 16, align: 'start' } }, [
      paint(
        'demo',
        (g, w, h) => {
          const c = g as CanvasRenderingContext2D;
          c.strokeStyle = '#d8b46a';
          c.lineWidth = 2;
          c.beginPath();
          c.moveTo(4, h - 4);
          c.lineTo(w / 2, 6);
          c.lineTo(w - 4, h - 4);
          c.stroke();
          c.translate(w / 2, h / 2 + 8);
          c.rotate(-0.3);
          c.fillStyle = '#b33a2e';
          c.fillRect(-18, -18, 36, 36);
          c.fillStyle = '#f4ecd8';
          c.font = '24px serif';
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText('封', 0, 1);
        },
        { layout: { width: 120, height: 80 }, look: { fill: hex('#2a2620') } },
      ),
      box({ clip: true, look: { fill: hex('#2a2620'), radius: 12 }, layout: { width: 90, height: 80 } }, [box({ look: { fill: hex('#b33a2e') }, layout: { inset: { left: 30, top: 30 }, width: 120, height: 120 } })]),
      row(
        { look: { fill: hex('#2a2620') }, layout: { wrap: true, gap: 6, padding: 6, width: 200, align: 'start' } },
        ['一', '二三', '四五六', '七', '八九十', '百千', '万'].map((t, i) => box({ key: `w${i}`, look: { fill: hex('#7a5a2e'), radius: 4 }, layout: { padding: [2, 8] } }, [text(t, { font, color: ink })])),
      ),
      col({ layout: { gap: 3 } }, [0, 1, 2, 3, 4, 5].map((i) => box({ key: `h${i}`, look: { fill: hex('#2a2620'), border: { width: 1, color: hex('#d8b46a') } }, layout: { width: 60, height: 9 + i * 0.5 } }))),
      row({ layout: { gap: 6 } }, [1, 0.6, 0.3, 0.1].map((o, i) => box({ key: `o${i}`, opacity: o, look: { fill: hex('#d8b46a') }, layout: { width: 40, height: 40, padding: 6 } }, [text('墨', { font, color: hex('#1c1a17') })]))),
    ]),
  ]);
  const resize = (): void => {
    // 画布的像素尺寸渲染器自己管；这里只告诉界面有多大（1u = 1 个 CSS 像素）
    ui.resize(canvas.clientWidth, canvas.clientHeight, Number(params.get('scale') ?? 1));
  };
  resize();
  r.ui.snap = params.get('snap') === '1';
  window.addEventListener('resize', resize);
  ui.render(tree);
  let frames = 0;
  const frame = (now: number): void => {
    live.set(frozen !== null ? Number(frozen) : (now / 3000) % 1);
    ui.update(1 / 60, now / 1000);
    r.ui.submit(ui.draw());
    r.render(now / 1000);
    if (++frames === 3) window.__ready = true;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
