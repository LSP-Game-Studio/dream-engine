// 山坡和荒地上成片的灌木：没有它们，树和树之间的坡是一整块平涂的绿，看着像塑料。
// 一丛两张交叉的卡片，借一张树的远景图（trees.ts 的 FarBake）上树冠那一截，按一百来米一块拼成一个网格：几万丛也只有几百次绘制。
// 只管远处；走近了淡出，近处的灌木丛由游戏自己摆模型。哪儿有灌木最好和地面的颜色问同一处噪声，远看两样对得上。
import type { Instance, Material, Renderer } from '@dream/engine';
import type { MeshData } from '@dream/format';

import type { FarBake } from './trees';
import { step01 } from './noise';

export interface ScrubSpot {
  x: number;
  y: number;
  z: number;
  /** 半径（米） */
  s: number;
}

const CELL = 112;
function chunk(spots: ScrubSpot[], views: number, CROWN: readonly [number, number]): MeshData {
  const n = spots.length * 8;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 4), U = new Float32Array(n * 2), I = new Uint32Array(spots.length * 24);
  let v = 0, t = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const q of spots) {
    const r1 = (((q.x * 12.9898 + q.z * 78.233) % 1) + 1) % 1, r2 = (((q.x * 39.346 + q.z * 11.135) % 1) + 1) % 1;
    const w = q.s * (0.95 + 0.4 * r2), h = q.s * (1.0 + 0.5 * r1), warm = 0.8 + 0.45 * r2;
    for (let c = 0; c < 2; c++) {
      const a = r1 * 3.1416 + c * 1.5708, dx = Math.cos(a), dz = -Math.sin(a), view = (Math.floor(r2 * views) + c) % views;
      const base = v;
      for (const [s, up] of [[-1, 0], [1, 0], [1, 1], [-1, 1]] as const) {
        const px = dx * w * s, pz = dz * w * s;
        P.set([q.x + px, q.y - 0.25 + h * up, q.z + pz], v * 3);
        const nl = Math.hypot(px, h * (0.5 + up), pz) || 1;
        N.set([px / nl, (h * (0.5 + up)) / nl, pz / nl], v * 3);
        const g = (up ? 0.95 : 0.5) * (0.85 + 0.3 * r1);
        C.set([g * warm, g, g * 0.92, 1], v * 4);
        U.set([(view + 0.5 + s * 0.44) / views, up ? CROWN[0] : CROWN[1]], v * 2);
        v++;
      }
      I.set([base, base + 1, base + 2, base, base + 2, base + 3, base, base + 2, base + 1, base, base + 3, base + 2], t);
      t += 12;
    }
    for (const [k, p] of [q.x, q.y, q.z].entries()) (lo[k] = Math.min(lo[k]!, p - 4)), (hi[k] = Math.max(hi[k]!, p + 5));
  }
  return { name: 'scrub', positions: P, normals: N, colors: C, uvs: U, indices: I, submeshes: [{ start: 0, count: t, material: 0 }], bounds: { min: lo as [number, number, number], max: hi as [number, number, number] } } as MeshData;
}

export function createScrub(r: Renderer, spots: readonly ScrubSpot[], bake: FarBake, o: { /** 比这近的淡出（米，缺省 120） */ near?: number; /** 树冠在远景图里占的那一截（上沿、下沿，缺省 0.03–0.6） */ crown?: readonly [number, number]; tint?: readonly [number, number, number] } = {}): { update(eye: readonly number[]): void } {
  const near = o.near ?? 120;
  const material: Material = r.createMaterial({ name: 'scrub-far', kind: 'pbr', baseColor: [...(o.tint ?? [0.5, 0.56, 0.44]), 1] as [number, number, number, number], texture: bake.texture, alphaMode: 'mask', alphaCutoff: 0.35, roughness: 1, metallic: 0, specular: 0, envScale: 0, doubleSided: false, outline: false });
  const cells = new Map<string, ScrubSpot[]>();
  for (const s of spots) {
    const key = `${Math.floor(s.x / CELL)},${Math.floor(s.z / CELL)}`;
    const at = cells.get(key);
    if (at) at.push(s);
    else cells.set(key, [s]);
  }
  const parts: { x: number; z: number; inst: Instance }[] = [];
  for (const [key, list] of cells) {
    const [i, j] = key.split(',').map(Number) as [number, number];
    parts.push({ x: (i + 0.5) * CELL, z: (j + 0.5) * CELL, inst: r.addStatic(r.createMesh(chunk(list, bake.views, o.crown ?? [0.03, 0.6]), [material]), { castShadow: false }) });
  }
  return {
    update(eye) {
      for (const p of parts) {
        const k = step01(near, near + 60, Math.hypot(p.x - eye[0]!, p.z - eye[2]!));
        const on = k > 0.02;
        if (p.inst.visible !== on) p.inst.visible = on;
        if (on && Math.abs(p.inst.fade - k) > 0.01) p.inst.fade = k;
      }
    },
  };
}
