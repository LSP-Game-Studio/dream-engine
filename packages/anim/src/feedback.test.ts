// 程序化反馈层：确定性、有界、落到精确的静止、相位连续、演完的标记、写进调用方给的输出、绕身兵器的排布。
import { describe, expect, it } from 'vitest';
import {
  clampBodyPose,
  composeBodyMatrix,
  createBodyPose,
  createFeedbackBody,
  createGait,
  createHitReact,
  createLife,
  createMagnet,
  createOrbit,
  createSpring,
  hitBody,
  killBody,
  punch,
  resetBodyPose,
  spawnBody,
  stepFeedbackBody,
  stepGait,
  stepHit,
  stepLife,
  stepMagnet,
  stepOrbit,
  stepSpring,
  aimSlot,
  kickSlot,
  swingSlot,
  windupBody,
  releaseBody,
  LIFE_DURATION,
} from './feedback';
import type { BodyPose, DeathStyle, GaitStyle } from './feedback';

const STYLES: GaitStyle[] = ['walk', 'hop', 'waddle', 'float', 'scuttle', 'charge'];
const DT = 1 / 60;

/** 带种子的伪随机（mulberry32） */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function snapshot(p: BodyPose): number[] {
  return [p.x, p.y, p.z, p.sxx, p.sxz, p.szz, p.sy, p.scale, p.tiltX, p.tiltZ, p.pivotY, p.yaw, p.flash, p.visible];
}

/** 一段随机的输入：速度忽快忽慢、常常急转，隔几帧挨一下，偶尔前摇 / 扑出 */
function runRandom(style: GaitStyle, seed: number, frames: number, each: (p: BodyPose, frame: number) => void): void {
  const r = rng(seed);
  const fb = createFeedbackBody(style, { size: 0.8 });
  let vx = 0;
  let vz = 0;
  for (let f = 0; f < frames; f++) {
    if (r() < 0.05) {
      const a = r() * Math.PI * 2;
      const sp = r() * 9;
      vx = Math.sin(a) * sp;
      vz = Math.cos(a) * sp;
    }
    if (r() < 0.02) {
      vx = 0;
      vz = 0;
    }
    if (r() < 0.15) hitBody(fb.hit, r() - 0.5, r() - 0.5, r() * 3);
    if (r() < 0.01) windupBody(fb.act, 0.2 + r(), r() - 0.5, r() - 0.5);
    if (r() < 0.01) releaseBody(fb.act, r() - 0.5, r() - 0.5, r() * 2);
    // 帧长也在变（卡顿、顿帧）
    const dt = r() < 0.05 ? 0 : r() < 0.05 ? 0.1 : DT;
    each(stepFeedbackBody(fb, vx, vz, dt), f);
  }
}

describe('弹簧', () => {
  it('临界阻尼不冲过，落到精确的目标', () => {
    const s = createSpring(0);
    let max = 0;
    for (let i = 0; i < 300; i++) max = Math.max(max, stepSpring(s, 1, 3, 1, DT));
    expect(max).toBeLessThanOrEqual(1);
    expect(s.x).toBe(1);
    expect(s.v).toBe(0);
  });

  it('欠阻尼冲过再回来，最后也落到精确的目标', () => {
    const s = createSpring(0);
    let max = 0;
    for (let i = 0; i < 600; i++) max = Math.max(max, stepSpring(s, 1, 4, 0.3, DT));
    expect(max).toBeGreaterThan(1.2);
    expect(s.x).toBe(1);
    expect(s.v).toBe(0);
  });

  it('过阻尼、大 dt 都稳定', () => {
    const s = createSpring(5);
    stepSpring(s, 0, 2, 2.5, 10);
    expect(Math.abs(s.x)).toBeLessThan(1e-3);
    const t = createSpring(5);
    stepSpring(t, 0, 30, 0.2, 1);
    expect(Number.isFinite(t.x)).toBe(true);
    expect(Math.abs(t.x)).toBeLessThan(5);
  });

  it('一帧分两半走和一次走结果相同（解析解）', () => {
    const a = createSpring(1);
    const b = createSpring(1);
    a.v = b.v = -3;
    stepSpring(a, 0, 4, 0.4, 0.1);
    stepSpring(b, 0, 4, 0.4, 0.05);
    stepSpring(b, 0, 4, 0.4, 0.05);
    expect(a.x).toBeCloseTo(b.x, 10);
    expect(a.v).toBeCloseTo(b.v, 9);
  });

  it('punch 有界', () => {
    const s = createSpring();
    for (let i = 0; i < 100; i++) punch(s, 0.3, 5, 0.5, 7);
    expect(s.x).toBe(0.5);
    expect(s.v).toBe(7);
  });
});

