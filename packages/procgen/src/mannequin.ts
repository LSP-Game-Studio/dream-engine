// 人台：照着一副标准人形骨架（@dream/anim 的 buildHumanoid 的关节命名）现搭一个蒙好皮的身体。
// 没有美术资产的原型、压测、灰盒都能直接拿它上骨骼动画：躯干、头、四肢、手脚各是一段放样的筒，按"离哪根骨头近"绑权重，
// 关节处两根骨头各分一些（肘、膝、腰弯起来是软的）。面朝 +Z、T 字站姿，尺寸全部从骨架的关节位置量，骨架多高它就多高。
//
// 颜色写在顶点色里，是"明暗的份额"而不是具体的颜色：躯干最亮，四肢稍暗，手套靴子最暗，护目镜另给一个颜色——
// 整个人的颜色交给实例的染色（tint）：同一个网格染成十种兵。
//
// 这里只认关节的名字和静止姿势，不依赖 @dream/anim（procgen 只吃 format 的数据）。
import type { MeshData, SkeletonData } from '@dream/format';
import { Geo } from './geo';
import { type Col, type V3, add, cross, lerp3, mul, norm, perp, sub } from './math';
import { buildMesh } from './mesh';
import { box, loft } from './prims';

export interface MannequinOptions {
  name?: string;
  /** 整体的粗细倍率，缺省 1（重甲的大个子给 1.2） */
  bulk?: number;
  /** 背上的背包，缺省 true（俯视的镜头里它是"后背"的标记，一眼看得出人朝哪边） */
  pack?: boolean;
  /** 护目镜的颜色（线性，乘在染色上），缺省深色的玻璃 */
  visor?: Col;
  /** 筒的边数，缺省 8 */
  sides?: number;
  /** 关节处两根骨头的权重过渡带有多宽（米），缺省 0.07；0 = 刚性绑定 */
  blend?: number;
}

/** 关节的模型空间静止位置（把静止姿势沿父子链乘下来） */
export function restPositions(skeleton: SkeletonData): V3[] {
  const n = skeleton.joints.length;
  const pos: V3[] = new Array<V3>(n);
  const rot: [number, number, number, number][] = new Array<[number, number, number, number]>(n);
  for (let j = 0; j < n; j++) {
    const joint = skeleton.joints[j]!;
    const t = joint.rest.t;
    const r = joint.rest.r;
    if (joint.parent < 0) {
      pos[j] = [t[0], t[1], t[2]];
      rot[j] = [r[0], r[1], r[2], r[3]];
      continue;
    }
    const pq = rot[joint.parent]!;
    const pp = pos[joint.parent]!;
    const v = qRotate(pq, [t[0], t[1], t[2]]);
    pos[j] = [pp[0] + v[0], pp[1] + v[1], pp[2] + v[2]];
    rot[j] = qMul(pq, [r[0], r[1], r[2], r[3]]);
  }
  return pos;
}

