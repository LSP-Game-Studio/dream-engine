// 搭界面的小函数：少写几个 kind 和 children。
//   row({ gap: 8 }, [icon('wood', 20), glyphs(woodCell, { font })])
//   text('设施详情', { font: TITLE, color: NAVY })
import type { Bind, BarNode, BoxNode, CanvasNode, GlyphsNode, IconNode, ImageNode, Layout, ListNode, ScrollNode, TextNode, UiNode } from './api';

type Base<T> = Omit<T, 'kind' | 'children'>;

/** 容器 */
export function box(props: Base<BoxNode> = {}, children: readonly UiNode[] = []): BoxNode {
  return { kind: 'box', ...props, children };
}

/** 横排的容器（layout.dir = 'row'） */
export function row(props: Base<BoxNode> = {}, children: readonly UiNode[] = []): BoxNode {
  return { kind: 'box', ...props, layout: { ...props.layout, dir: 'row' }, children };
}

/** 竖排的容器（layout.dir = 'column'） */
export function col(props: Base<BoxNode> = {}, children: readonly UiNode[] = []): BoxNode {
  return { kind: 'box', ...props, layout: { ...props.layout, dir: 'column' }, children };
}

/** 一段不常变的字（画成小图缓存） */
export function text(content: string, props: Omit<TextNode, 'kind' | 'text'>): TextNode {
  return { kind: 'text', text: content, ...props };
}

/** 每帧可能变的短字（字形图集） */
export function glyphs(content: Bind<string>, props: Omit<GlyphsNode, 'kind' | 'text'>): GlyphsNode {
  return { kind: 'glyphs', text: content, ...props };
}

export function icon(name: Bind<string>, size: number, props: Omit<IconNode, 'kind' | 'icon' | 'size'> = {}): IconNode {
  return { kind: 'icon', icon: name, size, ...props };
}

export function image(name: string, props: Omit<ImageNode, 'kind' | 'image'> = {}): ImageNode {
  return { kind: 'image', image: name, ...props };
}

export function bar(value: Bind<number>, props: Omit<BarNode, 'kind' | 'value'>): BarNode {
  return { kind: 'bar', value, ...props };
}

/** 自己画的一块（2D 画布画成小图缓存）：paint 是内容的键，变了才重画 */
export function canvas(paint: string, draw: CanvasNode['draw'], props: Omit<CanvasNode, 'kind' | 'paint' | 'draw'> = {}): CanvasNode {
  return { kind: 'canvas', paint, draw, ...props };
}

export function scroll(props: Base<ScrollNode> = {}, children: readonly UiNode[] = []): ScrollNode {
  return { kind: 'scroll', ...props, children };
}

export function list(props: Omit<ListNode, 'kind'>): ListNode {
  return { kind: 'list', ...props };
}

/** 占位：吃掉剩下的空间（grow 1） */
export function spacer(layout: Layout = {}): BoxNode {
  return { kind: 'box', layout: { grow: 1, ...layout } };
}
