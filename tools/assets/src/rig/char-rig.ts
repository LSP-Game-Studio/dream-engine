// char-rig：把绑好 Mixamo 骨架的生成角色（本机 ComfyUI 的 Make-It-Animatable 产出）重绑到标准骨架。
//   输入：T 字站姿、面朝 +Z、角色自己的左手在 +X 的 GLB，带 mixamorig:* 关节和蒙皮权重。
//   输出：<out>.wxm（标准骨架 + 换算过的权重，不带片段——客户端按骨架现烘代码片段）和 <out>.rig.json（身高）。
//
// 做法：
//   1. 照原样转成 ModelData（贴图重编码、描边法线），量出各 Mixamo 关节在模型空间的位置；
//   2. 等比缩放到给定身高，脚底落到 y = 0，骨盆落到 x = z = 0；
//   3. 用 Mixamo 关节的位置当参考点摆标准骨架（fitHumanoid：给了参考点的关节放在参考点上，静止旋转全是单位四元数）；
//   4. 每个顶点的 Mixamo 影响按关节名并到标准关节上（四根手指并成 fingers，脚趾并成 toe），归一后取前 4 个。
//   5. 道具（meta.json 的 attachments）：重绑之后烘进网格，刚性绑在一根骨头上（attach.ts）；按挂点放的道具对到挂点的静止变换上。
//   0. （可选，在 1 之前）减面：meta.json 的 triangles 给了目标面数就用 meshoptimizer 折叠（simplify.ts），头和两只手多留面
//      （误差度量里把它们放大，见 detailMetric）。减面之前先按原网格的 UV 岛给贴图扩边（dilate.ts）。道具本来就是低模，不减。
//   6. （可选）布料（meta.json 的 cloth，cloth.ts）：长袍的下摆挂到四条下摆弹簧链上（rig.json 的 springs 列出它们）；
//      胳膊上离胳膊太远的顶点（垂在手边的腰带头、衣角）打印出来，cloth.strayArms = fix 时改绑到躯干、腿上。
// 头发、袖子的弹簧链这一版不分权重。
import type { Ktx2Options } from '../ktx2';
import type { MeshData, ModelData, SkeletonData, Vec3 } from '@dream/format';
import { fitHumanoid, HUMANOID_JOINT_NAMES, HUMANOID_SOCKET_NAMES, type HumanoidJointName, type Landmarks } from '@dream/anim';
import { attachProp, isSocketSpec, type PropSpec } from '../attach';
import { applySkirtWeights, armMask, fitSkirt, strayArmVertices, type ClothSpec, type SkirtFit, type StrayReport } from './cloth';
import { computeBounds } from '../convert';
import { mat4FromTransform, mat4Mul, type Mat4 } from '../math';

/** Mixamo 关节名（去掉 mixamorig: 前缀之后）→ 标准关节名 */
export function mixamoToStandard(name: string): HumanoidJointName | null {
  const n = name.replace(/^mixamorig[:_]?/i, '');
  const fixed: Record<string, HumanoidJointName> = {
    Hips: 'hips',
    Spine: 'spine',
    Spine1: 'chest',
    Spine2: 'upper_chest',
    Neck: 'neck',
    Head: 'head',
    HeadTop_End: 'head',
  };
  if (fixed[n]) return fixed[n]!;
  const m = /^(Left|Right)(.+)$/.exec(n);
  if (!m) return null;
  const s = m[1] === 'Left' ? 'l' : 'r';
  const part = m[2]!;
  if (part === 'Shoulder') return `clavicle_${s}`;
  if (part === 'Arm') return `upperarm_${s}`;
  if (part === 'ForeArm') return `lowerarm_${s}`;
  if (part === 'Hand') return `hand_${s}`;
  if (/^HandThumb\d$/.test(part)) return `thumb_${s}`;
  if (/^Hand(Index|Middle|Ring|Pinky)\d$/.test(part)) return `fingers_${s}`;
  if (part === 'UpLeg') return `thigh_${s}`;
  if (part === 'Leg') return `calf_${s}`;
  if (part === 'Foot') return `foot_${s}`;
  if (/^(ToeBase|Toe_End)$/.test(part)) return `toe_${s}`;
  return null;
}

