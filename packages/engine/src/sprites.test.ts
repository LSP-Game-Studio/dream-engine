import { describe, expect, it, vi } from 'vitest';
import { TopDownCamera } from './camera';
import { SPRITE_INSTANCE_FLOATS } from './shaders';
import { SPRITE_MAX, SpriteSystem } from './sprites';
import type { SpriteImage } from './sprites';

const F = SPRITE_INSTANCE_FLOATS;
const noop = (): void => undefined;
const src = (width: number, height: number) => ({ width, height }) as unknown as ImageBitmap;

/** 两张图在图集里有没有叠在一起（连缝一起算） */
function overlap(a: SpriteImage, b: SpriteImage): boolean {
  return a.ax < b.ax + b.pw + 2 && b.ax < a.ax + a.pw + 2 && a.ay < b.ay + b.ph + 2 && b.ay < a.ay + a.ph + 2;
}

describe('图片精灵 · 图集（Node 里没有画布：只分格子）', () => {
  it('放进去的图互不重叠、都在图集里', () => {
    const sys = new SpriteSystem(256);
    const all: SpriteImage[] = [];
    for (let i = 0; i < 40; i++) all.push(sys.paint(`t${i}`, 20 + (i % 5) * 6, 18 + (i % 3) * 9, noop, 1)!);
    expect(all.every((s) => s !== null)).toBe(true);
    for (let i = 0; i < all.length; i++) {
      const a = all[i]!;
      expect(a.ax + a.pw).toBeLessThanOrEqual(sys.size);
      expect(a.ay + a.ph).toBeLessThanOrEqual(sys.size);
      for (let j = i + 1; j < all.length; j++) expect(overlap(a, all[j]!)).toBe(false);
    }
  });

  it('paint 按像素比分格子；image 按源图的像素（可以缩）', () => {
    const sys = new SpriteSystem(512);
    sys.ratio = 2;
    const p = sys.paint('p', 30, 20, noop)!;
    expect([p.pw, p.ph, p.width, p.height]).toEqual([60, 40, 30, 20]);
    const q = sys.paint('q', 30, 20, noop, 3)!;
    expect([q.pw, q.ph]).toEqual([90, 60]);
    const i = sys.image('i', src(100, 50))!;
    expect([i.pw, i.ph, i.width, i.height, i.aspect]).toEqual([100, 50, 100, 50, 2]);
    const half = sys.image('h', src(100, 50), 0.5)!;
    expect([half.pw, half.ph, half.width]).toEqual([50, 25, 100]);
  });

  it('同一个键再放：大小没变用原来那一格，大小变了换一格，对象还是同一个', () => {
    const sys = new SpriteSystem(256);
    const a = sys.paint('a', 40, 40, noop, 1)!;
    const at = [a.ax, a.ay];
    expect(sys.paint('a', 40, 40, noop, 1)).toBe(a);
    expect([a.ax, a.ay]).toEqual(at);
    const b = sys.paint('a', 80, 30, noop, 1)!;
    expect(b).toBe(a);
    expect([a.pw, a.ph]).toEqual([80, 30]);
    expect(sys.cached).toBe(1);
  });

  it('release 把格子还回去，新的图住进空当', () => {
    const sys = new SpriteSystem(256);
    const a = sys.paint('a', 50, 30, noop, 1)!;
    sys.paint('b', 50, 30, noop, 1);
    const spot = [a.ax, a.ay];
    const used = sys.used;
    sys.release('a');
    expect(a.dead).toBe(true);
    expect(sys.has('a')).toBe(false);
    const c = sys.paint('c', 48, 30, noop, 1)!;
    expect([c.ax, c.ay]).toEqual(spot);
    expect(sys.used).toBe(used);
  });

  it('放不下就加大：已有的图位置不变，整张标成要重传', () => {
    const sys = new SpriteSystem(128);
    const a = sys.paint('a', 100, 100, noop, 1)!;
    const at = [a.ax, a.ay];
    sys.damage.length = 0;
    const b = sys.paint('b', 100, 100, noop, 1)!;
    expect(b).not.toBeNull();
    expect(sys.size).toBe(256);
    expect(sys.grows).toBe(1);
    expect(sys.version).toBe(1);
    expect(sys.damageFull).toBe(true);
    expect([a.ax, a.ay]).toEqual(at);
    expect(overlap(a, b)).toBe(false);
  });

  it('到上限还放不下：返回 null、记数、在控制台说一声（同一个键只说一次）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(noop);
    const sys = new SpriteSystem(128);
    sys.maxSize = 256;
    expect(sys.paint('big', 300, 10, noop, 1)).toBeNull();
    expect(sys.paint('big', 300, 10, noop, 1)).toBeNull();
    expect(sys.rejected).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    // 一张张塞满
    let n = 0;
    while (sys.paint(`f${n}`, 120, 120, noop, 1) !== null) n++;
    expect(n).toBe(4);
    expect(sys.size).toBe(256);
    expect(sys.has(`f${n}`)).toBe(false);
    warn.mockRestore();
  });
});

