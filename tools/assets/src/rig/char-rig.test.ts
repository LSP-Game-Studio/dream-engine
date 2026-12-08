import { describe, expect, it } from 'vitest';
import type { JointData, ModelData } from '@dream/format';
import { mat4FromTransform, mat4Mul, transformPoint } from '../math';
import { sampleLocalPose, worldMatrices } from '../pose';
import { detailMetric, mixamoToStandard, parseAttachments, rigMixamoCharacter } from './char-rig';

describe('Mixamo 关节名 → 标准关节', () => {
  it('躯干、四肢、手指、脚趾', () => {
    expect(mixamoToStandard('mixamorig:Hips')).toBe('hips');
    expect(mixamoToStandard('mixamorig:Spine2')).toBe('upper_chest');
    expect(mixamoToStandard('mixamorig:LeftShoulder')).toBe('clavicle_l');
    expect(mixamoToStandard('mixamorig:RightForeArm')).toBe('lowerarm_r');
    expect(mixamoToStandard('mixamorig:LeftHandRing2')).toBe('fingers_l');
    expect(mixamoToStandard('mixamorig:RightHandThumb3')).toBe('thumb_r');
    expect(mixamoToStandard('mixamorigLeftUpLeg')).toBe('thigh_l');
    expect(mixamoToStandard('mixamorig:RightToeBase')).toBe('toe_r');
    expect(mixamoToStandard('mixamorig:Whatever')).toBeNull();
  });
});

describe('重绑到标准骨架', () => {
  // 一根竖着的"骨架"：髋 → 脊柱 → 头，外加一个认不出的关节挂在脊柱下面
  const joint = (name: string, parent: number, y: number): JointData => ({ name, parent, rest: { t: [0, y, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } });
  const joints = [joint('mixamorig:Hips', -1, 1), joint('mixamorig:Spine', 0, 0.2), joint('mixamorig:Head', 1, 0.6), joint('mixamorig:Prop', 1, 0.1)];
  const positions = new Float32Array([0, 0, 0, 0, 2, 0, 0.1, 1, 0]);
  const model: ModelData = {
    name: 't',
    source: 'generated',
    meshes: [
      {
        name: 'm',
        positions,
        normals: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
        submeshes: [{ start: 0, count: 3, material: 0 }],
        bounds: { min: [0, 0, 0], max: [0.1, 2, 0] },
        joints: new Uint16Array([0, 0, 0, 0, 2, 0, 0, 0, 1, 3, 0, 0]),
        weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0]),
      },
    ],
    materials: [],
    textures: [],
    skeleton: { name: 's', joints, inverseBind: new Float32Array(16 * joints.length), sockets: [] },
    clips: [],
  };

  it('缩放到身高、权重并到标准关节、认不出的关节并到父关节', () => {
    const r = rigMixamoCharacter(model, { name: 'c', height: 1.8 });
    const mesh = r.model.meshes[0]!;
    expect(mesh.bounds.min[1]).toBeCloseTo(0);
    expect(mesh.bounds.max[1]).toBeCloseTo(1.8);
    expect(r.unmapped).toEqual(['mixamorig:Prop']);
    const names = r.model.skeleton!.joints.map((j) => j.name);
    // 第三个顶点：Spine 0.5 + Prop 0.5（并到 Spine）→ spine 1.0
    expect(names[mesh.joints![8]!]).toBe('spine');
    expect(mesh.weights![8]).toBeCloseTo(1);
    expect(names[mesh.joints![4]!]).toBe('head');
    expect(r.model.clips).toEqual([]);
    expect(r.rig.height).toBe(1.8);
  });

  it('道具按挂点烘进去：原点落在重绑后骨架的 weapon_r 上，绑在右手骨', () => {
    const prop: ModelData = {
      name: 'att_t',
      source: 'procedural',
      meshes: [
        {
          name: 'att_t',
          positions: new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.5, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2]),
          submeshes: [{ start: 0, count: 3, material: 0 }],
          bounds: { min: [0, 0, 0], max: [0.01, 0.5, 0] },
        },
      ],
      materials: [{ name: 'toon', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: true }],
      textures: [],
      clips: [],
    };
    const r = rigMixamoCharacter(model, { name: 'c', height: 1.8, props: [{ spec: { prop: 'att_t', socket: 'weapon_r' }, prop }] });
    const sk = r.model.skeleton!;
    const socket = sk.sockets.find((s) => s.name === 'weapon_r')!;
    const w = mat4Mul(worldMatrices(sk, sampleLocalPose(sk, undefined, 0))[socket.joint]!, mat4FromTransform(socket.offset));
    const mesh = r.model.meshes[0]!;
    const at = (v: number) => Array.from(mesh.positions.subarray(v * 3, v * 3 + 3));
    const origin = transformPoint(w, [0, 0, 0]);
    const tip = transformPoint(w, [0, 0.5, 0]);
    at(3).forEach((x, k) => expect(x).toBeCloseTo(origin[k]!, 5));
    at(5).forEach((x, k) => expect(x).toBeCloseTo(tip[k]!, 5));
    expect(sk.joints[mesh.joints![3 * 4]!]!.name).toBe('hand_r');
    expect(r.model.materials.map((m) => m.name)).toContain('att_toon');
  });
});