describe('确定性和有界', () => {
  for (const style of STYLES) {
    it(`${style}：同样的输入得到同样的输出；缩放、位移有界`, () => {
      const a: number[][] = [];
      runRandom(style, 7, 2000, (p) => a.push(snapshot(p)));
      let f = 0;
      runRandom(style, 7, 2000, (p) => {
        expect(snapshot(p)).toEqual(a[f++]);
        for (const v of snapshot(p)) expect(Number.isFinite(v)).toBe(true);
        // 平面缩放的两个主轴、竖直缩放
        const m = (p.sxx + p.szz) / 2;
        const r = Math.hypot((p.sxx - p.szz) / 2, p.sxz);
        expect(m - r).toBeGreaterThan(0.03);
        expect(m + r).toBeLessThan(2.2);
        expect(p.sy).toBeGreaterThan(0.03);
        expect(p.sy).toBeLessThan(2.2);
        expect(Math.hypot(p.x, p.z)).toBeLessThan(0.8);
        expect(p.y).toBeGreaterThanOrEqual(-1e-9);
        expect(p.y).toBeLessThan(0.8);
        expect(Math.hypot(p.tiltX, p.tiltZ)).toBeLessThan(1.6);
        expect(Math.abs(p.flash)).toBeLessThanOrEqual(1);
      });
    });
  }

  it('几帧里连挨十下，压扁有界、推开有界，之后不抖', () => {
    const h = createHitReact();
    const p = createBodyPose();
    for (let i = 0; i < 10; i++) {
      hitBody(h, 1, 0.2 * i, 3);
      resetBodyPose(p);
      stepHit(h, DT * 0.3, p);
      expect(p.sxx).toBeGreaterThan(0.4);
      expect(Math.hypot(p.x, p.z)).toBeLessThanOrEqual(0.141);
    }
    // 之后单调地收（不来回跳）：相邻帧位移的变化不会突然换号很多次
    let flips = 0;
    let last = 0;
    let prevX = 0;
    for (let i = 0; i < 120; i++) {
      resetBodyPose(p);
      stepHit(h, DT, p);
      const d = p.x - prevX;
      if (i > 1 && Math.sign(d) !== Math.sign(last) && Math.abs(d) > 1e-6) flips++;
      last = d;
      prevX = p.x;
    }
    expect(flips).toBeLessThanOrEqual(1);
  });
});

describe('静止', () => {
  for (const style of STYLES) {
    it(`${style}：跑一阵、挨几下、再停下，落回精确的静止`, () => {
      const fb = createFeedbackBody(style);
      for (let i = 0; i < 120; i++) stepFeedbackBody(fb, 3, 1, DT);
      hitBody(fb.hit, 1, 0, 1);
      for (let i = 0; i < 30; i++) stepFeedbackBody(fb, -2, 3, DT);
      windupBody(fb.act, 0.3, 0, 1);
      for (let i = 0; i < 20; i++) stepFeedbackBody(fb, 0, 0, DT);
      releaseBody(fb.act);
      let p = fb.pose;
      for (let i = 0; i < 60 * 8; i++) p = stepFeedbackBody(fb, 0, 0, DT);
      if (style === 'float') {
        // 飘着的一直在浮：只有 y、sy、sxx、szz 在动，别的都静止
        expect([p.x, p.z, p.sxz, p.tiltX, p.tiltZ, p.yaw, p.flash]).toEqual([0, 0, 0, 0, 0, 0, 0]);
      } else {
        expect(snapshot(p)).toEqual(snapshot(createBodyPose()));
      }
    });
  }
});

