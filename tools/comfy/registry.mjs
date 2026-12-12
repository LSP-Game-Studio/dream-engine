// 模型和工作流的注册表：每种能力（文生图、图像编辑、去背、音效、配乐）有哪些"预设"，每个预设用哪些权重文件、
// 哪些节点、各显存档位用哪一组文件和参数，以及它的许可核到了哪一步。
//
// 规矩（测试里逐条卡着）：
//  · 预设的名字带版本（<模型>@<n>），发出去之后只增不改：换模型、换文件、换影响结果的参数，都是加一个新名字。
//    presets.lock.json 记着每个预设"影响结果的那部分"的摘要；改了已有预设，测试不过。
//  · 许可这一栏只记事实：名字、条款原文的地址、哪天核的、能不能商用、地域限制、限制管的是什么。
//    这里不替任何人判断许可——没有人核过的就是 'unchecked'。
//  · 只有许可是 'ok'（并且写了地址和核对日期）的预设才能当某种能力的缺省（DEFAULTS）。
//    没有缺省的能力，调用方必须写明预设的名字；resolvePreset 会说明原因。
//  · 变体按"最低显存档位"分：一个档位用它自己那一档、没有就用比它低的最近一档。变体可以换文件，也可以只换参数。
import { createHash } from 'node:crypto';

/** 显存档位，从低到高 */
export const TIERS = ['12gb', '16gb', '24gb'];

export const CAPABILITIES = ['t2i', 'edit', 'rgba', 'sfx', 'music'];

/** 权重文件的角色 → 用哪个加载节点的哪个输入、放在 ComfyUI models 目录的哪个子目录 */
export const FILE_ROLES = {
  unet: { node: 'UNETLoader', input: 'unet_name', dir: 'diffusion_models' },
  clip: { node: 'CLIPLoader', input: 'clip_name', dir: 'text_encoders' },
  clip1: { node: 'DualCLIPLoader', input: 'clip_name1', dir: 'text_encoders' },
  clip2: { node: 'DualCLIPLoader', input: 'clip_name2', dir: 'text_encoders' },
  vae: { node: 'VAELoader', input: 'vae_name', dir: 'vae' },
  ckpt: { node: 'CheckpointLoaderSimple', input: 'ckpt_name', dir: 'checkpoints' },
};

const UNCHECKED = { name: null, url: null, checkedOn: null, commercial: 'unchecked', territory: null, appliesTo: null, note: 'Nobody has read the licence text for this registry yet.' };

const QWEN_LICENCE = {
  name: null,
  url: null,
  checkedOn: null,
  commercial: 'unchecked',
  territory: null,
  appliesTo: null,
  note: 'A project note records this model as released under a "Qwen Research License" whose terms have to be confirmed before commercial release. The licence text has not been read for this registry.',
};

const QWEN_FILES = {
  '16gb': { unet: 'qwen_image_2.1_int8_convrot.safetensors', clip: 'qwen3vl_8b_int8_convrot.safetensors', vae: 'qwen_image_2.1_vae_bf16.safetensors' },
  '12gb': { unet: 'qwen_image_2.1_int8_convrot.safetensors', clip: 'qwen3vl_8b_w4a8.safetensors', vae: 'qwen_image_2.1_vae_bf16.safetensors' },
};
const QWEN_NODES = ['UNETLoader', 'QwenImage21Cache', 'CLIPLoader', 'VAELoader', 'TextEncodeQwenImage21', 'KSampler', 'VAEDecode'];
const QWEN_PARAMS = { steps: 25, cfg: 1, sampler: 'euler', scheduler: 'simple' };
const QWEN_VARIANTS = {
  '12gb': { files: QWEN_FILES['12gb'], params: {}, note: 'Text encoder file as recorded on a 12 GB workstation; not run by the maintainers of this registry.' },
  '16gb': { files: QWEN_FILES['16gb'], params: {} },
};

/**
 * 全部预设。字段：
 *  capability  哪种能力
 *  model       模型叫什么（给人看）
 *  source      图是照着哪个 ComfyUI 自带模板拼的（给人看，升级时对照）
 *  nodes       要用到的节点类型（doctor 核它们在不在）
 *  params      采样参数（影响结果）
 *  variants    最低显存档位 → { files: 角色 → 文件名, params: 盖在 params 上的, note? }
 *  licence     见文件头
 */
