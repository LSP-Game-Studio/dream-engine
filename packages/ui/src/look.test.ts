// 追加的外观原语：渐变、第二道描边、按下去的平移、字的描边和投影。都在同一条实例管线里，不多一次绘制
import { describe, expect, it } from 'vitest';
import type { PaintRequest, Rgba } from './api';
import { box, glyphs, row, text } from './build';
import * as D from './draw';
import { FONT, INK, RED, feed, testUi } from './testing';

const BLUE: Rgba = [0, 0, 1, 1];
const at = (l: { instances: Float32Array }, rowIndex: number, f: number): number => l.instances[rowIndex * D.ROW_FLOATS + f]!;

describe('渐变', () => {
  it('终点色写在 RECT 行的 UV 那一格（乘不透明度），方向写在 EXTRA_GRADIENT；不写就是 NONE', () => {
    const ui = testUi();
    ui.render(
      row({}, [
        box({ look: { fill: RED, gradient: { color: [0, 0, 1, 0.5] }, opacity: 0.5 }, layout: { width: 40, height: 20 } }),
        box({ look: { fill: RED, gradient: { color: BLUE, dir: 'right' } }, layout: { width: 40, height: 20 } }),
        box({ look: { fill: RED }, layout: { width: 40, height: 20 } }),
      ]),
    );
    const l = ui.draw();
    expect(l.count).toBe(3);
    expect([at(l, 0, D.UV_U0), at(l, 0, D.UV_V0), at(l, 0, D.UV_U1), at(l, 0, D.UV_V1)]).toEqual([0, 0, 1, 0.25]);
    expect(at(l, 0, D.EXTRA_GRADIENT)).toBe(D.GRADIENT_DOWN);
    expect(at(l, 0, D.FILL_A)).toBe(0.5);
    expect(at(l, 1, D.EXTRA_GRADIENT)).toBe(D.GRADIENT_RIGHT);
    expect(at(l, 2, D.EXTRA_GRADIENT)).toBe(D.GRADIENT_NONE);
    expect(at(l, 2, D.UV_V1)).toBe(0);
  });

  it('只换渐变的颜色：对账后只重建实例，不布局', () => {
    const ui = testUi();
    const tree = (c: Rgba) => box({ look: { fill: RED, gradient: { color: c } }, layout: { width: 40, height: 20 } });
    ui.render(tree(BLUE));
    ui.draw();
    ui.render(tree(INK));
    const l = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.rebuilds).toBe(1);
    expect(at(l, 0, D.UV_U1)).toBe(0);
  });
});

describe('第二道描边（ring）', () => {
  it('多一行：缩进外描边 + inset，圆角跟着缩，只有描边色、底色透明', () => {
    const ui = testUi({}, 400, 300, 2);
    ui.render(box({ look: { fill: BLUE, radius: 10, border: { width: 3, color: INK }, ring: { width: 1.5, color: [1, 0.8, 0.3, 0.5], inset: 1 } }, layout: { width: 100, height: 40 } }));
    const l = ui.draw();
    expect(l.count).toBe(2);
    // 第 0 行是本体（外描边 3u），第 1 行是里面那一圈：缩进 3 + 1 = 4u，按 scale 2 换成 CSS 像素
    expect([at(l, 1, D.RECT_X), at(l, 1, D.RECT_Y), at(l, 1, D.RECT_W), at(l, 1, D.RECT_H)]).toEqual([8, 8, 184, 64]);
    expect(at(l, 1, D.STYLE_RADIUS)).toBe(12);
    expect(at(l, 1, D.STYLE_BORDER)).toBe(3);
    expect(at(l, 1, D.FILL_A)).toBe(0);
    expect(at(l, 1, D.BORDER_A)).toBe(0.5);
    expect(at(l, 1, D.STYLE_KIND)).toBe(D.KIND_RECT);
  });

  it('盒子小到放不下里面那一圈：不画那一行', () => {
    const ui = testUi();
    ui.render(box({ look: { fill: BLUE, border: { width: 3, color: INK }, ring: { width: 1, color: RED } }, layout: { width: 5, height: 40 } }));
    expect(ui.draw().count).toBe(1);
  });
});

