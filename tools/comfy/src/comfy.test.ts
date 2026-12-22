// @dream/comfy 的单元测试：都不需要 ComfyUI。节点说明用的是一份录下来的 /object_info（fixtures/object_info.json：
// ComfyUI 0.48.2，只留了预设用到的节点，权重文件的清单只留了注册表里写的那些）。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  DEFAULTS,
  PRESETS,
  TIERS,
  avoidSeeds,
  buildImageEdit,
  buildRemoveBackground,
  buildTextToAudio,
  buildTextToImage,
  buildTextToMusic,
  cleanAlpha,
  createClient,
  createComfy,
  decodePng,
  doctor,
  encodePng,
  formatDoctor,
  licenceCleared,
  modelsMarkdown,
  presetDigest,
  readPngText,
  resolvePreset,
  seedsBehind,
  seedsInGraph,
  sidecarPath,
  tierOf,
  validateGraph,
  variantFor,
  type Preset,
} from '../index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, '..');
const INFO = JSON.parse(readFileSync(join(here, 'fixtures', 'object_info.json'), 'utf8')) as Record<string, any>;
const LOCK = JSON.parse(readFileSync(join(pkg, 'presets.lock.json'), 'utf8')) as Record<string, string>;
const GB = 1024 ** 3;

describe('registry', () => {
  it('every preset has a versioned name, a known capability and a full licence entry', () => {
    for (const [name, p] of Object.entries(PRESETS)) {
      expect(name).toMatch(/^[a-z0-9.-]+@\d+$/);
      expect(CAPABILITIES).toContain(p.capability);
      expect(Object.keys(p.licence).sort()).toEqual(['appliesTo', 'checkedOn', 'commercial', 'name', 'note', 'territory', 'url']);
      expect(['ok', 'restricted', 'unchecked']).toContain(p.licence.commercial);
      expect(Object.keys(p.variants).length).toBeGreaterThan(0);
      for (const tier of Object.keys(p.variants)) expect(TIERS).toContain(tier);
    }
  });

  it('published presets do not change: the lock lists every preset with the digest of what affects its output', () => {
    expect(Object.keys(LOCK).sort()).toEqual(Object.keys(PRESETS).sort());
    for (const [name, p] of Object.entries(PRESETS)) expect(presetDigest(p), `${name} changed: add a new preset name instead`).toBe(LOCK[name]);
  });

  it('the digest ignores the licence and notes, and follows files and parameters', () => {
    const p = PRESETS['stable-audio-3-medium@1']!;
    const relicensed: Preset = { ...p, licence: { ...p.licence, commercial: 'ok', url: 'https://example.org/licence', checkedOn: '2027-01-01' } };
    expect(presetDigest(relicensed)).toBe(presetDigest(p));
    const retuned: Preset = { ...p, params: { ...p.params, steps: 12 } };
    expect(presetDigest(retuned)).not.toBe(presetDigest(p));
  });

  it('a default must have a licence that was checked and allows commercial use', () => {
    for (const cap of CAPABILITIES) {
      const name = DEFAULTS[cap];
      if (name === null) continue;
      expect(PRESETS[name]?.capability).toBe(cap);
      expect(licenceCleared(PRESETS[name]!.licence), `${name} is the default for ${cap} without a cleared licence`).toBe(true);
    }
  });

  it('without a default the caller has to name the preset, and the error says why', () => {
    expect(() => resolvePreset('sfx', undefined, { defaults: { sfx: null } })).toThrow(/no default preset for "sfx".*licence.*stable-audio-3-medium@1/s);
    expect(resolvePreset('sfx', 'stable-audio-3-medium@1').name).toBe('stable-audio-3-medium@1');
    expect(() => resolvePreset('sfx', 'qwen-image-2.1@1')).toThrow(/is a t2i preset/);
    expect(() => resolvePreset('sfx', 'nope@1')).toThrow(/unknown preset/);
  });

  it('a default whose licence is not cleared is refused when it is resolved', () => {
    expect(() => resolvePreset('sfx', undefined, { defaults: { sfx: 'stable-audio-3-medium@1' } })).toThrow(/cannot be a default/);
    const cleared = { ...PRESETS, 'stable-audio-3-medium@1': { ...PRESETS['stable-audio-3-medium@1']!, licence: { ...PRESETS['stable-audio-3-medium@1']!.licence, commercial: 'ok' as const, url: 'https://example.org/l', checkedOn: '2027-01-01' } } };
    expect(resolvePreset('sfx', undefined, { presets: cleared, defaults: { sfx: 'stable-audio-3-medium@1' } }).name).toBe('stable-audio-3-medium@1');
  });

  it('picks the VRAM tier from the reported bytes', () => {
    expect(tierOf(11.9 * GB).tier).toBe('12gb');
    expect(tierOf(15.9 * GB).tier).toBe('16gb');
    expect(tierOf(23.9 * GB).tier).toBe('24gb');
    expect(tierOf(31.5 * GB).tier).toBe('24gb');
    expect(tierOf(7.9 * GB)).toMatchObject({ tier: '12gb', below: true });
  });

  it('a tier uses its own variant, else the nearest lower one; variants can change files', () => {
    const qwen = PRESETS['qwen-image-2.1@1']!;
    expect(variantFor(qwen, '12gb').files.clip).toBe('qwen3vl_8b_w4a8.safetensors');
    expect(variantFor(qwen, '16gb').files.clip).toBe('qwen3vl_8b_int8_convrot.safetensors');
    expect(variantFor(qwen, '24gb')).toMatchObject({ tier: '16gb', fallback: false });
    const big: Preset = { ...qwen, variants: { '24gb': qwen.variants['16gb']! } };
    expect(variantFor(big, '12gb')).toMatchObject({ tier: '24gb', fallback: true });
    expect(variantFor(PRESETS['ace-step-1.5-xl-turbo@1']!, '24gb').tier).toBe('12gb');
  });

  it('the model list is generated from the registry', () => {
    const md = modelsMarkdown();
    for (const name of Object.keys(PRESETS)) expect(md).toContain(`\`${name}\``);
    expect(md).toContain('checkpoints/stable_audio_3_medium.safetensors');
    expect(md).toContain('unchecked');
  });
});

