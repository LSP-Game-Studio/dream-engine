// 标准自检图：给任意 ModelData 出一张接触表（静止姿势正/侧/背、待机、跑、攻击三个标记时刻、描边）。
import type { ModelData } from '@dream/format';
import { prepare, renderSheet, type ViewSpec } from './render';

/** 角色（带骨架和片段）的标准接触表 */
export async function writeCharacterSheet(file: string, model: ModelData, footer: string): Promise<void> {
  const r = await prepare(model);
  const clip = (...names: string[]): string | undefined => names.find((n) => model.clips.some((c) => c.name === n));
  const frac = (clipName: string | undefined, marker: string, fallback: number): number => {
    const c = model.clips.find((k) => k.name === clipName);
    const m = c?.markers.find((k) => k.name === marker);
    return c && m && c.duration > 0 ? m.time / c.duration : fallback;
  };
  // 描边宽度按身高取，约 0.6% 身高
  const b = model.meshes[0]!.bounds;
  const outline = (b.max[1] - b.min[1]) * 0.006;
  const idle = clip('Idle', 'idle'), run = clip('Run', 'Walk', 'run'), atk = clip('Attack1', 'attack1'), fight = clip('Fight'), death = clip('Death');
  const views: ViewSpec[] = [
    { yaw: 0, pitch: 0, ortho: true, label: '静止姿势 正面 (相机在 +Z)', draw: { unlit: true } },
    { yaw: 90, pitch: 0, ortho: true, label: '静止姿势 侧面 (相机在 +X)', draw: { unlit: true } },
    { yaw: 180, pitch: 0, ortho: true, label: '静止姿势 背面 + 骨架', skeleton: true, draw: { unlit: true } },
    { yaw: 30, pitch: 12, label: '静止姿势 卡通光 + 外壳描边', draw: { outline } },
  ];
  if (idle) views.push({ yaw: 30, pitch: 12, clip: idle, frac: 0.3, label: `${idle} @30%` });
  if (run) views.push({ yaw: 60, pitch: 12, clip: run, frac: 0.35, label: `${run} @35%` });
  if (fight) views.push({ yaw: 30, pitch: 12, clip: fight, frac: 0.5, label: `${fight} @50%` });
  if (atk) {
    for (const [marker, fb] of [['windup_end', 0.3], ['hit', 0.45], ['recover_end', 0.85]] as const) {
      const f = frac(atk, marker, fb);
      views.push({ yaw: 30, pitch: 12, clip: atk, frac: f, label: `${atk} ${marker} @${Math.round(f * 100)}%` });
    }
  }
  if (death) views.push({ yaw: 30, pitch: 30, clip: death, frac: 1, label: `${death} @100%` });
  // 游戏镜头下的实际大小感：俯角 55°
  views.push({ yaw: 35, pitch: 55, clip: run ?? idle, frac: 0.6, label: '俯角 55°', draw: { outline } });
  await renderSheet(file, r, views, 400, 450, 4, footer);
}

/** 静态模型（兵器、道具）的接触表 */
export async function writeStaticSheet(file: string, model: ModelData, footer: string, axes = true): Promise<void> {
  const r = await prepare(model);
  const b = model.meshes[0]!.bounds;
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  // 原点处画坐标轴：X 红、Y 绿、Z 蓝，各 10% 模型尺寸
  const L = size * 0.1;
  const overlay = axes
    ? [
        { a: [0, 0, 0] as [number, number, number], b: [L, 0, 0] as [number, number, number], color: [1, 0.2, 0.2] as [number, number, number], dot: 2 },
        { a: [0, 0, 0] as [number, number, number], b: [0, L, 0] as [number, number, number], color: [0.2, 1, 0.2] as [number, number, number] },
        { a: [0, 0, 0] as [number, number, number], b: [0, 0, L] as [number, number, number], color: [0.3, 0.5, 1] as [number, number, number] },
      ]
    : [];
  const views: ViewSpec[] = [
    { yaw: 0, pitch: 0, ortho: true, label: '正面 (相机在 +Z, +X 朝右)', draw: { unlit: true, overlay } },
    { yaw: 90, pitch: 0, ortho: true, label: '侧面 (相机在 +X, +Z 朝左)', draw: { unlit: true, overlay } },
    { yaw: 35, pitch: 20, label: '卡通光 + 描边', draw: { outline: size * 0.004, overlay } },
  ];
  await renderSheet(file, r, views, 300, 600, 3, footer);
}

