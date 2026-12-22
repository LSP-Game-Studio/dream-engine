// 程序化几何的通用工具箱：网格搭建、基础形体、几何小工具、数学、颜色、地面、BVH、校验。
// 约定：同种子同结果；输出 @dream/format 的 ModelData；不依赖 DOM / GPU，可在 Node 里构建期烘焙。
// 只有通用的这一层；各个游戏的建筑套件、道具、景物留在各自的仓库里，在它上面搭。
// 不依赖内核：带随机的原语收一个结构类型的随机源（./rng 的 Rng），内核的 Rng 直接能传。

export * from './math';
export type { Rng } from './rng';
export { palette, tone, mix, shade, vary, pick, srgbToLinear, linearToSrgb } from './color';
export { Geo, merge, MAT_TOON, MAT_CARD, MAT_GLOW } from './geo';
export type { FaceOpts, ColArg, ColArg4 } from './geo';
export * from './prims';
export { Bvh } from './bvh';
export { buildMesh, buildModel, bakeAo, computeBounds, modelBounds, triangleCount, KIT_MATERIALS } from './mesh';
export type { AoOptions, BuildMeshOptions, BuildModelOptions, ModelPart } from './mesh';
// 人台：照标准人形骨架现搭一个蒙好皮的身体（没有美术资产时直接上骨骼动画）
export { buildMannequin, restPositions } from './mannequin';
export type { MannequinOptions } from './mannequin';
export { validateMesh, validateModel } from './validate';
export type { ValidateOptions } from './validate';

// 地面的画法和网格（任意矩形）
export { paintGround, paintAbyss, buildGroundModel, buildGroundPatch } from './ground';
export type { GroundSpec, AbyssSpec, GroundOptions } from './ground';

// 远处用的粗模：合并、烘颜色、按格子并顶点
export { mergeMeshes, clusterMesh, bakeColors, rigidPart } from './cluster';
export type { ColorSampler } from './cluster';
