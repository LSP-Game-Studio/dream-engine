import { describe, expect, it } from 'vitest';
import type { TapInfo } from './api';
import { bar, box, canvas, col, glyphs, list, row, scroll, text } from './build';
import { cell } from './cell';
import * as D from './draw';
import { fixedMeasure, wrapText } from './text';
import { FONT, INK, RED, feed, rect, testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };

describe('点击的细节：右键、修饰键、连点', () => {
  it('主键带修饰键 → onTap(info)；右键只触发 onContext', () => {
    const log: string[] = [];
    const ui = testUi();
    const note = (tag: string) => (i: TapInfo) => log.push(`${tag} b${i.button} s${i.shift ? 1 : 0} n${i.count} ${i.x},${i.y}`);
    ui.render(box({ id: 'b', look: solid, onTap: note('tap'), onContext: note('ctx'), layout: { width: 80, height: 40 } }));
    ui.draw();
    ui.pointer({ type: 'down', id: 1, x: 10, y: 10, device: 'mouse', time: 0, shift: true });
    ui.pointer({ type: 'up', id: 1, x: 10, y: 10, device: 'mouse', time: 0.05, shift: true });
    ui.pointer({ type: 'down', id: 1, x: 12, y: 10, device: 'mouse', time: 1, button: 2 });
    ui.pointer({ type: 'up', id: 1, x: 12, y: 10, device: 'mouse', time: 1.05, button: 2 });
    expect(log).toEqual(['tap b0 s1 n1 10,10', 'ctx b2 s0 n1 12,10']);
  });

  it('连点：间隔内点在同一个控件上 count 递增，隔久了重新数；右键不算进去', () => {
    const counts: number[] = [];
    const ui = testUi();
    ui.render(box({ id: 'b', look: solid, onTap: (i) => counts.push(i.count), onContext: () => {}, layout: { width: 80, height: 40 } }));
    ui.draw();
    const click = (t: number, button = 0) => {
      ui.pointer({ type: 'down', id: 1, x: 10, y: 10, device: 'mouse', time: t, button });
      ui.pointer({ type: 'up', id: 1, x: 10, y: 10, device: 'mouse', time: t + 0.02, button });
    };
    click(0);
    click(0.2);
    click(0.3, 2);
    click(0.5);
    click(2);
    expect(counts).toEqual([1, 2, 3, 1]);
  });

  it('只写了 onContext 的节点：右键点得到、挡指针；中键什么都不触发', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(box({ id: 'b', onContext: () => log.push('ctx'), onTap: () => log.push('tap'), layout: { width: 80, height: 40 } }));
    ui.draw();
    expect(ui.pointer({ type: 'down', id: 1, x: 10, y: 10, device: 'mouse', time: 0, button: 1 })).toBe(true);
    ui.pointer({ type: 'up', id: 1, x: 10, y: 10, device: 'mouse', time: 0.05, button: 1 });
    expect(log).toEqual([]);
  });
});

describe('悬停的回调', () => {
  it('鼠标移进 / 移出：各一次；在子节点之间挪不重复', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(
      row({}, [
        box({ id: 'a', onHover: (o) => log.push(`a ${o}`), layout: { width: 80, height: 40 } }, [box({ look: solid, layout: { width: 20, height: 20 } })]),
        box({ id: 'b', onHover: (o) => log.push(`b ${o}`), layout: { width: 80, height: 40 } }),
      ]),
    );
    ui.draw();
    feed(ui, 'mouse', [
      ['move', 5, 5, 0],
      ['move', 50, 30, 0.1],
      ['move', 100, 10, 0.2],
      ['move', 300, 200, 0.3],
    ]);
    expect(log).toEqual(['a true', 'a false', 'b true', 'b false']);
  });

  it('手指：按在它上面 true、抬起 false', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(box({ id: 'a', onHover: (o) => log.push(String(o)), layout: { width: 80, height: 40 } }));
    ui.draw();
    ui.pointer({ type: 'down', id: 1, x: 10, y: 10, device: 'touch', time: 0 });
    expect(log).toEqual(['true']);
    ui.pointer({ type: 'up', id: 1, x: 10, y: 10, device: 'touch', time: 0.1 });
    expect(log).toEqual(['true', 'false']);
  });

  it('悬停着的节点被拿掉：补一次 false', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(box({}, [box({ key: 'a', onHover: (o) => log.push(String(o)), layout: { width: 80, height: 40 } })]));
    ui.draw();
    feed(ui, 'mouse', [['move', 5, 5, 0]]);
    ui.render(box({}, []));
    ui.draw();
    expect(log).toEqual(['true', 'false']);
  });
});

