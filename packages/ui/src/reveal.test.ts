import { describe, expect, it } from 'vitest';
import { box, col, scroll } from './build';
import { testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };

function make() {
  const ui = testUi({}, 400, 300, 2);
  // 滚动区在 (10, 20) 起、120 × 60 u；里面 5 块，每块 30 高；外面还有一块不在滚动区里的
  ui.render(
    box({ layout: { padding: [20, 10] } }, [
      scroll({ id: 'sc', layout: { width: 120, height: 60 } }, [col({}, [0, 1, 2, 3, 4].map((i) => box({ id: `b${i}`, look: solid, layout: { height: 30 } })))]),
      box({ id: 'out', look: solid, layout: { height: 20 } }),
    ]),
  );
  ui.draw();
  return ui;
}

describe('reveal：把控件滚进可视范围', () => {
  it('在下面看不见：往下滚到它整个露出来（离下边 margin）', () => {
    const ui = make();
    expect(ui.find('b3')!.visible).toBe(false);
    expect(ui.reveal('b3', 0)).toBe(true);
    // b3 在内容里 90–120，可视区 60 高 → 滚 60
    expect(ui.find('sc')!.scroll).toBe(60);
    expect(ui.find('b3')).toMatchObject({ visible: true, height: 60 });
  });

  it('在上面看不见：往回滚到它的上边', () => {
    const ui = make();
    ui.scrollTo('sc', 90);
    expect(ui.reveal('b0', 0)).toBe(true);
    expect(ui.find('sc')!.scroll).toBe(0);
  });

  it('本来就整个看得见、不在滚动区里、没有这个 id：不动，返回 false', () => {
    const ui = make();
    expect(ui.reveal('b0', 0)).toBe(false);
    expect(ui.reveal('out')).toBe(false);
    expect(ui.reveal('nope')).toBe(false);
    expect(ui.find('sc')!.scroll).toBe(0);
  });

  it('滚到底也够不着的部分：夹在范围里', () => {
    const ui = make();
    ui.reveal('b4', 20);
    expect(ui.find('sc')!.scroll).toBe(90);
  });
});