export const PRESETS = {
  'qwen-image-2.1@1': {
    capability: 't2i',
    model: 'Qwen Image 2.1',
    source: 'built-in template: Qwen Image 2.1 text to image (prompt rewriting left out)',
    nodes: [...QWEN_NODES, 'EmptyLatentImage', 'SaveImage'],
    params: { ...QWEN_PARAMS, resolution: 1024 },
    variants: QWEN_VARIANTS,
    licence: QWEN_LICENCE,
  },
  'qwen-image-2.1-edit@1': {
    capability: 'edit',
    model: 'Qwen Image 2.1 (edit mode, 1–16 reference images)',
    source: 'built-in template: Qwen Image 2.1 image edit (prompt rewriting left out)',
    nodes: [...QWEN_NODES, 'LoadImage', 'EmptyLatentImage', 'SaveImage'],
    params: { ...QWEN_PARAMS, resolution: 0 },
    variants: QWEN_VARIANTS,
    licence: QWEN_LICENCE,
  },
  'qwen-image-2.1-rgba@1': {
    capability: 'rgba',
    model: 'Qwen Image 2.1 (edit mode, background removal to RGBA)',
    source: 'built-in template: Qwen Image 2.1 background removal',
    nodes: [...QWEN_NODES, 'LoadImage', 'SaveImageAdvanced'],
    params: { ...QWEN_PARAMS, resolution: 0, instruction: 'Remove the background, and output a PNG image' },
    variants: QWEN_VARIANTS,
    licence: QWEN_LICENCE,
  },
  'stable-audio-3-medium@1': {
    capability: 'sfx',
    model: 'Stable Audio 3.0 Medium',
    source: 'built-in template: Stable Audio 3 text to audio',
    nodes: ['CheckpointLoaderSimple', 'CLIPLoader', 'CLIPTextEncode', 'EmptyLatentAudio', 'KSampler', 'VAEDecodeAudio', 'AudioAdjustVolume', 'SaveAudio', 'SaveAudioMP3'],
    params: { steps: 8, cfg: 1, sampler: 'lcm', scheduler: 'simple', headroomDb: 6 },
    variants: { '12gb': { files: { ckpt: 'stable_audio_3_medium.safetensors', clip: 't5gemma_b_b_ul2.safetensors' }, params: {} } },
    licence: UNCHECKED,
  },
  'ace-step-1.5-xl-turbo@1': {
    capability: 'music',
    model: 'ACE-Step 1.5 XL Turbo',
    source: 'built-in template: ACE-Step 1.5 text to music',
    nodes: ['UNETLoader', 'DualCLIPLoader', 'VAELoader', 'ModelSamplingAuraFlow', 'TextEncodeAceStepAudio1.5', 'ConditioningZeroOut', 'EmptyAceStep1.5LatentAudio', 'KSampler', 'VAEDecodeAudio', 'AudioAdjustVolume', 'SaveAudio', 'SaveAudioMP3'],
    params: { steps: 8, cfg: 1, sampler: 'euler', scheduler: 'simple', shift: 3, headroomDb: 6 },
    variants: { '12gb': { files: { unet: 'acestep_v1.5_xl_turbo_bf16.safetensors', clip1: 'qwen_0.6b_ace15.safetensors', clip2: 'qwen_4b_ace15.safetensors', vae: 'ace_1.5_vae.safetensors' }, params: {} } },
    licence: UNCHECKED,
  },
};

/**
 * 每种能力的缺省预设。只有许可核过、可以商用的才能写在这里；现在一个都没有核过，所以全是 null：
 * 调用方得写明预设的名字。
 */
export const DEFAULTS = { t2i: null, edit: null, rgba: null, sfx: null, music: null };

/** 许可这一栏算不算"核过、可以当缺省" */
export function licenceCleared(licence) {
  return licence?.commercial === 'ok' && typeof licence.url === 'string' && licence.url.length > 0 && typeof licence.checkedOn === 'string' && licence.checkedOn.length > 0;
}

/** 某种能力下的预设名 */
export function presetsFor(capability, presets = PRESETS) {
  return Object.keys(presets).filter((n) => presets[n].capability === capability);
}

/**
 * 找预设：写了名字就用那个（要属于这种能力）；没写就用缺省——没有缺省，或者缺省的许可没核过，抛错并说明。
 * @returns {{ name: string, preset: object }}
 */
