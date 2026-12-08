// 测试页用的程序化几何：盒、柱、球、平面、蒙皮管。正式内容由 procgen 产出，这里只为了让引擎能自己出图。
import type { MeshData, Rgba, Vec3 } from '@dream/format';

/** 往里塞三角形，最后 build 成 MeshData（自动算包围盒和跨硬边平均的描边法线） */
export class MeshBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly colors: number[] = [];
  readonly uvs: number[] = [];
  readonly ao: number[] = [];
  readonly indices: number[] = [];
  readonly joints: number[] = [];
  readonly weights: number[] = [];

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  vertex(p: Vec3, n: Vec3, color: Rgba, ao = 1, uv: [number, number] = [0, 0]): number {
    const i = this.vertexCount;
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.colors.push(color[0], color[1], color[2], color[3]);
    this.uvs.push(uv[0], uv[1]);
    this.ao.push(ao);
    return i;
  }

  /** 给最后加的顶点补蒙皮数据 */
  skin(j: [number, number, number, number], w: [number, number, number, number]): void {
    this.joints.push(...j);
    this.weights.push(...w);
  }

  tri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /** 平面四边形（逆时针 a b c d），硬边：四个顶点共用面法线 */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgba, ao: [number, number, number, number] = [1, 1, 1, 1]): void {
    const n = faceNormal(a, b, c);
    const i0 = this.vertex(a, n, color, ao[0], [0, 0]);
    const i1 = this.vertex(b, n, color, ao[1], [1, 0]);
    const i2 = this.vertex(c, n, color, ao[2], [1, 1]);
    const i3 = this.vertex(d, n, color, ao[3], [0, 1]);
    this.tri(i0, i1, i2);
    this.tri(i0, i2, i3);
  }

  /** 把另一个 builder 的内容平移后并进来 */
  append(other: MeshBuilder, offset: Vec3 = [0, 0, 0]): void {
    const base = this.vertexCount;
    for (let i = 0; i < other.positions.length; i += 3) {
      this.positions.push(other.positions[i]! + offset[0], other.positions[i + 1]! + offset[1], other.positions[i + 2]! + offset[2]);
    }
    this.normals.push(...other.normals);
    this.colors.push(...other.colors);
    this.uvs.push(...other.uvs);
    this.ao.push(...other.ao);
    this.joints.push(...other.joints);
    this.weights.push(...other.weights);
    for (const i of other.indices) this.indices.push(i + base);
  }

  build(name: string, options: { outlineNormals?: boolean } = {}): MeshData {
    const positions = new Float32Array(this.positions);
    const normals = new Float32Array(this.normals);
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = positions[i + k]!;
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
    }
    const mesh: MeshData = {
      name,
      positions,
      normals,
      colors: new Float32Array(this.colors),
      uvs: new Float32Array(this.uvs),
      ao: new Float32Array(this.ao),
      indices: new Uint32Array(this.indices),
      submeshes: [{ start: 0, count: this.indices.length, material: 0 }],
      bounds: { min, max },
    };
    if (options.outlineNormals !== false) mesh.outlineNormals = smoothOutlineNormals(positions, normals);
    if (this.joints.length > 0) {
      mesh.joints = new Uint16Array(this.joints);
      mesh.weights = new Float32Array(this.weights);
    }
    return mesh;
  }
}

function faceNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const x = uy * vz - uz * vy;
  const y = uz * vx - ux * vz;
  const z = ux * vy - uy * vx;
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

/**
 * 描边法线：位置相同的顶点共用一个法线，取各自不同的面法线之和。
 * 硬边低模沿着色法线外扩会在棱上裂开，沿这个法线外扩不会。
 */