describe('graphs against the recorded node catalogue', () => {
  const v16 = (name: string) => variantFor(PRESETS[name]!, '16gb');

  it('text to image', () => {
    const g = buildTextToImage(v16('qwen-image-2.1@1'), { prompt: 'a red kettle', width: 768, height: 1024, seed: 7 });
    expect(validateGraph(g, INFO)).toEqual([]);
    expect(g.sample!.inputs).toMatchObject({ seed: 7, cfg: 1, steps: 25, sampler_name: 'euler' });
    expect(g.latent!.inputs).toMatchObject({ width: 768, height: 1024 });
    expect(g.text!.inputs.prompt).toBe('a red kettle');
  });

  it('image edit with several references: each becomes image_N, and the output follows the first reference unless a size is given', () => {
    const g = buildImageEdit(v16('qwen-image-2.1-edit@1'), { prompt: 'the knight from image 1 in the pose of image 2', references: ['a.png', 'b.png'], seed: 3 });
    expect(validateGraph(g, { ...INFO, LoadImage: loadImageWith(['a.png', 'b.png']) })).toEqual([]);
    expect(g.text!.inputs['images.image_1']).toEqual(['ref1', 0]);
    expect(g.text!.inputs['images.image_2']).toEqual(['ref2', 0]);
    expect(g.sample!.inputs.latent_image).toEqual(['text', 2]);
    expect(g.latent).toBeUndefined();
    const sized = buildImageEdit(v16('qwen-image-2.1-edit@1'), { prompt: 'x', references: ['a.png'], width: 1024, height: 1024 });
    expect(sized.sample!.inputs.latent_image).toEqual(['latent', 0]);
    expect(validateGraph(sized, { ...INFO, LoadImage: loadImageWith(['a.png']) })).toEqual([]);
    expect(() => buildImageEdit(v16('qwen-image-2.1-edit@1'), { prompt: 'x', references: [] })).toThrow(/1 to 16/);
  });

  it('background removal saves RGBA', () => {
    const g = buildRemoveBackground(v16('qwen-image-2.1-rgba@1'), { image: 'a.png' });
    expect(validateGraph(g, { ...INFO, LoadImage: loadImageWith(['a.png']) })).toEqual([]);
    expect(g.save!.inputs['format.channels']).toBe('RGBA (4 channels)');
    expect(g.text!.inputs.prompt).toMatch(/Remove the background/);
  });

  it('sound effect: headroom before saving, flac or mp3', () => {
    const g = buildTextToAudio(v16('stable-audio-3-medium@1'), { prompt: 'a coin', seconds: 1.5, seed: 9 });
    expect(validateGraph(g, INFO)).toEqual([]);
    expect(g.quiet!.inputs.volume).toBe(-6);
    expect(g.save!.class_type).toBe('SaveAudio');
    const mp3 = buildTextToAudio(v16('stable-audio-3-medium@1'), { prompt: 'a coin', format: 'mp3-128k' });
    expect(mp3.save).toMatchObject({ class_type: 'SaveAudioMP3', inputs: { quality: '128k' } });
    expect(validateGraph(mp3, INFO)).toEqual([]);
  });

  it('music: instrumental by default', () => {
    const g = buildTextToMusic(v16('ace-step-1.5-xl-turbo@1'), { tags: 'dungeon, low strings', seconds: 64, bpm: 96, keyscale: 'D minor', seed: 2 });
    expect(validateGraph(g, INFO)).toEqual([]);
    expect(g.text!.inputs).toMatchObject({ lyrics: '[Instrumental]', bpm: 96, duration: 64, keyscale: 'D minor' });
    expect(g.latent!.inputs.seconds).toBe(64);
  });

  it('the check itself catches a wrong input name, a missing node, a bad link and a weight file that is not there', () => {
    const g = buildTextToAudio(v16('stable-audio-3-medium@1'), { prompt: 'x' });
    g.pos!.inputs.txt = 'oops';
    g.quiet!.inputs.audio = ['nowhere', 0];
    g.extra = { class_type: 'NotANode', inputs: {} };
    g.ckpt!.inputs.ckpt_name = 'other.safetensors';
    const problems = validateGraph(g, INFO).join('\n');
    expect(problems).toMatch(/unknown input "txt"/);
    expect(problems).toMatch(/links to "nowhere"/);
    expect(problems).toMatch(/NotANode is not installed/);
    expect(problems).toMatch(/"other.safetensors" is not among the choices/);
  });
});