/** 参考点：标准关节 ← 哪个 Mixamo 关节的位置 */
export const LANDMARK_SOURCES: Partial<Record<HumanoidJointName, string>> = {
  hips: 'Hips',
  spine: 'Spine',
  chest: 'Spine1',
  upper_chest: 'Spine2',
  neck: 'Neck',
  head: 'Head',
  clavicle_l: 'LeftShoulder',
  upperarm_l: 'LeftArm',
  lowerarm_l: 'LeftForeArm',
  hand_l: 'LeftHand',
  fingers_l: 'LeftHandMiddle1',
  thumb_l: 'LeftHandThumb1',
  clavicle_r: 'RightShoulder',
  upperarm_r: 'RightArm',
  lowerarm_r: 'RightForeArm',
  hand_r: 'RightHand',
  fingers_r: 'RightHandMiddle1',
  thumb_r: 'RightHandThumb1',
  thigh_l: 'LeftUpLeg',
  calf_l: 'LeftLeg',
  foot_l: 'LeftFoot',
  toe_l: 'LeftToeBase',
  thigh_r: 'RightUpLeg',
  calf_r: 'RightLeg',
  foot_r: 'RightFoot',
  toe_r: 'RightToeBase',
};

/** 静止姿势下各关节在模型空间的位置 */
export function jointPositions(skeleton: SkeletonData): Map<string, Vec3> {
  const world: Mat4[] = [];
  const out = new Map<string, Vec3>();
  skeleton.joints.forEach((j, i) => {
    const local = mat4FromTransform(j.rest);
    world[i] = j.parent >= 0 ? mat4Mul(world[j.parent]!, local) : local;
    const w = world[i]!;
    out.set(j.name.replace(/^mixamorig[:_]?/i, ''), [w[12]!, w[13]!, w[14]!]);
  });
  return out;
}

export interface CharRigOptions {
  /** 头顶（含发髻）的高度，米 */
  height: number;
  name: string;
  /** 重绑之后烘进网格的道具（按顺序）：spec 说放在哪，prop 是读好的道具模型 */
  props?: { spec: PropSpec; prop: ModelData }[];
  /** 布料（meta.json 的 cloth）：下摆的弹簧链、胳膊上的离群顶点 */
  cloth?: ClothSpec;
  /**
   * 缩放和平移直接给（meta.json 的 fit）：成品坐标 = (输入坐标 + shift) × scale。缺省按这个网格自己的包围盒和骨盆量。
   * 一个角色拆成几个文件（身体、头发、衣服各一个）时每个文件都要给同一份：单量一件衣服的包围盒得不到整个人的比例。
   * 这时 height 仍是整个人的身高（头顶的参考点用它）
   */
  placement?: { scale: number; shift: Vec3 };
}

/** rig.json 的内容：身高，和要模拟的弹簧链（packages/game 的 actors/rigs.ts 读） */
export interface CharRigJson {
  height: number;
  springs?: { name: string; tip: Vec3; stiffness?: number; damping?: number }[];
}

// ───────────────────────── meta.json 的 attachments ─────────────────────────
//
// 每条是下面两种写法之一（单位米、度；note 随便写，给人看的）：
//   按挂点放  { "prop": "att_dao_short", "socket": "weapon_r", "offset"?: [x, y, z], "rotate"?: [rx, ry, rz], "scale"?: 1 }
//             socket 是 weapon_r / weapon_l / back / hip；offset、rotate 在挂点自己的坐标系里（兵器：+Y 剑身、+X 刃口、+Z 剑面法线），
//             rotate 先绕 X 再绕 Y 再绕 Z。道具的原点和三根轴就落在挂点上——和运行时把兵器挂到这个挂点上一样。
//   按骨头放  { "prop": "att_keg", "joint": "upper_chest" | ["upper_chest", "chest"], "offset": [x, y, z], "yaw"?: 0, "pitch"?: 0, "scale"?: 1 }
//             offset 是模型空间（+X 角色的左手边、+Y 上、+Z 正面），加在骨头静止姿势的位置上；挂件的 +Z（朝外）先绕 X 转 pitch、再绕 Y 转 yaw。
// prop 是宿主仓库的 procgen 烘出来的 <propsDir>/<prop>.wxm（不带扩展名）。
//
// 道具目录按游戏定，写在宿主配置 dream.assets.json 的 propsDir（host.ts）：
// 潮汐群岛是 .cache/procgen/tide/（packages/procgen/src/props/bake.ts 烘）；武侠梦是 .cache/procgen/heifeng/（挂件和套件同一个目录）。

/** meta.json 的 attachments 里的一条（原样） */
export type CharAttachment =
  | { prop: string; socket: string; offset?: Vec3; rotate?: Vec3; scale?: number; note?: string }
  | { prop: string; joint: string | string[]; offset: Vec3; yaw?: number; pitch?: number; scale?: number; note?: string };