export function resolvePreset(capability, name, { presets = PRESETS, defaults = DEFAULTS } = {}) {
  if (!CAPABILITIES.includes(capability)) throw new Error(`unknown capability "${capability}" (known: ${CAPABILITIES.join(', ')})`);
  const known = presetsFor(capability, presets);
  if (name) {
    const preset = presets[name];
    if (!preset) throw new Error(`unknown preset "${name}" (presets for ${capability}: ${known.join(', ') || 'none'})`);
    if (preset.capability !== capability) throw new Error(`preset "${name}" is a ${preset.capability} preset, not ${capability}`);
    return { name, preset };
  }
  const def = defaults[capability];
  if (!def) {
    throw new Error(
      `there is no default preset for "${capability}": a default must have a licence that was checked and allows commercial use, and none has been checked yet. ` +
        `Name the preset you want (and take responsibility for its licence): ${known.join(', ') || 'none'}`,
    );
  }
  const preset = presets[def];
  if (!preset || preset.capability !== capability) throw new Error(`the default for "${capability}" points at "${def}", which is not a ${capability} preset`);
  if (!licenceCleared(preset.licence)) throw new Error(`the default for "${capability}" ("${def}") has a licence marked "${preset.licence?.commercial}": it cannot be a default. Name a preset explicitly: ${known.join(', ')}`);
  return { name: def, preset };
}

/** 显存有多少字节 → 档位。不到 12 GB 的也归进最低一档（below = true，doctor 会提醒） */
export function tierOf(vramBytes) {
  const gb = (vramBytes ?? 0) / 1024 ** 3;
  // 标称 16 GB 的卡报出来是 15.9：门槛留一点余量
  const tier = gb >= 22.5 ? '24gb' : gb >= 14.5 ? '16gb' : '12gb';
  return { tier, vramGb: Math.round(gb * 10) / 10, below: gb < 10.5 };
}

/**
 * 在这个档位上用哪个变体：自己那一档；没有就用比它低的最近一档；连低的都没有就用最低的一档（fallback = true：可能跑不动）。
 * @returns {{ tier: string, files: Record<string, string>, params: object, fallback: boolean, note?: string }}
 */
export function variantFor(preset, tier) {
  const at = TIERS.indexOf(tier);
  if (at < 0) throw new Error(`unknown VRAM tier "${tier}" (known: ${TIERS.join(', ')})`);
  for (let i = at; i >= 0; i--) {
    const v = preset.variants[TIERS[i]];
    if (v) return { tier: TIERS[i], files: v.files, params: { ...preset.params, ...v.params }, fallback: false, note: v.note };
  }
  for (let i = at + 1; i < TIERS.length; i++) {
    const v = preset.variants[TIERS[i]];
    if (v) return { tier: TIERS[i], files: v.files, params: { ...preset.params, ...v.params }, fallback: true, note: v.note };
  }
  throw new Error('preset has no variants');
}

const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
};

/** 一个预设里"影响结果的那部分"（节点、参数、各档位的文件和参数）的摘要；许可和说明文字不算 */
export function presetDigest(preset) {
  const variants = {};
  for (const [tier, v] of Object.entries(preset.variants)) variants[tier] = { files: v.files, params: v.params };
  const core = { capability: preset.capability, nodes: [...preset.nodes].sort(), params: preset.params, variants };
  return createHash('sha256').update(canonical(core)).digest('hex').slice(0, 16);
}

/** 权重文件清单（Markdown）：从注册表生成，文档不另外手写一份 */
export function modelsMarkdown({ presets = PRESETS, defaults = DEFAULTS } = {}) {
  const lines = ['| Capability | Preset | Model | VRAM tier | Weight files (`models/<dir>/<file>`) | Licence | Default |', '|---|---|---|---|---|---|---|'];
  for (const cap of CAPABILITIES) {
    for (const name of presetsFor(cap, presets)) {
      const p = presets[name];
      const licence = p.licence.commercial === 'ok' ? `ok (${p.licence.name}, checked ${p.licence.checkedOn})` : p.licence.commercial === 'restricted' ? `restricted${p.licence.name ? ` (${p.licence.name})` : ''}` : 'unchecked';
      for (const tier of TIERS) {
        const v = p.variants[tier];
        if (!v) continue;
        const files = Object.entries(v.files).map(([role, file]) => `\`${FILE_ROLES[role].dir}/${file}\``).join('<br>');
        lines.push(`| ${cap} | \`${name}\` | ${p.model} | ${tier}+ | ${files} | ${licence} | ${defaults[cap] === name ? 'yes' : 'no'} |`);
      }
    }
  }
  return lines.join('\n');
}
