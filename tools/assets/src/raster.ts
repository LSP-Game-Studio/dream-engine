// 软件光栅化器：管线自检用，不依赖浏览器和 GPU，直接吃 ModelData。
// 功能刻意做小：深度缓冲、透视校正插值、贴图（双线性）、镂空、两段式卡通明暗、
// 外壳法描边（沿 outlineNormals 外扩的背面，正好用来检查这份法线有没有裂缝）、线框叠加、骨架连线叠加。
// 画面以 ss 倍超采样渲染后做盒式降采样。
import type { MaterialData, MeshData, ModelData, Vec3 } from '@dream/format';
import sharp, { type OverlayOptions } from 'sharp';
import { decodeTextureRgba } from './textures';

export interface DecodedTexture {
  width: number;
  height: number;
  /** RGBA8，sRGB */
  data: Uint8Array;
}

export interface Camera {
  /** 水平环绕角，度。0 = 相机在 +Z 一侧朝 −Z 看（正对面朝 +Z 的角色的脸）；90 = 相机在 +X 一侧 */
  yaw: number;
  /** 俯角，度。正数 = 从上往下看 */
  pitch: number;
  target: Vec3;
  /** 正交：视野半高（米）。透视：不用 */
  halfHeight?: number;
  /** 透视：垂直视场角（度）与距离 */
  fov?: number;
  distance?: number;
}

export interface OverlayLine {
  a: Vec3;
  b: Vec3;
  color: [number, number, number];
  /** 端点画圆点的半径（像素，0 不画） */
  dot?: number;
}

export interface DrawOptions {
  /** 不打光，直接出贴图色 */
  unlit?: boolean;
  /** 外壳描边宽度（米），0 或缺省不画 */
  outline?: number;
  /** 叠加线框 */
  wire?: boolean;
  /** 忽略贴图，用法线着色看形体 */
  clay?: boolean;
  overlay?: OverlayLine[];
}

export interface DrawMesh {
  mesh: MeshData;
  /** 覆盖 mesh.positions / normals（蒙皮后的姿势） */
  positions?: Float32Array;
  normals?: Float32Array;
  materials: MaterialData[];
  textures: DecodedTexture[];
}

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
const LINEAR_TO_SRGB = new Uint8Array(4097);
for (let i = 0; i <= 4096; i++) {
  const c = i / 4096;
  LINEAR_TO_SRGB[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
}
const toSrgb = (v: number): number => LINEAR_TO_SRGB[Math.max(0, Math.min(4096, Math.round(v * 4096)))]!;

export async function decodeModelTextures(model: ModelData): Promise<DecodedTexture[]> {
  return Promise.all(model.textures.map((t) => decodeTextureRgba(t.bytes)));
}

/** 一块渲染目标（已含超采样） */
export class Surface {
  readonly w: number;
  readonly h: number;
  readonly color: Float32Array; // 线性 RGB
  readonly depth: Float32Array;
  constructor(
    readonly width: number,
    readonly height: number,
    readonly ss = 2,
    background: [number, number, number] = [0.56, 0.6, 0.57],
  ) {
    this.w = width * ss;
    this.h = height * ss;
    this.color = new Float32Array(this.w * this.h * 3);
    this.depth = new Float32Array(this.w * this.h).fill(Infinity);
    const bg = background.map((c) => SRGB_TO_LINEAR[Math.round(c * 255)]!);
    for (let i = 0; i < this.w * this.h; i++) {
      this.color[i * 3] = bg[0]!;
      this.color[i * 3 + 1] = bg[1]!;
      this.color[i * 3 + 2] = bg[2]!;
    }
  }

  /** 降采样后的覆盖图：该像素内有任何子采样画到了东西就是 1 */
  coverage(): Uint8Array {
    const out = new Uint8Array(this.width * this.height);
    const { ss, w } = this;
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        let hit = 0;
        for (let dy = 0; dy < ss && !hit; dy++) for (let dx = 0; dx < ss; dx++) if (this.depth[(y * ss + dy) * w + x * ss + dx]! < Infinity) { hit = 1; break; }
        out[y * this.width + x] = hit;
      }
    }
    return out;
  }

  /** 降采样成 RGB8 */
  resolve(): Uint8Array {
    const out = new Uint8Array(this.width * this.height * 3);
    const { ss, w } = this;
    const k = 1 / (ss * ss);
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        let r = 0, g = 0, b = 0;
        for (let dy = 0; dy < ss; dy++) {
          for (let dx = 0; dx < ss; dx++) {
            const i = ((y * ss + dy) * w + x * ss + dx) * 3;
            r += this.color[i]!;
            g += this.color[i + 1]!;
            b += this.color[i + 2]!;
          }
        }
        const o = (y * this.width + x) * 3;
        out[o] = toSrgb(r * k);
        out[o + 1] = toSrgb(g * k);
        out[o + 2] = toSrgb(b * k);
      }
    }
    return out;
  }
}

