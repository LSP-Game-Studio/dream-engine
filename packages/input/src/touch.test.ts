import { describe, expect, it } from 'vitest';
import { TouchPad, aimed, button, createInput, layoutTouch, prompt, stick } from './index';

const DT = 1 / 60;
const make = (o: { width?: number; height?: number; leftHanded?: boolean } = {}) => {
  const i = createInput(
    {
      move: stick({ keys: 'wasd', in: ['hunt', 'post'] }),
      fire: aimed({ keys: ['Mouse0'], touch: 'primary', label: '射击', in: ['hunt'] }),
      dodge: button({ keys: ['Space'], touch: 'ring', label: '翻滚', in: ['hunt', 'post'] }),
      wire: button({ keys: ['KeyQ'], touch: 'ring', label: '绊索', in: ['hunt'] }),
      bag: button({ keys: ['Tab'], touch: 'corner', label: '行囊' }),
      hidden: button({ keys: ['F9'] }),
      use: prompt({ keys: ['KeyE'], in: ['hunt', 'post'] }),
    },
    { contexts: ['hunt', 'post', 'menu'] },
  );
  const p = new TouchPad(i);
  p.resize({ width: o.width ?? 844, height: o.height ?? 390, leftHanded: o.leftHanded ?? false, insets: { top: 0, right: 47, bottom: 21, left: 47 } });
  const at = (id: string) => p.view().controls.find((c) => c.id === id)!;
  return { i, p, at };
};

describe('摆法', () => {
  const sizes = [[667, 375], [844, 390], [932, 430], [1180, 820], [390, 844], [360, 640]] as const;
  it('每种屏幕上：都在安全区里、互相不叠、够手指点', () => {
    for (const [w, h] of sizes)
      for (const leftHanded of [false, true]) {
        const n = { top: 10, right: 47, bottom: 21, left: 47 };
        const { controls } = layoutTouch({ width: w, height: h, insets: n, leftHanded }, [{ id: 'a', kind: 'primary', label: '' }, ...['b', 'c', 'd', 'e'].map((id) => ({ id, kind: 'ring' as const, label: '' })), { id: 'p', kind: 'prompt', label: '终结切肉' }, { id: 'm', kind: 'corner', label: '' }]);
        for (const c of controls) {
          expect(c.r, `${c.id} 半径`).toBeGreaterThanOrEqual(22);
          expect(c.x - c.w / 2 >= n.left && c.x + c.w / 2 <= w - n.right && c.y - c.r >= n.top && c.y + c.r <= h - n.bottom, `${w}×${h} ${c.id} 在安全区里`).toBe(true);
          for (const o of controls) if (o !== c) expect(Math.abs(o.x - c.x) >= (o.w + c.w) / 2 || Math.abs(o.y - c.y) >= o.r + c.r || Math.hypot(o.x - c.x, o.y - c.y) >= o.r + c.r, `${w}×${h} ${c.id} 和 ${o.id} 叠了`).toBe(true);
        }
      }
  });
  it('只摆此刻能用的；交互有了文字才冒出来', () => {
    const { i, p } = make();
    const ids = () => p.view().controls.map((c) => c.id);
    expect(ids()).toEqual(['fire', 'dodge', 'wire', 'bag']);
    i.prompt('use', '切肉');
    expect(ids()).toContain('use');
    i.use('post');
    expect(ids()).toEqual(['dodge', 'bag', 'use']);
    i.use('menu');
    expect(ids()).toEqual(['bag']);
    expect(p.view().stick).toBeNull();
  });
  it('左手模式：摇杆在右、按钮在左', () => {
    const { p, at, i } = make({ leftHanded: true });
    expect(at('fire').x).toBeLessThan(200);
    expect(p.down(1, 700, 300)).toBe(true);
    p.move(1, 760, 300);
    expect(i.tick(DT).move.x).toBeGreaterThan(0.5);
  });
});

