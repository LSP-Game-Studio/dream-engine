// 特效和地面标记的 GPU 一侧：带子（拖尾、光束、笔触）和粒子的顶点缓冲、地面标记的实例缓冲、
// 特效贴图（贴图数组 + 格子表，fxatlas.ts）、地形高度图（terrain.ts，标记贴地用）。
import { fxMips } from './fxatlas';
import type { FxAtlas, FxTextureSet } from './fxatlas';
import { buildFxMeshes } from './fxmesh';
import { DECAL_INSTANCE_FLOATS, FX_MESH_INSTANCE_FLOATS } from './fxshaders';
import type { Layouts } from './pipelines';
import { textureBytes } from './resources';
import { FX_CELL_FLOATS, FX_MAX_CELLS, MARK_INSTANCE_FLOATS, PARTICLE_INSTANCE_FLOATS, RIBBON_VERTEX_FLOATS } from './shaders';
import type { WarmCounter } from './stats';
import { MARK_GRID, MARK_TERRAIN_LIFT } from './terrain';
import type { TerrainGrid } from './terrain';

/** 一段带状几何（TrailSystem / BeamSystem / StrokeSystem 的 build() 给的） */
interface RibbonGeometry {
  data: Float32Array;
  vertexCount: number;
}

export class FxGpu {
  ribbonBuffer: GPUBuffer;
  private ribbonCapacity = 6 * 512;
  readonly particleBuffer: GPUBuffer;

  /** 特效贴图：贴图数组、格子表的 uniform、绑定组（特效遍和地面标记共用，第 2 组）。没设贴图时是 1 × 1 的一层黑 */
  private fxTexture: GPUTexture | null = null;
  private readonly fxCellBuffer: GPUBuffer;
  private readonly fxSampler: GPUSampler;
  fxTexGroup!: GPUBindGroup;
  markBuffer: GPUBuffer;
  private markCapacity = 128;
  /** 地形高度图（客户端设计 §22）：标记贴地用。没有时是 1 × 1 的零高度、info.w = 0 */
  terrainGrid: TerrainGrid | null = null;
  private terrainTexture: GPUTexture | null = null;
  private readonly terrainBuffer: GPUBuffer;
  terrainGroup!: GPUBindGroup;

