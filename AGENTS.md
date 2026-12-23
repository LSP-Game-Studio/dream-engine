# AGENTS.md

For AI coding agents working in this repository, or in a game that mounts it as `engine/`.

## What this is

A toolbox for stylized 3D web games on WebGPU: renderer, skeletal animation, GPU-drawn UI, procedural geometry, a screenshot tool and an asset pipeline. It is not a framework. There is no editor, no scene format, no rule kernel, no physics engine, no audio files and no build step. Games bring those. An input layer exists but is optional (`packages/input`).

```
packages/format    data formats and the .wxm container           no renderer dependency
packages/engine    WebGPU renderer                               knows no game rules
packages/anim      skeleton, clips, IK, pose language, feedback   no DOM, no GPU
packages/ui        UI tree, layout, hit-testing, gestures         no DOM, no GPU
packages/procgen   procedural geometry, mannequin, validation     outputs format data only
packages/nature    outdoors: grass, trees, scrub, daylight, weather   uses the renderer; works with no assets
packages/sound     sounds, music and ambience synthesized in code     Web Audio only, no audio files, no GPU
packages/traverse  walking a world of boxes, wall-running, gliding     no DOM, no GPU, no engine dependency
packages/i18n      text lookup by source string, language choice  no DOM, no GPU
packages/input     optional: actions over keys/gamepad/touch       only src/dom*.ts touch the DOM
tools/shot         headless screenshots and storyboards
tools/assets       GLB → .wxm, re-rigging, LODs, portraits, contact sheets (Node only)
tools/i18n         extract translatable strings, check tables, probe a page for untranslated text
tools/comfy        ComfyUI driver: client, model registry, doctor, image/sound generation (plain JS, no deps)
apps/gallery       test pages: pbr, crowd, feedback, model, nature, shapes, texcodec, ui, sprites
```

Packages export `src/*.ts` directly. Nothing is compiled or published. Import generic moves and procgen tools by subpath: `@dream/anim/moves/locomotion`, `@dream/procgen/<file>`.

## Rules

1. **Respect the package constraints in the table.** `ui`, `anim` and `procgen` must stay free of DOM and GPU types; their tsconfig will reject them. `engine` must not learn any game's rules or content.
2. **Only generic things live here.** If it names a specific game's move, building, enemy or level, it belongs in that game's repo. A change here must make sense for every game that uses the engine.
3. **New rendering features default to off.** A game that only upgrades the engine must render the same pixels as before.
4. **Read the file header first.** Every source file opens with a comment block stating its purpose, contract and conventions (axes, units, what a caller must provide). Keep it true when you change the file. Comments are in Chinese; write new ones in Chinese too.
5. **Deterministic and allocation-free where the header says so.** Animation sampling, feedback and procgen take seeds and explicit time; do not reach for `Math.random()` or `Date.now()` inside them.
6. **Do not add a build step, a bundler config or a new dependency** without being asked.

## Verify before you report

```sh
pnpm check        # type check + all unit tests; must pass
```

Unit tests cannot see a picture. After any change that can affect rendering, take a screenshot and look at it:

```sh
node tools/shot/shot.mjs --app gallery --path "/?page=pbr&bare=1&t=1" --out tools/shot/out/pbr.png
```

- The command prints JSON: `{ url, out, ready, error, console }`. Exit code 0 means the page became ready, 2 means it did not, 1 means the tool itself failed.
- A shader or pipeline that fails validation appears in `error`. Console warnings count as problems.
- Then open the PNG and describe what you see. "It compiled" is not a visual check.
- `t=<seconds>` freezes time and `bare=1` hides overlays, so a before and an after are comparable. Each gallery page documents its parameters in the comment at the top of `apps/gallery/src/pages/<page>.ts`.
- In a game repo, run the same tool from the game's root with `--app <dir under apps/>` (default `web`). Output goes to the game's `tools/shot/out/`.
- For timing questions (wind-up, hit frame, recovery) use `tools/shot/sheet.mjs`, which steps the game by ticks and builds one storyboard image.

