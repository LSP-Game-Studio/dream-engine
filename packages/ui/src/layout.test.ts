import { describe, expect, it } from 'vitest';
import { box, col, row, scroll, text } from './build';
import { FONT, INK, rect, testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };

describe('布局：弹性盒的子集', () => {
  it('竖排（缺省）：孩子从上往下排，交叉轴缺省撑满，内边距和间距算进去', () => {
    const ui = testUi();
    ui.render(
      col({ layout: { padding: [10, 20], gap: 5 } }, [
        box({ id: 'a', look: solid, layout: { height: 30 } }),
        box({ id: 'b', look: solid, layout: { height: 40 } }),
      ]),
    );
    expect(rect(ui, 'a')).toEqual([20, 10, 360, 30]);
    expect(rect(ui, 'b')).toEqual([20, 45, 360, 40]);
  });

  it('横排：grow 按权重分剩下的空间；写死宽的不动', () => {
    const ui = testUi();
    ui.render(
      row({ layout: { height: 50 } }, [
        box({ id: 'fixed', look: solid, layout: { width: 100 } }),
        box({ id: 'g1', look: solid, layout: { grow: 1 } }),
        box({ id: 'g3', look: solid, layout: { grow: 3 } }),
      ]),
    );
    expect(rect(ui, 'fixed')).toEqual([0, 0, 100, 50]);
    expect(rect(ui, 'g1')).toEqual([100, 0, 75, 50]);
    expect(rect(ui, 'g3')).toEqual([175, 0, 225, 50]);
  });

  it('不够放：按 shrink × 基础尺寸让出，shrink 0 的不让，min 夹住', () => {
    const ui = testUi();
    ui.render(
      row({ layout: { width: 300, height: 20 } }, [
        box({ id: 'a', look: solid, layout: { width: 200 } }),
        box({ id: 'b', look: solid, layout: { width: 200, shrink: 0 } }),
      ]),
    );
    expect(rect(ui, 'a')[2]).toBe(100);
    expect(rect(ui, 'b')[2]).toBe(200);
    const ui2 = testUi();
    ui2.render(
      row({ layout: { width: 300, height: 20 } }, [
        box({ id: 'a', look: solid, layout: { width: 200, minWidth: 180 } }),
        box({ id: 'b', look: solid, layout: { width: 200 } }),
      ]),
    );
    expect(rect(ui2, 'a')[2]).toBe(180);
  });

  it('百分比按父亲内容区算；max 夹住 grow', () => {
    const ui = testUi();
    ui.render(
      row({ layout: { padding: 10 } }, [
        box({ id: 'half', look: solid, layout: { width: '50%', height: '25%' } }),
        box({ id: 'cap', look: solid, layout: { grow: 1, maxWidth: 50, height: 10 } }),
      ]),
    );
    // 内容区 380 × 280
    expect(rect(ui, 'half')).toEqual([10, 10, 190, 70]);
    expect(rect(ui, 'cap')).toEqual([200, 10, 50, 10]);
  });

  it('align / justify', () => {
    const ui = testUi();
    ui.render(
      row({ layout: { height: 100, align: 'center', justify: 'center' } }, [
        box({ id: 'a', look: solid, layout: { width: 40, height: 20 } }),
        box({ id: 'b', look: solid, layout: { width: 60, height: 40 } }),
      ]),
    );
    expect(rect(ui, 'a')).toEqual([150, 40, 40, 20]);
    expect(rect(ui, 'b')).toEqual([190, 30, 60, 40]);
    const ui2 = testUi();
    ui2.render(
      row({ layout: { height: 100, align: 'end', justify: 'between' } }, [
        box({ id: 'a', look: solid, layout: { width: 40, height: 20 } }),
        box({ id: 'b', look: solid, layout: { width: 40, height: 20 } }),
        box({ id: 'c', look: solid, layout: { width: 40, height: 20 } }),
      ]),
    );
    expect(rect(ui2, 'a')).toEqual([0, 80, 40, 20]);
    expect(rect(ui2, 'b')).toEqual([180, 80, 40, 20]);
    expect(rect(ui2, 'c')).toEqual([360, 80, 40, 20]);
  });

  it('inset 脱离排列，按父亲的边定位；左右都给就撑开', () => {
    const ui = testUi();
    ui.render(
      box({ layout: { padding: 30 } }, [
        box({ id: 'flow', look: solid, layout: { height: 10 } }),
        box({ id: 'br', look: solid, layout: { width: 20, height: 10, inset: { right: 5, bottom: 5 } } }),
        box({ id: 'span', look: solid, layout: { height: 8, inset: { left: 10, right: 10, top: 2 } } }),
      ]),
    );
    expect(rect(ui, 'flow')).toEqual([30, 30, 340, 10]);
    expect(rect(ui, 'br')).toEqual([375, 285, 20, 10]);
    expect(rect(ui, 'span')).toEqual([10, 2, 380, 8]);
  });

  it('文字按可用宽度断行，盒子按内容长高；auto 宽的横排孩子按内容宽', () => {
    const ui = testUi();
    ui.render(
      col({ layout: { width: 100 } }, [
        // 15 个汉字，字号 10，宽 100：一行 10 个，两行
        text('一二三四五六七八九十一二三四五', { id: 't', font: FONT, color: INK }),
        row({}, [text('ab', { id: 'short', font: FONT, color: INK }), box({ id: 'after', look: solid, layout: { width: 5 } })]),
      ]),
    );
    const [, , w, h] = rect(ui, 't');
    expect(w).toBe(100);
    expect(h).toBeCloseTo(2 * 10 * 1.45);
    expect(rect(ui, 'short')[2]).toBe(10);
    expect(rect(ui, 'after')[0]).toBe(10);
  });

  it('不够放时不把写死高度的挤扁：装着长列表的面板让到可视区，顶栏照旧（滚动区沿滚动轴可以让到 0）', () => {
    const ui = testUi();
    ui.render(
      col({ layout: { padding: 10, gap: 10 } }, [
        row({ id: 'top', look: solid, layout: { height: 40 } }),
        row({ layout: { grow: 1 } }, [
          col({ id: 'panel', look: solid, layout: { grow: 1, padding: 5 } }, [
            box({ id: 'head', look: solid, layout: { height: 30 } }),
            scroll({ id: 'body', layout: { grow: 1 } }, [col({}, [box({ look: solid, layout: { height: 5000 } })])]),
          ]),
        ]),
      ]),
    );
    expect(rect(ui, 'top')).toEqual([10, 10, 380, 40]);
    expect(rect(ui, 'panel')).toEqual([10, 60, 380, 230]);
    expect(rect(ui, 'head')).toEqual([15, 65, 370, 30]);
    expect(rect(ui, 'body')).toEqual([15, 95, 370, 190]);
  });

  it('界面单位乘 scale 成 CSS 像素', () => {
    const ui = testUi({}, 800, 600, 2);
    ui.render(box({ layout: { padding: 10 } }, [box({ id: 'a', look: solid, layout: { width: 50, height: 20 } })]));
    expect(rect(ui, 'a')).toEqual([20, 20, 100, 40]);
  });

  it('只有脏了的子树重排：宽高写死的面板里换内容，不排面板外面', () => {
    const ui = testUi();
    const tree = (label: string) =>
      row({}, [
        col({ id: 'panel', layout: { width: 200, height: 200, align: 'start' } }, [text(label, { id: 'label', font: FONT, color: INK })]),
        text('外面', { id: 'outside', font: FONT, color: INK }),
      ]);
    ui.render(tree('一'));
    ui.draw();
    let measured = 0;
    const counting = testUi({
      measure: (t, f, w, l) => {
        measured++;
        return { width: t.length * f.size, height: f.size, lines: [t] };
      },
    });
    counting.render(tree('一'));
    counting.draw();
    measured = 0;
    counting.render(tree('一二三'));
    counting.draw();
    expect(counting.stats.layouts).toBe(1);
    // 只量了面板里那一段（"外面"的缓存还在、也没被重排）
    expect(measured).toBe(1);
    expect(rect(counting, 'label')[2]).toBe(30);
  });
});

