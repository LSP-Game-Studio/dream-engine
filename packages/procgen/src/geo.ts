// 网格构造器：一锅"三角形汤"，每个角带位置、颜色、UV，每个三角形带平滑组和材质号。
// 造型阶段不建索引，合并和变换都只是数组操作；最后由 mesh.ts 的 buildMesh 焊接、算法线、烘 AO。
import {
  type Col,
  type Mat4,
  type V2,
  type V3,
  compose,
  cross,
  mat4Det3,
  mat4RotX,
  mat4RotY,
  mat4RotZ,
  mat4Scale,
  mat4Translate,
  sub,
  xformPoint,
} from './math';

/** 材质号。套件里只有这三种，对应 mesh.ts 里的 KIT_MATERIALS */
export const MAT_TOON = 0; // 不透明、单面、描边
export const MAT_CARD = 1; // 双面薄片（竹叶、布条），不描边
export const MAT_GLOW = 2; // 不受光（火焰、炭火），不描边

export type ColArg = Col | readonly [Col, Col, Col];
export type ColArg4 = Col | readonly [Col, Col, Col, Col];

const isCol = (c: ColArg | ColArg4): c is Col => typeof c[0] === 'number';

export interface FaceOpts {
  /** 平滑组：0 = 硬边平面着色；>0 = 同组同位置的角共用平均法线 */
  sg?: number;
  mat?: number;
}

export class Geo {
  /** 每三角 9 个数 */
  pos: number[] = [];
  /** 每三角 9 个数（线性 RGB） */
  col: number[] = [];
  /** 每三角 6 个数；NaN 表示没给，最后按盒式投影补 */
  uv: number[] = [];
  /** 每三角 1 个平滑组号 */
  sg: number[] = [];
  /** 每三角 1 个材质号 */
  mat: number[] = [];
  private nextSg = 1;

  get triCount(): number {
    return this.sg.length;
  }

  /** 申请一个新的平滑组号 */
  smoothGroup(): number {
    return this.nextSg++;
  }

  /** 逆时针（从外面看）为正面 */
  tri(a: V3, b: V3, c: V3, col: ColArg, opts?: FaceOpts, uvs?: readonly [V2, V2, V2]): this {
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    if (isCol(col)) {
      this.col.push(col[0], col[1], col[2], col[0], col[1], col[2], col[0], col[1], col[2]);
    } else {
      for (const k of col) this.col.push(k[0], k[1], k[2]);
    }
    if (uvs) this.uv.push(uvs[0][0], uvs[0][1], uvs[1][0], uvs[1][1], uvs[2][0], uvs[2][1]);
    else this.uv.push(NaN, NaN, NaN, NaN, NaN, NaN);
    this.sg.push(opts?.sg ?? 0);
    this.mat.push(opts?.mat ?? 0);
    return this;
  }

