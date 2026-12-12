// 版本角标：一个叠在画布角上的小 DOM 节点，显示这一次构建的版本号（<round> · <短哈希>），点一下把完整的版本号复制到剪贴板。
// 试玩反馈里写"我玩的是哪一版"靠它：同一轮里热修了几次、浏览器拿到的是不是最新的，一眼看得出。
//
// 约定：
//  · 不进游戏自己的界面布局（不占 GPU 界面的位置）：position: fixed，只在自己那一小块接收点击，不挡画布上的操作。
//  · 网址带 ?bare=1 时不显示（截图比对用的画面不带叠加层）。window.__BUILD__ 照样挂上。
//  · 放哪个角由游戏定（corner），缺省右下。半透明，停上去变实。
//  · 触屏（粗指针）上只显示、不接点击（pointer-events: none），字小一号、更淡：手机横屏上四个角常常都有按钮，
//    角标压到按钮的一条边时，点下去的还是按钮。要复制版本号在电脑上点，或者看 /build.json。touch: 'button' 可以改回能点。
//  · 不拿键盘焦点（tabIndex = -1，点完就 blur）：点过角标之后按回车、空格，动的只有游戏。
// 纯 JS、没有依赖；类型在旁边的 badge.d.ts。
const CORNERS = {
  br: 'right:calc(6px + env(safe-area-inset-right));bottom:calc(4px + env(safe-area-inset-bottom));',
  bl: 'left:calc(6px + env(safe-area-inset-left));bottom:calc(4px + env(safe-area-inset-bottom));',
  tr: 'right:calc(6px + env(safe-area-inset-right));top:calc(4px + env(safe-area-inset-top));',
  tl: 'left:calc(6px + env(safe-area-inset-left));top:calc(4px + env(safe-area-inset-top));',
};

async function copy(text) {
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 没有权限或者不是安全上下文：走下面的老办法
  }
  try {
    const t = document.createElement('textarea');
    t.value = text;
    t.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0;';
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 把版本号挂到 window.__BUILD__，并在角上显示。返回那个节点（?bare=1、没有 DOM 时是 null） */
export function mountBuildBadge(info, { corner = 'br', copiedText = 'copied', parent, touch = 'passive' } = {}) {
  globalThis.__BUILD__ = info;
  if (typeof document === 'undefined') return null;
  if (new URLSearchParams(globalThis.location?.search ?? '').get('bare') === '1') return null;
  const el = document.createElement('button');
  el.type = 'button';
  // 不拿键盘焦点：Tab 走不到它；点它也不把焦点留在它身上（见下面 mousedown 和 click 里的 blur）。
  // 留着焦点的话，之后按回车 / 空格是"再点一次角标"，而游戏在 window 上听的回车照样生效——两边一起动
  el.tabIndex = -1;
  el.dataset.buildBadge = info.id;
  el.textContent = info.label;
  el.title = `${info.id} · ${info.builtAt}`;
  el.style.cssText =
    `position:fixed;${CORNERS[corner] ?? CORNERS.br}z-index:2147483000;margin:0;padding:2px 6px;border:0;border-radius:4px;background:rgba(0,0,0,0.25);` +
    'color:#fff;font:11px/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:0.02em;opacity:0.45;cursor:pointer;' +
    'user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation;transition:opacity 0.15s;';
  // 触屏上不接点击：压到游戏的按钮时不挡它
  const coarse = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;
  if (coarse && touch !== 'button') {
    el.style.pointerEvents = 'none';
    el.style.fontSize = '9px';
    el.style.padding = '1px 4px';
    el.style.opacity = '0.4';
    el.style.background = 'rgba(0,0,0,0.18)';
    el.dataset.buildBadgePassive = '1';
  }
  el.addEventListener('pointerenter', () => (el.style.opacity = '0.95'));
  el.addEventListener('pointerleave', () => (el.style.opacity = '0.45'));
  let timer = 0;
  el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    el.blur();
    void copy(info.id).then((ok) => {
      el.textContent = ok ? `${info.id} ✓ ${copiedText}` : info.id;
      el.style.opacity = '0.95';
      clearTimeout(timer);
      timer = setTimeout(() => {
        el.textContent = info.label;
        el.style.opacity = '0.45';
      }, 1400);
    });
  });
  // 画布上的游戏常常在 window 上听 pointerdown / keydown：角标上的按下不往外传
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend']) el.addEventListener(type, (ev) => ev.stopPropagation());
  // 鼠标按下不让它拿焦点（触屏上不拦 touchstart：拦了就没有 click 了，靠 click 里的 blur）
  el.addEventListener('mousedown', (ev) => ev.preventDefault());
  (parent ?? document.body).appendChild(el);
  return el;
}
