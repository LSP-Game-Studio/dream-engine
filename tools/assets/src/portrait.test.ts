import { describe, expect, it } from 'vitest';
import { circleMask, cropSquare, estimateBackground, findHead, largestBlob, removeBackground } from './portrait';
import type { RgbaImage } from './portrait';

const BG: [number, number, number] = [226, 226, 226];

function blank(w: number, h: number, c: readonly number[] = BG): RgbaImage {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([c[0]!, c[1]!, c[2]!, 255], i * 4);
  return { data, width: w, height: h };
}
function put(img: RgbaImage, x: number, y: number, c: readonly number[]): void {
  img.data.set([c[0]!, c[1]!, c[2]!, 255], (y * img.width + x) * 4);
}
function rect(img: RgbaImage, x0: number, y0: number, x1: number, y1: number, c: readonly number[]): void {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(img, x, y, c);
}
/** 实心圆，外面一圈 outline 像素宽的描边 */
function disc(img: RgbaImage, cx: number, cy: number, r: number, fillC: readonly number[], outline = 0, lineC: readonly number[] = [30, 30, 40]): void {
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d <= r) put(img, x, y, d > r - outline ? lineC : fillC);
    }
  }
}
const alphaOf = (img: RgbaImage): Uint8Array => {
  const a = new Uint8Array(img.width * img.height);
  for (let i = 0; i < a.length; i++) a[i] = img.data[i * 4 + 3]!;
  return a;
};
const px = (img: RgbaImage, x: number, y: number): number[] => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

/**
 * 一个合成的"人"：头（圆，带描边）在 (hx, top + headR)，脖子细、下面一个宽的身子和两条斜伸出去的胳膊。
 * 总高 = 2 × headR + 身子
 */
function figure(w: number, h: number, hx: number, top: number, headR: number): RgbaImage {
  const img = blank(w, h);
  const skin = [235, 190, 160];
  const cloth = [40, 120, 130];
  disc(img, hx, top + headR, headR, skin, 2);
  const neckTop = top + headR * 2 - 2;
  rect(img, Math.round(hx - headR * 0.35), neckTop, Math.round(hx + headR * 0.35), neckTop + 6, skin);
  const bodyTop = neckTop + 7;
  const bodyW = headR * 3;
  rect(img, Math.round(hx - bodyW / 2), bodyTop, Math.round(hx + bodyW / 2), Math.min(h - 6, bodyTop + headR * 10), cloth);
  // 胳膊：从肩斜向下伸到两边
  for (let i = 0; i < headR * 4; i++) {
    for (const s of [-1, 1]) {
      const x = Math.round(hx + s * (bodyW / 2 + i));
      const y = bodyTop + Math.round(i * 0.8);
      if (x >= 0 && x < w && y < h) rect(img, Math.max(0, x - 1), y, Math.min(w - 1, x + 1), Math.min(h - 1, y + 3), cloth);
    }
  }
  return img;
}

describe('头像：去底', () => {
  it('底色 = 四条边的中位数（零星的杂色不影响）', () => {
    const img = blank(20, 30);
    put(img, 0, 0, [0, 0, 0]);
    put(img, 19, 29, [255, 0, 0]);
    expect(estimateBackground(img)).toEqual(BG);
  });

  it('连到边的底变透明；被描边围住、和底色很像的浅色（白肚皮、浅色头发）留着', () => {
    const img = blank(60, 60);
    // 浅色的圆（和底只差 ~17），外面 2 像素的深色描边
    disc(img, 30, 30, 20, [240, 236, 236], 2);
    const out = removeBackground(img, BG);
    expect(px(out, 2, 2)[3]).toBe(0);
    expect(px(out, 59, 59)[3]).toBe(0);
    // 圆心：浅色的里子一个字节都没动
    expect(px(out, 30, 30)).toEqual([240, 236, 236, 255]);
    expect(px(out, 30, 15)).toEqual([240, 236, 236, 255]);
  });

  it('描边外侧和底混出来的那一圈：按混合比例给 alpha、减掉底色（不留灰边）', () => {
    const img = blank(40, 9);
    const line = [30, 30, 40];
    // 一条竖的深色描边（x 20–22），左边一格是 50 % 的混合
    rect(img, 20, 0, 22, 8, line);
    rect(img, 23, 0, 39, 8, [200, 80, 60]);
    const mix = BG.map((b, i) => Math.round((b + line[i]!) / 2));
    for (let y = 0; y < 9; y++) put(img, 19, y, mix);
    const out = removeBackground(img, BG);
    const p = px(out, 19, 4);
    expect(p[3]).toBeGreaterThan(110);
    expect(p[3]).toBeLessThan(145);
    // 颜色回到描边色附近（没有底色的灰）
    expect(Math.abs(p[0]! - line[0]!)).toBeLessThanOrEqual(6);
    expect(Math.abs(p[2]! - line[2]!)).toBeLessThanOrEqual(6);
    // 实心的描边、里面的颜色不动
    expect(px(out, 21, 4)).toEqual([...line, 255]);
    expect(px(out, 30, 4)).toEqual([200, 80, 60, 255]);
    expect(px(out, 5, 4)[3]).toBe(0);
  });

  it('JPEG 的杂色在容差以内（±6）：底照样整片透明', () => {
    const img = blank(30, 30);
    for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) put(img, x, y, BG.map((b, i) => b + (((x * 7 + y * 13 + i * 5) % 13) - 6)));
    rect(img, 10, 10, 19, 19, [20, 20, 20]);
    const out = removeBackground(img, BG);
    const a = alphaOf(out);
    let opaqueOutside = 0;
    for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) if ((x < 8 || x > 21 || y < 8 || y > 21) && a[y * 30 + x]! > 0) opaqueOutside++;
    expect(opaqueOutside).toBe(0);
    expect(a[15 * 30 + 15]).toBe(255);
  });

  it('没连到边、但就是底色的大空当（胳膊和身子围出来的）也算底；小的不算', () => {
    const img = blank(60, 60);
    // 一个深色的方框，中间留一块 20×20 的底色空当；另一个小框里只留 3×3
    rect(img, 5, 5, 34, 34, [30, 30, 40]);
    rect(img, 10, 10, 29, 29, BG);
    rect(img, 40, 40, 50, 50, [30, 30, 40]);
    rect(img, 44, 44, 46, 46, BG);
    const out = removeBackground(img, BG);
    expect(px(out, 20, 20)[3]).toBe(0);
    expect(px(out, 45, 45)[3]).toBe(255);
  });
});