/** 读 meta.json 的 attachments，查字段，转成 attach.ts 的写法。格式不对就抛错，说清楚是第几条、哪个字段 */
export function parseAttachments(raw: unknown, who = 'meta.json'): PropSpec[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`${who}：attachments 要是数组`);
  const vec3 = (v: unknown, where: string): Vec3 => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error(`${where} 要是三个数 [x, y, z]`);
    return [v[0] as number, v[1] as number, v[2] as number];
  };
  const num = (v: unknown, where: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${where} 要是数`);
    return v;
  };
  const known = new Set(['prop', 'socket', 'joint', 'offset', 'rotate', 'yaw', 'pitch', 'scale', 'note']);
  return raw.map((item: unknown, i): PropSpec => {
    const at = `${who} 的 attachments[${i}]`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${at} 要是对象`);
    const o = item as Record<string, unknown>;
    if (typeof o.prop !== 'string' || !o.prop) throw new Error(`${at}.prop 要是道具名（宿主配置 propsDir 下的文件名，不带 .wxm）`);
    for (const k of Object.keys(o)) if (!known.has(k)) throw new Error(`${at}：不认识的字段 ${k}`);
    const scale = o.scale === undefined ? undefined : num(o.scale, `${at}.scale`);
    if (o.socket !== undefined && o.joint !== undefined) throw new Error(`${at}：socket 和 joint 只能写一个`);
    if (o.socket !== undefined) {
      if (typeof o.socket !== 'string' || !(HUMANOID_SOCKET_NAMES as readonly string[]).includes(o.socket)) {
        throw new Error(`${at}.socket 要是 ${HUMANOID_SOCKET_NAMES.join(' / ')} 之一（实际 ${String(o.socket)}）`);
      }
      if (o.yaw !== undefined || o.pitch !== undefined) throw new Error(`${at}：按挂点放的道具用 rotate，不用 yaw / pitch`);
      return {
        prop: o.prop,
        socket: o.socket,
        ...(o.offset !== undefined ? { offset: vec3(o.offset, `${at}.offset`) } : {}),
        ...(o.rotate !== undefined ? { rotate: vec3(o.rotate, `${at}.rotate`) } : {}),
        ...(scale !== undefined ? { scale } : {}),
      };
    }
    if (o.joint !== undefined) {
      const joints: unknown = typeof o.joint === 'string' ? [o.joint] : o.joint;
      if (!Array.isArray(joints) || joints.length === 0 || !joints.every((j) => typeof j === 'string')) throw new Error(`${at}.joint 要是关节名或关节名的数组`);
      if (o.rotate !== undefined) throw new Error(`${at}：按骨头放的道具用 yaw / pitch，不用 rotate`);
      return {
        prop: o.prop,
        joints: joints as string[],
        offset: vec3(o.offset, `${at}.offset`),
        yaw: o.yaw === undefined ? 0 : num(o.yaw, `${at}.yaw`),
        ...(o.pitch !== undefined ? { pitch: num(o.pitch, `${at}.pitch`) } : {}),
        ...(scale !== undefined ? { scale } : {}),
      };
    }
    throw new Error(`${at}：要写 socket（按挂点放）或 joint（按骨头放）`);
  });
}

/** 一条道具的说明（命令行、接触表的页脚） */
export function describeProp(spec: PropSpec): string {
  return isSocketSpec(spec) ? `${spec.prop}@${spec.socket}` : `${spec.prop}@${spec.joints[0]}`;
}

/**
 * 减面用的误差度量位置：主要权重落在头、脖子上的顶点绕头关节放大 kHead 倍，落在手、手指上的绕手腕放大 kHand 倍——
 * 折叠器在那里看到的边更长，少折叠（脸和手是近景里最先露馅的地方）。输出仍然指向原顶点，度量位置只影响挑哪些边折叠
 */
