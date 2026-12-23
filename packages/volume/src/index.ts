// 真三维的地形：悬崖、岩洞、拱门、悬空的岛——一张高度图画不出来的那些。
// 地形是一个场（field.ts）：每个点一个数，负的在石头里、正的在空中。场 → 网格在 mesher.ts，远近换精度在 chunks.ts，撞上去在 probe.ts。
// 没有 DOM、GPU、引擎依赖：场的求值和建网格能放在 Worker 里，碰撞能放在服务器上。
export { makeNoise3 } from './noise3';
export type { Noise3 } from './noise3';
export { boxDistance, smax, smin } from './field';
export type { Box, Field, V3 } from './field';
export { meshField } from './mesher';
export type { FieldMesh, MeshJob, Paint, Painted } from './mesher';
export { ChunkTree } from './chunks';
export type { Chunk, ChunkTreeOptions } from './chunks';
export { fieldNormal, march, pushOut } from './probe';