describe('头像：找头', () => {
  it('最大的一块才是人物：零星的碎点不算', () => {
    const a = new Uint8Array(20 * 20);
    for (let y = 5; y < 15; y++) for (let x = 5; x < 12; x++) a[y * 20 + x] = 255;
    a[0] = 255;
    a[19 * 20 + 19] = 255;
    const r = largestBlob(a, 20, 20);
    expect(r.bounds).toEqual({ x0: 5, y0: 5, x1: 11, y1: 14 });
    expect(r.area).toBe(70);
  });

  it('正中的人：截取框以头为中心、边长约为头高的两倍、头顶留边、下巴在框里', () => {
    const img = figure(200, 300, 100, 20, 18);
    const cut = removeBackground(img, BG);
    const r = findHead(alphaOf(cut), 200, 300)!;
    expect(r).not.toBeNull();
    expect(r.fallback).toBe(false);
    // 头高：头顶 20 → 脖子 ~56
    expect(r.headHeight).toBeGreaterThanOrEqual(34);
    expect(r.headHeight).toBeLessThanOrEqual(42);
    const cx = r.box.x + r.box.size / 2;
    expect(Math.abs(cx - 100)).toBeLessThanOrEqual(2);
    expect(r.box.y).toBeLessThan(20);
    expect(r.box.y + r.box.size).toBeGreaterThan(20 + 36);
    expect(r.box.size).toBeGreaterThanOrEqual(r.headHeight * 2 - 1);
  });

  it('头不在正中（怪物）：横向跟着头走，不按包围盒的中线', () => {
    // 头在 x = 70，身子往右偏出去更多
    const img = figure(240, 300, 70, 20, 16);
    rect(img, 70, 60, 230, 200, [40, 120, 130]);
    const cut = removeBackground(img, BG);
    const r = findHead(alphaOf(cut), 240, 300)!;
    const fig = r.figure;
    expect(Math.abs((fig.x0 + fig.x1) / 2 - 70)).toBeGreaterThan(20);
    expect(Math.abs(r.box.x + r.box.size / 2 - 70)).toBeLessThanOrEqual(3);
  });

  it('没有脖子（头直接连着宽肩）：按 15 % 身高的缺省头高', () => {
    const img = blank(200, 300);
    // 一个梯形：从上往下一直变宽，没有收窄的地方
    for (let y = 20; y < 280; y++) {
      const half = 10 + (y - 20) * 0.35;
      rect(img, Math.round(100 - half), y, Math.round(100 + half), y, [40, 120, 130]);
    }
    const r = findHead(alphaOf(removeBackground(img, BG)), 200, 300)!;
    expect(r.fallback).toBe(true);
    expect(r.headHeight).toBe(Math.round(260 * 0.15));
  });

  it('整张都是底：找不到人，返回 null', () => {
    expect(findHead(alphaOf(removeBackground(blank(30, 30), BG)), 30, 30)).toBeNull();
  });
});

describe('头像：截取和裁圆', () => {
  it('截取框伸到图外的部分透明，图里的原样搬过来', () => {
    const img = blank(10, 10, [1, 2, 3]);
    put(img, 0, 0, [9, 9, 9]);
    const sq = cropSquare(img, { x: -2, y: -2, size: 5 });
    expect(sq.width).toBe(5);
    expect(px(sq, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(px(sq, 2, 2)).toEqual([9, 9, 9, 255]);
    expect(px(sq, 4, 4)).toEqual([1, 2, 3, 255]);
  });

  it('裁圆：四角透明、圆心不动、边上半透明', () => {
    const img = circleMask(blank(32, 32, [50, 60, 70]));
    expect(px(img, 0, 0)[3]).toBe(0);
    expect(px(img, 31, 31)[3]).toBe(0);
    expect(px(img, 16, 16)).toEqual([50, 60, 70, 255]);
    // 正上方的边：一部分覆盖
    let partial = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      const a = px(img, x, y)[3]!;
      if (a > 0 && a < 255) partial++;
    }
    expect(partial).toBeGreaterThan(20);
  });
});
