// 导入后处理：逐帧贴地、交叉淡化循环、渐变到参考姿势、参考片段的写法。片段都是在标准骨架上现搭的，不依赖 NPZ。
import { describe, expect, it } from 'vitest';
import type { ClipData, JointTracks, Quat, Vec3 } from '@dream/format';
import { buildHumanoid, computeWorldMatrices, createPose, defaultProportions, qAxisAngle, qMul, qNormalize, sampleClip } from '@dream/anim';
import { clipToJson } from './output';
import {
  ARM_SLACK,
  LIFT_SPREAD,
  blendLoop,
  blendToPose,
  crossfadeLoop,
  frameTimes,
  groundProbes,
  liftPerFrame,
  lowestPerFrame,
  lowestPoint,
  type PoseRef,
} from './post';
import { groundOf, parsePoseRefSpec, poseRefFromJson } from './run';

const DEG = Math.PI / 180;
const FPS = 30;
const std = buildHumanoid().skeleton;
const idx = (n: string): number => std.joints.findIndex((j) => j.name === n);
const HIPS = idx('hips');
const probes = groundProbes(std);

interface Frame {
  /** 关节名 → 在静止旋转上再转的局部旋转（父空间里左乘） */
  rot?: Record<string, Quat>;
  /** 髋相对静止位置的位移 */
  move?: Vec3;
}

/** 按帧搭一段标准骨架上的片段：除 root 和手指以外每个关节都有旋转轨，髋有平移轨 */
function clipOf(frames: Frame[], loop = false): ClipData {
  const n = frames.length;
  const times = new Float32Array(n).map((_, f) => f / FPS);
  const tracks: JointTracks[] = [];
  std.joints.forEach((j, i) => {
    if (i === 0 || /^(fingers|thumb)_/.test(j.name)) return;
    const r = new Float32Array(n * 4);
    frames.forEach((fr, f) => {
      const extra = fr.rot?.[j.name];
      r.set(extra ? qNormalize(qMul(extra, j.rest.r)) : j.rest.r, f * 4);
    });
    const jt: JointTracks = { joint: i, r: { times, values: r } };
    if (i === HIPS) {
      const t = new Float32Array(n * 3);
      frames.forEach((fr, f) => {
        const m = fr.move ?? [0, 0, 0];
        t.set([j.rest.t[0] + m[0], j.rest.t[1] + m[1], j.rest.t[2] + m[2]], f * 3);
      });
      jt.t = { times, values: t };
    }
    tracks.push(jt);
  });
  return { name: 'synth', duration: (n - 1) / FPS, loop, tracks, markers: [] };
}

const hipsY = (clip: ClipData, f: number): number => clip.tracks.find((t) => t.joint === HIPS)!.t!.values[f * 3 + 1]!;
const quatAt = (clip: ClipData, joint: number, f: number): number[] => Array.from(clip.tracks.find((t) => t.joint === joint)!.r!.values.subarray(f * 4, f * 4 + 4));
/** 两个四元数之间的夹角（度），不管符号 */
const angle = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  // 半角的正弦用差向量的长度算（acos 在 1 附近精度不够，float32 的四元数会量出百分之几度）
  const sign = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]! < 0 ? -1 : 1;
  const d = Math.hypot(a[0]! - sign * b[0]!, a[1]! - sign * b[1]!, a[2]! - sign * b[2]!, a[3]! - sign * b[3]!);
  return (4 * Math.asin(Math.min(1, d / 2))) / DEG;
};

describe('接触点', () => {
  it('身体的关节不许陷、手臂许陷 ARM_SLACK；最低点按 y + slack 算', () => {
    expect(probes.find((p) => p.joint === idx('hand_l'))!.slack).toBe(ARM_SLACK);
    expect(probes.find((p) => p.joint === idx('head'))!.slack).toBe(0);
    expect(probes.filter((p) => p.knee).length).toBe(2);
    // 每个关节都是单位旋转、在 y = 1；左手放到 y = −0.05：陷得没超过 8 厘米，最低点是 0.03
    const world = new Float32Array(std.joints.length * 16);
    const put = (j: number, y: number): void => world.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1], j * 16);
    std.joints.forEach((_, j) => put(j, 1));
    put(idx('hand_l'), -0.05);
    expect(lowestPoint(world, probes).y).toBeCloseTo(0.03, 6);
    put(idx('hand_l'), -0.12);
    expect(lowestPoint(world, probes).y).toBeCloseTo(-0.04, 6);
  });
});

