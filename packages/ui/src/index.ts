// @dream/ui：显卡画的界面工具包（docs/架构.md §8.1）。不碰 DOM / GPU，Node 里可测。
export type * from './api';
export { cell, isCell, read } from './cell';
export { createUi, LIST_OVERSCAN, SLOP } from './ui';
export { bar, box, canvas, col, glyphs, icon, image, list, row, scroll, spacer, text } from './build';
export { LINE_HEIGHT, createCanvasMeasure, cssColor, fixedMeasure, fontCss, hex, toSrgb, truncateLine, wrapText } from './text';
export type { MeasureContext } from './text';
export { SCROLL, ScrollState, rubberBand } from './scroll';
export { placeTooltip } from './tooltip';
export type { Box, TipPlacement } from './tooltip';
export * as draw from './draw';