For performance claims, read `renderer.stats` (CPU ms, GPU ms, draw calls, instances, triangles) or the gallery's own readouts (`?page=crowd`, `?page=feedback&n=1000`). Say which machine and resolution the numbers came from, and do not quote numbers you did not measure.

To measure frame time over a few seconds, use `tools/shot/perf.mjs`. It writes a JSON reading (frame interval percentiles, late frames, `cpuMs`, `gpuMs`, draw calls, triangles, canvas size) to `tools/shot/out/perf/<label>.json` and prints a one-line summary:

```sh
node tools/shot/perf.mjs --app gallery --path "/?page=crowd&n=300&bare=1" --label crowd300
node tools/shot/perf.mjs --app gallery --path "/?page=crowd&n=300&bare=1&passes=1" --device --rotate landscape --label crowd300-phone
```

- Headless numbers are good for CPU time only. Frame pacing and GPU time must come from a real device.
- `--device` runs the page in Chrome on an Android phone connected over USB (USB debugging on, `adb` on PATH; `tools/shot/device.mjs` explains the setup). `shot.mjs --device` takes the screenshot there. The tools open their own tab and close it.
- `SHOT_REMOTE=<ssh host>` renders on another machine instead: the dev server and the script stay here, Chrome runs there, and the page travels over SSH. It needs key-based login, Chrome (`SHOT_REMOTE_CHROME`) and a GPU with a Vulkan driver on a Linux host. `tools/shot/remote.mjs` explains the rest. A game's own scripts get the same behaviour from `launchBrowser` in `tools/shot/browser.mjs`.
- **A phone's GPU scales its clock with load**, so GPU milliseconds do not shrink in proportion to the work removed. On devices where the clock is readable the reading includes `gpuClock` and `gpuAtTopMs` (time scaled to the top frequency). Compare `gpuAtTopMs`, not `gpuMs`, between two variants.
- `RendererOptions.passTiming` (gallery: `passes=1`) splits GPU time per pass into `stats.gpuPassMs`. A pass's time is measured from the end of the previous pass, because tile-based GPUs write the begin timestamps early; work that finishes a pass (an MSAA resolve) is charged to the next one.
- `--profile` records a CPU profile while sampling and reports, for the late frames only, which functions the main thread spent its time in and how busy it was inside each one (`longFrames` in the reading; the `.cpuprofile` is saved next to it). Use it when `cpuMs` is small but the frame interval has spikes: a late frame whose `busyMs` is far below its length was not spent in JavaScript (a GPU frame that missed vsync, or the browser waiting on the GPU process). `--eval` can wrap `GPUDevice.prototype` methods to log resource creation with timestamps and `--after` can return the log, to line events up with `longFrames.spans`.
- Phones heat up. `--cool <°C>` waits for the battery to cool before sampling; the reading records battery temperature and the system thermal status before and after.
- The gallery pages share URL switches for this (`samples=1`, `compact=1`, `ratio=`, `compress=1`, `passes=1`; see `rendererOptions` in `apps/gallery/src/main.ts`).

## What a game page must provide

- `window.__ready = true` once the first frames are drawn.
- `window.__error = '<reason>'` on failure. Pass `onError` to `Renderer.create` and route it there.
- `window.__game.tick` and `window.__game.step(n)` if storyboards are wanted.
- `window.__stats` (a function returning `renderer.stats`) is what `perf.mjs` reads every frame. `Renderer.create` sets it for the first renderer on a page that has not set its own, so a game gets it for free.
- Freeze parameters of its own (a seed, a tick to stop at) so screenshots of gameplay are repeatable.

## Phones and tablets: the quality profile

A renderer created with defaults (4x MSAA, full rgba16float targets, pixel ratio up to 2, 2048 shadows with 3x3 taps) is too heavy for a phone GPU, whatever the scene. `packages/engine/src/quality.ts` picks a profile per device and applies it; `governor.ts` adds dynamic resolution.

