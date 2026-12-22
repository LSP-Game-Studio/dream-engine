// @dream/comfy：用脚本驱动 ComfyUI 出游戏素材的共用一层——HTTP 客户端、模型注册表、五种能力（文生图、图像编辑、去背、
// 音效、配乐）、环境自检，以及每个产物旁边的一份生成记录。
//
// 约定：
//  · 没有依赖，也不 import 引擎的其它包：在引擎的工作区外面（任何一个目录里）用 node 直接跑得起来。
//  · 只认 ComfyUI 的地址（COMFYUI_URL）。输入传上去、产物取回来，不读它的磁盘目录。
//  · 每次生成都要说清楚用哪个预设（registry.mjs）。没有缺省预设的能力（现在是全部）不写 preset 会报错并说明原因。
//  · 给了 out（本地路径）就把产物写到那里，并在旁边写 <out>.gen.json：预设、变体、种子、提示词、参考图、ComfyUI 版本、日期。
//    以后要重出同一张图、或者要查某个素材是哪个模型出的，看这份记录。量化方式不同的变体同一个种子出的东西不同，
//    所以记录里写着变体；跨机器不保证能重出一模一样的。
//  · 编辑和去背时，种子和参考图的来历撞上会出杂斑（seeds.mjs 的文件头）：自动换成后面第一个没用过的，日志里说一声，
//    记录里 inputs.seed 是真正用的，inputs.requestedSeed 是原来要的。
//  · 类型在 index.d.ts。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname } from 'node:path';
import { createClient } from './client.mjs';
import { doctor as runDoctor } from './doctor.mjs';
import { buildImageEdit, buildRemoveBackground, buildTextToAudio, buildTextToImage, buildTextToMusic } from './graphs.mjs';
import { cleanAlpha } from './png.mjs';
import { TIERS, resolvePreset, tierOf, variantFor } from './registry.mjs';
import { avoidSeeds, seedsBehind } from './seeds.mjs';

export { BUSY_PATTERN, ComfyError, DEFAULT_URL, createClient, summarizeExecutionError, summarizeRejection } from './client.mjs';
export { comboOptions, doctor, formatDoctor } from './doctor.mjs';
export { buildImageEdit, buildRemoveBackground, buildTextToAudio, buildTextToImage, buildTextToMusic, validateGraph } from './graphs.mjs';
export { cleanAlpha, decodePng, encodePng, readPngText } from './png.mjs';
export { CAPABILITIES, DEFAULTS, FILE_ROLES, PRESETS, TIERS, licenceCleared, modelsMarkdown, presetDigest, presetsFor, resolvePreset, tierOf, variantFor } from './registry.mjs';
export { avoidSeeds, seedsBehind, seedsInGraph } from './seeds.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** 生成记录的文件名：产物旁边，<产物>.gen.json */
export const sidecarPath = (out) => `${out}.gen.json`;

/**
 * 一份生成记录。inputs 是这一次调用给的参数（提示词、种子、宽高……），references 是参考文件（名字 + 内容的摘要），
 * sourceSeeds 是参考图往上各代用过的种子（再拿这张图去编辑时要避开；没有就不写）。
 * @param {{ capability: string, preset: string, variant: { tier: string, files: object, params: object }, tier: string, inputs: object, references?: { name: string, sha256: string, bytes: number }[], sourceSeeds?: number[], comfyui: string | null, licence: object, output?: { file: string, bytes: number, sha256: string }, date?: string }} r
 */
export function makeRecord(r) {
  return {
    tool: '@dream/comfy',
    capability: r.capability,
    preset: r.preset,
    variant: r.variant.tier,
    tier: r.tier,
    files: r.variant.files,
    params: r.variant.params,
    inputs: r.inputs,
    references: r.references ?? [],
    ...(r.sourceSeeds?.length ? { sourceSeeds: r.sourceSeeds } : {}),
    comfyui: r.comfyui,
    licence: { commercial: r.licence?.commercial ?? 'unchecked', name: r.licence?.name ?? null },
    output: r.output ?? null,
    date: r.date ?? new Date().toISOString(),
  };
}

/**
 * @param {{ url?: string, tier?: string, clientId?: string, log?: (line: string) => void, client?: ReturnType<typeof createClient>, presets?: object, defaults?: object, now?: () => string }} [options]
 *   tier 写了就用它（'12gb' | '16gb' | '24gb'），不写就按 ComfyUI 报的显存定；也可以用环境变量 DREAM_COMFY_TIER。
 */
