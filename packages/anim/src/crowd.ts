// 人群的共享姿势：同一个片段按相位分成 K 档，每帧每档只采样一次、算一份蒙皮矩阵，同档的所有角色共用。
// 几百上千个只放一两个循环片段的小怪（割草的后几波），逐个采样、逐个算矩阵、逐个上传是 CPU 上的大头；
// 分档之后这部分只和 K 有关，和人数无关。代价：同档的角色动作完全同步（K = 16 时肉眼看不出来）。
//
// 接引擎的做法（不用改渲染器）：每档建一个不画的蒙皮实例当"矩阵的持有者"，角色都 sharePaletteWith 它：
//   const holders = bank.palettes().map(() => { const h = r.addSkinned(mesh, { jointCount }); h.visible = false; return h; });
//   const body = r.addSkinned(mesh, { sharePaletteWith: holders[bank.bucketOf(相位秒数)], tint });
//   每帧：bank.update(t); holders.forEach((h, i) => h.setPalette(bank.palette(i)));
// 持有者先建（关节矩阵挨在一起，每帧只传 K 份）、不随角色删掉（删掉持有者，它那份关节矩阵会被别人分走）。
// 一个角色换片段 / 换档 = 删掉实例按新的持有者重建（sharePaletteWith 只在建的时候给）。
import type { ClipData, SkeletonData } from '@dream/format';
import { computeSkinPalette, computeWorldMatrices, createPose, sampleClip } from './pose';
import type { Pose } from './pose';

export class PhaseBank {
  readonly skeleton: SkeletonData;
  readonly clip: ClipData;
  /** 档数 */
  readonly count: number;
  readonly jointCount: number;
  /** K 份蒙皮矩阵首尾相接：16 × 关节数 × K */
  readonly data: Float32Array;
  /** 上一次 update 的片段时间（第 0 档的） */
  time = 0;

  private readonly views: Float32Array[] = [];
  private readonly pose: Pose;
  private readonly world: Float32Array;

  constructor(skeleton: SkeletonData, clip: ClipData, count = 16) {
    if (!(count >= 1)) throw new Error(`档数要 ≥ 1，给的是 ${count}`);
    this.skeleton = skeleton;
    this.clip = clip;
    this.count = Math.floor(count);
    this.jointCount = skeleton.joints.length;
    const n = this.jointCount * 16;
    this.data = new Float32Array(n * this.count);
    for (let i = 0; i < this.count; i++) this.views.push(this.data.subarray(i * n, (i + 1) * n));
    this.pose = createPose(skeleton);
    this.world = new Float32Array(n);
    this.update(0);
  }

  /** 第 i 档相对第 0 档超前的片段时间（秒）：均匀铺满一个周期 */
  offsetOf(bucket: number): number {
    return (this.clip.duration * bucket) / this.count;
  }

  /** 相位（超前的片段时间，秒；可以是任意实数，按周期折回）落在哪一档：取最近的 */
  bucketOf(offset: number): number {
    const d = this.clip.duration;
    if (d <= 0) return 0;
    const m = offset % d;
    const t = m < 0 ? m + d : m;
    return Math.round((t / d) * this.count) % this.count;
  }

  /** 第 i 档的蒙皮矩阵（data 的一段视图，下次 update 被覆盖） */
  palette(bucket: number): Float32Array {
    return this.views[bucket]!;
  }

  /** 全部 K 份的视图（顺序同档号） */
  palettes(): readonly Float32Array[] {
    return this.views;
  }

  /** 把第 0 档放到片段时间 time，其余档依次超前 offsetOf(i)；每档采样一次、算一份蒙皮矩阵 */
  update(time: number): Float32Array {
    this.time = time;
    for (let i = 0; i < this.count; i++) {
      sampleClip(this.skeleton, this.clip, time + this.offsetOf(i), this.pose);
      computeWorldMatrices(this.skeleton, this.pose, this.world);
      computeSkinPalette(this.skeleton, this.world, this.views[i]!);
    }
    return this.data;
  }
}
