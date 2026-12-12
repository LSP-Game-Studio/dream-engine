// 引擎测试页 · 界面层的条：横条和扇形（技能冷却的遮罩）各几个值，另有一格在转。截图自检用。
// 参数：at=<0–1> 把会动的那一格冻在这个值上（截图要定住）；scale=<数> 1u 等于几个 CSS 像素（缺省 1）；snap=1 对齐到画布像素；gray=1 整页画成灰的。
// 换屏压测（churn=1）：像一个游戏那样在三屏之间来回切（每屏 45–90 段字号不一的字），另有几个数字每几帧变一次。
//   period=<毫秒> 多久换一屏（缺省 1000）；stop=<帧> 按每帧 1/60 秒的逻辑时钟走到这一帧就停住（截图用：stop=200 是 甲→乙→丙→甲 之后）；
//   budget=<毫秒> 打开界面层的每帧画字预算（缺省不开）；small=1 图集从 1024 起（不按像素比给够，看加大的那条路）。
//   读数在 window.__churn（apps/gallery/qa/ui-churn.mjs 读它）。
import { Renderer, createGpuContext } from '@dream/engine';
import { bar, box, canvas as paint, cell, col, createCanvasMeasure, createUi, hex, row, text } from '@dream/ui';
import type { Rgba, Ui, UiNode } from '@dream/ui';
import type { PageContext } from '../main';

export const title = '引擎 · 界面层的条（横条 / 扇形）';

const VALUES = [0, 0.02, 0.125, 0.25, 0.5, 0.75, 0.98, 1];

