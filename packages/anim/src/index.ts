// 骨骼动画的纯数据与数学：标准骨架、片段采样与混合、关节矩阵、IK、弹簧链、姿势描述语言、重定向。
// 不依赖 DOM / GPU，可在 Node 里测试。引擎只接收算好的关节矩阵（computeSkinPalette 的结果）。
//
// 这里没有"片段的登记表"：哪个游戏有哪些动作、叫什么名字、拿什么兵器，是游戏自己的内容，在游戏仓库里。
// 通用的基础动作（站架、走跑、拳、剑、棍、重兵器、弓盾、受击和倒地……）是一个个写片段的函数，在 src/moves/ 下，
// 按文件从子路径拿：import { run } from '@dream/anim/moves/locomotion'。游戏的登记表把它们和自己的动作编在一起。
export * from './math';
export * from './skeleton';
export * from './pose';
export * from './timewarp';
export * from './ik';
export * from './spring';
export * from './cloth';
export * from './ragdoll';
export * from './author';
export * from './anatomy';
export * from './shapes';
export * from './wardrobe';
export * from './retarget';
export * from './player';
export * from './crowd';
export * from './feedback';