The one-line way is to let the renderer run it:

```ts
const r = await Renderer.create(gpu, { quality: 'auto', qualityParams: new URLSearchParams(location.search), onError });
```

`r.quality` then reports the level, how it was chosen and the current scene ratio. Measured on a Pixel 9a (Mali, landscape, GPU ms at the top clock) with nothing else changed in the games: a 100-enemy crowd 20.5 → 8.8 (44 → 59 fps), a 600-unit battle 14.6 → 7.5 (48 → 59 fps), a 2,600-triangle PBR scene with ambient occlusion 11.8 → 3.2.

A game that wants to own the timing (its own settings screen, its own render scale) uses the controller directly:

```ts
import { createQuality } from '@dream/engine';
const q = createQuality(window, new URLSearchParams(location.search));   // detect device + pick low | mid | high
const r = await Renderer.create(gpu, { ...q.options, onError });          // samples / compactHdr: creation time only
q.frame(r, canvas.clientWidth, canvas.clientHeight, frameMs);             // every frame, before r.render
q.rendered(r);                                                            // every frame, after r.render (GPU time for the governor)
```

- Desktop picks `high`, which is inert: `q.options` is `{}` and `q.frame` never writes to the renderer, so the pixels are the same as without it. Phones get `low`, tablets `mid` (coarse pointer; short side under 600 CSS px = phone).
- A profile only lowers what the game set (pixel ratio, shadow size and taps, bloom, AO, SSR, volumetric) and restores it when the level goes back up. The vignette is left alone at every level: it costs next to nothing and some games use it as the edge of what the player can see. A game can change individual numbers of a level with `qualityProfiles` (e.g. `{ low: { scenePixelBudget: 0.9e6 } }`). Values the game changes later are picked up as its new intent. The outline stays the game's unless a profile override sets it (`createQuality(w, params, { profiles: { low: { outline: 'none' } } })`).
- URL overrides passed through `params`: `q=low|mid|high|auto`, `sr=<ratio>`, `rt=compact|full`, `dr=0`. The gallery's `crowd` and `pbr` pages take the same (`q` absent = off) and print the profile and scene ratio in their status line.
- Phone numbers must be measured on a phone with `tools/shot/perf.mjs --device`. Headless runs on a desktop say nothing about phone GPU time.

## Temporal anti-aliasing

`renderer.taa` (`packages/engine/src/taa.ts`) blends the last frames, moved to where things are now. MSAA only smooths triangle edges; this also covers specular sparkle, normal maps, cut-outs, and distant tiles and railings thinner than a pixel, in motion. Off by default (nothing is allocated, same pixels). Switch it at run time or with `Renderer.create(gpu, { taa: { enabled: true, upscale: 1.4 } })`.

- FXAA is skipped while it is on. MSAA still works with it but is usually not worth paying for twice.
- `upscale` (1–2) keeps the 3D at its own resolution and accumulates a larger picture. On phones this is the point of it: lower the scene pixels a little and set 1.3–1.5. A quality profile can do it: `profiles: { low: { taa: 1.4 } }`; the URL switch is `taa=<upscale>|0`.
- `mipBias` sharpens textures. Keep it at −0.3 or above on phones: a layered ground at −1 took the main pass on a Pixel 9a from 12 to 21 ms.
- Only things that moved are drawn again for motion vectors, so static instances cost nothing extra. Move static instances through their setters, or the pass cannot know. Wind sway, hair strands, water and ground marks have no vectors of their own; neighbourhood clamping keeps them clean.
- Sprites, ribbons, particles, float text and UI are drawn after the resolve: they do not smear and do not jitter.
- Call `r.resetTaa()` after a camera cut or a scene change.
- Judge it in motion against a supersampled reference, not from one still. Gallery pages take `taa=<upscale>`.

## 2D and 2.5D games: image sprites

`renderer.sprites` (`packages/engine/src/sprites.ts`) draws RGBA images inside the scene: board tiles, cards, character art.