describe('布局：脱离排列的（inset）是重排的边界', () => {
  const counting = (): { ui: ReturnType<typeof testUi>; measured: () => number; reset: () => void } => {
    let n = 0;
    const ui = testUi({
      measure: (t, f) => {
        n++;
        return { width: t.length * f.size, height: f.size, lines: [t] };
      },
    });
    return { ui, measured: () => n, reset: () => (n = 0) };
  };
  // 一屏 HUD 的样子：根下面三块贴边的面板，各自的大小跟着内容
  const hud = (left: string, right: string, extra: string[] = []) =>
    box({ layout: { width: 400, height: 300 } }, [
      col({ id: 'left', look: solid, layout: { inset: { left: 10, top: 10 }, padding: 4 } }, [text(left, { id: 'left-text', font: FONT, color: INK, wrap: false }), ...extra.map((t, i) => text(t, { id: `left-extra-${i}`, font: FONT, color: INK, wrap: false }))]),
      col({ id: 'right', look: solid, layout: { inset: { right: 10, top: 10 }, padding: 4 } }, [text(right, { id: 'right-text', font: FONT, color: INK, wrap: false })]),
      row({ id: 'bottom', look: solid, layout: { inset: { left: 0, right: 0, bottom: 0 }, padding: 4, justify: 'center' } }, [text('底栏', { id: 'bottom-text', font: FONT, color: INK, wrap: false })]),
    ]);

  it('一块面板里换字：只重排这一块（别的面板的字不重新量），它的框跟着内容变，位置照贴边的规矩', () => {
    const { ui, measured, reset } = counting();
    ui.render(hud('一二', '三四五'));
    ui.draw();
    const right0 = rect(ui, 'right');
    const bottom0 = rect(ui, 'bottom');
    expect(rect(ui, 'left')).toEqual([10, 10, 28, 18]);
    expect(right0).toEqual([400 - 10 - 38, 10, 38, 18]);
    reset();
    ui.render(hud('一二三四五', '三四五'));
    ui.draw();
    expect(ui.stats.layouts).toBe(1);
    expect(measured()).toBe(1);
    expect(rect(ui, 'left')).toEqual([10, 10, 58, 18]);
    expect(rect(ui, 'right')).toEqual(right0);
    expect(rect(ui, 'bottom')).toEqual(bottom0);
    // 贴右边的那一块变宽：右边不动、往左长
    reset();
    ui.render(hud('一二三四五', '三四五六七八'));
    ui.draw();
    expect(ui.stats.layouts).toBe(1);
    expect(measured()).toBe(1);
    expect(rect(ui, 'right')).toEqual([400 - 10 - 68, 10, 68, 18]);
  });

  it('面板里多了、少了孩子：同样只重排这一块；结果和整屏从头排的一样', () => {
    const { ui } = counting();
    ui.render(hud('一二', '三四五'));
    ui.draw();
    ui.render(hud('一二', '三四五', ['多出来的一行', '再一行']));
    ui.draw();
    expect(ui.stats.layouts).toBe(1);
    const fresh = counting().ui;
    fresh.render(hud('一二', '三四五', ['多出来的一行', '再一行']));
    fresh.draw();
    for (const id of ['left', 'left-text', 'left-extra-0', 'left-extra-1', 'right', 'right-text', 'bottom', 'bottom-text']) expect(rect(ui, id), id).toEqual(rect(fresh, id));
    ui.render(hud('一二', '三四五'));
    ui.draw();
    expect(rect(ui, 'left')).toEqual([10, 10, 28, 18]);
  });

  it('面板自己贴边的位置变了（inset 换了）：要它的父亲重排', () => {
    const { ui } = counting();
    const at = (top: number) => box({ layout: { width: 400, height: 300 } }, [col({ id: 'p', look: solid, layout: { inset: { left: 10, top }, padding: 4 } }, [text('一二', { font: FONT, color: INK, wrap: false })])]);
    ui.render(at(10));
    ui.draw();
    ui.render(at(50));
    ui.draw();
    expect(rect(ui, 'p')).toEqual([10, 50, 28, 18]);
  });

  it('面板套面板：里面那块换字只排里面那块；外面那块换字连里面一起排', () => {
    const { ui, measured, reset } = counting();
    const tree = (outer: string, inner: string) =>
      box({ layout: { width: 400, height: 300 } }, [
        col({ id: 'outer', look: solid, layout: { inset: { left: 10, top: 10 }, padding: 4 } }, [
          text(outer, { id: 'outer-text', font: FONT, color: INK, wrap: false }),
          box({ id: 'inner', look: solid, layout: { inset: { right: -30, top: 0 } } }, [text(inner, { id: 'inner-text', font: FONT, color: INK, wrap: false })]),
        ]),
      ]);
    ui.render(tree('外面', '里'));
    ui.draw();
    const outer0 = rect(ui, 'outer');
    reset();
    ui.render(tree('外面', '里面的'));
    ui.draw();
    expect(ui.stats.layouts).toBe(1);
    // 只量了里面那一段字（量它自己多大一次、摆进去一次），外面那段没重新量
    expect(measured()).toBeLessThanOrEqual(2);
    expect(rect(ui, 'outer')).toEqual(outer0);
    expect(rect(ui, 'inner')[2]).toBe(30);
    reset();
    ui.render(tree('外面变长了', '里面的'));
    ui.draw();
    const fresh = counting().ui;
    fresh.render(tree('外面变长了', '里面的'));
    fresh.draw();
    for (const id of ['outer', 'outer-text', 'inner', 'inner-text']) expect(rect(ui, id), id).toEqual(rect(fresh, id));
  });
});

