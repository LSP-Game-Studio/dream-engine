// 人怎么在场景里走动：盒子世界的碰撞（collide.ts）、从网格造的落脚面（heightfield.ts）和身法（lightness.ts，走跑跳到飞檐走壁，能关掉几样）。
// 没有 DOM、GPU、引擎依赖：客户端预测和服务器都能用同一份。
// 测试用的探路在 '@dream/traverse/testkit'，不从这里导出。
export { createCollider } from './collide';
export type { Collider, Solid, Surface, World } from './collide';
export { fieldAt, fieldSurface, heightField } from './heightfield';
export type { FieldMesh, HeightField } from './heightfield';
export { Lightness, MOVES } from './lightness';
export type { Beat, Drive, LightnessOptions, Mode, Moves } from './lightness';