describe('图片精灵 · 层和实例', () => {
  it('层按 order 从小到大，同一层按 put 的先后；begin 清掉上一帧的', () => {
    const sys = new SpriteSystem(256);
    const img = sys.paint('a', 10, 10, noop, 1)!;
    const top = sys.layer(5);
    const bottom = sys.layer(-1);
    const mid = sys.layer(5);
    top.begin();
    bottom.begin();
    mid.begin();
    top.put(img, { x: 1, y: 0, w: 1, h: 1 });
    top.put(img, { x: 2, y: 0, w: 1, h: 1 });
    mid.put(img, { x: 3, y: 0, w: 1, h: 1 });
    bottom.put(img, { x: 0, y: 0, w: 1, h: 1 });
    const b = sys.build();
    expect(b.count).toBe(4);
    expect([0, 1, 2, 3].map((i) => b.data[i * F])).toEqual([0, 1, 2, 3]);
    top.begin();
    mid.remove();
    expect(sys.build().count).toBe(1);
  });

  it('平面层：缺省的平面是地面，(x, y) → 世界 (x, 0, −y)；轴按大小和转角算好', () => {
    const sys = new SpriteSystem(256);
    const img = sys.paint('a', 20, 10, noop, 1)!;
    const l = sys.layer();
    l.begin();
    l.put(img, { x: 3, y: 4, z: 0.5, w: 2, h: 1, anchorX: 0.5, anchorY: 1, angle: Math.PI / 2, opacity: 0.5, tint: [2, 1, 0.5], flash: 0.25, add: 1 });
    const d = sys.build().data;
    expect([d[0], d[1], d[2], d[3]]).toEqual([3, 0.5, -4, 0]);
    // 转了 90°（逆时针）：横轴指向屏幕上（世界 −z），纵轴指向屏幕左（世界 −x）
    expect(d[4]).toBeCloseTo(0, 6);
    expect(d[6]).toBeCloseTo(-2, 6);
    expect(d[8]).toBeCloseTo(-1, 6);
    expect(d[10]).toBeCloseTo(0, 6);
    expect([d[7], d[11]]).toEqual([0.5, 1]);
    expect([d[16], d[17], d[18], d[19]]).toEqual([2, 1, 0.5, 0.5]);
    expect([d[20], d[21], d[22], d[23], d[24]]).toEqual([1, 1, 1, 0.25, 1]);
  });

  it('图集坐标归一化；左右翻对调 u、锚点换边；uv 取图的一块', () => {
    const sys = new SpriteSystem(256);
    sys.paint('pad', 30, 16, noop, 1);
    const img = sys.paint('a', 64, 16, noop, 1)!;
    const l = sys.layer();
    l.begin();
    l.put(img, { x: 0, y: 0, w: 1, h: 1, anchorX: 0.25 });
    l.put(img, { x: 0, y: 0, w: 1, h: 1, anchorX: 0.25, flipX: true });
    l.put(img, { x: 0, y: 0, w: 1, h: 1, uv: [0.5, 0, 1, 0.5] });
    const d = sys.build().data;
    const u0 = img.ax / 256, u1 = (img.ax + 64) / 256, v0 = img.ay / 256, v1 = (img.ay + 16) / 256;
    expect([d[12], d[13], d[14], d[15]]).toEqual([u0, v0, u1, v1].map(Math.fround));
    expect([d[F + 12], d[F + 14], d[F + 7]]).toEqual([u1, u0, 0.75].map(Math.fround));
    expect([d[2 * F + 12], d[2 * F + 13], d[2 * F + 14], d[2 * F + 15]]).toEqual([(img.ax + 32) / 256, v0, u1, (img.ay + 8) / 256].map(Math.fround));
  });

  it('朝相机的层：位置是世界坐标，轴是相机右、上的系数；缺省比深度', () => {
    const sys = new SpriteSystem(256);
    const img = sys.paint('a', 10, 10, noop, 1)!;
    const l = sys.layer(0, { space: 'billboard' });
    const flat = sys.layer(1, { space: 'billboard', depthTest: false });
    const tested = sys.layer(2, { depthTest: true });
    for (const x of [l, flat, tested]) x.begin();
    l.put(img, { x: 1, y: 2, z: 3, w: 2, h: 4 });
    flat.put(img, { x: 0, y: 0, w: 1, h: 1 });
    tested.put(img, { x: 0, y: 0, w: 1, h: 1 });
    const d = sys.build().data;
    expect([d[0], d[1], d[2], d[3]]).toEqual([1, 2, 3, 3]);
    expect([d[4], d[5], d[6], d[8], d[9], d[10]]).toEqual([2, 0, 0, -0, 4, 0]);
    expect(d[F + 3]).toBe(1);
    expect(d[2 * F + 3]).toBe(2);
  });

  it('release 过的图、看不见的不放；超过上限的不画并记数', () => {
    const sys = new SpriteSystem(256);
    const img = sys.paint('a', 10, 10, noop, 1)!;
    const gone = sys.paint('b', 10, 10, noop, 1)!;
    sys.release('b');
    const l = sys.layer();
    l.begin();
    l.put(gone, { x: 0, y: 0, w: 1, h: 1 });
    l.put(img, { x: 0, y: 0, w: 1, h: 1, opacity: 0 });
    l.put(img, { x: 0, y: 0, w: 0, h: 1 });
    expect(l.count).toBe(0);
    const l2 = sys.layer(1);
    l2.begin();
    for (let i = 0; i < SPRITE_MAX; i++) l.put(img, { x: i, y: 0, w: 1, h: 1 });
    l.put(img, { x: 0, y: 0, w: 1, h: 1 });
    l2.put(img, { x: 0, y: 0, w: 1, h: 1 });
    expect(sys.build().count).toBe(SPRITE_MAX);
    expect(sys.dropped).toBe(2);
  });
});