describe('逐帧贴地', () => {
  // 2 秒：0.6–1.2 秒髋往下沉 12 厘米（像跪地时膝盖陷进地面），其余站着
  const sink = (f: number): number => (f >= 18 && f <= 36 ? -0.12 * Math.sin(((f - 18) / 18) * Math.PI) : 0);
  const clip = clipOf(Array.from({ length: 61 }, (_, f) => ({ move: [0, sink(f), 0] as Vec3 })));

  it('陷下去的帧抬到地面上，只抬不压，离得远的帧不动', () => {
    const before = lowestPerFrame(std, clip, probes);
    expect(Math.min(...before.map((l) => l.y))).toBeLessThan(-0.1);
    const { clip: out, lift } = liftPerFrame(std, clip);
    const after = lowestPerFrame(std, out, probes);
    for (const l of after) expect(l.y).toBeGreaterThan(-1e-4);
    for (let f = 0; f < 61; f++) expect(hipsY(out, f)).toBeGreaterThanOrEqual(hipsY(clip, f) - 1e-7);
    expect(lift.max).toBeGreaterThan(0.1);
    expect(lift.max).toBeLessThan(0.15);
    // 抹平的窗口 ±0.15 秒（扩一次、平均一次：最远影响到两个窗口外）
    const w = Math.round(LIFT_SPREAD * FPS);
    const touched = (f: number): boolean => Math.abs(hipsY(out, f) - hipsY(clip, f)) > 1e-7;
    for (let f = 0; f < 61; f++) if (f < 18 - 2 * w || f > 36 + 2 * w) expect(touched(f), `第 ${f} 帧`).toBe(false);
    expect(lift.frames).toBeLessThan(61);
    // 原片段没被改
    expect(hipsY(clip, 27)).toBeCloseTo(std.joints[HIPS]!.rest.t[1] - 0.12, 5);
  });

  it('没陷的片段原样返回；循环片段按首尾相接抹平，最后一帧仍等于第 0 帧', () => {
    const still = clipOf([{}, {}, {}]);
    expect(liftPerFrame(std, still).clip).toBe(still);
    // 沉在第 0 帧附近的循环片段：抬起来的那一段要绕到结尾
    const n = 40;
    const loop = clipOf(
      Array.from({ length: n + 1 }, (_, f) => {
        const d = Math.min(f, n - f);
        return { move: [0, d < 4 ? -0.08 * (1 - d / 4) : 0, 0] as Vec3 };
      }),
      true,
    );
    const { clip: out } = liftPerFrame(std, loop);
    expect(hipsY(out, n)).toBe(hipsY(out, 0));
    expect(hipsY(out, n - 3)).toBeGreaterThan(hipsY(loop, n - 3) + 0.01);
  });
});

describe('循环', () => {
  /** 脊柱绕 X 前后晃（度）、髋左右晃（米） */
  const sway = (n: number, period: number, amp = 25): ClipData =>
    clipOf(
      Array.from({ length: n + 1 }, (_, f) => ({
        rot: { spine: qAxisAngle([1, 0, 0], amp * Math.sin((2 * Math.PI * f) / period) * DEG) },
        move: [0.1 * Math.sin((2 * Math.PI * f) / period), 0, 0] as Vec3,
      })),
    );
  const spine = idx('spine');

  it('交叉淡化：短一个窗口，最后一帧 = 第 0 帧，窗口之后的帧照原样，接缝处一步不比原动作的一步大多少', () => {
    const src = sway(60, 23); // 60 段、晃的周期 23 帧：首尾差半个多周期，往第 0 帧插值会"缩"
    const out = crossfadeLoop(src, 0.3, FPS);
    const k = 9;
    expect(out.loop).toBe(true);
    expect(out.duration).toBeCloseTo(src.duration - k / FPS, 5);
    const L = frameTimes(out).length - 1;
    expect(L).toBe(60 - k);
    expect(quatAt(out, spine, L)).toEqual(quatAt(out, spine, 0));
    expect(hipsY(out, L)).toBe(hipsY(out, 0));
    for (let f = k + 1; f < L; f++) expect(quatAt(out, spine, f)).toEqual(quatAt(src, spine, f));
    // 原动作每一帧最多转多少；淡化之后（含接缝 L-1 → L）每一步不超过它的 1.5 倍
    let step = 0;
    for (let f = 1; f <= 60; f++) step = Math.max(step, angle(quatAt(src, spine, f - 1), quatAt(src, spine, f)));
    for (let f = 1; f <= L; f++) expect(angle(quatAt(out, spine, f - 1), quatAt(out, spine, f))).toBeLessThan(step * 1.5);
  });

  it('本来就是周期动作（周期 = 输出长度）时交叉淡化逐帧不变：不缩；老办法在同一段里缩了', () => {
    const src = sway(60, 51);
    const out = crossfadeLoop(src, 0.3, FPS);
    for (let f = 0; f <= 51; f++) expect(angle(quatAt(out, spine, f), quatAt(src, spine, f))).toBeLessThan(0.01);
  });

  it('结尾正晃到最大时：老办法把那一截压向第 0 帧（缩），交叉淡化的那一截仍晃得开', () => {
    // 2.25 个周期：结尾在最大处，第 0 帧在正中
    const amp = (c: ClipData, a: number, b: number): number => Math.max(...Array.from({ length: b - a + 1 }, (_, i) => angle(quatAt(c, spine, a + i), std.joints[spine]!.rest.r)));
    const old = blendLoop(sway(60, 60 / 2.25), 0.3, FPS);
    const cross = crossfadeLoop(sway(60, 60 / 2.25), 0.3, FPS);
    const orig = sway(60, 60 / 2.25);
    expect(amp(orig, 51, 60)).toBeGreaterThan(24);
    expect(amp(old, 55, 60)).toBeLessThan(15);
    expect(amp(cross, 0, 9)).toBeGreaterThan(amp(old, 51, 60) + 3);
  });
});