export async function run(ctx: PageContext): Promise<void> {
  const { canvas, params } = ctx;
  const gpu = await createGpuContext(canvas);
  const r = await Renderer.create(gpu, {});
  window.__stats = () => r.stats;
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
  if (params.get('churn') === '1') {
    runChurn(ctx, r, ui);
    return;
  }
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

// ───────────────────────── 换屏压测（churn=1） ─────────────────────────

/** 换屏压测的读数（window.__churn） */
interface ChurnStats {
  /** 每帧：JS 花的毫秒（ui.update + draw + submit + render）、和上一帧的间隔 */
  frames: { js: number; gap: number; painted: number; upload: number; screen: number; switched: boolean; revisit: boolean }[];
  paints: number;
  paintMs: number;
  uploadBytes: number;
  maxUpload: number;
  repacks: number;
  atlasSize: number;
  evictions: number;
  grows: number;
  queued: number;
  reset(): void;
}

const WORDS = ['出牌', '弃牌', '回合', '法力', '护甲', '暴击', '连击', 'Fireball', 'Shield', 'Draw 2', '金币', '商店', '刷新', '升级', '遗物', '诅咒', 'Exhaust', 'Retain', '格挡', '易伤', '虚弱', 'Strength', '能量', '地图'];
const SIZES = [11, 12, 13, 14, 16, 18, 22, 28];
const INKS: Rgba[] = [hex('#e8e0d0'), hex('#d8b46a'), hex('#9fc4e8'), hex('#e89f9f'), hex('#b8e0a0')];

function runChurn(ctx: PageContext, r: Renderer, ui: Ui): void {
  const { params } = ctx;
  const period = Number(params.get('period') ?? 1000);
  const stopAt = params.get('stop');
  const stop = stopAt !== null ? Number(stopAt) : null;
  const budget = params.get('budget');
  if (budget !== null) (r.ui as unknown as { paintBudgetMs: number }).paintBudgetMs = Number(budget);
  // small=1：图集不按像素比给够、从 1024 起（看加大的那条路）
  if (params.get('small') === '1') (r.ui as unknown as { presize: boolean }).presize = false;
  // 三屏的内容：固定种子的伪随机（每次打开都一样）
  let seed = 7;
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 4294967296;
  };
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  const COUNTS = [90, 60, 45];
  const screens = COUNTS.map((n, si) =>
    Array.from({ length: n }, (_, i) => ({
      key: `s${si}i${i}`,
      text: `${pick(WORDS)}${rnd() < 0.5 ? ' ' + pick(WORDS) : ''}${rnd() < 0.4 ? ' ×' + Math.floor(rnd() * 99) : ''}`,
      size: pick(SIZES),
      color: pick(INKS),
      stroke: rnd() < 0.2,
    })),
  );
  const tree = (si: number, tick: number): UiNode =>
    col({ key: 'churn', look: { fill: hex('#1c1a17') }, layout: { padding: 16, gap: 10, inset: { left: 0, top: 0, right: 0, bottom: 0 } } }, [
      row(
        { key: 'nums', layout: { gap: 18 } },
        [0, 1, 2, 3, 4, 5].map((i) => text(`${['HP', 'MP', '金', '层', '分', '秒'][i]} ${(tick * (37 + i * 11) + i * 101) % 1000}`, { font: { family: 'sans-serif', size: 16, weight: 700 }, color: INKS[i % INKS.length]! })),
      ),
      row(
        { key: `screen${si}`, layout: { wrap: true, gap: 8, align: 'start' } },
        screens[si]!.map((it) =>
          box({ key: it.key, look: { fill: hex('#2a2620'), radius: 4 }, layout: { padding: [3, 8] } }, [
            text(it.text, { font: { family: 'sans-serif', size: it.size, weight: it.size >= 18 ? 700 : 400 }, color: it.color, stroke: it.stroke ? { width: 2, color: hex('#000000', 0.8) } : undefined }),
          ]),
        ),
      ),
    ]);
  const atlas = r.ui.atlas as unknown as { repacks: number; size: number; version: number; evictions?: number };
  const stats: ChurnStats = {
    frames: [],
    paints: 0,
    paintMs: 0,
    uploadBytes: 0,
    maxUpload: 0,
    repacks: 0,
    atlasSize: 0,
    evictions: 0,
    grows: 0,
    queued: 0,
    reset() {
      stats.frames.length = 0;
      stats.paints = 0;
      stats.paintMs = 0;
      stats.uploadBytes = 0;
      stats.maxUpload = 0;
      base = { repacks: atlas.repacks, evictions: atlas.evictions ?? 0, version: atlas.version };
    },
  };
  let base = { repacks: atlas.repacks, evictions: atlas.evictions ?? 0, version: atlas.version };
  (window as unknown as { __churn: ChurnStats }).__churn = stats;
  const seen = new Set<number>();
  let shown = -1;
  let shownTick = -1;
  let frames = 0;
  let last = -1;
  const frame = (now: number): void => {
    const t0 = performance.now();
    frames++;
    // 逻辑时钟：stop 给了就按帧走（每帧 1/60 秒）、到了停住；否则按真实时间
    const ms = stop !== null ? (Math.min(frames, stop) * 1000) / 60 : now;
    const si = Math.floor(ms / period) % screens.length;
    const tick = Math.floor((ms * 60) / 1000 / 4);
    const switched = si !== shown;
    const revisit = switched && seen.has(si);
    // 换屏的那一帧数字不跟着变：那一帧新画的字全是换屏引起的
    if (switched || tick !== shownTick) {
      ui.render(tree(si, switched ? Math.max(0, shownTick) : tick));
      if (!switched) shownTick = tick;
      shown = si;
      seen.add(si);
    }
    ui.update(1 / 60, ms / 1000);
    r.ui.submit(ui.draw());
    r.render(ms / 1000);
    const st = r.ui.stats;
    stats.paints += st.painted;
    stats.paintMs += st.paintMs;
    stats.uploadBytes += st.atlasUploadBytes;
    stats.maxUpload = Math.max(stats.maxUpload, st.atlasUploadBytes);
    stats.repacks = atlas.repacks - base.repacks;
    stats.evictions = (atlas.evictions ?? 0) - base.evictions;
    stats.grows = atlas.version - base.version;
    stats.atlasSize = atlas.size;
    stats.queued = st.queued;
    stats.frames.push({ js: performance.now() - t0, gap: last < 0 ? 0 : now - last, painted: st.painted, upload: st.atlasUploadBytes, screen: si, switched, revisit });
    last = now;
    // 停住的：画到 stop 之后再多画几帧（图集传完、排着的画完）才算好
    if (stop === null ? frames === 3 : frames >= stop + 3 && st.queued === 0) window.__ready = true;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