describe('外观的平移（按下去下沉）', () => {
  const button = (onTap: () => void) =>
    box({}, [
      row(
        {
          id: 'btn',
          look: { fill: BLUE, shadow: { blur: 0, y: 4, color: INK } },
          states: { press: { offset: [0, 2.5], shadow: { blur: 0, y: 1.5, color: INK } } },
          onTap,
          layout: { width: 100, height: 40, inset: { left: 10, top: 10 } },
        },
        [text('出发', { id: 'label', font: FONT, color: INK })],
      ),
    ]);

  it('按下：整棵子树（底色、字）往下挪 2.5u，影子变短；不布局、不画新小图', () => {
    const ui = testUi();
    ui.render(button(() => undefined));
    const l0 = ui.draw();
    const y0 = at(l0, 0, D.RECT_Y);
    const ty0 = at(l0, 1, D.RECT_Y);
    const total = ui.stats.paintTotal;
    feed(ui, 'mouse', [['down', 50, 20, 1]]);
    const l1 = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.rebuilds).toBe(1);
    expect(ui.stats.paintTotal).toBe(total);
    expect(at(l1, 0, D.RECT_Y)).toBe(y0 + 2.5);
    expect(at(l1, 1, D.RECT_Y)).toBe(ty0 + 2.5);
    expect(at(l1, 0, D.EXTRA_SHADOW_Y)).toBe(1.5);
    expect(ui.find('btn')!.press).toBe(true);
  });

  it('命中按没下沉的位置算：按在上沿、松开时还算点中', () => {
    const ui = testUi();
    let taps = 0;
    ui.render(button(() => taps++));
    ui.draw();
    // 上沿往下 1u：按下后主面挪到 12.5，但松开时这一点还算在按钮上
    feed(ui, 'mouse', [
      ['down', 50, 11, 1],
      ['up', 50, 11, 1.05],
    ]);
    expect(taps).toBe(1);
    // 松开后回到原位
    const l = ui.draw();
    expect(at(l, 0, D.RECT_Y)).toBe(10);
  });
});

describe('字的描边和投影', () => {
  it('字形：描边宽（按 scale 换成 CSS 像素）和颜色写进 STYLE_BORDER / BORDER（乘不透明度）', () => {
    const ui = testUi({}, 400, 300, 2);
    ui.render(glyphs('12', { font: FONT, color: INK, stroke: { width: 1.5, color: [1, 0, 0, 0.8] }, layout: {} }));
    const l = ui.draw();
    for (const i of [0, 1]) {
      expect(at(l, i, D.STYLE_KIND)).toBe(D.KIND_GLYPH);
      expect(at(l, i, D.STYLE_BORDER)).toBe(3);
      expect(at(l, i, D.BORDER_R)).toBe(1);
      expect(at(l, i, D.BORDER_A)).toBeCloseTo(0.8);
    }
  });

  it('字形不描边：STYLE_BORDER 是 0', () => {
    const ui = testUi();
    ui.render(glyphs('1', { font: FONT, color: INK }));
    expect(at(ui.draw(), 0, D.STYLE_BORDER)).toBe(0);
  });

  it('文字：描边、投影往留白里画——小图加宽、键不同、位置往回挪留白；量出来的尺寸不变', () => {
    const plain = testUi();
    plain.render(text('标题', { id: 't', font: FONT, color: INK }));
    const lp = plain.draw();
    const ui = testUi();
    ui.render(text('标题', { id: 't', font: FONT, color: INK, stroke: { width: 2, color: RED }, shadow: { y: 1, blur: 1, color: INK } }));
    const l = ui.draw();
    const a = lp.paints[0]!;
    const b = l.paints[0]!;
    expect(b.key).not.toBe(a.key);
    // 留白：横向多 ceil(2 + 1) = 3，竖向多 ceil(2 + 1 + 1) = 4，两边各一份
    expect(b.width - a.width).toBe(6);
    expect(b.height - a.height).toBe(8);
    expect(at(l, 0, D.RECT_X)).toBe(at(lp, 0, D.RECT_X) - 3);
    expect(at(l, 0, D.RECT_Y)).toBe(at(lp, 0, D.RECT_Y) - 4);
    expect(ui.find('t')!.width).toBe(plain.find('t')!.width);
  });

  it('画小图：先描（线宽两倍、圆角）再填；投影按像素比给、只投一次', () => {
    const ui = testUi();
    ui.render(text('标题', { font: FONT, color: INK, stroke: { width: 2, color: RED }, shadow: { y: 1, blur: 2, color: INK } }));
    const req: PaintRequest = ui.draw().paints[0]!;
    const calls: string[] = [];
    const g = {
      font: '',
      fillStyle: '' as unknown,
      strokeStyle: '' as unknown,
      lineWidth: 0,
      lineJoin: '',
      shadowColor: '',
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      shadowBlur: 0,
      textBaseline: '',
      textAlign: '',
      strokeText(t: string) {
        calls.push(`stroke ${t} w${this.lineWidth} ${this.lineJoin} shadow ${this.shadowColor} y${this.shadowOffsetY} b${this.shadowBlur}`);
      },
      fillText(t: string) {
        calls.push(`fill ${t} shadow ${this.shadowColor}`);
      },
    };
    req.draw(g, req.width, req.height, 3);
    expect(calls).toEqual(['stroke 标题 w4 round shadow rgba(0,0,0,1) y3 b6', 'fill 标题 shadow rgba(0,0,0,0)']);
    expect(g.shadowColor).toBe('rgba(0,0,0,0)');
  });

  it('只改描边颜色：重画小图，不布局', () => {
    const ui = testUi();
    const tree = (c: Rgba) => text('标题', { font: FONT, color: INK, stroke: { width: 1, color: c } });
    ui.render(tree(RED));
    ui.draw();
    ui.render(tree(BLUE));
    const l = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(l.paints.length).toBe(1);
  });
});
