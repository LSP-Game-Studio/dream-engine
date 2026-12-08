// 调色脉冲（M5 特效优化 E5）：后处理的饱和、曝光、暗角平时是场景定死的；脉冲在一小段时间里把它们往一个方向推、再回来——
// 失色的一瞬（drain）、蓄势时四周压暗（dim）、一帧的提亮（flash）。只改几个 uniform，没有脉冲时画面和原来逐像素相同。
// 同时只有一个在起作用（取此刻最强的）。这里不碰 GPU，可在 Node 里测试。时间走特效时钟。

export type GradeKind = 'drain' | 'dim' | 'flash';

export interface GradePulseOptions {
  /** drain 失色（饱和度降到三成）· dim 压暗（曝光降一些、暗角加重）· flash 提亮（曝光抬高，马上落回） */
  kind: GradeKind;
  /** 从开始到回到原样（秒） */
  life: number;
  /** 强度 0–1，缺省 1 */
  strength?: number;
}

/** 各种脉冲推到头时的量 */
export const GRADE_TUNING = {
  /** 失色：饱和度乘到多少 */
  drainSaturation: 0.3,
  /** 压暗：曝光乘到多少、暗角加多少 */
  dimExposure: 0.72,
  dimVignette: 0.35,
  /** 提亮：曝光多乘多少 */
  flashExposure: 0.5,
  /** 推上去的时间（秒；提亮没有这一段，一出现就在最亮）：不超过寿命的四分之一 */
  attack: 0.06,
} as const;

interface Live {
  kind: GradeKind;
  life: number;
  strength: number;
  age: number;
}

/** 这一刻的包络 0–1：推上去（很快）→ 先快后慢地回来 */
export function gradeEnvelope(kind: GradeKind, age: number, life: number): number {
  if (!(life > 0) || age < 0 || age >= life) return 0;
  const attack = kind === 'flash' ? 0 : Math.min(GRADE_TUNING.attack, life * 0.25);
  if (age < attack) return age / attack;
  const u = (age - attack) / Math.max(life - attack, 1e-6);
  return (1 - u) * (1 - u);
}

export class GradePulse {
  /** 整体的强度倍数（特效强度档 / "减少闪烁"：0 = 关） */
  scale = 1;
  /** 这一帧乘在曝光、饱和度上的倍数，加在暗角强度上的量（写 uniform 的那一段读） */
  exposure = 1;
  saturation = 1;
  vignette = 0;
  private readonly live: Live[] = [];

  get count(): number {
    return this.live.length;
  }

  pulse(o: GradePulseOptions): void {
    if (!(o.life > 0) || !Number.isFinite(o.life)) return;
    const strength = o.strength === undefined || !Number.isFinite(o.strength) ? 1 : Math.min(1, Math.max(0, o.strength));
    if (strength <= 0) return;
    // 攒着的不多：同时起作用的只有一个，旧的留几个够它们自己放完就行
    if (this.live.length >= 8) this.live.shift();
    this.live.push({ kind: o.kind, life: o.life, strength, age: 0 });
    this.refresh();
  }

  update(dt: number): void {
    if (this.live.length === 0) return;
    if (dt > 0) {
      let kept = 0;
      for (const p of this.live) {
        p.age += dt;
        if (p.age < p.life) this.live[kept++] = p;
      }
      this.live.length = kept;
    }
    this.refresh();
  }

  clear(): void {
    this.live.length = 0;
    this.refresh();
  }

  private refresh(): void {
    let best: Live | null = null;
    let weight = 0;
    for (const p of this.live) {
      const w = gradeEnvelope(p.kind, p.age, p.life) * p.strength;
      if (w > weight) {
        weight = w;
        best = p;
      }
    }
    const k = best === null ? 0 : weight * Math.max(0, this.scale);
    this.exposure = 1;
    this.saturation = 1;
    this.vignette = 0;
    if (best === null || k <= 0) return;
    const T = GRADE_TUNING;
    if (best.kind === 'drain') this.saturation = 1 + (T.drainSaturation - 1) * k;
    else if (best.kind === 'dim') {
      this.exposure = 1 + (T.dimExposure - 1) * k;
      this.vignette = T.dimVignette * k;
    } else this.exposure = 1 + T.flashExposure * k;
  }
}
