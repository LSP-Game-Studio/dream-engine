// 设备识别里 matchMedia 说不清的那一样：是不是苹果的触屏设备（iPhone、iPad、iPod）。
// 用处：这类设备上系统的着色器编译进程很小，几条大管线一起编会把它挤断，要排着队编；画质上可以比同尺寸的安卓多给些像素。
// iPad 的浏览器自称 Mac，靠触点数认：真的 Mac 没有触屏，maxTouchPoints 是 0。
// 只读传进来的 navigator（缺省是页面的），后台线程和 Node 里读不到的当"不是"。认的是系统：iPhone 上的 Chrome、Firefox 也算。

/** 用到的 navigator 的那两样（浏览器的满足；后台线程里没有 maxTouchPoints） */
export interface NavigatorLike {
  userAgent?: string;
  maxTouchPoints?: number;
}

/** 是不是苹果的触屏设备（iPhone、iPad、iPod）。Mac 不算 */
export function isAppleTouch(nav: NavigatorLike | undefined = globalThis.navigator): boolean {
  const ua = nav?.userAgent ?? '';
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1);
}