  /** 四边形 a→b→c→d 逆时针。沿较短的对角线剖分，扭曲的四边形不容易出尖刺 */
  quad(a: V3, b: V3, c: V3, d: V3, col: ColArg4, opts?: FaceOpts, uvs?: readonly [V2, V2, V2, V2]): this {
    const cs: readonly [Col, Col, Col, Col] = isCol(col) ? [col, col, col, col] : col;
    const dAC = (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2 + (a[2] - c[2]) ** 2;
    const dBD = (b[0] - d[0]) ** 2 + (b[1] - d[1]) ** 2 + (b[2] - d[2]) ** 2;
    if (dAC <= dBD + 1e-12) {
      this.tri(a, b, c, [cs[0], cs[1], cs[2]], opts, uvs ? [uvs[0], uvs[1], uvs[2]] : undefined);
      this.tri(a, c, d, [cs[0], cs[2], cs[3]], opts, uvs ? [uvs[0], uvs[2], uvs[3]] : undefined);
    } else {
      this.tri(a, b, d, [cs[0], cs[1], cs[3]], opts, uvs ? [uvs[0], uvs[1], uvs[3]] : undefined);
      this.tri(b, c, d, [cs[1], cs[2], cs[3]], opts, uvs ? [uvs[1], uvs[2], uvs[3]] : undefined);
    }
    return this;
  }

  /** 凸多边形，逆时针，扇形剖分 */
  poly(pts: readonly V3[], col: Col, opts?: FaceOpts): this {
    for (let i = 1; i + 1 < pts.length; i++) this.tri(pts[0]!, pts[i]!, pts[i + 1]!, col, opts);
    return this;
  }

  /** 凸多边形，围绕中心点剖分（端面用，三角形更均匀），中心可另给颜色 */
  polyFan(pts: readonly V3[], center: V3, col: Col, centerCol?: Col, opts?: FaceOpts): this {
    const cc = centerCol ?? col;
    for (let i = 0; i < pts.length; i++) {
      this.tri(center, pts[i]!, pts[(i + 1) % pts.length]!, [cc, col, col], opts);
    }
    return this;
  }

  /** 把另一个 Geo 并进来（可带变换）。平滑组号重新编号，互不串组 */
  add(g: Geo, m?: Mat4): this {
    const src = m ? g.clone().xform(m) : g;
    const sgBase = this.nextSg - 1;
    for (const v of src.pos) this.pos.push(v);
    for (const v of src.col) this.col.push(v);
    for (const v of src.uv) this.uv.push(v);
    for (const v of src.sg) this.sg.push(v === 0 ? 0 : v + sgBase);
    for (const v of src.mat) this.mat.push(v);
    this.nextSg += src.nextSg - 1;
    return this;
  }

  clone(): Geo {
    const g = new Geo();
    g.pos = this.pos.slice();
    g.col = this.col.slice();
    g.uv = this.uv.slice();
    g.sg = this.sg.slice();
    g.mat = this.mat.slice();
    g.nextSg = this.nextSg;
    return g;
  }

  /** 应用仿射变换；镜像时自动翻转绕序 */
  xform(m: Mat4): this {
    const p = this.pos;
    for (let i = 0; i < p.length; i += 3) {
      const q = xformPoint(m, [p[i]!, p[i + 1]!, p[i + 2]!]);
      p[i] = q[0];
      p[i + 1] = q[1];
      p[i + 2] = q[2];
    }
    if (mat4Det3(m) < 0) this.flip();
    return this;
  }

  translate(x: number, y: number, z: number): this {
    return this.xform(mat4Translate(x, y, z));
  }
  rotX(a: number): this {
    return this.xform(mat4RotX(a));
  }
  rotY(a: number): this {
    return this.xform(mat4RotY(a));
  }
  rotZ(a: number): this {
    return this.xform(mat4RotZ(a));
  }
  scale(x: number, y = x, z = x): this {
    return this.xform(mat4Scale(x, y, z));
  }
  /** 先缩放、再绕 Z、X、Y 旋转、最后平移（摆件常用的一步到位） */
  place(t: V3, rotYRad = 0, rotXRad = 0, rotZRad = 0, s = 1): this {
    return this.xform(
      compose(mat4Translate(t[0], t[1], t[2]), mat4RotY(rotYRad), mat4RotX(rotXRad), mat4RotZ(rotZRad), mat4Scale(s, s, s)),
    );
  }

  /** 翻转所有三角形的绕序 */
  flip(): this {
    const swap = (arr: number[], i: number, j: number, n: number): void => {
      for (let k = 0; k < n; k++) {
        const t = arr[i + k]!;
        arr[i + k] = arr[j + k]!;
        arr[j + k] = t;
      }
    };
    for (let t = 0; t < this.triCount; t++) {
      swap(this.pos, t * 9 + 3, t * 9 + 6, 3);
      swap(this.col, t * 9 + 3, t * 9 + 6, 3);
      swap(this.uv, t * 6 + 2, t * 6 + 4, 2);
    }
    return this;
  }

  /** 逐角改位置（弯曲、锥化、噪声位移）。函数必须只依赖位置，重合的角才会一起动 */
  mapPos(fn: (p: V3) => V3): this {
    const p = this.pos;
    for (let i = 0; i < p.length; i += 3) {
      const q = fn([p[i]!, p[i + 1]!, p[i + 2]!]);
      p[i] = q[0];
      p[i + 1] = q[1];
      p[i + 2] = q[2];
    }
    return this;
  }

  /** 逐角改颜色（高度渐变、污渍） */
  mapCol(fn: (c: Col, p: V3) => Col): this {
    const p = this.pos;
    const c = this.col;
    for (let i = 0; i < p.length; i += 3) {
      const q = fn([c[i]!, c[i + 1]!, c[i + 2]!], [p[i]!, p[i + 1]!, p[i + 2]!]);
      c[i] = q[0];
      c[i + 1] = q[1];
      c[i + 2] = q[2];
    }
    return this;
  }

  /** 逐三角改颜色，回调拿到面法线（未归一）和重心。按朝向上色用（石头顶面亮、青苔） */
  mapFaceCol(fn: (c: Col, normal: V3, centroid: V3, corner: V3) => Col): this {
    const p = this.pos;
    const c = this.col;
    for (let t = 0; t < this.triCount; t++) {
      const o = t * 9;
      const a: V3 = [p[o]!, p[o + 1]!, p[o + 2]!];
      const b: V3 = [p[o + 3]!, p[o + 4]!, p[o + 5]!];
      const d: V3 = [p[o + 6]!, p[o + 7]!, p[o + 8]!];
      const n = cross(sub(b, a), sub(d, a));
      const ctr: V3 = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3, (a[2] + b[2] + d[2]) / 3];
      const corners = [a, b, d];
      for (let k = 0; k < 3; k++) {
        const q = fn([c[o + k * 3]!, c[o + k * 3 + 1]!, c[o + k * 3 + 2]!], n, ctr, corners[k]!);
        c[o + k * 3] = q[0];
        c[o + k * 3 + 1] = q[1];
        c[o + k * 3 + 2] = q[2];
      }
    }
    return this;
  }

  /** 把顶点的 x、z 硬夹进一个矩形（收边用：只该用来消掉几厘米的出界） */
  clampXZ(x0: number, x1: number, z0: number, z1: number): this {
    const p = this.pos;
    for (let i = 0; i < p.length; i += 3) {
      p[i] = Math.min(x1, Math.max(x0, p[i]!));
      p[i + 2] = Math.min(z1, Math.max(z0, p[i + 2]!));
    }
    return this;
  }

  /** 把所有三角形改成同一个材质号 */
  setMat(mat: number): this {
    this.mat.fill(mat);
    return this;
  }

  /** 把所有三角形改成硬边（平面着色） */
  setFlat(): this {
    this.sg.fill(0);
    return this;
  }

  /** 包围盒 */
  bounds(): { min: V3; max: V3 } {
    const min: V3 = [Infinity, Infinity, Infinity];
    const max: V3 = [-Infinity, -Infinity, -Infinity];
    const p = this.pos;
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = p[i + k]!;
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
    }
    return { min, max };
  }
}

/** 合并若干 Geo 成一个新的 */
export function merge(...parts: Geo[]): Geo {
  const g = new Geo();
  for (const p of parts) g.add(p);
  return g;
}
