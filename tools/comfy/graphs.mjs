// 五种能力的工作流图，用代码拼：节点的键是有意思的名字（unet、text、sample、save），不是导出文件里的数字 id。
// 每个函数只做一件事：收"这个预设在这个档位上的文件和参数"（registry.variantFor 的结果）加上这一次的输入，
// 返回 API 格式的图。不发请求、不读文件，可以在没有 ComfyUI 的地方测。
//
// 留着的经验（来自用过这些模型的几个项目）：
//  · Qwen Image 2.1：cfg = 1，这时反向提示词基本不起作用，要压的东西写进正向提示词；模板里"让大模型改写提示词"那一段不接。
//  · 编辑和去背：参考图既给文本编码器看、也当潜变量拼进序列；不另给宽高时出图和第一张参考图一样大。
//  · 声音：解码出来的波形常常超过 1.0，存之前先压 headroomDb（缺省 6 dB），不然削波。
//  · ACE-Step：纯器乐时 lyrics 写 "[Instrumental]"。
const link = (node, slot = 0) => [node, slot];

function qwenCore(variant, { seed, positive, negative, latent }) {
  const p = variant.params;
  return {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: variant.files.unet, weight_dtype: 'default' } },
    cache: { class_type: 'QwenImage21Cache', inputs: { device: 'auto', dtype: 'default', model: link('unet') } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: variant.files.clip, type: 'qwen_image', device: 'default' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: variant.files.vae } },
    sample: {
      class_type: 'KSampler',
      inputs: { seed, steps: p.steps, cfg: p.cfg, sampler_name: p.sampler, scheduler: p.scheduler, denoise: 1, model: link('cache'), positive, negative, latent_image: latent },
    },
    decode: { class_type: 'VAEDecode', inputs: { samples: link('sample'), vae: link('vae') } },
  };
}

/** 文生图。宽高要是 16 的倍数 */
export function buildTextToImage(variant, { prompt, negative = '', width = 1024, height = 1024, seed = 1, prefix = 'dream/t2i' }) {
  return {
    ...qwenCore(variant, { seed, positive: link('text', 0), negative: link('text', 1), latent: link('latent') }),
    text: { class_type: 'TextEncodeQwenImage21', inputs: { prompt, negative_prompt: negative, resolution: variant.params.resolution, clip: link('clip') } },
    latent: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    save: { class_type: 'SaveImage', inputs: { images: link('decode'), filename_prefix: prefix } },
  };
}

/**
 * 图像编辑：references 是已经传进 ComfyUI input 目录的图片名（1–16 张，按提示词里"图 1、图 2"的顺序）。
 * 给了 width / height 就另起一张空的潜变量（出图是这个大小）；不给就和第一张参考图一样大。
 * resolution：参考图给模型看之前缩到大约多大（0 = 各按自己的大小）；不写用预设的。
 */
export function buildImageEdit(variant, { prompt, negative = '', references, width, height, resolution, seed = 1, prefix = 'dream/edit' }) {
  if (!Array.isArray(references) || references.length < 1 || references.length > 16) throw new Error('image edit needs 1 to 16 reference images');
  const text = { prompt, negative_prompt: negative, resolution: resolution ?? variant.params.resolution, clip: link('clip'), vae: link('vae') };
  const loads = {};
  references.forEach((name, i) => {
    loads[`ref${i + 1}`] = { class_type: 'LoadImage', inputs: { image: name } };
    text[`images.image_${i + 1}`] = link(`ref${i + 1}`);
  });
  const sized = Boolean(width && height);
  return {
    ...qwenCore(variant, { seed, positive: link('text', 0), negative: link('text', 1), latent: sized ? link('latent') : link('text', 2) }),
    ...loads,
    text: { class_type: 'TextEncodeQwenImage21', inputs: text },
    ...(sized ? { latent: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } } } : {}),
    save: { class_type: 'SaveImage', inputs: { images: link('decode'), filename_prefix: prefix } },
  };
}

/** 去背：image 是已经传进 input 目录的图片名。出带透明通道的 PNG，和原图一样大 */
export function buildRemoveBackground(variant, { image, instruction, seed = 1, prefix = 'dream/rgba' }) {
  return {
    ...qwenCore(variant, { seed, positive: link('text', 0), negative: link('text', 1), latent: link('text', 2) }),
    ref1: { class_type: 'LoadImage', inputs: { image } },
    text: {
      class_type: 'TextEncodeQwenImage21',
      inputs: { prompt: instruction ?? variant.params.instruction, negative_prompt: '', resolution: variant.params.resolution, clip: link('clip'), vae: link('vae'), 'images.image_1': link('ref1') },
    },
    save: {
      class_type: 'SaveImageAdvanced',
      inputs: { images: link('decode'), filename_prefix: prefix, format: 'png', 'format.bit_depth': '8-bit', 'format.input_color_space': 'sRGB', 'format.channels': 'RGBA (4 channels)' },
    },
  };
}

function saveAudio(format, from, prefix) {
  if (format === 'flac') return { class_type: 'SaveAudio', inputs: { audio: from, filename_prefix: prefix } };
  if (format === 'mp3' || format === 'mp3-128k') return { class_type: 'SaveAudioMP3', inputs: { audio: from, filename_prefix: prefix, quality: format === 'mp3' ? 'V0' : '128k' } };
  throw new Error(`unknown audio format "${format}" (flac, mp3, mp3-128k)`);
}