describe('不透明度（Cell）', () => {
  it('改 Cell 只改行（不对账、不布局），a 乘在子树上；0 时不挡指针', () => {
    const op = cell(1);
    const ui = testUi();
    ui.render(box({ id: 'o', opacity: op, layout: { width: 100, height: 50 } }, [box({ id: 'in', look: { fill: [1, 0, 0, 0.8] }, onTap: () => {}, layout: { width: 40, height: 20 } })]));
    let list = ui.draw();
    expect(list.instances[D.FILL_A]).toBeCloseTo(0.8);
    op.set(0.5);
    list = ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.reconciled).toBe(0);
    expect(ui.stats.rebuilds).toBe(0);
    expect(list.instances[D.FILL_A]).toBeCloseTo(0.4);
    expect(ui.pointer({ type: 'move', id: 1, x: 10, y: 10, device: 'mouse', time: 0 })).toBe(true);
    op.set(0);
    ui.draw();
    expect(ui.pointer({ type: 'move', id: 1, x: 10, y: 10, device: 'mouse', time: 0.1 })).toBe(false);
  });
});

describe('盒子的裁剪', () => {
  it('clip: 孩子的裁剪矩形是盒子的框；框外点不到', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(
      box({ id: 'c', clip: true, layout: { width: 50, height: 30 } }, [box({ id: 'big', look: solid, onTap: () => log.push('tap'), layout: { inset: { left: 0, top: 0 }, width: 200, height: 100 } })]),
    );
    const list = ui.draw();
    expect([list.instances[D.CLIP_X0], list.instances[D.CLIP_Y0], list.instances[D.CLIP_X1], list.instances[D.CLIP_Y1]]).toEqual([0, 0, 50, 30]);
    expect(ui.find('big')!.width).toBe(50);
    feed(ui, 'mouse', [
      ['down', 100, 60, 0],
      ['up', 100, 60, 0.05],
      ['down', 20, 10, 0.2],
      ['up', 20, 10, 0.25],
    ]);
    expect(log).toEqual(['tap']);
  });
});

describe('换行的横排', () => {
  const chip = (id: string, w: number, h = 20) => box({ id, look: solid, layout: { width: w, height: h } });

  it('放不下的另起一行；行高是这一行里最高的；容器的高跟着行数', () => {
    const ui = testUi();
    ui.render(
      box({ layout: { width: 100, align: 'start' } }, [
        row({ id: 'w', layout: { wrap: true, gap: 10, lineGap: 4, align: 'start', width: 100 } }, [chip('a', 40), chip('b', 40, 30), chip('c', 40), chip('d', 70), chip('e', 20)]),
        chip('after', 10),
      ]),
    );
    expect(rect(ui, 'a')).toEqual([0, 0, 40, 20]);
    expect(rect(ui, 'b')).toEqual([50, 0, 40, 30]);
    expect(rect(ui, 'c')).toEqual([0, 34, 40, 20]);
    expect(rect(ui, 'd')).toEqual([0, 58, 70, 20]);
    expect(rect(ui, 'e')).toEqual([80, 58, 20, 20]);
    expect(rect(ui, 'w')).toEqual([0, 0, 100, 78]);
    expect(rect(ui, 'after')).toEqual([0, 78, 10, 20]);
  });

  it('justify 按行算、align 在行里算', () => {
    const ui = testUi();
    ui.render(row({ layout: { wrap: true, gap: 0, justify: 'center', align: 'center', width: 100, height: 200 } }, [chip('a', 60, 10), chip('b', 20, 30), chip('c', 50)]));
    expect(rect(ui, 'a')).toEqual([10, 10, 60, 10]);
    expect(rect(ui, 'b')).toEqual([70, 0, 20, 30]);
    expect(rect(ui, 'c')).toEqual([25, 30, 50, 20]);
  });

  it('换行排里的字按整行的宽断行', () => {
    const ui = testUi();
    ui.render(row({ layout: { wrap: true, gap: 5, width: 100 } }, [text('一二三', { id: 't1', font: FONT, color: INK }), text('四五六七八九', { id: 't2', font: FONT, color: INK }), text('十', { id: 't3', font: FONT, color: INK })]));
    expect(rect(ui, 't1')[0]).toBe(0);
    expect(rect(ui, 't2')[0]).toBe(35);
    expect(rect(ui, 't3')[1]).toBeGreaterThan(0);
  });
});