- Fill the atlas by key: `sprites.image(key, bitmap)` for a loaded image, `sprites.paint(key, w, h, draw)` to paint one with a 2D canvas. The same key again replaces the content. `release(key)` frees the slot. The atlas grows 1024 → 2048 → 4096; an image that still does not fit returns `null`, is counted in `sprites.rejected` and logged once.
- Draw with layers: `const layer = sprites.layer(order, { space })`, then every frame `layer.begin()` and `layer.put(image, { x, y, w, h, anchorX, anchorY, angle, flipX, opacity, tint, flash, add, uv })`. Layers draw by `order`, instances in the order put. `space: 'plane'` (default) lays quads in a world plane, by default the ground seen from above: plane (x, y) = world (x, 0, −y), +x right and +y up on screen. `space: 'billboard'` faces the camera around a world anchor and is hidden behind nearer scene geometry.
- `camera.fit2d(x, y, viewHeight)` points the camera straight down so that `viewHeight` world units fill the canvas height; with `viewHeight` = the canvas height in CSS pixels, one world unit is one CSS pixel. `camera.screenTo2d` and `camera.toScreen2d` convert between pixels and plane coordinates.
- Sprites draw in the composite pass, under ribbons, beams and particles and under the final-pass overlays (float text, labels, UI). Bright sprites (`tint` above 1, `add: 1`) reach the bloom. A frame without sprites renders the same pixels as before.
- The default post-processing is tuned for ink-wash 3D scenes and will change an image's colours. For art that must come out as authored, set `outline.mode = 'none'`, `post.tonemap = 'soft'`, `post.palette = 0`, `post.paper = 0`, `post.contrast = 1`, `post.saturation = 1`, `post.vignette = 0`, `fog.opacity = 0`, and `renderer.background` for the clear colour. Values up to 0.75 (linear) then pass through unchanged.
- Gallery: `?page=sprites` (`t=` freezes, `n=` adds that many moving sprites for timing).

## Realistic effects and lighting

All of these are off or empty by default; a frame that uses none of them renders the same pixels as before. Gallery: `?page=fxlab&fx=<name>&t=<seconds>` (`apps/gallery/src/pages/fxlab.ts` is also the usage sample for each).

- Lit particles: `particles.emit / burst` take `lit` (0–1: main light, point lights, ambient), `bump`, `soft` (metres of depth fade), `colorMid` + `midAt`, `coreGlow`, `coreLife`, `ease`. Set `particles.sorted = true` when lit smoke overlaps.
- `renderer.decals.add({ position, size, normal, sprite | pattern, color, core, wet, life, … })`: box-projected marks (blood, scorch, cracks, frost) that follow slopes, steps and walls. Skinned instances are not marked; give moving static instances (held weapons) `decals: false`.
- `renderer.fxMeshes.add({ mesh, position, scale, color, fresnel, tile, scroll, erode, life, … })`: hemisphere, sphere, cylinder, cone, helix, crescent, ring. No `life` = persistent until `remove()` / `fadeOut(s)`.
- `renderer.debris.burst({ mesh: 'stone' | 'wood' | 'metal' | 'bone' | Mesh | Mesh[], position, count, … })`: bouncing chunks that settle and sink. Ground height comes from `debris.ground = (x, z) => y`, else the `setTerrain` grid, else 0.
- `instance.dissolveColor` / `instance.flashColor`: per-instance colours, `null` = the global ones in `toon`. Strand hair still flashes in the global colour.
- `renderer.lights.shadows.count = 1..4`: the nearest, brightest point lights cast shadows. Per light: `shadow: false` opts out, `shadowNear` ignores blockers closer than that (the bowl a fire sits in).
- `beams.bolt(from, to, { color, width, life? })` draws branching lightning, `beam.path([x, y, z, …])` any polyline. `distort.add({ …, noise: 5, life: Infinity })` is heat haze and returns a handle.

## Outdoors, sound and movement (optional)

Three packages a game can take one by one. Nothing in the engine depends on them; the header of each file has a usage example and says which renderer settings it writes.

