// 把一件静态的挂件（procgen 烘出来的火药桶、战鼓）烘进蒙皮角色的网格里，刚性地绑在一根骨头上。
//
// 为什么烘进去而不是运行时挂到挂点上（M3a，enemies）：表现数据的 UnitLook.weapon 指到 weapons 一节，而那一节的键必须是
// 内容里的武器类型（装载器把别的键当死数据报错）——敌人背上的桶、腰前的鼓不是武器。烘进网格之后它就是模型的一部分：
// 不用改 actors，跟着骨头动（背上的桶随脊柱晃，腰前的鼓随骨盆），死亡溶解、受击闪、染色、描边都和身体一起。
// 代价：换挂件要重跑 placeholder-chars；同一个身形背不同的东西要出两个文件。
//
// 做法：挂件的顶点先按 scale → pitch（绕 X）→ yaw（绕 Y）摆好，再平移到"骨头静止姿势下的位置 + offset"（模型空间，米）——或者按挂点放：
// 挂件的局部坐标就是挂点在静止姿势下的坐标系（SocketAttachSpec）；
// 四个关节下标写成 [骨头, 0, 0, 0]、权重 [1, 0, 0, 0]。角色的顶点已经烘在静止姿势的模型空间里，逆绑定矩阵把它带回骨头空间，
// 所以挂件在静止姿势下就在摆的位置上，之后随骨头刚性运动。
// 材质：挂件的每种材质在角色里追加一个不带贴图的材质（名字带 att_ 前缀，同名的复用）；角色的网格补一份顶点色（原有顶点全白）。
import type { MaterialData, MeshData, ModelData, Vec3 } from '@dream/format';
import { computeBounds } from './convert';
import { mat4FromTransform, mat4FromTrs, mat4Mul, quatFromAxisAngle, quatMul, transformDir, transformPoint, type Mat4 } from './math';
import { sampleLocalPose, worldMatrices } from './pose';

/** 绑到骨头、按模型空间的偏移摆（占位角色的火药桶、战鼓就是这么挂的） */
export interface AttachSpec {
  /** 挂件的文件名（.cache/procgen/ 下的道具目录里，不带扩展名：char-rig 读宿主配置的 propsDir） */
  prop: string;
  /** 绑到哪根骨头：按顺序取第一个存在的 */
  joints: readonly string[];
  /**
   * 挂件的原点放在哪：骨头静止姿势下的位置加这个偏移（模型空间：+X 角色的左手边……照模型自己的轴，+Y 向上，+Z 角色的正面；
   * 米，缩放到目标体高之后）
   */
  offset: Vec3;
  /** 挂件绕竖轴转多少度：0 = 挂件的 +Z（朝外）对着角色的正面，180 = 对着背后 */
  yaw: number;
  /** 先绕 X 轴俯仰多少度（正 = 顶端往挂件的 +Z 倒），缺省 0 */
  pitch?: number;
  /** 等比缩放，缺省 1 */
  scale?: number;
}

/**
 * 按挂点放（生成的角色，char-rig）：挂件的原点和三根轴对到骨架挂点（weapon_r / weapon_l / back / hip）在静止姿势下的变换上，
 * 刚性绑在挂点所在的那根骨头上。兵器照 @dream/anim 的约定建模（握持点在原点、+Y 是剑身方向、+X 是刃口、+Z 是剑面法线），
 * 烘进去以后和运行时把同一件兵器挂到同一个挂点上一模一样——代码片段拿剑、拿棍的握法直接对得上。
 */
export interface SocketAttachSpec {
  prop: string;
  /** 挂点名（骨架的 sockets 里找） */
  socket: string;
  /** 在挂点坐标系里再挪多少（米）；双手长柄兵器用它把握点挪到柄上 */
  offset?: Vec3;
  /** 在挂点坐标系里再转多少度：[绕 X, 绕 Y, 绕 Z]，先 X 再 Y 再 Z（作用在挂件上） */
  rotate?: Vec3;
  /** 等比缩放，缺省 1 */
  scale?: number;
}

export type PropSpec = AttachSpec | SocketAttachSpec;

export function isSocketSpec(spec: PropSpec): spec is SocketAttachSpec {
  return (spec as SocketAttachSpec).socket !== undefined;
}

const DEG = Math.PI / 180;

/** 挂件局部坐标 → 角色的模型空间（静止姿势），以及刚性绑到哪根骨头 */
export function propPlacement(model: ModelData, spec: PropSpec): { joint: number; matrix: Mat4 } {
  const sk = model.skeleton;
  if (!sk) throw new Error(`${model.name} 不是蒙皮模型，挂不了 ${spec.prop}`);
  const world = worldMatrices(sk, sampleLocalPose(sk, undefined, 0));
  const s = spec.scale ?? 1;
  if (isSocketSpec(spec)) {
    const socket = sk.sockets.find((x) => x.name === spec.socket);
    if (!socket) throw new Error(`${model.name} 的骨架里没有挂点 ${spec.socket}（有：${sk.sockets.map((x) => x.name).join('、') || '无'}），挂不了 ${spec.prop}`);
    const [rx, ry, rz] = spec.rotate ?? [0, 0, 0];
    // 先 X 再 Y 再 Z：q = qz · qy · qx
    const q = quatMul(quatFromAxisAngle([0, 0, 1], rz * DEG), quatMul(quatFromAxisAngle([0, 1, 0], ry * DEG), quatFromAxisAngle([1, 0, 0], rx * DEG)));
    const local = mat4FromTrs(spec.offset ?? [0, 0, 0], q, [s, s, s]);
    const matrix = mat4Mul(mat4Mul(world[socket.joint]!, mat4FromTransform(socket.offset)), local);
    return { joint: socket.joint, matrix };
  }
  const joint = spec.joints.map((n) => sk.joints.findIndex((j) => j.name === n)).find((i) => i >= 0);
  if (joint === undefined) throw new Error(`${model.name} 的骨架里没有 ${spec.joints.join(' / ')}，挂不了 ${spec.prop}`);
  const at = transformPoint(world[joint]!, [0, 0, 0]);
  const base: Vec3 = [at[0] + spec.offset[0], at[1] + spec.offset[1], at[2] + spec.offset[2]];
  // 方向：先绕 X 转 pitch，再绕 Y 转 yaw
  const q = quatMul(quatFromAxisAngle([0, 1, 0], spec.yaw * DEG), quatFromAxisAngle([1, 0, 0], (spec.pitch ?? 0) * DEG));
  return { joint, matrix: mat4FromTrs(base, q, [s, s, s]) };
}