function loadImageWith(names: string[]): unknown {
  return { ...INFO.LoadImage, input: { required: { image: [names, { image_upload: true }] } } };
}

/** 假的 fetch：按"方法 路径"给回应；回应是函数时每次调用取一次 */
function fakeFetch(routes: Record<string, unknown | (() => unknown)>) {
  const calls: string[] = [];
  const f = async (url: string | URL, init?: { method?: string }) => {
    const u = new URL(String(url));
    const key = `${init?.method ?? 'GET'} ${u.pathname}`;
    calls.push(key);
    const hit = routes[key];
    if (hit === undefined) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found', arrayBuffer: async () => new ArrayBuffer(0) };
    const body = typeof hit === 'function' ? (hit as () => unknown)() : hit;
    if (body instanceof Uint8Array) return { ok: true, status: 200, json: async () => ({}), text: async () => '', arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), arrayBuffer: async () => new ArrayBuffer(0) };
  };
  return { fetch: f as unknown as typeof fetch, calls };
}

describe('client', () => {
  it('a rejected graph is reported with the node and the reason', async () => {
    const { fetch } = fakeFetch({
      'POST /prompt': { error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' }, node_errors: { ckpt: { class_type: 'CheckpointLoaderSimple', errors: [{ message: 'Value not in list', details: "ckpt_name: 'x.safetensors' not in []" }] } } },
    });
    const c = createClient({ fetch });
    await expect(c.queue({})).rejects.toThrow(/rejected the graph[\s\S]*node ckpt \(CheckpointLoaderSimple\): Value not in list/);
  });

  it('waits for completion and lists the output files', async () => {
    let polls = 0;
    const done = { status: { completed: true, status_str: 'success' }, outputs: { save: { images: [{ filename: 'a_00001_.png', subfolder: 'dream', type: 'output' }], animated: [false] } } };
    const { fetch } = fakeFetch({ 'POST /prompt': { prompt_id: 'p1' }, 'GET /history/p1': () => (++polls < 3 ? {} : { p1: done }) });
    const c = createClient({ fetch, sleep: async () => {} });
    const entry = await c.run({}, { label: 't' });
    expect(polls).toBe(3);
    expect(c.outputsOf(entry)).toEqual([{ node: 'save', kind: 'images', filename: 'a_00001_.png', subfolder: 'dream', type: 'output' }]);
  });

  it('an execution error names the node and the exception', async () => {
    const failed = { status: { completed: false, status_str: 'error', messages: [['execution_error', { node_id: 'sample', node_type: 'KSampler', exception_type: 'ValueError', exception_message: 'bad latent', traceback: ['a\n', 'b\n'] }]] } };
    const { fetch } = fakeFetch({ 'POST /prompt': { prompt_id: 'p1' }, 'GET /history/p1': { p1: failed } });
    const c = createClient({ fetch, sleep: async () => {} });
    await expect(c.run({})).rejects.toThrow(/node sample \(KSampler\): ValueError: bad latent/);
  });

  it('retries with back-off while VRAM is held by another job, and only then', async () => {
    const oom = { status: { status_str: 'error', messages: [['execution_error', { node_id: 'sample', node_type: 'KSampler', exception_type: 'torch.OutOfMemoryError', exception_message: 'Allocation on device' }]] } };
    const ok = { status: { completed: true }, outputs: {} };
    let n = 0;
    const waits: number[] = [];
    const { fetch } = fakeFetch({ 'POST /prompt': () => ({ prompt_id: `p${++n}` }), 'GET /history/p1': { p1: oom }, 'GET /history/p2': { p2: oom }, 'GET /history/p3': { p3: ok } });
    const c = createClient({ fetch, sleep: async (ms) => void waits.push(ms) });
    await c.run({}, { backoffMs: 1000 });
    expect(n).toBe(3);
    expect(waits).toEqual([1000, 2000]);
    const { fetch: f2 } = fakeFetch({ 'POST /prompt': { prompt_id: 'p1' }, 'GET /history/p1': { p1: { status: { status_str: 'error', messages: [['execution_error', { node_id: 'x', node_type: 'Y', exception_message: 'shape mismatch' }]] } } } });
    let slept = 0;
    await expect(createClient({ fetch: f2, sleep: async () => void slept++ }).run({})).rejects.toThrow(/shape mismatch/);
    expect(slept).toBe(0);
  });
});

describe('generation record', () => {
  it('a generation downloads the saved file, writes it and a record next to it', async () => {
    const png = encodePng({ width: 2, height: 1, data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 8]) });
    const done = { status: { completed: true }, outputs: { save: { images: [{ filename: 'kettle_00001_.png', subfolder: 'dream', type: 'output' }] } } };
    let graph: any = null;
    const { fetch } = fakeFetch({
      'GET /system_stats': { system: { comfyui_version: '0.48.2' }, devices: [{ vram_total: 15.9 * GB }] },
      'POST /prompt': { prompt_id: 'p1' },
      'GET /history/p1': { p1: done },
      'GET /view': new Uint8Array(png),
    });
    const spy: typeof fetch = (async (url: any, init: any) => {
      if (init?.method === 'POST' && String(url).endsWith('/prompt')) graph = JSON.parse(init.body).prompt;
      return fetch(url, init);
    }) as typeof fetch;
    const dir = mkdtempSync(join(tmpdir(), 'dream-comfy-'));
    const out = join(dir, 'kettle.png');
    const comfy = createComfy({ client: createClient({ fetch: spy, sleep: async () => {} }), now: () => '2026-12-11T00:00:00.000Z' });
    await expect(comfy.textToImage({ prompt: 'a red kettle', out })).rejects.toThrow(/no default preset for "t2i"/);
    const r = await comfy.textToImage({ preset: 'qwen-image-2.1@1', prompt: 'a red kettle', seed: 5, width: 512, height: 512, out });
    expect(graph.sample.inputs.seed).toBe(5);
    expect(graph.clip.inputs.clip_name).toBe('qwen3vl_8b_int8_convrot.safetensors');
    expect(readFileSync(out).equals(png)).toBe(true);
    const record = JSON.parse(readFileSync(sidecarPath(out), 'utf8'));
    expect(record).toMatchObject({
      tool: '@dream/comfy',
      capability: 't2i',
      preset: 'qwen-image-2.1@1',
      variant: '16gb',
      tier: '16gb',
      inputs: { prompt: 'a red kettle', seed: 5, width: 512, height: 512 },
      comfyui: '0.48.2',
      licence: { commercial: 'unchecked' },
      output: { file: 'kettle.png', bytes: png.length },
      date: '2026-12-11T00:00:00.000Z',
    });
    expect(record.files.unet).toBe('qwen_image_2.1_int8_convrot.safetensors');
    expect(r.record.output?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a forced tier picks that tier’s files, and the record says so', async () => {
    const done = { status: { completed: true }, outputs: { save: { images: [{ filename: 'x.png', subfolder: '', type: 'output' }] } } };
    let graph: any = null;
    const { fetch } = fakeFetch({ 'GET /system_stats': { system: {}, devices: [{ vram_total: 15.9 * GB }] }, 'POST /prompt': { prompt_id: 'p1' }, 'GET /history/p1': { p1: done }, 'GET /view': new Uint8Array([1]) });
    const spy: typeof fetch = (async (url: any, init: any) => {
      if (init?.method === 'POST' && String(url).endsWith('/prompt')) graph = JSON.parse(init.body).prompt;
      return fetch(url, init);
    }) as typeof fetch;
    const comfy = createComfy({ client: createClient({ fetch: spy, sleep: async () => {} }), tier: '12gb' });
    const r = await comfy.textToImage({ preset: 'qwen-image-2.1@1', prompt: 'x' });
    expect(graph.clip.inputs.clip_name).toBe('qwen3vl_8b_w4a8.safetensors');
    expect(r.record).toMatchObject({ variant: '12gb', tier: '12gb' });
  });
});