/** 文生音效。format：flac（无损，要后处理时用它）| mp3（V0）| mp3-128k */
export function buildTextToAudio(variant, { prompt, negative = '', seconds = 2, seed = 1, cfg, format = 'flac', prefix = 'dream/sfx' }) {
  const p = variant.params;
  return {
    ckpt: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: variant.files.ckpt } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: variant.files.clip, type: 'stable_audio', device: 'default' } },
    pos: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: link('clip') } },
    neg: { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: link('clip') } },
    latent: { class_type: 'EmptyLatentAudio', inputs: { seconds, batch_size: 1 } },
    sample: {
      class_type: 'KSampler',
      inputs: { seed, steps: p.steps, cfg: cfg ?? p.cfg, sampler_name: p.sampler, scheduler: p.scheduler, denoise: 1, model: link('ckpt', 0), positive: link('pos'), negative: link('neg'), latent_image: link('latent') },
    },
    decode: { class_type: 'VAEDecodeAudio', inputs: { samples: link('sample'), vae: link('ckpt', 2) } },
    quiet: { class_type: 'AudioAdjustVolume', inputs: { audio: link('decode'), volume: -p.headroomDb } },
    save: saveAudio(format, link('quiet'), prefix),
  };
}

/** 文生配乐。tags 是英文逗号分隔的风格标签；纯器乐 lyrics 用缺省值 */
export function buildTextToMusic(variant, { tags, lyrics = '[Instrumental]', seconds = 60, bpm = 90, keyscale = 'D minor', timesignature = '4', language = 'en', seed = 1, format = 'flac', prefix = 'dream/music' }) {
  const p = variant.params;
  return {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: variant.files.unet, weight_dtype: 'default' } },
    shift: { class_type: 'ModelSamplingAuraFlow', inputs: { shift: p.shift, sampling: 'flow', model: link('unet') } },
    clip: { class_type: 'DualCLIPLoader', inputs: { clip_name1: variant.files.clip1, clip_name2: variant.files.clip2, type: 'ace', device: 'default' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: variant.files.vae } },
    text: {
      class_type: 'TextEncodeAceStepAudio1.5',
      inputs: { tags, lyrics, seed, bpm, duration: seconds, timesignature: String(timesignature), language, keyscale, generate_audio_codes: true, cfg_scale: 2, temperature: 0.85, top_p: 0.9, top_k: 0, min_p: 0, clip: link('clip') },
    },
    zero: { class_type: 'ConditioningZeroOut', inputs: { conditioning: link('text') } },
    latent: { class_type: 'EmptyAceStep1.5LatentAudio', inputs: { seconds, batch_size: 1 } },
    sample: {
      class_type: 'KSampler',
      inputs: { seed, steps: p.steps, cfg: p.cfg, sampler_name: p.sampler, scheduler: p.scheduler, denoise: 1, model: link('shift'), positive: link('text'), negative: link('zero'), latent_image: link('latent') },
    },
    decode: { class_type: 'VAEDecodeAudio', inputs: { samples: link('sample'), vae: link('vae') } },
    quiet: { class_type: 'AudioAdjustVolume', inputs: { audio: link('decode'), volume: -p.headroomDb } },
    save: saveAudio(format, link('quiet'), prefix),
  };
}

/**
 * 拿一份节点说明（/object_info 的内容）核一张图：节点类型在不在、输入名对不对、必填的给了没有、
 * 连线指的节点和输出口在不在、下拉框的值在不在可选项里。返回问题的清单（空 = 没问题）。
 */
export function validateGraph(graph, objectInfo) {
  const problems = [];
  const optionsOf = (spec) => (Array.isArray(spec?.[0]) ? spec[0] : spec?.[0] === 'COMBO' ? (spec[1]?.options ?? null) : null);
  for (const [key, node] of Object.entries(graph)) {
    const info = objectInfo[node.class_type];
    if (!info) {
      problems.push(`${key}: node type ${node.class_type} is not installed`);
      continue;
    }
    const required = info.input?.required ?? {};
    const optional = info.input?.optional ?? {};
    const dynamic = Object.entries({ ...required, ...optional }).filter(([, spec]) => spec?.[0] === 'COMFY_AUTOGROW_V3' || spec?.[0] === 'COMFY_DYNAMICCOMBO_V3').map(([name]) => name);
    for (const [name, spec] of Object.entries(required)) {
      if (spec?.[0] === 'COMFY_AUTOGROW_V3') continue;
      if (!(name in node.inputs)) problems.push(`${key} (${node.class_type}): required input "${name}" is missing`);
    }
    for (const [name, value] of Object.entries(node.inputs)) {
      const spec = required[name] ?? optional[name];
      if (!spec) {
        if (!dynamic.some((d) => name.startsWith(`${d}.`))) problems.push(`${key} (${node.class_type}): unknown input "${name}"`);
        continue;
      }
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number') {
        const src = graph[value[0]];
        if (!src) problems.push(`${key}.${name}: links to "${value[0]}", which is not in the graph`);
        else if (objectInfo[src.class_type] && value[1] >= (objectInfo[src.class_type].output?.length ?? 0)) problems.push(`${key}.${name}: ${src.class_type} has no output ${value[1]}`);
        continue;
      }
      const options = optionsOf(spec);
      if (options && !options.includes(value)) problems.push(`${key} (${node.class_type}): "${value}" is not among the choices of "${name}"`);
    }
  }
  return problems;
}
