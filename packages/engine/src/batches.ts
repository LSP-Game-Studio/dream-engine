// 批次：同（网格的一段, 材质, 描边方式）的实例合成一批，一次实例化绘制画完。这里管批次表、逐实例的视锥剔除
// （把可见的槽位分到各批次的各列，再接成一张可见表）、按批次画一列实例。实例和关节的数据在渲染器那边。
import { sphereInFrustum } from './cull';
import type { Instance } from './instance';
import type { Material, Mesh, MeshPart } from './mesh';
import type { PipelineEntry, Pipelines } from './pipelines';
import type { OutlineSettings } from './settings';
import { INSTANCE_FLOATS } from './shaders';
import type { RenderStats } from './stats';

export interface Batch {
  key: string;
  mesh: Mesh;
  part: MeshPart;
  material: Material;
  hull: boolean;
  mainPipe: PipelineEntry;
  shadowPipe: PipelineEntry;
  outlinePipe: PipelineEntry;
  refs: number;
  main: Uint32Array;
  mainCount: number;
  mainStart: number;
  /** 阴影遍：第 0 张级联（只有一张时就是全部）的那一列 */
  shadow: Uint32Array;
  shadowCount: number;
  shadowStart: number;
  /** 第 1 张起的级联各一列（没开级联时是空的，不占内存）：下标 = 第几张 − 1 */
  shadowFar: Uint32Array[];
  shadowFarCount: number[];
  shadowFarStart: number[];
  /** 淡出中的实例单独一列：不写 G 缓冲，免得半透明的东西被边缘检测描成一团黑 */
  fadePipe: PipelineEntry;
  fade: Uint32Array;
  fadeCount: number;
  fadeStart: number;
  /** 角色（蒙皮、外壳描边、登记了剪影的实例）单独一列：排在场景和剪影之后画，用的还是 mainPipe */
  late: Uint32Array;
  lateCount: number;
  lateStart: number;
  /** 这一帧要画剪影的实例 */
  silPipe: PipelineEntry;
  sil: Uint32Array;
  silCount: number;
  silStart: number;
  /**
   * "被别的角色挡住也出剪影"的实例（主角）单独一列：排在别的角色之后——先用剪影管线画一遍
   * （这时深度缓冲里有场景和别的角色），再用 mainPipe 画本体
   */
  top: Uint32Array;
  topCount: number;
  topStart: number;
  /** 残影（只有蒙皮批次有管线） */
  ghostPipe: PipelineEntry | null;
  ghost: Uint32Array;
  ghostCount: number;
  ghostStart: number;
}

export class BatchSet {
  private readonly batches = new Map<string, Batch>();
  private sortedBatches: Batch[] = [];
  private batchesDirty = false;

  constructor(
    private readonly pipes: Pipelines,
    private readonly stats: RenderStats,
    private readonly outline: OutlineSettings,
  ) {}

  /** 取（没有就建）一个批次：各遍的管线这时候就要（第一次用到的组合开始异步编译） */
  getBatch(mesh: Mesh, partIndex: number, part: MeshPart, material: Material, hull: boolean): Batch {
    const key = `${mesh.id}:${partIndex}:${material.id}:${hull ? 1 : 0}`;
    let b = this.batches.get(key);
    if (b) return b;
    const skinned = mesh.skinned;
    b = {
      key,
      mesh,
      part,
      material,
      hull,
      mainPipe: this.pipes.meshPipeline('main', material.kind, skinned, material.mask, material.doubleSided),
      shadowPipe: this.pipes.meshPipeline('shadow', 'toon', skinned, material.mask, material.doubleSided),
      outlinePipe: this.pipes.meshPipeline('outline', 'toon', skinned, false, false),
      refs: 0,
      main: new Uint32Array(4),
      mainCount: 0,
      mainStart: 0,
      shadow: new Uint32Array(4),
      shadowCount: 0,
      shadowStart: 0,
      shadowFar: [],
      shadowFarCount: [],
      shadowFarStart: [],
      fadePipe: this.pipes.meshPipeline('main', material.kind, skinned, material.mask, material.doubleSided, false, material.decal),
      fade: new Uint32Array(4),
      fadeCount: 0,
      fadeStart: 0,
      late: new Uint32Array(4),
      lateCount: 0,
      lateStart: 0,
      silPipe: this.pipes.meshPipeline('silhouette', 'toon', skinned, material.mask, material.doubleSided),
      sil: new Uint32Array(4),
      silCount: 0,
      silStart: 0,
      top: new Uint32Array(4),
      topCount: 0,
      topStart: 0,
      ghostPipe: skinned ? this.pipes.meshPipeline('ghost', 'toon', true, material.mask, material.doubleSided) : null,
      ghost: new Uint32Array(4),
      ghostCount: 0,
      ghostStart: 0,
    };
    this.batches.set(key, b);
    this.batchesDirty = true;
    return b;
  }

