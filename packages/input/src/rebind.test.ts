import { describe, expect, it } from 'vitest';
import { TouchPad, button, createInput, stick } from './index';

const DT = 1 / 60;
const make = () =>
  createInput(
    {
      move: stick({ keys: 'wasd' }),
      dodge: button({ keys: ['Space'], pad: ['B'], label: '翻滚', in: ['hunt', 'post'] }),
      wire: button({ keys: ['KeyQ', 'Mouse2'], pad: ['LB'], label: '绊索', in: ['hunt'] }),
      pour: button({ keys: ['KeyQ'], pad: ['LB'], label: '倒茶', in: ['post'] }),
      pause: button({ keys: ['Escape', 'KeyP'], label: '暂停', fixed: true }),
    },
    { contexts: ['hunt', 'post'] },
  );
const hit = (i: ReturnType<typeof make>, code: string) => {
  i.keyDown(code);
  const t = i.tick(DT), f = { dodge: { ...t.dodge }, pause: { ...t.pause } };
  i.keyUp(code);
  i.tick(DT);
  return f;
};

describe('改键', () => {
  it('换成没人用的键：新键管用、旧键不管用，提示跟着变', () => {
    const i = make();
    expect(i.rebind('dodge', 'keys', 'KeyF')).toEqual({ ok: true, swapped: null });
    expect(hit(i, 'KeyF').dodge.pressed).toBe(true);
    expect(hit(i, 'Space').dodge.pressed).toBe(false);
    expect(i.glyph('dodge')?.text).toBe('F');
    expect(i.specs.dodge.keys).toEqual(['Space']);
  });
  it('撞了就对调；同一个动作的两个键之间也行', () => {
    const i = make();
    expect(i.rebind('dodge', 'pad', 'LB')).toEqual({ ok: true, swapped: 'wire' });
    expect(i.rebind('wire', 'keys', 'Mouse2')).toEqual({ ok: true, swapped: null });
    expect(i.binding('wire').keys).toEqual(['Mouse2', 'KeyQ']);
  });
  it('那个键在两个场合各管一件事：整套对调，不留冲突，也不拒绝', () => {
    const i = make();
    expect(i.rebind('dodge', 'keys', 'KeyQ').ok).toBe(true);
    expect([i.binding('dodge').keys, i.binding('wire').keys, i.binding('pour').keys]).toEqual([['KeyQ'], ['Space', 'Mouse2'], ['Space']]);
    const j = make();
    expect(j.rebind('wire', 'keys', 'Space')).toEqual({ ok: true, swapped: 'dodge' });
    expect([j.binding('dodge').keys, j.binding('wire').keys, j.binding('pour').keys]).toEqual([['KeyQ'], ['Space', 'Mouse2'], ['Space']]);
  });
  it('写死的动作不让改，它的键也抢不走', () => {
    const i = make();
    expect(i.rebind('pause', 'keys', 'KeyO')).toEqual({ ok: false, by: 'pause' });
    expect(i.rebind('dodge', 'keys', 'KeyP')).toEqual({ ok: false, by: 'pause' });
    expect(hit(i, 'Space').dodge.pressed).toBe(true);
  });
  it('推杆按方向改；四个方向之间也能对调', () => {
    const i = make();
    expect(i.rebind('move', 'keys', 'KeyI', 'up').ok).toBe(true);
    i.keyDown('KeyI');
    expect(i.tick(DT).move.y).toBe(1);
    i.keyUp('KeyI');
    expect(i.rebind('move', 'keys', 'KeyA', 'right')).toMatchObject({ ok: true });
    i.keyDown('KeyA');
    expect(i.tick(DT).move.x).toBe(1);
    i.keyUp('KeyA');
    i.keyDown('KeyD');
    expect(i.tick(DT).move.x).toBe(-1);
  });
  it('手柄按钮；不存在的按钮名不收', () => {
    const i = make();
    expect(i.rebind('dodge', 'pad', 'Y').ok).toBe(true);
    expect(i.binding('dodge').pad).toEqual(['Y']);
    expect(i.rebind('dodge', 'pad', 'nope').ok).toBe(false);
  });
  it('存了读回来一样；坏数据、打架的数据整份不用', () => {
    const i = make(), j = make();
    i.rebind('dodge', 'keys', 'KeyF');
    i.rebind('move', 'keys', 'KeyI', 'up');
    const text = JSON.stringify(i.saveBindings());
    expect(j.loadBindings(JSON.parse(text))).toBe(true);
    expect(j.saveBindings()).toEqual(JSON.parse(text));
    for (const bad of [null, 3, 'x', { dodge: { keys: ['KeyW'] } }]) {
      const k = make();
      expect(k.loadBindings(bad)).toBe(false);
      expect(k.saveBindings()).toEqual({});
    }
    const k = make();
    expect(k.loadBindings({ gone: { keys: ['KeyG'] }, dodge: { keys: 5 }, pause: { keys: ['KeyO'] } })).toBe(true);
    expect(k.saveBindings()).toEqual({});
    i.resetBindings();
    expect(i.saveBindings()).toEqual({});
  });
  it('更新后多了一个动作，缺省键撞上玩家早就改过的：玩家的留着，新动作让出来', () => {
    const now = () => createInput({ dodge: button({ keys: ['Space'], pad: ['B'] }), sprint: button({ keys: ['ShiftLeft', 'ShiftRight'], pad: ['L3'] }), pause: button({ keys: ['Escape'], fixed: true }) });
    const i = now();
    expect(i.loadBindings({ dodge: { keys: ['ShiftLeft'], pad: ['L3'] } })).toBe(true);
    expect([i.binding('dodge').keys, i.binding('sprint').keys, i.binding('sprint').pad]).toEqual([['ShiftLeft'], ['ShiftRight'], []]);
    // 写死的不让：整份不用
    const j = now();
    expect(j.loadBindings({ dodge: { keys: ['Escape'] } })).toBe(false);
    expect(j.binding('dodge').keys).toEqual(['Space']);
  });
  it('等着按键时那一下不触发动作；Esc 取消', () => {
    const i = make(), got: (string | null)[] = [];
    i.listen('keys', (c) => got.push(c));
    expect(hit(i, 'Space').dodge.pressed).toBe(false);
    i.listen('keys', (c) => got.push(c));
    expect(hit(i, 'Escape').pause.pressed).toBe(false);
    i.listen('pad', (c) => got.push(c))();
    expect(got).toEqual(['Space', null, null]);
    expect(hit(i, 'Space').dodge.pressed).toBe(true);
  });
});

describe('一只手玩的摇杆', () => {
  it('anywhere：下面三分之二哪儿都能起，左手模式也不挪', () => {
    for (const leftHanded of [false, true]) {
      const p = new TouchPad(createInput({ move: stick({ keys: 'wasd' }) }));
      p.resize({ width: 390, height: 844, stick: 'anywhere', leftHanded });
      expect(p.down(1, 350, 700)).toBe(true);
      p.up(1);
      expect(p.down(1, 30, 400)).toBe(true);
      p.up(1);
      expect(p.down(1, 200, 200)).toBe(false);
    }
  });
});
