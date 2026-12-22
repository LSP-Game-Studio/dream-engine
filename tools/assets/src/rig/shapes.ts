// 形变：把建模脚本写的形变源文件（<模型>.shapes，和 model.glb 放在一起）换成引擎的 ShapeSet（<角色>.shapes）。
//
// 源文件的顶点是建模软件里的编号，GLB 导出（按 UV 缝拆点）、减面、重排之后编号全变了，位置没变：
// 所以按位置对回去——成品的每个顶点退回缩放之前的坐标，找源文件里同一位置的点，取它的位移。
// 关节：源文件给的是各 Mixamo 关节挪了多少；标准骨架是按这些关节的位置摆的，所以每组形变把参考点挪过去再摆一次，
// 和基础形的差就是各标准关节（包括没有参考点、靠比例推出来的那些）的位移。
//
// 源文件的格式（小端）：'DSHP' | u32 JSON 字节数 | JSON（补齐到 4 字节）| 二进制块
//   JSON：{ vertexCount, parts: [件名], joints: [Mixamo 关节名，不带前缀], shapes: [{ name, count, joints: 有没有关节位移 }] }
//   二进制：positions f32×3×顶点数、part u8×顶点数（补齐到 4 字节），
//           然后每组依次是 indices u32×count、位移 f32×3×count、法线变化 f32×3×count、[关节位移 f32×3×关节数]
//   坐标和 GLB 一样（Y 朝上、面朝 +Z），单位是 GLB 里的单位（缩放到身高之前）。
import type { MeshData, ShapeData, ShapeSet, Vec3 } from '@dream/format';
import { fitHumanoid, HUMANOID_JOINT_NAMES, type HumanoidJointName, type Landmarks } from '@dream/anim';

export interface ShapeSource {
  vertexCount: number;
  parts: string[];
  joints: string[];
  positions: Float32Array;
  part: Uint8Array;
  shapes: { name: string; indices: Uint32Array; positions: Float32Array; normals: Float32Array; joints?: Float32Array }[];
}

export function parseShapeSource(bytes: Uint8Array): ShapeSource {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || new TextDecoder().decode(bytes.subarray(0, 4)) !== 'DSHP') throw new Error('不是形变源文件：文件头不是 DSHP');
  const jsonLength = view.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLength))) as { vertexCount: number; parts: string[]; joints: string[]; shapes: { name: string; count: number; joints: boolean }[] };
  let at = 8 + jsonLength;
  // 拷出来：保证对齐
  const f32 = (count: number): Float32Array => {
    const out = new Float32Array(bytes.slice(at, at + count * 4).buffer);
    at += count * 4;
    return out;
  };
  const n = head.vertexCount;
  const positions = f32(n * 3);
  const part = bytes.slice(at, at + n);
  at += (n + 3) & ~3;
  const shapes = head.shapes.map((s) => {
    const indices = new Uint32Array(bytes.slice(at, at + s.count * 4).buffer);
    at += s.count * 4;
    const dp = f32(s.count * 3);
    const dn = f32(s.count * 3);
    return { name: s.name, indices, positions: dp, normals: dn, ...(s.joints ? { joints: f32(head.joints.length * 3) } : {}) };
  });
  if (at !== bytes.byteLength) throw new Error(`形变源文件的长度对不上：读到 ${at}，文件 ${bytes.byteLength}`);
  return { vertexCount: n, parts: head.parts, joints: head.joints, positions, part, shapes };
}

export interface BindShapesInput {
  name: string;
  /** 成品网格（缩放、重排之后；写文件时不能再重排） */
  mesh: MeshData;
  /** 成品坐标 = (源坐标 + shift) × scale */
  scale: number;
  shift: Vec3;
  /** 基础形的参考点（成品坐标），和 标准关节 → Mixamo 关节名 */
  landmarks: Landmarks;
  landmarkSources: Partial<Record<HumanoidJointName, string>>;
  /** 对位的容差（源文件的单位，缺省 1e-4） */
  tolerance?: number;
}

export interface BindShapesReport {
  /** 没对上的成品顶点（挂上去的道具算在这里：它们不随形变动） */
  unmatched: number;
  /** 对上的顶点里，离源文件的点最远的距离 */
  worst: number;
  bytes: number;
}

