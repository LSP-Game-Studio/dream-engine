// GLB → ModelData 转换器的单元测试：用 gltf-transform 现搭一个很小的带骨架、带动画的 GLB，
// 拿"按 glTF 规范直接求值"的蒙皮结果当参照，检查转换后的数据（经过骨架折叠、缩放下推、逆绑定换算）蒙皮结果一致。
import { Document, NodeIO, type Node } from '@gltf-transform/core';
import { decodeModel, encodeModel, type ModelData, type Quat, type Vec3 } from '@dream/format';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { convertDocument, transformModel } from './convert';
import { modelToGlb } from './glb-export';
import { attackMarkers } from './markers';
import { mat4FromTrs, mat4Invert, mat4Mul, quatFromAxisAngle, quatSlerp, transformPoint, type Mat4 } from './math';
import { skinModel } from './pose';
import { textureSize } from './textures';
import { roundTripProblems, validateModel } from './verify';

const ARMATURE = { t: [0.1, 0.5, -0.2] as Vec3, r: quatFromAxisAngle([1, 0, 0], Math.PI / 2), s: [2, 2, 2] as Vec3 };

// 顶点写在骨架（Armature）的局部空间里：一条沿 +Y 的带子，三层
const POSITIONS = [-0.1, 0, 0, 0.1, 0, 0, -0.1, 1, 0, 0.1, 1, 0, -0.1, 2, 0, 0.1, 2, 0];
const INDICES = [0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5];
// 中间一层在两组权重里各占一部分，而且关节 1 出现两次：转换器要合并、取前 4、归一
const JOINTS_0 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 1, 2, 0, 2, 0, 0, 0, 2, 0, 0, 0];
const WEIGHTS_0 = [1, 0, 0, 0, 1, 0, 0, 0, 0.3, 0.4, 0.2, 0, 0.3, 0.4, 0.2, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const JOINTS_1 = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const WEIGHTS_1 = [0, 0, 0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

interface Fixture {
  doc: Document;
  joints: Node[];
  ibms: Mat4[];
}

async function buildFixture(): Promise<Fixture> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('scene');
  const armature = doc.createNode('Armature').setTranslation(ARMATURE.t).setRotation(ARMATURE.r).setScale(ARMATURE.s);
  const root = doc.createNode('root').setTranslation([0, 0, 0]);
  const mid = doc.createNode('mid').setTranslation([0, 1, 0]).setRotation(quatFromAxisAngle([0, 0, 1], 0.2));
  const tip = doc.createNode('tip').setTranslation([0, 1, 0]);
  const socket = doc.createNode('socket_bone').setTranslation([0, 0.25, 0]);
  armature.addChild(root);
  root.addChild(mid);
  mid.addChild(tip);
  tip.addChild(socket);
  scene.addChild(armature);

  // 逆绑定 = 关节世界矩阵的逆 × Armature 世界矩阵：网格空间就是 Armature 的局部空间
  const A = mat4FromTrs(ARMATURE.t, ARMATURE.r, ARMATURE.s);
  const Wroot = mat4Mul(A, mat4FromTrs([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]));
  const Wmid = mat4Mul(Wroot, mat4FromTrs([0, 1, 0], quatFromAxisAngle([0, 0, 1], 0.2), [1, 1, 1]));
  const Wtip = mat4Mul(Wmid, mat4FromTrs([0, 1, 0], [0, 0, 0, 1], [1, 1, 1]));
  const ibms = [Wroot, Wmid, Wtip].map((w) => mat4Mul(mat4Invert(w), A));
  const skin = doc
    .createSkin('skin')
    .setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(Float32Array.from(ibms.flatMap((m) => [...m]))).setBuffer(buffer));
  for (const j of [root, mid, tip]) skin.addJoint(j);

  const png = await sharp({ create: { width: 3, height: 5, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } }).png().toBuffer();
  const texture = doc.createTexture('tiny').setMimeType('image/png').setImage(new Uint8Array(png));
  const material = doc.createMaterial('cloth').setBaseColorFactor([0.5, 0.6, 0.7, 1]).setAlphaMode('MASK').setAlphaCutoff(0.3).setDoubleSided(true).setBaseColorTexture(texture);
  const acc = (type: 'VEC3' | 'VEC2' | 'VEC4' | 'SCALAR', array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint8Array<ArrayBuffer>) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', acc('VEC3', Float32Array.from(POSITIONS)))
    .setAttribute('TEXCOORD_0', acc('VEC2', Float32Array.from([0, 1, 1, 1, 0, 0.5, 1, 0.5, 0, 0, 1, 0])))
    .setAttribute('JOINTS_0', acc('VEC4', Uint8Array.from(JOINTS_0)))
    .setAttribute('WEIGHTS_0', acc('VEC4', Float32Array.from(WEIGHTS_0)))
    .setAttribute('JOINTS_1', acc('VEC4', Uint8Array.from(JOINTS_1)))
    .setAttribute('WEIGHTS_1', acc('VEC4', Float32Array.from(WEIGHTS_1)))
    .setIndices(acc('SCALAR', Uint16Array.from(INDICES)))
    .setMaterial(material);
  // 蒙皮网格节点自己的变换按规范应被忽略，故意给一个离谱的
  scene.addChild(doc.createNode('body').setTranslation([9, 9, 9]).setMesh(doc.createMesh('body').addPrimitive(prim)).setSkin(skin));

  // Attack1：mid 绕 Z 线性转到 90°；root 用 STEP 平移；tip 的旋转恒等于静止姿势（应被丢弃）
  const attack = doc.createAnimation('Attack1');
  const addChannel = (anim: ReturnType<Document['createAnimation']>, node: Node, path: 'translation' | 'rotation', times: number[], values: number[], interp: 'LINEAR' | 'STEP'): void => {
    const sampler = doc
      .createAnimationSampler()
      .setInput(acc('SCALAR', Float32Array.from(times)))
      .setOutput(acc(path === 'rotation' ? 'VEC4' : 'VEC3', Float32Array.from(values)))
      .setInterpolation(interp);
    anim.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
  };
  addChannel(attack, mid, 'rotation', [0, 0.4, 0.5, 1], [...quatFromAxisAngle([0, 0, 1], 0.2), ...quatFromAxisAngle([0, 0, 1], 0.3), ...quatFromAxisAngle([0, 0, 1], 1.5), ...quatFromAxisAngle([0, 0, 1], 0.2)], 'LINEAR');
  addChannel(attack, root, 'translation', [0, 0.5, 1], [0, 0, 0, 0.3, 0, 0.1, 0, 0, 0], 'STEP');
  addChannel(attack, tip, 'rotation', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1], 'LINEAR');
  const idle = doc.createAnimation('Idle').setExtras({ loop: true });
  addChannel(idle, tip, 'rotation', [0, 1], [...quatFromAxisAngle([1, 0, 0], 0.1), ...quatFromAxisAngle([1, 0, 0], -0.1)], 'LINEAR');
  return { doc, joints: [root, mid, tip], ibms };
}

