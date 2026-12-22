// 衣柜：一个角色拆成几个文件（身体、发型、上衣、裤子、鞋、面饰……各一个 .wxm + .shapes），按一份"样子"拼成一个人。
//
// 清单（wardrobe.json，建模脚本写的）列出每一件：占哪个槽位、由哪几件零件组成、盖住身体的哪几个区、哪几处可以染色。
// 样子（Look）是可以存档的小对象：滑杆值、每个槽位穿哪一件、染了什么色。dress 把它变成一组网格和一副骨架。
//
// 约定：
//   · 槽位 'body' 的那一件是身体，总是在；它的零件里叫 'body_<区名>' 的是衣服下面的皮肤，被穿着的衣服盖住的区不画。
//   · 贴图是去了色的（只有明暗和纹理），颜色乘在顶点色上：没染的零件乘清单里的原色（tints），染了的乘样子里的颜色。
//     所以染色不受原来颜色深浅的限制。身体的皮肤、眼睛颜色在贴图里，清单里它们没有原色，染色就是在贴图上再乘一层（调肤色）。
//   · 所有的件共用身体算出来的骨架和抬高量（applyShapes 的 lift），画的时候共用一份关节矩阵。
//   · 颜色都是线性空间 0…1。纯函数，不依赖 DOM / GPU。
import type { MeshData, ShapeSet, SkeletonData } from '@dream/format';
import { applyShapes, hideParts, tintParts, type ShapeValues } from './shapes';

export type Rgb = readonly [number, number, number];

export interface WardrobeItem {
  /** 槽位：一个槽位同时只穿一件（'body'、'hair'、'top'、'bottom'、'shoes'、'sash'、'face'……） */
  slot: string;
  /** 组成它的零件名（和它的 .shapes 里的 parts 一致） */
  parts: string[];
  /** 盖住身体的哪几个区 */
  covers: string[];
  /** 是不是缺省穿着的那一身里的 */
  default: boolean;
  /**
   * 可以染的几处：名字 → 染哪几件零件、原来的颜色。group 相同的几处（分在几件里的头发：底发、发髻、马尾）通常染同一个颜色：
   * 样子里写 '@<group>' 一次染全，单独写了 '<件名>.<染色处>' 的以单独的为准
   */
  dyes: Record<string, { parts: string[]; color: Rgb; group?: string }>;
  /** 'uv' = 这件的贴图坐标顺着发丝摆（v 沿发丝）：发丝高光可以照着它取方向 */
  flow?: 'uv';
  /** 这件是什么料（'linen'、'cotton'、'silk'、'leather'、'skin'、'hair'……）：画的那一侧照着它选细节纹理和反光。不写 = 不做特别处理 */
  surface?: string;
  /** 每件零件的原色（去色时除掉的那个颜色） */
  tints: Record<string, Rgb>;
  triangles?: number;
}

export interface Wardrobe {
  name: string;
  height: number;
  /** 身体分的区 */
  zones: string[];
  items: Record<string, WardrobeItem>;
}

/** 一个角色的样子。能直接 JSON 存档 */
export interface Look {
  /** 滑杆值（捏脸、身材） */
  shapes: Record<string, number>;
  /** 槽位 → 件的名字；'' 或者没写 = 这个槽位不穿 */
  wear: Record<string, string>;
  /** '<件名>.<染色处>' 或 '@<group>' → 颜色 */
  dyes: Record<string, Rgb>;
}

/**
 * 身体是哪一件。清单里 slot 为 body 的可以有几件（同一副网格和形变、贴图不同，比如男女两张脸）：
 * 样子的 wear.body 写了其中一件就用它，没写或者写的不在清单里就用第一件。
 */
export function bodyItem(w: Wardrobe, look?: Look): string {
  const want = look?.wear['body'];
  if (want && w.items[want]?.slot === 'body') return want;
  const id = Object.keys(w.items).find((k) => w.items[k]!.slot === 'body');
  if (!id) throw new Error(`衣柜 ${w.name} 里没有身体（slot 为 body 的件）`);
  return id;
}

