// 最终遍叠层的 GPU 一侧：贴图标签（labels.ts）、屏幕形状（shapes.ts）、界面层（ui.ts）的图集贴图、实例缓冲和绑定组。
// 每帧按各系统这一帧的改动同步（只传变了的那一块），返回要画几个实例；画由渲染器在最终遍里画。
import type { GpuContext } from './gpu';
import type { LabelSystem } from './labels';
import type { Layouts } from './pipelines';
import { LABEL_INSTANCE_FLOATS, SHAPE_INSTANCE_FLOATS, UI_INSTANCE_FLOATS, UI_UNIFORM_FLOATS } from './shaders';
import type { ShapeSystem } from './shapes';
import type { WarmCounter } from './stats';
import type { UiLayer } from './ui';

export class OverlayGpu {
  labelBuffer: GPUBuffer | null = null;
  private labelCapacity = 64;
  private labelTexture: GPUTexture | null = null;
  labelGroup: GPUBindGroup | null = null;
  private labelVersion = -1;
  /** copyExternalImageToTexture 用不了（老的实现）：退回读像素、writeTexture */
  private labelCopyBroken = false;
  shapeBuffer: GPUBuffer | null = null;
  private shapeCapacity = 16;
  // ---- 界面层（ui.ts）----
  uiBuffer: GPUBuffer | null = null;
  private uiCapacity = 0;
  private uiPaintTexture: GPUTexture | null = null;
  private uiPaintVersion = -1;
  private uiGlyphTexture: GPUTexture | null = null;
  private uiGlyphVersion = -1;
  private uiSpriteTexture: GPUTexture | null = null;
  private uiSpriteVersion = -1;
  private uiTableBuffer: GPUBuffer | null = null;
  private readonly uiUniformData = new Float32Array(UI_UNIFORM_FLOATS);
  private uiUniformBuffer: GPUBuffer | null = null;
  uiGroup: GPUBindGroup | null = null;
  private uiGroupStale = true;
  private uiCopyBroken = false;

  private readonly device: GPUDevice;

  /** overlayBuffer：屏幕叠层的 uniform（贴图标签的绑定组要它）；linearSampler：标签和界面的图集共用的采样器 */
  constructor(
    private readonly gpu: GpuContext,
    private readonly layouts: Layouts,
    private readonly linearSampler: GPUSampler,
    private readonly overlayBuffer: GPUBuffer,
    private readonly warm: WarmCounter,
    private readonly labels: LabelSystem,
    private readonly shapes: ShapeSystem,
    private readonly ui: UiLayer,
  ) {
    this.device = gpu.device;
  }

