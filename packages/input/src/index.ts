// @dream/input：可选的输入层。游戏只声明动作，键鼠、手柄、触屏翻译成同一份读数。用法和约定见 input.ts 的文件头。
export { aimed, button, prompt, stick } from './actions';
export type { ActionSpec, Aim, AimedSpec, AimedState, ButtonSpec, ButtonState, Device, FrameOf, PromptSpec, StickSpec, StickState, TouchSlot } from './actions';
export { createInput } from './input';
export type { Binding, Glyph, Hint, Input, InputOptions, RebindResult, SavedBindings, StickDir } from './input';
export { keyName, padName } from './glyphs';
export { KeyGate } from './keys';
export type { KeyPress } from './keys';
export { DEADZONE, IDLE_PAD, PAD, PadReader, deadzone, padStyle } from './pad';
export type { PadButton, PadFrame, PadSnapshot, PadStyle } from './pad';
export { PadPointer, nearest } from './pointer';
export type { PointerOut, Rect } from './pointer';
export { TouchPad, layoutTouch } from './touch';
export type { Insets, TouchArrange, TouchControl, TouchLayoutInput, TouchView } from './touch';