  /** 批次多一个实例：各列的容量跟上 */
  retainBatch(batch: Batch): void {
    batch.refs++;
    if (batch.main.length < batch.refs) {
      const cap = Math.max(batch.refs, batch.main.length * 2);
      batch.main = new Uint32Array(cap);
      batch.shadow = new Uint32Array(cap);
      batch.fade = new Uint32Array(cap);
      batch.late = new Uint32Array(cap);
      batch.sil = new Uint32Array(cap);
      batch.top = new Uint32Array(cap);
      batch.ghost = new Uint32Array(cap);
    }
  }

  /** 批次少一个实例：没有实例了就从表里拿掉 */
  releaseBatch(b: Batch): void {
    if (--b.refs <= 0) {
      this.batches.delete(b.key);
      this.batchesDirty = true;
    }
  }

  /**
   * 逐实例视锥剔除，把可见槽位分发到各批次。s / d 是渲染器的包围球和实例数据，cam 是相机的视锥平面，
   * light 是各张阴影级联的光源视锥平面（每张 24 个数，一共 cascades 张；0 张 = 不投影）：投影体对每一张各判一次，进各自的那一列。
   * 可见表由调用方给：reserve(格数) 返回至少那么长的表（不够长时调用方加大）。返回表里用了多少格，调用方据此上传
   */
  cull(
    instances: readonly Instance[],
    s: Float32Array,
    d: Float32Array,
    cam: Float32Array,
    light: Float32Array,
    cascades: number,
    reserve: (total: number) => Uint32Array,
    /** 第几张是天空遮挡图（−1 = 没有）：会动的不进 */
    skyAt = -1,
  ): number {
    if (this.batchesDirty) {
      this.sortedBatches = [...this.batches.values()].sort(
        (a, b) => a.mainPipe.id - b.mainPipe.id || a.material.id - b.material.id || a.mesh.id - b.mesh.id,
      );
      this.batchesDirty = false;
    }
    for (const b of this.sortedBatches) {
      b.mainCount = 0;
      b.shadowCount = 0;
      for (let c = 0; c < b.shadowFarCount.length; c++) b.shadowFarCount[c] = 0;
      b.fadeCount = 0;
      b.lateCount = 0;
      b.silCount = 0;
      b.topCount = 0;
      b.ghostCount = 0;
    }
    let mainTotal = 0;
    let shadowTotal = 0;
    let flatTotal = 0;
    let mainInstances = 0;
    let shadowInstances = 0;
    let silInstances = 0;
    let topInstances = 0;
    let ghostInstances = 0;
    for (const inst of instances) {
      if (!inst.visible) continue;
      const slot = inst.slot;
      const q = slot * 4;
      const x = s[q]!, y = s[q + 1]!, z = s[q + 2]!, r = s[q + 3]!;
      const batches = inst.batches;
      if (inst.ghost) {
        // 残影：只进残影那一列，不投影
        if (!sphereInFrustum(cam, x, y, z, r)) continue;
        ghostInstances++;
        for (let i = 0; i < batches.length; i++) {
          const b = batches[i]!;
          b.ghost[b.ghostCount++] = slot;
          flatTotal++;
        }
        continue;
      }
      const base = slot * INSTANCE_FLOATS;
      if (d[base + 25]! >= 1) continue;
      const fade = d[base + 26]!;
      const inMain = fade > 0 && sphereInFrustum(cam, x, y, z, r);
      // 第几张级联里有它：按位记（第 c 位 = 第 c 张）
      let shadowBits = 0;
      if (cascades > 0 && inst.castShadow) {
        if (sphereInFrustum(light, x, y, z, r)) shadowBits = 1;
        for (let c = 1; c < cascades; c++) if ((c !== skyAt || !inst.mover) && sphereInPlanes(light, c * 24, x, y, z, r)) shadowBits |= 1 << c;
      }
      const inShadow = shadowBits !== 0;
      if (!inMain && !inShadow) continue;
      if (inMain) mainInstances++;
      if (inShadow) shadowInstances++;
      // 被别的角色挡住也出剪影的（主角）：不淡出时进 top 那一列，剪影和本体都排在别的角色之后
      const top = inMain && inst.silhouetteOver && fade >= 1;
      const sil = inMain && inst.silhouette && !top;
      if (sil) silInstances++;
      if (top) topInstances++;
      const late = inst.late;
      for (let i = 0; i < batches.length; i++) {
        const b = batches[i]!;
        if (inMain) {
          if (top) b.top[b.topCount++] = slot;
          else if (fade < 1 || b.material.decal) b.fade[b.fadeCount++] = slot;
          else if (late) b.late[b.lateCount++] = slot;
          else b.main[b.mainCount++] = slot;
          mainTotal++;
          if (sil) {
            b.sil[b.silCount++] = slot;
            flatTotal++;
          }
        }
        if (inShadow && b.material.castShadow) {
          if (shadowBits & 1) {
            b.shadow[b.shadowCount++] = slot;
            shadowTotal++;
          }
          for (let c = 1; c < cascades; c++) {
            if (!(shadowBits & (1 << c))) continue;
            if (c === skyAt && b.material.mask) continue; // 树叶、草、帘子这些镂空的挡不住雪和雨
            // 这一列第一次用到、或者批次的实例变多了：容量跟上
            let list = b.shadowFar[c - 1];
            if (list === undefined || list.length < b.shadow.length) {
              const grown = new Uint32Array(b.shadow.length);
              if (list !== undefined) grown.set(list.subarray(0, b.shadowFarCount[c - 1] ?? 0));
              list = b.shadowFar[c - 1] = grown;
              b.shadowFarCount[c - 1] ??= 0;
              b.shadowFarStart[c - 1] ??= 0;
            }
            list[b.shadowFarCount[c - 1]!++] = slot;
            shadowTotal++;
          }
        }
      }
    }
    this.stats.instances = mainInstances;
    this.stats.shadowInstances = shadowInstances;
    this.stats.silhouettes = silInstances;
    this.stats.silhouettesOver = topInstances;
    this.stats.ghosts = ghostInstances;

    const total = mainTotal + shadowTotal + flatTotal;
    const v = reserve(total);
    let offset = 0;
    for (const b of this.sortedBatches) {
      b.mainStart = offset;
      copySlots(v, offset, b.main, b.mainCount);
      offset += b.mainCount;
    }
    for (const b of this.sortedBatches) {
      b.lateStart = offset;
      copySlots(v, offset, b.late, b.lateCount);
      offset += b.lateCount;
    }
    for (const b of this.sortedBatches) {
      b.fadeStart = offset;
      copySlots(v, offset, b.fade, b.fadeCount);
      offset += b.fadeCount;
    }
    if (topInstances > 0) {
      for (const b of this.sortedBatches) {
        b.topStart = offset;
        copySlots(v, offset, b.top, b.topCount);
        offset += b.topCount;
      }
    }
    if (flatTotal > 0) {
      for (const b of this.sortedBatches) {
        b.silStart = offset;
        copySlots(v, offset, b.sil, b.silCount);
        offset += b.silCount;
        b.ghostStart = offset;
        copySlots(v, offset, b.ghost, b.ghostCount);
        offset += b.ghostCount;
      }
    }
    for (const b of this.sortedBatches) {
      b.shadowStart = offset;
      copySlots(v, offset, b.shadow, b.shadowCount);
      offset += b.shadowCount;
    }
    for (let c = 1; c < cascades; c++) {
      for (const b of this.sortedBatches) {
        const count = b.shadowFarCount[c - 1] ?? 0;
        if (count === 0) continue;
        b.shadowFarStart[c - 1] = offset;
        copySlots(v, offset, b.shadowFar[c - 1]!, count);
        offset += count;
      }
    }
    return total;
  }