describe('布局：多了、少了脱离排列的孩子，不重排父亲', () => {
  const make = (): { ui: ReturnType<typeof testUi>; measured: () => number; reset: () => void } => {
    let n = 0;
    const ui = testUi({
      measure: (t, f) => {
        n++;
        return { width: t.length * f.size, height: f.size, lines: [t] };
      },
    });
    return { ui, measured: () => n, reset: () => (n = 0) };
  };
  const tree = (o: { toast?: string; extra?: boolean; flow?: string[] } = {}) =>
    col({ layout: { width: 400, height: 300, padding: 10, gap: 4 } }, [
      text('第一行', { key: 'a', id: 'a', font: FONT, color: INK, wrap: false }),
      ...(o.toast !== undefined ? [row({ key: 'toast', id: 'toast', look: solid, layout: { inset: { top: 100, left: 0, right: 0 }, justify: 'center' } }, [text(o.toast, { id: 'toast-text', font: FONT, color: INK, wrap: false })])] : []),
      text('第二行', { key: 'b', id: 'b', font: FONT, color: INK, wrap: false }),
      ...(o.flow ?? []).map((t, i) => text(t, { key: `f${i}`, id: `f${i}`, font: FONT, color: INK, wrap: false })),
      ...(o.extra === true ? [box({ key: 'badge', id: 'badge', look: solid, layout: { inset: { right: 5, bottom: 5 }, width: 20, height: 20 } })] : []),
    ]);

  it('冒出一条贴边的提示条：只量、只排它自己；原来的孩子不动；结果和从头排的一样', () => {
    const { ui, measured, reset } = make();
    ui.render(tree());
    ui.draw();
    const a0 = rect(ui, 'a');
    const b0 = rect(ui, 'b');
    reset();
    ui.render(tree({ toast: '自动开了货船宝箱' }));
    ui.draw();
    expect(ui.stats.layouts).toBe(1);
    // 只量了提示条里的字（量大小一次、摆进去一次）
    expect(measured()).toBeLessThanOrEqual(2);
    expect(rect(ui, 'a')).toEqual(a0);
    expect(rect(ui, 'b')).toEqual(b0);
    const fresh = make().ui;
    fresh.render(tree({ toast: '自动开了货船宝箱' }));
    fresh.draw();
    for (const id of ['a', 'b', 'toast', 'toast-text']) expect(rect(ui, id), id).toEqual(rect(fresh, id));
    // 再冒出一个角标、提示条收起：一样
    reset();
    ui.render(tree({ extra: true }));
    ui.draw();
    expect(ui.stats.layouts).toBe(1);
    expect(measured()).toBe(0);
    expect(rect(ui, 'badge')).toEqual([400 - 5 - 20, 300 - 5 - 20, 20, 20]);
    expect(ui.find('toast')).toBeNull();
    // 只是少了脱离排列的：不用排
    ui.render(tree());
    ui.draw();
    expect(ui.stats.layouts).toBe(0);
    expect(rect(ui, 'b')).toEqual(b0);
  });

  it('参与排列的孩子多了、少了、换了先后：照旧重排父亲', () => {
    const { ui } = make();
    ui.render(tree());
    ui.draw();
    ui.render(tree({ flow: ['第三行'], toast: '提示' }));
    ui.draw();
    const fresh = make().ui;
    fresh.render(tree({ flow: ['第三行'], toast: '提示' }));
    fresh.draw();
    for (const id of ['a', 'b', 'f0', 'toast']) expect(rect(ui, id), id).toEqual(rect(fresh, id));
    expect(rect(ui, 'f0')[1]).toBe(rect(ui, 'b')[1] + 14);
    ui.render(tree());
    ui.draw();
    expect(ui.find('f0')).toBeNull();
  });
});

