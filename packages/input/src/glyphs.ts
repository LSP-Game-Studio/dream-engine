// 键和按钮上印的字。键盘按 KeyboardEvent.code 给一个短名字；手柄按哪家的给。
// 中文的叫法（"空格"、"左键"）由游戏用 InputOptions.names 换。
import type { PadButton, PadStyle } from './pad';

const KEYS: Readonly<Record<string, string>> = {
  Space: 'Space', Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', Backspace: '⌫', ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Mouse0: 'LMB', Mouse1: 'MMB', Mouse2: 'RMB', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Backquote: '`',
};
export function keyName(code: string): string {
  return KEYS[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
}

const XBOX: Readonly<Record<PadButton, string>> = { A: 'A', B: 'B', X: 'X', Y: 'Y', LB: 'LB', RB: 'RB', LT: 'LT', RT: 'RT', VIEW: '⧉', MENU: '≡', L3: 'L3', R3: 'R3', UP: '↑', DOWN: '↓', LEFT: '←', RIGHT: '→' };
const PS: Partial<Record<PadButton, string>> = { A: '✕', B: '○', X: '□', Y: '△', LB: 'L1', RB: 'R1', LT: 'L2', RT: 'R2', VIEW: 'Create', MENU: 'Options' };
/** 任天堂的 A/B、X/Y 和 Xbox 左右对调：标准布局按位置编号，印的字要换过来 */
const SWITCH: Partial<Record<PadButton, string>> = { A: 'B', B: 'A', X: 'Y', Y: 'X', LB: 'L', RB: 'R', LT: 'ZL', RT: 'ZR', VIEW: '−', MENU: '+' };
export function padName(b: PadButton, style: PadStyle): string {
  return (style === 'ps' ? PS[b] : style === 'switch' ? SWITCH[b] : undefined) ?? XBOX[b];
}
