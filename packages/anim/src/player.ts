// 单个角色的动画播放器：把"采样 → 交叉淡入 → 受击叠加 → 世界矩阵 → 弹簧链 → 蒙皮矩阵"串成一次 update。
// 纯数学，不碰 GPU：引擎每帧拿 palette（Float32Array，16 × 关节数）写进存储缓冲即可。
//
// 时间有两种给法：
//   - update(dt)：播放器自己按 speed 推进片段时间（待机、跑步这类循环）；
//   - setTime(clipTime) 后 update(dt)：片段时间由外部给（内核时间经 warpActionTime 换算而来），
//     dt 只用来推进淡入、脉冲和弹簧。

import type { ClipData } from '@dream/format';
import {
  addPose,
  bladePoints,
  blendPoses,
  computeSkinPalette,
  computeWorldMatrices,
  copyPose,
  createPose,
  jointMask,
  sampleClip,
  socketMatrix,
} from './pose';
import type { Pose } from './pose';
import type { HumanoidRig } from './skeleton';
import { createSpringSim, resetSprings, stepSprings } from './spring';
import type { SpringSim, SpringStepOptions } from './spring';

export interface PlayOptions {
  /** 从当前姿势淡入新片段的时长（秒）。缺省 0.08；0 = 硬切 */
  fade?: number;
  /** 起始的片段时间（秒）。缺省 0 */
  time?: number;
  /** 播放速率。缺省 1。跑步循环 = 移速 × 片段时长 ÷ RUN_METRES_PER_CYCLE */
  speed?: number;
}

export interface PulseOptions {
  /** 叠加强度，缺省 1 */
  weight?: number;
  /** 只叠这些关节（名字）。缺省全身 */
  joints?: readonly string[];
  /** 参考帧的时间，缺省 0 */
  referenceTime?: number;
}

export class ClipPlayer {
  readonly rig: HumanoidRig;
  /** 当前局部姿势（淡入、叠加之后） */
  readonly pose: Pose;
  /** 模型空间关节矩阵，16 × 关节数（弹簧链已模拟） */
  readonly world: Float32Array;
  /** 蒙皮矩阵表，16 × 关节数：交给引擎的就是它 */
  readonly palette: Float32Array;
  /** 是否模拟弹簧链。缺省 true */
  springsEnabled = true;

  clip: ClipData | null = null;
  /** 当前片段时间（秒） */
  time = 0;
  speed = 1;

  private readonly springs: SpringSim;
  private readonly from: Pose;
  private readonly sampled: Pose;
  private readonly pulsePose: Pose;
  private readonly pulseRef: Pose;
  private fadeTime = 0;
  private fadeDuration = 0;
  private pulseClip: ClipData | null = null;
  private pulseTime = 0;
  private pulseWeight = 1;
  private pulseMask: Float32Array | undefined;
  private readonly socketScratch = new Float32Array(16);

  constructor(rig: HumanoidRig) {
    this.rig = rig;
    const skeleton = rig.skeleton;
    this.pose = createPose(skeleton);
    this.from = createPose(skeleton);
    this.sampled = createPose(skeleton);
    this.pulsePose = createPose(skeleton);
    this.pulseRef = createPose(skeleton);
    this.world = new Float32Array(skeleton.joints.length * 16);
    this.palette = new Float32Array(skeleton.joints.length * 16);
    this.springs = createSpringSim(rig);
    computeWorldMatrices(skeleton, this.pose, this.world);
    computeSkinPalette(skeleton, this.world, this.palette);
  }

  /** 切到一个片段：从当前姿势交叉淡入 */
  play(clip: ClipData, options: PlayOptions = {}): void {
    copyPose(this.pose, this.from);
    this.clip = clip;
    this.time = options.time ?? 0;
    this.speed = options.speed ?? 1;
    this.fadeDuration = Math.max(0, options.fade ?? 0.08);
    this.fadeTime = 0;
  }

  /** 由外部指定片段时间（例如内核时间经 warpActionTime 换算的结果）；下一次 update 不再自行推进 */
  setTime(clipTime: number): void {
    this.time = clipTime;
    this.external = true;
  }

  private external = false;

  /** 叠加一个脉冲片段（受击）：播完自动结束。叠在当前动作之上，不打断它 */
  pulse(clip: ClipData, options: PulseOptions = {}): void {
    this.pulseClip = clip;
    this.pulseTime = 0;
    this.pulseWeight = options.weight ?? 1;
    this.pulseMask = options.joints ? jointMask(this.rig.skeleton, options.joints) : undefined;
    sampleClip(this.rig.skeleton, clip, options.referenceTime ?? 0, this.pulseRef);
  }

  /** 当前片段是否已经播完（循环片段永远是 false） */
  get finished(): boolean {
    return this.clip !== null && !this.clip.loop && this.time >= this.clip.duration;
  }