describe('2D 取景（TopDownCamera.fit2d）', () => {
  const W = 390, H = 844;

  it('平面上高 viewHeight 的一块正好铺满画面：平面坐标线性地落到像素上', () => {
    const cam = new TopDownCamera();
    cam.fit2d(100, 50, 844);
    cam.update(W / H);
    const at = (x: number, y: number): [number, number] => {
      const s = cam.toScreen2d(x, y, W, H);
      expect(s.depth).toBeGreaterThan(0);
      return [s.x, s.y];
    };
    const close = (p: [number, number], x: number, y: number): void => {
      expect(p[0]).toBeCloseTo(x, 2);
      expect(p[1]).toBeCloseTo(y, 2);
    };
    close(at(100, 50), W / 2, H / 2);
    // 上边、下边：+y 朝屏幕上
    close(at(100, 50 + 422), W / 2, 0);
    close(at(100, 50 - 422), W / 2, H);
    // 一个世界单位 = 一个像素（viewHeight 取了画面的 CSS 高）
    close(at(100 + 195, 50), W, H / 2);
    close(at(100 - 120, 50 + 300), W / 2 - 120, H / 2 - 300);
    // 屏幕 → 平面，来回一致
    const p = cam.screenTo2d(40, 700, W, H)!;
    close(at(p[0], p[1]), 40, 700);
    // 整块都在近远面之间
    expect(cam.toScreen2d(100, 50, W, H).visible).toBe(true);
    expect(cam.near).toBeLessThan(cam.distance);
    expect(cam.far).toBeGreaterThan(cam.distance);
  });

  it('震屏照常能用：整幅画面平移，不变形', () => {
    const cam = new TopDownCamera();
    cam.fit2d(0, 0, 100);
    cam.update(W / H);
    const a = cam.toScreen2d(10, 20, W, H);
    cam.shake = [0.01, -0.02];
    cam.update(W / H);
    const b = cam.toScreen2d(10, 20, W, H);
    const c = cam.toScreen2d(-30, 5, W, H);
    cam.shake = [0, 0];
    cam.update(W / H);
    const c0 = cam.toScreen2d(-30, 5, W, H);
    // shake 的单位是屏幕高度的比例：x 向右、y 向上
    expect(b.x - a.x).toBeCloseTo(0.01 * H, 2);
    expect(b.y - a.y).toBeCloseTo(0.02 * H, 2);
    expect(c.x - c0.x).toBeCloseTo(b.x - a.x, 3);
    expect(c.y - c0.y).toBeCloseTo(b.y - a.y, 3);
  });
});

describe('空的层', () => {
  it('中间一层这一帧没有东西时，后面的层照样画', () => {
    const s = new SpriteSystem();
    const img = s.paint('a', 8, 8, () => {}, 1)!;
    const a = s.layer(1), b = s.layer(2), c = s.layer(3);
    a.begin();
    b.begin();
    c.begin();
    a.put(img, { x: 0, y: 0, w: 1, h: 1 });
    c.put(img, { x: 5, y: 0, w: 1, h: 1 });
    expect(s.build().count).toBe(2);
  });
});