export function smoothOutlineNormals(positions: Float32Array, normals: Float32Array): Float32Array {
  const n = positions.length / 3;
  const groups = new Map<string, { sum: [number, number, number]; seen: Set<string> }>();
  const keys: string[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(positions[i * 3]! * 1e4)},${Math.round(positions[i * 3 + 1]! * 1e4)},${Math.round(positions[i * 3 + 2]! * 1e4)}`;
    keys[i] = key;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { sum: [0, 0, 0], seen: new Set() }));
    const nx = normals[i * 3]!, ny = normals[i * 3 + 1]!, nz = normals[i * 3 + 2]!;
    // 同一方向的法线只算一次，免得被三角形个数带偏
    const nk = `${Math.round(nx * 50)},${Math.round(ny * 50)},${Math.round(nz * 50)}`;
    if (g.seen.has(nk)) continue;
    g.seen.add(nk);
    g.sum[0] += nx;
    g.sum[1] += ny;
    g.sum[2] += nz;
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = groups.get(keys[i]!)!.sum;
    const len = Math.hypot(s[0], s[1], s[2]);
    if (len > 1e-6) {
      out[i * 3] = s[0] / len;
      out[i * 3 + 1] = s[1] / len;
      out[i * 3 + 2] = s[2] / len;
    } else {
      out[i * 3] = normals[i * 3]!;
      out[i * 3 + 1] = normals[i * 3 + 1]!;
      out[i * 3 + 2] = normals[i * 3 + 2]!;
    }
  }
  return out;
}

export interface ShapeOptions {
  /** 底部的 AO（顶部为 1），模拟贴地处的遮蔽 */
  baseAo?: number;
}

/** 盒子：底面中心在原点，硬边 */
export function addBox(b: MeshBuilder, sx: number, sy: number, sz: number, color: Rgba, o: ShapeOptions = {}, at: Vec3 = [0, 0, 0]): void {
  const x0 = at[0] - sx / 2, x1 = at[0] + sx / 2;
  const y0 = at[1], y1 = at[1] + sy;
  const z0 = at[2] - sz / 2, z1 = at[2] + sz / 2;
  const lo = o.baseAo ?? 1;
  const side: [number, number, number, number] = [lo, lo, 1, 1];
  b.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color, side); // +Z
  b.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], color, side); // -Z
  b.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], color, side); // +X
  b.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], color, side); // -X
  b.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], color); // +Y
  b.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color, [lo, lo, lo, lo]); // -Y
}

/** 圆柱 / 圆台：底面中心在原点。smooth = false 时侧面是硬边棱柱 */
export function addCylinder(
  b: MeshBuilder,
  radius: number,
  height: number,
  segments: number,
  color: Rgba,
  o: ShapeOptions & { radiusTop?: number; smooth?: boolean } = {},
  at: Vec3 = [0, 0, 0],
): void {
  const rt = o.radiusTop ?? radius;
  const lo = o.baseAo ?? 1;
  const smooth = o.smooth ?? true;
  const slope = (radius - rt) / height;
  const ring = (i: number, r: number, y: number): Vec3 => {
    const a = (i / segments) * Math.PI * 2;
    return [at[0] + Math.sin(a) * r, at[1] + y, at[2] + Math.cos(a) * r];
  };
  const sideNormal = (i: number): Vec3 => {
    const a = (i / segments) * Math.PI * 2;
    const len = Math.hypot(1, slope);
    return [Math.sin(a) / len, slope / len, Math.cos(a) / len];
  };
  for (let i = 0; i < segments; i++) {
    const p0 = ring(i, radius, 0);
    const p1 = ring(i + 1, radius, 0);
    const p2 = ring(i + 1, rt, height);
    const p3 = ring(i, rt, height);
    if (smooth) {
      const i0 = b.vertex(p0, sideNormal(i), color, lo, [i / segments, 0]);
      const i1 = b.vertex(p1, sideNormal(i + 1), color, lo, [(i + 1) / segments, 0]);
      const i2 = b.vertex(p2, sideNormal(i + 1), color, 1, [(i + 1) / segments, 1]);
      const i3 = b.vertex(p3, sideNormal(i), color, 1, [i / segments, 1]);
      b.tri(i0, i1, i2);
      b.tri(i0, i2, i3);
    } else {
      b.quad(p0, p1, p2, p3, color, [lo, lo, 1, 1]);
    }
  }
  // 顶盖和底盖
  const top = b.vertex([at[0], at[1] + height, at[2]], [0, 1, 0], color, 1, [0.5, 0.5]);
  const bottom = b.vertex([at[0], at[1], at[2]], [0, -1, 0], color, lo, [0.5, 0.5]);
  for (let i = 0; i < segments; i++) {
    if (rt > 1e-5) {
      const a = b.vertex(ring(i, rt, height), [0, 1, 0], color);
      const c = b.vertex(ring(i + 1, rt, height), [0, 1, 0], color);
      b.tri(top, a, c);
    }
    const d = b.vertex(ring(i, radius, 0), [0, -1, 0], color, lo);
    const e = b.vertex(ring(i + 1, radius, 0), [0, -1, 0], color, lo);
    b.tri(bottom, e, d);
  }
}

/** 球：平滑法线，球心在 at */
export function addSphere(b: MeshBuilder, radius: number, segU: number, segV: number, color: Rgba, o: ShapeOptions = {}, at: Vec3 = [0, 0, 0]): void {
  const lo = o.baseAo ?? 1;
  const base = b.vertexCount;
  for (let v = 0; v <= segV; v++) {
    const phi = (v / segV) * Math.PI;
    for (let u = 0; u <= segU; u++) {
      const theta = (u / segU) * Math.PI * 2;
      const n: Vec3 = [Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta)];
      const ao = lo + (1 - lo) * Math.min(1, (n[1] + 1) * 0.8);
      b.vertex([at[0] + n[0] * radius, at[1] + n[1] * radius, at[2] + n[2] * radius], n, color, ao, [u / segU, v / segV]);
    }
  }
  const row = segU + 1;
  for (let v = 0; v < segV; v++) {
    for (let u = 0; u < segU; u++) {
      const a = base + v * row + u;
      const c = a + row;
      if (v > 0) b.tri(a, c, a + 1);
      if (v < segV - 1) b.tri(a + 1, c, c + 1);
    }
  }
}

/** 水平面：y = 0，朝上，中心在原点 */
export function planeMesh(name: string, size: number, color: Rgba = [1, 1, 1, 1]): MeshData {
  const b = new MeshBuilder();
  const h = size / 2;
  b.quad([-h, 0, h], [h, 0, h], [h, 0, -h], [-h, 0, -h], color);
  return b.build(name, { outlineNormals: false });
}

export interface TubeRig {
  mesh: MeshData;
  /** 关节个数 */
  jointCount: number;
  /** 相邻关节的间距，米 */
  segment: number;
  /** 逆绑定矩阵，16 × jointCount（关节 j 的静止位置是 (0, j × segment, 0)，无旋转） */
  inverseBind: Float32Array;
}

/**
 * 蒙皮管：沿 +Y 的一根圆管，关节等距排在轴线上，每个顶点按高度在相邻两个关节之间线性分权重。
 * 用来测蒙皮管线：把它当胳膊、蛇、旗杆都行。
 */
export function skinnedTube(o: {
  name?: string;
  radius: number;
  radiusTop?: number;
  length: number;
  joints: number;
  radialSegments: number;
  rings: number;
  color: Rgba;
  colorTop?: Rgba;
}): TubeRig {
  const b = new MeshBuilder();
  const segment = o.length / (o.joints - 1);
  const rt = o.radiusTop ?? o.radius;
  const c1 = o.colorTop ?? o.color;
  const row = o.radialSegments + 1;
  const bind = (y: number): { j: [number, number, number, number]; w: [number, number, number, number] } => {
    const f = Math.min(y / segment, o.joints - 1 - 1e-6);
    const j0 = Math.floor(f);
    const t = f - j0;
    return { j: [j0, j0 + 1, 0, 0], w: [1 - t, t, 0, 0] };
  };
  for (let r = 0; r <= o.rings; r++) {
    const k = r / o.rings;
    const y = k * o.length;
    const radius = o.radius + (rt - o.radius) * k;
    const color: Rgba = [
      o.color[0] + (c1[0] - o.color[0]) * k,
      o.color[1] + (c1[1] - o.color[1]) * k,
      o.color[2] + (c1[2] - o.color[2]) * k,
      1,
    ];
    const s = bind(y);
    for (let u = 0; u <= o.radialSegments; u++) {
      const a = (u / o.radialSegments) * Math.PI * 2;
      const n: Vec3 = [Math.sin(a), 0, Math.cos(a)];
      b.vertex([n[0] * radius, y, n[2] * radius], n, color, 0.55 + 0.45 * Math.min(1, k * 3), [u / o.radialSegments, k]);
      b.skin(s.j, s.w);
    }
  }
  for (let r = 0; r < o.rings; r++) {
    for (let u = 0; u < o.radialSegments; u++) {
      const a = r * row + u;
      const c = a + row;
      b.tri(a, a + 1, c + 1);
      b.tri(a, c + 1, c);
    }
  }
  // 两头封口
  const capColor0 = o.color;
  const bottom = b.vertex([0, 0, 0], [0, -1, 0], capColor0, 0.55);
  b.skin([0, 0, 0, 0], [1, 0, 0, 0]);
  const top = b.vertex([0, o.length, 0], [0, 1, 0], c1);
  b.skin([o.joints - 1, 0, 0, 0], [1, 0, 0, 0]);
  for (let u = 0; u < o.radialSegments; u++) {
    const a0 = (u / o.radialSegments) * Math.PI * 2;
    const a1 = ((u + 1) / o.radialSegments) * Math.PI * 2;
    const d = b.vertex([Math.sin(a0) * o.radius, 0, Math.cos(a0) * o.radius], [0, -1, 0], capColor0, 0.55);
    b.skin([0, 0, 0, 0], [1, 0, 0, 0]);
    const e = b.vertex([Math.sin(a1) * o.radius, 0, Math.cos(a1) * o.radius], [0, -1, 0], capColor0, 0.55);
    b.skin([0, 0, 0, 0], [1, 0, 0, 0]);
    b.tri(bottom, e, d);
    const f = b.vertex([Math.sin(a0) * rt, o.length, Math.cos(a0) * rt], [0, 1, 0], c1);
    b.skin([o.joints - 1, 0, 0, 0], [1, 0, 0, 0]);
    const g = b.vertex([Math.sin(a1) * rt, o.length, Math.cos(a1) * rt], [0, 1, 0], c1);
    b.skin([o.joints - 1, 0, 0, 0], [1, 0, 0, 0]);
    b.tri(top, f, g);
  }
  const inverseBind = new Float32Array(o.joints * 16);
  for (let j = 0; j < o.joints; j++) {
    inverseBind.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -j * segment, 0, 1], j * 16);
  }
  return { mesh: b.build(o.name ?? 'tube'), jointCount: o.joints, segment, inverseBind };
}

/**
 * 给蒙皮管算一帧的关节矩阵：关节 j 相对父关节绕水平轴 (axis[0], 0, axis[1]) 弯 bend(j) 弧度。
 * 结果写进 out（16 × jointCount），已乘逆绑定。返回末端关节的模型空间矩阵（挂兵器用）。
 */
export function bendTube(
  rig: { jointCount: number; segment: number },
  bend: (joint: number) => number,
  axis: [number, number],
  out: Float32Array,
  tip: Float32Array = new Float32Array(16),
): Float32Array {
  const al = Math.hypot(axis[0], axis[1]) || 1;
  const ax = axis[0] / al;
  const az = axis[1] / al;
  // 当前关节的模型空间矩阵（列主序），只有旋转 + 平移
  const m = SCRATCH_A;
  const n = SCRATCH_B;
  m.fill(0);
  m[0] = m[5] = m[10] = m[15] = 1;
  for (let j = 0; j < rig.jointCount; j++) {
    const a = bend(j);
    const c = Math.cos(a);
    const s = Math.sin(a);
    const t = 1 - c;
    // 绕 (ax, 0, az) 的旋转
    const r0 = t * ax * ax + c, r1 = s * az, r2 = t * ax * az;
    const r4 = -s * az, r5 = c, r6 = s * ax;
    const r8 = t * ax * az, r9 = -s * ax, r10 = t * az * az + c;
    // j > 0 时先沿父关节的 Y 平移一段
    const ty = j === 0 ? 0 : rig.segment;
    for (let r = 0; r < 3; r++) {
      const m0 = m[r]!, m1 = m[4 + r]!, m2 = m[8 + r]!;
      n[r] = m0 * r0 + m1 * r1 + m2 * r2;
      n[4 + r] = m0 * r4 + m1 * r5 + m2 * r6;
      n[8 + r] = m0 * r8 + m1 * r9 + m2 * r10;
      n[12 + r] = m1 * ty + m[12 + r]!;
    }
    m.set(n);
    m[3] = m[7] = m[11] = 0;
    m[15] = 1;
    // 乘逆绑定：平移 (0, -j·segment, 0)
    const o = j * 16;
    const y = -j * rig.segment;
    for (let k = 0; k < 12; k++) out[o + k] = m[k]!;
    out[o + 12] = m[4]! * y + m[12]!;
    out[o + 13] = m[5]! * y + m[13]!;
    out[o + 14] = m[6]! * y + m[14]!;
    out[o + 15] = 1;
  }
  for (let k = 0; k < 16; k++) tip[k] = m[k]!;
  return tip;
}

const SCRATCH_A = new Float64Array(16);
const SCRATCH_B = new Float64Array(16);

// ───────────────────────── 蒙皮小人 ─────────────────────────

export interface FigureRig {
  mesh: MeshData;
  /** 关节个数（7：髋、躯干、头、左臂、右臂、左腿、右腿） */
  jointCount: number;
}

/** 小人的姿势：都是绕左右轴的摆角（弧度），正 = 往前（面朝 +Z） */
export interface FigurePose {
  /** 躯干前倾 */
  lean?: number;
  head?: number;
  armL?: number;
  armR?: number;
  legL?: number;
  legR?: number;
}

const FIGURE_PIVOTS: readonly Vec3[] = [
  [0, 0.86, 0],
  [0, 0.86, 0],
  [0, 1.46, 0],
  [0.3, 1.36, 0],
  [-0.3, 1.36, 0],
  [0.11, 0.86, 0],
  [-0.11, 0.86, 0],
];

/**
 * 蒙皮小人：1.75 米高，躯干、头、两臂、两腿各刚性绑一个关节。面朝 +Z。
 * 用来测"像个人"的东西：剪影（胳膊和身子会叠在一起）、残影、角色的遮挡。
 */
export function skinnedFigure(color: Rgba = [1, 1, 1, 1], name = 'figure'): FigureRig {
  const b = new MeshBuilder();
  const bind = (joint: number, build: () => void): void => {
    const from = b.vertexCount;
    build();
    for (let i = from; i < b.vertexCount; i++) b.skin([joint, 0, 0, 0], [1, 0, 0, 0]);
  };
  const dark: Rgba = [color[0] * 0.72, color[1] * 0.72, color[2] * 0.72, color[3]];
  bind(5, () => addCylinder(b, 0.085, 0.86, 10, dark, { radiusTop: 0.11, baseAo: 0.55 }, [0.11, 0, 0]));
  bind(6, () => addCylinder(b, 0.085, 0.86, 10, dark, { radiusTop: 0.11, baseAo: 0.55 }, [-0.11, 0, 0]));
  bind(1, () => addCylinder(b, 0.2, 0.62, 14, color, { radiusTop: 0.25, baseAo: 0.7 }, [0, 0.82, 0]));
  bind(2, () => addSphere(b, 0.16, 14, 10, color, {}, [0, 1.6, 0]));
  bind(3, () => addCylinder(b, 0.06, 0.62, 8, color, { radiusTop: 0.08, baseAo: 0.7 }, [0.3, 0.76, 0]));
  bind(4, () => addCylinder(b, 0.06, 0.62, 8, color, { radiusTop: 0.08, baseAo: 0.7 }, [-0.3, 0.76, 0]));
  return { mesh: b.build(name), jointCount: FIGURE_PIVOTS.length };
}

/** 给蒙皮小人算一帧的关节矩阵（16 × 7，已含逆绑定），写进 out */
export function poseFigure(pose: FigurePose, out: Float32Array): Float32Array {
  // 绕 X 轴、过 pivot 的旋转，再左乘 parent（parent 为 null 时是单位阵）。"往前"是 −a
  const write = (joint: number, angle: number, parent: Float64Array | null): Float64Array => {
    const p = FIGURE_PIVOTS[joint]!;
    const c = Math.cos(-angle);
    const s = Math.sin(-angle);
    const m = new Float64Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, p[1] - (c * p[1] - s * p[2]), p[2] - (s * p[1] + c * p[2]), 1]);
    let r = m;
    if (parent) {
      r = new Float64Array(16);
      for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
          let v = 0;
          for (let k = 0; k < 4; k++) v += parent[k * 4 + row]! * m[col * 4 + k]!;
          r[col * 4 + row] = v;
        }
      }
    }
    out.set(r, joint * 16);
    return r;
  };
  write(0, 0, null);
  const torso = write(1, pose.lean ?? 0, null);
  write(2, pose.head ?? 0, torso);
  write(3, pose.armL ?? 0, torso);
  write(4, pose.armR ?? 0, torso);
  write(5, pose.legL ?? 0, null);
  write(6, pose.legR ?? 0, null);
  return out;
}