export function detailMetric(mesh: MeshData, skeleton: SkeletonData, kHead = 2.5, kHand = 2): Float32Array {
  const pos = jointPositions(skeleton);
  const P = mesh.positions;
  const metric = Float32Array.from(P);
  if (!mesh.joints || !mesh.weights) return metric;
  const centre: (Vec3 | null)[] = [];
  const factor: number[] = [];
  skeleton.joints.forEach((j, i) => {
    const n = j.name.replace(/^mixamorig[:_]?/i, '');
    const std = mixamoToStandard(n);
    if (std === 'head' || std === 'neck') {
      centre[i] = pos.get('Head') ?? null;
      factor[i] = kHead;
    } else if (std !== null && /^(hand|fingers|thumb)_/.test(std)) {
      centre[i] = pos.get(std.endsWith('_l') ? 'LeftHand' : 'RightHand') ?? null;
      factor[i] = kHand;
    } else {
      centre[i] = null;
      factor[i] = 1;
    }
  });
  for (let v = 0; v < P.length / 3; v++) {
    let best = -1;
    let bw = 0;
    for (let c = 0; c < 4; c++) {
      const w = mesh.weights[v * 4 + c]!;
      if (w > bw) {
        bw = w;
        best = mesh.joints[v * 4 + c]!;
      }
    }
    const c0 = best >= 0 ? centre[best] : null;
    if (!c0) continue;
    const k = factor[best]!;
    for (let a = 0; a < 3; a++) metric[v * 3 + a] = c0[a]! + (P[v * 3 + a]! - c0[a]!) * k;
  }
  return metric;
}

export interface CharRigResult {
  model: ModelData;
  /** rig.json 的内容 */
  rig: CharRigJson;
  /** 没映射上、权重被并到父关节的 Mixamo 关节 */
  unmapped: string[];
  /** 量出来的下摆（cloth.skirt 开着时） */
  skirt?: SkirtFit & { moved: number };
  /** 胳膊上的离群顶点 */
  strays: StrayReport;
  /** 输入到成品的换算：成品坐标 = (输入坐标 + shift) × scale。形变（shapes.ts）按它把成品顶点对回输入 */
  placement: { scale: number; shift: Vec3 };
  /** 摆标准骨架用的参考点（成品坐标） */
  landmarks: Landmarks;
}

/**
 * 把一个已经转成 ModelData 的 Mixamo 角色换到标准骨架上。model 里只能有一个蒙皮网格。
 */
