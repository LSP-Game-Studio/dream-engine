// 剔除和按批次画：随机摆一场，每一遍画出来的槽位和"一个个实例老老实实判一遍"对得上。不碰显卡：管线和绘制遍都是假的
import { describe, expect, it } from 'vitest';
import { BatchSet, type Kind } from './batches';
import { extractFrustumPlanes, sphereInFrustum } from './cull';
import type { Instance } from './instance';
import { InstanceList } from './instance-list';
import type { Material, Mesh } from './mesh';
import type { Pipelines } from './pipelines';
import { POINT_SHADOW_FACES, pointFaceMatrix, pointGuard } from './pointshadow';
import { INSTANCE_FLOATS } from './shaders';
import { fitShadow } from './shadow';
import type { RenderStats } from './stats';

interface Thing {
  at: number;
  slot: number;
  mesh: Mesh;
  materials: Material[];
  hull: boolean;
  kind: Kind;
  visible: boolean;
  castShadow: boolean;
  views: number;
  late: boolean;
  mover: boolean;
  silhouette: boolean;
  silhouetteOver: boolean;
  ghost: object | null;
  fade: number;
  dissolve: number;
  plain: boolean;
}
type Which = Parameters<BatchSet['drawBatches']>[1];
const COLUMNS: Which[] = ['main', 'late', 'fade', 'top', 'silhouette', 'silhouetteTop', 'ghost', 'outline'];

