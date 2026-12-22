import { describe, expect, it } from 'vitest';
import { DecalSystem } from './decals';
import { DECAL_INSTANCE_FLOATS as F, DECAL_LIGHT_SHADER, DECAL_SHADER, MARK_LATE_SHADER } from './fxshaders';

const base = { position: [0, 0, 0] as [number, number, number], size: 1, color: [0.1, 0, 0] as [number, number, number] };

describe('投影贴花', () => {
  it('缺省朝上：横轴 +x、纵轴 +z；给了打击方向横轴就顺着它（投到面上）', () => {
    const s = new DecalSystem(16);
    s.add(base);
    s.add({ ...base, direction: [0, 5, 2] });
    s.add({ ...base, normal: [1, 0, 0] });
    const { data, count } = s.build();
    expect(count).toBe(3);
    expect(Array.from(data.subarray(4, 7))).toEqual([1, 0, 0]);
    expect(Array.from(data.subarray(8, 11)).map(Math.abs)).toEqual([0, 0, 1]);
    expect(data[F + 6]).toBeCloseTo(1, 6);
    expect(data[F + 5]).toBeCloseTo(0, 6);
    // 墙上的：两根轴都垂直于墙的法线
    expect(data[2 * F + 4]).toBeCloseTo(0, 6);
    expect(data[2 * F + 8]).toBeCloseTo(0, 6);
  });
  it('没有贴图：格子编号写成解析形状的负数；有贴图照写', () => {
    const s = new DecalSystem(16);
    s.add({ ...base, pattern: 'crack' });
    s.add({ ...base, sprite: 5 });
    const { data } = s.build();
    expect(data[20]).toBe(-3);
    expect(data[F + 20]).toBe(5);
  });
  it('洇开、变干、自发光凉下来、到点淡出后自己没', () => {
    const s = new DecalSystem(16);
    s.add({ ...base, grow: 1, growFrom: 0.5, wet: 1, dry: 2, dryTo: 0, emissive: [4, 0, 0], emissiveLife: 2, life: 3, fade: 1 });
    let d = s.build().data;
    expect(d[7]).toBeCloseTo(0.5, 6);
    expect(d[21]).toBeCloseTo(0.85, 6);
    s.update(1);
    d = s.build().data;
    expect(d[7]).toBeCloseTo(1, 6);
    expect(d[21]).toBeCloseTo(0, 6);
    expect(d[19]).toBeCloseTo(0.5, 6);
    expect(d[24]).toBeCloseTo(1, 6);
    s.update(2.5);
    expect(s.build().data[15]).toBeCloseTo(0.5, 5);
    s.update(0.6);
    expect(s.count).toBe(0);
  });
  it('环形：不超过容量，快满时最旧的先淡', () => {
    const s = new DecalSystem(1024);
    const first = s.add(base);
    for (let i = 0; i < 960; i++) s.add(base);
    expect(first.fadeAt).toBeLessThan(Infinity);
    for (let i = 0; i < 400; i++) s.add(base);
    expect(s.count).toBe(1024);
    s.update(0.7);
    expect(s.count).toBeLessThan(1024);
    expect(s.count).toBeGreaterThan(400);
  });
  it('着色器：标记的后画版真的换掉了入口（替换没落空），角色的记号两边对得上', () => {
    expect(MARK_LATE_SHADER.split('@fragment').length - 1).toBe(1);
    expect(MARK_LATE_SHADER).toContain('fn markFs(in: VOut) -> FsOut {');
    expect(DECAL_SHADER).toContain('g.a < -0.2');
  });
  it('光照只在第二遍里算：叠料的那一遍不碰点光和阴影', () => {
    const fs = DECAL_SHADER.slice(DECAL_SHADER.lastIndexOf('@fragment'));
    expect(fs).not.toMatch(/pbrPointLights|shadowSoft/);
    expect(DECAL_LIGHT_SHADER.slice(DECAL_LIGHT_SHADER.lastIndexOf('@fragment')).split('pbrPointLights(').length - 1).toBe(1);
    expect(DECAL_LIGHT_SHADER).not.toContain('fxAtlas');
  });
});