```ts
import { MEADOW, PLAIN_TREES, createGrass, createSky, createTrees } from '@dream/nature';
const grass = createGrass(r, { kinds: MEADOW, height, at: (x, z) => ({ kind: 0, dense: 0.8 }) });   // kind -1 = nothing grows here
const trees = await createTrees(r, spots, PLAIN_TREES);                                             // spots: { x, y, z, k, kind }
const sky = createSky(r, { ground: height });
sky.hour = 17.5; sky.weather = 'rain'; sky.apply();                                                 // after changing them
grass.update(eye); trees.update(eye); sky.update(dt, eye, forward);                                 // every frame

import { createAmbience, footstep, sfx } from '@dream/sound';
import { Lightness, createCollider } from '@dream/traverse';
const world = createCollider({ solids: [{ x0: -1, z0: -5, x1: 1, z1: 5, h: 3, walk: true }], ground: height });
const me = new Lightness(world, { wall: false, glide: false, moves: { jumps: [6.4] } });            // plain run and jump; leave the options out for the full set
```

- **Nature** runs with no assets: tuft textures are painted and trees are built from cards. For better trees give a species a `model` (near) and a `bake` (a strip of orthographic views of the same model, used far away), so the two match when they swap. `createSky` writes `light`, `fog`, `weather`, `bloom`, the environment map and `post.exposure / stars / volumetric / sky`; it leaves colour grading alone (do it in `onApply`). Its exposure assumes `post.tonemap = 'agx'`. `daylight()` is the pure function behind it.
- **Baking the sky takes tens of milliseconds**, more with a larger `envSize`. It happens when the weather changes or the clock passes a ten-minute mark, and drops to a small map while the clock is running.
- **Rain leaves puddles on every flat static surface**, meadows included. That is `r.weather` in the engine, not this package.
- **Sound** needs a key press or a click before the browser lets it play. `mixOf(env)` returns the loudness of each ambient sound for a place and time and can be tested in Node.
- **Traverse** is a character on axis-aligned boxes plus curved surfaces, not a physics engine: no mass, no moving bodies, no rotated walls (use several small boxes). It has no clock and no randomness, so a server can run the same code.
- Far crowds: `bakeColors` → `mergeMeshes` → `clusterMesh` in `@dream/procgen` turn a dressed, skinned character into one coarse mesh that still animates. `colorSampler` in `@dream/engine` reads the texture for the first step.
- Gallery: `?page=nature` (`time=`, `weather=`, `fireworks=1`, `t=` freezes).

## Languages

Games are written in one language (Chinese today) and translated without changing the source text. `@dream/i18n` (`packages/i18n`) looks a sentence up by its source string:

```ts
import { pickLanguage, setLanguage, t, language, missing } from '@dream/i18n';
import en from '../../../locales/en.json';

const lang = pickLanguage({ search: location.search, stored: localStorage.getItem('lsp-lang'), preferred: navigator.languages, supported: ['zh', 'en'], fallback: 'en' });
setLanguage(lang, { en });                          // before anything is drawn
window.__i18n = { language, missing };              // lets tools/i18n/probe.mjs read what was not translated
label.text = t('攻击力 +{n}', { n: 3 });            // source language: returned as is; otherwise the table's translation
```

- Call `t()` where the text is shown, never at module load (`const TITLE = t('标题')` at top level freezes the language of that moment). Data tables (items, cards, moves) keep plain source strings; the code that displays them calls `t(item.name)`.
- Variables are `{name}`; do not build the sentence with a template literal, because the assembled string is not in the table. A translation can pick a word by count: `{n|turn|turns}`.
- The language comes from `?lang=`, then the stored choice, then the browser's preferences, then the fallback. The portal passes its own language as `?lang=`.
- Give the player a switch on the title screen or in the settings. Label it with `languageName(<the other language>)` (each language in its own script: "English", "中文"; not translated, and `probe.mjs` does not count these names as untranslated text). On press, store the choice under `lsp-lang` and `location.replace(languageUrl(location.href, chosen))`: the address must change too, because `?lang=` outranks the stored choice and a page opened from the portal carries it. Reloading is the simple way (tables, per-language layout and glyph atlases all start over); put the switch where a reload loses nothing, or save first.
- Mark what is translatable so the tools can see it: a `t('…')` call, or a line `// i18n: strings` in a data file (every source-language string in it is translatable). Text for developers needs no translation: anything inside `new Error(…)`, `console.*`, `assert*` or a call listed in `"i18n": { "devCalls": […] }` of the host `package.json`; a line ending in `// i18n-ignore`; a whole file with `// i18n: dev`.
- Run from the host root:

