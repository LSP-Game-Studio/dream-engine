import { describe, expect, it } from 'vitest';
import { LabelSystem } from './labels';
import { LABEL_INSTANCE_FLOATS } from './shaders';

const noop = (): void => undefined;

describe('贴图标签（Node 里没有画布：只分格子、记实例）', () => {
  it('同一个键缓存着：第二次取是同一个，不重画', () => {
    const sys = new LabelSystem(256);
    let drawn = 0;
    const draw = (): void => {
      drawn++;
    };
    const a = sys.sprite('a', 40, 12, draw);
    const b = sys.sprite('a', 40, 12, draw);
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(sys.cached).toBe(1);
    // Node 里没有画布：不调 draw
    expect(drawn).toBe(0);
  });

  it('像素比换了：换一格按新的像素比画，大小跟着变', () => {
    const sys = new LabelSystem(256);
    const a = sys.sprite('a', 40, 12, noop)!;
    expect([a.pw, a.ph]).toEqual([40, 12]);
    sys.ratio = 1.5;
    const b = sys.sprite('a', 40, 12, noop)!;
    expect(b).not.toBe(a);
    expect(a.dead).toBe(true);
    expect([b.pw, b.ph]).toEqual([60, 18]);
  });

  it('实例：层按 order 叠（大的在后），偏移按像素比取整、图集坐标归一化；作废的不画', () => {
    const sys = new LabelSystem(256);
    sys.ratio = 2;
    const top = sys.layer(20);
    const bottom = sys.layer(10);
    const s1 = sys.sprite('x', 10, 5, noop)!;
    const s2 = sys.sprite('y', 8, 4, noop)!;
    top.begin();
    bottom.begin();
    top.put(s1, 1, 2, 3, -5.2, -10, 0.5);
    bottom.put(s2, 4, 5, 6, 0, 0);
    const b = sys.build();
    expect(b.count).toBe(2);
    expect(b.dirty).toBe(true);
    // 先画 order 小的那一层
    expect(Array.from(b.data.subarray(0, 4))).toEqual([4, 5, 6, 1]);
    const o = LABEL_INSTANCE_FLOATS;
    expect(Array.from(b.data.subarray(o, o + 8))).toEqual([1, 2, 3, 0.5, -10, -20, 20, 10]);
    expect(b.data[o + 10]).toBeCloseTo((s1.ax + 20) / 256);
    // 没动过：不脏
    expect(sys.build().dirty).toBe(false);
    // 这一帧重来：只放一个
    top.begin();
    bottom.begin();
    top.put(s1, 0, 0, 0, 0, 0);
    expect(sys.build().count).toBe(1);
  });

  it('屏幕坐标的（putScreen）：锚点直接是左上角的画布像素（CSS 像素 × 像素比、取整），不透明度取负当记号', () => {
    const sys = new LabelSystem(256);
    sys.ratio = 2;
    const l = sys.layer(0);
    const s = sys.sprite('s', 10, 5, noop)!;
    l.begin();
    l.putScreen(s, 100.3, 40.6, 0.75);
    l.put(s, 1, 2, 3, 0, 0, 0.5);
    const b = sys.build();
    expect(b.count).toBe(2);
    expect(Array.from(b.data.subarray(0, 8))).toEqual([201, 81, 0, -0.75, 0, 0, 20, 10]);
    // 投影的那一个照旧
    expect(b.data[LABEL_INSTANCE_FLOATS + 3]).toBe(0.5);
    // 不透明度为 0 的不放
    l.begin();
    l.putScreen(s, 0, 0, 0);
    expect(sys.build().count).toBe(0);
  });

  it('图集满了：丢掉最近两帧没用到的、重排；还放不下就加大一档（到上限为止）', () => {
    const sys = new LabelSystem(64);
    sys.maxSize = 128;
    // 64 × 64 的图集，一格 30 × 30（加缝 32）：放得下四个
    const old = ['a', 'b', 'c', 'd'].map((k) => sys.sprite(k, 30, 30, noop)!);
    expect(old.every((s) => s !== null)).toBe(true);
    // 过了好几帧，只有 d 还在用
    for (let i = 0; i < 3; i++) sys.build();
    sys.sprite('d', 30, 30, noop);
    const e = sys.sprite('e', 30, 30, noop);
    expect(e).not.toBeNull();
    expect(sys.repacks).toBe(1);
    expect(old[0]!.dead).toBe(true);
    expect(old[3]!.dead).toBe(false);
    expect(sys.size).toBe(64);
    // 这一帧里一口气要五个：重排也放不下 → 加大到 128
    const many = ['f', 'g', 'h', 'i'].map((k) => sys.sprite(k, 30, 30, noop));
    expect(many.every((s) => s !== null)).toBe(true);
    expect(sys.size).toBe(128);
    expect(sys.version).toBe(1);
    // 比上限还大的：不画
    expect(sys.sprite('huge', 200, 10, noop)).toBeNull();
  });

  describe('留着不用的（retain，界面层的用法）', () => {
    // 64 × 64 的图集、不许加大；一格 18 × 10（加缝 20 × 12）：一层三格、五层，一共十五格
    const make = (max = 64): LabelSystem => {
      const sys = new LabelSystem(64);
      sys.maxSize = max;
      sys.retain = true;
      sys.reuseSlots = true;
      sys.trackRects = true;
      return sys;
    };
    const fill = (sys: LabelSystem, n: number) =>
      Array.from({ length: n }, (_, i) => {
        const s = sys.sprite(`k${i}`, 18, 10, noop)!;
        s.pinned = true;
        return s;
      });

    it('release 之后再取同一个键：同一张、不画；过了很多帧也一样（不挤掉）', () => {
      const sys = make();
      const [a] = fill(sys, 1);
      sys.release('k0');
      expect([a!.pinned, a!.dead, sys.idleCount]).toEqual([false, false, 1]);
      for (let i = 0; i < 10; i++) sys.build();
      const paints = sys.paints;
      expect(sys.sprite('k0', 18, 10, noop)).toBe(a);
      expect([sys.paints - paints, sys.hits, sys.idleCount]).toEqual([0, 1, 0]);
    });

    it('满了：先挤掉最久没用的留着的、腾出来的格子并起来给新的；活着的一个不动；不加大、不重排', () => {
      const sys = make();
      const all = fill(sys, 15);
      // 先放下 k1、k0（同一层相邻的两格），再放下最下面一层的 k14，然后 k14 又拿回去、再放下：它变成最近用过的
      sys.release('k1');
      sys.release('k0');
      sys.release('k14');
      sys.sprite('k14', 18, 10, noop);
      sys.release('k14');
      // 38 宽要 40：先挤 k1（腾出 20，不够），再挤 k0（和 k1 的并成 40，够了），k14 还留着
      const w = sys.sprite('w', 38, 10, noop)!;
      expect([w.ax, w.ay]).toEqual([0, 0]);
      expect([sys.evictions, all[0]!.dead, all[1]!.dead, all[14]!.dead]).toEqual([2, true, true, false]);
      expect(all.slice(2).every((s) => !s.dead)).toBe(true);
      expect([sys.size, sys.repacks, sys.grows, sys.idleCount]).toEqual([64, 0, 0, 1]);
    });

    it('整层空出来的架子：相邻的并成一层给更高的用（低的一层装不下高的）', () => {
      const sys = make();
      fill(sys, 15);
      for (let i = 0; i < 6; i++) sys.release(`k${i}`);
      // 高 20：没有这么高的架子、底下也没地方；挤掉头两层的六张后两层并起来（10 + 缝 2 + 10 = 22）
      const tall = sys.sprite('tall', 50, 20, noop)!;
      expect(tall).not.toBeNull();
      expect([tall.ax, tall.ay, sys.evictions, sys.repacks, sys.grows]).toEqual([0, 0, 6, 0, 0]);
    });

    it('钉住的从不挤掉：全是活着的、到了上限放不下就不画（不重排掉谁）', () => {
      const sys = make();
      const all = fill(sys, 15);
      expect(sys.sprite('extra', 18, 10, noop)).toBeNull();
      expect(all.every((s) => !s.dead)).toBe(true);
      expect(sys.evictions).toBe(0);
    });

    it('留着的挤光了还放不下：加大一档，旧的位置不变、不重画，只记新画的那一块', () => {
      const sys = make(128);
      const all = fill(sys, 15);
      const pos = all.map((s) => [s.ax, s.ay]);
      sys.release('k3');
      sys.damageRects.length = 0;
      const paints = sys.paints;
      const big = sys.sprite('big', 60, 30, noop)!;
      expect(big).not.toBeNull();
      expect([sys.size, sys.version, sys.grows, sys.repacks, sys.damageFull]).toEqual([128, 1, 1, 0, false]);
      // 先挤了留着的 k3（没用），再加大
      expect(sys.evictions).toBe(1);
      expect(sys.paints - paints).toBe(1);
      expect(all.filter((s) => !s.dead).map((s) => [s.ax, s.ay])).toEqual(pos.filter((_, i) => i !== 3));
      // 新开在底下那一层的最左边：外面一圈贴着图集左边的那一截不出界
      expect([big.ax, big.ay]).toEqual([0, 60]);
      expect(sys.damageRects).toEqual([{ x0: 0, y0: 59, x1: 61, y1: 91 }]);
    });
  });

  it('量字：Node 里按字号乘字数估', () => {
    const sys = new LabelSystem(64);
    expect(sys.measure('700 18px serif', '降服')).toBe(36);
  });
});
