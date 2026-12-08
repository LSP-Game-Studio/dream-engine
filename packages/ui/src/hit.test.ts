import { describe, expect, it } from 'vitest';
import { box, col, scroll } from './build';
import { feed, testUi } from './testing';

const solid = { fill: [1, 1, 1, 1] as const };

describe('命中测试', () => {
  it('重叠：后面的兄弟盖在前面的上面', () => {
    const ui = testUi();
    const taps: string[] = [];
    ui.render(
      box({}, [
        box({ id: 'under', look: solid, onTap: () => taps.push('under'), layout: { width: 100, height: 100 } }),
        box({ id: 'over', look: solid, onTap: () => taps.push('over'), layout: { width: 50, height: 50, inset: { left: 25, top: 25 } } }),
      ]),
    );
    ui.draw();
    feed(ui, 'mouse', [
      ['down', 40, 40, 0],
      ['up', 40, 40, 0.05],
      ['down', 10, 10, 0.2],
      ['up', 10, 10, 0.25],
    ]);
    expect(taps).toEqual(['over', 'under']);
    // 盖住了中心点：under 的中心 (50, 50) 在 over 里面
    expect(ui.find('under')!.visible).toBe(false);
    expect(ui.find('over')!.visible).toBe(true);
  });

  it('透明的排版盒子不挡指针（交给世界）；画了底色的挡', () => {
    const ui = testUi();
    ui.render(box({}, [box({ id: 'clear', layout: { width: 100, height: 100 } }), box({ id: 'panel', look: solid, layout: { width: 100, height: 100, inset: { left: 200 } } })]));
    ui.draw();
    expect(ui.pointer({ type: 'move', id: 1, x: 50, y: 50, device: 'mouse', time: 0 })).toBe(false);
    expect(ui.pointer({ type: 'move', id: 1, x: 250, y: 50, device: 'mouse', time: 0 })).toBe(true);
  });

  it('滚动区裁掉的部分点不到：点穿到下面的东西', () => {
    const ui = testUi();
    const taps: string[] = [];
    ui.render(
      box({}, [
        box({ id: 'behind', look: solid, onTap: () => taps.push('behind'), layout: { width: 200, height: 300 } }),
        scroll({ id: 'sc', layout: { width: 200, height: 100, inset: { left: 0, top: 0 } } }, [
          col({}, [
            box({ id: 'top', look: solid, onTap: () => taps.push('top'), layout: { height: 80 } }),
            box({ id: 'low', look: solid, onTap: () => taps.push('low'), layout: { height: 80 } }),
          ]),
        ]),
      ]),
    );
    ui.draw();
    // low 在内容里的 80–160，可视区只到 100：y = 150 那一截被裁掉了
    feed(ui, 'mouse', [
      ['down', 50, 150, 0],
      ['up', 50, 150, 0.05],
      ['down', 50, 90, 0.2],
      ['up', 50, 90, 0.25],
    ]);
    expect(taps).toEqual(['behind', 'low']);
    const low = ui.find('low')!;
    expect([low.y, low.height]).toEqual([80, 20]);
  });

  it('禁用的不响应，也不出悬停的样子', () => {
    const ui = testUi();
    let taps = 0;
    ui.render(box({ id: 'b', disabled: true, look: solid, states: { hover: { fill: [1, 0, 0, 1] } }, onTap: () => taps++, layout: { width: 50, height: 50 } }));
    ui.draw();
    feed(ui, 'mouse', [
      ['move', 10, 10, 0],
      ['down', 10, 10, 0.1],
      ['up', 10, 10, 0.15],
    ]);
    expect(taps).toBe(0);
    expect(ui.find('b')!.hover).toBeUndefined();
    expect(ui.find('b')!.disabled).toBe(true);
  });
});