/** 往 PNG 里插一段文字块（CRC 不核，写 0）：模仿 ComfyUI 存工作流 */
function withText(png: Uint8Array, type: 'tEXt' | 'iTXt', key: string, text: string): Buffer {
  const body = type === 'tEXt' ? Buffer.from(`${key}\0${text}`, 'latin1') : Buffer.concat([Buffer.from(`${key}\0\0\0\0\0`, 'latin1'), Buffer.from(text, 'utf8')]);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const at = 8 + 12 + 13; // 签名 + IHDR
  return Buffer.concat([png.subarray(0, at), head, body, Buffer.alloc(4), png.subarray(at)]);
}

describe('seeds already used to make an input image', () => {
  const png = encodePng({ width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) });
  const graphOf = (seed: unknown) => JSON.stringify({ '3': { class_type: 'KSampler', inputs: { seed } }, '7': { class_type: 'PrimitiveInt', inputs: { value: 21 } } });

  function setup() {
    const done = { status: { completed: true }, outputs: { save: { images: [{ filename: 'x.png', subfolder: '', type: 'output' }] } } };
    const sent: number[] = [];
    const log: string[] = [];
    const { fetch } = fakeFetch({
      'GET /system_stats': { system: {}, devices: [{ vram_total: 15.9 * GB }] },
      'POST /upload/image': { name: 'up.png' },
      'POST /prompt': { prompt_id: 'p1' },
      'GET /history/p1': { p1: done },
      'GET /view': new Uint8Array(png),
    });
    const spy: typeof fetch = (async (url: any, init: any) => {
      if (init?.method === 'POST' && String(url).endsWith('/prompt')) sent.push(JSON.parse(init.body).prompt.sample.inputs.seed);
      return fetch(url, init);
    }) as typeof fetch;
    return { dir: mkdtempSync(join(tmpdir(), 'dream-comfy-seed-')), sent, log, comfy: createComfy({ client: createClient({ fetch: spy, sleep: async () => {} }), log: (l) => log.push(l) }) };
  }

  it('reads the workflow ComfyUI stores in a PNG, including a seed wired from another node', () => {
    expect(readPngText(withText(png, 'tEXt', 'prompt', graphOf(9))).prompt).toBe(graphOf(9));
    expect(readPngText(withText(png, 'iTXt', 'note', '种子')).note).toBe('种子');
    expect(seedsInGraph(JSON.parse(graphOf(9)))).toEqual([9]);
    expect(seedsInGraph(JSON.parse(graphOf(['7', 0])))).toEqual([21]);
    expect(seedsInGraph(null)).toEqual([]);
  });

  it('unknown or unreadable sources count as no seeds', () => {
    const { dir } = setup();
    const file = join(dir, 'a.jpg');
    writeFileSync(file, 'not a png');
    writeFileSync(sidecarPath(file), '{ broken');
    expect(seedsBehind(file)).toEqual([]);
    expect(avoidSeeds(4, [])).toBe(4);
    expect(avoidSeeds(4, [5, 4, 7])).toBe(6);
  });

  it('with default seeds, generate → edit → edit → cut out never repeats one', async () => {
    const { dir, sent, log, comfy } = setup();
    const at = (n: string) => join(dir, n);
    await comfy.textToImage({ preset: 'qwen-image-2.1@1', prompt: 'x', out: at('a.png') });
    await comfy.editImage({ preset: 'qwen-image-2.1-edit@1', prompt: 'x', references: [at('a.png')], out: at('b.png') });
    await comfy.editImage({ preset: 'qwen-image-2.1-edit@1', prompt: 'x', references: [at('b.png')], out: at('c.png') });
    const r = await comfy.removeBackground({ preset: 'qwen-image-2.1-rgba@1', image: at('c.png'), out: at('d.png') });
    expect(sent).toEqual([1, 2, 3, 4]);
    expect(r.record).toMatchObject({ inputs: { seed: 4, requestedSeed: 1 }, sourceSeeds: [1, 2, 3] });
    expect(log.filter((l) => l.includes('already used'))).toHaveLength(3);
  });

  it('checks every reference, and leaves a free seed alone', async () => {
    const { dir, sent, comfy } = setup();
    const a = join(dir, 'a.png');
    const b = join(dir, 'b.png');
    writeFileSync(a, png);
    writeFileSync(b, withText(png, 'tEXt', 'prompt', graphOf(9)));
    const hit = await comfy.editImage({ preset: 'qwen-image-2.1-edit@1', prompt: 'x', references: [a, b], seed: 9 });
    const free = await comfy.editImage({ preset: 'qwen-image-2.1-edit@1', prompt: 'x', references: [a, b], seed: 8 });
    expect(sent).toEqual([10, 8]);
    expect(hit.record.inputs).toMatchObject({ seed: 10, requestedSeed: 9 });
    expect(free.record.inputs).not.toHaveProperty('requestedSeed');
  });
});