export function rigMixamoCharacter(input: ModelData, options: CharRigOptions): CharRigResult {
  const src = input.skeleton;
  if (!src) throw new Error(`${options.name}：模型没有骨架`);
  if (input.meshes.length !== 1) throw new Error(`${options.name}：只支持一个网格（实际 ${input.meshes.length} 个）`);
  const mesh = input.meshes[0]!;
  if (!mesh.joints || !mesh.weights) throw new Error(`${options.name}：网格没有蒙皮权重`);

  // —— 缩放和平移：脚底 y = 0，骨盆 x = z = 0，头顶到 height ——
  const pos = jointPositions(src);
  const hips = pos.get('Hips');
  if (!hips) throw new Error(`${options.name}：找不到 mixamorig:Hips（不是 Mixamo 骨架？）`);
  const b = computeBounds(mesh.positions);
  const k = options.placement?.scale ?? options.height / (b.max[1] - b.min[1]);
  const shift: Vec3 = options.placement?.shift ?? [-hips[0], -b.min[1], -hips[2]];
  const place = (p: ArrayLike<number>): Vec3 => [(p[0]! + shift[0]) * k, (p[1]! + shift[1]) * k, (p[2]! + shift[2]) * k];

  const n = mesh.positions.length / 3;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) positions.set(place(mesh.positions.subarray(i * 3, i * 3 + 3)), i * 3);
  // 等比缩放，法线不变
  const scaled: MeshData = { ...mesh, positions, bounds: computeBounds(positions) };
  if (mesh.outlineNormals) scaled.outlineNormals = mesh.outlineNormals;

  // —— 标准骨架 ——
  const landmarks: Landmarks = {};
  for (const [std, mix] of Object.entries(LANDMARK_SOURCES)) {
    const p = pos.get(mix!);
    if (p) landmarks[std as HumanoidJointName] = place(p);
  }
  landmarks.head_top = [0, options.height, landmarks.head?.[2] ?? 0];
  let rig = fitHumanoid(landmarks, { name: options.name });

  // —— 权重：源关节下标 → 标准关节下标；没映射上的并到最近的映射上的祖先 ——
  const srcToStd = new Int32Array(src.joints.length).fill(-1);
  const unmapped: string[] = [];
  src.joints.forEach((j, i) => {
    const target = mixamoToStandard(j.name);
    if (target) srcToStd[i] = rig.index[target];
  });
  src.joints.forEach((j, i) => {
    if (srcToStd[i]! >= 0) return;
    unmapped.push(j.name);
    let p = j.parent;
    while (p >= 0 && srcToStd[p]! < 0) p = src.joints[p]!.parent;
    srcToStd[i] = p >= 0 ? srcToStd[p]! : rig.index.hips;
  });

  const joints = new Uint16Array(n * 4);
  const weights = new Float32Array(n * 4);
  const acc = new Map<number, number>();
  for (let v = 0; v < n; v++) {
    acc.clear();
    for (let c = 0; c < 4; c++) {
      const w = mesh.weights[v * 4 + c]!;
      if (w <= 0) continue;
      const j = srcToStd[mesh.joints[v * 4 + c]!]!;
      acc.set(j, (acc.get(j) ?? 0) + w);
    }
    const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top.reduce((s, [, w]) => s + w, 0) || 1;
    top.forEach(([j, w], c) => {
      joints[v * 4 + c] = j;
      weights[v * 4 + c] = w / sum;
    });
    if (top.length === 0) {
      joints[v * 4] = rig.index.hips;
      weights[v * 4] = 1;
    }
  }
  // —— 布料：胳膊上的离群顶点（先查，改绑了才不会被量成下摆）、长袍的下摆 ——
  const cloth = options.cloth ?? {};
  // 量用的关节位置取摆好的骨架（参考点可能不全，没给的关节由 fitHumanoid 补上）
  const placed = (): Landmarks => {
    const out: Landmarks = {};
    HUMANOID_JOINT_NAMES.forEach((name) => (out[name] = rig.restPositions[rig.index[name]]));
    return out;
  };
  const strays = strayArmVertices(positions, joints, weights, placed(), rig.index, options.height, cloth.strayArms === 'fix');
  const rigJson: CharRigJson = { height: options.height };
  let skirt: CharRigResult['skirt'];
  if (cloth.skirt) {
    const skirtOpts = typeof cloth.skirt === 'object' ? cloth.skirt : {};
    const skip = armMask(joints, weights, rig.index);
    const fit = fitSkirt(positions, skip, placed(), options.height, skirtOpts.hem);
    // 下摆关节的位置是新的参考点：关节的顺序和下标不变，只是位置挪了
    rig = fitHumanoid({ ...landmarks, ...fit.landmarks }, { name: options.name });
    const moved = applySkirtWeights(positions, joints, weights, skip, placed(), fit, rig.index, options.height);
    skirt = { ...fit, moved };
    rigJson.springs = (['skirt_f', 'skirt_b', 'skirt_l', 'skirt_r'] as const).map((name) => ({
      name,
      tip: fit.tips[name].map((x) => Math.round(x * 1e4) / 1e4) as Vec3,
      ...(skirtOpts.stiffness !== undefined ? { stiffness: skirtOpts.stiffness } : {}),
      ...(skirtOpts.damping !== undefined ? { damping: skirtOpts.damping } : {}),
    }));
  }
  const std = rig.skeleton;
  scaled.joints = joints;
  scaled.weights = weights;

  const model: ModelData = {
    ...input,
    name: options.name,
    source: 'generated',
    meshes: [scaled],
    skeleton: std,
    clips: [],
  };
  // —— 道具：烘进网格。静止姿势就是重绑后的 T 字站姿；挂点由 fitHumanoid 按手、胸、髋的位置算好 ——
  for (const { spec, prop } of options.props ?? []) attachProp(model, prop, spec);
  return { model, rig: rigJson, unmapped, strays, placement: { scale: k, shift }, landmarks, ...(skirt ? { skirt } : {}) };
}

/** 标准骨架的关节名（测试用） */
export const STANDARD_JOINTS: readonly string[] = HUMANOID_JOINT_NAMES;

export interface RunCharRigOptions extends Omit<CharRigOptions, 'props'> {
  maxTexture?: number;
  /** 身体的目标三角形数（meta.json 的 triangles）：比原模型少就先减面再重绑；不写不减 */
  triangles?: number;
  /** 按物理参数画（meta.json 的 pbr）：留下遮蔽 / 粗糙度 / 金属度贴图、法线贴图和粗糙度、金属度的系数；缺省只要底色。 */
  pbr?: boolean;
  /**
   * 卡通画法的角色留法线贴图（meta.json 的 normalMap）：不按物理参数画，只多带一张法线贴图（底色一半大），引擎的卡通着色见了就用。
   * model.glb 里得有这张图（char-import --normal-map 留着的）。pbr 的角色本来就留
   */
  normalMap?: boolean;
  /**
   * 着色法线按位置焊起来重算（meta.json 的 weldNormals；缺省跟着 pbr）。生成的模型在贴图接缝两边各有一份顶点，
   * 两份的法线差得很远（实测平均四五十度），高光一照每个贴图岛一个亮度；卡通画法分两三档看不大出来，按物理参数画就是一块一块的
   */
  weldNormals?: boolean;
  /** 最后把贴图压成 KTX2（meta.json 的 ktx2；写法见 ../ktx2.ts）。接触表画的是压过的贴图 */
  ktx2?: Ktx2Options;
  render?: boolean;
  sheet?: string;
  /** 烘进网格的道具（parseAttachments 的结果）；道具文件从宿主配置的 propsDir 读（host.ts） */
  attachments?: PropSpec[];
  /** 接触表换片段：槽名（Idle / Run / Fight / Attack1 / Death）→ 代码片段名；缺省按宿主配置（host.ts 的 sheetClipsFor） */
  sheetClips?: readonly (readonly [string, string])[];
}