```sh
node engine/tools/i18n/extract.mjs        # collect source strings into locales/<lang>.json (keeps existing translations)
node engine/tools/i18n/check.mjs          # unhandled source-language strings, untranslated entries, lost {variables}; exit 1 if any
node engine/tools/i18n/probe.mjs --lang en --path "/?seed=7&at=30"   # open the page in that language and list source-language text that still reached the screen
```

- `check.mjs` is static and cannot see a sentence assembled at run time or a `t(variable)` that was never wrapped; `probe.mjs` catches those on the page: it records text drawn to 2D canvases (all engine text goes through one), text in the DOM, and the page's `missing()` list. A language is done when both pass on every screen the game has, and the source-language build still renders the same pixels.
- Translated text has a different length. Look at the screenshots `probe.mjs` saves; a table that passes the checks can still overflow a button.
- Game-specific strings that live outside the code (content YAML) are exported by the game into a JSON array and listed under `"i18n": { "extra": […] }`.

## Input: one action table for keys, gamepad and touch (optional)

`@dream/input` (`packages/input`) is for games with movement and interactions. Nothing else depends on it; a game that needs only a tap or a drag should not use it. The parts also work alone: `PadReader` (dead zones, edges, d-pad repeat), `PadPointer` (gamepad cursor over any list of rectangles), `TouchPad` (touch layout and gestures without the DOM).

```ts
import { aimed, button, createInput, prompt, stick } from '@dream/input';
import { attachDom } from '@dream/input/dom';
import { attachTouch } from '@dream/input/domtouch';

const input = createInput({
  move:     stick({ keys: 'wasd', pad: 'left', in: ['play'] }),
  fire:     aimed({ keys: ['Mouse0'], pad: ['RT'], padAim: 'right', touch: 'primary', in: ['play'] }),
  dodge:    button({ keys: ['Space'], pad: ['B'], touch: 'ring', label: '翻滚', in: ['play'] }),
  interact: prompt({ keys: ['KeyE'], pad: ['X'], in: ['play'] }),
  close:    button({ keys: ['Escape'], fixed: true }),
}, { contexts: ['play', 'menu'] });
const dom = attachDom(input, canvas), touch = attachTouch(input, hudRoot, { icon, cooldown });

dom.poll(frameDt);                                   // once per rendered frame, before the ticks
input.use(menuOpen ? 'menu' : 'play');
const f = input.tick(dt);                            // once per logic tick: f.move.x, f.fire.released, f.fire.aim
input.prompt('interact', nearDeer ? '切肉' : null);   // the label is the prompt; null hides it
touch.update();
```

