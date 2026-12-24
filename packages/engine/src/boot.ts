// 出事之后的几件小事，不带界面：第一条错误留底；记着"上回是不是正常退出的"；显卡断开时先存进度、再自己重新载入一次。
// 进度条、提示、文案、存什么都是游戏的事。不依赖引擎别的文件，从子路径 @dream/engine/boot 引，建渲染器之前就能用。
//
//   const boot = createBoot({ key: 'mygame' });
//   if (boot.crashed) offerResume(boot.lastError);
//   const r = await Renderer.create(gpu, {
//     onError: boot.fail,
//     onLost: async (i) => { if (!(await boot.lost(`显卡断开：${i.message}`, save))) showReloadButton(); },
//   });
//
// 记在哪：localStorage 的 <key>.open（页面开着）、<key>.error（最近一次出错的那回的第一条，带时间）；sessionStorage 的 <key>.reloads（自己重载过几次）。
// 这些读写不了时（隐私模式）一切照常，只是不记；记不了次数就不自动重载，免得一直断、一直载。
// 说不准的两处：同一个游戏开着两个标签页时，后开的会以为上回没正常退出；手机把后台的页面收走不打招呼，也算没正常退出。

/** 用到的 window 的那几样（浏览器的满足；测试里给替身） */
export interface BootWindow {
  readonly localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  readonly sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  readonly location: { reload(): void };
  addEventListener(type: string, listener: (e: Event) => void): void;
}

export interface BootOptions {
  /** 存储里的键的前缀，每个游戏自己起一个 */
  key: string;
  /** false = 不读不写存储，也不自动重载（截图、自检的页面用，免得互相影响）。缺省 true */
  persist?: boolean;
  /** 显卡断开后最多自己重载几次。缺省 1 */
  reloads?: number;
  /** 载入之后稳稳跑了这么多毫秒才断的，算新的一回，次数从头数。缺省十分钟 */
  settle?: number;
  /** 显卡断开后最多等 save 多少毫秒，到点还没存完就当没存成。缺省五秒 */
  saveTimeout?: number;
  window?: BootWindow;
  /** 毫秒时钟；缺省 performance.now */
  now?: () => number;
}

export interface Boot {
  /** 上回没有正常退出：崩了、被强行关掉，或者是显卡断开后自己重载回来的 */
  readonly crashed: boolean;
  /** 以前留下的错误（时间 + 那一回的第一条）；没有 = null */
  readonly lastError: string | null;
  /** 这一回的第一条错误；还没出过 = null */
  readonly error: string | null;
  /** 记一条错误：都进控制台，只有第一条留底，并写进 window.__error（截图和自检的工具看它） */
  fail(message: string): void;
  /**
   * 显卡断开了：先存（save 可以是异步的），再重新载入。返回 true = 正在重新载入；
   * false = 不载了（没存成、等太久、次数用完了、次数记不下来），由游戏告诉玩家。只办一次，再叫返回同一个结果
   */
  lost(message: string, save?: () => void | Promise<void>): Promise<boolean>;
}

/** 页面开头调一次。没人接的错误（window 的 error、unhandledrejection）也会记下来 */
export function createBoot(o: BootOptions): Boot {
  const w = o.window ?? (globalThis as unknown as BootWindow);
  const now = o.now ?? ((): number => performance.now());
  const started = now();
  // 光是读 window.localStorage 这个属性就可能抛，所以整个包起来
  const read = (kind: 'localStorage' | 'sessionStorage', name: string): string | null => {
    try {
      return o.persist === false ? null : w[kind].getItem(`${o.key}.${name}`);
    } catch {
      return null;
    }
  };
  const write = (kind: 'localStorage' | 'sessionStorage', name: string, value: string | null): boolean => {
    if (o.persist === false) return false;
    try {
      if (value === null) w[kind].removeItem(`${o.key}.${name}`);
      else w[kind].setItem(`${o.key}.${name}`, value);
      return true;
    } catch {
      return false;
    }
  };

  const crashed = read('localStorage', 'open') === '1';
  const lastError = read('localStorage', 'error');
  let error: string | null = null;
  let leaving: Promise<boolean> | null = null;
  let reloading = false;

  /** 只留底，不进控制台（没人接的错误浏览器自己会打） */
  const keep = (message: string): void => {
    if (error !== null) return;
    error = message;
    (w as { __error?: string }).__error ??= message;
    write('localStorage', 'error', `${new Date().toISOString()} ${message}`.slice(0, 2000));
  };
  const fail = (message: string): void => {
    console.error(message);
    keep(message);
  };
  const leave = async (message: string, save?: () => void | Promise<void>): Promise<boolean> => {
    fail(message);
    // save 可能一直没有回音（IndexedDB 被别的标签页占着）：不能让玩家对着停住的画面干等
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = o.saveTimeout ?? 5000;
      const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(`存了 ${limit} 毫秒还没存完`)), limit)));
      await Promise.race([save?.(), late]);
    } catch (e) {
      console.error('显卡断开后没存成，不自动重新载入', e);
      return false;
    } finally {
      clearTimeout(timer);
    }
    const used = now() - started > (o.settle ?? 600_000) ? 0 : Number(read('sessionStorage', 'reloads')) || 0;
    if (used >= (o.reloads ?? 1) || !write('sessionStorage', 'reloads', String(used + 1))) return false;
    reloading = true;
    w.location.reload();
    return true;
  };

  write('localStorage', 'open', '1');
  // 正常离开时勾掉；自己重载的不勾，载回来 crashed 是 true，游戏好接着玩
  w.addEventListener('pagehide', () => {
    if (!reloading) write('localStorage', 'open', null);
  });
  // 按后退键从浏览器的往返缓存里回来：页面又开着了
  w.addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted) write('localStorage', 'open', '1');
  });
  w.addEventListener('unhandledrejection', (e) => {
    const { reason } = e as PromiseRejectionEvent;
    keep(String((reason as Error | undefined)?.stack ?? reason));
  });
  w.addEventListener('error', (e) => {
    const { message, error: thrown } = e as ErrorEvent;
    // 浏览器用 error 事件报的一句提醒，不是出错
    if (message?.startsWith('ResizeObserver loop')) return;
    keep(String((thrown as Error | undefined)?.stack ?? message));
  });

  return {
    crashed,
    lastError,
    get error() {
      return error;
    },
    fail,
    lost: (message, save) => (leaving ??= leave(message, save)),
  };
}
