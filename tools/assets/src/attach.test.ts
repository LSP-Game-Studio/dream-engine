// 挂件烘进蒙皮网格：位置、朝向、刚性绑定、材质和顶点色。
import type { JointData, MaterialData, MeshData, ModelData } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { attachProp } from './attach';
import { mat4FromTransform, mat4Invert, mat4Mul, transformPoint, type Mat4 } from './math';
import { sampleLocalPose, skinModel, worldMatrices } from './pose';
import { roundTripProblems, validateModel } from './verify';

const joint = (name: string, parent: number, t: [number, number, number]): JointData => ({ name, parent, rest: { t, r: [0, 0, 0, 1], s: [1, 1, 1] } });

/** 两根骨头（根在原点、脊柱在 y = 1）和一个三角形的小人 */
function tinyChar(): ModelData {
  const joints = [joint('root', -1, [0, 0, 0]), joint('spine', 0, [0, 1, 0])];
  const world: Mat4[] = [];
  joints.forEach((j, i) => {
    const local = mat4FromTransform(j.rest);
    world.push(j.parent < 0 ? local : mat4Mul(world[j.parent]!, local));
    void i;
  });
  const inverseBind = new Float32Array(joints.length * 16);
  world.forEach((m, i) => inverseBind.set(mat4Invert(m), i * 16));
  const mesh: MeshData = {
    name: 'body',
    positions: new Float32Array([-0.2, 0, 0, 0.2, 0, 0, 0, 1.6, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 1, 1, 1, 0.5, 0]),
    joints: new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]),
    weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    indices: new Uint32Array([0, 1, 2]),
    submeshes: [{ start: 0, count: 3, material: 0 }],
    bounds: { min: [-0.2, 0, 0], max: [0.2, 1.6, 0] },
  };
  const skin: MaterialData = { name: 'skin', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: true };
  return {
    name: 'tiny',
    source: 'placeholder',
    meshes: [mesh],
    materials: [skin],
    textures: [],
    skeleton: { name: 'tiny', joints, inverseBind, sockets: [] },
    clips: [
      {
        name: 'Lean',
        duration: 1,
        loop: false,
        markers: [],
        // 脊柱绕 Z 转 90°：+Y → −X
        tracks: [{ joint: 1, r: { times: new Float32Array([0, 1]), values: new Float32Array([0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2]) } }],
      },
    ],
  };
}

/** 一个三角形的挂件：贴身的那一点在原点，往 +Z 伸出 0.3 米；两种材质各一个子网格 */
function tinyProp(): ModelData {
  const toon: MaterialData = { name: 'toon', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: true };
  const glow: MaterialData = { name: 'glow', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: true, outline: false, unlit: true };
  return {
    name: 'att_test',
    source: 'procedural',
    meshes: [
      {
        name: 'att_test',
        positions: new Float32Array([-0.1, 0, 0, 0.1, 0, 0, 0, 0, 0.3, 0, 0.2, 0.3, 0.1, 0.2, 0.3, 0, 0.3, 0.3]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        colors: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]),
        ao: new Float32Array([0.5, 0.6, 0.7, 1, 1, 1]),
        indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
        submeshes: [
          { start: 0, count: 3, material: 0 },
          { start: 3, count: 3, material: 2 },
        ],
        bounds: { min: [-0.1, 0, 0], max: [0.1, 0.3, 0.3] },
      },
    ],
    materials: [toon, { ...toon, name: 'card', doubleSided: true, outline: false }, glow],
    textures: [],
    clips: [],
  };
}