  /**
   * 贴图标签：图集画布变了的那一块传上去（尺寸换过就重建贴图和绑定组），实例变了就重传。返回这一帧画几个。
   * 图集是 2D 画布（显示空间的颜色、未预乘），传的时候预乘
   */
  syncLabels(): number {
    const sys = this.labels;
    const built = sys.build();
    const device = this.device;
    // 图集的贴图一开头就建好（不等第一个标签出来的那一帧现建：手机上第一次出名字、台词时不多一下）
    if (this.labelTexture === null || this.labelVersion !== sys.version) {
      this.labelVersion = sys.version;
      this.labelTexture?.destroy();
      this.labelTexture = device.createTexture({
        label: 'label-atlas',
        size: [sys.size, sys.size],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.labelGroup = device.createBindGroup({
        label: 'labels',
        layout: this.layouts.overlay,
        entries: [
          { binding: 0, resource: { buffer: this.overlayBuffer } },
          { binding: 1, resource: this.labelTexture.createView() },
          { binding: 2, resource: this.linearSampler },
        ],
      });
      // 不整张重传：画过的格子各自记着要传的那一块（加大图集时重排会把整张标脏）
    }
    if (built.count === 0) return 0;
    const dmg = sys.damage;
    const source = sys.canvas;
    if (dmg !== null && source !== null) {
      sys.damage = null;
      const x0 = Math.max(0, Math.floor(dmg.x0));
      const y0 = Math.max(0, Math.floor(dmg.y0));
      const w = Math.min(sys.size, Math.ceil(dmg.x1)) - x0;
      const h = Math.min(sys.size, Math.ceil(dmg.y1)) - y0;
      if (w > 0 && h > 0) {
        this.warm.noteUpload('label-atlas', w * h * 4);
        if (!this.labelCopyBroken) {
          try {
            device.queue.copyExternalImageToTexture(
              { source, origin: { x: x0, y: y0 } },
              { texture: this.labelTexture, origin: { x: x0, y: y0 }, premultipliedAlpha: true },
              { width: w, height: h },
            );
          } catch (e) {
            this.labelCopyBroken = true;
            console.warn(`[engine] 贴图标签的图集传不上去（copyExternalImageToTexture）：${e instanceof Error ? e.message : String(e)}，改读像素`);
          }
        }
        if (this.labelCopyBroken) {
          const g = (source as OffscreenCanvas).getContext('2d') as OffscreenCanvasRenderingContext2D | null;
          if (g !== null) {
            const img = g.getImageData(x0, y0, w, h);
            const px = img.data;
            for (let i = 0; i < px.length; i += 4) {
              const a = px[i + 3]! / 255;
              px[i] = Math.round(px[i]! * a);
              px[i + 1] = Math.round(px[i + 1]! * a);
              px[i + 2] = Math.round(px[i + 2]! * a);
            }
            device.queue.writeTexture({ texture: this.labelTexture, origin: [x0, y0] }, px as Uint8ClampedArray<ArrayBuffer>, { bytesPerRow: w * 4 }, [w, h]);
          }
        }
      }
    }
    if (built.count > this.labelCapacity || this.labelBuffer === null) {
      while (built.count > this.labelCapacity) this.labelCapacity *= 2;
      this.labelBuffer?.destroy();
      this.labelBuffer = device.createBuffer({ label: 'labels', size: this.labelCapacity * LABEL_INSTANCE_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(this.labelBuffer, 0, built.data as Float32Array<ArrayBuffer>, 0, built.count * LABEL_INSTANCE_FLOATS);
    } else if (built.dirty) {
      device.queue.writeBuffer(this.labelBuffer, 0, built.data as Float32Array<ArrayBuffer>, 0, built.count * LABEL_INSTANCE_FLOATS);
    }
    return built.count;
  }

  /** 屏幕形状：实例变了就重传（容量不够就加大）。返回这一帧画几个 */
  syncShapes(): number {
    const built = this.shapes.build();
    if (built.count === 0) return 0;
    const device = this.device;
    if (built.count > this.shapeCapacity || this.shapeBuffer === null) {
      while (built.count > this.shapeCapacity) this.shapeCapacity *= 2;
      this.shapeBuffer?.destroy();
      this.shapeBuffer = device.createBuffer({ label: 'shapes', size: this.shapeCapacity * SHAPE_INSTANCE_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(this.shapeBuffer, 0, built.data as Float32Array<ArrayBuffer>, 0, built.count * SHAPE_INSTANCE_FLOATS);
    } else if (built.dirty) {
      device.queue.writeBuffer(this.shapeBuffer, 0, built.data as Float32Array<ArrayBuffer>, 0, built.count * SHAPE_INSTANCE_FLOATS);
    }
    return built.count;
  }

  /**
   * 界面层：画新的小图（只传图集里画过的那一块）、字形规格变了重传距离场、换了图集重传、
   * 位置表变了重传、清单的 version 变了才重传实例。返回这一帧画几个实例
   */
  syncUi(): number {
    const ui = this.ui;
    const device = this.device;
    const st = ui.stats;
    let bytes = 0;
    st.instanceUploads = 0;
    st.instanceBytes = 0;
    const p0 = performance.now();
    ui.prepare();
    st.paintMs = performance.now() - p0;
    const list = ui.list;
    const count = list?.count ?? 0;
    // ---- 小图图集（2D 画布 → 贴图，传脏块；和贴图标签一样的做法） ----
    const sys = ui.atlas;
    if (this.uiPaintTexture === null || this.uiPaintVersion !== sys.version) {
      this.uiPaintVersion = sys.version;
      const old = this.uiPaintTexture;
      this.uiPaintTexture = device.createTexture({
        label: 'ui-paints',
        size: [sys.size, sys.size],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.uiGroupStale = true;
      if (old !== null && !sys.damageFull && sys.cached > 0) {
        // 图集加大了、位置没变（labels 的 grow：画布是拷过去的）：在显卡上把旧贴图拷到新贴图的左上角，
        // 不经 CPU、不重传；这一帧新画的那几块下面照常传（排在拷贝后面）
        const w = Math.min(old.width, sys.size);
        const h = Math.min(old.height, sys.size);
        const enc = device.createCommandEncoder({ label: 'ui-paints-grow' });
        enc.copyTextureToTexture({ texture: old }, { texture: this.uiPaintTexture }, [w, h]);
        device.queue.submit([enc.finish()]);
      } else if (sys.cached > 0) {
        // 重排过（位置全变了）或者没有旧贴图：画过的全部重传
        sys.damageRects.length = 0;
        sys.damageRects.push({ x0: 0, y0: 0, x1: sys.size, y1: sys.size });
        sys.damageFull = true;
      }
      old?.destroy();
    }
    // 只传画过的那几块（图集复用空出来的格子以后，画的地方是零散的几块，不是一个大框）
    const source = sys.canvas;
    sys.damage = null;
    if (source !== null) {
      for (const dmg of sys.damageRects) {
        const x0 = Math.max(0, Math.floor(dmg.x0));
        const y0 = Math.max(0, Math.floor(dmg.y0));
        const w = Math.min(sys.size, Math.ceil(dmg.x1)) - x0;
        const h = Math.min(sys.size, Math.ceil(dmg.y1)) - y0;
        if (w <= 0 || h <= 0) continue;
        bytes += w * h * 4;
        if (!this.uiCopyBroken) {
          try {
            device.queue.copyExternalImageToTexture({ source, origin: { x: x0, y: y0 } }, { texture: this.uiPaintTexture, origin: { x: x0, y: y0 }, premultipliedAlpha: true }, { width: w, height: h });
          } catch (e) {
            this.uiCopyBroken = true;
            console.warn(`[engine] 界面小图的图集传不上去（copyExternalImageToTexture）：${e instanceof Error ? e.message : String(e)}，改读像素`);
          }
        }
        if (this.uiCopyBroken) {
          const g = (source as OffscreenCanvas).getContext('2d') as OffscreenCanvasRenderingContext2D | null;
          if (g !== null) {
            const px = g.getImageData(x0, y0, w, h).data;
            for (let i = 0; i < px.length; i += 4) {
              const a = px[i + 3]! / 255;
              px[i] = Math.round(px[i]! * a);
              px[i + 1] = Math.round(px[i + 1]! * a);
              px[i + 2] = Math.round(px[i + 2]! * a);
            }
            device.queue.writeTexture({ texture: this.uiPaintTexture, origin: [x0, y0] }, px as Uint8ClampedArray<ArrayBuffer>, { bytesPerRow: w * 4 }, [w, h]);
          }
        }
      }
    }
    sys.damageRects.length = 0;
    sys.damageFull = false;    // ---- 字形距离场（单通道） ----
    if (this.uiGlyphTexture === null || this.uiGlyphVersion !== ui.glyphVersion) {
      this.uiGlyphVersion = ui.glyphVersion;
      this.uiGlyphTexture?.destroy();
      const w = ui.glyphPixels ? ui.glyphWidth : 1;
      const h = ui.glyphPixels ? ui.glyphHeight : 1;
      this.uiGlyphTexture = device.createTexture({ label: 'ui-glyphs', size: [w, h], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const px = ui.glyphPixels ?? new Uint8Array(1);
      device.queue.writeTexture({ texture: this.uiGlyphTexture }, px as Uint8Array<ArrayBuffer>, { bytesPerRow: w }, [w, h]);
      if (ui.glyphPixels) bytes += w * h;
      this.uiGroupStale = true;
    }
    // ---- 界面图集（图标、图片、九宫格） ----
    if (this.uiSpriteTexture === null || this.uiSpriteVersion !== ui.spritesVersion) {
      this.uiSpriteVersion = ui.spritesVersion;
      this.uiSpriteTexture?.destroy();
      const sheet = ui.sprites;
      const w = sheet?.width ?? 1;
      const h = sheet?.height ?? 1;
      this.uiSpriteTexture = device.createTexture({
        label: 'ui-sprites',
        size: [w, h],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      if (sheet?.image !== undefined) {
        device.queue.copyExternalImageToTexture({ source: sheet.image }, { texture: this.uiSpriteTexture, premultipliedAlpha: true }, [w, h]);
        bytes += w * h * 4;
      } else if (sheet?.pixels !== undefined) {
        // 未预乘的 RGBA8：这里预乘
        const px = new Uint8Array(sheet.pixels);
        for (let i = 0; i < px.length; i += 4) {
          const a = px[i + 3]! / 255;
          px[i] = Math.round(px[i]! * a);
          px[i + 1] = Math.round(px[i + 1]! * a);
          px[i + 2] = Math.round(px[i + 2]! * a);
        }
        device.queue.writeTexture({ texture: this.uiSpriteTexture }, px as Uint8Array<ArrayBuffer>, { bytesPerRow: w * 4 }, [w, h]);
        bytes += w * h * 4;
      } else device.queue.writeTexture({ texture: this.uiSpriteTexture }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
      this.uiGroupStale = true;
    }
    // ---- 小图位置表 ----
    if (this.uiTableBuffer === null || this.uiTableBuffer.size < ui.table.byteLength) {
      this.uiTableBuffer?.destroy();
      this.uiTableBuffer = device.createBuffer({ label: 'ui-paint-rects', size: ui.table.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      ui.tableDirty = true;
      this.uiGroupStale = true;
    }
    if (ui.tableDirty) {
      ui.tableDirty = false;
      device.queue.writeBuffer(this.uiTableBuffer, 0, ui.table as Float32Array<ArrayBuffer>);
    }
    // ---- uniform：画布尺寸、像素比（变了才传） ----
    if (this.uiUniformBuffer === null) {
      this.uiUniformBuffer = device.createBuffer({ label: 'ui', size: UI_UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.uiGroupStale = true;
    }
    const canvas = this.gpu.canvas;
    const cw = Math.max(1, canvas.width);
    const chh = Math.max(1, canvas.height);
    const u = this.uiUniformData;
    const snap = ui.snap ? 1 : 0;
    if (u[0] !== cw || u[1] !== chh || u[4] !== ui.ratio || u[5] !== snap) {
      u[0] = cw;
      u[1] = chh;
      u[2] = 1 / cw;
      u[3] = 1 / chh;
      u[4] = ui.ratio;
      u[5] = snap;
      device.queue.writeBuffer(this.uiUniformBuffer, 0, u);
    }
    // ---- 实例：version 变了才传 ----
    if (count > this.uiCapacity || this.uiBuffer === null) {
      this.uiCapacity = Math.max(64, this.uiCapacity);
      while (count > this.uiCapacity) this.uiCapacity *= 2;
      this.uiBuffer?.destroy();
      this.uiBuffer = device.createBuffer({ label: 'ui', size: this.uiCapacity * UI_INSTANCE_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      ui.instancesDirty = true;
      ui.uploadAll = true;
    }
    if (ui.instancesDirty && list !== null && count > 0) {
      const data = list.instances as Float32Array<ArrayBuffer>;
      const F = UI_INSTANCE_FLOATS;
      if (ui.uploadAll) {
        device.queue.writeBuffer(this.uiBuffer, 0, data, 0, count * F);
        st.instanceBytes = count * F * 4;
      } else {
        // 只传改过的那几段（拖着走的筹码、跳的数字）
        const r = ui.uploadRanges;
        let rows = 0;
        for (let i = 0; i + 1 < r.length; i += 2) {
          const from = Math.max(0, r[i]!);
          const to = Math.min(count, r[i + 1]!);
          if (to <= from) continue;
          device.queue.writeBuffer(this.uiBuffer, from * F * 4, data, from * F, (to - from) * F);
          rows += to - from;
        }
        st.instanceBytes = rows * F * 4;
      }
      st.instanceUploads = 1;
    }
    ui.instancesDirty = false;
    ui.uploadAll = false;
    ui.uploadRanges.length = 0;
    if (this.uiGroupStale) {
      this.uiGroupStale = false;
      this.uiGroup = device.createBindGroup({
        label: 'ui',
        layout: this.layouts.ui,
        entries: [
          { binding: 0, resource: { buffer: this.uiUniformBuffer } },
          { binding: 1, resource: this.uiPaintTexture.createView() },
          { binding: 2, resource: this.uiGlyphTexture.createView() },
          { binding: 3, resource: this.uiSpriteTexture.createView() },
          { binding: 4, resource: this.linearSampler },
          { binding: 5, resource: { buffer: this.uiTableBuffer } },
        ],
      });
    }
    if (bytes > 0) this.warm.noteUpload('ui', bytes);
    st.atlasUploadBytes = bytes;
    st.instances = count;
    return ui.enabled ? count : 0;
  }
}
