// 视频里采的动作：SAM 3D Body 的 GLB → 源动作（mhr.ts），估地面的方向和转正（hymotion.ts 的 estimateUp / levelMotion），
// 跟着地面走（post.ts 的 followGround）。GLB 是在内存里现搭的一副 127 根骨头的假骨架，不依赖 ComfyUI 导出的文件。
import { Document, NodeIO, type Node } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';
import type { ClipData, JointTracks, Quat, Vec3 } from '@dream/format';
import { buildHumanoid, qAxisAngle, qConj, qMul, qNormalize, qRotate } from '@dream/anim';
import { estimateUp, fkChain, levelMotion, type HyMotion, type SourceRig } from './hymotion';
import { isGlb, mhrMap, parseSam3dGlb } from './mhr';
import { contactPoints, followGround, lowestPerFrame } from './post';

const DEG = Math.PI / 180;
const bone = (i: number): string => `bone_${String(i).padStart(3, '0')}`;
const close = (a: ArrayLike<number>, b: ArrayLike<number>, digits = 5): void => {
  for (let i = 0; i < b.length; i++) expect(a[i], `第 ${i} 项`).toBeCloseTo(b[i]!, digits);
};
/** 四元数作为旋转是不是同一个（q 和 −q 算同一个） */
const sameRotation = (a: Quat, b: Quat): void => {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  expect(Math.abs(dot)).toBeCloseTo(1, 5);
};

interface Rig {
  doc: Document;
  nodes: Node[];
  outer: Node;
}

/**
 * 一副假的 MHR：bone_000 是总根，bone_001（骨盆）挂在它下面，bone_002 挂在骨盆下，其余一根接一根。
 * 骨盆和 bone_002 的静止旋转故意不是单位旋转（MHR 的骨头有自己的局部坐标轴）。骨架外面套一个放位移的节点
 */
function fakeMhr(): Rig {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const outer = doc.createNode('track00');
  doc.createScene('s').addChild(outer);
  const nodes: Node[] = [];
  for (let i = 0; i <= 126; i++) {
    const n = doc.createNode(bone(i));
    if (i === 0) outer.addChild(n);
    else nodes[i === 2 ? 1 : i - 1]!.addChild(n);
    if (i === 1) n.setTranslation([0, 0.9, 0]).setRotation(qAxisAngle([0, 0, 1], 90 * DEG));
    else if (i === 2) n.setTranslation([0.4, 0, 0]).setRotation(qAxisAngle([0, 1, 0], 30 * DEG));
    else if (i > 2) n.setTranslation([0.01, 0, 0]);
    nodes.push(n);
  }
  const skin = doc.createSkin('skin');
  for (const n of nodes) skin.addJoint(n);
  void buffer;
  return { doc, nodes, outer };
}

/** 给一个节点加一条轨道（每帧一个关键帧） */
function track(rig: Rig, node: Node, path: 'rotation' | 'translation', values: number[][], fps = 24): void {
  const doc = rig.doc;
  const buffer = doc.getRoot().listBuffers()[0]!;
  const anim = doc.getRoot().listAnimations()[0] ?? doc.createAnimation('all_tracks');
  const input = doc.createAccessor().setType('SCALAR').setArray(new Float32Array(values.map((_, f) => f / fps))).setBuffer(buffer);
  const output = doc
    .createAccessor()
    .setType(path === 'rotation' ? 'VEC4' : 'VEC3')
    .setArray(new Float32Array(values.flat()))
    .setBuffer(buffer);
  const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
  anim.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
}

const toGlb = (rig: Rig): Promise<Uint8Array> => new NodeIO().writeBinary(rig.doc);