/** 按位置把形变对到成品网格上 */
export function bindShapes(src: ShapeSource, input: BindShapesInput): { set: ShapeSet; report: BindShapesReport } {
  const tol = input.tolerance ?? 1e-4;
  const cell = tol * 4;
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < src.vertexCount; i++) {
    const k = key(Math.floor(src.positions[i * 3]! / cell), Math.floor(src.positions[i * 3 + 1]! / cell), Math.floor(src.positions[i * 3 + 2]! / cell));
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }
  const n = input.mesh.positions.length / 3;
  /** 成品顶点 → 源顶点 */
  const from = new Int32Array(n).fill(-1);
  let unmatched = 0;
  let worst = 0;
  for (let v = 0; v < n; v++) {
    const p = [0, 1, 2].map((c) => input.mesh.positions[v * 3 + c]! / input.scale - input.shift[c]!);
    const c = p.map((x) => Math.floor(x / cell));
    let best = -1;
    let bd = tol;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const i of grid.get(key(c[0]! + dx, c[1]! + dy, c[2]! + dz)) ?? []) {
            const d = Math.hypot(src.positions[i * 3]! - p[0]!, src.positions[i * 3 + 1]! - p[1]!, src.positions[i * 3 + 2]! - p[2]!);
            if (d < bd) {
              bd = d;
              best = i;
            }
          }
    from[v] = best;
    if (best < 0) unmatched++;
    else worst = Math.max(worst, bd);
  }
  // 源顶点 → 用到它的成品顶点（拆点之后一个源顶点对几个成品顶点）
  const users: number[][] = Array.from({ length: src.vertexCount }, () => []);
  for (let v = 0; v < n; v++) if (from[v]! >= 0) users[from[v]!]!.push(v);

  const part = new Uint8Array(n);
  const parts = [...src.parts];
  // 没对上的点（道具）单独算一件
  if (unmatched > 0) parts.push('attached');
  for (let v = 0; v < n; v++) part[v] = from[v]! >= 0 ? src.part[from[v]!]! : parts.length - 1;

  // 关节：参考点挪过去重摆一次标准骨架
  const base = fitHumanoid(input.landmarks, { name: input.name });
  const jointCount = base.skeleton.joints.length;
  const srcJoint = new Map(src.joints.map((name, i) => [name, i]));

  let bytes = n;
  const shapes: ShapeData[] = src.shapes.map((s) => {
    const rows: { v: number; a: number }[] = [];
    for (let a = 0; a < s.indices.length; a++) for (const v of users[s.indices[a]!]!) rows.push({ v, a });
    rows.sort((x, y) => x.v - y.v);
    let peak = 0;
    for (let i = 0; i < s.positions.length; i++) peak = Math.max(peak, Math.abs(s.positions[i]!));
    const scale = (peak * input.scale) / 32767 || 1;
    const indices = new Uint32Array(rows.length);
    const positions = new Int16Array(rows.length * 3);
    const normals = new Int8Array(rows.length * 3);
    rows.forEach(({ v, a }, r) => {
      indices[r] = v;
      for (let c = 0; c < 3; c++) {
        positions[r * 3 + c] = Math.round((s.positions[a * 3 + c]! * input.scale) / scale);
        normals[r * 3 + c] = Math.max(-127, Math.min(127, Math.round(s.normals[a * 3 + c]! * 64)));
      }
    });
    const out: ShapeData = { name: s.name, indices, positions, scale, normals };
    if (s.joints) {
      const moved: Landmarks = { ...input.landmarks };
      for (const [std, mix] of Object.entries(input.landmarkSources) as [HumanoidJointName, string][]) {
        const j = srcJoint.get(mix);
        const p = input.landmarks[std];
        if (j === undefined || !p) continue;
        moved[std] = [p[0] + s.joints[j * 3]! * input.scale, p[1] + s.joints[j * 3 + 1]! * input.scale, p[2] + s.joints[j * 3 + 2]! * input.scale];
      }
      // 头顶跟着头关节走
      const head = srcJoint.get('Head');
      if (input.landmarks.head_top && head !== undefined) {
        const t = input.landmarks.head_top;
        moved.head_top = [t[0], t[1] + s.joints[head * 3 + 1]! * input.scale, t[2] + s.joints[head * 3 + 2]! * input.scale];
      }
      const fit = fitHumanoid(moved, { name: input.name });
      const joints = new Float32Array(jointCount * 3);
      HUMANOID_JOINT_NAMES.forEach((name) => {
        const i = base.index[name];
        for (let c = 0; c < 3; c++) joints[i * 3 + c] = fit.restPositions[i]![c]! - base.restPositions[i]![c]!;
      });
      out.joints = joints;
      bytes += joints.byteLength;
    }
    bytes += indices.byteLength + positions.byteLength + normals.byteLength;
    return out;
  });
  return { set: { name: input.name, vertexCount: n, jointCount, parts, part, shapes }, report: { unmatched, worst, bytes } };
}