interface Projector {
  /** 世界 → [屏幕 x, 屏幕 y, 深度(越大越远), 1/w] */
  project(x: number, y: number, z: number, out: Float64Array, o: number): void;
  /** 相机前向（世界空间） */
  forward: Vec3;
  /** 每米对应多少像素（透视时按 target 处算） */
  pixelsPerMeter: number;
}

function makeProjector(cam: Camera, w: number, h: number): Projector {
  const yaw = (cam.yaw * Math.PI) / 180, pitch = (cam.pitch * Math.PI) / 180;
  // 相机相对 target 的方向
  const dir: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const fwd: Vec3 = [-dir[0], -dir[1], -dir[2]];
  // right = fwd × up
  let rx = fwd[1] * 0 - fwd[2] * 1, ry = fwd[2] * 0 - fwd[0] * 0, rz = fwd[0] * 1 - fwd[1] * 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  const ux = ry * fwd[2] - rz * fwd[1], uy = rz * fwd[0] - rx * fwd[2], uz = rx * fwd[1] - ry * fwd[0];
  const ortho = cam.halfHeight !== undefined;
  const dist = ortho ? 100 : (cam.distance ?? 5);
  const ex = cam.target[0] + dir[0] * dist, ey = cam.target[1] + dir[1] * dist, ez = cam.target[2] + dir[2] * dist;
  const f = ortho ? 0 : 1 / Math.tan((((cam.fov ?? 30) * Math.PI) / 180) / 2);
  const ppm = ortho ? h / 2 / cam.halfHeight! : (f * h) / 2 / dist;
  return {
    forward: fwd,
    pixelsPerMeter: ppm,
    project(x, y, z, out, o) {
      const px = x - ex, py = y - ey, pz = z - ez;
      const cx = px * rx + py * ry + pz * rz;
      const cy = px * ux + py * uy + pz * uz;
      const cz = px * fwd[0] + py * fwd[1] + pz * fwd[2]; // 沿视线的距离
      if (ortho) {
        out[o] = w / 2 + cx * ppm;
        out[o + 1] = h / 2 - cy * ppm;
        out[o + 2] = cz;
        out[o + 3] = 1;
      } else {
        const iw = cz > 1e-4 ? 1 / cz : 0;
        out[o] = w / 2 + cx * f * iw * (h / 2);
        out[o + 1] = h / 2 - cy * f * iw * (h / 2);
        out[o + 2] = cz;
        out[o + 3] = iw;
      }
    },
  };
}

const LIGHT: Vec3 = (() => {
  const l = Math.hypot(0.45, 0.8, 0.55);
  return [0.45 / l, 0.8 / l, 0.55 / l];
})();

