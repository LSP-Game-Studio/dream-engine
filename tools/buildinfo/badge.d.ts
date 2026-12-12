import type { BuildInfo } from './index';

export interface BuildBadgeOptions {
  /** 放哪个角：br 右下（缺省）、bl 左下、tr 右上、tl 左上 */
  corner?: 'br' | 'bl' | 'tr' | 'tl';
  /** 复制成功之后显示的那个词（缺省 "copied"） */
  copiedText?: string;
  /** 挂在哪个节点下（缺省 document.body） */
  parent?: HTMLElement;
  /** 触屏（粗指针）上：'passive'（缺省）只显示、不接点击，压到游戏的按钮时不挡它；'button' 和电脑上一样能点 */
  touch?: 'passive' | 'button';
}

/** 把版本号挂到 window.__BUILD__，并在角上显示一个点了能复制的角标（触屏上缺省只显示、不接点击）。网址带 ?bare=1 时不显示（返回 null） */
export function mountBuildBadge(info: BuildInfo, opts?: BuildBadgeOptions): HTMLElement | null;
