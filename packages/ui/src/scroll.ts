// 滚动的物理：松手后的惯性（指数衰减）、拉过头的橡皮筋（拖着时越拉越沉）、回弹（临界阻尼的弹簧）。
// 纯函数加一个小状态，步长固定时结果确定，Node 里可测。长度单位 u，时间秒。

export const SCROLL = {
  /** 惯性的衰减率（每秒）：速度 × e^(−friction·t) */
  friction: 3.2,
  /** 速度低于它（u/秒）就停 */
  stopSpeed: 6,
  /** 回弹弹簧的角频率（弧度/秒），临界阻尼 */
  spring: 15,
  /** 橡皮筋的系数：拉出 d，显示 (1 − 1/(d·c/视口 + 1))·视口 */
  rubber: 0.55,
  /** 松手速度的上限（u/秒） */
  maxSpeed: 5000,
  /** 估松手速度只看最后这么久（秒）的移动 */
  velocityWindow: 0.1,
  /** 物理的最大子步长（秒） */
  substep: 1 / 120,
} as const;

/** 拉过头 over（≥ 0）时显示出来拉了多少 */
export function rubberBand(over: number, view: number, c: number = SCROLL.rubber): number {
  if (over <= 0 || view <= 0) return 0;
  return (1 - 1 / ((over * c) / view + 1)) * view;
}

const SAMPLES = 8;

export class ScrollState {
  /** 现在的位置（拉过头时可以小于 0 或大于 max） */
  offset = 0;
  /** u/秒，正 = 往后滚（内容往上走） */
  velocity = 0;
  /** 能滚多远：内容长 − 视口长，≥ 0 */
  max = 0;
  /** 视口长 */
  view = 0;
  dragging = false;
  private startOffset = 0;
  private startPointer = 0;
  private readonly sampleP = new Float64Array(SAMPLES);
  private readonly sampleT = new Float64Array(SAMPLES);
  private sampleCount = 0;
  private sampleHead = 0;

  /** 拖着、在惯性里、或者还没回到范围里 */
  get moving(): boolean {
    return this.dragging || this.velocity !== 0 || this.offset < 0 || this.offset > this.max;
  }

  /** 设范围（布局之后）：位置夹回去 */
  setBounds(content: number, view: number): void {
    this.view = view;
    this.max = Math.max(0, content - view);
    if (!this.dragging && this.velocity === 0) this.offset = Math.min(Math.max(this.offset, 0), this.max);
  }

  /** 直接滚到某处（夹在范围内，停掉惯性） */
  jump(offset: number): void {
    this.offset = Math.min(Math.max(offset, 0), this.max);
    this.velocity = 0;
  }

  /** 滚轮：直接挪，夹在范围内。返回挪动了没有 */
  wheel(delta: number): boolean {
    const before = this.offset;
    this.velocity = 0;
    this.offset = Math.min(Math.max(this.offset + delta, 0), this.max);
    return this.offset !== before;
  }

  /** 手指按下开始拖：pointer 是指针在滚动轴上的坐标（u） */
  beginDrag(pointer: number, time: number): void {
    this.dragging = true;
    this.velocity = 0;
    this.startOffset = this.offset;
    this.startPointer = pointer;
    this.sampleCount = 0;
    this.sampleHead = 0;
    this.sample(pointer, time);
  }

  dragTo(pointer: number, time: number): void {
    if (!this.dragging) return;
    const raw = this.startOffset + (this.startPointer - pointer);
    if (raw < 0) this.offset = -rubberBand(-raw, this.view);
    else if (raw > this.max) this.offset = this.max + rubberBand(raw - this.max, this.view);
    else this.offset = raw;
    this.sample(pointer, time);
  }

  /** 松手：按最后一小段的移动估速度，进入惯性 */
  endDrag(time: number): void {
    if (!this.dragging) return;
    this.dragging = false;
    let v = 0;
    if (this.sampleCount >= 2) {
      const newest = (this.sampleHead + SAMPLES - 1) % SAMPLES;
      let oldest = newest;
      for (let i = 1; i < this.sampleCount; i++) {
        const j = (newest + SAMPLES - i) % SAMPLES;
        if (this.sampleT[newest]! - this.sampleT[j]! > SCROLL.velocityWindow) break;
        oldest = j;
      }
      const dt = this.sampleT[newest]! - this.sampleT[oldest]!;
      // 松手前停住了一会儿：不甩
      if (dt > 1e-4 && time - this.sampleT[newest]! < SCROLL.velocityWindow) v = -(this.sampleP[newest]! - this.sampleP[oldest]!) / dt;
    }
    this.velocity = Math.max(-SCROLL.maxSpeed, Math.min(SCROLL.maxSpeed, v));
    if (Math.abs(this.velocity) < SCROLL.stopSpeed) this.velocity = 0;
  }

  /** 推进 dt 秒。返回之后还要不要接着推 */
  step(dt: number): boolean {
    if (this.dragging) return true;
    let left = dt;
    while (left > 1e-9 && (this.velocity !== 0 || this.offset < 0 || this.offset > this.max)) {
      const h = Math.min(left, SCROLL.substep);
      left -= h;
      const edge = this.offset < 0 ? 0 : this.offset > this.max ? this.max : null;
      if (edge !== null) {
        // 回弹：临界阻尼的弹簧（半隐式欧拉）
        const w = SCROLL.spring;
        const x = this.offset - edge;
        this.velocity += (-w * w * x - 2 * w * this.velocity) * h;
        this.offset += this.velocity * h;
        if (Math.abs(this.offset - edge) < 0.05 && Math.abs(this.velocity) < SCROLL.stopSpeed) {
          this.offset = edge;
          this.velocity = 0;
        }
      } else {
        this.offset += this.velocity * h;
        this.velocity *= Math.exp(-SCROLL.friction * h);
        if (Math.abs(this.velocity) < SCROLL.stopSpeed && this.offset >= 0 && this.offset <= this.max) this.velocity = 0;
      }
    }
    return this.moving;
  }

  private sample(p: number, t: number): void {
    this.sampleP[this.sampleHead] = p;
    this.sampleT[this.sampleHead] = t;
    this.sampleHead = (this.sampleHead + 1) % SAMPLES;
    if (this.sampleCount < SAMPLES) this.sampleCount++;
  }
}