  /** 传送、换场景之后调用：挂件从动画姿势重新开始，不甩飞 */
  resetSprings(): void {
    resetSprings(this.springs);
  }

  /**
   * 推进 dt 秒并算出 pose / world / palette。
   * springOptions.modelMatrix 给出角色的模型矩阵时，挂件对角色的移动和转身有惯性。
   */
  update(dt: number, springOptions: SpringStepOptions = {}): Float32Array {
    const skeleton = this.rig.skeleton;
    if (this.clip) {
      if (!this.external) this.time += dt * this.speed;
      this.external = false;
      sampleClip(skeleton, this.clip, this.time, this.sampled);
      if (this.fadeTime < this.fadeDuration) {
        this.fadeTime = Math.min(this.fadeDuration, this.fadeTime + dt);
        const w = this.fadeDuration > 0 ? this.fadeTime / this.fadeDuration : 1;
        // 平滑的权重曲线，淡入首尾不突兀
        blendPoses(this.from, this.sampled, w * w * (3 - 2 * w), this.pose);
      } else {
        copyPose(this.sampled, this.pose);
      }
    }
    if (this.pulseClip) {
      this.pulseTime += dt;
      if (this.pulseTime >= this.pulseClip.duration) {
        this.pulseClip = null;
      } else {
        sampleClip(skeleton, this.pulseClip, this.pulseTime, this.pulsePose);
        addPose(this.pose, this.pulsePose, this.pulseRef, this.pulseWeight, this.pose, this.pulseMask);
      }
    }
    computeWorldMatrices(skeleton, this.pose, this.world);
    if (this.springsEnabled) stepSprings(this.springs, skeleton, this.world, dt, springOptions);
    return computeSkinPalette(skeleton, this.world, this.palette);
  }

  /**
   * 只推进时间（片段时间、淡入、脉冲），不采样、不算矩阵、不模拟弹簧链：画面外的角色用（M3a）。
   * 回到画面里之后照常 update；中间隔了多久弹簧链都不知道，调用方应当先 resetSprings
   */
  advance(dt: number): void {
    if (this.clip) {
      if (!this.external) this.time += dt * this.speed;
      this.external = false;
      if (this.fadeTime < this.fadeDuration) this.fadeTime = Math.min(this.fadeDuration, this.fadeTime + dt);
    }
    if (this.pulseClip) {
      this.pulseTime += dt;
      if (this.pulseTime >= this.pulseClip.duration) this.pulseClip = null;
    }
  }

  /** 挂点矩阵（模型空间，16 个数）。返回的是内部缓冲，下次调用会被覆盖；要留存请传 out */
  socket(name: string, out: Float32Array = this.socketScratch): Float32Array {
    return socketMatrix(this.rig.skeleton, this.world, name, out);
  }

  /** 当前帧剑身的两个点（护手、剑尖，模型空间）：[gx, gy, gz, tx, ty, tz] */
  blade(socket = 'weapon_r', out: Float32Array = new Float32Array(6)): Float32Array {
    return bladePoints(this.rig.skeleton, this.world, socket, this.rig.blade.guard, this.rig.blade.tip, out);
  }
}

/**
 * 拖尾采样：在片段时间 [t0, t1] 之间均匀取 count 个时刻，返回每个时刻剑身的两个点
 * （护手、剑尖，模型空间），Float32Array(6 × count)。
 * 出手段一帧里剑能扫过几十度，拖尾要在两个渲染帧之间细分采样才是圆弧而不是折线。
 * 只采样片段本身（不含淡入和叠加）；角色在动时，调用方自己按各时刻的模型矩阵变换。
 */
export function sampleBladeTrail(
  rig: HumanoidRig,
  clip: ClipData,
  t0: number,
  t1: number,
  count: number,
  out: Float32Array = new Float32Array(count * 6),
  socket = 'weapon_r',
): Float32Array {
  const skeleton = rig.skeleton;
  TRAIL_POSE ??= createPose(skeleton);
  if (TRAIL_POSE.r.length !== skeleton.joints.length * 4) TRAIL_POSE = createPose(skeleton);
  if (TRAIL_WORLD.length !== skeleton.joints.length * 16) TRAIL_WORLD = new Float32Array(skeleton.joints.length * 16);
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? t0 + ((t1 - t0) * i) / (count - 1) : t1;
    sampleClip(skeleton, clip, t, TRAIL_POSE);
    computeWorldMatrices(skeleton, TRAIL_POSE, TRAIL_WORLD);
    bladePoints(skeleton, TRAIL_WORLD, socket, rig.blade.guard, rig.blade.tip, out, i * 6);
  }
  return out;
}

let TRAIL_POSE: Pose | undefined;
let TRAIL_WORLD = new Float32Array(0);