describe('meta.json 的 attachments', () => {
  it('两种写法：按挂点放、按骨头放（joint 可以是一个名字或一串）', () => {
    const specs = parseAttachments([
      { prop: 'att_a', socket: 'weapon_l', rotate: [0, 0, 40], note: '左手' },
      { prop: 'att_b', joint: 'upper_chest', offset: [0, 0.1, -0.1], yaw: 180, pitch: -8, scale: 0.85 },
      { prop: 'att_c', joint: ['chest', 'spine'], offset: [0, 0, 0] },
    ]);
    expect(specs).toEqual([
      { prop: 'att_a', socket: 'weapon_l', rotate: [0, 0, 40] },
      { prop: 'att_b', joints: ['upper_chest'], offset: [0, 0.1, -0.1], yaw: 180, pitch: -8, scale: 0.85 },
      { prop: 'att_c', joints: ['chest', 'spine'], offset: [0, 0, 0], yaw: 0 },
    ]);
    expect(parseAttachments(undefined)).toEqual([]);
  });

  it('写错了说清楚是第几条、哪个字段', () => {
    expect(() => parseAttachments({})).toThrow(/要是数组/);
    expect(() => parseAttachments([{ socket: 'weapon_r' }])).toThrow(/attachments\[0\]\.prop/);
    expect(() => parseAttachments([{ prop: 'a', socket: 'hand' }])).toThrow(/weapon_r \/ weapon_l \/ back \/ hip/);
    expect(() => parseAttachments([{ prop: 'a', socket: 'back', yaw: 10 }])).toThrow(/rotate/);
    expect(() => parseAttachments([{ prop: 'a', joint: 'hips' }])).toThrow(/offset 要是三个数/);
    expect(() => parseAttachments([{ prop: 'a', socket: 'hip' }, { prop: 'b', joint: 'hips', offset: [0, 0, 0], roll: 3 }])).toThrow(/attachments\[1\]：不认识的字段 roll/);
    expect(() => parseAttachments([{ prop: 'a', socket: 'hip', joint: 'hips' }])).toThrow(/只能写一个/);
    expect(() => parseAttachments([{ prop: 'a' }])).toThrow(/要写 socket/);
  });
});

describe('减面的误差度量（detailMetric）', () => {
  // 髋 (0,1,0) → 头 (0,1.6,0)；三个顶点：一个归髋、一个归头、一个归左手
  const joint = (name: string, parent: number, t: [number, number, number]): JointData => ({ name, parent, rest: { t, r: [0, 0, 0, 1], s: [1, 1, 1] } });
  const joints = [joint('mixamorig:Hips', -1, [0, 1, 0]), joint('mixamorig:Head', 0, [0, 0.6, 0]), joint('mixamorig:LeftHand', 0, [0.7, 0.4, 0])];
  const skeleton = { name: 's', joints, inverseBind: new Float32Array(16 * joints.length), sockets: [] };
  const mesh = {
    name: 'm',
    positions: new Float32Array([0.1, 0.9, 0, 0.05, 1.7, 0.02, 0.75, 1.4, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    submeshes: [{ start: 0, count: 3, material: 0 }],
    bounds: { min: [0, 0.9, 0] as [number, number, number], max: [0.75, 1.7, 0.02] as [number, number, number] },
    joints: new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]),
    weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  };

  it('头上的顶点绕头关节放大、手上的绕手腕放大，别处不动', () => {
    const m = detailMetric(mesh, skeleton, 3, 2);
    expect([...m.slice(0, 3)]).toEqual([...mesh.positions.slice(0, 3)]);
    // 头关节在 (0, 1.6, 0)：(0.05, 0.1, 0.02) × 3
    expect(m[3]).toBeCloseTo(0.15);
    expect(m[4]).toBeCloseTo(1.9);
    expect(m[5]).toBeCloseTo(0.06);
    // 左手腕在 (0.7, 1.4, 0)：(0.05, 0, 0) × 2
    expect(m[6]).toBeCloseTo(0.8);
    expect(m[7]).toBeCloseTo(1.4);
  });
});
