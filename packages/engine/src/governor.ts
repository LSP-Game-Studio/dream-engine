// 动态分辨率：画质档（quality.ts）定的是"这类设备大概撑得住多少像素"，但同一档里的设备快慢差好几倍。
// 这里看实际的帧间隔：持续掉帧（而且是显卡慢、不是主线程慢）就把 3D 的渲染分辨率降一档，有余量了再慢慢升回去。
// 界面层不受影响（它按画布的像素比画）。
//
//   输入     每帧 step(frameMs, gpuMs, cpuMs)：
//              frameMs  离上一帧多少毫秒（rAF 的间隔）
//              gpuMs    这一帧显卡花了多少毫秒；拿不到的帧给 null（隔几帧有一次就够；手机上没有 timestamp-query 时，
//                       用"提交到 queue.onSubmittedWorkDone 回来"的延迟代替）
//              cpuMs    这一帧主线程花了多少毫秒（缺省 0 = 不知道：那就不判断"主线程占满"）
//   判断     每 window 帧看一次（去掉最慢的一成：换关、存档那样的单帧卡顿不算）：
//            降  平均间隔超过目标的 slow 倍、显卡时间（有的话）超过目标的 0.6、主线程没占满这一帧（占满了降分辨率也没用），
//                连着 downWindows 个窗口 → 比例 × stepDown
//            升  间隔在目标的 1.06 倍以内、显卡时间（有的话）不到目标的一半，连着 upWindows 个窗口 → 比例 ÷ stepUp（不超过 1）；
//                升上去马上又掉帧的，退回升之前的比例、记成上限，过 backoff 个窗口（每失败一次翻倍，最多 maxBackoff）才再试——
//                不在两档之间来回抖。升上去之后稳了三个窗口，这次升才算成，退避的等待回到 backoff
//            改完比例之后的头一个窗口不算（渲染目标重建的那一下）；间隔 ≤ 0 或 > 250 毫秒的帧（切后台回来）作废这个窗口
//   目标     缺省 60 帧 / 秒的 16.7 毫秒。高刷屏不追 120。屏幕本身更慢（30Hz 的省电模式）时间隔长但显卡时间短：不降。
//            没有显卡时间可用时只能看间隔，30Hz 的屏会被一路降到底——所以尽量喂 gpuMs
//   比例     1 = 画质档给的分辨率；最低 minScale（缺省 0.5）。换算成像素比在 quality.ts 的 sceneRatio / applyQuality
// 纯逻辑：不读时钟、不碰渲染器、不碰 DOM 和 GPU。同样的输入出同样的结果（单测照这个写）。step 每帧不分配内存（窗口是定长数组）

export interface GovernorConfig {
  /** 目标帧时间（毫秒） */
  target: number;
  /** 一个窗口多少帧 */
  window: number;
  /** 平均间隔超过 target × slow 算掉帧 */
  slow: number;
  /** 连着几个窗口掉帧才降 */
  downWindows: number;
  /** 连着几个窗口有余量才升 */
  upWindows: number;
  /** 降一次乘多少 */
  stepDown: number;
  /** 升一次除以多少 */
  stepUp: number;
  /** 比例的下限 */
  minScale: number;
  /** 升失败之后第一次等多少个窗口再试；每失败一次翻倍，最多 maxBackoff 个窗口 */
  backoff: number;
  maxBackoff: number;
}

export const GOVERNOR: Readonly<GovernorConfig> = {
  target: 1000 / 60,
  window: 45,
  slow: 1.22,
  downWindows: 2,
  upWindows: 8,
  stepDown: 0.84,
  stepUp: 0.92,
  minScale: 0.5,
  backoff: 40,
  maxBackoff: 800,
};

export interface GovernorState {
  scale: number;
  /** 降过几次、升过几次 */
  downs: number;
  ups: number;
  /** 最近一个窗口的平均帧间隔、主线程每帧、显卡每帧（毫秒；还没有 = 0 / null） */
  interval: number;
  cpu: number;
  gpu: number | null;
}

export class ResolutionGovernor {
  readonly cfg: Readonly<GovernorConfig>;
  scale = 1;
  downs = 0;
  ups = 0;
  interval = 0;
  cpu = 0;
  gpu: number | null = null;
  /** 关掉时 step 什么都不做、比例不动 */
  enabled = true;
  /** 上一次 step 有没有改比例（改了由调用方重新套画质） */
  changed = false;

  private readonly iv: Float64Array;
  private ivN = 0;
  private cpuSum = 0;
  private gpuSum = 0;
  private gpuN = 0;
  private slowRun = 0;
  private fastRun = 0;
  /** 升到过、马上又掉帧的那个比例：到它为止不再往上试，直到 wait 个窗口过去 */
  private ceiling = 1;
  private wait = 0;
  private backoffNow: number;
  /** 上一次改比例是升、还没稳住（这时候掉帧算"升失败"）；升之前的比例；升之后稳了几个窗口 */
  private justRaised = false;
  private raisedFrom = 1;
  private steady = 0;
  /** 改完比例之后头一个窗口不算 */
  private skip = 0;

