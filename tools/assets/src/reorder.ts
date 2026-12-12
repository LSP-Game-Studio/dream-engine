// 三角形和顶点重排：写 .wxm 之前的最后一步。画面不变，显卡的开销变小。
//
// 为什么要：减面器、图生模型吐出来的索引没有顺序可言——相邻的三角形在索引里隔得很远，用到的顶点满缓冲区乱跳。
//   显卡处理顶点靠"刚算过的那几个还留着"（顶点缓存），乱序的索引让它每个三角形都重算、每次都跳着读内存。
//   2026-12 在 Pixel 9a（Mali）上量的：一个 150 万三角形的场景，同样的三角形、同样的顶点，只把顺序排好，
//   显卡帧时间（折到最高频率）从 9.9 毫秒到 6.9 毫秒（交替各量两次：9.93 / 9.75 对 6.92 / 6.82）。
//
// 做法（meshoptimizer）：每个 submesh 里的三角形按顶点缓存重排（段的先后不变、每段还是那些三角形）；
//   顶点按首次用到的先后重排，没被用到的丢掉。每个顶点的数据原样带着走（位置、法线、UV、顶点色、蒙皮权重……）。
// 谁来调：paths.ts 的 writeModel 写每一个 .wxm 之前都排一遍（引擎的命令、游戏自己登记的命令都走它），所以一般不用自己调；
//   reorder 命令给已经写好的文件就地排一遍；inspect / verify 用 transformRatio 看一个文件排没排过。
// 约定：三角形的集合不变，所以画出来和原来相同（两个三角形正好叠在同一个深度上时谁盖谁可能换——生成的模型里偶尔有）。
//   顶点的编号会变：别处按顶点编号存的数据（没有这样的文件；将来有的话）要跟着换。确定的：同样的输入出同样的结果。
import type { MeshData, ModelData } from '@dream/format';
import { MeshoptEncoder } from 'meshoptimizer';
import { compactMesh } from './simplify';

// meshoptimizer 的编码器是 WebAssembly：等它装好再往下走，这之后下面的函数都是同步的（writeModel 是同步的）
await MeshoptEncoder.ready;

/**
 * 三角形按顶点缓存重排（每个 submesh 各排各的，段的先后不变），顶点按首次用到的先后重排、没用到的丢掉。
 * 三角形的集合、每个顶点的数据都不变：画出来逐像素相同
 */
export function reorderMesh(mesh: MeshData): MeshData {
  const indices = new Uint32Array(mesh.indices.length);
  for (const sm of mesh.submeshes) {
    const part = Uint32Array.from(mesh.indices.subarray(sm.start, sm.start + sm.count));
    // reorderMesh 就地把索引换成新的顶点编号，返回 旧编号 → 新编号；这里只要它排出来的三角形先后，顶点编号换回旧的
    const [remap] = MeshoptEncoder.reorderMesh(part, true, false);
    const back = new Uint32Array(remap.length);
    for (let old = 0; old < remap.length; old++) {
      const now = remap[old]!;
      if (now !== 0xffffffff) back[now] = old;
    }
    for (let i = 0; i < part.length; i++) indices[sm.start + i] = back[part[i]!]!;
  }
  const out = compactMesh(mesh, indices, mesh.submeshes.map((sm) => ({ ...sm })));
  out.name = mesh.name;
  out.bounds = mesh.bounds;
  return out;
}

/** 模型里的每个网格都重排一遍（骨架、材质、贴图、片段原样） */
export function reorderModel(model: ModelData): ModelData {
  return { ...model, meshes: model.meshes.map(reorderMesh) };
}

/**
 * 顶点变换比：按索引的先后走一遍、带一个 size 项的先进先出缓存，没命中的次数 ÷ 用到的顶点数。
 * 排过的网格在 1.0–1.3（每个顶点差不多只算一次），没排过的减面器产出在 2 以上。只是个读数，和某一种显卡的真缓存不是一回事
 */
export function transformRatio(indices: Uint32Array, size = 16): number {
  const stamp = new Map<number, number>();
  let clock = 0;
  let misses = 0;
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]!;
    const t = stamp.get(v);
    if (t === undefined || clock - t >= size) {
      misses++;
      stamp.set(v, clock++);
    }
  }
  return stamp.size === 0 ? 0 : misses / stamp.size;
}
