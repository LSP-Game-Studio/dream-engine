import { describe, expect, it } from 'vitest';
import { KeyGate, button, createInput, stick } from './index';

const DT = 1 / 60;
const make = () => {
  const i = createInput(
    {
      move: stick({ keys: 'wasd', in: ['hunt', 'post'] }),
      sprint: button({ keys: ['ShiftLeft'], in: ['hunt'] }),
      stalk: button({ keys: ['AltLeft', 'KeyC'], in: ['hunt'] }),
      dodge: button({ keys: ['Space'], in: ['hunt'] }),
    },
    { contexts: ['hunt', 'post', 'menu'] },
  );
  const g = new KeyGate(i);
  return { i, g, press: (code: string, m: { alt?: boolean; ctrl?: boolean; meta?: boolean } = {}) => g.down({ code, altKey: m.alt ?? code.startsWith('Alt'), ctrlKey: m.ctrl ?? code.startsWith('Control'), metaKey: m.meta ?? code.startsWith('Meta') }) };
};

describe('按住的修饰键', () => {
  it('按住 Shift：方向和别的键照常', () => {
    const { i, press } = make();
    press('ShiftLeft');
    press('KeyD');
    press('Space');
    expect(i.tick(DT)).toMatchObject({ sprint: { held: true }, move: { x: 1 }, dodge: { pressed: true } });
  });
  it('按住 Alt：方向键照收，浏览器的组合键和松开时的菜单都拦下', () => {
    const { i, g, press } = make();
    expect(press('AltLeft')).toBe(true);
    expect(press('KeyD', { alt: true })).toBe(true);
    expect(press('ArrowLeft', { alt: true })).toBe(true);
    expect(i.tick(DT)).toMatchObject({ stalk: { held: true }, move: { x: 0 } });
    g.up('ArrowLeft');
    expect(i.tick(DT).move.x).toBe(1);
    // 没绑的字母也拦：Alt+E 会打开浏览器的菜单
    expect(press('KeyE', { alt: true })).toBe(true);
    // 系统的不碰
    expect(press('F4', { alt: true })).toBe(false);
    expect(g.up('AltLeft')).toBe(true);
    expect(i.tick(DT).stalk).toMatchObject({ held: false, released: true });
    expect(g.up('KeyD')).toBe(false);
  });
  it('这个场合用不着 Alt：组合键还是浏览器的', () => {
    const { i, g, press } = make();
    i.use('post');
    expect(press('AltLeft')).toBe(false);
    expect(press('KeyD', { alt: true })).toBe(false);
    expect(i.tick(DT).move.x).toBe(0);
    expect(g.up('AltLeft')).toBe(false);
  });
  it('按着的时候切走：都松开；回来之后不留半个 Alt', () => {
    const { i, g, press } = make();
    press('ShiftLeft');
    press('AltLeft');
    i.tick(DT);
    g.lost();
    i.cancelAll();
    expect(i.tick(DT)).toMatchObject({ sprint: { held: false, cancelled: true }, stalk: { held: false, cancelled: true } });
    expect(press('KeyD', { alt: true })).toBe(false);
  });
  it('Ctrl、⌘ 按着：整个让给浏览器', () => {
    const { i, press } = make();
    expect(press('ControlLeft')).toBe(false);
    expect(press('KeyD', { ctrl: true })).toBe(false);
    expect(press('KeyD', { meta: true })).toBe(false);
    expect(i.tick(DT).move.x).toBe(0);
  });
  it('Ctrl 绑不上：表里写了当场报错，设置里按它回一句不行，原来的键还在', () => {
    expect(() => createInput({ crouch: button({ keys: ['ControlLeft'] }) })).toThrow(/Ctrl\+W/);
    const { i, press } = make(), got: (string | null)[] = [];
    i.listen('keys', (c) => got.push(c));
    expect(press('ControlLeft')).toBe(true);
    expect(got).toEqual(['ControlLeft']);
    expect(i.rebind('stalk', 'keys', 'ControlLeft')).toEqual({ ok: false, by: null });
    expect(i.binding('stalk').keys).toEqual(['AltLeft', 'KeyC']);
  });
});