  constructor(cfg: Partial<GovernorConfig> = {}) {
    this.cfg = { ...GOVERNOR, ...cfg };
    this.iv = new Float64Array(Math.max(1, Math.floor(this.cfg.window)));
    this.backoffNow = this.cfg.backoff;
  }

  /** 重新开始（换画质档时）：比例回 1，历史清掉 */
  reset(): void {
    this.scale = 1;
    this.changed = false;
    this.clearWindow();
    this.slowRun = this.fastRun = 0;
    this.ceiling = 1;
    this.wait = 0;
    this.backoffNow = this.cfg.backoff;
    this.justRaised = false;
    this.raisedFrom = 1;
    this.steady = 0;
    this.skip = 0;
  }

  /** 喂一帧，返回此刻的比例（0–1）。是否改了看 changed */
  step(frameMs: number, gpuMs: number | null = null, cpuMs = 0): number {
    this.changed = false;
    if (!this.enabled) return this.scale;
    if (!(frameMs > 0) || frameMs > 250) {
      this.clearWindow();
      return this.scale;
    }
    this.iv[this.ivN++] = frameMs;
    this.cpuSum += Number.isFinite(cpuMs) && cpuMs > 0 ? cpuMs : 0;
    if (gpuMs !== null && Number.isFinite(gpuMs) && gpuMs >= 0) {
      this.gpuSum += gpuMs;
      this.gpuN++;
    }
    if (this.ivN < this.iv.length) return this.scale;
    this.judge();
    return this.scale;
  }

  state(): GovernorState {
    return { scale: this.scale, downs: this.downs, ups: this.ups, interval: this.interval, cpu: this.cpu, gpu: this.gpu };
  }

  private clearWindow(): void {
    this.ivN = 0;
    this.cpuSum = this.gpuSum = 0;
    this.gpuN = 0;
  }

  private judge(): void {
    // 去掉最慢的一成再平均：单帧的卡顿不是显卡撑不住（原地排序：窗口反正要清空）
    const n = this.ivN;
    this.iv.sort();
    const keep = Math.max(1, Math.floor(n * 0.9));
    let sum = 0;
    for (let i = 0; i < keep; i++) sum += this.iv[i]!;
    const avg = sum / keep;
    const cpu = this.cpuSum / n;
    const gpu = this.gpuN > 0 ? this.gpuSum / this.gpuN : null;
    this.clearWindow();
    this.interval = avg;
    this.cpu = cpu;
    this.gpu = gpu;
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    if (this.wait > 0) this.wait--;
    const c = this.cfg;
    const late = avg > c.target * c.slow;
    // 掉帧是不是显卡的事：有显卡时间就看它（屏幕本身慢的时候间隔长、显卡时间短：不降）
    const slow = late && (gpu === null || gpu > c.target * 0.6);
    // 主线程占满了这一帧：降分辨率救不了
    const cpuBound = cpu > avg * 0.7;
    if (slow && !cpuBound) {
      this.fastRun = 0;
      this.steady = 0;
      this.slowRun++;
      if (this.slowRun >= c.downWindows && this.scale > c.minScale + 1e-6) {
        if (this.justRaised) {
          // 刚升上来就掉帧：回到升之前的比例，它就是上限；过一阵再试，一次比一次久
          this.scale = Math.max(c.minScale, this.raisedFrom);
          this.ceiling = this.scale;
          this.wait = this.backoffNow;
          this.backoffNow = Math.min(c.maxBackoff, this.backoffNow * 2);
        } else this.scale = Math.max(c.minScale, this.scale * c.stepDown);
        this.justRaised = false;
        this.slowRun = 0;
        this.downs++;
        this.skip = 1;
        this.changed = true;
      }
      return;
    }
    this.slowRun = 0;
    if (!late) {
      this.steady++;
      if (this.justRaised && this.steady >= 3) {
        this.justRaised = false;
        this.backoffNow = c.backoff;
      }
    }
    const roomy = avg <= c.target * 1.06 && (gpu === null || gpu < c.target * 0.5);
    if (!roomy || this.scale >= 1 - 1e-6) {
      this.fastRun = 0;
      return;
    }
    this.fastRun++;
    const next = Math.min(1, this.scale / c.stepUp);
    const blocked = this.wait > 0 && next > this.ceiling + 1e-6;
    if (this.fastRun < c.upWindows || blocked) return;
    this.raisedFrom = this.scale;
    this.scale = next;
    this.fastRun = 0;
    this.steady = 0;
    this.justRaised = true;
    this.ups++;
    this.skip = 1;
    this.changed = true;
  }
}

/** 建一个动态分辨率的调节器；options 盖过 GOVERNOR 里的缺省 */
export function createGovernor(options: Partial<GovernorConfig> = {}): ResolutionGovernor {
  return new ResolutionGovernor(options);
}
