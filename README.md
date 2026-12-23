# dreamengine

**English** | [中文](README.zh-CN.md)

A WebGPU toolbox for stylized 3D web games, designed so that an AI coding agent can build a game with it and check its own work. TypeScript, no editor, no build step. MIT licensed.

It was extracted from a wuxia action RPG that one person made with AI agents, and has since carried eight more games in other genres: a souls-like duel, a wave roguelite, an extraction shooter, an auto-battler, an idle looter, roguelike pool, a card game and a lockpicking puzzle. They are listed with play links [below](#games-built-with-it).

## Why "AI-native"

An agent cannot drag things around in an editor or glance at a viewport. It reads and writes text, runs commands, reads their output and opens image files. Everything here is shaped to fit that loop.

| An agent needs | What the engine gives it |
|---|---|
| Everything as text | There is no editor, scene format or inspector. A game is TypeScript plus data. Models live in one documented container, `.wxm`: a JSON header followed by binary buffers ([`packages/format/src/container.ts`](packages/format/src/container.ts)). |
| Changes that apply at once | Packages export their `src/*.ts` directly. There is nothing to build or publish; a game mounts this repo as a git submodule and an edit under `engine/` is live. |
| A fast yes/no on correctness | `pnpm check` runs the type check and about 780 unit tests in a few seconds. `@dream/ui`, `@dream/anim` and `@dream/procgen` do not touch the DOM or the GPU, so layout, hit-testing, gestures, animation and geometry are all tested in plain Node. |
| Eyes | [`tools/shot`](tools/shot/shot.mjs) starts the game's dev server, opens it in headless Chrome, waits for `window.__ready`, saves a PNG and prints JSON with `ready`, `error` and every console message. A shader that fails to compile shows up in `error`. The agent then opens the PNG and looks at it. |
| Pictures that can be compared | Rendering takes an explicit time. Gallery pages accept `t=<seconds>` to freeze the frame and `bare=1` to hide overlays, so two screenshots of the same state match. [`tools/shot/sheet.mjs`](tools/shot/sheet.mjs) steps a game tick by tick and lays the frames out as one storyboard image. |
| Animation without an animator | Motions are written as code in a pose-description language ([`packages/anim/src/author.ts`](packages/anim/src/author.ts)): keyframes of readable poses, with IK for arms and legs and anatomical limit checks. A library of generic moves (locomotion, fists, sword, staff, heavy weapons, bow and shield, firearms, hit reactions) ships in [`packages/anim/src/moves`](packages/anim/src/moves). |
| Characters without an artist | `buildMannequin` builds a skinned humanoid on the standard skeleton from code alone. Procedural feedback (walk styles, hit, spawn, death, wind-up) moves hundreds of bodies with no clips at all. |
| A UI it can query | The UI is a data tree drawn by the GPU. `ui.find(id)` returns the node's rectangle, visibility and text, so a test or a script can ask "is the button on screen and what does it say" without a browser. |
| A second language it can verify | Text is looked up by its source sentence ([`@dream/i18n`](packages/i18n/src/index.ts)), so the original build does not change. [`tools/i18n`](tools/i18n) collects the strings, checks the table, and opens the page in the other language to list every source-language sentence that still reached the screen. |
| Assets it can inspect | The asset tool draws contact sheets with its own software rasterizer (rest pose from three sides, skeleton, sampled clips, LODs), validates files and prints their statistics as JSON. |
| Numbers instead of feel | `renderer.stats` reports CPU and GPU milliseconds, draw calls, instances and triangles every frame. |

## Handing it to an agent

1. Put the engine in the game repo as a submodule (see [Quick start](#quick-start)) and tell the agent to read [`AGENTS.md`](AGENTS.md).
2. Keep the game's rules in their own package with no rendering in it. The engine deliberately has no rule kernel. The games listed below each keep their rules in a kernel of their own; where that kernel is deterministic and runs headless, the agent can play thousands of matches from the command line and tune numbers against written targets.
3. Give the page the three hooks the tools expect: set `window.__ready = true` after the first frames, put a string in `window.__error` on failure, and expose `window.__game.tick` and `window.__game.step(n)` if you want storyboards.
4. Make "look before you report" a rule: after any change that affects the picture, the agent takes a screenshot, opens it and describes what it sees. Console warnings count as failures.

A typical loop for one task: edit code → `pnpm check` → `node tools/shot/shot.mjs …` → read the JSON → open the PNG → fix or report.

## What is in the box

| Package | Contents | Constraint |
|---|---|---|
| `@dream/format` | Data formats for meshes, skeletons, animation and materials; the `.wxm` container | Independent of the renderer |
| `@dream/engine` | WebGPU renderer with two shading paths (toon and physically based), shadows, water, particles and trails, image sprites for 2D and 2.5D games, ground marks, floating text, world-space bars, the UI layer, post-processing, BC7 / ASTC texture compression, KTX2 textures transcoded on the device | Knows nothing about game rules |
| `@dream/anim` | Standard humanoid skeleton, clip sampling and blending, IK, spring chains, the pose-description language, retargeting (Mixamo, Unreal, SMPL-H, SOMA), player, procedural feedback, shared pose banks for crowds, generic moves | No DOM, no GPU |
| `@dream/ui` | UI tree, layout, hit-testing, gestures; produces a draw list | No DOM, no GPU |
| `@dream/procgen` | Procedural geometry toolbox, the mannequin, mesh validation, coarse far-away versions of skinned characters | Produces `format` data only |
| `@dream/nature` | Outdoor scenes: blade grass that turns into cards with distance, forests of tens of thousands of trees, hillside scrub, a day cycle with five kinds of weather, fireworks | Uses the renderer; works with no assets |
| `@dream/sound` | Ambience (wind, birds, insects, water, crowd, rain), footsteps, a small generative composer and one-shot effects, all synthesized in code | Web Audio only; no audio files |
| `@dream/traverse` | Character collision against boxes and curved surfaces, and a movement model from walking to wall-running, gliding and vaulting onto roofs; each ability can be switched off | No DOM, no GPU, no engine dependency |
| `@dream/i18n` | Text lookup by source sentence with `{variables}` and a plural picker; language choice from the address, the stored choice and the browser; helpers for a player-facing switch | No DOM, no GPU |
| `@dream/input` | Optional input layer: a game declares actions once and reads the same state from keyboard and mouse, gamepad or touch. Contexts, interaction prompts with the right key caption, automatic device switching, an on-screen stick and buttons, a gamepad cursor for menus, rebinding | No DOM outside `dom*.ts`; nothing depends on it |
| `tools/shot` | Screenshot self-check and storyboards | Writes to the host repo's `tools/shot/out/` |
| `tools/assets` | Asset pipeline: GLB → `.wxm`, decimation and re-rigging of generated characters, LODs, KTX2 textures, portraits, motion import, contact sheets ([its README](tools/assets/README.md), in Chinese) | Node only |
| `tools/i18n` | `extract` collects translatable strings, `check` reports unhandled strings, missing translations and lost variables, `probe` opens the page in a language and lists untranslated text on the canvas and in the DOM | Run from the host repo's root |
| `tools/buildinfo` | Build version: round + commit as one id, a Vite plugin that defines `__BUILD__` and writes `build.json`, and a corner badge that copies the id | Plain JS, no dependencies |
| `tools/comfy` | ComfyUI driver: HTTP client, model registry (per-VRAM variants, licence entries), `doctor`, text to image / image edit / background removal / sound / music, a generation record per output ([its README](tools/comfy/README.md)) | Plain JS, no dependencies; runs outside the workspace |
| `apps/gallery` | Test pages: `pbr`, `crowd`, `feedback`, `model`, `nature`, `texcodec`, `ui`, `sprites` | |

**Two looks from one renderer.** A material's `kind` picks the path, and the two can be mixed in a scene.

- Toon (`toon`, `ground`): banded lighting, hull and edge-detect outlines, ink-wash ground.
- Physically based (`pbr`, `pbr3`): metallic / roughness with GGX, environment maps, normal and ORM maps, triplanar projection for geometry without UVs, soft bounded shadows, filmic tone mapping, screen-space ambient occlusion and reflections, volumetric light.

For large outdoor scenes, each of these is a setting you turn on:

- **Sun shadows** in up to four cascades (`r.shadow.cascades`), moving sun spots under a leaf canopy (`dapple`), and screen-space contact shadows for small things on the ground (`r.post.contact`).
- **Point lights** in a clustered grid, up to 2,048 at once (`r.lights`).
- **Weather** on every static material: snow on upward faces, wet surfaces and puddles, with sheltered places staying dry (`r.weather`).
- **Foliage** that sways in the wind and bends around people, and grass that stays flattened where they walked (`r.wind`, `r.pusher`, `r.trample`).
- **Temporal anti-aliasing** with upscaling, for distant detail that flickers in motion (`r.taa`).
- **Water** that reflects the environment map and the scene, **ground mist** that thickens with distance, and **stars** drawn per pixel.

New features are off by default, so a game that upgrades the engine renders the same pixels until it opts in.

**What is not here:** a general physics engine (there are humanoid ragdolls, cloth, spring chains and debris), audio files, networking, a rule kernel or ECS, a WebGL fallback, a runtime glTF loader. Games bring their own; several of the ones below synthesize all their sound in code and one ships its own deterministic billiard physics.

## Assets and ComfyUI

The games generate most of their art and sound on one desktop GPU with a local [ComfyUI](https://github.com/comfyanonymous/ComfyUI), driven by scripts instead of by hand. The split is:

**In the games (ComfyUI drivers).** A small client posts an API-format workflow to `POST /prompt`, polls `GET /history/<id>` and collects the result. Workflows come from ComfyUI's own template library, exported to API format once and then patched by node id: prompt, seed, size, duration. One function per kind of asset: text to image, image edit, background removal, image to 3D model, auto-rigging, text to motion, text to sound effect, text to music, image to video, frame interpolation. A public example of such a driver is in [hex-dynasty's `tools/assets`](https://github.com/LSP-Game-Studio/hex-dynasty/tree/main/tools/assets).

**In this repo (`tools/assets`).** What comes out of ComfyUI becomes game-ready data here. For a character:

```
text → concept image → 3D model → auto-rig          (ComfyUI: Qwen Image, Pixal3D or Trellis.2, Make-It-Animatable)
     → char-import   slim the rigged GLB, record prompt and seed in meta.json
     → char-rig      decimate to a triangle budget, re-rig to the standard skeleton,
                     bake code-built props into the hands, add spring chains for robes
     → char-lod      two lower levels of detail
     → portraits     head crops for the UI
```

Because every character ends up on the same skeleton, all the code-written motions apply to it at once. In the first game one character takes about two minutes from a one-line description to running in the level.

**How the agent checks the result.** It cannot trust a generator, and it cannot hear. So every step leaves something it can read: a contact sheet per character (rest pose from three sides, skeleton overlay, frames from idle, run, attack and death), a sheet per LOD set, storyboards for imported motions, spectrograms and measured attack / loudness for audio, and a `meta.json` next to each asset with the prompt, the seed, which candidate was picked and why. Bad generations such as an extra pair of arms are caught on the contact sheet, not in the concept image.

The shared part of those drivers now lives here as [`tools/comfy`](tools/comfy/README.md): the HTTP client, a registry of models with per-VRAM variants and licence entries, an environment check (`doctor`), and text to image, image edit, background removal, sound effects and music, each writing a generation record next to its output. Image to 3D, rigging, motion and video are still in the game repos.

## Languages

A game is written in one language and translated without touching its source text:

```ts
import { pickLanguage, setLanguage, t } from '@dream/i18n';
import en from '../../../locales/en.json';

const lang = pickLanguage({ search: location.search, stored: localStorage.getItem('lsp-lang'), preferred: navigator.languages, supported: ['zh', 'en'], fallback: 'en' });
setLanguage(lang, { en });
label.text = t('攻击力 +{n}', { n: 3 });   // source language: returned as is; otherwise the table's translation
```

- The key is the source sentence itself. A string nobody wrapped is untranslated, not broken, and the source-language build renders the same pixels as before.
- Three commands do the checking: `extract.mjs` collects the strings into `locales/<lang>.json`; `check.mjs` fails on unhandled strings, empty translations and lost `{variables}`; `probe.mjs` opens the page in the target language and reports any source-language text that was still drawn, on the canvas or in the DOM. The probe is what tells an agent that a translation is finished.
- `languageName` and `languageUrl` are the two helpers for a player-facing switch: the button shows the other language's own name, stores the choice and reloads with `?lang=` replaced.
- Eight of the games below run in English this way, the largest with 1,750 strings. The rules are in [`AGENTS.md`](AGENTS.md) under "Languages".

## Textures on phones: KTX2

Model textures can ship as KTX2 instead of WebP: `--ktx2` on the asset tool's `convert`, `prop` and `char-rig`, or `ktx2 <files>` for models that already exist. The engine transcodes them on the device, to ASTC on phones and BC7 on desktop, in milliseconds, so nothing is decoded and compressed again after the download.

Measured on a Pixel 9a in one game scene: texture uploads went from 214.8 MB (WebP, left uncompressed) or 73.5 MB (compressed on the device, 7.2 s to the first frame) to 51.9 MB with 3.7 s to the first frame. The model files grew by about a third (14.6 → 19.8 MB).

The block size is a choice per art style: 6×6 (the default) for photographic PBR textures seen up close, 8×8 for flat-colour toon characters under a top-down camera. The numbers behind that are in [`tools/assets/README.md`](tools/assets/README.md) (in Chinese).

## Quick start

Requirements: Node 22 or newer, pnpm 10, and Chrome or Edge with WebGPU.

```sh
git clone https://github.com/LSP-Game-Studio/dream-engine.git
cd dream-engine
pnpm install
pnpm check                           # type check + unit tests
pnpm --filter @dream/gallery dev     # then open ?page=pbr, crowd, feedback, model, texcodec or ui
node tools/shot/shot.mjs --app gallery --path "/?page=pbr&bare=1&t=1" --out tools/shot/out/pbr.png
```

In a game repo:

```sh
git submodule add https://github.com/LSP-Game-Studio/dream-engine.git engine
# pnpm-workspace.yaml: add  engine/packages/*  and  engine/tools/*
# in each package that uses it:  "@dream/engine": "workspace:*"
pnpm install
```

A first frame:

```ts
const gpu = await createGpuContext(canvas);
const r = await Renderer.create(gpu, { onError: (m) => console.error(m) });
r.addGroundPlane();

const rig = buildHumanoid();                                          // @dream/anim: the standard skeleton
const mesh = r.createMesh(buildMannequin(rig.skeleton), [material]);  // @dream/procgen: a skinned body, no art needed
const body = r.addSkinned(mesh, { jointCount: rig.skeleton.joints.length, tint });
const player = new ClipPlayer(rig);
player.play(run(rig, 'run', false).build());                          // @dream/anim/moves/locomotion

await r.ready();
// every frame:
body.setPalette(player.update(dt));
r.render(time);
```

On phones and tablets, let the engine pick a quality profile (low / mid / high by device) and lower the resolution when frames are late:

```ts
const q = createQuality(window, new URLSearchParams(location.search));
const r = await Renderer.create(gpu, { ...q.options, onError });
// every frame:
q.frame(r, canvas.clientWidth, canvas.clientHeight, frameMs);   // before render
r.render(time);
q.rendered(r);                                                  // after render
```

On a desktop this does nothing, so the picture is unchanged. On a phone it renders single-sampled into compact targets at about 0.6 M scene pixels, with smaller shadows and without bloom, AO, SSR or volumetric light. `?q=low|mid|high`, `sr=`, `rt=` and `dr=0` override it. Measure phone frame times on a phone: `node tools/shot/perf.mjs --device …` (see `AGENTS.md`).

## Games built with it

All run in the browser on WebGPU (desktop Chrome or Edge; some also on phones). All except Wuxia Dream play in English and Chinese: the language follows the browser, and each game has a switch.

**Action**

| Game | What it is | Shows | Play |
|---|---|---|---|
| Wuxia Dream 武侠梦 | Diablo-like wuxia loot ARPG, 3D top-down, ink-line toon look. A non-commercial fan work. | Toon path, 170+ generated characters on one skeleton, code-written combat moves, GPU-drawn HUD | [play](https://wuxia-dream.tixiren.workers.dev) |
| Swordtrial 问剑 | One arena, one boss: a souls-like duel demo | PBR with screen-space reflections, generated characters with LODs, generated props and sky | [play](https://swordtrial.web.app) |
| Meme Injection 乐子注入 | Top-down wave roguelite: you move, the weapons fire themselves | Hundreds of bodies on procedural feedback, generated robots and icons, phones | [play](https://meme-injection.web.app) |
| Anomaly Haul 异常回收局 | Single-player top-down extraction shooter where the loot is alive | The code-built mannequin and firearm moves, no art assets | [play](https://anomaly-haul.web.app) · [source](https://github.com/LSP-Game-Studio/anomaly-haul) |

**Strategy and idle**

| Game | What it is | Shows | Play |
|---|---|---|---|
| Hex Dynasty 六边王朝 | Hex-island auto-battler: place buildings whose pulses chain, then watch the armies fight | 260+ skinned soldiers sharing pose banks, procedural buildings and terrain, generated audio picked by measurement | [play](https://hex-dynasty.web.app) · [source](https://github.com/LSP-Game-Studio/hex-dynasty) |
| Tideborne 潮汐群岛 | Idle looter: three heroes patrol a 12-tile loop on a 3D coast | Water, toon look, the whole interface drawn by the GPU, phones | [play](https://tideborne-7ef61.web.app) |

**Tabletop and puzzle**

| Game | What it is | Shows | Play |
|---|---|---|---|
| Breakshot 乾坤一杆 | Roguelike pool with chips × multiplier scoring | PBR, its own deterministic billiard physics | [play](https://breakshot.web.app) |
| Greed Deck 金砖卡手 | Push-your-luck card flipping | Fully procedural: no art or audio files in the repo | [play](https://greed-deck.web.app) · [source](https://github.com/LSP-Game-Studio/greed-deck) |
| Vault Breaker 灯下黑箱 | Lockpicking: read a sealed box by tapping and shaking it | PBR, GPU-drawn UI, generated audio | [play](https://lsp-vault-breaker.web.app) · [source](https://github.com/LSP-Game-Studio/vault-breaker) |

## Status

- This is a working tool of a small studio, not a product. APIs change when a game needs them to.
- WebGPU only.
- Source comments and the asset tool's README are in Chinese. Some comments cite design notes (for example "M5 特效优化" or `docs/架构.md`) that live in the games' repositories, not here.
- The repository is published as snapshots of our working tree, so the history is short. Issues are welcome; fixes are applied upstream and appear in the next snapshot.

## License

[MIT](LICENSE). Use it for anything, including commercial games; keep the copyright notice.