describe('渐变到参考姿势', () => {
  // 站着、右臂前举的 2 秒片段
  const standing = clipOf(Array.from({ length: 61 }, (_, f) => ({ rot: { upperarm_r: qAxisAngle([1, 0, 0], -(40 + f) * DEG) } })));
  // 参考：仰面躺平（髋绕 X 转 −90°，髋落到离地 0.12 米），头歪一下；放在一段 1 秒的片段的第 0.5 秒
  const restHipsY = std.joints[HIPS]!.rest.t[1];
  const lying: Frame = { rot: { hips: qAxisAngle([1, 0, 0], -90 * DEG), head: qAxisAngle([0, 1, 0], 30 * DEG) }, move: [0, 0.12 - restHipsY, 0] };
  const refClip = clipOf(Array.from({ length: 31 }, () => lying));
  const ref = (duration: number, time = 0.5): PoseRef => ({ clip: refClip, skeleton: std, time, duration, label: 'lying' });
  const pose = createPose(std);
  const refPose = sampleClip(std, refClip, 0.5, createPose(std));

  it('开头渐变：第一帧逐值等于参考姿势，渐变之后的帧不动', () => {
    const { clip, report } = blendToPose(std, standing, ref(0.5), 'in');
    sampleClip(std, clip, 0, pose);
    for (let j = 0; j < std.joints.length; j++) {
      expect(angle(pose.r.subarray(j * 4, j * 4 + 4), refPose.r.subarray(j * 4, j * 4 + 4)), std.joints[j]!.name).toBeLessThan(1e-3);
    }
    for (let c = 0; c < 3; c++) expect(pose.t[HIPS * 3 + c]).toBeCloseTo(refPose.t[HIPS * 3 + c]!, 6);
    expect(report.frames).toBe(15);
    for (let f = 15; f < 61; f++) expect(quatAt(clip, idx('upperarm_r'), f)).toEqual(quatAt(standing, idx('upperarm_r'), f));
    for (let f = 15; f < 61; f++) expect(hipsY(clip, f)).toBe(hipsY(standing, f));
    // 原片段没被改
    expect(hipsY(standing, 0)).toBeCloseTo(restHipsY, 6);
  });

  it('躺 ↔ 站：渐变那一段不陷进地面（只线性插髋高的话会陷）', () => {
    const lowRef = lowestPoint(computeWorldMatrices(std, refPose), probes).y;
    const lowStand = lowestPerFrame(std, standing, probes);
    const { clip, report } = blendToPose(std, standing, ref(0.5), 'in');
    const lows = lowestPerFrame(std, clip, probes);
    for (let f = 0; f < 15; f++) expect(lows[f]!.y, `第 ${f} 帧`).toBeGreaterThan(Math.min(lowRef, lowStand[f]!.y) - 1e-4);
    expect(report.maxRaise).toBeGreaterThan(0.03);
    // 对照：不做离地高度修正（髋高按同一个权重线性插）的中间那一帧陷进地面
    const naive = clipOf([
      {
        rot: { hips: qAxisAngle([1, 0, 0], -45 * DEG), upperarm_r: qAxisAngle([1, 0, 0], -40 * DEG) },
        move: [0, (0.12 - restHipsY) / 2, 0],
      },
    ]);
    expect(lowestPerFrame(std, naive, probes)[0]!.y).toBeLessThan(-0.03);
  });

  it('结尾渐变：最后一帧是参考姿势；片段里没有轨道的关节补一条；两头加起来比片段长时报错', () => {
    const noHead = { ...standing, tracks: standing.tracks.filter((t) => t.joint !== idx('head')) };
    const { clip } = blendToPose(std, noHead, ref(0.4), 'out');
    const head = clip.tracks.find((t) => t.joint === idx('head'));
    expect(head?.r).toBeDefined();
    sampleClip(std, clip, clip.duration, pose);
    expect(angle(pose.r.subarray(idx('head') * 4, idx('head') * 4 + 4), refPose.r.subarray(idx('head') * 4, idx('head') * 4 + 4))).toBeLessThan(1e-3);
    expect(angle(pose.r.subarray(HIPS * 4, HIPS * 4 + 4), refPose.r.subarray(HIPS * 4, HIPS * 4 + 4))).toBeLessThan(1e-3);
    // 开头那一帧头还是静止姿势
    sampleClip(std, clip, 0, pose);
    expect(angle(pose.r.subarray(idx('head') * 4, idx('head') * 4 + 4), std.joints[idx('head')]!.rest.r)).toBeLessThan(1e-3);
    expect(() => blendToPose(std, standing, ref(3), 'in')).toThrow(/比片段/);
  });

  it('朝向差：参考姿势的髋转了 60° 时报出来', () => {
    const turned = clipOf([{ rot: { hips: qAxisAngle([0, 1, 0], 60 * DEG) } }, { rot: { hips: qAxisAngle([0, 1, 0], 60 * DEG) } }]);
    const { report } = blendToPose(std, standing, { clip: turned, skeleton: std, time: 0, duration: 0.3 }, 'in');
    expect(report.yaw).toBeCloseTo(60, 1);
  });

  it('参考片段在另一副骨架上（矮一号）：按关节名重定向过去，第一帧骨方向一样', () => {
    const short = buildHumanoid({ ...defaultProportions(), height: 1.55 }).skeleton;
    const { clip } = blendToPose(short, retargetToShort(short), ref(0.3), 'in');
    const w = computeWorldMatrices(short, sampleClip(short, clip, 0, createPose(short)));
    const h = idx('hips') * 16;
    // 髋的 +Y（往头的方向）躺平后指向 −Z（仰面，头朝后）
    const up: Vec3 = [w[h + 4]!, w[h + 5]!, w[h + 6]!];
    expect(up[2]).toBeLessThan(-0.95);
  });

  /** 标准骨架上的站姿片段搬到矮骨架上（同名关节，静止旋转相同，平移不同） */
  function retargetToShort(short: typeof std): ClipData {
    return { ...standing, tracks: standing.tracks.map((t) => (t.joint === HIPS ? { ...t, t: { times: t.t!.times, values: t.t!.values.map((v, i) => (i % 3 === 1 ? short.joints[HIPS]!.rest.t[1] : v)) } } : t)) };
  }
});