function random(seed: number): () => number {
  let sd = seed;
  return () => (sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296;
}
const boxPlanes = (x: number, z: number, r: number): Float32Array =>
  extractFrustumPlanes(
    fitShadow({ invViewProj: new Float32Array(16), cameraPos: [0, 0, 0], lightDir: [0.4, 0.8, 0.45], resolution: 1024, maxDistance: 1, casterHeight: 1, backExtend: 20, bounds: { min: [x - r, 0, z - r], max: [x + r, 20, z + r] } }).viewProj,
    new Float32Array(24),
  );

function scene(seed: number, swapped = 0.3, samples = 4) {
  const rnd = random(seed), pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  let pipeId = 0;
  const pipeIds = new Map<string, object>();
  const pipes = {
    formats: { samples },
    meshPipeline: (...k: unknown[]) => {
      const key = k.join();
      let e = pipeIds.get(key);
      if (!e) pipeIds.set(key, (e = { id: ++pipeId, pipeline: { pass: k[0] } }));
      return e;
    },
  } as unknown as Pipelines;
  const materials = Array.from({ length: 9 }, (_, id) => ({ id, kind: id % 2 ? 'pbr' : 'toon', mask: id % 4 === 1, doubleSided: false, decal: id === 8, castShadow: id !== 6, outline: id % 3 === 0, bindGroup: {}, mainGroup: {}, data: Object.assign(new Float32Array(44), { 30: id === 7 ? 0.2 : 0 }) }) as unknown as Material);
  const meshes = Array.from({ length: 7 }, (_, id) => ({ id, skinned: id === 6, depth: null, vertexBuffer: {}, skinBuffer: null, indexBuffer: {}, parts: Array.from({ length: 1 + (id % 4) }, (_, i) => ({ start: id * 100 + i * 3, count: 3, material: pick(materials) })) }) as unknown as Mesh);
  const stats = { drawCalls: 0, triangles: 0 } as RenderStats;
  const set = new BatchSet(pipes, stats, { mode: 'mixed' } as never);
  const list = new InstanceList(), spheres = new Float32Array(3000 * 4), data = new Float32Array(3000 * INSTANCE_FLOATS);
  const things: Thing[] = [];
  let slots = 0;
  const free: number[] = [];
  const add = (): void => {
    const slot = free.pop() ?? slots++, mesh = pick(meshes), odd = rnd() < 0.3, hull = rnd() < 0.2;
    // 有的只换一段的材质：没换的那段就要和别的摆法共用一个批次
    const own = rnd() < swapped ? mesh.parts.map((q, i) => (i === 0 ? pick(materials) : q.material)) : undefined;
    const sil = odd && rnd() < 0.3;
    const t = { at: -1, slot, mesh, materials: own ?? mesh.parts.map((q) => q.material), hull, visible: rnd() < 0.9, castShadow: rnd() < 0.8, views: rnd() < 0.8 ? 0xff : Math.floor(rnd() * 32), late: odd && (sil || rnd() < 0.5), mover: odd && rnd() < 0.5, silhouette: sil, silhouetteOver: sil && rnd() < 0.4, ghost: odd && !sil && rnd() < 0.2 ? {} : null, fade: odd ? pick([0, 0.5, 1, 1]) : 1, dissolve: odd ? pick([0, 0.4, 1]) : 0 } as Thing;
    t.plain = !t.late && !t.mover && !t.silhouette && !t.ghost && t.fade >= 1 && t.dissolve <= 0;
    t.kind = set.retainKind(mesh, own, hull);
    // 挨着加进来的挨在一起：一部分整组落在视锥里头，一部分压着边，一部分全在外面
    const cx = (Math.floor(things.length / 64) % 9) * 40 - 160;
    spheres.set([cx + rnd() * 30, rnd() * 10, rnd() * 60 - 30, 0.1 + rnd() * 3], slot * 4);
    data[slot * INSTANCE_FLOATS + 25] = t.dissolve;
    data[slot * INSTANCE_FLOATS + 26] = t.fade;
    things.push(t);
    list.add(t as unknown as Instance);
  };
  /** 一片一个样的（远景树那种）：满满一组同一种摆法、都是普通摆件。要在 add 之前加，才正好占满一组 */
  let kept = 0;
  const grove = (): void => {
    const mesh = pick(meshes.slice(0, 6)), casts = rnd() < 0.8, views = rnd() < 0.7 ? 0xff : 1 << 4, x = rnd() * 260 - 130, wide = 10 + rnd() * 60;
    for (let i = 0; i < 64; i++) {
      const slot = slots++;
      const t = { at: -1, slot, mesh, materials: mesh.parts.map((q) => q.material), hull: false, visible: true, castShadow: casts, views, late: false, mover: false, silhouette: false, silhouetteOver: false, ghost: null, fade: 1, dissolve: 0, plain: true, kind: set.retainKind(mesh, undefined, false) } as unknown as Thing;
      spheres.set([x + rnd() * wide, rnd() * 10, (rnd() - 0.5) * wide, 0.1 + rnd() * 3], slot * 4);
      data[slot * INSTANCE_FLOATS + 26] = 1;
      things.push(t);
      list.add(t as unknown as Instance);
    }
    kept += 64;
  };
  const drop = (): void => {
    const t = things.splice(kept + Math.floor(rnd() * (things.length - kept)), 1)[0]!;
    list.remove(t as unknown as Instance);
    set.releaseKind(t.kind);
    free.push(t.slot);
  };
  return { rnd, set, list, spheres, data, things, stats, add, drop, grove };
}

describe('批次', () => {
  it.each([['杂的', 11, 0, 4], ['有成片一个样的', 12, 14, 4], ['有成片一个样的，都不换材质', 13, 14, 4], ['主遍 1 采样：溶解中的走淡出那一列', 11, 0, 1]] as const)('每一遍画出来的槽位，和一个个实例判出来的一样；跳过的级联一个都不画（%s）', (_, seed, groves, samples) => {
    const w = scene(seed, seed === 13 ? 0 : 0.3, samples);
    for (let i = 0; i < groves; i++) w.grove();
    for (let i = 0; i < 900; i++) w.add();
    let table = new Uint32Array(8), used = 0, drawnTotal = 0, shadowDraws = 0, shadowParts = 0;
    for (let round = 0; round < 12; round++) {
      for (let k = 0; k < 60; k++) (w.rnd() < 0.5 ? w.drop : w.add)();
      const cam = boxPlanes(w.rnd() * 200 - 100, 0, 30 + w.rnd() * 60);
      const cascades = 4, skyAt = round % 3 === 0 ? 3 : -1, skip = round % 4 === 1 ? 0b0110 : 0, least = [0, 0.5, 1.5, 0];
      // 有几轮只画一段高度（东西散在 0..10 米）
      const low = round % 3 === 1 ? 4 : -Infinity, high = round % 4 === 2 ? 7 : Infinity;
      const light = new Float32Array(24 * cascades);
      for (let c = 0; c < cascades; c++) light.set(boxPlanes(w.rnd() * 60 - 30, 0, 15 * (c + 1)), c * 24);
      used = w.set.cull(w.list, w.spheres, w.data, cam, light, cascades, (n) => (table.length < n ? (table = new Uint32Array(n)) : table), skyAt, undefined, null, least, skip, low, high);
      expect(used).toBeLessThanOrEqual(table.length);
      expect(w.list.alike.subarray(0, groves).every((a) => a === 1)).toBe(true);
      // 由近到远画：换的只是先后，画出来的一样
      w.set.orderNear(used % 2 === 1, table, w.spheres, [cam[3]! % 200, 5, 30]);

      // 老老实实判一遍："哪一遍 : 网格 : 从第几个索引画 : 材质" → 槽位
      const want = new Map<string, number[]>();
      const put = (which: string, t: Thing, i: number): void => {
        const key = `${which}:${t.mesh.parts[i]!.start}:${t.materials[i]!.id}:${t.hull}`;
        (want.get(key) ?? want.set(key, []).get(key)!).push(t.slot);
      };
      for (const t of w.things) {
        if (!t.visible) continue;
        const [x, y, z, r] = w.spheres.subarray(t.slot * 4, t.slot * 4 + 4) as unknown as [number, number, number, number];
        if (y + r <= low || y - r >= high) continue;
        const inCam = (t.views & 1) !== 0 && sphereInFrustum(cam, x, y, z, r);
        t.materials.forEach((m, i) => {
          if (t.ghost) {
            if (inCam && t.mesh.skinned) put('ghost', t, i);
            return;
          }
          if (t.dissolve >= 1) return;
          if (inCam && t.fade > 0) {
            const soft = t.fade < 1 || (samples === 1 && t.dissolve > 0), top = t.silhouetteOver && !soft;
            const col = top ? 'top' : soft || m.decal ? 'fade' : t.late ? 'late' : 'main';
            put(col, t, i);
            if (top) put('silhouetteTop', t, i);
            else if (t.silhouette) put('silhouette', t, i);
            if (m.outline && t.hull) put('outline', t, i);
          }
          if (!t.castShadow || !m.castShadow) return;
          for (let c = 0; c < cascades; c++) {
            if (skip & (1 << c)) continue;
            const sky = c === skyAt;
            if (sky ? t.mover || m.mask : !(t.views & (2 << c)) || r < Math.fround(least[c]!)) continue;
            if (sphereInFrustum(light.subarray(c * 24, c * 24 + 24), x, y, z, r)) put(`shadow${c}`, t, i);
          }
        });
      }

      const got = new Map<string, number[]>();
      const record = (which: Which, cascade: number): void => {
        let material: Material | null = null;
        // 主遍的几列绑材质的 mainGroup（带远层的材质多几张图），影子、描边、剪影绑普通的那一组：绑错了这儿就找不到材质
        const main = which === 'main' || which === 'late' || which === 'fade' || which === 'top';
        const groups = new Map(w.things.flatMap((t) => t.materials.map((m) => [main ? m.mainGroup : m.bindGroup, m] as const)));
        const seen: { part: number; id: number; slots: number[] }[] = [], things = new Map(w.things.map((t) => [t.slot, t]));
        const pass = {
          setPipeline() {},
          setBindGroup: (_: number, g: GPUBindGroup) => (material = groups.get(g)!),
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed: (indices: number, count: number, start: number, __: number, first: number) => {
            expect(first + count).toBeLessThanOrEqual(used);
            const slots = [...table.subarray(first, first + count)];
            if (which !== 'shadow') return void (expect(indices).toBe(3), seen.push({ part: start, id: material!.id, slots }));
            // 阴影遍：挨着的几段一次画完，拆开来一段段对；镂空的、随风摆的一段一次、绑着自己的材质
            shadowDraws++;
            for (let at = start; at < start + indices; at += 3) for (const slot of slots) {
              const own = things.get(slot)!.materials[things.get(slot)!.mesh.parts.findIndex((q) => q.start === at)]!;
              if (own.mask || own.data[30]) expect([indices, material!.id]).toEqual([3, own.id]);
              seen.push({ part: at, id: own.id, slots: [slot] });
            }
          },
        } as unknown as GPURenderPassEncoder;
        w.set.drawBatches(pass, which, cascade);
        const name = which === 'shadow' ? `shadow${cascade}` : which;
        const hulls = new Map(w.things.map((t) => [t.slot, t.hull]));
        for (const q of seen) for (const slot of q.slots) {
          const key = `${name}:${q.part}:${q.id}:${hulls.get(slot)}`;
          (got.get(key) ?? got.set(key, []).get(key)!).push(slot);
          drawnTotal++;
        }
      };
      for (const c of COLUMNS) record(c, 0);
      for (let c = 0; c < cascades; c++) record('shadow', c);
      shadowParts += new Set([...want.keys()].filter((k) => k.startsWith('shadow'))).size;
      // 增减过以后顺序还是排好的，该在的都在
      const inner = w.set as unknown as { batches: Map<string, unknown>; sortedBatches: { mainPipe: { id: number }; material: { id: number }; mesh: { id: number } }[] }, order = inner.sortedBatches.map((b) => b.mainPipe.id * 1e6 + b.material.id * 1e3 + b.mesh.id);
      expect(new Set(inner.sortedBatches)).toEqual(new Set(inner.batches.values()));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      const tidy = (m: Map<string, number[]>) => Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, v.sort((a, b) => a - b)]));
      expect(tidy(got)).toEqual(tidy(want));
    }
    expect(drawnTotal).toBeGreaterThan(5000);
    if (seed === 13) expect(shadowDraws).toBeLessThan(shadowParts * 0.8);
  });

  it('由近到远画：不透明的在前、镂空的在后，各自越往后越远', () => {
    const w = scene(11, 0.3);
    for (let i = 0; i < 400; i++) w.add();
    const cam = boxPlanes(0, 0, 900), eye = [40, 10, -60];
    let table = new Uint32Array(0);
    w.set.cull(w.list, w.spheres, w.data, cam, new Float32Array(0), 0, (n) => (table = new Uint32Array(n)));
    w.set.orderNear(true, table, w.spheres, eye);
    const seen: { mask: boolean; near: number }[] = [];
    let mask = false;
    const byGroup = new Map(w.things.flatMap((t) => t.materials.map((m) => [m.mainGroup, m] as const)));
    w.set.drawBatches({
      setPipeline() {}, setVertexBuffer() {}, setIndexBuffer() {},
      setBindGroup: (_: number, g: GPUBindGroup) => (mask = byGroup.get(g)!.mask),
      drawIndexed: (_: number, count: number, __: number, ___: number, first: number) => {
        const near = [...table.subarray(first, first + count)].map((q) => Math.hypot(w.spheres[q * 4]! - eye[0]!, w.spheres[q * 4 + 1]! - eye[1]!, w.spheres[q * 4 + 2]! - eye[2]!) - w.spheres[q * 4 + 3]!);
        seen.push({ mask, near: Math.min(...near) });
      },
    } as unknown as GPURenderPassEncoder, 'main');
    expect(seen.length).toBeGreaterThan(20);
    for (let i = 1; i < seen.length; i++) {
      expect(Number(seen[i]!.mask)).toBeGreaterThanOrEqual(Number(seen[i - 1]!.mask));
      // 一桶是 √2 倍的距离
      if (seen[i]!.mask === seen[i - 1]!.mask && seen[i]!.near > 1) expect(seen[i]!.near * 1.42).toBeGreaterThan(seen[i - 1]!.near);
    }
  });

  it('同一种摆法的几段共用可见表里的一份；实例都拿掉以后摆法和批次也没了', () => {
    const w = scene(3, 0);
    for (let i = 0; i < 300; i++) w.add();
    const cam = boxPlanes(0, 0, 900);
    let table = new Uint32Array(0);
    const cull = (): number => w.set.cull(w.list, w.spheres, w.data, cam, new Float32Array(0), 0, (n) => (table = new Uint32Array(n)));
    cull();
    const naive = w.things.reduce((n, t) => n + (t.visible && t.dissolve < 1 && t.fade > 0 ? t.mesh.parts.length : 0), 0);
    expect(table.length).toBeLessThan(naive);
    while (w.things.length) w.drop();
    expect(cull()).toBe(0);
    const inner = w.set as unknown as { batches: Map<string, unknown>; kinds: Map<string, unknown> };
    expect(inner.batches.size + inner.kinds.size).toBe(0);
  });
});

