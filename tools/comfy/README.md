# @dream/comfy

Drive a [ComfyUI](https://github.com/comfyanonymous/ComfyUI) from scripts to make game assets: one HTTP client, one registry of models, five capabilities, an environment check, and a record next to every output.

Plain Node (22+), no dependencies, nothing imported from the rest of the engine. It runs from any folder:

```sh
node <engine>/tools/comfy/cli.mjs doctor
```

## What it does

| Capability | What you get | Preset today |
|---|---|---|
| `t2i` | text → PNG | `qwen-image-2.1@1` |
| `edit` | text + 1–16 reference images → PNG | `qwen-image-2.1-edit@1` |
| `rgba` | image → PNG with a transparent background | `qwen-image-2.1-rgba@1` |
| `sfx` | text → sound effect (FLAC or MP3) | `stable-audio-3-medium@1` |
| `music` | style tags → music (FLAC or MP3) | `ace-step-1.5-xl-turbo@1` |

```js
import { createComfy } from '@dream/comfy';

const comfy = createComfy();                       // COMFYUI_URL, default http://127.0.0.1:8188
await comfy.textToImage({ preset: 'qwen-image-2.1@1', prompt: 'a red enamel kettle', seed: 3, out: 'out/kettle.png' });
await comfy.editImage({ preset: 'qwen-image-2.1-edit@1', prompt: 'make the kettle in image 1 blue', references: ['out/kettle.png'], out: 'out/blue.png' });
await comfy.removeBackground({ preset: 'qwen-image-2.1-rgba@1', image: 'out/blue.png', alphaFloor: 16, out: 'out/cut.png' });
await comfy.textToAudio({ preset: 'stable-audio-3-medium@1', prompt: 'one metal coin on stone, dry', seconds: 1.5, out: 'out/coin.flac' });
await comfy.textToMusic({ preset: 'ace-step-1.5-xl-turbo@1', tags: 'slow low strings, frame drum', seconds: 60, bpm: 90, out: 'out/bed.mp3' });
```

Inputs are uploaded and results are fetched over HTTP, so ComfyUI does not have to be on the same machine and its output folder never has to be known.

## Presets

A preset names a model, its weight files, the nodes it needs and its sampling settings (`registry.mjs`).

- **Presets are only ever added.** A published name always means the same files and settings; a new model or a changed setting gets a new name (`…@2`). `presets.lock.json` holds a digest of each preset and the tests fail if one changes.
- **Variants by VRAM.** A preset can list different files or settings for 12, 16 and 24 GB cards. The tier comes from what ComfyUI reports; `tier: '12gb'`, `--tier 12gb` or `DREAM_COMFY_TIER` overrides it. Different quantizations give different results for the same seed, so the record names the variant and a result is not promised to reproduce across machines.
- **Licences.** Each preset has a licence entry: name, where the text is, when it was read, whether commercial use is allowed, territory, what the limits apply to. This package does not judge licences; an entry nobody has checked says `unchecked`. Only a preset whose licence was checked and allows commercial use can be the default for a capability. **None has been checked yet, so there are no defaults and every call has to name its preset.**

`node cli.mjs models` prints the model list (files and folders) generated from the registry.

## The record next to every output

With `out`, the result is written there and `<out>.gen.json` beside it: preset, variant, weight files, settings, seed, prompts, the reference files (name and hash), the ComfyUI version and the date. Keep these with the assets.

## Checking a machine

```sh
node cli.mjs doctor            # per preset: ready, or which nodes and weight files are missing
node cli.mjs doctor --tier 12gb
node cli.mjs doctor --json
```

It reads `/system_stats` and `/object_info` only; it generates nothing. Exit code 3 means some capability has no ready preset.

## One-off generations from the command line

```sh
node cli.mjs t2i   --preset qwen-image-2.1@1 --prompt "…" --out a.png --width 1024 --height 1024 --seed 1
node cli.mjs edit  --preset qwen-image-2.1-edit@1 --prompt "…" --ref a.png --ref b.png --out c.png
node cli.mjs rgba  --preset qwen-image-2.1-rgba@1 --in c.png --out d.png --alpha-floor 16
node cli.mjs sfx   --preset stable-audio-3-medium@1 --prompt "…" --seconds 2 --out e.flac
node cli.mjs music --preset ace-step-1.5-xl-turbo@1 --tags "…" --seconds 60 --bpm 90 --key "D minor" --out f.mp3
```

## Notes that came from use

- Qwen Image 2.1 runs at `cfg = 1`, where the negative prompt does next to nothing: write what you do not want into the positive prompt. The template's prompt-rewriting step is left out; your prompt is used as written.
- Editing or background removal with a seed that was already used to make the input image gives a speckled, off-colour result: the starting noise lines up with the image. It also happens with any one of several references, and with a seed from an earlier generation. `editImage` and `removeBackground` look the seeds up (`<image>.gen.json`, then the workflow ComfyUI stores in the PNG), move to the next unused one, log it, and record both `seed` and `requestedSeed`. Images without either are not checked; the workflow in the PNG only shows the last generation.
- Background removal leaves a faint haze (alpha 1–15) around the subject. `alphaFloor: 16` clears it.
- Decoded audio often peaks above 1.0. Both audio graphs lower the level by 6 dB before saving.
- Another job holding the GPU makes a run fail with an out-of-memory error; `client.run` waits and retries those, and only those.

## Not here yet

Image-to-3D, rigging, motion, video. The larger built-in templates will be kept as exported JSON with a name-to-node binding table rather than rebuilt in code.

## Tests

`pnpm check` at the engine root covers this package without a ComfyUI: registry rules, the five graphs checked against a recorded `/object_info` (`src/fixtures/`, ComfyUI 0.48.2, cut down to the nodes used), the client against a fake server, the record, the PNG helper and the environment check. Live runs are done by hand with the commands above.
