import { describe, expect, it } from 'vitest';
import type { MeshData, ShapeSet, SkeletonData } from '@dream/format';
import { bodyItem, defaultLook, dress, itemTints, lookItems, wardrobeSlots, type Look, type Wardrobe } from './wardrobe';

const tri = (name: string, y: number): MeshData => ({
  name,
  positions: new Float32Array([0, y, 0, 1, y, 0, 0, y + 1, 0, 0, y, 1, 1, y, 1, 0, y + 1, 1]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
  submeshes: [{ start: 0, count: 6, material: 0 }],
  bounds: { min: [0, y, 0], max: [1, y + 1, 1] },
});
// 每件两个三角形、两个零件；滑杆 tall 把每件最低的点往下拉 0.5 米
const set = (parts: string[]): ShapeSet => ({
  name: 's',
  vertexCount: 6,
  jointCount: 1,
  parts,
  part: new Uint8Array([0, 0, 0, 1, 1, 1]),
  shapes: [{ name: 'tall+', indices: new Uint32Array([0]), positions: new Int16Array([0, -1000, 0]), scale: 0.0005, normals: new Int8Array(3), joints: new Float32Array([0, 0.25, 0]) }],
});
const skeleton: SkeletonData = { name: 'k', joints: [{ name: 'a', parent: -1, rest: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } }], inverseBind: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1]), sockets: [] };
const wardrobe: Wardrobe = {
  name: 'w',
  height: 1.75,
  zones: ['torso', 'legs'],
  items: {
    body: { slot: 'body', parts: ['body_torso', 'body_legs'], covers: [], default: true, dyes: { skin: { parts: ['body_torso', 'body_legs'], color: [1, 1, 1] } }, tints: {} },
    hair_a: { slot: 'hair', parts: ['cap', 'pin'], covers: [], default: true, dyes: { hair: { parts: ['cap'], color: [0.1, 0.1, 0.1], group: 'hair' } }, tints: { cap: [0.1, 0.1, 0.1], pin: [0.5, 0.5, 0.5] } },
    hair_b: { slot: 'hair', parts: ['cap', 'pin'], covers: [], default: false, dyes: { hair: { parts: ['cap'], color: [0.1, 0.1, 0.1], group: 'hair' } }, tints: { cap: [0.1, 0.1, 0.1] } },
    top_a: { slot: 'top', parts: ['cloth', 'trim'], covers: ['torso'], default: true, dyes: { main: { parts: ['cloth'], color: [0, 0, 1] } }, tints: { cloth: [0, 0, 1], trim: [1, 1, 0] } },
  },
};
const files = {
  body: { mesh: tri('body', 0), set: set(['body_torso', 'body_legs']) },
  hair_a: { mesh: tri('hair', 1.5), set: set(['cap', 'pin']) },
  hair_b: { mesh: tri('hair', 1.5), set: set(['cap', 'pin']) },
  top_a: { mesh: tri('top', 1), set: set(['cloth', 'trim']) },
};

describe('衣柜', () => {
  it('槽位、缺省的样子、要用到的件', () => {
    expect(bodyItem(wardrobe)).toBe('body');
    expect(wardrobeSlots(wardrobe)).toEqual([{ slot: 'hair', items: ['hair_a', 'hair_b'] }, { slot: 'top', items: ['top_a'] }]);
    const look = defaultLook(wardrobe);
    expect(look).toEqual({ shapes: {}, wear: { hair: 'hair_a', top: 'top_a' }, dyes: {} });
    expect(lookItems(wardrobe, look)).toEqual(['body', 'hair_a', 'top_a']);
    // 不穿、清单里没有的、放错槽位的都跳过
    expect(lookItems(wardrobe, { ...look, wear: { hair: '', top: 'nope' } })).toEqual(['body']);
    expect(lookItems(wardrobe, { ...look, wear: { hair: 'top_a' } })).toEqual(['body']);
    // 身体有几件时，样子里写了哪件用哪件；写的不是身体就用第一件
    const two: Wardrobe = { ...wardrobe, items: { ...wardrobe.items, body_f: { ...wardrobe.items['body']! } } };
    expect(lookItems(two, { ...look, wear: { body: 'body_f' } })).toEqual(['body_f']);
    expect(lookItems(two, { ...look, wear: { body: 'top_a' } })).toEqual(['body']);
    expect(wardrobeSlots(two).some((x) => x.slot === 'body')).toBe(false);
  });

  it('染色：没染的用原色，按组染、单独染都行，单独的优先', () => {
    const look: Look = { shapes: {}, wear: {}, dyes: { '@hair': [1, 0, 0], 'top_a.main': [0, 1, 0] } };
    expect(itemTints(wardrobe, 'hair_a', look)).toEqual({ cap: [1, 0, 0], pin: [0.5, 0.5, 0.5] });
    expect(itemTints(wardrobe, 'top_a', look)).toEqual({ cloth: [0, 1, 0], trim: [1, 1, 0] });
    expect(itemTints(wardrobe, 'hair_a', { ...look, dyes: { '@hair': [1, 0, 0], 'hair_a.hair': [0, 0, 1] } }).cap).toEqual([0, 0, 1]);
    expect(itemTints(wardrobe, 'top_a', { shapes: {}, wear: {}, dyes: {} }).cloth).toEqual([0, 0, 1]);
  });

  it('拼人：衣服盖住的身体不画，颜色乘在顶点色上', () => {
    const d = dress(wardrobe, defaultLook(wardrobe), files, skeleton);
    expect(d.meshes.map((m) => m.item)).toEqual(['body', 'hair_a', 'top_a']);
    // 上衣盖住 torso：身体只剩 legs 那个三角形
    expect([...d.meshes[0]!.mesh.indices]).toEqual([3, 4, 5]);
    expect([...d.meshes[2]!.mesh.colors!.subarray(0, 3)]).toEqual([0, 0, 1]);
    expect([...d.meshes[2]!.mesh.colors!.subarray(12, 15)]).toEqual([1, 1, 0]);
    expect(d.skeleton).toBe(skeleton);
    // 脱了上衣：身体全画
    const bare = dress(wardrobe, { ...defaultLook(wardrobe), wear: { hair: 'hair_a', top: '' } }, files, skeleton);
    expect(bare.meshes[0]!.mesh.indices.length).toBe(6);
    expect(() => dress(wardrobe, defaultLook(wardrobe), { body: files.body }, skeleton)).toThrow(/hair_a/);
  });

  it('滑杆：别的件跟着身体抬，骨架用身体算出来的', () => {
    const d = dress(wardrobe, { ...defaultLook(wardrobe), shapes: { tall: 1 } }, files, skeleton);
    // 身体最低的点往下 0.5 米 → 整个人抬 0.5 米
    expect(d.meshes[0]!.mesh.positions[1]).toBeCloseTo(0);
    expect(d.meshes[0]!.mesh.positions[4]).toBeCloseTo(0.5);
    // 头发自己的那个点也往下 0.5，但抬高量跟身体：1.5 - 0.5 + 0.5，别的点 1.5 + 0.5
    expect(d.meshes[1]!.mesh.positions[1]).toBeCloseTo(1.5);
    expect(d.meshes[1]!.mesh.positions[4]).toBeCloseTo(2);
    expect(d.skeleton.joints[0]!.rest.t[1]).toBeCloseTo(1.75);
    expect(d.height).toBeCloseTo(3);
  });
});