describe('相位连续', () => {
  for (const style of ['walk', 'waddle', 'scuttle'] as GaitStyle[]) {
    it(`${style}：速度突变时输出没有跳变`, () => {
      const g = createGait(style);
      const p = createBodyPose();
      let prev: number[] | null = null;
      const deltas: number[] = [];
      for (let i = 0; i < 600; i++) {
        const sp = i < 150 ? 1 : i < 300 ? 4 : i < 450 ? 0.5 : 2.5;
        resetBodyPose(p);
        stepGait(g, sp, 0, DT, p);
        // 只看相位驱动的量（倾斜里还有对加速度的反应，换速度时本来就该动）
        const s = [p.y, p.sy, p.yaw];
        let d = 0;
        if (prev) for (let k = 0; k < s.length; k++) d = Math.max(d, Math.abs(s[k]! - prev[k]!));
        deltas.push(d);
        prev = s;
      }
      // 换速度的那几帧，每帧的变化不比全速稳定走（第 200–300 帧）时大：相位没有重置、没有跳
      const steady = Math.max(...deltas.slice(200, 300));
      for (const k of [150, 300, 450]) {
        for (let f = k; f < k + 6; f++) expect(deltas[f]!).toBeLessThanOrEqual(steady * 1.15 + 1e-4);
      }
    });
  }

  it('相位只按走过的路程累加', () => {
    const a = createGait('walk');
    const b = createGait('walk');
    const p = createBodyPose();
    for (let i = 0; i < 60; i++) stepGait(a, 2, 0, DT, p);
    for (let i = 0; i < 120; i++) stepGait(b, 1, 0, DT, p);
    // 速度经过同样的平滑，路程接近：相位差很小
    expect(Math.abs(a.phase - b.phase)).toBeLessThan(0.05);
  });

  it('hop：离地时间随速度变长，落地压扁、起跳拉长', () => {
    const air = (speed: number): number => {
      const g = createGait('hop');
      const p = createBodyPose();
      for (let i = 0; i < 120; i++) stepGait(g, speed, 0, DT, p);
      return g.hopDur;
    };
    expect(air(3)).toBeGreaterThan(air(1.5));
    const g = createGait('hop');
    const p = createBodyPose();
    let minSy = 1;
    let maxSy = 1;
    for (let i = 0; i < 240; i++) {
      resetBodyPose(p);
      stepGait(g, 2.5, 0, DT, p);
      minSy = Math.min(minSy, p.sy);
      maxSy = Math.max(maxSy, p.sy);
    }
    expect(minSy).toBeLessThan(0.8);
    expect(maxSy).toBeGreaterThan(1.1);
  });
});

describe('出生和死亡', () => {
  it('每种都在规定的时间内演完，死完是 gone 且看不见', () => {
    const styles: DeathStyle[] = ['pop', 'shrink', 'squashFlat', 'flyAway'];
    for (const s of styles) {
      const l = createLife();
      killBody(l, s, 1, 0, 1);
      const p = createBodyPose();
      let frames = 0;
      while (!stepLife(l, DT, resetBodyPose(p))) {
        frames++;
        expect(frames).toBeLessThan(200);
      }
      expect(l.state).toBe('gone');
      expect(p.visible).toBe(0);
      expect(frames * DT).toBeLessThanOrEqual(LIFE_DURATION[s] + DT);
    }
    for (const s of ['pop', 'drop'] as const) {
      const l = createLife();
      spawnBody(l, s);
      const p = createBodyPose();
      let maxScale = 0;
      let frames = 0;
      while (!stepLife(l, DT, resetBodyPose(p))) {
        maxScale = Math.max(maxScale, p.scale);
        frames++;
        expect(frames).toBeLessThan(200);
      }
      expect(l.state).toBe('alive');
      if (s === 'pop') expect(maxScale).toBeGreaterThan(1.05);
      // 演完之后的一帧是原样
      resetBodyPose(p);
      stepLife(l, DT, p);
      expect(snapshot(p)).toEqual(snapshot(createBodyPose()));
    }
  });

  it('flyAway 顺着方向飞', () => {
    const l = createLife();
    killBody(l, 'flyAway', 0, -2, 1);
    const p = createBodyPose();
    for (let i = 0; i < 20; i++) stepLife(l, DT, resetBodyPose(p));
    expect(p.z).toBeLessThan(-0.5);
    expect(Math.abs(p.x)).toBeLessThan(1e-9);
  });
});