/** 命令行：GLB → <dst>.wxm + <dst 去掉 .wxm>.rig.json；render 时另出一张带代码片段的接触表 */
export async function runCharRig(src: string, dst: string, options: RunCharRigOptions): Promise<CharRigResult> {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { convertDocument } = await import('../convert');
  const { writeJson, writeModel, ensureDir, readModel, repoRoot } = await import('../paths');
  const { hostConfig } = await import('../host');
  const { dirname, join } = await import('node:path');
  const { existsSync } = await import('node:fs');
  // 道具先读：缺了就在干活之前报错（有道具时才读宿主配置）
  const props = (options.attachments ?? []).map((spec, i) => {
    const host = hostConfig();
    const file = join(repoRoot, host.propsDir, `${spec.prop}.wxm`);
    if (!existsSync(file)) {
      throw new Error(
        `${options.name}：找不到道具 ${spec.prop}（attachments[${i}]，文件 ${file}）。` +
          (host.propsBake ? `道具由 procgen 烘焙：${host.propsBake}` : `道具要先烘到 ${host.propsDir}/（dream.assets.json 的 propsDir）`),
      );
    }
    return { spec, prop: readModel(file) };
  });
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).read(src);
  // 生成的模型带法线、金属度粗糙度贴图：卡通画法的游戏只用底色，丢掉别的；写了 pbr 的留下遮蔽 / 粗糙度 / 金属度和法线
  // （法线贴图 2026-12 之前不留：那时着色器把它解反了。model.glb 里得有这张图——char-import --pbr 留着的）
  for (const m of doc.getRoot().listMaterials()) {
    if (!options.pbr) {
      if (!options.normalMap) m.setNormalTexture(null);
      m.setMetallicRoughnessTexture(null);
      m.setOcclusionTexture(null);
    }
    m.setEmissiveTexture(null);
  }
  for (const t of doc.getRoot().listTextures()) if (t.listParents().length <= 1) t.dispose();
  const { model } = await convertDocument(doc, { name: options.name, source: 'generated', texture: { maxSize: options.maxTexture ?? 1024, format: 'webp' }, ...(options.pbr ? { pbr: true } : {}), ...(options.normalMap ? { normalMap: true } : {}) });
  // 法线贴图用底色一半的尺寸（近看的角色上分不出来，体积差三倍；同 prop 的缺省）
  if (options.pbr || options.normalMap) {
    const { shrinkTexture } = await import('../textures');
    const cap = Math.max(1, (options.maxTexture ?? 1024) >> 1);
    for (const m of model.materials) if (m.normalTexture !== undefined) model.textures[m.normalTexture] = await shrinkTexture(model.textures[m.normalTexture]!, cap, 'normal');
  }
  // 减面（在重绑之前：误差度量按 Mixamo 关节找头和手）
  const body = model.meshes[0];
  // 带法线贴图的也焊：贴图是照着连续的法线烘的，接缝两侧各一套法线的话贴图岛之间明暗会断
  if ((options.weldNormals ?? (options.pbr === true || options.normalMap === true)) && body !== undefined) {
    const { computeOutlineNormals } = await import('../outline');
    body.normals = computeOutlineNormals(body.positions, body.indices, undefined, body.normals);
  }
  if (options.triangles !== undefined && body !== undefined && model.skeleton && body.indices.length / 3 > options.triangles) {
    const { simplifyMesh } = await import('../simplify');
    const { dilateTexture } = await import('../dilate');
    const before = body.indices.length / 3;
    // 先按原网格的 UV 岛给贴图扩边：减面后接缝边切进岛外缝隙的那一点采到岛边的颜色，不冒斑点（dilate.ts）
    const used = new Set(
      body.submeshes
        .flatMap((sm) => {
          const m = model.materials[sm.material];
          return [m?.texture, m?.normalTexture, m?.ormTexture];
        })
        .filter((t): t is number => t !== undefined),
    );
    for (const t of used) model.textures[t] = (await dilateTexture(model.textures[t]!, body)).texture;
    const simp = await simplifyMesh(body, { targetTriangles: options.triangles, normalWeight: 0.5, uvWeight: 1, metricPositions: detailMetric(body, model.skeleton) }, 'smooth');
    simp.mesh.name = body.name;
    model.meshes[0] = simp.mesh;
    console.log(`${options.name}：减面 ${before} → ${simp.result.triangles} 三角形（目标 ${options.triangles}，相对误差 ${simp.result.error.toFixed(4)}）`);
  }
  const result = rigMixamoCharacter(model, { name: options.name, height: options.height, props, ...(options.cloth ? { cloth: options.cloth } : {}), ...(options.placement ? { placement: options.placement } : {}) });
  if (result.strays.count) {
    const f = (v?: Vec3): string => (v ? v.map((x) => x.toFixed(2)).join(', ') : '');
    const fixed = options.cloth?.strayArms === 'fix';
    console.warn(`${options.name}：${result.strays.count} 个顶点绑在胳膊上、却离胳膊很远（范围 [${f(result.strays.min)}] – [${f(result.strays.max)}]）${fixed ? '，已改绑到躯干和腿上' : '；meta.json 写 cloth.strayArms = "fix" 改绑'}`);
  }
  if (result.skirt) console.log(`${options.name}：下摆 腰 ${result.skirt.waist.toFixed(2)} 米 → 下沿 ${result.skirt.hem.toFixed(2)} 米，${result.skirt.moved} 个顶点主要跟下摆走`);
  if (options.ktx2) {
    const { ktx2Model, formatKtx2Report } = await import('../ktx2');
    const k = await ktx2Model(result.model, options.ktx2);
    result.model = k.model;
    console.log(formatKtx2Report(k.report));
  }
  ensureDir(dirname(dst));
  // 形变：GLB 旁边有同名的 .shapes（建模脚本写的源文件）就对到成品上，写成 <角色>.shapes。它按顶点编号存，所以这里先把网格排好、写的时候不再排
  const shapeSrc = src.replace(/\.glb$/i, '.shapes');
  if (existsSync(shapeSrc) && shapeSrc !== src) {
    if (options.cloth?.skirt) throw new Error(`${options.name}：带形变的角色暂不支持 cloth.skirt（下摆关节的位置是量出来的，不随形变走）`);
    const { reorderModel } = await import('../reorder');
    const { bindShapes, parseShapeSource } = await import('./shapes');
    const { encodeShapes } = await import('@dream/format');
    const { readFileSync, writeFileSync } = await import('node:fs');
    result.model = reorderModel(result.model);
    const bound = bindShapes(parseShapeSource(new Uint8Array(readFileSync(shapeSrc))), { name: options.name, mesh: result.model.meshes[0]!, ...result.placement, landmarks: result.landmarks, landmarkSources: LANDMARK_SOURCES });
    const out = encodeShapes(bound.set);
    writeFileSync(dst.replace(/\.wxm$/, '.shapes'), out);
    console.log(`${options.name}：形变 ${bound.set.shapes.length} 组（${(out.byteLength / 1e6).toFixed(1)} MB），没对上的顶点 ${bound.report.unmatched} 个，对位最大偏差 ${bound.report.worst.toExponential(1)}`);
    writeModel(dst, result.model, { reorder: false });
  } else {
    writeModel(dst, result.model);
  }
  writeJson(dst.replace(/\.wxm$/, '.rig.json'), result.rig);
  if (options.render) {
    const { loadClipLibrary, sheetClipsFor } = await import('../host');
    const { rigFromSkeleton, buildClips, CLIP_NAMES } = await loadClipLibrary();
    const { writeCharacterSheet } = await import('../sheets');
    const pick = options.sheetClips ?? sheetClipsFor(undefined);
    const known = CLIP_NAMES as readonly string[];
    for (const [, from] of pick) if (!known.includes(from)) throw new Error(`没有代码片段 ${from}（有：${known.join('、')}）`);
    const rig = rigFromSkeleton(result.model.skeleton!, { height: options.height, springs: result.rig.springs ?? [] });
    const clips = buildClips(rig) as Record<string, ModelData['clips'][number]>;
    const shown: ModelData = { ...result.model, clips: pick.map(([name, from]) => ({ ...clips[from]!, name })) };
    const sheet = options.sheet ?? dst.replace(/\.wxm$/, '.png');
    ensureDir(dirname(sheet));
    const clipNote = options.sheetClips ? ` | ${pick.map(([a, b]) => `${a}=${b}`).join(' ')}` : '';
    const propNote = props.length ? ` | 道具 ${props.map((p) => describeProp(p.spec)).join(' ')}` : '';
    await writeCharacterSheet(sheet, shown, `${options.name} | 标准骨架 + 代码片段${clipNote}${propNote}`);
  }
  return result;
}