describe('剔除：点光的六面', () => {
  it('按组先判和一个个判的结果一样；够不着的、空着的名额、不进最近那张级联的都不进', () => {
    const N = 900, SUNS = 1, LIGHTS = 2, cascades = SUNS + LIGHTS * POINT_SHADOW_FACES;
    let sd = 7;
    const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
    const set = new BatchSet({ formats: { samples: 4 }, meshPipeline: () => ({ id: 0 }) } as never, {} as never, {} as never);
    const material = { id: 1, kind: 'pbr', mask: false, doubleSided: false, decal: false, castShadow: true, data: new Float32Array(44) }, mesh = { id: 1, skinned: false, parts: [{ material }] };
    const kind = set.retainKind(mesh as never, undefined, false);
    const list = new InstanceList(), spheres = new Float32Array(N * 4), data = new Float32Array(N * INSTANCE_FLOATS);
    for (let slot = 0; slot < N; slot++) {
      spheres.set([rnd() * 60 - 30, rnd() * 4, rnd() * 60 - 30, 0.1 + rnd()], slot * 4);
      data[slot * INSTANCE_FLOATS + 26] = 1;
      list.add({ at: -1, slot, visible: slot % 7 !== 0, castShadow: slot % 5 !== 0, views: slot % 11 === 0 ? 4 : 0xff, plain: slot % 3 === 0, kind } as unknown as Instance);
    }
    // 相机和主光什么都看不见：只剩点光那几列。第二盏空着
    const planes = new Float32Array(24 * cascades), none = new Float32Array(24).fill(0), at: [number, number, number] = [3, 2, -4], reach = 9;
    for (let i = 3; i < 24; i += 4) none[i] = -1e6;
    planes.set(none, 0);
    const m = new Float32Array(16);
    for (let k = 0; k < LIGHTS; k++) for (let f = 0; f < POINT_SHADOW_FACES; f++) {
      pointFaceMatrix(m, at, f, 0.05, reach, pointGuard(512));
      extractFrustumPlanes(m, planes.subarray((SUNS + k * POINT_SHADOW_FACES + f) * 24, (SUNS + k * POINT_SHADOW_FACES + f) * 24 + 24));
    }
    let table = new Uint32Array(0);
    set.cull(list, spheres, data, none, planes, cascades, (n) => (table = new Uint32Array(n)), -1, SUNS, new Float32Array([...at, reach, 0, 0, 0, 0]));
    let some = 0;
    for (let c = 1; c < cascades; c++) {
      const col = kind.shadow[c]!, got = [...table.subarray(col.start, col.start + col.count)].sort((a, b) => a - b), want: number[] = [];
      if (c < SUNS + POINT_SHADOW_FACES) for (let s = 0; s < N; s++) {
        const [x, y, z, r] = spheres.subarray(s * 4, s * 4 + 4) as unknown as [number, number, number, number];
        if (s % 7 === 0 || s % 5 === 0 || s % 11 === 0 || Math.hypot(x - at[0], y - at[1], z - at[2]) > reach + r) continue;
        if (sphereInFrustum(planes.subarray(c * 24, c * 24 + 24), x, y, z, r)) want.push(s);
      }
      expect(got).toEqual(want);
      some += want.length;
    }
    expect(some).toBeGreaterThan(20);
  });
});
