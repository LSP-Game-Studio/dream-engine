// 点光投影：挑出来的几盏点光（lights.ts 的 selectShadows）各画六张深度图（上下左右前后），着色器按方向取——
// 俯视下火盆把人影拉长在地上就靠它。静态和会动的东西一起每帧重画。缺省 0 盏：不建贴图、不多画一遍，画面和没有时逐像素相同。
//
// 贴图是一个二维数组：第 盏 × 6 + 面 层。每一面的视野比 90° 宽两三个纹素（guard），所以在面的交界处取样也落在图里，没有缝。
// 六个面都是右手系（不镜像）：和主光的阴影共用同一批管线。这里的取景是纯数学，可在 Node 里测试；GPU 资源在 PointShadowGpu。
import type { Vec3 } from '@dream/format';
import { FRAME_FLOATS, POINT_SHADOW_MAX } from './shaders';
import { SHADOW_FORMAT } from './settings';

export { POINT_SHADOW_MAX };
export const POINT_SHADOW_FACES = 6;

/** 六个面：朝哪（forward）、右、上。右 = 前 × 上。次序和着色器里的 pointFace 一致：+x −x +y −y +z −z */
export const POINT_FACES: readonly { f: Vec3; r: Vec3; u: Vec3 }[] = [
  { f: [1, 0, 0], r: [0, 0, 1], u: [0, 1, 0] },
  { f: [-1, 0, 0], r: [0, 0, -1], u: [0, 1, 0] },
  { f: [0, 1, 0], r: [1, 0, 0], u: [0, 0, 1] },
  { f: [0, -1, 0], r: [-1, 0, 0], u: [0, 0, 1] },
  { f: [0, 0, 1], r: [-1, 0, 0], u: [0, 1, 0] },
  { f: [0, 0, -1], r: [1, 0, 0], u: [0, 1, 0] },
];

/** 半视野的正切：1 = 正好 90°，多出两三个纹素 */
export const pointGuard = (resolution: number): number => 1 + 5 / resolution;

/** 深度 = a + b / 到灯那一面的距离（0 在 near，1 在 far） */
export function pointDepth(near: number, far: number): [number, number] {
  return [far / (far - near), (-far * near) / (far - near)];
}

/** 第 face 面的 viewProj（列主序） */
export function pointFaceMatrix(out: Float32Array, at: Vec3, face: number, near: number, far: number, guard: number): Float32Array {
  const { f, r, u } = POINT_FACES[face]!;
  const [a, b] = pointDepth(near, far);
  const dot = (v: Vec3): number => v[0] * at[0] + v[1] * at[1] + v[2] * at[2];
  for (let i = 0; i < 3; i++) {
    out[i * 4] = r[i]! / guard;
    out[i * 4 + 1] = u[i]! / guard;
    out[i * 4 + 2] = f[i]! * a;
    out[i * 4 + 3] = f[i]!;
  }
  out[12] = -dot(r) / guard;
  out[13] = -dot(u) / guard;
  out[14] = -dot(f) * a + b;
  out[15] = -dot(f);
  return out;
}

export class PointShadowGpu {
  /** 主遍取样用的整个数组。没开时是 1 × 1 的一层 */
  view: GPUTextureView;
  layers: GPUTextureView[] = [];
  readonly frames: GPUBuffer[] = [];
  readonly groups: GPUBindGroup[] = [];
  private texture: GPUTexture;
  private resolution = 0;

  constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
  ) {
    this.texture = this.create(1, 1);
    this.view = this.texture.createView({ dimension: '2d-array' });
  }

  private create(size: number, layers: number): GPUTexture {
    return this.device.createTexture({ label: 'point-shadow', size: [size, size, layers], format: SHADOW_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  }

  /** count 盏、边长 resolution 要的贴图和帧 uniform。贴图换了返回 true（帧绑定组要重建） */
  ensure(count: number, resolution: number): boolean {
    while (this.frames.length < count * POINT_SHADOW_FACES) {
      const buffer = this.device.createBuffer({ label: 'point-shadow-frame', size: FRAME_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.frames.push(buffer);
      this.groups.push(this.device.createBindGroup({ label: 'point-shadow-frame', layout: this.layout, entries: [{ binding: 0, resource: { buffer } }] }));
    }
    if (this.layers.length === count * POINT_SHADOW_FACES && this.resolution === resolution) return false;
    this.texture.destroy();
    this.texture = this.create(resolution, count * POINT_SHADOW_FACES);
    this.resolution = resolution;
    this.view = this.texture.createView({ dimension: '2d-array' });
    this.layers = Array.from({ length: count * POINT_SHADOW_FACES }, (_, i) => this.texture.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }));
    return true;
  }
}
