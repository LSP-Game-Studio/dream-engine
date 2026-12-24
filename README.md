# Dream Engine

**English** | [中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-e8a93e.svg)](LICENSE)
[![WebGPU](https://img.shields.io/badge/Rendering-WebGPU-3b82f6.svg)](#what-it-renders)
[![TypeScript](https://img.shields.io/badge/Language-TypeScript-3178c6.svg)](#what-is-in-the-box)
[![No Build Step](https://img.shields.io/badge/Workflow-No%20Editor%20%C2%B7%20No%20Build%20Step-22c55e.svg)](#why-ai-native)

**A pure TypeScript WebGPU 3D engine and toolbox built from the ground up to be driven by AI coding agents.**  
No GUI editor. No scene format. No build step. MIT licensed.

It renders entire cities, live weather, shadow-casting lamps, and Diablo-style combat inside a browser tab — and already powers **10 playable WebGPU games** across ARPG, souls-like, extraction shooter, auto-battler, roguelike pool, and puzzle genres.

![Dream Engine Showcase: ancient night city, dark wuxia ARPG, shadow-casting market lamps, and procedural foliage & water](docs/media/showcase.jpg)

> **Try it live in your browser (desktop Chrome / Edge with WebGPU, zero download):**  
> **[Wuxia Dream v2 (Dark Wuxia ARPG)](https://wuxia2.lspstudio.app)** · [Swordtrial (Souls-like Duel)](https://swordtrial.web.app) · [Hex Dynasty (Auto-Battler)](https://hex-dynasty.web.app) · [Breakshot (Roguelike Pool)](https://breakshot.web.app) · [Vault Breaker (Lockpicking)](https://lsp-vault-breaker.web.app) · [All 10 games ↓](#games-built-with-it)

---

## What It Renders

One WebGPU renderer drives two shading paths — **Toon** (`toon`, `ground`) and **Physically Based** (`pbr`, `pbr3`, `splat`) — and both can be mixed freely in the same scene per material.

![Live weather and lighting on the same scene: cascaded sun shadows, rain puddles & reflections, snow accumulation, and night clustered lights](docs/media/weather.jpg)

- **Toon path (`toon`, `ground`)**: 2- or 3-band stylized lighting, hull and edge-detect outlines with distance falloff, ink-wash ground, silhouette-through-occluders, and rice-paper color grading.
- **PBR path (`pbr`, `pbr3`, `splat`)**: metallic/roughness GGX shading, studio/sky/equirectangular environment maps, screen-derivative normal maps, ORM maps, triplanar projection without UVs (`pbr3`), multi-layer splat terrain, filmic tone mapping, SSAO + fine-radius crease AO (`aoFine`), screen-space reflections, local exposure, and volumetric light shafts.
- **Large outdoor worlds & lighting** (every feature defaults to off so upgrading never alters existing pixels):
  - **Sun shadows**: up to 4 cascades (`r.shadow.cascades`), moving canopy light dapple (`dapple`), and screen-space contact shadows (`r.post.contact`).
  - **Clustered lights & shadow-casting lamps**: up to **2,048** point lights in a clustered grid (`r.lights`), plus point-light shadow maps for lanterns and torches.
  - **Live weather on every static surface (`r.weather`)**: snow accumulation on upward faces, rain streaks, wet surface sheen, and reflective puddles — with sheltered areas under roofs staying dry.
  - **Atmosphere, foliage & water**: raymarched **cloud sea** (`r.clouds`), wind-swaying foliage that bends around characters and stays trampled (`r.wind`, `r.pusher`, `r.trample`), reflective water with ripples and lamp reflections, distance ground mist, and per-pixel stars.
  - **Temporal anti-aliasing (`r.taa`)**: jittered motion-vector TAA with optional resolution upscaling; VFX and UI draw after resolve so they stay sharp.
- **Combat VFX, decals & physical motion**:
  - Two-pass **projected decals** (`r.decals` — blood, scorch, cracks, frost) that conform to sloped stone and stairs without stamping onto characters.
  - Lit particles, physical bouncing **debris** (`r.debris`), scrolling **FX meshes** (`r.fxMeshes`), beams & lightning, weapon trails, after-images, screen distortion rings, and color-grade pulses.
  - Deterministic **humanoid ragdolls** (17-particle PBD with joint limits), **cloth sheets** (sleeves, capes, ribbons), and spring chains in `@dream/anim`.

![Wuxia Dream v2 real gameplay on Dream Engine: projected blood decals, sweeping glaive trails, boss telegraphs, and GPU-drawn HUD](docs/media/arpg.jpg)

**What is intentionally not here:** a general rigid-body physics engine (the engine provides humanoid ragdolls, cloth sheets, spring chains, debris, volumetric terrain collision, and character traversal collision), audio asset files, networking, a rule kernel or ECS, a WebGL fallback, and a runtime glTF loader. Games bring their own rules and domain physics — several of the games below synthesize all audio in code, and Breakshot ships its own deterministic billiard physics.

---

## Why "AI-Native"

An AI coding agent cannot drag gizmos in a GUI editor or glance at a viewport. It reads and writes text, runs commands, parses structured output, and opens images. Every design choice here closes that loop:

```mermaid
flowchart LR
  A["Edit plain TypeScript\n(no editor, no build step)"] --> B["pnpm check\nType check + 960+ Node tests"]
  B --> C["tools/shot/shot.mjs\nHeadless Chrome PNG + JSON"]
  C --> D["Inspect PNG & renderer.stats\nFix or ship"]
  D --> A
```

| What an agent needs | What Dream Engine gives it |
|---|---|
| **Everything as text** | No GUI editor, scene file format, or inspector. A game is plain TypeScript plus data. Models live in one documented binary container, `.wxm`: a JSON header followed by packed buffers ([`packages/format/src/container.ts`](packages/format/src/container.ts)). |
| **Instant iteration** | Packages export `src/*.ts` directly. Nothing to compile or publish; mount this repo as a git submodule and edits under `engine/` apply immediately. |
| **Fast yes/no verification** | `pnpm check` runs full type checking and **960+ unit tests across 107 test files** in a few seconds. `@dream/ui`, `@dream/anim`, `@dream/procgen`, `@dream/traverse`, `@dream/volume`, and `@dream/i18n` have zero DOM or GPU dependencies and run in plain Node. |
| **Eyes** | [`tools/shot/shot.mjs`](tools/shot/shot.mjs) boots the dev server, opens headless Chrome, waits for `window.__ready`, saves a PNG, and prints JSON (`ready`, `error`, all console messages). Shader compilation failures surface in `error`. |
| **Comparable frames** | Rendering takes explicit time. Gallery pages accept `t=<seconds>` and `bare=1`, so before/after screenshots match pixel for pixel. [`tools/shot/sheet.mjs`](tools/shot/sheet.mjs) steps a game tick by tick into a single storyboard sheet. |
| **Animation without an animator** | Motions are authored as readable code in a pose-description language ([`packages/anim/src/author.ts`](packages/anim/src/author.ts)) with arm/leg IK and anatomical joint limits. Generic moves (locomotion, fists, sword, staff, heavy, bow/shield, firearms, hit reactions) ship in [`packages/anim/src/moves`](packages/anim/src/moves). |
| **Characters without an artist** | `buildMannequin` constructs a skinned humanoid on the standard skeleton from code alone. Zero-allocation procedural feedback (`feedback.ts`) animates hundreds of bodies with no clips at all. |
| **Queryable GPU UI** | The UI is a pure-data tree rendered in a single instanced GPU pass. `ui.find(id)` returns bounds, visibility, and text so tests can verify screens without a browser. |
| **Verifiable localization** | Strings are keyed by source text ([`@dream/i18n`](packages/i18n/src/index.ts)); [`tools/i18n`](tools/i18n) extracts keys, checks tables, and probes rendered pages to flag any untranslated text left on canvas or DOM. |
| **Inspectable assets** | `tools/assets` renders contact sheets with its own standalone software rasterizer (3-angle rest pose, skeleton overlay, clip frames, LODs) and outputs JSON stats. |
| **Numbers instead of guesses** | `renderer.stats` exposes per-frame CPU/GPU ms, draw calls, instances, and triangles; `tools/shot/perf.mjs` records frame-time percentiles on desktop or USB-connected Android phones. |

---

## Handing It to an Agent

1. Mount this repo in your game repo as a git submodule (see [Quick start](#quick-start)) and point your coding agent (Claude Code, Codex, Cursor, Gemini CLI, etc.) at [`AGENTS.md`](AGENTS.md).
2. Keep game rules in a separate headless package with no rendering imports. When the kernel is deterministic, the agent can run thousands of simulated matches from the CLI to balance numbers against written targets.
3. Expose three tiny hooks on your page: `window.__ready = true` after the first frame, `window.__error = '...'` on failure, and optionally `window.__game.tick` / `window.__game.step(n)` for storyboard strips.
4. Enforce **"look before you report"**: after any visual change, the agent runs `shot.mjs`, opens the PNG, and describes what it sees. Console warnings count as failures.

Example starter instruction for an AI coding agent:

```text
Read engine/AGENTS.md first. Keep all game rules in a pure-TS headless package with Vitest tests,
render with @dream/engine + @dream/ui, start characters with buildMannequin + @dream/anim/moves,
and after any visual change run `pnpm check` and `node engine/tools/shot/shot.mjs` and inspect the PNG.
```

---

## What Is in the Box

### Packages (`packages/`)

| Package | Contents | Constraint |
|---|---|---|
| `@dream/format` | Data formats for meshes, skeletons, animation, and materials; the `.wxm` container; content-marked addresses and gzip unpacking for shipped files | Renderer-independent |
| `@dream/engine` | WebGPU renderer: toon & PBR shading, cascaded & point-light shadows, clustered lights (2,048), live weather, cloud sea, TAA upscaling, projected decals, debris, FX meshes, water, particles & trails, 2D/2.5D sprites, ground marks, floating text, world bars, GPU UI layer, post-processing, BC7/ASTC compression & on-device KTX2 transcoding, frame-rate cap, one-off worker jobs, recovery from a lost GPU device | Knows nothing about game rules |
| `@dream/anim` | Standard humanoid skeleton, clip sampling & blending, IK, spring chains, humanoid ragdolls, cloth sheets (sleeves/capes/ribbons), pose-description language, retargeting (Mixamo, Unreal, SMPL-H, SOMA), clip player, procedural feedback, crowd shared pose banks, generic moves | No DOM, no GPU |
| `@dream/ui` | Reactive UI tree, layout, hit-testing, multi-pointer gestures, tooltips, scrolling, click-through layers; outputs a flat draw list | No DOM, no GPU |
| `@dream/procgen` | Procedural geometry toolbox, skinned mannequin, mesh validation, vertex AO baking, coarse far-LOD character clusters | Produces `format` data only |
| `@dream/nature` | Large outdoors: blade grass transitioning to distance cards, forests of tens of thousands of trees, hillside scrub, full day cycle with 5 weather states, fireworks | Uses renderer; works with zero art assets |
| `@dream/volume` | True 3D volumetric terrain (cliffs, caves, arches, floating islands): signed distance fields, surface-nets meshing, LOD chunks, and collision queries | No DOM, no GPU, no engine dependency |
| `@dream/sound` | Procedural ambience (wind, birds, insects, water, crowd, rain), footsteps, generative background composer, and one-shot SFX synthesized off the main thread | Web Audio only; zero audio files |
| `@dream/traverse` | Character collision against boxes & curved surfaces, plus switchable traversal abilities: walking, wall-running, gliding, and roof vaulting; walkable surfaces from meshes, reachability checks for level tests | No DOM, no GPU, no engine dependency |
| `@dream/i18n` | Source-sentence lookup with `{variables}` and plural rules, language detection, and player-facing language switcher helpers | No DOM, no GPU |
| `@dream/input` | Optional unified action layer over keyboard/mouse, gamepad, and touch: contexts, dynamic key-cap prompts, auto device switch, touch pad layout, gamepad menu cursor, rebinding | DOM isolated to `dom*.ts`; optional |

### Tools & Gallery (`tools/`, `apps/`)

| Tool / App | Purpose | Notes |
|---|---|---|
| `tools/shot` | Headless Chrome screenshots (`shot.mjs`), tick-by-tick storyboards (`sheet.mjs`), pixel-exact before/after comparison (`same.mjs`), many shots from one page load (`batch.mjs`), desktop/Android frame-time profiling (`perf.mjs`), and remote SSH rendering | Writes to host `tools/shot/out/` |
| `tools/assets` | Asset pipeline: GLB → `.wxm`, decimation & re-rigging, LODs, KTX2 encoding, portrait atlases, motion import (HY-Motion / Kimodo), software-rasterized contact sheets ([README](tools/assets/README.md), Chinese) | Node only |
| `tools/comfy` | ComfyUI driver: HTTP client, VRAM-tiered model registry with licenses, `doctor`, text-to-image / edit / cutout / SFX / music with per-output generation records ([README](tools/comfy/README.md)) | Plain JS, zero deps |
| `tools/i18n` | `extract` strings, `check` missing translations & broken variables, `probe` live pages for untranslated text on canvas or DOM | Runs from host repo root |
| `tools/buildinfo` | Build version (`round-hash`), Vite plugin injecting `__BUILD__` + `build.json`, and click-to-copy corner badge | Plain JS, zero deps |
| `tools/release` | Marks shipped assets by content so they can be cached for long, gzips model files, and mounts asset folders into Vite (dev and build) | Plain JS, zero deps |
| `apps/gallery` | Interactive & frozen-time (`t=`) visual test pages: `pbr`, `crowd`, `feedback`, `fxlab`, `model`, `nature`, `shapes`, `sheer`, `sprites`, `texcodec`, `ui` | Run with `pnpm --filter @dream/gallery dev` |

---

## Quick Start

Requirements: **Node 22+**, **pnpm 10**, and **Chrome or Edge with WebGPU**.

```sh
git clone https://github.com/LSP-Game-Studio/dream-engine.git
cd dream-engine
pnpm install
pnpm check                           # type check + 960+ unit tests
pnpm --filter @dream/gallery dev     # open ?page=pbr, nature, fxlab, crowd, feedback, ui, etc.
node tools/shot/shot.mjs --app gallery --path "/?page=pbr&bare=1&t=1" --out tools/shot/out/pbr.png
```

### Mount in a Game Repository

```sh
git submodule add https://github.com/LSP-Game-Studio/dream-engine.git engine
# In pnpm-workspace.yaml, add:  engine/packages/*  and  engine/tools/*
# In packages that use it:      "@dream/engine": "workspace:*"
pnpm install
```

### First Skinned Frame (Zero Art Assets Needed)

```ts
const gpu = await createGpuContext(canvas);
const r = await Renderer.create(gpu, { onError: (m) => console.error(m) });
r.addGroundPlane();

const rig = buildHumanoid();                                          // @dream/anim: standard skeleton
const mesh = r.createMesh(buildMannequin(rig.skeleton), [material]);  // @dream/procgen: skinned mannequin
const body = r.addSkinned(mesh, { jointCount: rig.skeleton.joints.length, tint });
const player = new ClipPlayer(rig);
player.play(run(rig, 'run', false).build());                          // @dream/anim/moves/locomotion

await r.ready();
// every frame:
body.setPalette(player.update(dt));
r.render(time);
```

### Adaptive Mobile Quality

Let the engine pick a device profile (`low` / `mid` / `high`) and dynamically scale resolution if frames slip:

```ts
const q = createQuality(window, new URLSearchParams(location.search));
const r = await Renderer.create(gpu, { ...q.options, onError });
// every frame:
q.frame(r, canvas.clientWidth, canvas.clientHeight, frameMs);   // before render
r.render(time);
q.rendered(r);                                                  // after render
```

On desktop this is a no-op. On phones it renders single-sampled into compact HDR targets (~0.6M scene pixels) with tighter shadows and heavy post-passes disabled. Override with `?q=low|mid|high`, `sr=`, `rt=`, `dr=0`, and measure real devices via `node tools/shot/perf.mjs --device …`.

---

### Desktop Textures: Compressed on the GPU

`Renderer.create(gpu, { compressTextures: 'gpu' })` still downloads WebP, then compresses each texture with a compute shader after upload: BC7 for colour and occlusion-roughness-metalness, BC5 for normals. Textures take a quarter of the memory, and a 2048 map with its mips costs one to two milliseconds of GPU time. Say which textures are normals with `createTexture(data, 'normal')`, or pass a whole model to `createTextures(model)`, which reads it from the materials. Devices without BC but with ASTC compress in workers instead; devices with neither keep plain RGBA8. Off by default.

## Games Built With It

All 10 games run directly in the browser on WebGPU (desktop Chrome / Edge; several also run on mobile). Most support both English and Chinese (auto-detected from browser language, with an in-game toggle).

### Action

| Game | What it is | What it showcases | Play / Source |
|---|---|---|---|
| **Wuxia Dream v2: The Long Night** | Dark wuxia Diablo-like ARPG — full stronghold runs, glaive combat, boss fights, loot | PBR & normal maps, projected blood decals, lit fire & debris, ragdolls, boss telegraphs, GPU-drawn HUD | **[play](https://wuxia2.lspstudio.app)** |
| **Wuxia Dream v1 武侠梦** | Ink-line toon wuxia loot ARPG (non-commercial fan work) | Toon shading path, 170+ generated characters on one skeleton, code-written martial moves, GPU HUD | [play](https://wuxia-dream.tixiren.workers.dev) |
| **Swordtrial 问剑** | One arena, one boss: a souls-like duel | PBR with screen-space reflections, generated characters with LODs, custom props & sky | [play](https://swordtrial.web.app) |
| **Meme Injection 乐子注入** | Top-down wave roguelite: move while weapons auto-fire | Hundreds of enemies on zero-alloc procedural feedback, generated robots & icons, mobile | [play](https://meme-injection.web.app) |
| **Anomaly Haul 异常回收局** | Solo top-down extraction shooter where the loot is alive | Code-built mannequin and firearm moves, zero art assets | [play](https://anomaly-haul.web.app) · [source](https://github.com/LSP-Game-Studio/anomaly-haul) |

### Strategy & Idle

| Game | What it is | What it showcases | Play / Source |
|---|---|---|---|
| **Hex Dynasty 六边王朝** | Hex-island auto-battler: chain building pulses, then watch armies clash | 260+ skinned soldiers sharing crowd pose banks, procedural buildings & terrain, measured audio | [play](https://hex-dynasty.web.app) · [source](https://github.com/LSP-Game-Studio/hex-dynasty) |
| **Tideborne 潮汐群岛** | Idle looter: three heroes patrol a 12-tile 3D coastal loop | Water, toon path, full GPU-drawn interface, mobile | [play](https://tideborne-7ef61.web.app) |

### Tabletop & Puzzle

| Game | What it is | What it showcases | Play / Source |
|---|---|---|---|
| **Breakshot 乾坤一杆** | Roguelike pool with chips × multiplier scoring | PBR materials, custom deterministic billiard physics | [play](https://breakshot.web.app) |
| **Greed Deck 金砖卡手** | Push-your-luck heist card flipping | 100% procedural: zero art or audio files in the repo | [play](https://greed-deck.web.app) · [source](https://github.com/LSP-Game-Studio/greed-deck) |
| **Vault Breaker 灯下黑箱** | Lockpicking: read a sealed safe by tapping and shaking it | PBR, GPU-drawn UI, generated audio | [play](https://lsp-vault-breaker.web.app) · [source](https://github.com/LSP-Game-Studio/vault-breaker) |

---

## Production Pipelines Included

<details>
<summary><strong>Assets &amp; ComfyUI Pipeline</strong> — from a one-line prompt to a rigged, LOD'd, verified character in ~2 minutes</summary>

Most game art and sound is generated on one desktop GPU with a local [ComfyUI](https://github.com/comfyanonymous/ComfyUI) driven by scripts rather than manual clicking:

```text
text → concept image → 3D model → auto-rig          (ComfyUI: Qwen Image, Pixal3D / Trellis.2, Make-It-Animatable)
     → char-import   slim rigged GLB, record prompt and seed in meta.json
     → char-rig      decimate to triangle budget, re-rig to standard skeleton,
                     bake code-built props into hands, add spring chains for robes
     → char-lod      two lower levels of detail
     → portraits     head crops for the UI
```

Every character lands on the same standard skeleton, so all code-authored combat moves apply immediately. Because an agent cannot trust a generator and cannot hear, every step outputs machine-checkable proof: a 3-angle software-rasterized contact sheet (skeleton overlay + idle/run/attack/death frames), LOD sheets, motion storyboards, audio spectrograms with loudness/attack measurements, and `meta.json` provenance.

Shared ComfyUI infrastructure lives in [`tools/comfy`](tools/comfy/README.md) (HTTP client, per-VRAM model registry with licenses, `doctor`, image/edit/cutout/SFX/music). A public game-side driver example is in [hex-dynasty's `tools/assets`](https://github.com/LSP-Game-Studio/hex-dynasty/tree/main/tools/assets).

</details>

<details>
<summary><strong>Mobile Textures: KTX2 On-Device Transcoding</strong> — Pixel 9a benchmarks (214.8 MB → 51.9 MB upload)</summary>

Ship model textures as KTX2 via `--ktx2` on `convert`, `prop`, and `char-rig` (or `ktx2 <files>` for existing models). The engine transcodes on device to ASTC (mobile) or BC7 (desktop) in milliseconds — avoiding full decode + recompress stalls at load time.

Measured on a **Pixel 9a** in a live game scene:
- **Uncompressed WebP**: `214.8 MB` uploaded
- **WebP compressed on device**: `73.5 MB` uploaded, `7.2 s` to first frame
- **KTX2 transcoded on device**: **`51.9 MB`** uploaded, **`3.7 s`** to first frame (model files grew ~1/3: `14.6 → 19.8 MB`)

Block size is chosen per style: `6×6` (default) for close-up PBR, `8×8` for top-down flat-color toon characters. See [`tools/assets/README.md`](tools/assets/README.md) for full numbers.

</details>

<details>
<summary><strong>Verifiable Localization (<code>@dream/i18n</code> + <code>tools/i18n</code>)</strong> — translate without changing source builds</summary>

```ts
import { pickLanguage, setLanguage, t } from '@dream/i18n';
import en from '../../../locales/en.json';

const lang = pickLanguage({ search: location.search, stored: localStorage.getItem('lsp-lang'), preferred: navigator.languages, supported: ['zh', 'en'], fallback: 'en' });
setLanguage(lang, { en });
label.text = t('攻击力 +{n}', { n: 3 });   // source language returns as-is; other languages look up the table
```

- Keys are the source sentences themselves — untouched builds render identical pixels.
- `extract.mjs` collects keys, `check.mjs` fails on empty translations or missing `{variables}`, and `probe.mjs` opens the translated page and reports any source-language text still drawn on canvas or DOM.
- Powers English/Chinese switching across our games (largest table: 1,750 strings). See `Languages` in [`AGENTS.md`](AGENTS.md).

</details>

---

## Status

- This is a working engine of a small studio, not a packaged consumer product. APIs evolve when a game needs them to.
- **WebGPU only.**
- Source comments and `tools/assets/README.md` are written in Chinese. Some comments reference design notes (e.g. `M5 特效优化` or `docs/架构.md`) that live in game repositories rather than here.
- Published as clean snapshots of our working tree, so public git history is compact. Issues are welcome; fixes land upstream and appear in the next snapshot.

## License

[MIT](LICENSE) — use it for anything, including commercial games; keep the copyright notice.
