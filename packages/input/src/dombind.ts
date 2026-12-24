// 操作设置的小面板（DOM）：每个动作一行（fixed 的不列），点一下按键、按新的就换；触屏的左手模式和按钮大小也在这里。改了就存。
//   const s = attachBindings(input, el, { store: 'my-game.controls', touch });     放进游戏自己的设置页；关掉时调 s.dispose()
//   开局读回来（不开设置页也要做）：restoreBindings(input, 'my-game.controls', touch);
// 只有结构和几个类名（tb-…），颜色字体跟着外面走。
import type { ActionSpec } from './actions';
import type { TouchHandle } from './domtouch';
import { keyName, padName } from './glyphs';
import type { Input, StickDir } from './input';
import type { PadButton } from './pad';

export interface BindTexts {
  up: string;
  down: string;
  left: string;
  right: string;
  press: string;
  reset: string;
  leftHanded: string;
  size: string;
  /** 被写死的动作占着。label 为 null：那个动作没有给玩家看的名字 */
  taken(label: string | null): string;
  swapped(label: string): string;
}
const ZH: BindTexts = { up: '上', down: '下', left: '左', right: '右', press: '按一个键…', reset: '恢复缺省', leftHanded: '左手模式', size: '按钮大小', taken: (l) => (l === null ? '这个键有别的用处，换一个' : `这个键留给「${l}」了`), swapped: (l) => `和「${l}」对调了` };
export interface BindOptions {
  /** localStorage 的键名 */
  store: string;
  touch?: TouchHandle;
  /** 动作叫什么；不给用表里的 label，都没有的不列出来 */
  labels?: Readonly<Record<string, string>>;
  names?: Readonly<Record<string, string>>;
  texts?: Partial<BindTexts>;
}
interface Saved {
  bindings?: unknown;
  size?: number;
  leftHanded?: boolean;
}

const read = (store: string): Saved => {
  try {
    return (JSON.parse(localStorage.getItem(store) ?? '{}') as Saved | null) ?? {};
  } catch {
    return {}; // 存的东西坏了、浏览器不让用：当没存过
  }
};
const write = (store: string, v: Saved): void => {
  try {
    localStorage.setItem(store, JSON.stringify(v));
  } catch {
    // 无痕模式存不下：这一次照样生效，下次打开回到缺省
  }
};

export function restoreBindings<A extends Record<string, ActionSpec>, C extends string>(input: Input<A, C>, store: string, touch?: TouchHandle): void {
  const s = read(store);
  if (s.bindings !== undefined) input.loadBindings(s.bindings);
  touch?.configure({ ...(typeof s.size === 'number' ? { size: s.size } : {}), ...(typeof s.leftHanded === 'boolean' ? { leftHanded: s.leftHanded } : {}) });
}

export function attachBindings<A extends Record<string, ActionSpec>, C extends string>(input: Input<A, C>, el: HTMLElement, o: BindOptions): { dispose(): void } {
  const T = { ...ZH, ...o.texts }, root = document.createElement('div');
  root.className = 'tb';
  el.appendChild(root);
  let stop: (() => void) | null = null, note = '';
  const name = (id: string): string | null => o.labels?.[id] ?? input.specs[id]!.label ?? null;
  const save = (patch: Saved = {}): void => write(o.store, { ...read(o.store), bindings: input.saveBindings(), ...patch });
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    e.className = cls;
    e.textContent = text;
    return e;
  };

  const draw = (): void => {
    root.replaceChildren();
    const s = read(o.store);
    if (input.device === 'touch') {
      const row = make('label', 'tb-row', T.leftHanded), box = make('input', '');
      box.type = 'checkbox';
      box.checked = s.leftHanded ?? false;
      box.onchange = () => (o.touch?.configure({ leftHanded: box.checked }), save({ leftHanded: box.checked }));
      row.append(box);
      const row2 = make('label', 'tb-row', T.size), range = make('input', '');
      Object.assign(range, { type: 'range', min: '0.8', max: '1.4', step: '0.05', value: String(s.size ?? 1) });
      range.oninput = () => (o.touch?.configure({ size: Number(range.value) }), save({ size: Number(range.value) }));
      row2.append(range);
      root.append(row, row2);
      return;
    }
    const d = input.device;
    const key = (id: string, code: string | undefined, dir?: StickDir): HTMLElement => {
      const b = make('button', 'tb-key', code === undefined ? '—' : d === 'pad' ? padName(code as PadButton, input.padStyle) : (o.names?.[code] ?? keyName(code)));
      b.dataset.bind = dir === undefined ? id : `${id}.${dir}`;
      b.onclick = () => {
        stop?.();
        b.classList.add('on');
        b.textContent = T.press;
        b.blur();
        // 点按钮的这一下（鼠标左键、手柄的 A）还没松开：等它过去再听
        const wait = setTimeout(() => {
          stop = input.listen(d, (code2) => {
            stop = null;
            note = '';
            if (code2 !== null) {
              const r = input.rebind(id, d, code2, dir);
              const other = r.ok ? r.swapped : r.by;
              if (!r.ok) note = T.taken(other === null || other === id ? null : name(other));
              else if (other !== null && other !== id) note = T.swapped(name(other) ?? other);
              if (r.ok) save();
            }
            draw();
          });
        }, 160);
        stop = () => {
          clearTimeout(wait);
          stop = null;
          draw();
        };
      };
      return b;
    };
    for (const id of Object.keys(input.specs)) {
      const label = name(id), b = input.binding(id);
      if (label === null || input.specs[id]!.fixed === true || (input.specs[id]!.type === 'stick' && d === 'pad')) continue;
      const row = make('div', 'tb-row', label), cell = make('span', 'tb-keys');
      if (Array.isArray(b.keys)) cell.append(key(id, d === 'pad' ? b.pad[0] : (b.keys as readonly string[])[0]));
      else for (const dir of ['up', 'down', 'left', 'right'] as const) {
        const k = key(id, (b.keys as Record<StickDir, readonly string[]>)[dir][0], dir);
        k.title = T[dir];
        cell.append(k);
      }
      row.append(cell);
      root.append(row);
    }
    const reset = make('button', 'tb-reset', T.reset);
    reset.onclick = () => {
      stop?.();
      input.resetBindings();
      note = '';
      save();
      draw();
    };
    const foot = make('div', 'tb-row tb-foot');
    foot.append(make('span', 'tb-note', note), reset);
    root.append(foot);
  };
  const offDevice = input.onDevice(() => {
    stop?.();
    draw();
  });
  draw();
  return {
    dispose() {
      stop?.();
      offDevice();
      root.remove();
    },
  };
}