describe('手势', () => {
  it('摇杆：哪里落指哪里起；上为正；松手停', () => {
    const { i, p } = make();
    expect(p.down(1, 200, 250)).toBe(true);
    expect(i.device).toBe('touch');
    p.move(1, 200, 190);
    let m = i.tick(DT).move;
    expect([m.x, m.y].map((v) => +v.toFixed(2))).toEqual([0, 1]);
    expect(m.reach).toBeGreaterThan(0.7);
    p.move(1, 200, 100);
    m = i.tick(DT).move;
    expect([+m.y.toFixed(2), +m.reach.toFixed(2)]).toEqual([1, 1.5]);
    p.move(1, 200, 250);
    p.up(1);
    p.down(1, 200, 250);
    p.move(1, 206, 250);
    m = i.tick(DT).move;
    expect(Math.hypot(m.x, m.y)).toBe(0);
    p.move(1, 400, 250);
    p.move(1, 330, 250);
    // 拖出去很远：底盘跟着走，往回一拉就反向
    expect(i.tick(DT).move.x).toBeLessThan(1);
    p.up(1);
    expect(i.tick(DT).move.x).toBe(0);
  });
  it('摇杆和按钮同时用，互不影响', () => {
    const { i, p, at } = make();
    p.down(1, 150, 250);
    p.move(1, 230, 250);
    p.down(2, at('dodge').x, at('dodge').y);
    expect(i.tick(DT)).toMatchObject({ move: { x: 1 }, dodge: { pressed: true } });
    p.up(2);
    expect(i.tick(DT)).toMatchObject({ move: { x: 1 }, dodge: { released: true } });
  });
  it('大圆：点一下 = 自动瞄；手抖几像素不算拖', () => {
    const { i, p, at } = make();
    const c = at('fire');
    p.down(1, c.x + 12, c.y + 8);
    p.move(1, c.x + 18, c.y + 3);
    expect(i.tick(DT).fire).toMatchObject({ held: true, aim: { kind: 'auto' } });
    p.up(1);
    expect(i.tick(DT).fire).toMatchObject({ released: true, aim: { kind: 'auto' } });
  });
  it('大圆：拖出去朝那边放，松手时方向还在', () => {
    const { i, p, at } = make();
    const c = at('fire');
    p.down(1, c.x, c.y);
    p.move(1, c.x - 80, c.y);
    expect(i.tick(DT).fire.aim).toMatchObject({ kind: 'dir', x: -1 });
    p.up(1);
    expect(i.tick(DT).fire).toMatchObject({ released: true, aim: { kind: 'dir', x: -1 } });
  });
  it('大圆：拖出去又拖回来 = 取消', () => {
    const { i, p, at } = make();
    const c = at('fire');
    p.down(1, c.x, c.y);
    p.move(1, c.x - 80, c.y);
    i.tick(DT);
    p.move(1, c.x - 4, c.y);
    expect(at('fire').cancelling).toBe(true);
    p.up(1);
    expect(i.tick(DT).fire).toMatchObject({ cancelled: true, released: false });
  });
  it('系统把手指收走：取消，不会射出去', () => {
    const { i, p, at } = make();
    p.down(1, at('fire').x, at('fire').y);
    i.tick(DT);
    p.up(1, true);
    expect(i.tick(DT).fire).toMatchObject({ cancelled: true, released: false });
  });
  it('点了交互它就收起来：手指还在也不出错', () => {
    const { i, p, at } = make();
    i.prompt('use', '切肉');
    p.down(1, at('use').x, at('use').y);
    expect(i.tick(DT).use.pressed).toBe(true);
    i.prompt('use', null);
    p.move(1, 700, 200);
    p.up(1);
    expect(i.tick(DT).use).toMatchObject({ held: false, pressed: false });
  });
  it('没落在控件上的不收', () => {
    const { p } = make();
    expect(p.down(1, 420, 40)).toBe(false);
    expect(p.down(1, 100, 30)).toBe(false);
  });
});