/** 参照实现：按 glTF 规范求某一时刻的蒙皮顶点 */
function referenceSkin(fx: Fixture, clip: 'Attack1' | undefined, time: number): number[] {
  let midRot: Quat = quatFromAxisAngle([0, 0, 1], 0.2);
  let rootT: Vec3 = [0, 0, 0];
  if (clip === 'Attack1') {
    const keys: [number, number][] = [[0, 0.2], [0.4, 0.3], [0.5, 1.5], [1, 0.2]];
    for (let i = 0; i + 1 < keys.length; i++) {
      const [t0, a0] = keys[i]!, [t1, a1] = keys[i + 1]!;
      if (time >= t0 && time <= t1) midRot = quatSlerp(quatFromAxisAngle([0, 0, 1], a0), quatFromAxisAngle([0, 0, 1], a1), (time - t0) / (t1 - t0));
    }
    rootT = time >= 0.5 && time < 1 ? [0.3, 0, 0.1] : [0, 0, 0];
  }
  const A = mat4FromTrs(ARMATURE.t, ARMATURE.r, ARMATURE.s);
  const Wroot = mat4Mul(A, mat4FromTrs(rootT, [0, 0, 0, 1], [1, 1, 1]));
  const Wmid = mat4Mul(Wroot, mat4FromTrs([0, 1, 0], midRot, [1, 1, 1]));
  const Wtip = mat4Mul(Wmid, mat4FromTrs([0, 1, 0], [0, 0, 0, 1], [1, 1, 1]));
  const skinMats = [Wroot, Wmid, Wtip].map((w, k) => mat4Mul(w, fx.ibms[k]!));
  const out: number[] = [];
  for (let v = 0; v < POSITIONS.length / 3; v++) {
    const p = POSITIONS.slice(v * 3, v * 3 + 3);
    const acc = [0, 0, 0];
    let total = 0;
    for (const [js, ws] of [[JOINTS_0, WEIGHTS_0], [JOINTS_1, WEIGHTS_1]] as const) {
      for (let k = 0; k < 4; k++) {
        const w = ws[v * 4 + k]!;
        if (w === 0) continue;
        const q = transformPoint(skinMats[js[v * 4 + k]!]!, p);
        acc[0] = acc[0]! + q[0] * w;
        acc[1] = acc[1]! + q[1] * w;
        acc[2] = acc[2]! + q[2] * w;
        total += w;
      }
    }
    out.push(acc[0]! / total, acc[1]! / total, acc[2]! / total);
  }
  return out;
}

function maxDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  expect(a.length).toBe(b.length);
  let d = 0;
  for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i]! - b[i]!));
  return d;
}

async function convertFixture(): Promise<{ fx: Fixture; model: ModelData; report: Awaited<ReturnType<typeof convertDocument>>['report'] }> {
  const fx = await buildFixture();
  // 走一遍真正的 GLB 读写，确保吃的是文件而不是内存对象
  const io = new NodeIO();
  const doc = await io.readBinary(await io.writeBinary(fx.doc));
  const { model, report } = await convertDocument(doc, {
    name: 'fixture',
    source: 'placeholder',
    unlit: false,
    sockets: [{ name: 'weapon_r', joint: 'socket_bone' }, { name: 'nope', joint: 'missing' }],
    markersOf: (clip, sk) => (clip.name.startsWith('Attack') ? attackMarkers(clip, sk) : []),
  });
  return { fx, model, report };
}

describe('convertDocument', () => {
  it('骨架：折叠 Armature、父在子前、带上非关节的挂点骨、缩放下推', async () => {
    const { model, report } = await convertFixture();
    const sk = model.skeleton!;
    expect(sk.joints.map((j) => j.name)).toEqual(['root', 'mid', 'tip', 'socket_bone']);
    expect(sk.joints.map((j) => j.parent)).toEqual([-1, 0, 1, 2]);
    expect(report.collapsedNodes).toEqual(['Armature']);
    expect(report.rootScales[0]).toBeCloseTo(2, 6);
    // 根关节吃掉 Armature 的平移旋转，自己不带缩放；子关节的平移乘了 2
    expect(maxDiff(sk.joints[0]!.rest.t, ARMATURE.t)).toBeLessThan(1e-6);
    expect(maxDiff(sk.joints[0]!.rest.s, [1, 1, 1])).toBeLessThan(1e-6);
    expect(maxDiff(sk.joints[1]!.rest.t, [0, 2, 0])).toBeLessThan(1e-6);
    expect(maxDiff(sk.joints[3]!.rest.t, [0, 0.5, 0])).toBeLessThan(1e-6);
    expect(sk.sockets).toHaveLength(1);
    expect(sk.sockets[0]).toMatchObject({ name: 'weapon_r', joint: 3 });
    expect(report.warnings.some((w) => w.includes('nope'))).toBe(true);
    expect(validateModel(model)).toEqual([]);
  });

  it('网格：烘到静止姿势的世界空间，权重合并归一到 4 个影响', async () => {
    const { fx, model, report } = await convertFixture();
    const mesh = model.meshes[0]!;
    expect(mesh.indices.length).toBe(12);
    expect(maxDiff(mesh.positions, referenceSkin(fx, undefined, 0))).toBeLessThan(1e-5);
    expect(report.bindPoseMismatch).toBeLessThan(1e-5);
    // 中间一层：root 0.3、mid 0.4+0.1、tip 0.2，按权重降序
    const j = Array.from(mesh.joints!.subarray(8, 12)), w = Array.from(mesh.weights!.subarray(8, 12));
    expect(j.slice(0, 3)).toEqual([1, 0, 2]);
    expect(w[0]).toBeCloseTo(0.5, 5);
    expect(w[1]).toBeCloseTo(0.3, 5);
    expect(w[2]).toBeCloseTo(0.2, 5);
    expect(w[3]).toBe(0);
    expect(report.maxInfluences).toBe(3);
    // 描边法线：单位长度
    for (let i = 0; i < mesh.outlineNormals!.length; i += 3) expect(Math.hypot(mesh.outlineNormals![i]!, mesh.outlineNormals![i + 1]!, mesh.outlineNormals![i + 2]!)).toBeCloseTo(1, 4);
    expect(mesh.bounds.min[0]).toBeCloseTo(Math.min(...Array.from(mesh.positions).filter((_, i) => i % 3 === 0)), 6);
  });

  it('蒙皮结果在片段的各个时刻都与 glTF 参照实现一致', async () => {
    const { fx, model } = await convertFixture();
    const clip = model.clips.find((c) => c.name === 'Attack1')!;
    for (const t of [0, 0.2, 0.45, 0.49, 0.5, 0.75, 0.99]) {
      const posed = skinModel(model, clip, t)[0]!.positions;
      expect(maxDiff(posed, referenceSkin(fx, 'Attack1', t)), `t=${t}`).toBeLessThan(2e-3);
    }
  });

  it('片段：时长、循环标志、丢弃等于静止姿势的恒定轨道、STEP 补帧、攻击标记', async () => {
    const { model } = await convertFixture();
    const attack = model.clips.find((c) => c.name === 'Attack1')!, idle = model.clips.find((c) => c.name === 'Idle')!;
    expect(attack.duration).toBeCloseTo(1, 6);
    expect(attack.loop).toBe(false);
    expect(idle.loop).toBe(true); // 来自 extras.loop
    expect(attack.tracks.map((t) => t.joint)).toEqual([0, 1]); // tip 的恒定轨道被丢掉
    expect(attack.tracks[1]!.r!.times.length).toBe(4); // LINEAR 原样保留
    expect(attack.tracks[0]!.t!.times.length).toBe(5); // STEP：3 帧 + 2 个台阶末尾的补帧
    const names = attack.markers.map((m) => m.name);
    expect(names[0]).toBe('windup_end');
    expect(names).toContain('hit');
    expect(names[names.length - 1]).toBe('recover_end');
    const hit = attack.markers.find((m) => m.name === 'hit')!.time;
    expect(hit).toBeGreaterThan(0.38);
    expect(hit).toBeLessThan(0.62); // 最快的一下在 0.4–0.5 秒（mid 猛转）或 0.5 秒（root 跳变）
    expect(idle.markers).toEqual([]);
  });

  it('材质与贴图：mask / 双面 / 底色 / unlit，贴图凑成 2 的幂并重编码', async () => {
    const { model, report } = await convertFixture();
    expect(model.source).toBe('placeholder');
    expect(model.materials).toHaveLength(1);
    const m = model.materials[0]!;
    expect(m).toMatchObject({ name: 'cloth', alphaMode: 'mask', doubleSided: true, outline: true, unlit: false, texture: 0 });
    expect(m.alphaCutoff).toBeCloseTo(0.3, 6);
    expect(maxDiff(m.baseColor, [0.5, 0.6, 0.7, 1])).toBeLessThan(1e-6);
    expect(model.textures[0]!.mimeType).toBe('image/webp');
    expect(model.textures[0]!.srgb).toBe(true);
    const size = await textureSize(model.textures[0]!.bytes);
    expect([size.width, size.height]).toEqual([4, 4]); // 3×5 → 最接近的 2 的幂
    expect(report.textures[0]).toMatchObject({ sourceWidth: 3, sourceHeight: 5, usesAlpha: true });
  });

  it('transformModel：整体缩放 / 旋转 / 平移后蒙皮结果严格等价', async () => {
    const { fx, model } = await convertFixture();
    const rotation = quatFromAxisAngle([0, 1, 0], 1.1);
    const xf = { scale: 0.5, rotation, translation: [1, 2, 3] as Vec3 };
    transformModel(model, xf);
    const G = mat4FromTrs(xf.translation, rotation, [0.5, 0.5, 0.5]);
    const clip = model.clips.find((c) => c.name === 'Attack1')!;
    for (const [c, t] of [[undefined, 0], [clip, 0.3], [clip, 0.6]] as const) {
      const ref = referenceSkin(fx, c ? 'Attack1' : undefined, t);
      const expected: number[] = [];
      for (let i = 0; i < ref.length; i += 3) expected.push(...transformPoint(G, ref.slice(i, i + 3)));
      expect(maxDiff(skinModel(model, c, t)[0]!.positions, expected)).toBeLessThan(2e-3);
    }
    // 缩放被推下去了：根关节不带缩放，子关节平移是原来的一半
    expect(maxDiff(model.skeleton!.joints[0]!.rest.s, [1, 1, 1])).toBeLessThan(1e-6);
    expect(maxDiff(model.skeleton!.joints[1]!.rest.t, [0, 1, 0])).toBeLessThan(1e-6);
    expect(validateModel(model)).toEqual([]);
  });

  it('.wxm 往返：encode → decode → encode 字节一致', async () => {
    const { model } = await convertFixture();
    expect(roundTripProblems(model)).toEqual([]);
    const decoded = decodeModel(encodeModel(model));
    expect(decoded.clips.map((c) => c.name)).toEqual(model.clips.map((c) => c.name));
    expect(decoded.meshes[0]!.joints).toBeInstanceOf(Uint16Array);
  });

  it('导出回 GLB 再转一次，蒙皮结果不变', async () => {
    const { fx, model } = await convertFixture();
    const doc = await new NodeIO().readBinary(await modelToGlb(model));
    const again = (await convertDocument(doc, { name: 'again', source: 'placeholder' })).model;
    expect(again.skeleton!.joints.map((j) => j.name)).toEqual(model.skeleton!.joints.map((j) => j.name));
    const clip = again.clips.find((c) => c.name === 'Attack1')!;
    expect(maxDiff(skinModel(again, clip, 0.45)[0]!.positions, referenceSkin(fx, 'Attack1', 0.45))).toBeLessThan(2e-3);
  });

  it('没有骨架的静态网格：节点变换烘进顶点，镜像时翻转绕序', async () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1])).setBuffer(buffer));
    const parent = doc.createNode('parent').setTranslation([0, 3, 0]).setScale([-1, 1, 1]);
    parent.addChild(doc.createNode('tri').setTranslation([1, 0, 0]).setMesh(doc.createMesh('tri').addPrimitive(prim)));
    doc.createScene('s').addChild(parent);
    const { model } = await convertDocument(doc, { name: 'static', source: 'procedural' });
    expect(model.skeleton).toBeUndefined();
    expect(model.clips).toEqual([]);
    const mesh = model.meshes[0]!;
    expect(Array.from(mesh.positions)).toEqual([-1, 3, 0, -2, 3, 0, -1, 4, 0]);
    expect(Array.from(mesh.indices)).toEqual([0, 2, 1]);
    expect(mesh.joints).toBeUndefined();
    expect(model.materials[0]).toMatchObject({ name: 'default', alphaMode: 'opaque' });
    expect(validateModel(model)).toEqual([]);
  });
  it('pbr：留下法线贴图（绿通道翻过来）和遮蔽 / 粗糙度 / 金属度贴图，都是线性的；不写 pbr 时照旧只要底色', async () => {
    const build = async (): Promise<Document> => {
      const doc = new Document();
      const buffer = doc.createBuffer();
      const flat = async (r: number, g: number, b: number): Promise<Uint8Array> =>
        new Uint8Array(await sharp({ create: { width: 4, height: 4, channels: 3, background: { r, g, b } } }).png().toBuffer());
      const tex = (name: string, bytes: Uint8Array) => doc.createTexture(name).setMimeType('image/png').setImage(bytes);
      const material = doc
        .createMaterial('bronze')
        .setBaseColorTexture(tex('base', await flat(180, 120, 60)))
        .setNormalTexture(tex('normal', await flat(128, 200, 255)))
        .setMetallicRoughnessTexture(tex('mr', await flat(0, 90, 240)))
        .setOcclusionTexture(tex('occ', await flat(170, 0, 0)))
        .setRoughnessFactor(0.8)
        .setMetallicFactor(1);
      const prim = doc
        .createPrimitive()
        .setMaterial(material)
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1])).setBuffer(buffer))
        .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(Float32Array.from([0, 0, 1, 0, 0, 1])).setBuffer(buffer));
      doc.createScene('s').addChild(doc.createNode('tri').setMesh(doc.createMesh('tri').addPrimitive(prim)));
      return doc;
    };
    const pixel = async (bytes: Uint8Array): Promise<number[]> => Array.from((await sharp(bytes).removeAlpha().raw().toBuffer()).subarray(0, 3));

    const plain = await convertDocument(await build(), { name: 'plain', source: 'generated' });
    expect(plain.model.textures).toHaveLength(1);
    expect(plain.model.materials[0]!.normalTexture).toBeUndefined();
    expect(plain.model.materials[0]!.roughness).toBeUndefined();
    expect(plain.report.droppedTextures).toHaveLength(3);

    const { model, report } = await convertDocument(await build(), { name: 'pbr', source: 'generated', pbr: true });
    const m = model.materials[0]!;
    expect(m).toMatchObject({ texture: 0, normalTexture: 1, ormTexture: 2, metallic: 1 });
    expect(m.roughness).toBeCloseTo(0.8, 6);
    expect(model.textures.map((t) => t.srgb)).toEqual([true, false, false]);
    expect(report.droppedTextures).toEqual([]);
    // 法线：红不动，绿 200 → 55
    expect(await pixel(model.textures[1]!.bytes)).toEqual([128, 55, 255]);
    // 遮蔽粗糙金属：r 来自遮蔽图，g、b 来自金属粗糙度图
    expect(await pixel(model.textures[2]!.bytes)).toEqual([170, 90, 240]);
    expect(validateModel(model)).toEqual([]);
  });
});