/** 最近邻放大（RGB8）：把小图放大 k 倍，看"战斗镜头下的实际大小" */
function upscale(rgb: Uint8Array, w: number, h: number, k: number): Uint8Array {
  const out = new Uint8Array(w * k * h * k * 3);
  for (let y = 0; y < h * k; y++) {
    for (let x = 0; x < w * k; x++) {
      const s = ((Math.floor(y / k) * w) + Math.floor(x / k)) * 3;
      const d = (y * w * k + x) * 3;
      out[d] = rgb[s]!;
      out[d + 1] = rgb[s + 1]!;
      out[d + 2] = rgb[s + 2]!;
    }
  }
  return out;
}

/**
 * 细节层级的对照表：每级一行（LOD0 在最上），四格——静止姿势正面（不打光，看贴图和剪影）、待机 3/4 卡通光 + 描边、
 * 出手的那一拍（兵器挥出去）、战斗镜头下的实际大小（俯角 50°，按 1080p 全图时角色约 64 像素高画、再放大 4 倍看）。
 * 各级同一个取景（按 LOD0 的包围盒），一眼比出缩了什么、丢了什么
 */
export async function writeLodSheet(file: string, levels: ModelData[], footer: string, pick: { idle?: string; attack?: string } = {}): Promise<void> {
  const { loadClipLibrary } = await import('./host');
  const { rigFromSkeleton, buildClips } = await loadClipLibrary();
  const { renderView } = await import('./render');
  const { writeSheet } = await import('./raster');
  const base = levels[0]!;
  const rig = rigFromSkeleton(base.skeleton!, {});
  const all = buildClips(rig) as Record<string, ModelData['clips'][number]>;
  const idle = pick.idle ?? 'idle_unarmed';
  const attack = pick.attack ?? 'sword_combo_1';
  for (const name of [idle, attack]) if (!all[name]) throw new Error(`没有代码片段 ${name}（有：${Object.keys(all).join('、')}）`);
  const clips = [{ ...all[idle]!, name: 'Idle' }, { ...all[attack]!, name: 'Attack1' }];
  const hit = clips[1]!.markers.find((m) => m.name === 'hit');
  const hitFrac = hit && clips[1]!.duration > 0 ? hit.time / clips[1]!.duration : 0.45;
  const b = base.meshes[0]!.bounds;
  // 取景：按身高定一个立着的盒子（不按 T 字站姿的包围盒，那样两臂一撑人就小了）
  const tall = b.max[1] - b.min[1];
  const half = tall * 0.42;
  const frame = { min: [-half, b.min[1], -half] as [number, number, number], max: [half, b.max[1] + tall * 0.04, half] as [number, number, number] };
  const outline = tall * 0.006;
  const W = 280;
  const H = 400;
  const cells: { rgb: Uint8Array; label: string }[] = [];
  for (let i = 0; i < levels.length; i++) {
    const m = { ...levels[i]!, clips };
    const r = await prepare(m);
    const tris = m.meshes[0]!.indices.length / 3;
    const tag = `LOD${i} ${tris}`;
    cells.push({ rgb: renderView(r, { yaw: 0, pitch: 0, ortho: true, draw: { unlit: true }, frame: { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] } }, W, H), label: `${tag} 正面` });
    cells.push({ rgb: renderView(r, { yaw: 30, pitch: 12, clip: 'Idle', frac: 0.3, draw: { outline }, frame }, W, H), label: `${tag} 待机` });
    cells.push({ rgb: renderView(r, { yaw: 35, pitch: 20, clip: 'Attack1', frac: hitFrac, draw: { outline }, frame }, W, H), label: `${tag} 出手` });
    // 战斗镜头：70 × 100 像素的格子里角色六七十像素高（桌面全图时英雄的大小），放大 4 倍
    const small = renderView(r, { yaw: 20, pitch: 50, clip: 'Idle', frac: 0.3, draw: { outline: outline * 1.6 }, frame }, W / 4, H / 4, 1);
    cells.push({ rgb: upscale(small, W / 4, H / 4, 4), label: `${tag} 战斗镜头 ×4` });
  }
  await writeSheet(file, cells, W, H, 4, footer);
}
