import { describe, expect, it } from 'vitest';
import { PAD, PadPointer, PadReader, aimed, button, createInput, nearest, padStyle, prompt, stick } from './index';
import type { PadButton, PadSnapshot } from './index';

const DT = 1 / 60;
const make = () =>
  createInput(
    {
      move: stick({ keys: 'wasd', pad: 'left' }),
      fire: aimed({ keys: ['Mouse0'], pad: ['RT'], padAim: 'right', touch: 'primary', in: ['hunt'], label: '弩' }),
      dodge: button({ keys: ['Space'], pad: ['B'], touch: 'ring', in: ['hunt', 'serve'] }),
      serve: button({ keys: ['Mouse0'], pad: ['A'], in: ['serve'] }),
      interact: prompt({ keys: ['KeyE'], pad: ['X'], in: ['hunt', 'serve'] }),
      close: button({ keys: ['Escape'], pad: ['B'], in: ['menu'] }),
    },
    { contexts: ['hunt', 'serve', 'menu'], names: { Space: '空格' } },
  );
const gamepad = (o: { on?: PadButton[]; lx?: number; ly?: number; rx?: number; ry?: number; rt?: number; id?: string } = {}): PadSnapshot => ({
  id: o.id ?? 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e)',
  axes: [o.lx ?? 0, o.ly ?? 0, o.rx ?? 0, o.ry ?? 0],
  buttons: Array.from({ length: 16 }, (_, i) => {
    const on = (o.on ?? []).some((b) => PAD[b] === i), v = i === PAD.RT && o.rt !== undefined ? o.rt : on ? 1 : 0;
    return { pressed: v > 0, value: v };
  }),
});

describe('按下和松开的时序', () => {
  it('按下不会丢，也不会报两次', () => {
    const i = make();
    i.keyDown('Space');
    // 好几个 tick 之后才走：照样收到
    expect(i.tick(DT).dodge).toMatchObject({ pressed: true, held: true, released: false });
    expect(i.tick(DT).dodge).toMatchObject({ pressed: false, held: true });
    i.keyUp('Space');
    expect(i.tick(DT).dodge).toMatchObject({ held: false, released: true });
    expect(i.tick(DT).dodge).toMatchObject({ held: false, released: false });
  });
  it('一个 tick 之内按下又松开：先 held，下一个 tick 才 released', () => {
    const i = make();
    i.keyDown('Mouse0');
    i.keyUp('Mouse0');
    expect(i.tick(DT).fire).toMatchObject({ pressed: true, held: true, released: false });
    expect(i.tick(DT).fire).toMatchObject({ pressed: false, held: false, released: true });
  });
  it('两个 tick 之间松开又按下：先收尾，再报新的一次', () => {
    const i = make();
    i.keyDown('Space');
    i.tick(DT);
    i.keyUp('Space');
    i.keyDown('Space');
    expect(i.tick(DT).dodge).toMatchObject({ released: true, pressed: false });
    expect(i.tick(DT).dodge).toMatchObject({ released: false, pressed: true, held: true });
  });
  it('按着的重复按下不算新的一次；松开那一下还给出按了多久', () => {
    const i = make();
    i.keyDown('Mouse0');
    for (let k = 0; k < 30; k++) {
      i.keyDown('Mouse0');
      expect(i.tick(DT).fire.pressed).toBe(k === 0);
    }
    i.keyUp('Mouse0');
    expect(i.tick(DT).fire.heldFor).toBeCloseTo(0.5, 5);
    expect(i.tick(DT).fire.heldFor).toBe(0);
  });
  it('两个来源按着同一个动作：都松开才算松开', () => {
    const i = make();
    i.keyDown('Space');
    i.feedPad(gamepad({ on: ['B'] }), DT);
    i.tick(DT);
    i.keyUp('Space');
    expect(i.tick(DT).dodge.held).toBe(true);
    i.feedPad(gamepad(), DT);
    expect(i.tick(DT).dodge.released).toBe(true);
  });
});

