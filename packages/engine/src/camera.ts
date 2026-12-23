// 俯视相机：{目标点, 俯仰, 偏航, 距离, 视场角} → 视图/投影矩阵、地面拾取、世界到屏幕投影。
// 纯数学，不碰 GPU，可在 Node 里测试。
import { mat4 } from 'wgpu-matrix';
import type { Vec3 } from '@dream/format';

export interface Ray {
  origin: Vec3;
  dir: Vec3;
}

export interface ScreenPoint {
  /** 像素坐标，原点在左上，y 向下（和 DOM 一致） */
  x: number;
  y: number;
  /** 沿视线方向到相机的距离（米）；<= 0 表示在相机后面 */
  depth: number;
  /** 在视锥内（可直接用来决定 DOM 标签显隐） */
  visible: boolean;
}

export class TopDownCamera {
  /** 注视点（世界坐标） */
  target: Vec3 = [0, 0, 0];
  /** 俯仰：相机相对水平面的仰角，弧度。90° 为正俯视 */
  pitch = (52 * Math.PI) / 180;
  /** 偏航：绕 Y 轴，弧度。0 时相机在目标的 +Z 一侧，屏幕右 = +X，屏幕下 = +Z */
  yaw = 0;
  /** 侧倾，弧度：正的 = 画面往左歪（相机往右倾）。飞行、挨打时用；缺省 0 */
  roll = 0;
  /** 相机到注视点的距离，米 */
  distance = 24;
  /** 垂直视场角，弧度 */
  fov = (30 * Math.PI) / 180;
  near = 0.5;
  far = 400;
  /** 震屏偏移，单位是屏幕高度的比例（x 向右，y 向上）。由打击感系统每帧写入 */
  shake: [number, number] = [0, 0];

  readonly position = new Float32Array(3);
  readonly view = new Float32Array(16);
  readonly invView = new Float32Array(16);
  readonly proj = new Float32Array(16);
  readonly viewProj = new Float32Array(16);
  readonly invViewProj = new Float32Array(16);
  aspect = 16 / 9;

  /** 按当前参数重算全部矩阵。渲染器每帧会调；自己做拾取前如果改过参数也要调 */
  update(aspect: number = this.aspect): void {
    this.aspect = aspect;
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const t = this.target;
    this.position[0] = t[0] + this.distance * cp * Math.sin(this.yaw);
    this.position[1] = t[1] + this.distance * sp;
    this.position[2] = t[2] + this.distance * cp * Math.cos(this.yaw);
    // 正俯视时 up 不能和视线共线，改用屏幕上方向
    const up: Vec3 = cp < 1e-4 ? [-Math.sin(this.yaw), 0, -Math.cos(this.yaw)] : [0, 1, 0];
    mat4.lookAt(this.position, t, up, this.view);
    if (this.roll !== 0) mat4.multiply(mat4.rotationZ(this.roll), this.view, this.view);
    mat4.inverse(this.view, this.invView);
    mat4.perspective(this.fov, aspect, this.near, this.far, this.proj);
    // 震屏：在裁剪空间平移，不影响深度和透视
    const sx = (this.shake[0] * 2) / aspect;
    const sy = this.shake[1] * 2;
    if (sx !== 0 || sy !== 0) {
      // 左乘平移 T(sx, sy)：clip.xy += s * clip.w
      for (let c = 0; c < 4; c++) {
        const w = this.proj[c * 4 + 3]!;
        this.proj[c * 4] = this.proj[c * 4]! + sx * w;
        this.proj[c * 4 + 1] = this.proj[c * 4 + 1]! + sy * w;
      }
    }
    mat4.multiply(this.proj, this.view, this.viewProj);
    mat4.inverse(this.viewProj, this.invViewProj);
  }

  /**
   * 2D 取景：相机正对着地面（y = planeY）往下看，让平面上以 (x, y) 为中心、高 viewHeight 个世界单位的一块正好铺满画面的高
   * （宽 = 高 × 宽高比）。平面坐标和图片精灵缺省的平面一致：平面 (x, y) = 世界 (x, planeY, −y)，+x 朝屏幕右，+y 朝屏幕上。
   * 平面垂直于视线，所以平面上的东西没有透视、处处等比；离开平面的（朝相机的图、粒子）仍有一点透视，
   * 想要更平就先把 fov 调小再调这个。near / far 取到平面前后各 depth（缺省 = viewHeight）。震屏照常能用
   */
  fit2d(x: number, y: number, viewHeight: number, opts: { planeY?: number; depth?: number } = {}): void {
    const planeY = opts.planeY ?? 0;
    const depth = opts.depth ?? viewHeight;
    this.pitch = Math.PI / 2;
    this.yaw = 0;
    this.target = [x, planeY, -y];
    this.distance = viewHeight / (2 * Math.tan(this.fov / 2));
    this.near = Math.max(this.distance * 0.02, this.distance - depth);
    this.far = this.distance + depth;
  }