export function createComfy(options = {}) {
  const log = options.log ?? (() => {});
  const client = options.client ?? createClient({ url: options.url, clientId: options.clientId, log });
  const forcedTier = options.tier ?? process.env.DREAM_COMFY_TIER ?? null;
  if (forcedTier && !TIERS.includes(forcedTier)) throw new Error(`unknown VRAM tier "${forcedTier}" (known: ${TIERS.join(', ')})`);
  let env = null;

  /** 这台 ComfyUI 的版本和显存档位（取一次就留着） */
  async function environment() {
    if (!env) {
      const stats = await client.systemStats();
      const detected = tierOf(stats.devices?.[0]?.vram_total ?? 0);
      env = { comfyui: stats.system?.comfyui_version ?? null, tier: forcedTier ?? detected.tier, detectedTier: detected.tier, vramGb: detected.vramGb };
    }
    return env;
  }

  async function prepare(capability, presetName) {
    const { name, preset } = resolvePreset(capability, presetName, { presets: options.presets, defaults: options.defaults });
    const e = await environment();
    const variant = variantFor(preset, e.tier);
    if (variant.fallback) log(`[${name}] no variant for the ${e.tier} tier; using the ${variant.tier} one, which may not fit`);
    return { name, preset, variant, e };
  }

  /** 把参考文件传上去：名字里带内容的摘要，同一个文件不会互相盖，也看得出是哪一个 */
  async function uploadReference(file) {
    const bytes = readFileSync(file);
    const hash = sha256(bytes);
    const remote = await client.upload(bytes, `dreamcomfy_${hash.slice(0, 12)}_${basename(file)}`);
    return { remote, ref: { name: basename(file), sha256: hash, bytes: bytes.length }, seeds: seedsBehind(file, bytes) };
  }

  /** 种子避开参考图的来历。seeds 是写进记录的那两栏，sourceSeeds 是要避开的全部 */
  function pickSeed(label, requested, ups) {
    const sourceSeeds = [...new Set(ups.flatMap((u) => u.seeds))].sort((a, b) => a - b);
    const seed = avoidSeeds(requested, sourceSeeds);
    if (seed !== requested) log(`[${label}] seed ${requested} was already used to make the input image, which ruins the result; using ${seed} instead`);
    return { seed, sourceSeeds, seeds: seed === requested ? { seed } : { seed, requestedSeed: requested } };
  }

  async function finish({ capability, prep, graph, inputs, references, sourceSeeds, out, kind, label, post }) {
    const entry = await client.run(graph, { label });
    const files = client.outputsOf(entry).filter((f) => f.node === 'save' && (f.type ?? 'output') === 'output');
    if (files.length === 0) throw new Error(`${label}: ComfyUI finished but the save node reported no ${kind} (outputs: ${JSON.stringify(entry.outputs ?? {}).slice(0, 300)})`);
    let bytes = await client.download(files[0]);
    let postInfo;
    if (post) ({ bytes, info: postInfo } = post(bytes));
    const record = makeRecord({
      capability,
      preset: prep.name,
      variant: prep.variant,
      tier: prep.e.tier,
      inputs: postInfo ? { ...inputs, post: postInfo } : inputs,
      references,
      sourceSeeds,
      comfyui: prep.e.comfyui,
      licence: prep.preset.licence,
      output: out ? { file: basename(out), bytes: bytes.length, sha256: sha256(bytes) } : { file: files[0].filename, bytes: bytes.length, sha256: sha256(bytes) },
      date: options.now?.(),
    });
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, bytes);
      writeFileSync(sidecarPath(out), `${JSON.stringify(record, null, 2)}\n`);
    }
    return { bytes, record, file: out ?? null, remote: files[0] };
  }

  const prefixOf = (out, fallback) => `dream/${out ? basename(out, extname(out)).replace(/[^A-Za-z0-9_.-]+/g, '_') : fallback}`;

  /** 文生图 → PNG */
  async function textToImage({ preset, prompt, negative = '', width = 1024, height = 1024, seed = 1, out } = {}) {
    if (!prompt) throw new Error('textToImage needs a prompt');
    const prep = await prepare('t2i', preset);
    const graph = buildTextToImage(prep.variant, { prompt, negative, width, height, seed, prefix: prefixOf(out, 't2i') });
    return finish({ capability: 't2i', prep, graph, inputs: { prompt, negative, width, height, seed }, out, kind: 'image', label: `t2i ${out ? basename(out) : ''}`.trim() });
  }

  /** 图像编辑：references 是 1–16 个本地图片文件，提示词里按顺序叫它们 image 1、image 2 …… → PNG */
  async function editImage({ preset, prompt, negative = '', references, width, height, resolution, seed: requested = 1, out } = {}) {
    if (!prompt) throw new Error('editImage needs a prompt');
    if (!Array.isArray(references) || references.length === 0) throw new Error('editImage needs at least one reference image file');
    const prep = await prepare('edit', preset);
    const ups = [];
    for (const file of references) ups.push(await uploadReference(file));
    const label = `edit ${out ? basename(out) : ''}`.trim();
    const { seed, seeds, sourceSeeds } = pickSeed(label, requested, ups);
    const graph = buildImageEdit(prep.variant, { prompt, negative, references: ups.map((u) => u.remote), width, height, resolution, seed, prefix: prefixOf(out, 'edit') });
    const inputs = { prompt, negative, ...seeds, ...(width && height ? { width, height } : {}), ...(resolution !== undefined ? { resolution } : {}) };
    return finish({ capability: 'edit', prep, graph, inputs, references: ups.map((u) => u.ref), sourceSeeds, out, kind: 'image', label });
  }

  /**
   * 去背 → 带透明通道的 PNG，和原图一样大。alphaFloor > 0 时把不透明度低于它的像素压成全透明
   * （模型留下的薄雾；常用 16），记录里写着压掉了多少。
   */
  async function removeBackground({ preset, image, instruction, alphaFloor = 0, seed: requested = 1, out } = {}) {
    if (!image) throw new Error('removeBackground needs an image file');
    const prep = await prepare('rgba', preset);
    const up = await uploadReference(image);
    const label = `rgba ${out ? basename(out) : ''}`.trim();
    const { seed, seeds, sourceSeeds } = pickSeed(label, requested, [up]);
    const graph = buildRemoveBackground(prep.variant, { image: up.remote, instruction, seed, prefix: prefixOf(out, 'rgba') });
    const post = alphaFloor > 0 ? (bytes) => { const c = cleanAlpha(bytes, alphaFloor); return { bytes: c.bytes, info: { alphaFloor, cleared: c.cleared, opaque: c.opaque } }; } : undefined;
    return finish({ capability: 'rgba', prep, graph, inputs: { instruction: instruction ?? prep.variant.params.instruction, ...seeds }, references: [up.ref], sourceSeeds, out, kind: 'image', label, post });
  }

  /** 文生音效。format：flac（缺省，无损，后面还要裁、要量的时候用）| mp3 | mp3-128k */
  async function textToAudio({ preset, prompt, negative = '', seconds = 2, seed = 1, cfg, format = 'flac', out } = {}) {
    if (!prompt) throw new Error('textToAudio needs a prompt');
    const prep = await prepare('sfx', preset);
    const graph = buildTextToAudio(prep.variant, { prompt, negative, seconds, seed, cfg, format, prefix: prefixOf(out, 'sfx') });
    return finish({ capability: 'sfx', prep, graph, inputs: { prompt, negative, seconds, seed, format, ...(cfg !== undefined ? { cfg } : {}) }, out, kind: 'audio', label: `sfx ${out ? basename(out) : ''}`.trim() });
  }

  /** 文生配乐。tags 是英文逗号分隔的风格标签；纯器乐不用给 lyrics */
  async function textToMusic({ preset, tags, lyrics, seconds = 60, bpm = 90, keyscale = 'D minor', timesignature = '4', seed = 1, format = 'flac', out } = {}) {
    if (!tags) throw new Error('textToMusic needs tags');
    const prep = await prepare('music', preset);
    const graph = buildTextToMusic(prep.variant, { tags, lyrics, seconds, bpm, keyscale, timesignature, seed, format, prefix: prefixOf(out, 'music') });
    return finish({ capability: 'music', prep, graph, inputs: { tags, lyrics: lyrics ?? '[Instrumental]', seconds, bpm, keyscale, timesignature: String(timesignature), seed, format }, out, kind: 'audio', label: `music ${out ? basename(out) : ''}`.trim() });
  }

  return { client, environment, textToImage, editImage, removeBackground, textToAudio, textToMusic, doctor: () => runDoctor(client, { tier: forcedTier ?? undefined, presets: options.presets, defaults: options.defaults }) };
}