type Q = [number, number, number, number];
function qMul(a: Q, b: Q): Q {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
function qRotate(q: Q, v: V3): V3 {
  const u: V3 = [q[0], q[1], q[2]];
  const t = mul(cross(u, v), 2);
  const c = cross(u, t);
  return [v[0] + q[3] * t[0] + c[0], v[1] + q[3] * t[1] + c[1], v[2] + q[3] * t[2] + c[2]];
}

/** 一圈椭圆：圆心 c，沿 u、w 两根轴的半径 ru、rw（u × axis = w 时绕向和 prims.ring 一致） */
function oval(c: V3, u: V3, w: V3, ru: number, rw: number, sides: number): V3[] {
  const pts: V3[] = [];
  for (let j = 0; j < sides; j++) {
    const a = (j / sides) * Math.PI * 2;
    const cu = Math.cos(a) * ru;
    const cw = -Math.sin(a) * rw;
    pts.push([c[0] + u[0] * cu + w[0] * cw, c[1] + u[1] * cu + w[1] * cw, c[2] + u[2] * cu + w[2] * cw]);
  }
  return pts;
}

/** a → b 的一段筒：两端各一个（可以是扁的）截面，中间鼓一点；两头封口 */
function limb(a: V3, b: V3, ra: number, rb: number, sides: number, col: Col | readonly Col[], flat = 1, side?: V3): Geo {
  const axis = norm(sub(b, a));
  const u = side !== undefined ? norm(side) : perp(axis);
  const w = cross(u, axis);
  const mid = lerp3(a, b, 0.45);
  const rm = Math.max(ra, rb) * 1.06;
  const cols: readonly Col[] = typeof col[0] === 'number' ? [col as Col, col as Col, col as Col] : (col as readonly Col[]);
  return loft([oval(a, u, w, ra, ra * flat, sides), oval(mid, u, w, rm, rm * flat, sides), oval(b, u, w, rb, rb * flat, sides)], { col: cols, smooth: true, capStart: true, capEnd: true });
}

interface Bone {
  joint: number;
  a: V3;
  b: V3;
}

/** 点到线段的距离 */
function segDist(p: ArrayLike<number>, o: number, a: V3, b: V3): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const apx = p[o]! - a[0];
  const apy = p[o + 1]! - a[1];
  const apz = p[o + 2]! - a[2];
  const l2 = abx * abx + aby * aby + abz * abz;
  let t = l2 > 1e-12 ? (apx * abx + apy * aby + apz * abz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(apx - abx * t, apy - aby * t, apz - abz * t);
}

interface Part {
  geo: Geo;
  /** 这个零件的顶点只在这几根骨头里挑 */
  bones: Bone[];
}

/**
 * 照骨架搭一个蒙好皮的人台。骨架要有标准人形的那些关节名（hips、spine、chest、upper_chest、neck、head、
 * upperarm / lowerarm / hand / fingers、thigh / calf / foot / toe，各带 _l / _r）；缺了报错。
 * 出来的网格一个材质、带 joints / weights，直接 renderer.createMesh + addSkinned。
 */
export function buildMannequin(skeleton: SkeletonData, options: MannequinOptions = {}): MeshData {
  const rest = restPositions(skeleton);
  const index = new Map<string, number>();
  skeleton.joints.forEach((j, i) => index.set(j.name, i));
  const J = (name: string): number => {
    const i = index.get(name);
    if (i === undefined) throw new Error(`人台要用的关节骨架里没有：${name}`);
    return i;
  };
  const P = (name: string): V3 => rest[J(name)]!;
  const bone = (from: string, to: V3 | string): Bone => ({ joint: J(from), a: P(from), b: typeof to === 'string' ? P(to) : to });

  const sides = options.sides ?? 8;
  const bulk = options.bulk ?? 1;
  const hips = P('hips');
  const neck = P('neck');
  const head = P('head');
  const shoulderL = P('upperarm_l');
  const thighL = P('thigh_l');
  // 尺寸的基准：躯干多长、肩多宽、胯多宽
  const torso = neck[1] - hips[1];
  const shoulderW = Math.abs(shoulderL[0]);
  const hipW = Math.abs(thighL[0]);
  const k = torso / 0.48;
  const R = (r: number): number => r * k * bulk;

  const body: Col = [1, 1, 1];
  const limbCol: Col = [0.8, 0.8, 0.8];
  const legCol: Col = [0.62, 0.62, 0.62];
  const dark: Col = [0.28, 0.28, 0.28];
  const visor: Col = options.visor ?? [0.1, 0.12, 0.16];
  const X: V3 = [1, 0, 0];
  const Y: V3 = [0, 1, 0];
  const Z: V3 = [0, 0, 1];
  const parts: Part[] = [];

  // 躯干：从胯到脖根的一段放样（横截面是左右宽、前后扁的椭圆）
  {
    const ringAt = (y: number, rx: number, rz: number, z = 0): V3[] => oval([0, y, z], X, cross(X, Y), rx, rz, sides + 2);
    const y0 = thighL[1] - R(0.02);
    const spine = P('spine');
    const chest = P('chest');
    const upper = P('upper_chest');
    const rings = [
      ringAt(y0, hipW + R(0.075), R(0.1)),
      ringAt(hips[1], hipW + R(0.085), R(0.108)),
      ringAt(spine[1], hipW + R(0.07), R(0.1)),
      ringAt(chest[1], shoulderW * 0.82 + R(0.03), R(0.112), R(0.006)),
      ringAt(upper[1], shoulderW + R(0.035), R(0.115), R(0.008)),
      ringAt(shoulderL[1] + R(0.03), shoulderW * 0.86, R(0.095)),
      ringAt(neck[1] + R(0.01), R(0.06), R(0.055)),
    ];
    const cols: Col[] = [legCol, legCol, body, body, body, body, limbCol];
    const geo = loft(rings, { col: cols, smooth: true, capStart: true, capEnd: true });
    if (options.pack !== false) {
      const w = shoulderW * 1.25;
      const h = (upper[1] - spine[1]) * 1.35;
      geo.add(box([w, h, R(0.12)], { col: [0.42, 0.42, 0.42], colTop: [0.5, 0.5, 0.5], bevel: R(0.025) }).translate(0, (upper[1] + spine[1]) / 2 + R(0.02), -R(0.165)));
    }
    parts.push({ geo, bones: [bone('hips', 'spine'), bone('spine', 'chest'), bone('chest', 'upper_chest'), bone('upper_chest', 'neck')] });
  }

  // 头：一段粗筒 + 护目镜（脸朝哪边一眼看得出）
  {
    const top: V3 = [head[0], head[1] + R(0.2), head[2]];
    const u = X;
    const w = cross(u, Y);
    const c = (t: number): V3 => lerp3(head, top, t);
    const geo = loft(
      [oval(add(neck, [0, R(0.01), 0]), u, w, R(0.055), R(0.055), sides), oval(c(0.06), u, w, R(0.085), R(0.095), sides), oval(c(0.5), u, w, R(0.1), R(0.112), sides), oval(c(0.88), u, w, R(0.082), R(0.095), sides), oval(c(1.02), u, w, R(0.03), R(0.035), sides)],
      { col: [limbCol, body, body, body, body], smooth: true, capStart: true, capEnd: true },
    );
    geo.add(box([R(0.17), R(0.055), R(0.06)], { col: visor, bevel: R(0.012) }).translate(head[0], head[1] + R(0.105), head[2] + R(0.095)));
    parts.push({ geo, bones: [bone('neck', 'head'), bone('head', top)] });
  }

  for (const s of ['l', 'r'] as const) {
    const sgn = s === 'l' ? 1 : -1;
    // 手臂：上臂、前臂、手（T 字站姿下沿 ±X）
    {
      const sh = P(`upperarm_${s}`);
      const el = P(`lowerarm_${s}`);
      const wr = P(`hand_${s}`);
      const fi = P(`fingers_${s}`);
      const tip: V3 = add(fi, mul(norm(sub(fi, wr)), R(0.05)));
      const geo = new Geo();
      // 肩头：比上臂粗一圈的垫肩
      geo.add(limb(add(sh, [-sgn * R(0.03), 0, 0]), add(sh, [sgn * R(0.07), 0, 0]), R(0.07), R(0.066), sides, body, 1, Z));
      geo.add(limb(sh, el, R(0.056), R(0.046), sides, limbCol, 1, Z));
      geo.add(limb(el, wr, R(0.047), R(0.037), sides, limbCol, 1, Z));
      geo.add(limb(wr, tip, R(0.04), R(0.034), sides, dark, 0.62, Z));
      parts.push({ geo, bones: [bone(`upperarm_${s}`, `lowerarm_${s}`), bone(`lowerarm_${s}`, `hand_${s}`), bone(`hand_${s}`, tip)] });
    }
    // 腿：大腿、小腿、脚
    {
      const hip = P(`thigh_${s}`);
      const knee = P(`calf_${s}`);
      const ankle = P(`foot_${s}`);
      const toe = P(`toe_${s}`);
      const tip: V3 = add(toe, mul(norm(sub(toe, [ankle[0], toe[1], ankle[2]])), R(0.07)));
      const heel: V3 = [ankle[0], Math.max(R(0.035), toe[1]), ankle[2] - R(0.06)];
      const geo = new Geo();
      geo.add(limb(hip, knee, R(0.088), R(0.064), sides, legCol, 1, X));
      geo.add(limb(knee, ankle, R(0.066), R(0.048), sides, [legCol, dark, dark], 1, X));
      geo.add(limb(heel, [tip[0], heel[1], tip[2]], R(0.052), R(0.046), sides, dark, 0.72, X));
      parts.push({ geo, bones: [bone(`thigh_${s}`, `calf_${s}`), bone(`calf_${s}`, `foot_${s}`), bone(`foot_${s}`, tip)] });
    }
  }

  // 每个零件各自焊接、算法线，再按离骨头的远近绑权重，最后拼成一个网格
  const blend = options.blend ?? 0.07;
  const built = parts.map((p) => ({ mesh: buildMesh(p.geo, 'part', { ao: false }), bones: p.bones }));
  const total = built.reduce((n, b) => n + b.mesh.positions.length / 3, 0);
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const outline = new Float32Array(total * 3);
  const colors = new Float32Array(total * 4);
  const uvs = new Float32Array(total * 2);
  const joints = new Uint16Array(total * 4);
  const weights = new Float32Array(total * 4);
  const indices: number[] = [];
  let base = 0;
  for (const { mesh, bones } of built) {
    const n = mesh.positions.length / 3;
    positions.set(mesh.positions, base * 3);
    normals.set(mesh.normals, base * 3);
    outline.set(mesh.outlineNormals ?? mesh.normals, base * 3);
    if (mesh.colors) colors.set(mesh.colors, base * 4);
    else colors.fill(1, base * 4, (base + n) * 4);
    if (mesh.uvs) uvs.set(mesh.uvs, base * 2);
    for (let v = 0; v < n; v++) {
      // 最近的骨头，和它相邻的骨头里第二近的
      let b1 = 0;
      let d1 = Infinity;
      const d: number[] = [];
      for (let i = 0; i < bones.length; i++) {
        d[i] = segDist(mesh.positions, v * 3, bones[i]!.a, bones[i]!.b);
        if (d[i]! < d1) {
          d1 = d[i]!;
          b1 = i;
        }
      }
      let b2 = -1;
      let d2 = Infinity;
      for (const i of [b1 - 1, b1 + 1]) {
        if (i >= 0 && i < bones.length && d[i]! < d2) {
          d2 = d[i]!;
          b2 = i;
        }
      }
      const o = (base + v) * 4;
      joints[o] = bones[b1]!.joint;
      weights[o] = 1;
      if (b2 >= 0 && blend > 0 && d2 - d1 < blend) {
        const w2 = 0.5 * (1 - (d2 - d1) / blend);
        joints[o + 1] = bones[b2]!.joint;
        weights[o] = 1 - w2;
        weights[o + 1] = w2;
      }
    }
    for (let i = 0; i < mesh.indices.length; i++) indices.push(mesh.indices[i]! + base);
    base += n;
  }
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      min[c] = Math.min(min[c]!, positions[i + c]!);
      max[c] = Math.max(max[c]!, positions[i + c]!);
    }
  }
  return {
    name: options.name ?? 'mannequin',
    positions,
    normals,
    colors,
    uvs,
    outlineNormals: outline,
    joints,
    weights,
    indices: new Uint32Array(indices),
    submeshes: [{ start: 0, count: indices.length, material: 0 }],
    bounds: { min, max },
  };
}