- `f.fire.aim` is `point` (mouse, canvas pixels), `dir` (right stick or a drag on the touch button) or `auto` (nothing given: the game picks the target; the engine knows no rules). `f.move.y` is up-positive. On a tilted camera, turn a screen direction into a ground direction in the game.
- A press lasts at least one tick, and its release is reported in a later tick. Losing focus or leaving a context reports `cancelled`, never `released`: do not fire on `cancelled`.
- The device follows the last thing the player touched. Take key captions from `input.glyph(id)` / `input.hints()`, never from string literals; on touch the text is empty because the button itself carries the label.
- Put the touch layer under the game's own HUD in z-order. It takes fingers only on its controls. Keep the lower left (stick) and lower right (buttons) of the HUD free when `input.device === 'touch'`.
- Menus made of DOM: `attachPadMenu` (`@dream/input/dommenu`) gives the gamepad a cursor over the existing buttons. Menus drawn with `@dream/ui`: `attachPadMenuUi` from the same file (d-pad jumps between nodes with an `id` and `onTap`).
- Rebinding: `attachBindings` / `restoreBindings` (`@dream/input/dombind`) is a ready settings panel (keys, gamepad, left-handed layout, button size) stored in `localStorage`. Conflicts swap; `fixed` actions keep their keys.
- One-thumb portrait games: `TouchPad.resize({ stick: 'anywhere' })`.
- Test with real events, not by calling the game: a fake `navigator.getGamepads` and CDP `Input.dispatchTouchEvent` (`touchEnd` carries the finger that lifted while others stay down).
- Limits: no vibration on iOS Safari; a gamepad is invisible to the page until a button is pressed.

## Build version

Every game build carries one version string, so a playtester can say exactly which build they played.

- The round lives in the game repo's root `package.json` as `"round": "m2"` (letters, digits and dots; no hyphen). `BUILD_ROUND` in the environment overrides it. Bump it when a new playtest round starts; nothing else needs editing.
- The id is `<round>-<short hash>`, plus `-dirty` when the working tree had uncommitted changes. The label people see is `<round> · <short hash>` (`*` when dirty); the dev server shows `dev · <round>`.
- Add `buildInfo()` from `@dream/buildinfo` to the game's Vite plugins. It defines the compile-time constant `__BUILD__` (a `BuildInfo` object), writes `build.json` into the build output, and serves `/build.json` in dev.
- Call `mountBuildBadge(__BUILD__, { corner })` from `@dream/buildinfo/badge` once at startup. It sets `window.__BUILD__` and shows a small corner badge that copies the id when clicked. The badge is a DOM node outside the game's own UI layout; pick a corner the HUD does not use. On touch screens (coarse pointer) it is smaller and display-only by default, so where a phone layout leaves no free corner it never takes a tap meant for a game control (`touch: 'button'` makes it clickable there too). With `?bare=1` in the URL it is not shown, so screenshot comparisons stay clean.
- A game that already prints a version somewhere (title, pause screen) reads it from `__BUILD__`, so every place shows the same string.
- Do not deploy a build without a valid `build.json`, and do not deploy a dirty build unless you mean to.

## Finding the host repo

When the engine is mounted as `engine/` in a game, scripts must resolve the game's root, not the engine's: walk up to the outermost directory that contains `pnpm-workspace.yaml` (`tools/shot/root.mjs`, `tools/assets/src/root.ts`). Never count "three levels up". `.cache/`, `apps/` and `tools/shot/out/` belong to the host.

## Working with assets

Run from the host repo root:

```sh
pnpm --filter @dream/assets-tool exec tsx src/cli.ts <command>
```

