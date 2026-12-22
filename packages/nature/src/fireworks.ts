// 烟花：一枚弹拖着金线升上去，到顶炸开。四种花样：牡丹（一个匀的球，外红里金）、垂柳（金的，慢慢垂下来）、
// 环（斜着的一圈，中间一小团）、菊（一根根长丝）。火星沿速度方向拉成丝，颜色在一生里从一种变到另一种。
//
// 用法：const fw = createFireworks(r, [[0, 110, 0]], Math.random, (d) => 放一声响(d));  每帧 fw.update(dt, eye)。
// 只用粒子和一闪一闪的点光；亮的火星要开泛光（r.bloom）才好看。
import type { Renderer } from '@dream/engine';

type V3 = [number, number, number];
type Kind = 'peony' | 'willow' | 'ring' | 'mum';

interface Shell {
  from: V3;
  to: V3;
  t: number;
  rise: number;
  due: number;
}

const COLORS: [V3, V3][] = [
  [[1, 0.16, 0.08], [1, 0.62, 0.2]],
  [[1, 0.6, 0.18], [1, 0.2, 0.06]],
  [[0.16, 0.75, 0.5], [0.95, 0.75, 0.3]],
  [[0.3, 0.45, 1], [0.9, 0.5, 1]],
  [[1, 0.25, 0.42], [1, 0.8, 0.55]],
];

export interface Fireworks {
  update(dt: number, eye: ArrayLike<number>): void;
}

/** spots：在哪几处放（炸开的中心，米）；onBang：炸开了（离镜头多远） */
export function createFireworks(r: Renderer, spots: V3[], rnd: () => number, onBang?: (distance: number) => void): Fireworks {
  let wait = 0.4;
  const shells: Shell[] = [];
  const star = (c: V3, v: V3, col: V3, end: V3, life: number, bright: number, gravity: number, drag: number, size: number, stretch: number): void =>
    r.particles.emit({ position: c, velocity: v, life, size, sizeEnd: size * 0.45, color: [col[0] * bright, col[1] * bright, col[2] * bright, 1], colorEnd: [end[0] * bright * 0.4, end[1] * bright * 0.4, end[2] * bright * 0.4, 0], gravity, drag, additive: 1, shape: 'spark', stretch });
  const ball = (): V3 => {
    const u = rnd() * 2 - 1, t = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    return [Math.cos(t) * s, u, Math.sin(t) * s];
  };
  const burst = (c: V3, eye: ArrayLike<number>): void => {
    const roll = rnd();
    const kind: Kind = roll < 0.4 ? 'peony' : roll < 0.65 ? 'willow' : roll < 0.82 ? 'mum' : 'ring';
    const [a, b] = COLORS[Math.floor(rnd() * COLORS.length)]!;
    const big = 0.8 + rnd() * 0.5;
    const shoot = (n: number, speed: number, vary: number, col: V3, end: V3, life: number, bright: number, gravity: number, drag: number, size: number, stretch: number): void => {
      for (let i = 0; i < n; i++) {
        const d = ball(), sp = speed * big * (1 - vary * rnd());
        star(c, [d[0] * sp, d[1] * sp, d[2] * sp], col, end, life * (0.8 + rnd() * 0.4), bright, gravity, drag, size, stretch);
      }
    };
    if (kind === 'peony') {
      shoot(260, 62, 0.08, a, b, 1.9, 2.1, 5, 1.5, 0.75, 0.08);
      shoot(90, 30, 0.2, b, [1, 0.7, 0.4], 1.5, 2.2, 5, 1.5, 0.6, 0.08);
    } else if (kind === 'willow') shoot(230, 46, 0.35, [1, 0.66, 0.26], [1, 0.42, 0.1], 3.6, 1.7, 7, 1.1, 0.55, 0.3);
    else if (kind === 'mum') shoot(300, 74, 0.25, a, [1, 0.8, 0.45], 1.8, 1.9, 4, 1.7, 0.5, 0.22);
    else {
      const n = ball(), l = Math.hypot(n[0], n[2]) || 1;
      const u: V3 = [n[2] / l, 0, -n[0] / l], v: V3 = [n[1] * u[2], n[2] * u[0] - n[0] * u[2], -n[1] * u[0]];
      for (let i = 0; i < 90; i++) {
        const t = ((i + rnd() * 0.8) / 90) * Math.PI * 2, sp = 54 * big * (0.94 + rnd() * 0.12);
        star(c, [0, 1, 2].map((k) => (u[k]! * Math.cos(t) + v[k]! * Math.sin(t)) * sp) as V3, a, b, 1.6 + rnd() * 0.6, 2.1, 5, 1.4, 0.75, 0.09);
      }
      shoot(70, 20, 0.3, b, b, 1.4, 2.2, 5, 1.5, 0.6, 0.08);
    }
    // 炸开的一瞬中间白亮，云底和屋脊映一下它的颜色——不把满街的树照成一个色
    r.particles.emit({ position: c, life: 0.22, size: 7 * big, sizeEnd: 16 * big, color: [2.2, 1.9, 1.5, 0.5], colorEnd: [a[0], a[1], a[2], 0], additive: 1, shape: 'dot' });
    r.lights.flash({ position: c, color: [0.45 + 0.55 * a[0], 0.4 + 0.6 * a[1], 0.35 + 0.65 * a[2]], intensity: 0.5, radius: 280, life: 0.6 });
    onBang?.(Math.hypot(c[0] - eye[0]!, c[1] - eye[1]!, c[2] - eye[2]!));
  };
  return {
    update(dt, eye) {
      wait -= dt;
      if (wait <= 0 && spots.length > 0) {
        // 一阵一阵的：多半隔一两秒一枚，偶尔连着两三枚
        wait = rnd() < 0.25 ? 0.25 : 0.9 + rnd() * 2;
        const at = spots[Math.floor(rnd() * spots.length)]!;
        const to: V3 = [at[0] + (rnd() - 0.5) * 140, at[1] + 25 + rnd() * 80, at[2] + (rnd() - 0.5) * 140];
        shells.push({ from: [to[0] + (rnd() - 0.5) * 16, 8, to[2] + (rnd() - 0.5) * 16], to, t: 0, rise: 1.3 + rnd() * 0.4, due: 0 });
      }
      for (let i = shells.length - 1; i >= 0; i--) {
        const s = shells[i]!;
        s.t += dt;
        const k = Math.min(1, s.t / s.rise), e = 1 - (1 - k) * (1 - k); // 越升越慢
        const p = [0, 1, 2].map((q) => s.from[q]! + (s.to[q]! - s.from[q]!) * e) as V3;
        for (s.due += dt * 45; s.due >= 1; s.due--) star([p[0], p[1] - rnd() * 1.5, p[2]], [(rnd() - 0.5) * 1.5, -3 - rnd() * 3, (rnd() - 0.5) * 1.5], [1, 0.62, 0.25], [1, 0.3, 0.05], 0.35 + rnd() * 0.35, 2.4, 3, 1, 0.24, 0.1);
        if (k < 1) continue;
        shells.splice(i, 1);
        burst(s.to, eye);
      }
    },
  };
}