/** 清单里所有的身体件（按清单的先后） */
export function bodyItems(w: Wardrobe): string[] {
  return Object.keys(w.items).filter((k) => w.items[k]!.slot === 'body');
}

/** 槽位的顺序（按清单里第一次出现的先后，不含 body）和每个槽位有哪几件 */
export function wardrobeSlots(w: Wardrobe): { slot: string; items: string[] }[] {
  const out: { slot: string; items: string[] }[] = [];
  for (const [id, item] of Object.entries(w.items)) {
    if (item.slot === 'body') continue;
    let s = out.find((x) => x.slot === item.slot);
    if (!s) out.push((s = { slot: item.slot, items: [] }));
    s.items.push(id);
  }
  return out;
}

/** 缺省的样子：滑杆全是 0，每个槽位穿清单里标了 default 的那一件，不染色 */
export function defaultLook(w: Wardrobe): Look {
  const wear: Record<string, string> = {};
  for (const { slot, items } of wardrobeSlots(w)) wear[slot] = items.find((id) => w.items[id]!.default) ?? '';
  return { shapes: {}, wear, dyes: {} };
}

/** 这个样子要用到哪几件（身体在最前）。清单里没有的、槽位对不上的件名忽略（存档比清单新、旧都能读） */
export function lookItems(w: Wardrobe, look: Look): string[] {
  const out = [bodyItem(w, look)];
  for (const { slot } of wardrobeSlots(w)) {
    const id = look.wear[slot];
    if (id && w.items[id]?.slot === slot) out.push(id);
  }
  return out;
}

/** 一件的每个零件乘什么颜色：染了的用样子里的，没染的用原色 */
export function itemTints(w: Wardrobe, id: string, look: Look): Record<string, Rgb> {
  const item = w.items[id]!;
  const out: Record<string, Rgb> = { ...item.tints };
  for (const [name, dye] of Object.entries(item.dyes)) {
    // 身体的几件共用一套染色（肤色）：按第一件身体的名字记的也认
    const c = look.dyes[`${id}.${name}`] ?? (item.slot === 'body' ? look.dyes[`${bodyItem(w)}.${name}`] : undefined) ?? (dye.group ? look.dyes[`@${dye.group}`] : undefined);
    if (c) for (const part of dye.parts) out[part] = c;
  }
  return out;
}

export interface Dressed {
  /** 要画的网格，身体在最前；都绑在 skeleton 上 */
  meshes: { item: string; mesh: MeshData }[];
  skeleton: SkeletonData;
  height: number;
}

/**
 * 按样子拼出一个人。files 要有 lookItems 列出的每一件（网格和形变文件）；skeleton 是身体文件里的骨架。
 */
export function dress(w: Wardrobe, look: Look, files: Readonly<Record<string, { mesh: MeshData; set: ShapeSet }>>, skeleton: SkeletonData): Dressed {
  const ids = lookItems(w, look);
  const covered = new Set(ids.flatMap((id) => w.items[id]!.covers));
  const hidden = w.zones.filter((z) => covered.has(z)).map((z) => `body_${z}`);
  const need = (id: string): { mesh: MeshData; set: ShapeSet } => {
    const f = files[id];
    if (!f) throw new Error(`衣柜 ${w.name}：没有给 ${id} 的文件`);
    return f;
  };
  const values: ShapeValues = look.shapes;
  const body = need(ids[0]!);
  const shaped = applyShapes(body.mesh, skeleton, body.set, values);
  const meshes = ids.map((id, i) => {
    const f = i === 0 ? body : need(id);
    let mesh = i === 0 ? shaped.mesh : applyShapes(f.mesh, skeleton, f.set, values, { lift: shaped.lift }).mesh;
    if (i === 0) mesh = hideParts(mesh, f.set, hidden);
    return { item: id, mesh: tintParts(mesh, f.set, itemTints(w, id, look)) };
  });
  // 身高量到最高的那一件（发髻、冠）
  return { meshes, skeleton: shaped.skeleton, height: Math.max(...meshes.map((m) => m.mesh.bounds.max[1])) };
}