- `convert`, `prop`, `char-import`, `char-rig`, `char-lod`, `chars`, `portraits`, `motion-import` produce data; `verify`, `inspect --json`, `render`, `strip` let you check it. Details are in `tools/assets/README.md`.
- Per-game paths and names come from `dream.assets.json` at the host root. Unknown or missing keys are errors.
- Generated props, weapons and buildings go through `prop`, not `convert`: it reduces them to a triangle budget (`--triangles`), sizes and pads their textures and reorders triangles for the GPU. Generated meshes put all their shape into geometry (6k–30k triangles for a prop); budgets and the phone measurements behind them are in `tools/assets/README.md` under "静态道具". `writeModel` (`tools/assets/src/paths.ts`) reorders triangles and vertices of every `.wxm` it writes (`reorder.ts`): same triangles, but on a Mali phone a scene of unordered generated meshes cost 30 % more GPU time, and a crowd of unordered 12k-triangle characters four times more. `inspect` prints each mesh's vertex transform ratio (ordered meshes are below 1.3, decimator output is above 3), `verify` reminds you about unordered meshes, and `reorder <a.wxm ...>` fixes a file that was written some other way.
- Textures can ship as KTX2 instead of WebP: `--ktx2` on `convert` / `prop` / `char-rig`, `"ktx2": true` in a character's `meta.json`, or `ktx2 <a.wxm ...>` for existing files. The engine transcodes them on the device to ASTC (phones) or BC7 (desktop) in milliseconds, so nothing is decoded and re-compressed after download. On a Pixel 9a one scene's texture uploads went from 214.8 MB (WebP, uncompressed) or 73.5 MB (compressed on the device, 7.2 s to first frame) to 51.9 MB with 3.7 s to first frame; the model files grow by about a third (14.6 → 19.8 MB; textures alone by 60 %). Pick the block size by art style: 6x6 (default) for photographic PBR textures seen up close, `{ "block": 8 }` for flat-colour toon characters seen from a top-down camera, whose WebP files are so small that 6x6 would triple them. A game-wide default goes in `dream.assets.json` (`"ktx2": { "block": 8 }`). A game that reads a model texture's pixels itself (`createImageBitmap`) cannot read KTX2: leave that texture as WebP or move the edit into the asset pipeline. Details and numbers are in `tools/assets/README.md` under "贴图压成 KTX2".
- Normal maps: red points towards +u, green towards +v (down the image). PBR materials use them; a toon material uses one too when it is given `normalTexture` (off otherwise: no change for existing materials). A model material with only a normal texture is uploaded as toon; `ormTexture`, `roughness` or `metallic` make it PBR. Toon characters opt in with `normalMap: true` in `meta.json`; tune with `material.setNormalStrength` (about 0.5 keeps cel bands from breaking up on cloth).
- After generating or re-rigging a character, open its contact sheet (`<id>.png`, `<id>.lods.png`) before using it. Broken generations are visible there and nowhere earlier.
- Conventions: right-handed, Y up, metres, characters face +Z with feet at y = 0. A sword's grip is at the origin with the blade along +Y; a gun's barrel points along +X.

## Ragdolls

`packages/anim/src/ragdoll.ts` lets a humanoid skeleton fall by itself: 17 points with fixed bone lengths, joint limits, ground and prism obstacles. It is not a rigid-body engine; bodies do not collide with each other. Deterministic, no GPU or DOM.

```ts
const def = humanoidRagdoll(skeleton);                 // once per skeleton; null when it is not a humanoid
const doll = createRagdoll(def);
startRagdoll(doll, world, previousWorld, dt);          // takes over the animation's own speed
pushRagdoll(doll, [vx, vy, vz], [wx, wy, wz]);
stepRagdoll(doll, dt, { height: (x, z) => y, solids }); // every frame until doll.resting
ragdollPose(doll, world);                              // joint matrices back, in world space
```

`doll.impact` is the speed of the last trunk hit (sound, dust). One body costs about 0.13 ms per frame on a desktop CPU while it moves and nothing once it rests; cap how many move at once on phones.

## Writing motion

A motion can also start from a video (a real performance, or a clip from a video generation model used as a motion template): ComfyUI's SAM 3D Body nodes estimate the pose per frame and export a GLB, and `motion-import <that.glb> <out.json|out.wxm> --render <character>` retargets it like the text-to-motion sources, levelling a tilted camera and pinning the feet back to the ground by default. The steps, what makes a video usable and the known limits are in `tools/assets/README.md` under "从视频里采动作". To watch a clip in the real renderer: `?page=model&src=<character.wxm>&clip=<out.wxm>&weapon=<weapon.wxm>` in the gallery.

Otherwise motions are code, not files. Use `ClipBuilder` from `packages/anim/src/author.ts`: `key(time, pose, options)`, `marker(name, time)`, `build()`. Vectors are right / up / forward in the character's frame, angles in degrees. Check arm reach and joint limits with `packages/anim/src/anatomy.ts`. Preview with the asset tool's `strip` command or a gallery page, and look at the result.
