// 资产管线的库入口（命令行入口是 cli.ts，命令的实现在 runner.ts）：GLB → .wxm、生成角色的减面与重绑、细节层级、头像、片段导入。
// 别的模块按文件从子路径拿：import { writeJson } from '@dream/assets-tool/paths'。
// 只在 Node 里用（依赖 sharp、gltf-transform、meshoptimizer），不要从浏览器端代码 import。
export { computeBounds, computeSmoothNormals, convertDocument, transformModel, triangleCount } from './convert';
export type { ConvertOptions, ConvertReport, RootTransform, SocketSpec } from './convert';
export { modelToGlb } from './glb-export';
export { fromHost, hostConfig, HOST_CONFIG_FILE, loadClipLibrary, parseHostConfig, readHostConfig } from './host';
export type { ClipLibrary, HostConfig } from './host';
export { formatSummary, summarize } from './inspect';
export type { ModelSummary } from './inspect';
export { attackMarkers, speedProfile } from './markers';
export { computeOutlineNormals, relaxNormals, weldGroups } from './outline';
export { cacheDir, readModel, repoRoot, shotDir, writeModel } from './paths';
export { sampleLocalPose, skinMatrices, skinModel, skinModelWithPose, worldMatrices } from './pose';
export { DEFAULT_USAGE, fromRoot, parseArgs, runCli } from './runner';
export type { Args, CliOptions, CommandContext, ExtraCommand } from './runner';
export { prepare, renderSheet, renderView, renderViewWithMask } from './render';
export type { Renderable, ViewSpec } from './render';
export { writeCharacterSheet, writeStaticSheet } from './sheets';
export { compactMesh, simplifyIndices, simplifyMesh } from './simplify';
export type { SimplifyOptions, SimplifyResult } from './simplify';
export { encodeTexture } from './textures';
export type { TextureOptions } from './textures';
export { roundTripProblems, validateModel } from './verify';