describe('自己画的一块（canvas）', () => {
  it('交一张小图（键带内容的键和尺寸）；键没变不重画；换键换图、旧的释放', () => {
    const calls: string[] = [];
    const ui = testUi({}, 400, 300, 2);
    const node = (paint: string) => box({}, [canvas(paint, (_g, w, h) => calls.push(`${paint} ${w}x${h}`), { id: 'cv', layout: { width: 60, height: 40 } })]);
    ui.render(node('a'));
    let list = ui.draw();
    expect(list.paints.length).toBe(1);
    expect(list.paints[0]!.width).toBe(120);
    expect(list.paints[0]!.height).toBe(80);
    // 引擎画它：坐标换成 u 交给调用方
    const g = { save() {}, restore() {}, scale() {} };
    list.paints[0]!.draw(g, 120, 80, 1);
    expect(calls).toEqual(['a 60x40']);
    expect(list.instances[D.STYLE_KIND]).toBe(D.KIND_PAINT);
    expect([list.instances[D.RECT_W], list.instances[D.RECT_H]]).toEqual([120, 80]);
    const firstKey = list.paints[0]!.key;
    ui.render(node('a'));
    list = ui.draw();
    expect(list.paints.length).toBe(0);
    ui.render(node('b'));
    list = ui.draw();
    expect(list.paints.length).toBe(1);
    expect(list.released).toEqual([firstKey]);
  });
});

describe('滚动条', () => {
  it('内容比可视区长才画；滑块的长和位置跟着滚', () => {
    const ui = testUi();
    const tree = (h: number) => scroll({ id: 'sc', bar: { color: [1, 0, 0, 1], width: 4 }, layout: { width: 100, height: 100 } }, [col({}, [box({ look: solid, layout: { height: h } })])]);
    ui.render(tree(50));
    expect(ui.draw().count).toBe(1);
    ui.render(tree(400));
    let list = ui.draw();
    expect(list.count).toBe(2);
    const o = D.ROW_FLOATS;
    expect([list.instances[o + D.RECT_X], list.instances[o + D.RECT_Y], list.instances[o + D.RECT_W], list.instances[o + D.RECT_H]]).toEqual([96, 0, 4, 25]);
    ui.scrollTo('sc', 300);
    list = ui.draw();
    expect(list.instances[o + D.RECT_Y]).toBe(75);
  });
});

describe('对账：原样交回来的子树不看', () => {
  it('同一个节点对象的子树不对账；旁边变了的照常对；里面有虚拟列表的不跳', () => {
    const ui = testUi();
    const hud = box({ key: 'hud' }, [text('气血', { id: 'hp', font: FONT, color: INK }), box({ look: solid, layout: { width: 20, height: 20 } })]);
    const panel = (label: string) => box({ key: 'panel' }, [text(label, { id: 'label', font: FONT, color: INK })]);
    ui.render(col({}, [hud, panel('一')]));
    ui.draw();
    ui.render(col({}, [hud, panel('二')]));
    ui.draw();
    // 根、panel、panel 里的字：3 个；hud 那一棵（3 个节点）没看
    expect(ui.stats.reconciled).toBe(3);
    expect(ui.find('label')!.text).toBe('二');
    expect(ui.find('hp')!.text).toBe('气血');
    // 里面有列表：行是现问的，同一个对象也要重新问
    let names = ['甲', '乙'];
    const rows = box({ key: 'rows', layout: { height: 100 } }, [list({ count: 2, rowHeight: 20, row: (i) => text(names[i]!, { id: `r${i}`, font: FONT, color: INK }) })]);
    ui.render(col({}, [hud, rows]));
    ui.draw();
    expect(ui.find('r0')!.text).toBe('甲');
    names = ['丙', '丁'];
    ui.render(col({}, [hud, rows]));
    ui.draw();
    expect(ui.find('r0')!.text).toBe('丙');
  });
});

