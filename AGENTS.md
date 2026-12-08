# AGENTS.md

For AI coding agents working in this repository, or in a game that mounts it as `engine/`.

## What this is

A toolbox for stylized 3D web games on WebGPU: renderer, skeletal animation, GPU-drawn UI, procedural geometry, a screenshot tool and an asset pipeline. It is not a framework. There is no editor, no scene format, no rule kernel, no physics, no audio, no input layer and no build step. Games bring those.

```
packages/format    data formats and the .wxm container           no renderer dependency
packages/engine    WebGPU renderer                               knows no game rules
packages/anim      skeleton, clips, IK, pose language, feedback   no DOM, no GPU
packages/ui        UI tree, layout, hit-testing, gestures         no DOM, no GPU
packages/procgen   procedural geometry, mannequin, validation     outputs format data only
tools/shot         headless screenshots and storyboards
tools/assets       GLB → .wxm, re-rigging, LODs, portraits, contact sheets (Node only)
apps/gallery       test pages: pbr, crowd, feedback, model, texcodec, ui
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

## What a game page must provide

- `window.__ready = true` once the first frames are drawn.
- `window.__error = '<reason>'` on failure. Pass `onError` to `Renderer.create` and route it there.
- `window.__game.tick` and `window.__game.step(n)` if storyboards are wanted.
- Freeze parameters of its own (a seed, a tick to stop at) so screenshots of gameplay are repeatable.

## Finding the host repo

When the engine is mounted as `engine/` in a game, scripts must resolve the game's root, not the engine's: walk up to the outermost directory that contains `pnpm-workspace.yaml` (`tools/shot/root.mjs`, `tools/assets/src/root.ts`). Never count "three levels up". `.cache/`, `apps/` and `tools/shot/out/` belong to the host.

## Working with assets

Run from the host repo root:

```sh
pnpm --filter @dream/assets-tool exec tsx src/cli.ts <command>
```

- `convert`, `char-import`, `char-rig`, `char-lod`, `chars`, `portraits`, `motion-import` produce data; `verify`, `inspect --json`, `render`, `strip` let you check it. Details are in `tools/assets/README.md`.
- Per-game paths and names come from `dream.assets.json` at the host root. Unknown or missing keys are errors.
- After generating or re-rigging a character, open its contact sheet (`<id>.png`, `<id>.lods.png`) before using it. Broken generations are visible there and nowhere earlier.
- Conventions: right-handed, Y up, metres, characters face +Z with feet at y = 0. A sword's grip is at the origin with the blade along +Y; a gun's barrel points along +X.

## Writing motion

Motions are code, not files. Use `ClipBuilder` from `packages/anim/src/author.ts`: `key(time, pose, options)`, `marker(name, time)`, `build()`. Vectors are right / up / forward in the character's frame, angles in degrees. Check arm reach and joint limits with `packages/anim/src/anatomy.ts`. Preview with the asset tool's `strip` command or a gallery page, and look at the result.