describe('parseSam3dGlb', () => {
  it('静止姿势的那一帧：局部旋转全是单位旋转，骨盆站在静止高度上；帧数和帧率照文件', async () => {
    const rig = fakeMhr();
    const rest = rig.nodes[1]!.getRotation();
    track(rig, rig.nodes[1]!, 'rotation', [rest, rest, rest]);
    const bytes = await toGlb(rig);
    expect(isGlb(bytes)).toBe(true);
    const m = await parseSam3dGlb(bytes);
    expect(m.frames).toBe(3);
    expect(m.fps).toBe(24);
    expect(m.rig.jointNames.length).toBe(126);
    expect(m.rig.jointNames[0]).toBe('bone_001');
    expect(m.rig.parents[0]).toBe(-1);
    for (const row of m.rotations) for (const q of row) sameRotation(q, [0, 0, 0, 1]);
    // 最低的骨头落在 y = 0：骨盆绕 Z 转了 90° ，它的 +X 朝上，bone_002 在骨盆上方 0.4 米，其余的再往上排——最低的就是骨盆自己
    close(m.pelvis[0]!, [0, 0, 0]);
    close(m.offsets[1]!, [0, 0.4, 0]);
    expect(m.fkError).toBeLessThan(1e-6);
  });

  it('一根骨头在自己的局部坐标轴里转：换成"相对静止姿势在世界里转了多少"，关节位置不变', async () => {
    const rig = fakeMhr();
    // bone_002 在静止旋转上再绕自己的局部 Z 转 40°
    const r = qAxisAngle([0, 0, 1], 40 * DEG);
    const local = qMul(rig.nodes[2]!.getRotation() as Quat, r);
    track(rig, rig.nodes[2]!, 'rotation', [rig.nodes[2]!.getRotation(), local]);
    const m = await parseSam3dGlb(await toGlb(rig));
    // 静止姿势下 bone_002 的世界旋转 R = 骨盆（绕 Z 90°）· 自己（绕 Y 30°）；世界里的增量是 R · r · R⁻¹
    const R = qMul(qAxisAngle([0, 0, 1], 90 * DEG), qAxisAngle([0, 1, 0], 30 * DEG));
    sameRotation(m.rotations[1]![1]!, qNormalize(qMul(R, qMul(r, qConj(R)))));
    sameRotation(m.rotations[1]![0]!, [0, 0, 0, 1]);
    // 用换过的形式重算 bone_003 的位置，和直接照 GLB 算的一样：骨盆 + 骨盆的旋转 · (0.4, 0, 0) + 新的世界旋转 · (0.01, 0, 0)
    const w = fkChain(m.rig.parents, m.rotations[1]!, m.pelvis[1]!, m.offsets);
    const direct = qRotate(qMul(R, r), [0.01, 0, 0]);
    close(w.pos[2]!, [direct[0], 0.4 + direct[1], direct[2]]);
  });

  it('人的走动记在骨架外面那个节点上：进了骨盆的位置', async () => {
    const rig = fakeMhr();
    track(rig, rig.outer, 'translation', [[0, 0, 0], [0.3, 0, -0.2]]);
    const m = await parseSam3dGlb(await toGlb(rig));
    close(m.pelvis[1]!, [0.3, 0, -0.2]);
  });

  it('不是 MHR 的骨架、没有动画：说清楚缺什么', async () => {
    const rig = fakeMhr();
    await expect(parseSam3dGlb(await toGlb(rig))).rejects.toThrow('没有动画');
    const doc = new Document();
    doc.createBuffer();
    const n = doc.createNode('Hips');
    doc.createScene('s').addChild(n);
    doc.createSkin('k').addJoint(n);
    doc.createAnimation('a');
    await expect(parseSam3dGlb(await new NodeIO().writeBinary(doc))).rejects.toThrow('不是 MHR');
  });

  it('关节名表里的骨头都在 bone_001 … bone_126 里', () => {
    for (const v of Object.values(mhrMap())) for (const name of Array.isArray(v) ? v : [v]) expect(name).toMatch(/^bone_(00[1-9]|0[1-9]\d|1[01]\d|12[0-6])$/);
  });
});

/** 三根骨头的源动作：骨盆和两只脚（脚在骨盆正下方两侧）。每一帧只动骨盆 */
function walker(pelvis: Vec3[], fps = 30): HyMotion {
  const rig: SourceRig = { name: 't', jointNames: ['pelvis', 'footL', 'footR'], parents: [-1, 0, 0], map: { hips: 'pelvis', foot_l: 'footL', foot_r: 'footR' }, leg: [0, 1, 1], drawn: [1, 2] };
  return { rig, fps, frames: pelvis.length, rotations: pelvis.map(() => [[0, 0, 0, 1]] as Quat[]), pelvis, offsets: [[0, 1, 0], [0.1, -1, 0], [-0.1, -1, 0]], fkError: 0, text: '', seed: 0 };
}