describe('attachProp', () => {
  it('背在背后（yaw 180）：原点落在骨头位置加偏移，挂件的 +Z 朝角色的 −Z', () => {
    const model = attachProp(tinyChar(), tinyProp(), { prop: 'att_test', joints: ['no_such', 'spine'], offset: [0, 0.1, -0.05], yaw: 180 });
    const mesh = model.meshes[0]!;
    expect(mesh.positions.length / 3).toBe(9);
    // 挂件的第三个顶点 (0, 0, 0.3) → 转 180° 是 (0, 0, −0.3) → 平移到 (0, 1.1, −0.35)
    const p = Array.from(mesh.positions.subarray(5 * 3, 5 * 3 + 3));
    expect(p[0]).toBeCloseTo(0, 6);
    expect(p[1]).toBeCloseTo(1.1, 6);
    expect(p[2]).toBeCloseTo(-0.35, 6);
    // 第一个顶点 (−0.1, 0, 0) → (0.1, 1.1, −0.05)
    expect(mesh.positions[3 * 3]).toBeCloseTo(0.1, 6);
    // 法线一起转：(0, 0, 1) → (0, 0, −1)
    expect(mesh.normals[6 * 3 + 2]).toBeCloseTo(-1, 6);
    expect(mesh.bounds.min[2]).toBeCloseTo(-0.35, 6);
  });

  it('俯仰和缩放：先缩放、再绕 X、再绕 Y', () => {
    const model = attachProp(tinyChar(), tinyProp(), { prop: 'att_test', joints: ['root'], offset: [0, 0, 0], yaw: 0, pitch: 90, scale: 2 });
    // (0, 0, 0.3) × 2 = (0, 0, 0.6)；绕 X 转 +90°（顶端往 +Z 倒）：+Z → −Y
    const p = Array.from(model.meshes[0]!.positions.subarray(5 * 3, 5 * 3 + 3));
    expect(p[1]).toBeCloseTo(-0.6, 6);
    expect(p[2]).toBeCloseTo(0, 6);
  });

  it('刚性绑在那根骨头上：权重 1；骨头转的时候整件跟着转', () => {
    const model = attachProp(tinyChar(), tinyProp(), { prop: 'att_test', joints: ['spine'], offset: [0, 0, 0], yaw: 0 });
    const mesh = model.meshes[0]!;
    for (let v = 3; v < 9; v++) {
      expect(Array.from(mesh.joints!.subarray(v * 4, v * 4 + 4))).toEqual([1, 0, 0, 0]);
      expect(Array.from(mesh.weights!.subarray(v * 4, v * 4 + 4))).toEqual([1, 0, 0, 0]);
    }
    // 老顶点的绑定不动
    expect(Array.from(mesh.joints!.subarray(0, 12))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
    // 片段末尾脊柱绕 Z 转了 90°：挂件上的 (0.1, 1, 0)（相对骨头 +X 0.1）转到 (0, 1.1, 0)
    const posed = skinModel(model, model.clips[0]!, 1)[0]!.positions;
    expect(posed[4 * 3]).toBeCloseTo(0, 5);
    expect(posed[4 * 3 + 1]).toBeCloseTo(1.1, 5);
    // 静止姿势下就在摆的位置上
    const rest = skinModel(model, undefined, 0)[0]!.positions;
    expect(rest[4 * 3]).toBeCloseTo(0.1, 5);
    expect(rest[4 * 3 + 1]).toBeCloseTo(1, 5);
    void transformPoint;
  });

  it('材质：挂件用到的每种材质追加一个 att_ 前缀的无贴图材质，没用到的不加；再挂一件时复用', () => {
    const model = tinyChar();
    attachProp(model, tinyProp(), { prop: 'att_test', joints: ['spine'], offset: [0, 0, 0], yaw: 0 });
    expect(model.materials.map((m) => m.name)).toEqual(['skin', 'att_toon', 'att_glow']);
    expect(model.materials[2]!.unlit).toBe(true);
    expect(model.materials[1]!.texture).toBeUndefined();
    const sm = model.meshes[0]!.submeshes;
    expect(sm.map((s) => s.material)).toEqual([0, 1, 2]);
    expect(sm.map((s) => [s.start, s.count])).toEqual([[0, 3], [3, 3], [6, 3]]);
    expect(Array.from(model.meshes[0]!.indices)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    attachProp(model, tinyProp(), { prop: 'att_test', joints: ['root'], offset: [0, 0, 0], yaw: 0 });
    expect(model.materials.length).toBe(3);
    expect(model.meshes[0]!.positions.length / 3).toBe(15);
  });

  it('顶点色：角色原有的顶点补成白色，挂件的照抄；AO 同理；UV 补零', () => {
    const model = attachProp(tinyChar(), tinyProp(), { prop: 'att_test', joints: ['spine'], offset: [0, 0, 0], yaw: 0 });
    const mesh = model.meshes[0]!;
    expect(Array.from(mesh.colors!.subarray(0, 4))).toEqual([1, 1, 1, 1]);
    expect(Array.from(mesh.colors!.subarray(3 * 4, 3 * 4 + 4))).toEqual([1, 0, 0, 1]);
    expect(Array.from(mesh.colors!.subarray(6 * 4, 6 * 4 + 4))).toEqual([0, 1, 0, 1]);
    expect(Array.from(mesh.ao!)).toEqual([1, 1, 1, 0.5, 0.6000000238418579, 0.699999988079071, 1, 1, 1]);
    expect(mesh.uvs!.length).toBe(18);
    expect(mesh.uvs![3 * 2]).toBe(0);
  });

  it('结果过结构自检和编码往返', () => {
    const model = attachProp(tinyChar(), tinyProp(), { prop: 'att_test', joints: ['spine'], offset: [0, 0, 0], yaw: 0 });
    expect(validateModel(model)).toEqual([]);
    expect(roundTripProblems(model)).toEqual([]);
  });

  it('找不到骨头、不是蒙皮模型：抛错并说清楚是谁', () => {
    expect(() => attachProp(tinyChar(), tinyProp(), { prop: 'att_test', joints: ['nope'], offset: [0, 0, 0], yaw: 0 })).toThrow(/nope/);
    const bare = tinyChar();
    delete bare.skeleton;
    expect(() => attachProp(bare, tinyProp(), { prop: 'att_test', joints: ['spine'], offset: [0, 0, 0], yaw: 0 })).toThrow(/不是蒙皮模型/);
  });
});

describe('attachProp 按挂点放', () => {
  /** tinyChar 加一个挂点：挂在脊柱上，往 +X 挪 0.2、绕 Z 转 90°（挂点的 +Y → 模型的 −X） */
  function withSocket(): ModelData {
    const m = tinyChar();
    m.skeleton!.sockets.push({ name: 'grip', joint: 1, offset: { t: [0.2, 0, 0], r: [0, 0, Math.SQRT1_2, Math.SQRT1_2], s: [1, 1, 1] } });
    return m;
  }
  /** 挂点在某个姿势下的世界矩阵：和运行时把东西挂到挂点上一样算 */
  function socketWorld(model: ModelData, clip: ModelData['clips'][number] | undefined, time: number): Mat4 {
    const sk = model.skeleton!;
    const s = sk.sockets.find((x) => x.name === 'grip')!;
    return mat4Mul(worldMatrices(sk, sampleLocalPose(sk, clip, time))[s.joint]!, mat4FromTransform(s.offset));
  }

  it('静止姿势：挂件的原点和轴落在挂点上（+Y 沿挂点的 +Y），绑在挂点的骨头上', () => {
    const model = attachProp(withSocket(), tinyProp(), { prop: 'att_test', socket: 'grip' });
    const mesh = model.meshes[0]!;
    // 挂件的第一个顶点 (−0.1, 0, 0)：挂点的 −X 转 90° 是模型的 −Y → (0.2, 1 − 0.1, 0)
    expect(Array.from(mesh.positions.subarray(9, 12)).map((v) => +v.toFixed(5))).toEqual([0.2, 0.9, 0]);
    // 第四个顶点 (0, 0.2, 0.3)：挂点的 +Y → 模型的 −X
    const p = Array.from(mesh.positions.subarray(6 * 3, 6 * 3 + 3));
    expect(p[0]).toBeCloseTo(0.2 - 0.2, 5);
    expect(p[1]).toBeCloseTo(1, 5);
    expect(p[2]).toBeCloseTo(0.3, 5);
    // 法线一起转：(0, 1, 0) → (−1, 0, 0)
    expect(mesh.normals[3 * 3]).toBeCloseTo(-1, 5);
    for (let v = 3; v < 9; v++) expect(Array.from(mesh.joints!.subarray(v * 4, v * 4 + 4))).toEqual([1, 0, 0, 0]);
  });

  it('任意姿势下都和"运行时挂到挂点上"重合：蒙皮后的顶点 = 挂点的世界矩阵 × 挂件的局部坐标', () => {
    const model = attachProp(withSocket(), tinyProp(), { prop: 'att_test', socket: 'grip' });
    const prop = tinyProp().meshes[0]!.positions;
    for (const t of [0, 0.4, 1]) {
      const posed = skinModel(model, model.clips[0]!, t)[0]!.positions;
      const w = socketWorld(model, model.clips[0]!, t);
      for (let i = 0; i < 6; i++) {
        const want = transformPoint(w, prop.subarray(i * 3, i * 3 + 3));
        for (let k = 0; k < 3; k++) expect(posed[(3 + i) * 3 + k]).toBeCloseTo(want[k]!, 5);
      }
    }
  });

  it('offset、rotate、scale 都在挂点自己的坐标系里：先缩放、再转（X → Y → Z）、再挪', () => {
    const model = attachProp(withSocket(), tinyProp(), { prop: 'att_test', socket: 'grip', offset: [0, 0.5, 0], rotate: [90, 0, 0], scale: 2 });
    // (0, 0, 0.3) × 2 = (0, 0, 0.6)；绕 X 转 90°：→ (0, −0.6, 0)；挪 (0, 0.5, 0)：→ (0, −0.1, 0)（挂点坐标）
    // 挂点 → 模型：+Y → −X，所以是 (0.1, 0, 0) + 挂点原点 (0.2, 1, 0) = (0.3, 1, 0)
    const p = Array.from(model.meshes[0]!.positions.subarray(5 * 3, 5 * 3 + 3));
    expect(p[0]).toBeCloseTo(0.3, 5);
    expect(p[1]).toBeCloseTo(1, 5);
    expect(p[2]).toBeCloseTo(0, 5);
    // 法线不带缩放：仍是单位长
    const n = model.meshes[0]!.normals.subarray(6 * 3, 6 * 3 + 3);
    expect(Math.hypot(n[0]!, n[1]!, n[2]!)).toBeCloseTo(1, 5);
    expect(validateModel(model)).toEqual([]);
  });

  it('没有这个挂点：抛错并列出有哪些', () => {
    expect(() => attachProp(withSocket(), tinyProp(), { prop: 'att_test', socket: 'weapon_r' })).toThrow(/weapon_r.*grip/);
  });
});