/**
 * 导入：把 ComfyUI 绑好骨的 GLB 瘦身后放进 <charactersDir>/<id>/model.glb（入库，走 LFS；目录见宿主配置）。
 * 只留底色贴图（缩到 maxTexture、转 JPEG），丢掉法线、金属度粗糙度、遮蔽贴图和切线。
 * pbr = true 时遮蔽 / 粗糙度 / 金属度贴图和法线贴图（JPEG，色度不降采样）也留下，粗糙度、金属度的系数不动；
 * normalMap = true（卡通画法的角色）时只多留法线贴图。
 * 概念图另存成 concept.jpg，meta.json 记身高和生成参数（assets:m1 照它重绑）。
 */
export async function importCharacter(src: string, dir: string, meta: { id: string; height: number; concept?: string; [k: string]: unknown }, maxTexture = 1024, pbr = false, normalMap = false): Promise<{ bytes: number }> {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { prune } = await import('@gltf-transform/functions');
  const sharp = (await import('sharp')).default;
  const { mkdirSync, writeFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(src);
  const root = doc.getRoot();
  // 同一张图可能既是金属粗糙度图又是遮蔽图：每张只重编码一次
  const recoded = new Set<unknown>();
  for (const m of root.listMaterials()) {
    m.setEmissiveTexture(null);
    if (pbr) {
      // 法线贴图留着（2026-12 之前不留：那时着色器把它解反了、看着一块一块）。质量给高：红绿是两个方向分量
      const normal = m.getNormalTexture();
      for (const t of [m.getMetallicRoughnessTexture(), m.getOcclusionTexture(), normal]) {
        const img = t?.getImage();
        if (!t || !img || recoded.has(t)) continue;
        recoded.add(t);
        const jpg = await sharp(Buffer.from(img)).removeAlpha().resize(maxTexture, maxTexture, { fit: 'inside' }).jpeg({ quality: t === normal ? 95 : 90, chromaSubsampling: '4:4:4' }).toBuffer();
        t.setImage(new Uint8Array(jpg)).setMimeType('image/jpeg').setURI('');
      }
    } else {
      // normalMap：卡通画法的角色只多留一张法线贴图
      const normal = normalMap ? m.getNormalTexture() : null;
      const img = normal?.getImage();
      if (normal && img && !recoded.has(normal)) {
        recoded.add(normal);
        const jpg = await sharp(Buffer.from(img)).removeAlpha().resize(maxTexture, maxTexture, { fit: 'inside' }).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer();
        normal.setImage(new Uint8Array(jpg)).setMimeType('image/jpeg').setURI('');
      }
      if (!normalMap) m.setNormalTexture(null);
      m.setMetallicRoughnessTexture(null);
      m.setOcclusionTexture(null);
      m.setMetallicFactor(0);
      m.setRoughnessFactor(1);
    }
    const base = m.getBaseColorTexture();
    if (base) {
      const img = base.getImage();
      if (img) {
        const jpg = await sharp(Buffer.from(img)).resize(maxTexture, maxTexture, { fit: 'inside' }).jpeg({ quality: 90 }).toBuffer();
        base.setImage(new Uint8Array(jpg)).setMimeType('image/jpeg').setURI('');
      }
    }
  }
  for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) p.setAttribute('TANGENT', null);
  await doc.transform(prune());
  mkdirSync(dir, { recursive: true });
  const out = join(dir, 'model.glb');
  writeFileSync(out, await io.writeBinary(doc));
  if (meta.concept) {
    await sharp(meta.concept).resize(768, 768, { fit: 'inside' }).jpeg({ quality: 88 }).toFile(join(dir, 'concept.jpg'));
  }
  const { concept: _c, ...rest } = meta;
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(rest, null, 2) + '\n');
  return { bytes: statSync(out).size };
}