/** 把 prop 并进 model 的第一个网格。就地修改 model 并返回它；找不到骨头 / 挂点时抛错 */
export function attachProp(model: ModelData, prop: ModelData, spec: PropSpec): ModelData {
  const mesh = model.meshes[0];
  if (!model.skeleton || !mesh || !mesh.joints || !mesh.weights) throw new Error(`${model.name} 不是蒙皮模型，挂不了 ${spec.prop}`);
  const { joint, matrix } = propPlacement(model, spec);
  const s = spec.scale ?? 1;
  const place = (x: number, y: number, z: number): Vec3 => transformPoint(matrix, [x, y, z]);
  /** 方向：只取转动（矩阵里带着等比缩放，除掉） */
  const rot = (x: number, y: number, z: number): Vec3 => {
    const d = transformDir(matrix, [x, y, z]);
    return [d[0] / s, d[1] / s, d[2] / s];
  };

  // 挂件的材质 → 角色里的材质下标
  const materialOf = new Map<number, number>();
  const mapMaterial = (index: number): number => {
    let hit = materialOf.get(index);
    if (hit !== undefined) return hit;
    const src = prop.materials[index];
    if (!src) throw new Error(`${spec.prop} 的子网格引用了不存在的材质 ${index}`);
    const name = `att_${src.name}`;
    hit = model.materials.findIndex((m) => m.name === name);
    if (hit < 0) {
      const { texture: _texture, normalTexture: _normal, ormTexture: _orm, ...rest } = src;
      const added: MaterialData = { ...rest, name, baseColor: [...src.baseColor] as MaterialData['baseColor'] };
      model.materials.push(added);
      hit = model.materials.length - 1;
    }
    materialOf.set(index, hit);
    return hit;
  };

  let total = 0;
  let indexTotal = 0;
  for (const m of prop.meshes) {
    total += m.positions.length / 3;
    indexTotal += m.indices.length;
  }
  const n0 = mesh.positions.length / 3;
  const n = n0 + total;
  const grow = (src: Float32Array | undefined, stride: number, fill: number): Float32Array => {
    const out = new Float32Array(n * stride);
    if (src) out.set(src);
    else out.fill(fill, 0, n0 * stride);
    return out;
  };
  const positions = grow(mesh.positions, 3, 0);
  const normals = grow(mesh.normals, 3, 0);
  const outlineNormals = grow(mesh.outlineNormals ?? mesh.normals, 3, 0);
  const colors = grow(mesh.colors, 4, 1);
  const uvs = mesh.uvs ? grow(mesh.uvs, 2, 0) : undefined;
  const anyAo = mesh.ao !== undefined || prop.meshes.some((m) => m.ao !== undefined);
  const ao = anyAo ? grow(mesh.ao, 1, 1) : undefined;
  const joints = new Uint16Array(n * 4);
  joints.set(mesh.joints);
  const weights = grow(mesh.weights, 4, 0);
  const indices = new Uint32Array(mesh.indices.length + indexTotal);
  indices.set(mesh.indices);
  const submeshes = mesh.submeshes.map((sm) => ({ ...sm }));

  let v = n0;
  let ix = mesh.indices.length;
  for (const m of prop.meshes) {
    const count = m.positions.length / 3;
    for (let i = 0; i < count; i++) {
      positions.set(place(m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!), (v + i) * 3);
      normals.set(rot(m.normals[i * 3]!, m.normals[i * 3 + 1]!, m.normals[i * 3 + 2]!), (v + i) * 3);
      const on = m.outlineNormals ?? m.normals;
      outlineNormals.set(rot(on[i * 3]!, on[i * 3 + 1]!, on[i * 3 + 2]!), (v + i) * 3);
      if (m.colors) colors.set(m.colors.subarray(i * 4, i * 4 + 4), (v + i) * 4);
      else colors.fill(1, (v + i) * 4, (v + i) * 4 + 4);
      if (ao) ao[v + i] = m.ao ? m.ao[i]! : 1;
      joints[(v + i) * 4] = joint;
      weights[(v + i) * 4] = 1;
    }
    for (const sm of m.submeshes) {
      for (let k = 0; k < sm.count; k++) indices[ix + k] = m.indices[sm.start + k]! + v;
      submeshes.push({ start: ix, count: sm.count, material: mapMaterial(sm.material) });
      ix += sm.count;
    }
    v += count;
  }

  const merged: MeshData = {
    ...mesh,
    positions,
    normals,
    outlineNormals,
    colors,
    joints,
    weights,
    indices: ix === indices.length ? indices : indices.slice(0, ix),
    submeshes,
    bounds: computeBounds(positions),
  };
  if (uvs) merged.uvs = uvs;
  if (ao) merged.ao = ao;
  model.meshes[0] = merged;
  return model;
}