describe('png', () => {
  it('round-trips RGBA and clears faint alpha', () => {
    const data = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 15, 70, 80, 90, 16, 1, 2, 3, 0]);
    const bytes = encodePng({ width: 2, height: 2, data });
    expect(Array.from(decodePng(bytes).data)).toEqual(Array.from(data));
    const cleaned = cleanAlpha(bytes, 16);
    expect(cleaned).toMatchObject({ cleared: 1, opaque: 2 });
    expect(Array.from(decodePng(cleaned.bytes).data)).toEqual([10, 20, 30, 255, 0, 0, 0, 0, 70, 80, 90, 16, 1, 2, 3, 0]);
  });
  it('refuses what it cannot read', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow(/not a PNG/);
  });
});

describe('doctor', () => {
  const client = (vram: number) => ({ url: 'http://example.test:8188', systemStats: async () => ({ system: { comfyui_version: '0.48.2', ram_total: 64 * GB, argv: ['secret/path'] }, devices: [{ name: 'cuda:0 Some GPU : allocator', vram_total: vram }] }), objectInfo: async () => INFO });

  it('everything is ready on the machine the catalogue was recorded on', async () => {
    const report = await doctor(client(15.9 * GB));
    expect(report.tier).toMatchObject({ detected: '16gb', used: '16gb', forced: false });
    for (const cap of CAPABILITIES) expect(report.capabilities[cap].every((r) => r.ready), cap).toBe(true);
    const text = formatDoctor(report);
    expect(text).toContain('no default: name the preset');
    expect(text).not.toContain('secret/path');
    expect(report.device?.name).toBe('cuda:0 Some GPU');
  });

  it('reports the weight file a tier needs and the machine lacks', async () => {
    const report = await doctor(client(15.9 * GB), { tier: '12gb' });
    const row = report.capabilities.t2i[0]!;
    expect(row).toMatchObject({ ready: false, variant: '12gb' });
    expect(row.missingFiles).toEqual([{ role: 'clip', file: 'qwen3vl_8b_w4a8.safetensors', dir: 'text_encoders' }]);
    expect(formatDoctor(report)).toContain('weight file not found: models/text_encoders/qwen3vl_8b_w4a8.safetensors');
  });

  it('reports a node that is not installed', async () => {
    const { QwenImage21Cache: _gone, ...rest } = INFO;
    const report = await doctor({ ...client(15.9 * GB), objectInfo: async () => rest });
    expect(report.capabilities.t2i[0]).toMatchObject({ ready: false, missingNodes: ['QwenImage21Cache'] });
    expect(report.capabilities.sfx[0]!.ready).toBe(true);
  });
});

describe('stands alone', () => {
  it('imports nothing but Node built-ins and its own files', () => {
    for (const file of readdirSync(pkg).filter((f) => f.endsWith('.mjs'))) {
      const src = readFileSync(join(pkg, file), 'utf8');
      for (const m of src.matchAll(/\bfrom\s+'([^']+)'/g)) expect(m[1]!.startsWith('node:') || m[1]!.startsWith('./'), `${file} imports ${m[1]}`).toBe(true);
    }
    const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
    expect(manifest.dependencies).toBeUndefined();
  });

  it('the command line runs from an empty folder outside the workspace', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dream-comfy-cwd-'));
    const out = execFileSync(process.execPath, [join(pkg, 'cli.mjs'), 'models'], { cwd, encoding: 'utf8' });
    for (const name of Object.keys(PRESETS)) expect(out).toContain(name);
  });
});
