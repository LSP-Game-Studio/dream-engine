// 图像编辑和去背的种子避让：参考图是用哪些种子出的，这一次就不能再用那些种子。
//
// 为什么：Qwen Image 2.1 的起始噪声只由种子和尺寸决定。编辑时的种子和参考图（或参考图的上游）的种子相同，噪声就和
// 参考图里的内容对上了，出来的图布满杂斑、颜色偏掉，多张参考图时甚至不照提示词做。实测（2026-12-16，int8 权重，1024×1024）：
//   · 和参考图同一个种子：编辑、去背都坏；   · 和几张参考图里任意一张相同：坏；
//   · 隔一代（原图 3 → 编辑 11 → 再编辑用 3）：较轻，仍有杂斑；   · 换成相邻的种子（3 → 4）：干净。
// 三种图像能力的缺省种子都是 1，不避让的话按缺省值"先生图再编辑"每次都撞上。
//
// 种子从两处找，合在一起：
//   · 参考图旁边的 <图>.gen.json（这个工具写的）：inputs.seed，加上 sourceSeeds（它自己的参考图往上各代的种子）；
//   · PNG 里 ComfyUI 存的工作流（网页上出的图也有）：各节点的 seed / noise_seed。只看得到这一代，看不到更早的。
// 两处都没有（别处来的图、转过格式的图）就当不知道，不避让。读不懂的一律跳过，不因为它让生成失败。
import { existsSync, readFileSync } from 'node:fs';
import { readPngText } from './png.mjs';

const isSeed = (v) => Number.isSafeInteger(v) && v >= 0;
const SEED_INPUTS = ['seed', 'noise_seed'];

/** 一份 API 格式的工作流里用到的种子；种子是从别的节点连过来的，就取那个节点上的整数 */
export function seedsInGraph(graph) {
  const seeds = new Set();
  if (!graph || typeof graph !== 'object') return [];
  for (const node of Object.values(graph)) {
    for (const key of SEED_INPUTS) {
      const v = node?.inputs?.[key];
      if (isSeed(v)) seeds.add(v);
      else if (Array.isArray(v)) {
        const from = graph[v[0]]?.inputs ?? {};
        for (const k of ['value', ...SEED_INPUTS]) if (isSeed(from[k])) seeds.add(from[k]);
      }
    }
  }
  return [...seeds];
}

/** 一张图的来历里用过的种子（从小到大）。bytes 不给就读 file */
export function seedsBehind(file, bytes = readFileSync(file)) {
  const seeds = new Set();
  const sidecar = `${file}.gen.json`;
  if (existsSync(sidecar)) {
    try {
      const record = JSON.parse(readFileSync(sidecar, 'utf8'));
      for (const s of [record?.inputs?.seed, ...(Array.isArray(record?.sourceSeeds) ? record.sourceSeeds : [])]) if (isSeed(s)) seeds.add(s);
    } catch {
      // 记录坏了：当没有
    }
  }
  try {
    for (const s of seedsInGraph(JSON.parse(readPngText(bytes).prompt ?? 'null'))) seeds.add(s);
  } catch {
    // 不是 PNG，或者里面的工作流读不懂：当没有
  }
  return [...seeds].sort((a, b) => a - b);
}

/** 想用的种子撞上了就往后找第一个没用过的（同样的输入总是得到同一个） */
export function avoidSeeds(seed, used) {
  const taken = new Set(used);
  let s = seed;
  while (taken.has(s)) s++;
  return s;
}