/** 把一个网格画到 surface 上 */
export function drawMesh(surface: Surface, cam: Camera, item: DrawMesh, opts: DrawOptions = {}): void {
  const { w, h, color, depth } = surface;
  const proj = makeProjector(cam, w, h);
  const mesh = item.mesh;
  const pos = item.positions ?? mesh.positions;
  const nor = item.normals ?? mesh.normals;
  const uvs = mesh.uvs;
  const vcol = mesh.colors;
  const n = pos.length / 3;
  const scr = new Float64Array(n * 4);

  const passes: ('fill' | 'outline')[] = opts.outline && opts.outline > 0 ? ['outline', 'fill'] : ['fill'];
  for (const pass of passes) {
    if (pass === 'outline') {
      const on = mesh.outlineNormals ?? nor;
      const width = opts.outline!;
      // 外壳：只有刚性 / 静止姿势时 outlineNormals 与位置同一空间；摆了姿势就退回蒙皮后的着色法线
      const useNormals = item.positions && item.positions !== mesh.positions ? nor : on;
      for (let i = 0; i < n; i++) {
        proj.project(pos[i * 3]! + useNormals[i * 3]! * width, pos[i * 3 + 1]! + useNormals[i * 3 + 1]! * width, pos[i * 3 + 2]! + useNormals[i * 3 + 2]! * width, scr, i * 4);
      }
    } else {
      for (let i = 0; i < n; i++) proj.project(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!, scr, i * 4);
    }

    for (const sub of mesh.submeshes) {
      const mat = item.materials[sub.material];
      if (pass === 'outline' && mat && !mat.outline) continue;
      const tex = !opts.clay && mat?.texture !== undefined ? item.textures[mat.texture] : undefined;
      const base = mat?.baseColor ?? [1, 1, 1, 1];
      const cutoff = mat?.alphaMode === 'mask' ? (mat.alphaCutoff ?? 0.5) : -1;
      const doubleSided = mat?.doubleSided ?? false;
      const unlit = opts.unlit || mat?.unlit === true;
      for (let f = sub.start; f + 2 < sub.start + sub.count; f += 3) {
        const i0 = mesh.indices[f]!, i1 = mesh.indices[f + 1]!, i2 = mesh.indices[f + 2]!;
        const x0 = scr[i0 * 4]!, y0 = scr[i0 * 4 + 1]!, w0 = scr[i0 * 4 + 3]!;
        const x1 = scr[i1 * 4]!, y1 = scr[i1 * 4 + 1]!, w1 = scr[i1 * 4 + 3]!;
        const x2 = scr[i2 * 4]!, y2 = scr[i2 * 4 + 1]!, w2 = scr[i2 * 4 + 3]!;
        if (w0 <= 0 || w1 <= 0 || w2 <= 0) continue; // 相机后面：自检用的镜头不会贴这么近，直接丢
        // 屏幕空间有向面积（y 向下，所以逆时针的正面面积为负）
        const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
        if (area === 0) continue;
        const front = area < 0;
        if (pass === 'outline') {
          if (front) continue; // 外壳只画背面
        } else if (!front && !doubleSided) continue;
        const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)));
        if (minX > maxX || minY > maxY) continue;
        const z0 = scr[i0 * 4 + 2]!, z1 = scr[i1 * 4 + 2]!, z2 = scr[i2 * 4 + 2]!;
        const inv = 1 / area;
        // 线框：像素到三条边的距离 = 重心坐标 × 对应的高
        const hgt0 = Math.abs(area) / (Math.hypot(x2 - x1, y2 - y1) || 1);
        const hgt1 = Math.abs(area) / (Math.hypot(x0 - x2, y0 - y2) || 1);
        const hgt2 = Math.abs(area) / (Math.hypot(x1 - x0, y1 - y0) || 1);
        const flip = front ? 1 : -1;
        for (let py = minY; py <= maxY; py++) {
          const sy = py + 0.5;
          for (let px = minX; px <= maxX; px++) {
            const sx = px + 0.5;
            const b0 = ((x1 - sx) * (y2 - sy) - (x2 - sx) * (y1 - sy)) * inv;
            const b1 = ((x2 - sx) * (y0 - sy) - (x0 - sx) * (y2 - sy)) * inv;
            const b2 = 1 - b0 - b1;
            if (b0 < 0 || b1 < 0 || b2 < 0) continue;
            // 透视校正
            const pw = b0 * w0 + b1 * w1 + b2 * w2;
            const c0 = (b0 * w0) / pw, c1 = (b1 * w1) / pw, c2 = (b2 * w2) / pw;
            const z = c0 * z0 + c1 * z1 + c2 * z2;
            const di = py * w + px;
            if (z >= depth[di]!) continue;
            if (pass === 'outline') {
              // 镂空材质的外壳也要按贴图 alpha 裁掉，否则毛领、发片这类面片会描出一圈黑块
              if (cutoff >= 0 && tex && uvs) {
                const u = c0 * uvs[i0 * 2]! + c1 * uvs[i1 * 2]! + c2 * uvs[i2 * 2]!;
                const v = c0 * uvs[i0 * 2 + 1]! + c1 * uvs[i1 * 2 + 1]! + c2 * uvs[i2 * 2 + 1]!;
                const tx = Math.min(tex.width - 1, Math.floor((u - Math.floor(u)) * tex.width)), ty = Math.min(tex.height - 1, Math.floor((v - Math.floor(v)) * tex.height));
                if ((tex.data[(ty * tex.width + tx) * 4 + 3]! / 255) * base[3] < cutoff) continue;
              }
              depth[di] = z;
              color[di * 3] = 0.012;
              color[di * 3 + 1] = 0.012;
              color[di * 3 + 2] = 0.014;
              continue;
            }
            let r = base[0], g = base[1], b = base[2], a = base[3];
            if (tex && uvs) {
              const u = c0 * uvs[i0 * 2]! + c1 * uvs[i1 * 2]! + c2 * uvs[i2 * 2]!;
              const v = c0 * uvs[i0 * 2 + 1]! + c1 * uvs[i1 * 2 + 1]! + c2 * uvs[i2 * 2 + 1]!;
              // 双线性，重复寻址
              const fx = (u - Math.floor(u)) * tex.width - 0.5, fy = (v - Math.floor(v)) * tex.height - 0.5;
              const tx0 = Math.floor(fx), ty0 = Math.floor(fy);
              const ax = fx - tx0, ay = fy - ty0;
              const xa = ((tx0 % tex.width) + tex.width) % tex.width, xb = (xa + 1) % tex.width;
              const ya = ((ty0 % tex.height) + tex.height) % tex.height, yb = (ya + 1) % tex.height;
              const d = tex.data;
              const p00 = (ya * tex.width + xa) * 4, p10 = (ya * tex.width + xb) * 4, p01 = (yb * tex.width + xa) * 4, p11 = (yb * tex.width + xb) * 4;
              const k00 = (1 - ax) * (1 - ay), k10 = ax * (1 - ay), k01 = (1 - ax) * ay, k11 = ax * ay;
              r *= SRGB_TO_LINEAR[d[p00]!]! * k00 + SRGB_TO_LINEAR[d[p10]!]! * k10 + SRGB_TO_LINEAR[d[p01]!]! * k01 + SRGB_TO_LINEAR[d[p11]!]! * k11;
              g *= SRGB_TO_LINEAR[d[p00 + 1]!]! * k00 + SRGB_TO_LINEAR[d[p10 + 1]!]! * k10 + SRGB_TO_LINEAR[d[p01 + 1]!]! * k01 + SRGB_TO_LINEAR[d[p11 + 1]!]! * k11;
              b *= SRGB_TO_LINEAR[d[p00 + 2]!]! * k00 + SRGB_TO_LINEAR[d[p10 + 2]!]! * k10 + SRGB_TO_LINEAR[d[p01 + 2]!]! * k01 + SRGB_TO_LINEAR[d[p11 + 2]!]! * k11;
              a *= (d[p00 + 3]! * k00 + d[p10 + 3]! * k10 + d[p01 + 3]! * k01 + d[p11 + 3]! * k11) / 255;
            }
            if (cutoff >= 0 && a < cutoff) continue;
            if (vcol && !opts.clay) {
              r *= c0 * vcol[i0 * 4]! + c1 * vcol[i1 * 4]! + c2 * vcol[i2 * 4]!;
              g *= c0 * vcol[i0 * 4 + 1]! + c1 * vcol[i1 * 4 + 1]! + c2 * vcol[i2 * 4 + 1]!;
              b *= c0 * vcol[i0 * 4 + 2]! + c1 * vcol[i1 * 4 + 2]! + c2 * vcol[i2 * 4 + 2]!;
            }
            if (opts.clay) {
              r = 0.62; g = 0.6; b = 0.56;
            }
            if (!unlit) {
              let nx = c0 * nor[i0 * 3]! + c1 * nor[i1 * 3]! + c2 * nor[i2 * 3]!;
              let ny = c0 * nor[i0 * 3 + 1]! + c1 * nor[i1 * 3 + 1]! + c2 * nor[i2 * 3 + 1]!;
              let nz = c0 * nor[i0 * 3 + 2]! + c1 * nor[i1 * 3 + 2]! + c2 * nor[i2 * 3 + 2]!;
              const nl = Math.hypot(nx, ny, nz) || 1;
              nx = (nx / nl) * flip; ny = (ny / nl) * flip; nz = (nz / nl) * flip;
              const ndl = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
              // 两段卡通明暗（带一点软过渡）+ 少量天光
              const band = opts.clay ? Math.max(0, ndl) : Math.max(0, Math.min(1, (ndl + 0.05) / 0.12));
              const lit = (opts.clay ? 0.25 : 0.52) + (opts.clay ? 0.75 : 0.48) * band + 0.06 * ny;
              r *= lit; g *= lit; b *= lit;
            }
            if (opts.wire) {
              const dEdge = Math.min(b0 * hgt0, b1 * hgt1, b2 * hgt2);
              if (dEdge < 0.9) {
                const k = 0.35 + 0.65 * (dEdge / 0.9);
                r *= k; g *= k; b *= k;
              }
            }
            depth[di] = z;
            color[di * 3] = r;
            color[di * 3 + 1] = g;
            color[di * 3 + 2] = b;
          }
        }
      }
    }
  }

  if (opts.overlay) {
    const p = new Float64Array(8);
    for (const line of opts.overlay) {
      proj.project(line.a[0], line.a[1], line.a[2], p, 0);
      proj.project(line.b[0], line.b[1], line.b[2], p, 4);
      const c = line.color.map((v) => SRGB_TO_LINEAR[Math.round(v * 255)]!);
      const put = (x: number, y: number): void => {
        const xi = Math.round(x), yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= w || yi >= h) return;
        const o = (yi * w + xi) * 3;
        color[o] = c[0]!; color[o + 1] = c[1]!; color[o + 2] = c[2]!;
      };
      const steps = Math.max(1, Math.ceil(Math.hypot(p[4]! - p[0]!, p[5]! - p[1]!)));
      const half = Math.max(1, surface.ss - 1);
      for (let s = 0; s <= steps; s++) {
        const x = p[0]! + ((p[4]! - p[0]!) * s) / steps, y = p[1]! + ((p[5]! - p[1]!) * s) / steps;
        for (let dy = -half; dy <= half; dy++) for (let dx = -half; dx <= half; dx++) put(x + dx, y + dy);
      }
      const rad = (line.dot ?? 0) * surface.ss;
      if (rad > 0) {
        for (const o of [0, 4]) {
          for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) if (dx * dx + dy * dy <= rad * rad) put(p[o]! + dx, p[o + 1]! + dy);
        }
      }
    }
  }
}

