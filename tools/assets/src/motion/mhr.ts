// 视频里采出来的动作：SAM 3D Body（Meta 的单目三维人体估计，ComfyUI 的原生节点 SAM3DBody_Predict → BuildPoseFile）导出的 GLB
// → 一段源动作，之后走 hymotion.ts 里同一条导入流程（重定向、贴地、循环、分镜）。
//
// ── GLB 里有什么（2026-12 拿 ComfyUI 0.47 导出的文件看过） ──
//   BuildPoseFile 选 glb / body_mesh：一副带蒙皮的人体（MHR，Momentum Human Rig），127 根骨头，名字是 bone_000 … bone_126；
//   bone_000 是原点上的总根，bone_001 是骨盆。一段动画（每一帧一个关键帧，线性插值）：几乎每根骨头都有旋转轨和平移轨
//   （平移轨是这一帧估出来的骨长——模型逐帧估体型，同一根骨头前后能差几厘米；这里不用），外加脸的形变权重（不用）。
//   camera_translation 选 centered 时，人在镜头前的走动记在骨架外面那个节点的平移轨上（相对第 0 帧的位移）。
//   静止姿势（绑定姿势）是一个站姿：Y 向上、单位米、面朝 +Z、角色的左手在 +X，两臂斜向下约 45°（A 字，不是 T 字）；
//   骨头的局部坐标轴是 MHR 自己的（骨头沿局部 X），所以静止姿势下各关节的局部旋转都不是单位旋转。
//   要 GLB 不要同一个节点能出的 BVH：BVH 的"零姿势"是把所有骨头沿 X 摊开的一个海星，不是站姿，绕骨头自己转了多少没有参照。
//
// ── 怎么变成"静止旋转全是单位旋转"的源动作（hymotion.ts 的 SourceMotion 要的形式） ──
//   记 R_j 是关节 j 在静止姿势下的世界旋转，W_j(t) 是这一帧的世界旋转。新骨架：同样的父子关系，静止偏移取静止姿势下
//   世界坐标里的 p_j − p_父，静止旋转全是单位旋转；这一帧的世界旋转取 D_j(t) = W_j(t) · R_j⁻¹（相对静止姿势转了多少），
//   局部旋转 = D_父⁻¹ · D_j。两副骨架每一帧的关节位置逐个相同（自检 fkError 就是比这个），只是换了一套局部坐标轴。
//   静止姿势是 A 字、标准骨架是 T 字：这个差由重定向的"按静止骨方向校正"管（@dream/anim 的 retargetClip）。
//
// ── 已知的限制 ──
//   单目估计：深度方向（朝镜头走近、走远）的位移不如左右、上下准；镜头有俯仰时整个人会跟着歪几度；手指只有个大概。
//   体型逐帧估：骨长的抖动丢掉了，只留旋转，所以搬到角色身上脚会有一点滑（贴地用 --ground per-frame）。
import { NodeIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import type { Quat, Vec3 } from '@dream/format';
import type { JointNameMap } from '@dream/anim';
import { qConj, qDot, qMul, qNormalize, qRotate } from '@dream/anim';
import { fkChain, type HyMotion, type SourceRig } from './hymotion';

const bone = (i: number): string => `bone_${String(i).padStart(3, '0')}`;

/**
 * 标准关节名 → MHR 的骨头（按静止姿势下的位置和父子关系认的：002–008 左腿、018–024 右腿、034–037 脊柱、
 * 038–073 右臂、074–109 左臂、110 颈、113 头；手腕和脚踝各有两根叠在一起的骨头，取后一根——它的世界旋转带着两根的转动）
 */
export function mhrMap(): JointNameMap {
  return {
    hips: bone(1),
    spine: bone(34),
    chest: bone(36),
    upper_chest: bone(37),
    neck: bone(110),
    head: bone(113),
    clavicle_l: bone(74),
    upperarm_l: bone(75),
    lowerarm_l: bone(76),
    hand_l: bone(78),
    fingers_l: [bone(88), bone(92)],
    thumb_l: bone(96),
    thigh_l: bone(2),
    calf_l: bone(3),
    foot_l: bone(5),
    toe_l: bone(8),
    clavicle_r: bone(38),
    upperarm_r: bone(39),
    lowerarm_r: bone(40),
    hand_r: bone(42),
    fingers_r: [bone(52), bone(56)],
    thumb_r: bone(60),
    thigh_r: bone(18),
    calf_r: bone(19),
    foot_r: bone(21),
    toe_r: bone(24),
  };
}

/** 对照骨架画哪些骨头（躯干、头、四肢；手指、脸、沿着大腿小臂排的扭转辅助骨不画） */
const DRAWN = [2, 3, 5, 8, 18, 19, 21, 24, 34, 35, 36, 37, 38, 39, 40, 42, 74, 75, 76, 78, 110, 113, 126];

/** 是不是 GLB（看开头的四个字节 glTF） */
export function isGlb(bytes: Uint8Array): boolean {
  return bytes.length > 12 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

interface Tracks {
  r?: ArrayLike<number>;
  t?: ArrayLike<number>;
}

/** 解析 SAM 3D Body 导出的 GLB（见文件头）。text 是给报告看的说明（GLB 里没有），缺省空 */
export async function parseSam3dGlb(bytes: Uint8Array, meta: { text?: string; seed?: number } = {}): Promise<HyMotion> {
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(bytes);
  const root = doc.getRoot();
  const skin = root.listSkins()[0];
  if (!skin) throw new Error('GLB 里没有带骨架的蒙皮（BuildPoseFile 要选 glb / body_mesh）');
  const anim = root.listAnimations()[0];
  if (!anim) throw new Error('GLB 里没有动画');
  const byName = new Map(skin.listJoints().map((j) => [j.getName(), j]));
  const pelvisNode = byName.get(bone(1));
  if (!pelvisNode || !byName.has(bone(126)) || byName.get(bone(0)) !== pelvisNode.getParentNode())
    throw new Error(`这个 GLB 的骨架不是 MHR 的那一副（要有 bone_000 … bone_126，bone_001 挂在 bone_000 下；实际 ${skin.listJoints().length} 根骨头）`);

  // 骨盆和它下面的骨头，父在子前（bone_ 的编号本来就是这个顺序）
  const nodes: Node[] = [];
  const parents: number[] = [];
  for (let i = 1; i <= 126; i++) {
    const n = byName.get(bone(i));
    if (!n) throw new Error(`GLB 的骨架里没有 ${bone(i)}`);
    const p = i === 1 ? -1 : nodes.indexOf(n.getParentNode() as Node);
    if (i > 1 && p < 0) throw new Error(`${bone(i)} 的父骨头没有排在它前面`);
    nodes.push(n);
    parents.push(p);
  }
  // 骨盆上面的节点（bone_000、放位移的那个节点……），从外到里
  const above: Node[] = [];
  for (let n = pelvisNode.getParentNode(); n !== null; n = n.getParentNode()) above.unshift(n);
  for (const n of [...above, ...nodes]) {
    if (n.getScale().some((s) => Math.abs(s - 1) > 1e-4)) throw new Error(`节点 ${n.getName()} 带缩放 ${n.getScale().join(', ')}：这里只认平移和旋转`);
  }

  // 每个节点的轨道。所有轨道的关键帧时刻要是同一组（导出的文件是每帧一个）
  const tracks = new Map<Node, Tracks>();
  let times: ArrayLike<number> | null = null;
  for (const ch of anim.listChannels()) {
    const node = ch.getTargetNode();
    const sampler = ch.getSampler();
    const path = ch.getTargetPath();
    if (!node || !sampler || (path !== 'rotation' && path !== 'translation')) continue;
    const input = sampler.getInput()?.getArray();
    const output = sampler.getOutput()?.getArray();
    if (!input || !output) continue;
    if (sampler.getInterpolation() === 'CUBICSPLINE') throw new Error('GLB 的动画是三次样条插值的：这里只认每帧一个关键帧的线性 / 阶梯轨道');
    if (times === null) times = input;
    else if (input.length !== times.length) throw new Error(`轨道的关键帧数不一样（${input.length} 和 ${times.length}）：不是 BuildPoseFile 导出的那种文件`);
    const t = tracks.get(node) ?? {};
    if (path === 'rotation') t.r = output;
    else t.t = output;
    tracks.set(node, t);
  }
  if (times === null || times.length < 2) throw new Error('GLB 的动画不到两帧');
  const frames = times.length;
  const fps = Math.round(((frames - 1) / (times[frames - 1]! - times[0]!)) * 1000) / 1000;

  const rotAt = (n: Node, f: number): Quat => {
    const r = tracks.get(n)?.r;
    if (!r || f < 0) return n.getRotation() as Quat;
    return qNormalize([r[f * 4]!, r[f * 4 + 1]!, r[f * 4 + 2]!, r[f * 4 + 3]!]);
  };
  const posAt = (n: Node, f: number): Vec3 => {
    const t = tracks.get(n)?.t;
    if (!t || f < 0) return n.getTranslation() as Vec3;
    return [t[f * 3]!, t[f * 3 + 1]!, t[f * 3 + 2]!];
  };
  /** 一帧（f = -1 是静止姿势）里各骨头的世界旋转和位置 */
  const worldAt = (f: number): { rot: Quat[]; pos: Vec3[] } => {
    let pr: Quat = [0, 0, 0, 1];
    let pp: Vec3 = [0, 0, 0];
    for (const n of above) {
      const t = qRotate(pr, posAt(n, f));
      pp = [pp[0] + t[0], pp[1] + t[1], pp[2] + t[2]];
      pr = qNormalize(qMul(pr, rotAt(n, f)));
    }
    const rot: Quat[] = [];
    const pos: Vec3[] = [];
    nodes.forEach((n, j) => {
      const p = parents[j]!;
      const br = p < 0 ? pr : rot[p]!;
      const bp = p < 0 ? pp : pos[p]!;
      const t = qRotate(br, posAt(n, f));
      pos.push([bp[0] + t[0], bp[1] + t[1], bp[2] + t[2]]);
      rot.push(qNormalize(qMul(br, rotAt(n, f))));
    });
    return { rot, pos };
  };

  const rest = worldAt(-1);
  const restInv = rest.rot.map(qConj);
  const floor = Math.min(...rest.pos.map((p) => p[1]));
  // 静止偏移：静止姿势下世界坐标里的 p_j − p_父；骨盆的那一项是它站在地上的高度
  const offsets: Vec3[] = rest.pos.map((p, j) => {
    const q = parents[j]!;
    return q < 0 ? [0, p[1] - floor, 0] : [p[0] - rest.pos[q]![0], p[1] - rest.pos[q]![1], p[2] - rest.pos[q]![2]];
  });

  const rotations: Quat[][] = [];
  const pelvis: Vec3[] = [];
  for (let f = 0; f < frames; f++) {
    const w = worldAt(f);
    const delta = w.rot.map((q, j) => qNormalize(qMul(q, restInv[j]!)));
    const row = delta.map((d, j) => (parents[j]! < 0 ? d : qNormalize(qMul(qConj(delta[parents[j]!]!), d))));
    // 相邻帧取同一半球，插值不绕远路
    if (f > 0) row.forEach((q, j) => {
      if (qDot(q, rotations[f - 1]![j]!) < 0) row[j] = [-q[0], -q[1], -q[2], -q[3]];
    });
    rotations.push(row);
    pelvis.push([w.pos[0]![0], w.pos[0]![1] - floor, w.pos[0]![2]]);
  }

  const jointNames = nodes.map((n) => n.getName());
  const at = (i: number): number => jointNames.indexOf(bone(i));
  const rig: SourceRig = { name: 'mhr', jointNames, parents, map: mhrMap(), leg: [at(2), at(3), at(5)], drawn: DRAWN.map(at) };

  // 自检：换了局部坐标轴之后，静止姿势重算出来的关节位置应该和 GLB 里的逐个相同；
  // 动起来的帧只比方向（GLB 每帧的骨长在变，这里用的是静止姿势的骨长）——偏差记的是静止姿势的那一项
  const again = fkChain(parents, [], [rest.pos[0]![0], rest.pos[0]![1] - floor, rest.pos[0]![2]], offsets);
  let fkError = 0;
  again.pos.forEach((p, j) => {
    fkError = Math.max(fkError, Math.hypot(p[0] - rest.pos[j]![0], p[1] - (rest.pos[j]![1] - floor), p[2] - rest.pos[j]![2]));
  });
  return { rig, fps, frames, rotations, pelvis, offsets, fkError, text: meta.text ?? '', seed: meta.seed ?? 0 };
}
