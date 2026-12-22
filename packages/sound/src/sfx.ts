// 几样现成的声音：钟、弓弦、箭上靶、挥杖、击球、起火、鼓、打更、鸡鸣、喝彩、烟花。都是 synth.ts 的音和噪声拼的，照着改就能拼新的。
import { noise, tone } from './synth';

export const sfx = {
  /** 烟花炸开，离人 d 米：声音晚到，远的只剩低低的一声闷响，近的后面还有一阵噼啪 */
  bang(d: number): void {
    const near = Math.min(1, 220 / Math.max(120, d)), at = d / 340;
    noise(70 + 60 * near, 0.6, 0.34 * near, 0.004, 0.7, at, 'lowpass');
    tone(58, 0.22 * near, 0.004, 0.5, at, 'sine', 0.5);
    if (near > 0.4) for (let i = 0; i < 9; i++) noise(2600 + Math.random() * 2400, 1.5, 0.018 * near, 0.001, 0.03, at + 0.35 + Math.random() * 0.8);
  },
  /** 大铜钟：几组不成整数倍的分音，低的响得久，两两差一点点所以"嗡——嗡——"地颤 */
  bell(): void {
    const f = 92;
    for (const [k, g, d] of [[1, 0.5, 14], [1.006, 0.32, 14], [2.02, 0.3, 9], [2.41, 0.24, 7], [3.02, 0.16, 5], [3.04, 0.1, 5], [4.13, 0.12, 3], [5.45, 0.08, 1.8], [6.8, 0.06, 1.1]] as const) tone(f * k, g, 0.006, d);
    noise(420, 1.2, 0.5, 0.003, 0.16);
  },
  twang(): void {
    tone(190, 0.22, 0.002, 0.16, 0, 'triangle', 0.7);
    noise(2600, 0.8, 0.16, 0.004, 0.14);
  },
  thud(): void {
    tone(130, 0.5, 0.002, 0.13, 0, 'sine', 0.5);
    noise(700, 1, 0.3, 0.002, 0.07);
  },
  swish(): void {
    noise(900, 0.9, 0.22, 0.09, 0.16);
  },
  knock(): void {
    tone(760, 0.4, 0.001, 0.07, 0, 'triangle', 0.6);
    tone(310, 0.4, 0.001, 0.1);
    noise(1800, 1.5, 0.25, 0.001, 0.04);
  },
  whoosh(): void {
    noise(320, 0.6, 0.4, 0.12, 0.9);
    noise(1400, 0.5, 0.08, 0.2, 0.9);
  },
  /** 大鼓：皮面往下一沉的低音，带一点木腔 */
  drum(hard = 1): void {
    tone(98, 0.75 * hard, 0.002, 0.42, 0, 'sine', 0.55);
    tone(171, 0.22 * hard, 0.002, 0.16, 0, 'sine', 0.7);
    noise(340, 0.8, 0.3 * hard, 0.002, 0.08);
  },
  /** 更夫：两声梆子一声锣 */
  watch(): void {
    for (const at of [0, 0.42]) { tone(880, 0.05, 0.001, 0.09, at, 'triangle', 0.8); tone(1340, 0.025, 0.001, 0.05, at); }
    for (const [f, g, d] of [[310, 0.05, 2.6], [447, 0.035, 2], [623, 0.025, 1.5], [902, 0.012, 0.9]] as const) tone(f, g, 0.01, d, 1.2);
  },
  /** 场边叫好：几十个人参差不齐的一声 */
  cheer(): void {
    for (let i = 0; i < 18; i++) noise(480 + Math.random() * 900, 5, 0.09, 0.12 + Math.random() * 0.2, 0.7 + Math.random() * 0.8, Math.random() * 0.35);
    for (let i = 0; i < 4; i++) tone(74, 0.5, 0.003, 0.22, i * 0.16, 'sine', 0.6);
  },
  /** 鸡鸣 */
  rooster(): void {
    for (const [f, at, d, b] of [[620, 0, 0.16, 1.15], [760, 0.2, 0.14, 1.1], [880, 0.4, 0.75, 0.62]] as const) tone(f, 0.02, 0.03, d, at, 'sawtooth', b);
  },
};
