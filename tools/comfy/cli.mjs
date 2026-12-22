#!/usr/bin/env node
// @dream/comfy 的命令行：环境自检、模型清单，和五种能力各一条"出一个试试"的命令。
// 没有依赖：在任何目录里 node <这个文件> … 都能跑（不需要在引擎的工作区里、不需要装过包）。
//
//   node cli.mjs doctor [--tier 12gb|16gb|24gb] [--json]     这台 ComfyUI 上各预设就绪没有
//   node cli.mjs doctor --markdown                           只打印模型清单（同 models）
//   node cli.mjs models                                      从注册表生成的模型清单（Markdown），不连 ComfyUI
//   node cli.mjs t2i   --preset <名字> --prompt "…" --out a.png [--width 1024 --height 1024 --seed 1]
//   node cli.mjs edit  --preset <名字> --prompt "…" --ref a.png [--ref b.png …] --out c.png [--width --height --seed]
//   node cli.mjs rgba  --preset <名字> --in a.png --out b.png [--alpha-floor 16 --seed 1]
//   （edit 和 rgba：--seed 和参考图的来历撞上会自动换一个，输出里的 seed 是真正用的，requestedSeed 是原来要的）
//   node cli.mjs sfx   --preset <名字> --prompt "…" --seconds 2 --out a.flac [--seed 1]      （.mp3 结尾就存 MP3）
//   node cli.mjs music --preset <名字> --tags "…" --seconds 60 --bpm 90 --key "D minor" --out a.flac [--seed 1]
// 共用：--url <ComfyUI 的地址>（缺省 COMFYUI_URL，再缺省 http://127.0.0.1:8188）、--tier（不写按显存定）。
import { createComfy, formatDoctor, modelsMarkdown } from './index.mjs';

function parse(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      rest.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    const value = next === undefined || next.startsWith('--') ? true : (i++, next);
    if (key === 'ref') (flags.ref ??= []).push(value);
    else flags[key] = value;
  }
  return { command: rest[0], flags };
}

const num = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`);
  return n;
};

async function main() {
  const { command, flags } = parse(process.argv.slice(2));
  if (!command || command === 'help' || flags.help) {
    console.log('usage: node cli.mjs doctor | models | t2i | edit | rgba | sfx | music  (see the header of cli.mjs)');
    return 0;
  }
  if (command === 'models' || (command === 'doctor' && flags.markdown)) {
    console.log(modelsMarkdown());
    return 0;
  }
  const comfy = createComfy({ url: typeof flags.url === 'string' ? flags.url : undefined, tier: typeof flags.tier === 'string' ? flags.tier : undefined, log: (line) => console.error(line) });
  if (command === 'doctor') {
    const report = await comfy.doctor();
    console.log(flags.json ? JSON.stringify(report, null, 2) : formatDoctor(report));
    return Object.values(report.capabilities).every((rows) => rows.some((r) => r.ready)) ? 0 : 3;
  }
  const common = { preset: typeof flags.preset === 'string' ? flags.preset : undefined, seed: num(flags.seed, 'seed') ?? 1, out: typeof flags.out === 'string' ? flags.out : undefined };
  if (!common.out) throw new Error('--out <file> is required');
  const audioFormat = common.out.toLowerCase().endsWith('.mp3') ? 'mp3' : 'flac';
  let result;
  if (command === 't2i') result = await comfy.textToImage({ ...common, prompt: flags.prompt, width: num(flags.width, 'width'), height: num(flags.height, 'height') });
  else if (command === 'edit') result = await comfy.editImage({ ...common, prompt: flags.prompt, references: flags.ref ?? [], width: num(flags.width, 'width'), height: num(flags.height, 'height') });
  else if (command === 'rgba') result = await comfy.removeBackground({ ...common, image: flags.in, alphaFloor: num(flags['alpha-floor'], 'alpha-floor') ?? 0 });
  else if (command === 'sfx') result = await comfy.textToAudio({ ...common, prompt: flags.prompt, seconds: num(flags.seconds, 'seconds'), format: audioFormat });
  else if (command === 'music') result = await comfy.textToMusic({ ...common, tags: flags.tags, seconds: num(flags.seconds, 'seconds'), bpm: num(flags.bpm, 'bpm'), keyscale: typeof flags.key === 'string' ? flags.key : undefined, format: audioFormat });
  else throw new Error(`unknown command "${command}"`);
  console.log(JSON.stringify({ file: result.file, bytes: result.bytes.length, preset: result.record.preset, variant: result.record.variant, seed: result.record.inputs.seed, requestedSeed: result.record.inputs.requestedSeed }));
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e?.message ?? e);
    process.exit(1);
  },
);