describe('取消和场合', () => {
  it('失焦：取消，不是松开', () => {
    const i = make();
    i.keyDown('Mouse0');
    i.tick(DT);
    i.cancelAll();
    expect(i.tick(DT).fire).toMatchObject({ held: false, released: false, cancelled: true });
    expect(i.tick(DT).fire.cancelled).toBe(false);
  });
  it('进菜单：按着的开火取消；菜单里的键不漏给打猎', () => {
    const i = make();
    i.keyDown('Mouse0');
    i.tick(DT);
    i.use('menu');
    const f = i.tick(DT);
    expect(f.fire).toMatchObject({ cancelled: true, released: false });
    i.feedPad(gamepad({ on: ['B'] }), DT);
    expect(i.tick(DT)).toMatchObject({ close: { pressed: true }, dodge: { pressed: false } });
    // 关菜单的那一下 B 还按着：回到打猎不会变成翻滚
    i.use('hunt');
    expect(i.tick(DT).dodge).toMatchObject({ pressed: false, held: false });
    i.feedPad(gamepad(), DT);
    i.feedPad(gamepad({ on: ['B'] }), DT);
    expect(i.tick(DT).dodge.pressed).toBe(true);
  });
  it('两个场合都有的动作换场合不断', () => {
    const i = make();
    i.keyDown('Space');
    i.tick(DT);
    i.use('serve');
    expect(i.tick(DT).dodge).toMatchObject({ held: true, cancelled: false });
  });
  it('推着方向开关菜单：回来接着走', () => {
    const i = createInput({ move: stick({ keys: 'wasd', in: ['a'] }), x: button({ keys: ['KeyX'] }) }, { contexts: ['a', 'b'] });
    i.keyDown('KeyD');
    expect(i.tick(DT).move.x).toBe(1);
    i.use('b');
    expect(i.tick(DT).move.x).toBe(0);
    i.use('a');
    expect(i.tick(DT).move.x).toBe(1);
  });
  it('同一个键在不同场合是不同的动作', () => {
    const i = make();
    i.use('serve');
    i.keyDown('Mouse0');
    expect(i.tick(DT)).toMatchObject({ serve: { pressed: true }, fire: { pressed: false } });
  });
});

describe('交互提示', () => {
  it('没给文字就没有这个交互', () => {
    const i = make();
    expect(i.keyDown('KeyE')).toBe(false);
    expect(i.tick(DT).interact.pressed).toBe(false);
    expect(i.hints().some((h) => h.id === 'interact')).toBe(false);
    i.keyUp('KeyE');
    i.prompt('interact', '切肉');
    expect(i.keyDown('KeyE')).toBe(true);
    expect(i.tick(DT).interact.pressed).toBe(true);
  });
  it('提示跟着设备换', () => {
    const i = make();
    i.prompt('interact', '切肉');
    const hint = () => i.hints().find((h) => h.id === 'interact')!;
    expect(hint()).toMatchObject({ label: '切肉', glyph: { device: 'keys', text: 'E' } });
    i.feedPad(gamepad({ on: ['A'] }), DT);
    expect(hint().glyph).toEqual({ device: 'pad', text: 'X', pad: 'X' });
    i.feedPad(gamepad({ on: ['A'], id: 'DualSense Wireless Controller (Vendor: 054c)' }), DT);
    expect(hint().glyph.text).toBe('□');
    i.touchDown('dodge');
    expect(hint().glyph).toEqual({ device: 'touch', text: '' });
    i.keyDown('KeyW');
    expect(i.glyph('dodge')!.text).toBe('空格');
  });
  it('走开了：按着的交互作废', () => {
    const i = make();
    i.prompt('interact', '切肉');
    i.keyDown('KeyE');
    i.prompt('interact', null);
    expect(i.tick(DT).interact).toMatchObject({ pressed: false, held: false });
  });
});

describe('推杆和瞄准', () => {
  it('方向：右和上为正，斜着不加速，键和摇杆合起来也不过 1', () => {
    const i = make();
    i.keyDown('KeyW');
    i.keyDown('KeyD');
    let m = i.tick(DT).move;
    expect([m.x, m.y].map((v) => +v.toFixed(3))).toEqual([0.707, 0.707]);
    i.feedPad(gamepad({ lx: 1 }), DT);
    m = i.tick(DT).move;
    expect(Math.hypot(m.x, m.y)).toBeLessThanOrEqual(1.000001);
    i.keyUp('KeyW');
    i.keyUp('KeyD');
    i.feedPad(gamepad({ ly: -1 }), DT);
    expect(i.tick(DT).move.y).toBeCloseTo(1, 5);
  });
  it('摇杆的死区：漂一点当没有，过了死区从 0 起', () => {
    const i = make();
    i.feedPad(gamepad({ lx: 0.12, ly: 0.08 }), DT);
    expect(i.tick(DT).move).toEqual({ x: 0, y: 0, reach: 0 });
    expect(i.device).toBe('keys');
    i.feedPad(gamepad({ lx: 0.2 }), DT);
    expect(i.tick(DT).move.x).toBeLessThan(0.05);
  });
  it('鼠标给点；手柄给方向，不推就是 auto', () => {
    const i = make();
    expect(i.tick(DT).fire.aim).toEqual({ kind: 'auto' });
    i.mouseMove(300, 200);
    expect(i.tick(DT).fire.aim).toEqual({ kind: 'point', x: 300, y: 200 });
    i.feedPad(gamepad({ rt: 1 }), DT);
    expect(i.tick(DT).fire).toMatchObject({ held: true, aim: { kind: 'auto' } });
    i.feedPad(gamepad({ rt: 1, rx: 1 }), DT);
    expect(i.tick(DT).fire.aim).toMatchObject({ kind: 'dir', x: 1 });
  });
  it('松扳机时摇杆已经回中：还朝最后瞄的方向放', () => {
    const i = make();
    i.feedPad(gamepad({ rt: 1, ry: -1 }), DT);
    i.tick(DT);
    i.feedPad(gamepad({ rt: 1 }), DT);
    i.tick(DT);
    i.feedPad(gamepad({ rt: 0 }), DT);
    expect(i.tick(DT).fire).toMatchObject({ released: true, aim: { kind: 'dir', y: 1 } });
  });
  it('触屏：拖着瞄、拖回去取消', () => {
    const i = make();
    i.touchDown('fire');
    i.touchAim('fire', { kind: 'dir', x: 0, y: 1, amount: 0.5 });
    expect(i.tick(DT).fire).toMatchObject({ held: true, aim: { kind: 'dir', amount: 0.5 } });
    i.touchCancel('fire');
    expect(i.tick(DT).fire).toMatchObject({ cancelled: true, released: false });
  });
});