describe('布局：横排里被挤窄的字', () => {
  // 汉字一个字宽 = 字号（10），19 个字 = 190：一行放得进 200，放不进 200 − 14 − 8 = 178
  const long = '赃物拿了就洗进牌库翻到它只出声不干活越';
  const lineH = FONT.size * 1.45;

  it('shrink：按挤窄之后的宽度换行，这一排跟着长高，下一排排在它下面', () => {
    const ui = testUi();
    ui.render(
      col({ layout: { width: 200 } }, [
        row({ id: 'r1', layout: { gap: 8, align: 'start' } }, [box({ layout: { width: 14, height: 10, shrink: 0 } }), text(long, { id: 't1', font: FONT, color: INK })]),
        row({ id: 'r2', layout: { gap: 8, align: 'start' } }, [text('下一条', { id: 't2', font: FONT, color: INK })]),
      ]),
    );
    expect(rect(ui, 't1')[2]).toBeLessThanOrEqual(178);
    expect(rect(ui, 't1')[3]).toBeCloseTo(lineH * 2);
    expect(rect(ui, 'r1')[3]).toBeCloseTo(lineH * 2);
    expect(rect(ui, 'r2')[1]).toBeCloseTo(lineH * 2);
  });

  it('grow：占剩下的宽度的字也一样', () => {
    const ui = testUi();
    ui.render(
      col({ layout: { width: 200 } }, [
        row({ id: 'r1', layout: { gap: 8 } }, [box({ layout: { width: 14, shrink: 0 } }), text(long, { id: 't1', font: FONT, color: INK, layout: { grow: 1 } })]),
        box({ id: 'next', look: solid, layout: { height: 10 } }),
      ]),
    );
    expect(rect(ui, 't1')[2]).toBeCloseTo(178);
    expect(rect(ui, 'r1')[3]).toBeCloseTo(lineH * 2);
    expect(rect(ui, 'next')[1]).toBeCloseTo(lineH * 2);
  });

  it('放得下的时候和原来一样：一行', () => {
    const ui = testUi();
    ui.render(col({ layout: { width: 300 } }, [row({ id: 'r1', layout: { gap: 8 } }, [box({ layout: { width: 14, shrink: 0 } }), text(long, { id: 't1', font: FONT, color: INK })]), box({ id: 'next', look: solid, layout: { height: 10 } })]));
    expect(rect(ui, 'r1')[3]).toBeCloseTo(lineH);
    expect(rect(ui, 'next')[1]).toBeCloseTo(lineH);
  });
});