describe('合成矩阵', () => {
  it('静止的姿态 = 平移 · 绕 Y 转 · 缩放', () => {
    const m = new Float32Array(16);
    composeBodyMatrix(createBodyPose(), 1, 2, 3, Math.PI / 2, 2, m);
    // 面朝 +X：局部 +Z 变成 +X
    expect(m[8]).toBeCloseTo(2, 6);
    expect(m[10]).toBeCloseTo(0, 6);
    expect(m[5]).toBeCloseTo(2, 6);
    expect([m[12], m[13], m[14], m[15]]).toEqual([1, 2, 3, 1]);
  });

  it('倾斜让上方朝 (tiltX, tiltZ) 倒；绕支点转时支点不动', () => {
    const p = createBodyPose();
    p.tiltX = 0.3;
    p.pivotY = 0.5;
    const m = new Float32Array(16);
    composeBodyMatrix(p, 0, 0, 0, 0, 1, m);
    expect(m[4]).toBeCloseTo(Math.sin(0.3), 6);
    expect(m[5]).toBeCloseTo(Math.cos(0.3), 6);
    // 支点 (0, 0.5, 0) 映射到自己
    const px = m[4]! * 0.5 + m[12]!;
    const py = m[5]! * 0.5 + m[13]!;
    expect(px).toBeCloseTo(0, 6);
    expect(py).toBeCloseTo(0.5, 6);
  });

  it('沿任意水平方向的压扁：那个方向变短，垂直方向不变', () => {
    const p = createBodyPose();
    const d = Math.SQRT1_2;
    p.sxx += -0.5 * d * d;
    p.sxz += -0.5 * d * d;
    p.szz += -0.5 * d * d;
    const m = new Float32Array(16);
    composeBodyMatrix(p, 0, 0, 0, 0, 1, m);
    const along = [m[0]! * d + m[8]! * d, m[2]! * d + m[10]! * d];
    const across = [m[0]! * d - m[8]! * d, m[2]! * d - m[10]! * d];
    expect(Math.hypot(along[0]!, along[1]!)).toBeCloseTo(0.5, 6);
    expect(Math.hypot(across[0]!, across[1]!)).toBeCloseTo(1, 6);
  });

  it('叠爆了的缩放被收回范围', () => {
    const p = createBodyPose();
    p.sxx = -3;
    p.szz = 9;
    p.sy = -1;
    clampBodyPose(p);
    expect(p.sxx).toBeGreaterThan(0);
    expect(p.szz).toBeLessThanOrEqual(3);
    expect(p.sy).toBeGreaterThan(0);
  });

  it('每帧的路径写进调用方的对象（同一个引用）', () => {
    const fb = createFeedbackBody('walk');
    const a = stepFeedbackBody(fb, 1, 0, DT);
    const b = stepFeedbackBody(fb, 1, 0, DT);
    expect(a).toBe(b);
    expect(a).toBe(fb.pose);
    const p = createBodyPose();
    expect(stepGait(fb.gait, 1, 0, DT, p)).toBe(p);
    expect(stepHit(fb.hit, DT, p)).toBe(p);
  });
});

describe('绕身的兵器', () => {
  const spacing = (o: ReturnType<typeof createOrbit>, n: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = o.slots[i]!.angle;
      const b = o.slots[(i + 1) % n]!.angle;
      let d = (b - a) % (Math.PI * 2);
      if (d < 0) d += Math.PI * 2;
      out.push(d);
    }
    return out;
  };

  it('均匀排开；数目变了平滑滑到新的位置，最后又均匀', () => {
    const o = createOrbit(8);
    for (let i = 0; i < 60; i++) stepOrbit(o, 0, 0, 0, 5, DT);
    for (const d of spacing(o, 5)) expect(d).toBeCloseTo((Math.PI * 2) / 5, 6);
    let worstJump = 0;
    let prev = o.slots.slice(0, 5).map((s) => [s.x, s.z]);
    for (let i = 0; i < 180; i++) {
      stepOrbit(o, 0, 0, 0, 6, DT);
      for (let k = 0; k < 5; k++) {
        const s = o.slots[k]!;
        worstJump = Math.max(worstJump, Math.hypot(s.x - prev[k]![0]!, s.z - prev[k]![1]!));
      }
      prev = o.slots.slice(0, 5).map((s) => [s.x, s.z]);
    }
    // 滑过去而不是跳过去（跳的话一帧就是半米以上）
    expect(worstJump).toBeLessThan(0.12);
    for (const d of spacing(o, 6)) expect(d).toBeCloseTo((Math.PI * 2) / 6, 4);
    for (const s of o.slots.slice(0, 6)) expect(Math.hypot(s.x, s.z)).toBeCloseTo(0.9, 4);
    expect(o.slots[6]!.active).toBe(false);
  });

  it('瞄准时挪向目标那边，但不越过相邻格的一半；朝向对着目标', () => {
    const o = createOrbit(6);
    for (let i = 0; i < 6; i++) aimSlot(o, i, 5, 0);
    for (let i = 0; i < 240; i++) stepOrbit(o, 0, 0, 0, 6, DT);
    const step = (Math.PI * 2) / 6;
    for (let i = 0; i < 6; i++) {
      const s = o.slots[i]!;
      let off = (s.angle - step * i) % (Math.PI * 2);
      if (off > Math.PI) off -= Math.PI * 2;
      if (off < -Math.PI) off += Math.PI * 2;
      expect(Math.abs(off)).toBeLessThanOrEqual(step / 2 + 1e-6);
      expect(Math.cos(s.yaw - Math.atan2(5 - s.x, 0 - s.z))).toBeGreaterThan(0.999);
    }
    // 离目标最近的那格（角度 π/2 附近的第 1、2 格）在 +X 那边
    expect(o.slots[1]!.x).toBeGreaterThan(0.8);
  });

  it('挥出去到目标再回来；后坐沿枪管往后再回来', () => {
    const o = createOrbit(2);
    for (let i = 0; i < 30; i++) stepOrbit(o, 0, 0, 0, 2, DT);
    swingSlot(o, 0, 0, 3, 0.3);
    let far = 0;
    for (let i = 0; i < 30; i++) {
      stepOrbit(o, 0, 0, 0, 2, DT);
      far = Math.max(far, o.slots[0]!.z);
    }
    expect(far).toBeGreaterThan(2.5);
    expect(far).toBeLessThanOrEqual(3 + 1e-6);
    expect(o.slots[0]!.swinging).toBe(false);
    for (let i = 0; i < 60; i++) stepOrbit(o, 0, 0, 0, 2, DT);
    expect(o.slots[0]!.z).toBeCloseTo(0.9, 3);
    kickSlot(o, 1, 1);
    let back = 0;
    for (let i = 0; i < 20; i++) {
      stepOrbit(o, 0, 0, 0, 2, DT);
      back = Math.max(back, o.slots[1]!.z + 0.9);
    }
    expect(back).toBeGreaterThan(0.05);
    expect(back).toBeLessThan(0.3);
  });
});