describe('命令行的写法', () => {
  it('--blend-in：<文件>@<秒|end>:<时长>，文件名里可以有 @ 和盘符', () => {
    expect(parsePoseRefSpec('D:/a@b/knockdown.json@end:0.3')).toEqual({ file: 'D:/a@b/knockdown.json', time: 'end', duration: 0.3 });
    expect(parsePoseRefSpec('stance.json@1.25:0.2')).toEqual({ file: 'stance.json', time: 1.25, duration: 0.2 });
    for (const bad of ['stance.json', 'stance.json@1', 'stance.json@x:0.2', 'stance.json@1:0', '@1:0.2', 'a.json@1:2:3']) expect(() => parsePoseRefSpec(bad)).toThrow(/要写成/);
  });

  it('片段文件 → 参考姿势：kind 不查、end 是片段时长、超出时长报错', () => {
    const json = JSON.parse(JSON.stringify(clipToJson(clipOf([{}, {}, {}, {}]), std, undefined, 'other-game-clip')));
    const r = poseRefFromJson(json, std, 'end', 0.2);
    expect(r.time).toBeCloseTo(0.1, 5);
    expect(r.duration).toBe(0.2);
    expect(() => poseRefFromJson(json, std, 5, 0.2)).toThrow(/没有第 5 秒/);
  });

  it('--ground clip|per-frame|follow|none，--no-ground 盖过它', () => {
    const f = (m: Record<string, string>) => (k: string): string | undefined => m[k];
    expect(groundOf(f({}))).toBe(true);
    expect(groundOf(f({ ground: 'per-frame' }))).toBe('per-frame');
    expect(groundOf(f({ ground: 'none' }))).toBe(false);
    expect(groundOf(f({ ground: 'per-frame', 'no-ground': 'true' }))).toBe(false);
    expect(groundOf(f({ ground: 'follow' }))).toBe('follow');
    expect(() => groundOf(f({ ground: 'frame' }))).toThrow(/clip \/ per-frame \/ follow \/ none/);
  });
});