describe('多指、按住', () => {
  it('两根手指各按一个：各自 onPress(true / false)，互不相干；挪出去也算按着，抬起才松', () => {
    const log: string[] = [];
    const ui = testUi();
    const key = (id: string) => box({ id, look: solid, states: { press: { fill: [0, 0, 0, 1] } }, onPress: (down, i) => log.push(`${id} ${down ? 'down' : 'up'} #${i.id}`), layout: { width: 60, height: 60 } });
    ui.render(row({ layout: { gap: 20 } }, [key('a'), key('b')]));
    ui.draw();
    ui.pointer({ type: 'down', id: 1, x: 10, y: 10, device: 'touch', time: 0 });
    ui.pointer({ type: 'down', id: 2, x: 100, y: 10, device: 'touch', time: 0.05 });
    expect(ui.find('a')!.press).toBe(true);
    expect(ui.find('b')!.press).toBe(true);
    ui.pointer({ type: 'move', id: 1, x: 10, y: 200, device: 'touch', time: 0.1 });
    expect(ui.find('a')!.press).toBe(true);
    ui.pointer({ type: 'up', id: 2, x: 100, y: 10, device: 'touch', time: 0.2 });
    expect(ui.find('b')!.press).toBeUndefined();
    ui.pointer({ type: 'cancel', id: 1, x: 10, y: 200, device: 'touch', time: 0.3 });
    expect(log).toEqual(['a down #1', 'b down #2', 'b up #2', 'a up #1']);
  });

  it('一根手指拖摇杆（onPress + onDrag），另一根点按钮：都收得到', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(
      row({ layout: { gap: 20 } }, [
        box({ id: 'stick', look: solid, onPress: (d) => log.push(d ? 'stick down' : 'stick up'), onDrag: (p, x, y) => log.push(`${p} ${x},${y}`), layout: { width: 100, height: 100 } }),
        box({ id: 'btn', look: solid, onTap: () => log.push('tap'), layout: { width: 60, height: 60 } }),
      ]),
    );
    ui.draw();
    ui.pointer({ type: 'down', id: 1, x: 50, y: 50, device: 'touch', time: 0 });
    ui.pointer({ type: 'move', id: 1, x: 70, y: 50, device: 'touch', time: 0.05 });
    ui.pointer({ type: 'down', id: 2, x: 150, y: 30, device: 'touch', time: 0.1 });
    ui.pointer({ type: 'move', id: 1, x: 80, y: 60, device: 'touch', time: 0.15 });
    ui.pointer({ type: 'up', id: 2, x: 150, y: 30, device: 'touch', time: 0.2 });
    ui.pointer({ type: 'up', id: 1, x: 80, y: 60, device: 'touch', time: 0.3 });
    expect(log).toEqual(['stick down', 'start 50,50', 'move 70,50', 'move 80,60', 'tap', 'end 80,60', 'stick up']);
  });

  it('按着的节点被拿掉：补一次松开', () => {
    const log: string[] = [];
    const ui = testUi();
    ui.render(box({}, [box({ key: 'k', look: solid, onPress: (d) => log.push(String(d)), layout: { width: 60, height: 60 } })]));
    ui.draw();
    ui.pointer({ type: 'down', id: 1, x: 10, y: 10, device: 'touch', time: 0 });
    ui.render(box({}, []));
    ui.draw();
    ui.pointer({ type: 'up', id: 1, x: 10, y: 10, device: 'touch', time: 0.2 });
    expect(log).toEqual(['true', 'false']);
  });
});

describe('后加的字形', () => {
  it('addGlyphs：原来画不出的字画出来了；图集的规格换新版本、字表加长；已经有的不算', () => {
    const ui = testUi();
    ui.render(box({}, [glyphs('气12', { id: 'g', font: FONT, color: INK, reserve: 3 })]));
    let list = ui.draw();
    const v0 = list.glyphAtlas!.version;
    const n0 = list.glyphAtlas!.chars.length;
    // "气"不在字表里：三行里只有两行有宽
    const widths = (): number[] => [0, 1, 2].map((r) => list.instances[r * D.ROW_FLOATS + D.RECT_W]!);
    expect(widths().filter((w) => w > 0).length).toBe(2);
    expect(ui.addGlyphs('1气')).toBe(true);
    list = ui.draw();
    expect(list.glyphAtlas!.version).toBeGreaterThan(v0);
    expect(list.glyphAtlas!.chars.length).toBe(n0 + 1);
    expect(widths().filter((w) => w > 0).length).toBe(3);
    expect(ui.addGlyphs('气')).toBe(false);
  });
});