  /**
   * 按批次画一列实例。which：
   *  main 遮挡物（场景）· late 不算遮挡物的（角色）· fade 淡出中的 · outline 外壳描边 · shadow 阴影遍（cascade = 第几张级联）·
   *  silhouette 剪影 · ghost 残影。
   *
   * top / silhouetteTop：登记时 over = true 的实例（主角）。别的角色（late、fade）画完之后，先用剪影管线画一遍
   * （被场景或别的角色挡住的像素出平涂网点），再画本体。自己的肢体互相挡住不会出剪影：那时自己还没进深度缓冲。
   *
   * 剪影的做法：不用模板位（深度是 depth24plus，主遍 4×MSAA 且深度不保留），靠主遍里的先后顺序——
   * 先画场景，这时深度缓冲里只有场景；再把登记过的实例用平涂着色器画一遍，深度比较取"大于"、不写深度、
   * 不写 G 缓冲，于是只有被场景挡住的像素出颜色；然后照常画角色。被别的角色挡住不出剪影（那时角色还没进深度缓冲）；
   * 淡出中的摆件排在后面画，也不算遮挡物。同一个角色的肢体叠在一起会画两遍，所以用只跟屏幕位置有关的网点，不用混合。
   * 代价：每个有登记实例在画面里的批次多一次实例化绘制（顶点多蒙一次皮），片元只在被挡住的地方跑；
   * 没有额外的遍和渲染目标。没人登记时一次绘制都不多。
   */
  drawBatches(pass: GPURenderPassEncoder, which: 'main' | 'late' | 'fade' | 'top' | 'outline' | 'shadow' | 'silhouette' | 'silhouetteTop' | 'ghost', cascade = 0): void {
    const mode = this.outline.mode;
    const list = this.sortedBatches;
    // 这一列的绘制状态从头记（每帧调九次：状态放在字段里，不为每次调用建一个闭包）
    this.drawPass = pass;
    this.drawTriangles = which === 'main' || which === 'late' || which === 'fade' || which === 'top';
    this.drawPipeline = null;
    this.drawMaterial = null;
    this.drawMesh = null;
    this.drawDepth = false;
    switch (which) {
      case 'shadow':
        // 精简顶点（Mesh.depth）：镂空材质的阴影要采贴图的 alpha、得用完整顶点的 uv，别的都用精简的
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!;
          if (cascade === 0) this.drawBatch(b, b.shadowPipe.pipeline, b.shadowCount, b.shadowStart, !b.material.mask);
          else this.drawBatch(b, b.shadowPipe.pipeline, b.shadowFarCount[cascade - 1] ?? 0, b.shadowFarStart[cascade - 1] ?? 0, !b.material.mask);
        }
        break;
      case 'outline':
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!;
          if (!(b.material.outline && (mode === 'hull' || b.hull))) continue;
          // 外壳描边只读位置和描边法线：用精简顶点
          this.drawBatch(b, b.outlinePipe.pipeline, b.mainCount, b.mainStart, true);
          this.drawBatch(b, b.outlinePipe.pipeline, b.lateCount, b.lateStart, true);
          this.drawBatch(b, b.outlinePipe.pipeline, b.fadeCount, b.fadeStart, true);
          this.drawBatch(b, b.outlinePipe.pipeline, b.topCount, b.topStart, true);
        }
        break;
      case 'main':
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.mainPipe.pipeline, list[i]!.mainCount, list[i]!.mainStart);
        break;
      case 'late':
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.mainPipe.pipeline, list[i]!.lateCount, list[i]!.lateStart);
        break;
      case 'fade':
        // 淡出中的实例放在不透明的之后画
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.fadePipe.pipeline, list[i]!.fadeCount, list[i]!.fadeStart);
        break;
      case 'silhouette':
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.silPipe.pipeline, list[i]!.silCount, list[i]!.silStart);
        break;
      case 'top':
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.mainPipe.pipeline, list[i]!.topCount, list[i]!.topStart);
        break;
      case 'silhouetteTop':
        // 和 silhouette 同一条管线（深度比较"大于"、不写深度），只是这时深度缓冲里多了别的角色
        for (let i = 0; i < list.length; i++) this.drawBatch(list[i]!, list[i]!.silPipe.pipeline, list[i]!.topCount, list[i]!.topStart);
        break;
      case 'ghost':
        for (let i = 0; i < list.length; i++) {
          const b = list[i]!;
          if (b.ghostPipe) this.drawBatch(b, b.ghostPipe.pipeline, b.ghostCount, b.ghostStart);
        }
        break;
    }
    this.drawPass = null;
  }

  // drawBatches 正在画的那一列的状态：遍、上一次设的管线 / 材质 / 网格（相同就不重设）、要不要数三角形
  private drawPass: GPURenderPassEncoder | null = null;
  private drawTriangles = false;
  private drawPipeline: GPURenderPipeline | null = null;
  private drawMaterial: Material | null = null;
  private drawMesh: Mesh | null = null;
  private drawDepth = false;

  /** 画一个批次的一列实例（count 个，可见表里从 start 起） */
  /** 运动矢量遍（motion.ts）：这一帧画出来的不透明实例各画一次，管线只分蒙皮和不蒙皮 */
  drawMotion(pass: GPURenderPassEncoder, staticPipe: GPURenderPipeline, skinnedPipe: GPURenderPipeline): void {
    const list = this.sortedBatches;
    this.drawPass = pass;
    this.drawTriangles = false;
    this.drawPipeline = null;
    this.drawMaterial = null;
    this.drawMesh = null;
    this.drawDepth = false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i]!;
      const pipe = b.mesh.skinned ? skinnedPipe : staticPipe;
      this.drawBatch(b, pipe, b.mainCount, b.mainStart);
      this.drawBatch(b, pipe, b.lateCount, b.lateStart);
      this.drawBatch(b, pipe, b.topCount, b.topStart);
    }
  }

  private drawBatch(b: Batch, pipeline: GPURenderPipeline | null, count: number, start: number, slim = false): void {
    if (count === 0 || !pipeline) return;
    const pass = this.drawPass!;
    if (pipeline !== this.drawPipeline) {
      pass.setPipeline(pipeline);
      this.drawPipeline = pipeline;
    }
    if (b.material !== this.drawMaterial) {
      pass.setBindGroup(1, b.material.bindGroup);
      this.drawMaterial = b.material;
    }
    // slim：这一遍可以用精简顶点（阴影、外壳描边）；网格有那一份才用。索引的个数和 submesh 的分段两份一样
    const depth = slim ? b.mesh.depth : null;
    if (b.mesh !== this.drawMesh || (depth !== null) !== this.drawDepth) {
      if (depth !== null) {
        pass.setVertexBuffer(0, depth.vertexBuffer);
        if (depth.skinBuffer) pass.setVertexBuffer(1, depth.skinBuffer);
        pass.setIndexBuffer(depth.indexBuffer, 'uint32');
      } else {
        pass.setVertexBuffer(0, b.mesh.vertexBuffer);
        if (b.mesh.skinBuffer) pass.setVertexBuffer(1, b.mesh.skinBuffer);
        pass.setIndexBuffer(b.mesh.indexBuffer, 'uint32');
      }
      this.drawMesh = b.mesh;
      this.drawDepth = depth !== null;
    }
    pass.drawIndexed(b.part.count, count, b.part.start, 0, start);
    this.stats.drawCalls++;
    if (this.drawTriangles) this.stats.triangles += (b.part.count / 3) * count;
  }
}

/** 包围球是否和 planes[at…at + 24) 这六个平面围成的视锥相交（cull.ts 的 sphereInFrustum 带起点的写法） */
function sphereInPlanes(planes: Float32Array, at: number, x: number, y: number, z: number, r: number): boolean {
  for (let i = at; i < at + 24; i += 4) {
    if (planes[i]! * x + planes[i + 1]! * y + planes[i + 2]! * z + planes[i + 3]! < -r) return false;
  }
  return true;
}

/** 把 src 的前 count 个槽位号抄到 dst 的 at 处（每帧每个批次七列：不用 subarray，免得每次建一个视图对象） */
function copySlots(dst: Uint32Array, at: number, src: Uint32Array, count: number): void {
  for (let i = 0; i < count; i++) dst[at + i] = src[i]!;
}