/** 让包围盒完整落在画面里的相机 */
export function fitCamera(bounds: { min: Vec3; max: Vec3 }, yaw: number, pitch: number, aspect: number, opts: { ortho?: boolean; fov?: number; margin?: number } = {}): Camera {
  const { min, max } = bounds;
  const target: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const margin = opts.margin ?? 1.12;
  const sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
  const horizontal = Math.hypot(sx, sz);
  const p = (Math.abs(pitch) * Math.PI) / 180;
  // 俯视时水平方向的尺寸也会投到画面竖直方向上
  const needH = (sy * Math.cos(p) + horizontal * Math.sin(p)) / 2;
  const needW = horizontal / 2;
  const half = Math.max(needH, needW / aspect) * margin;
  if (opts.ortho) return { yaw, pitch, target, halfHeight: half };
  const fov = opts.fov ?? 30;
  const distance = half / Math.tan((fov * Math.PI) / 360) + horizontal / 2;
  return { yaw, pitch, target, fov, distance };
}

export interface SheetCell {
  /** RGB8 */
  rgb: Uint8Array;
  label?: string;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
}

/** 把若干同尺寸的格子拼成一张接触表并写 PNG */
export async function writeSheet(file: string, cells: SheetCell[], cellW: number, cellH: number, columns: number, footer?: string): Promise<void> {
  const rows = Math.ceil(cells.length / columns);
  const footerH = footer ? 26 : 0;
  const W = cellW * columns, H = cellH * rows + footerH;
  const composites: OverlayOptions[] = [];
  const labels: string[] = [];
  cells.forEach((cell, i) => {
    const x = (i % columns) * cellW, y = Math.floor(i / columns) * cellH;
    composites.push({ input: Buffer.from(cell.rgb.buffer, cell.rgb.byteOffset, cell.rgb.byteLength), raw: { width: cellW, height: cellH, channels: 3 }, left: x, top: y });
    if (cell.label) {
      // 汉字按两个字符宽算
      const units = [...cell.label].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 1.8 : 1), 0);
      const tw = Math.min(cellW - 8, units * 8.2 + 12);
      labels.push(`<rect x="${x + 4}" y="${y + 4}" width="${tw}" height="20" fill="rgba(0,0,0,0.6)"/><text x="${x + 10}" y="${y + 19}" font-family="Consolas, 'Microsoft YaHei', monospace" font-size="14" fill="#fff">${escapeXml(cell.label)}</text>`);
    }
  });
  if (footer) labels.push(`<text x="8" y="${H - 8}" font-family="Consolas, 'Microsoft YaHei', monospace" font-size="14" fill="#fff">${escapeXml(footer)}</text>`);
  composites.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${labels.join('')}</svg>`), left: 0, top: 0 });
  await sharp({ create: { width: W, height: H, channels: 3, background: { r: 32, g: 34, b: 38 } } }).composite(composites).png().toFile(file);
}
