// Cell：每帧可以改的值。界面只记它的 version，每帧比一下；变了就原地改实例行，不对账、不布局。
import type { Bind, Cell } from './api';

class ValueCell<T> implements Cell<T> {
  version = 0;
  constructor(public value: T) {}
  set(value: T): void {
    // 同一个值不加版本：每帧都 set 一遍同样的数也不会引起任何改动
    if (Object.is(value, this.value)) return;
    this.value = value;
    this.version++;
  }
}

/** 新建一个 Cell */
export function cell<T>(value: T): Cell<T> {
  return new ValueCell(value);
}

/** 是不是 Cell：按形状认（调用方自己实现的 Cell 也算）。写死的值是普通的数、字、布尔、数组 */
export function isCell<T>(b: Bind<T> | undefined): b is Cell<T> {
  return typeof b === 'object' && b !== null && !Array.isArray(b) && typeof (b as Cell<T>).set === 'function' && typeof (b as Cell<T>).version === 'number';
}

/** 取 Bind 现在的值 */
export function read<T>(b: Bind<T>): T {
  return isCell(b) ? b.value : (b as T);
}