describe('换设备', () => {
  it('鼠标抖一下不算，挪开了才算', () => {
    const i = make(), seen: string[] = [];
    i.onDevice((d) => seen.push(d));
    i.mouseMove(100, 100);
    i.feedPad(gamepad({ on: ['A'] }), DT);
    i.mouseMove(103, 101);
    expect(i.device).toBe('pad');
    i.mouseMove(160, 101);
    expect(i.device).toBe('keys');
    expect(seen).toEqual(['pad', 'keys']);
  });
  it('没用的键不换设备、也不拦', () => {
    const i = make();
    i.feedPad(gamepad({ on: ['A'] }), DT);
    expect(i.keyDown('F5')).toBe(false);
    expect(i.device).toBe('pad');
  });
  it('拔掉手柄：按着的都松开', () => {
    const i = make();
    i.feedPad(gamepad({ on: ['B'], lx: 1 }), DT);
    i.tick(DT);
    i.feedPad(null, DT);
    expect(i.tick(DT)).toMatchObject({ dodge: { released: true }, move: { x: 0, y: 0 } });
  });
  it('认得出是哪家的', () => {
    expect([padStyle('DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)'), padStyle('Pro Controller (Vendor: 057e)'), padStyle('Xbox 360 Controller')]).toEqual(['ps', 'switch', 'xbox']);
  });
});

describe('写错的表', () => {
  it('同一个场合里一个键绑了两件事', () => {
    expect(() => createInput({ a: button({ keys: ['KeyE'] }), b: button({ keys: ['KeyE'] }) })).toThrow('KeyE');
    expect(() => createInput({ m: stick({ keys: 'wasd' }), b: button({ keys: ['KeyW'] }) })).toThrow('KeyW');
  });
  it('没有的场合', () => {
    expect(() => createInput({ a: button({ in: ['x'] }) }, { contexts: ['y'] })).toThrow('x');
    expect(() => make().use('nope' as 'hunt')).toThrow('nope');
  });
});

describe('手柄读数和菜单指针', () => {
  it('扳机有回差；十字键按住连发', () => {
    const r = new PadReader();
    expect(r.read(gamepad({ rt: 0.3 }), DT).held.has('RT')).toBe(false);
    expect(r.read(gamepad({ rt: 0.4 }), DT).pressed.has('RT')).toBe(true);
    expect(r.read(gamepad({ rt: 0.25 }), DT).held.has('RT')).toBe(true);
    expect(r.read(gamepad({ rt: 0.1 }), DT).released.has('RT')).toBe(true);
    let taps = 0;
    for (let k = 0; k < 60; k++) if (r.read(gamepad({ on: ['DOWN'] }), DT).taps.has('DOWN')) taps++;
    expect(taps).toBeGreaterThan(8);
    expect(taps).toBeLessThan(13);
  });
  it('十字键跳到那个方向上最近的按钮', () => {
    const a = { x: 0, y: 0, w: 100, h: 40 }, b = { x: 0, y: 60, w: 100, h: 40 }, c = { x: 200, y: 0, w: 100, h: 40 };
    expect(nearest([a, b, c], 50, 20, 0, 1)).toBe(b);
    expect(nearest([a, b, c], 50, 20, 1, 0)).toBe(c);
    expect(nearest([a, b, c], 50, 20, -1, 0)).toBeNull();
    const p = new PadPointer(), r = new PadReader();
    p.reset(a, 800, 600);
    const o = p.update(r.read(gamepad({ on: ['DOWN', 'A'] }), DT), DT, [a, b, c], 800, 600);
    expect(o).toMatchObject({ x: 50, y: 80, down: true, moved: true });
    for (let k = 0; k < 600; k++) p.update(r.read(gamepad({ lx: 1, ly: 1 }), DT), DT, [], 800, 600);
    expect([p.x, p.y]).toEqual([799, 599]);
  });
});