describe('拾取物', () => {
  it('朝会动的目标越吸越快，绝不越过', () => {
    const m = createMagnet(5, 0, 0);
    let tx = 0;
    let prevD = Infinity;
    let frames = 0;
    let prevSpeed = 0;
    while (!stepMagnet(m, tx, 0.5, 0, DT)) {
      tx += 0.02;
      // 目标往这边动，距离单调变小（速度在长）
      const d = Math.hypot(m.x - tx, m.y - 0.5, m.z);
      expect(d).toBeLessThan(prevD + 0.02 + 1e-9);
      expect(m.speed).toBeGreaterThanOrEqual(prevSpeed);
      prevSpeed = m.speed;
      prevD = d;
      frames++;
      expect(frames).toBeLessThan(200);
    }
    expect([m.x, m.y, m.z]).toEqual([tx, 0.5, 0]);
  });

  it('目标往外跑时也不越过（每帧最多走到目标）', () => {
    const m = createMagnet(0, 0, 0);
    m.speed = 1000;
    stepMagnet(m, 0.1, 0, 0, DT);
    expect(m.x).toBe(0.1);
    expect(m.done).toBe(true);
  });
});

describe('绕身的兵器：举起来再砸下去（lift）', () => {
  it('前两成举到 lift 那么高，砸到底的时候贴地、正好伸到目标，然后回到原来的高度；lift = 0 时高度不变', () => {
    const o = createOrbit(1, { radius: 1, height: 0.9, bob: 0 });
    stepOrbit(o, 0, 0, 0, 1, 1 / 60);
    const base = o.slots[0]!.y;
    swingSlot(o, 0, 0, 3, 0.4, 0, 1.2);
    let top = -Infinity;
    let low = Infinity;
    let lowAt = 0;
    let pitchAtLow = 0;
    for (let i = 1; i <= 24; i++) {
      stepOrbit(o, 0, 0, 0, 1, 0.4 / 24);
      const s = o.slots[0]!;
      top = Math.max(top, s.y);
      if (s.y < low) {
        low = s.y;
        lowAt = i / 24;
        pitchAtLow = s.pitch;
      }
    }
    expect(top).toBeGreaterThan(base + 1.0);
    expect(low).toBeLessThan(0.2);
    expect(low).toBeGreaterThan(0);
    expect(lowAt).toBeGreaterThan(0.3);
    expect(lowAt).toBeLessThan(0.45);
    expect(pitchAtLow).toBeLessThan(-0.5); // 往前栽
    stepOrbit(o, 0, 0, 0, 1, 1 / 60);
    expect(o.slots[0]!.swinging).toBe(false);
    expect(o.slots[0]!.y).toBeCloseTo(base, 3);

    const flat = createOrbit(1, { radius: 1, height: 0.9, bob: 0 });
    stepOrbit(flat, 0, 0, 0, 1, 1 / 60);
    swingSlot(flat, 0, 0, 3, 0.4);
    for (let i = 0; i < 24; i++) {
      stepOrbit(flat, 0, 0, 0, 1, 0.4 / 24);
      expect(flat.slots[0]!.y).toBeCloseTo(base, 6);
    }
  });
});