  constructor(
    private readonly device: GPUDevice,
    private readonly layouts: Layouts,
    private readonly warm: WarmCounter,
    private readonly fx: FxAtlas,
    maxParticles: number,
  ) {
    this.ribbonBuffer = device.createBuffer({
      label: 'ribbon',
      size: this.ribbonCapacity * RIBBON_VERTEX_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.particleBuffer = device.createBuffer({
      label: 'particles',
      size: maxParticles * PARTICLE_INSTANCE_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.markBuffer = device.createBuffer({ label: 'marks', size: this.markCapacity * MARK_INSTANCE_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.terrainBuffer = device.createBuffer({ label: 'terrain', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.uploadTerrain();
    this.fxCellBuffer = device.createBuffer({ label: 'fx-cells', size: FX_MAX_CELLS * FX_CELL_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.fxSampler = device.createSampler({ label: 'fx', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.setFxTextures(null);
  }

  /** 换地形高度图（Renderer.setTerrain） */
  setTerrain(grid: TerrainGrid | null): void {
    if (grid === this.terrainGrid) return;
    if (grid !== null && (grid.cols < 2 || grid.rows < 2 || grid.heights.length < grid.cols * grid.rows)) throw new Error('地形高度图的尺寸不对');
    this.terrainGrid = grid;
    this.uploadTerrain();
  }

  /** 换特效贴图（Renderer.setFxTextures） */
  setFxTextures(set: FxTextureSet | null): void {
    const device = this.device;
    if (set !== null) {
      if ((set.size & (set.size - 1)) !== 0 || set.size < 1) throw new Error('特效贴图的边长要是 2 的幂');
      for (const layer of set.layers) if (layer.length < set.size * set.size) throw new Error('特效贴图有一层的像素不够');
    }
    this.fx.set(set);
    this.fxTexture?.destroy();
    const size = set !== null && set.layers.length > 0 ? set.size : 1;
    const layers = set !== null && set.layers.length > 0 ? set.layers : [new Uint8Array(1)];
    const mipLevelCount = Math.floor(Math.log2(size)) + 1;
    const tex = device.createTexture({
      label: 'fx-atlas',
      size: [size, size, layers.length],
      format: 'r8unorm',
      mipLevelCount,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    layers.forEach((layer, z) => {
      const mips = fxMips(layer, size);
      mips.forEach((data, level) => {
        const n = size >> level;
        // 每行的字节数要是 256 的倍数才能直接传；小的几级补齐到 256
        const stride = Math.max(256, n);
        let src = data;
        if (stride !== n) {
          src = new Uint8Array(stride * n);
          for (let y = 0; y < n; y++) src.set(data.subarray(y * n, y * n + n), y * stride);
        }
        device.queue.writeTexture({ texture: tex, mipLevel: level, origin: [0, 0, z] }, src as Uint8Array<ArrayBuffer>, { bytesPerRow: stride, rowsPerImage: n }, [n, n, 1]);
      });
    });
    this.fxTexture = tex;
    this.warm.noteUpload('fx-atlas', textureBytes(size, size, layers.length, true));
    device.queue.writeBuffer(this.fxCellBuffer, 0, this.fx.data as Float32Array<ArrayBuffer>);
    this.fxTexGroup = device.createBindGroup({
      label: 'fx-tex',
      layout: this.layouts.fxTex,
      entries: [
        { binding: 0, resource: tex.createView({ dimension: '2d-array' }) },
        { binding: 1, resource: this.fxSampler },
        { binding: 2, resource: { buffer: this.fxCellBuffer } },
      ],
    });
  }

  private uploadTerrain(): void {
    const device = this.device;
    const g = this.terrainGrid;
    this.terrainTexture?.destroy();
    const cols = g?.cols ?? 1;
    const rows = g?.rows ?? 1;
    const tex = device.createTexture({ label: 'terrain', size: [cols, rows], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const data = g?.heights ?? new Float32Array(1);
    device.queue.writeTexture({ texture: tex }, data as Float32Array<ArrayBuffer>, { bytesPerRow: cols * 4, rowsPerImage: rows }, [cols, rows]);
    this.warm.noteUpload('terrain', cols * rows * 4);
    this.terrainTexture = tex;
    const info = new Float32Array([g?.x0 ?? 0, g?.z0 ?? 0, g?.step ?? 1, g !== null ? 1 : 0, cols, rows, g !== null ? MARK_GRID : 1, MARK_TERRAIN_LIFT]);
    device.queue.writeBuffer(this.terrainBuffer, 0, info);
    this.terrainGroup = device.createBindGroup({
      label: 'terrain',
      layout: this.layouts.terrain,
      entries: [
        { binding: 0, resource: { buffer: this.terrainBuffer } },
        { binding: 1, resource: tex.createView() },
      ],
    });
  }

  /** 拖尾、光束、笔触的顶点依次接进同一个顶点缓冲（容量不够就加大）。ribbonVertices 是三样的顶点数之和，大于 0 才调 */
  uploadRibbons(trail: RibbonGeometry, beam: RibbonGeometry, stroke: RibbonGeometry, ribbonVertices: number): void {
    const device = this.device;
    if (ribbonVertices > this.ribbonCapacity) {
      while (ribbonVertices > this.ribbonCapacity) this.ribbonCapacity *= 2;
      this.ribbonBuffer.destroy();
      this.ribbonBuffer = device.createBuffer({
        label: 'ribbon',
        size: this.ribbonCapacity * RIBBON_VERTEX_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    if (trail.vertexCount > 0) {
      device.queue.writeBuffer(this.ribbonBuffer, 0, trail.data as Float32Array<ArrayBuffer>, 0, trail.vertexCount * RIBBON_VERTEX_FLOATS);
    }
    if (beam.vertexCount > 0) {
      device.queue.writeBuffer(
        this.ribbonBuffer,
        trail.vertexCount * RIBBON_VERTEX_FLOATS * 4,
        beam.data as Float32Array<ArrayBuffer>,
        0,
        beam.vertexCount * RIBBON_VERTEX_FLOATS,
      );
    }
    if (stroke.vertexCount > 0) {
      device.queue.writeBuffer(
        this.ribbonBuffer,
        (trail.vertexCount + beam.vertexCount) * RIBBON_VERTEX_FLOATS * 4,
        stroke.data as Float32Array<ArrayBuffer>,
        0,
        stroke.vertexCount * RIBBON_VERTEX_FLOATS,
      );
    }
  }

  /** 投影贴花的实例缓冲（第一次用到才建） */
  decalBuffer: GPUBuffer | null = null;
  uploadDecals(d: { data: Float32Array; count: number }): void {
    this.decalBuffer = this.uploadInstances('decals', this.decalBuffer, d.data, d.count, DECAL_INSTANCE_FLOATS, 256);
  }

  /** 特效网格：全部形状的顶点、索引（第一次用到才建）和实例 */
  meshShapes: { vertices: GPUBuffer; indices: GPUBuffer; ranges: { start: number; count: number }[] } | null = null;
  meshBuffer: GPUBuffer | null = null;
  uploadFxMeshes(d: { data: Float32Array; count: number }): void {
    if (this.meshShapes === null) {
      const m = buildFxMeshes();
      const vertices = this.device.createBuffer({ label: 'fx-mesh vertices', size: m.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      const indices = this.device.createBuffer({ label: 'fx-mesh indices', size: m.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(vertices, 0, m.vertices as Float32Array<ArrayBuffer>);
      this.device.queue.writeBuffer(indices, 0, m.indices as Uint32Array<ArrayBuffer>);
      this.meshShapes = { vertices, indices, ranges: m.ranges };
    }
    this.meshBuffer = this.uploadInstances('fx-mesh', this.meshBuffer, d.data, d.count, FX_MESH_INSTANCE_FLOATS, 32);
  }

  /** 实例数据传进顶点缓冲：没有、不够大就新建一块（翻倍） */
  private uploadInstances(label: string, buffer: GPUBuffer | null, data: Float32Array, count: number, floats: number, least: number): GPUBuffer {
    const need = count * floats * 4;
    let b = buffer;
    if (b === null || b.size < need) {
      let size = Math.max(b?.size ?? 0, least * floats * 4);
      while (size < need) size *= 2;
      b?.destroy();
      b = this.device.createBuffer({ label, size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer>, 0, count * floats);
    return b;
  }

  /** 地面标记的实例数据传上去（容量不够就加大）。有标记才调 */
  uploadMarks(marks: { data: Float32Array; count: number }): void {
    const device = this.device;
    if (marks.count > this.markCapacity) {
      while (marks.count > this.markCapacity) this.markCapacity *= 2;
      this.markBuffer.destroy();
      this.markBuffer = device.createBuffer({
        label: 'marks',
        size: this.markCapacity * MARK_INSTANCE_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    device.queue.writeBuffer(this.markBuffer, 0, marks.data as Float32Array<ArrayBuffer>, 0, marks.count * MARK_INSTANCE_FLOATS);
  }
}
