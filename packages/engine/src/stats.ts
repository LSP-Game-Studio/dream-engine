// 渲染器的读数（renderer.stats）和热身的记录（renderer.warmLog）：类型，以及建管线、传贴图时记的那几笔账。
export interface RenderStats {
  /** 上一帧 render() 在 CPU 上花的时间，毫秒 */
  cpuMs: number;
  /** 上一次读回来的 GPU 帧时间，毫秒；不支持 timestamp-query 时为 null */
  gpuMs: number | null;
  /** 最近一次读回来的 GPU 帧时间的原始值（gpuMs 是平滑过的，量 99 分位和最慢一帧要用这个）；还没读到为 null */
  gpuSampleMs: number | null;
  /** 最近一次读回来的各遍的显卡时间（毫秒）：shadow（开了级联时第 1 张起是 shadow1、shadow2……）/ main / composite / bloom / distort / final，那一帧没跑的遍没有这一项。
   *  一遍的时间按"它的结尾 − 上一遍的结尾"算，各遍加起来是整帧；上一遍收尾的活（多重采样的解析）算在下一遍头上。创建选项 passTiming 开着才有，否则为 null */
  gpuPassMs: Record<string, number> | null;
  /** 到现在读回来过多少次 GPU 帧时间（读回是异步的，不是每帧都有；压测页靠它知道 gpuSampleMs 是不是新的一个） */
  gpuSamples: number;
  drawCalls: number;
  /** 其中阴影遍的绘制次数（2026-11-20：手机上查每帧的绘制花在哪；阴影关着为 0） */
  shadowDraws: number;
  /** 主遍画出的实例数（剔除后） */
  instances: number;
  shadowInstances: number;
  triangles: number;
  particles: number;
  trailVertices: number;
  /** 这一帧画出的地面标记数 */
  marks: number;
  /** 伤害数字的字形实例数 */
  floatGlyphs: number;
  /** 头顶血条数（含隐藏的） */
  bars: number;
  /** 这一帧画的贴图标签数（头顶的名字、状态字、台词气泡……交给显卡画的那些） */
  labels: number;
  /** 这一帧画的图片精灵数（sprites.ts） */
  sprites: number;
  /** 这一帧生效的点光盏数 */
  pointLights: number;
  /** 这一帧画了剪影的实例数（登记过、在画面里的；被挡住多少由深度测试决定） */
  silhouettes: number;
  /** 其中"被别的角色挡住也出剪影"、排在所有角色之后画的实例数（不算在 silhouettes 里） */
  silhouettesOver: number;
  /** 薄料那一遍这一帧画了几次（材质的 sheer；0 = 那一遍没跑） */
  sheers: number;
  /** 这一帧画出的残影数（按实例） */
  ghosts: number;
  /** 这一帧画出的光束数 */
  beams: number;
  // —— M5 特效优化 ——
  /** 这一帧在场的笔触数（贴图带子：斩痕、冲击环、沿线的一笔） */
  strokes: number;
  /** 这一帧画了几个扭曲精灵（0 = 扭曲那一遍没跑） */
  distorts: number;
  /** 带状特效（拖尾 + 光束 + 笔触）的顶点数 */
  ribbonVertices: number;
  /** 在场的贴花数（算在 marks 里） */
  decals: number;
  /** 这一帧画出来的投影贴花数（decals.ts，按镜头剔除之后） */
  projected: number;
  /** 这一帧画出来的特效网格数（fxmesh.ts） */
  fxMeshes: number;
  /**
   * 粒子过度绘制的估计：所有粒子的面积之和 ÷ 屏幕面积（按相机到注视点的距离把米换成像素；1 = 铺满一屏）。
   * 预算见 M5 特效优化 §2.4（≤ 1.5），客户端的预算调度读它
   */
  particleOverdraw: number;
  /** 水面这一帧画了几个三角形（0 = 没画：没有水、关了、管线还没编好） */
  waterTriangles: number;
  // —— 热身的读数（2026-11-20：手机首进卡顿；真机回传时看"卡的那一帧是不是在现编管线、现传贴图"） ——
  /** 上一次 render 以来新建的管线数（网格的各遍、固定的几条、生成 mip 的） */
  newPipelines: number;
  /** 到现在一共建了多少条管线 */
  pipelines: number;
  /** 此刻还在编译（createRenderPipelineAsync 没回来）的管线数 */
  pendingPipelines: number;
  /** 上一次 render 以来传上去的贴图字节数（模型贴图、特效图集、伤害数字和标签的图集、地形） */
  uploadBytes: number;
  /** 到现在一共传了多少贴图字节 */
  uploadTotal: number;
}

/** 热身的一笔记录（renderer.warmLog）：什么时候（performance.now 毫秒）建了哪条管线 / 传了多少贴图 */
export interface WarmEvent {
  at: number;
  kind: 'pipeline' | 'upload';
  key: string;
  bytes?: number;
}

/** 全是零的一份读数（Renderer.stats 的初值） */
export function createRenderStats(): RenderStats {
  return {
    cpuMs: 0,
    gpuMs: null,
    gpuSampleMs: null,
    gpuPassMs: null,
    gpuSamples: 0,
    drawCalls: 0,
    shadowDraws: 0,
    instances: 0,
    shadowInstances: 0,
    triangles: 0,
    particles: 0,
    trailVertices: 0,
    marks: 0,
    floatGlyphs: 0,
    bars: 0,
    labels: 0,
    sprites: 0,
    pointLights: 0,
    silhouettes: 0,
    silhouettesOver: 0,
    sheers: 0,
    ghosts: 0,
    beams: 0,
    strokes: 0,
    distorts: 0,
    ribbonVertices: 0,
    decals: 0,
    projected: 0,
    fxMeshes: 0,
    particleOverdraw: 0,
    waterTriangles: 0,
    newPipelines: 0,
    pipelines: 0,
    pendingPipelines: 0,
    uploadBytes: 0,
    uploadTotal: 0,
  };
}

/** 热身的计数（stats 的 newPipelines … uploadTotal、warmLog）：渲染器和它的各个部分建管线、传贴图时都记到这里 */
export class WarmCounter {
  private frameNewPipelines = 0;
  private frameUploadBytes = 0;
  private readonly warmEvents: WarmEvent[] = [];

  constructor(private readonly stats: RenderStats) {}

  /** 记一笔：新建了一条管线 */
  notePipeline(key: string): void {
    this.stats.pipelines++;
    this.frameNewPipelines++;
    this.pushWarm({ at: performance.now(), kind: 'pipeline', key });
  }

  /** 记一笔：传了 bytes 字节的贴图 */
  noteUpload(key: string, bytes: number): void {
    this.stats.uploadTotal += bytes;
    this.frameUploadBytes += bytes;
    // 标签图集每帧传一小块：只记大于 64 KB 的（零碎的不进日志，字节数照算）
    if (bytes >= 65536) this.pushWarm({ at: performance.now(), kind: 'upload', key, bytes });
  }

  private pushWarm(e: WarmEvent): void {
    this.warmEvents.push(e);
    if (this.warmEvents.length > 96) this.warmEvents.shift();
  }

  /** 现有记录的一份拷贝（新的在后）：Renderer.warmLog 用 */
  events(): readonly WarmEvent[] {
    return this.warmEvents.slice();
  }

  /** 每帧 render 时调一次：把上一次 render 以来的两个数写进 stats，然后清零 */
  endFrame(): void {
    this.stats.newPipelines = this.frameNewPipelines;
    this.stats.uploadBytes = this.frameUploadBytes;
    this.frameNewPipelines = 0;
    this.frameUploadBytes = 0;
  }
}
