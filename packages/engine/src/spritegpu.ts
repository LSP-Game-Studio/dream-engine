// 图片精灵（sprites.ts）的 GPU 一侧：图集贴图、绑定组、实例缓冲。
// 每帧 sync()：这一帧一个精灵都没有就什么都不做（不建贴图、不传）；有就把图集画布变了的那几块传上去
// （图集加大过就重建贴图、整张重传），把实例数组传上去，返回要画几个。画由渲染器在合成遍里画。
import type { Layouts } from './pipelines';
import { SPRITE_INSTANCE_FLOATS } from './shaders';
import type { SpriteRect, SpriteSystem } from './sprites';
import type { WarmCounter } from './stats';

export class SpriteGpu {
  buffer: GPUBuffer | null = null;
  private capacity = 64;
  private texture: GPUTexture | null = null;
  group: GPUBindGroup | null = null;
  private version = -1;
  /** copyExternalImageToTexture 用不了（老的实现）：退回读像素、writeTexture */
  private copyBroken = false;
  private readonly sampler: GPUSampler;

  constructor(
    private readonly device: GPUDevice,
    private readonly layouts: Layouts,
    private readonly warm: WarmCounter,
    private readonly sprites: SpriteSystem,
  ) {
    this.sampler = device.createSampler({ label: 'sprite', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  }

  /** 同步图集和实例，返回这一帧画几个 */
  sync(): number {
    const sys = this.sprites;
    const built = sys.build();
    if (built.count === 0) return 0;
    const device = this.device;
    let full = sys.damageFull;
    if (this.texture === null || this.version !== sys.version) {
      this.version = sys.version;
      this.texture?.destroy();
      this.texture = device.createTexture({
        label: 'sprite-atlas',
        size: [sys.size, sys.size],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.group = device.createBindGroup({
        label: 'sprites',
        layout: this.layouts.spriteTex,
        entries: [
          { binding: 0, resource: this.texture.createView() },
          { binding: 1, resource: this.sampler },
        ],
      });
      // 新贴图是空的：已经在画布上的全部重传
      full = true;
    }
    const source = sys.canvas;
    if (source !== null && (full || sys.damage.length > 0)) {
      if (full) this.upload(source, { x0: 0, y0: 0, x1: sys.size, y1: Math.min(sys.size, sys.used) });
      else for (const r of sys.damage) this.upload(source, r);
    }
    sys.damage.length = 0;
    sys.damageFull = false;
    if (built.count > this.capacity || this.buffer === null) {
      while (built.count > this.capacity) this.capacity *= 2;
      this.buffer?.destroy();
      this.buffer = device.createBuffer({ label: 'sprites', size: this.capacity * SPRITE_INSTANCE_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    }
    device.queue.writeBuffer(this.buffer, 0, built.data as Float32Array<ArrayBuffer>, 0, built.count * SPRITE_INSTANCE_FLOATS);
    return built.count;
  }

  /** 图集画布的一块传上去。画布是显示空间、未预乘的，传的时候预乘 */
  private upload(source: OffscreenCanvas | HTMLCanvasElement, r: SpriteRect): void {
    const size = this.sprites.size;
    const x0 = Math.max(0, Math.floor(r.x0));
    const y0 = Math.max(0, Math.floor(r.y0));
    const w = Math.min(size, Math.ceil(r.x1)) - x0;
    const h = Math.min(size, Math.ceil(r.y1)) - y0;
    if (w <= 0 || h <= 0 || this.texture === null) return;
    this.warm.noteUpload('sprite-atlas', w * h * 4);
    if (!this.copyBroken) {
      try {
        this.device.queue.copyExternalImageToTexture({ source, origin: { x: x0, y: y0 } }, { texture: this.texture, origin: { x: x0, y: y0 }, premultipliedAlpha: true }, { width: w, height: h });
        return;
      } catch (e) {
        this.copyBroken = true;
        console.warn(`[engine] 精灵图集传不上去（copyExternalImageToTexture）：${e instanceof Error ? e.message : String(e)}，改读像素`);
      }
    }
    const g = (source as OffscreenCanvas).getContext('2d') as OffscreenCanvasRenderingContext2D | null;
    if (g === null) return;
    const px = g.getImageData(x0, y0, w, h).data;
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3]! / 255;
      px[i] = Math.round(px[i]! * a);
      px[i + 1] = Math.round(px[i + 1]! * a);
      px[i + 2] = Math.round(px[i + 2]! * a);
    }
    this.device.queue.writeTexture({ texture: this.texture, origin: [x0, y0] }, px as Uint8ClampedArray<ArrayBuffer>, { bytesPerRow: w * 4 }, [w, h]);
  }
}