  /** 屏幕像素 → fit2d 的平面坐标 (x, y)（+y 朝屏幕上）。相机不朝下时返回 null */
  screenTo2d(px: number, py: number, width: number, height: number, planeY = 0): [number, number] | null {
    const p = this.screenToGround(px, py, width, height, planeY);
    return p === null ? null : [p[0], -p[2]];
  }

  /** fit2d 的平面坐标 → 屏幕像素（左上为原点，y 朝下） */
  toScreen2d(x: number, y: number, width: number, height: number, planeY = 0): ScreenPoint {
    return this.worldToScreen([x, planeY, -y], width, height);
  }

  /** 屏幕像素 → 世界空间射线 */
  screenToRay(px: number, py: number, width: number, height: number): Ray {
    const nx = (px / width) * 2 - 1;
    const ny = 1 - (py / height) * 2;
    const a = unproject(this.invViewProj, nx, ny, 0);
    const b = unproject(this.invViewProj, nx, ny, 1);
    const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    return { origin: a, dir: [d[0] / len, d[1] / len, d[2] / len] };
  }

  /** 屏幕像素 → 水平面 y = groundY 上的点。视线不朝下时返回 null */
  screenToGround(px: number, py: number, width: number, height: number, groundY = 0): Vec3 | null {
    const ray = this.screenToRay(px, py, width, height);
    if (ray.dir[1] > -1e-6) return null;
    const t = (groundY - ray.origin[1]) / ray.dir[1];
    if (t < 0) return null;
    return [ray.origin[0] + ray.dir[0] * t, groundY, ray.origin[2] + ray.dir[2] * t];
  }

  /**
   * 屏幕像素 → 起伏的地面 y = heightAt(x, z) 上的点（客户端设计 §22）：沿视线从高处往下走，碰到地面后二分收紧。
   * top = 地面最高处的上界（从视线降到这个高度的地方开始走）；视线不朝下、走到 far 也没碰到时返回 null
   */
  screenToSurface(px: number, py: number, width: number, height: number, heightAt: (x: number, z: number) => number, top = 40): Vec3 | null {
    const ray = this.screenToRay(px, py, width, height);
    const o = ray.origin;
    const d = ray.dir;
    if (d[1] > -1e-6) return null;
    let t = o[1] > top ? (top - o[1]) / d[1] : 0;
    const step = 0.35;
    const below = (k: number): boolean => o[1] + d[1] * k <= heightAt(o[0] + d[0] * k, o[2] + d[2] * k);
    if (below(t)) return [o[0] + d[0] * t, heightAt(o[0] + d[0] * t, o[2] + d[2] * t), o[2] + d[2] * t];
    let hit = -1;
    for (let k = t + step; k <= this.far; k += step) {
      if (below(k)) {
        hit = k;
        break;
      }
      t = k;
    }
    if (hit < 0) return null;
    let lo = t;
    let hi = hit;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (below(mid)) hi = mid;
      else lo = mid;
    }
    const x = o[0] + d[0] * hi;
    const z = o[2] + d[2] * hi;
    return [x, heightAt(x, z), z];
  }

  /** 世界坐标 → 屏幕像素（给 DOM 标签定位用） */
  worldToScreen(p: Vec3, width: number, height: number): ScreenPoint {
    const m = this.viewProj;
    const x = m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!;
    const y = m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!;
    const z = m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!;
    const w = m[3]! * p[0] + m[7]! * p[1] + m[11]! * p[2] + m[15]!;
    if (w <= 1e-6) return { x: 0, y: 0, depth: w, visible: false };
    const nx = x / w;
    const ny = y / w;
    const nz = z / w;
    return {
      x: (nx * 0.5 + 0.5) * width,
      y: (0.5 - ny * 0.5) * height,
      depth: w,
      visible: nx >= -1 && nx <= 1 && ny >= -1 && ny <= 1 && nz >= 0 && nz <= 1,
    };
  }

  /** 一个屏幕像素在给定距离处对应多少米（估算角色屏占比用） */
  metersPerPixel(depth: number, height: number): number {
    return (2 * depth * Math.tan(this.fov / 2)) / height;
  }
}

function unproject(inv: Float32Array, nx: number, ny: number, nz: number): Vec3 {
  const x = inv[0]! * nx + inv[4]! * ny + inv[8]! * nz + inv[12]!;
  const y = inv[1]! * nx + inv[5]! * ny + inv[9]! * nz + inv[13]!;
  const z = inv[2]! * nx + inv[6]! * ny + inv[10]! * nz + inv[14]!;
  const w = inv[3]! * nx + inv[7]! * ny + inv[11]! * nz + inv[15]!;
  return [x / w, y / w, z / w];
}