describe('断行：避头、西文的标点、行高', () => {
  const lines = (t: string, w: number): readonly string[] => fixedMeasure(t, FONT, w, 0).lines;
  const fw = (t: string): number => fixedMeasure(t, FONT, Infinity, 1).width;

  it('hang = false：避头的标点不放行首，也不挂出行宽——带着前面那个字一起到下一行', () => {
    // 一行放 5 个字（50 宽）："一二三四五」：" → 」不能在行首：五」： 一起下去
    expect(wrapText('一二三四五」：六', 50, 0, fw, false).lines).toEqual(['一二三四', '五」：六']);
    // 前面只有一个字：只好挂着
    expect(wrapText('一，二', 10, 0, fw, false).lines).toEqual(['一，', '二']);
    // 缺省：挂在行尾
    expect(wrapText('一二三四五」六', 50, 0, fw).lines).toEqual(['一二三四五」', '六']);
  });

  it('西文的标点跟着词走："0.4%" 不从中间断', () => {
    expect(lines('会心率提高 0.4%，持续', 55)).toEqual(['会心率提高', '0.4%，持续']);
    expect(lines('abc, def', 25)).toEqual(['abc,', 'def']);
  });

  it('节点自己的行高：高 = 行数 × 字号 × 行高', () => {
    const ui = testUi();
    ui.render(box({ layout: { width: 50, align: 'start' } }, [text('一二三四五六七', { id: 't', font: FONT, color: INK, lineHeight: 2 })]));
    expect(rect(ui, 't')[3]).toBe(40);
  });
});

describe('节点自己收滚轮', () => {
  it('onWheel 先于外面的滚动区；返回 false 时接着交给滚动区', () => {
    const log: number[] = [];
    let take = true;
    const ui = testUi();
    ui.render(scroll({ id: 'sc', layout: { width: 100, height: 100 } }, [col({}, [box({ id: 'map', look: solid, onWheel: (d) => (log.push(d), take), layout: { height: 80 } }), box({ look: solid, layout: { height: 400 } })])]));
    ui.draw();
    expect(ui.wheel(10, 10, 30)).toBe(true);
    expect(ui.find('sc')!.scroll).toBe(0);
    take = false;
    ui.wheel(10, 10, 30);
    expect(log).toEqual([30, 30]);
    expect(ui.find('sc')!.scroll).toBe(30);
  });
});

describe('放大着的子树不拖累别处', () => {
  it('一块按着放大（scale ≠ 1）时，别处的条改值照旧只改行；放大的那一块里面的才整张重建', () => {
    const k = cell(1.2);
    const a = cell(0.5);
    const b = cell(0.5);
    const ui = testUi();
    ui.render(
      col({}, [
        box({ scale: k, look: solid, layout: { width: 60, height: 60 } }, [bar(b, { id: 'in', fill: RED, back: INK, layout: { height: 8 } })]),
        bar(a, { id: 'out', fill: RED, back: INK, layout: { height: 8 } }),
      ]),
    );
    ui.draw();
    a.set(0.7);
    ui.draw();
    expect(ui.stats.rebuilds).toBe(0);
    expect(ui.stats.patches).toBe(1);
    b.set(0.7);
    ui.draw();
    expect(ui.stats.rebuilds).toBe(1);
  });
});

describe('整棵子树画成灰的（gray）', () => {
  it('子树里每一样实例的种类都带上那一位；给 Cell 改它不对账、不布局；兄弟不受影响', () => {
    const g = cell(false);
    const num = cell('12');
    const ui = testUi();
    ui.render(
      col({}, [
        box({ id: 'g', gray: g, look: { fill: [1, 0, 0, 1] }, layout: { width: 100, height: 50 } }, [
          text('x', { font: FONT, color: INK }),
          glyphs(num, { font: FONT, color: RED, reserve: 2 }),
          bar(cell(0.5), { fill: RED, back: INK, layout: { width: 40, height: 6 } }),
        ]),
        box({ id: 'plain', look: { fill: [0, 1, 0, 1] }, layout: { width: 100, height: 50 } }),
      ]),
    );
    const kinds = (): number[] => {
      const l = ui.draw();
      const out: number[] = [];
      for (let i = 0; i < l.count; i++) out.push(l.instances[i * D.ROW_FLOATS + D.STYLE_KIND]!);
      return out;
    };
    const before = kinds();
    expect(before.every((k) => k < D.KIND_GRAY)).toBe(true);
    g.set(true);
    const after = kinds();
    expect(ui.stats.layouts).toBe(0);
    expect(ui.stats.reconciled).toBe(0);
    expect(ui.stats.rebuilds).toBe(0);
    // 最后一个是没灰的兄弟；前面的全带上了那一位，低三位（种类）不变
    expect(after.slice(0, -1).every((k) => k >= D.KIND_GRAY)).toBe(true);
    expect(after.map((k) => k & 7)).toEqual(before);
    expect(after[after.length - 1]).toBe(D.KIND_RECT);
    // 灰着的时候里面的字换了（只改那几行）：那一位还在
    num.set('7');
    expect(kinds().slice(0, -1).every((k) => k >= D.KIND_GRAY)).toBe(true);
    g.set(false);
    expect(kinds()).toEqual(before);
  });
});