describe('estimateUp / levelMotion', () => {
  /** 在一个往前上方斜 10° 的坡上走一个"之"字：每一步停几帧（踩实），左右、前后都有散布 */
  const slope = 10 * DEG;
  const steps: Vec3[] = [];
  for (const [x, z] of [[0, 0], [0.5, 0.3], [-0.4, 0.8], [0.6, 1.2], [-0.5, 1.6]] as const) for (let k = 0; k < 8; k++) steps.push([x, 1 + z * Math.tan(slope), z]);

  it('脚印落在斜面上：估出这个斜面的法线；转正之后脚印在一个水平面上', () => {
    const m = walker(steps);
    const est = estimateUp(m)!;
    expect(est.tilt).toBeGreaterThan(8);
    expect(est.tilt).toBeLessThan(10.5);
    // 法线往后倒（坡朝前上方）
    expect(est.up[2]).toBeLessThan(-0.1);
    expect(Math.abs(est.up[0])).toBeLessThan(0.02);
    const flat = levelMotion(m, est.up);
    const ys = flat.pelvis.map((p) => p[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.04);
    // 轴心是第 0 帧的骨盆：它不动
    close(flat.pelvis[0]!, m.pelvis[0]!);
  });

  it('只在一个方向上走：另一个方向的斜率定不出来，当它是平的', () => {
    // 只左右走，前后没有散布；高度里掺一点和 z 无关的噪声
    const side: Vec3[] = [];
    for (const x of [0, 0.5, 1, 1.5]) for (let k = 0; k < 8; k++) side.push([x, 1, 0.001 * k]);
    const est = estimateUp(walker(side))!;
    expect(est.tilt).toBeLessThan(0.5);
  });

  it('踩实的帧太少：估不出来', () => {
    const fast: Vec3[] = Array.from({ length: 12 }, (_, f) => [f * 0.2, 1, 0] as Vec3);
    expect(estimateUp(walker(fast))).toBeNull();
  });
});

describe('followGround', () => {
  const std = buildHumanoid().skeleton;
  const hips = std.joints.findIndex((j) => j.name === 'hips');
  const FPS = 30;
  /** 站着不动，髋的高度按 y(f) 走 */
  const clipOf = (y: (f: number) => number, n = 90): ClipData => {
    const times = new Float32Array(n).map((_, f) => f / FPS);
    const tracks: JointTracks[] = [];
    std.joints.forEach((j, i) => {
      if (i === 0) return;
      const r = new Float32Array(n * 4);
      for (let f = 0; f < n; f++) r.set(j.rest.r, f * 4);
      const jt: JointTracks = { joint: i, r: { times, values: r } };
      if (i === hips) {
        const t = new Float32Array(n * 3);
        for (let f = 0; f < n; f++) t.set([j.rest.t[0], j.rest.t[1] + y(f), j.rest.t[2]], f * 3);
        jt.t = { times, values: t };
      }
      tracks.push(jt);
    });
    return { name: 'c', duration: (n - 1) / FPS, loop: false, tracks, markers: [] };
  };
  const lows = (c: ClipData): number[] => lowestPerFrame(std, c, contactPoints(std)).map((l) => l.y);

  it('慢慢飘起来的片段被挪回地面上', () => {
    const drift = clipOf((f) => (f / 89) * 0.2);
    expect(Math.max(...lows(drift))).toBeGreaterThan(0.19);
    const { clip, follow } = followGround(std, drift);
    // 两头的窗口只有一边，会滞后小半个窗口的漂移量（这里是两厘米上下）；中间的贴得紧
    for (const y of lows(clip)) expect(Math.abs(y)).toBeLessThan(0.03);
    for (const y of lows(clip).slice(20, 70)) expect(Math.abs(y)).toBeLessThan(0.005);
    expect(follow.max).toBeGreaterThan(0.17);
  });

  it('跳起来的那几帧留着：一次 0.3 秒的腾空在前后半秒里只占一小半', () => {
    // 第 40–48 帧腾空 15 厘米
    const jump = clipOf((f) => (f >= 40 && f <= 48 ? 0.15 : 0));
    const { clip } = followGround(std, jump);
    const y = lows(clip);
    expect(y[44]!).toBeGreaterThan(0.12);
    expect(Math.abs(y[10]!)).toBeLessThan(0.01);
    expect(Math.abs(y[80]!)).toBeLessThan(0.01);
  });
});
