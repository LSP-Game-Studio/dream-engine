// 资产管线的命令行：通用的命令都在这里；游戏自己的命令（只认得一个游戏的素材的）由游戏的 tools/assets 登记进来，
// 再调 runCli（见 README 的"游戏自己的命令"）。入口是 src/cli.ts（只有通用命令）或游戏的 tools/assets/src/cli.ts。
// 相对路径按宿主仓库的根解析（paths.ts 的 repoRoot）。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { decodeModel, type AssetSource } from '@dream/format';
import { convertDocument } from './convert';
import { genHelp, runGen } from './gen';
import { formatSummary, summarize } from './inspect';
import { KIMODO_HELP, MOTION_HELP, runKimodoGen, runMotionImport } from './motion/run';
import { attackMarkers } from './markers';
import { hostKtx2, ktx2For } from './host';
import { formatKtx2Report, ktx2Model, parseKtx2 } from './ktx2';
import type { Ktx2Options } from './ktx2';
import { cacheDir, ensureDir, repoRoot, shotDir, writeModel } from './paths';
import { formatPropReport, processProp } from './prop';
import { transformRatio } from './reorder';
import { describeProp, importCharacter, parseAttachments, runCharRig } from './rig/char-rig';
import { parseCloth } from './rig/cloth';
import { prepare, renderSheet, type ViewSpec } from './render';
import { writeCharacterSheet, writeStaticSheet } from './sheets';
import { roundTripProblems, validateModel } from './verify';

/** 引擎自己的入口（src/cli.ts）的用法 */
export const DEFAULT_USAGE = 'pnpm --filter @dream/assets-tool exec tsx src/cli.ts';

function helpText(usage: string, extra: readonly ExtraCommand[]): string {
  return `资产管线（@dream/assets-tool）

用法: ${usage} <命令> [参数]
（相对路径按宿主仓库的根解析；按游戏定的路径和标记读宿主仓库根上的 dream.assets.json）

命令:
  inspect <a.wxm> [b.wxm ...] [--json]
      打印 .wxm 摘要：三角形、关节、片段时长与标记、贴图尺寸、包围盒。
  verify [a.wxm ...]
      结构自检 + encode/decode 往返。不给路径时检查 .cache/placeholder/** 、.cache/generated 和 .cache/generated/chars 下所有 .wxm。
  render <a.wxm> [--out <png>]
      用内置软件光栅化器出一张自检接触表（缺省写到 tools/shot/out/assets/）。
  strip <a.wxm> --clip <片段名> [--frames 12] [--from <秒>] [--to <秒>] [--yaw 30] [--pitch 35] [--out <png>]
      一个片段的分镜：从 from 到 to（缺省整个片段）等间隔取 frames 格，每格标上时刻和落在这一格里的标记。
      给占位角色绑动作时用：看原包的 Attack1 / Attack2 / Attack3 各是什么招、起手在第几秒。
  convert <in.glb> <out.wxm> [--name <名字>] [--source procedural|generated|placeholder|licensed] [--pbr] [--weld-normals] [--no-outline]
          [--max-texture 1024] [--png] [--no-markers] [--no-reorder] [--normal-map] [--no-normal-map] [--ktx2] [--ktx2-block 6]
      任意 GLB → .wxm（骨架折叠、权重归一到 4、贴图重编码、描边法线、片段标记；三角形和顶点按缓存重排，--no-reorder 不排）。
      --ktx2 把贴图压成 KTX2（同下面的 ktx2 命令）。
  reorder <a.wxm> [b.wxm ...]
      已有的 .wxm 就地重排三角形和顶点（画面不变，显卡省时间；写法和量过的数见 src/reorder.ts）。
      convert、prop、char-rig、char-lod 写文件时已经排过；这条给别处来的、游戏自己的命令写出来的文件用。
  ktx2 <a.wxm> [b.wxm ...] [--ktx2-block 4|6|8]
      已有的 .wxm 就地把贴图压成 KTX2（Basis Universal；写法和量过的数见 src/ktx2.ts）：设备上毫秒级转成显卡的块格式
      （手机 ASTC、桌面 BC7），不用下载以后现压，显存是不压的九分之一（4 × 4 的块是四分之一）；贴图的下载体积比 webp 大六成上下。
      块宽缺省 6（尺寸取成 12 的倍数：1024 → 1020）；最长边不超过 256 的小贴图不压；已经是 KTX2 的原样留着。
      编码慢（1024 的一张约十秒），编过的记在 .cache/ktx2/ 里。convert、prop、char-rig 加 --ktx2 是同一件事；
      角色也可以在 meta.json 里写 "ktx2": true（或 { "block": 4 }）。整个游戏都压：宿主配置（dream.assets.json）写 "ktx2": true，
      char-rig、chars、prop 就缺省压；单个角色的 meta.json 写 "ktx2": false、命令行加 --no-ktx2 不压。
  prop <in.glb> <out.wxm> [--triangles <目标面数>] [--max-texture 1024] [--orm-max-texture <缺省是底色的一半>] [--normal-max-texture <缺省是底色的一半>] [--pad 8]
       [--pbr] [--keep-normals] [--no-normal-map] [--no-reorder] [--no-flatten] [--name <名字>] [--source ...] [--no-outline] [--sheet <png>] [--no-render]
       [--ktx2] [--ktx2-block 6]
      静态道具（场景摆件、兵器、建筑：不带骨架的生成模型）→ .wxm，按预算收拾（写法见 src/prop.ts）：
      减面到 --triangles（UV 不动、贴图不用重烘；包围盒缩了自动加面重减），着色法线按位置焊起来重算（--keep-normals 留原样）；
      --pbr 时生成器烘的法线贴图留着（减掉的细节靠它补；--no-normal-map 不要）；卡通画法的道具用 --normal-map（不按物理参数画，只留法线贴图）；
      贴图按用处定尺寸，底色做岛外扩边，近似常数的遮蔽粗糙金属贴图换成材质上的两个数（--no-flatten 不换）；三角形和顶点按缓存重排。
      --ktx2 最后把贴图压成 KTX2（同 ktx2 命令；接触表画的是压过的贴图）。
      打印前后的三角形数、顶点数、贴图尺寸；另出一张接触表（缺省 <out>.png，--no-render 不出）——看过再说它好了。
  char-rig <in.glb> <out.wxm> [--meta <meta.json>] [--no-meta] [--height 1.75] [--name <名字>] [--max-texture 1024]
           [--triangles <目标面数>] [--sheet <png>] [--no-render] [--no-lod] [--clips 槽=片段,槽=片段] [--ktx2] [--ktx2-block 6]
      生成的角色（Mixamo 骨架，本机 ComfyUI 的绑骨产出）→ 标准骨架：缩放到身高、按关节名换算权重；
      写 <out>.wxm 和 <out>.rig.json，模型配 clips: code 用；缺省另出一张带代码片段的接触表（<out>.png）。
      meta.json 缺省读 GLB 同目录的那份（--no-meta 不读）：id、height 当 --name、--height 的缺省，
      attachments 里的道具（宿主配置 propsDir 下的 <prop>.wxm，由游戏的 procgen 烘）在重绑之后烘进网格（写法见 src/rig/char-rig.ts）；
      cloth（写法见 src/rig/cloth.ts）：{ "skirt": true } 把长袍的下摆挂到四条下摆弹簧链上，"strayArms": "fix" 改绑胳膊上的离群顶点；
      triangles（或 --triangles）是身体的目标面数：先减面再重绑（头和手多留面），道具不减。
      --clips 换接触表的片段，例如 Attack1=staff_combo_1,Fight=idle_staff（槽：Idle Run Fight Attack1 Death）。
      接着出细节层级（同 char-lod，--no-lod 不出）。
  char-lod <base.wxm> [--meta <meta.json>] [--no-render] [--sheet <png>]
      重绑好的角色 → <base>.lod1.wxm、<base>.lod2.wxm（同一副骨架和 UV、不带贴图，运行时借 LOD0 的材质），
      另出一张对照接触表 <base>.lods.png（每级一行：正面、待机、出手、战斗镜头下的实际大小）——看过再说它好了。
      预算读 meta.json 的 lod（缺省 <charactersDir>/<id>/meta.json）：[{ "triangles": 3300 }, { "triangles": 1050, "thicken": 1.4 }]，
      不写按 LOD0 的 28 % 和 9 %。身体和每件道具分开减，道具按身体比例的 2.5 倍留面、包围盒缩了就加面重减（写法见 src/lod.ts）。
  char-delight <in.wxm> <out.wxm> [--radius 24] [--strength 0.6]
      贴图空间的去光照（对照用，游戏用的是表现数据 shading 节的材质修正）：估计底色里烘进去的低频明暗、除掉一部分（写法见 src/delight.ts）。
  chars [--only id,id] [--lod-only] [--no-render]
      全部角色一条命令重出：<charactersDir>/<id>/ 逐个 char-rig + char-lod 到 .cache/generated/chars/；
      .cache/generated/chars/ 里没有源的候选造型只出 LOD。道具要先烘（宿主配置的 propsBake）。
      最后出全部头像（同 portraits；--no-render 时不出接触表）。
  portraits [--no-render]
      头像：每个角色的立绘（<charactersDir>/<id>/concept.jpg）截出大头照、去浅灰底、裁圆 →
      .cache/generated/portraits/portraits.png（128 和 64 两种格子）+ portraits.json（格子位置、出处、截取框）；
      接触表 tools/shot/out/assets/portraits.png——看过再说它好了。头的位置自动找，
      meta.json 写 "portrait": { "x": 0, "y": 0, "size": 200 }（立绘像素，方形截取框的左上角和边长）盖过它（写法见 src/portrait.ts）。
  char-import <rigged.glb> <id> [--height 1.75] [--concept <png>] [--meta <json 文件>] [--pbr] [--normal-map] [--max-texture 1024]
      把 ComfyUI 绑好骨的角色瘦身（只留 1024 的底色贴图）放进 <charactersDir>/<id>/：model.glb、concept.jpg、meta.json。
${MOTION_HELP}
${KIMODO_HELP}
  gen <sd|tripo|help> ...
      AI 生成（Stable Diffusion / Tripo）。目前只是占位：说明密钥怎么读，不发任何网络请求。
${extra.length ? `\n游戏自己的命令:\n${extra.map((c) => c.help.replace(/\n+$/, '')).join('\n')}\n` : ''}`;
}

export interface Args {
  positional: string[];
  flags: Map<string, string>;
}

export function parseArgs(argv: readonly string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags.set(a.slice(2), 'true');
      else {
        flags.set(a.slice(2), next);
        i++;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

/**
 * 压不压 KTX2、怎么压：--no-ktx2 不压；--ktx2 / --ktx2-block 压；都没写用 fallback（角色的 meta.json、宿主配置的缺省，
 * 见 host.ts 的 ktx2For / hostKtx2）。编好的文件记在 .cache/ktx2/
 */
export function ktx2Options(flag: (k: string) => string | undefined, fallback?: Ktx2Options): Ktx2Options | undefined {
  if (flag('no-ktx2') === 'true') return undefined;
  const block = flag('ktx2-block');
  const o = flag('ktx2') === 'true' || block !== undefined ? parseKtx2(block !== undefined ? { block: Number(block) } : true, '--ktx2-block') : fallback;
  return o === undefined ? undefined : { ...o, cacheDir: join(cacheDir, 'ktx2') };
}

/** 相对路径按宿主仓库的根解析 */
export const fromRoot = (p: string): string => resolve(repoRoot, p);

/** 交给游戏自己的命令的东西 */
export interface CommandContext {
  args: Args;
  flag(k: string): string | undefined;
  fromRoot(p: string): string;
}

/** 游戏登记进来的命令 */
export interface ExtraCommand {
  name: string;
  /** 帮助里的那几行（两个空格缩进起头，同上面的写法） */
  help: string;
  run(ctx: CommandContext): Promise<void> | void;
}

export interface CliOptions {
  /** 帮助里的用法（缺省 DEFAULT_USAGE） */
  usage?: string;
  /** 游戏自己的命令 */
  commands?: readonly ExtraCommand[];
  /** 命令行参数（缺省 process.argv.slice(2)） */
  argv?: readonly string[];
}

async function main(options: CliOptions): Promise<void> {
  const extra = options.commands ?? [];
  const HELP = helpText(options.usage ?? DEFAULT_USAGE, extra);
  const [command, ...rest] = options.argv ?? process.argv.slice(2);
  const args = parseArgs(rest);
  const flag = (k: string): string | undefined => args.flags.get(k);
  switch (command) {
    case 'inspect': {
      if (args.positional.length === 0) throw new Error('inspect 需要至少一个 .wxm 路径');
      for (const p of args.positional) {
        const file = fromRoot(p);
        const summary = await summarize(decodeModel(new Uint8Array(readFileSync(file))));
        if (flag('json') === 'true') console.log(JSON.stringify(summary, null, 2));
        else console.log(`${formatSummary(summary, statSync(file).size)}\n`);
      }
      break;
    }
    case 'verify': {
      let files = args.positional.map(fromRoot);
      if (files.length === 0) {
        for (const dir of [join(cacheDir, 'placeholder', 'chars'), join(cacheDir, 'placeholder', 'weapons'), join(cacheDir, 'generated'), join(cacheDir, 'generated', 'chars')]) {
          if (existsSync(dir)) files.push(...readdirSync(dir).filter((f) => f.endsWith('.wxm')).map((f) => join(dir, f)));
        }
      }
      if (files.length === 0) throw new Error('没有找到任何 .wxm');
      let failed = 0;
      for (const file of files) {
        const model = decodeModel(new Uint8Array(readFileSync(file)));
        const problems = [...validateModel(model), ...roundTripProblems(model)];
        console.log(`${problems.length ? '不通过' : '通过  '} ${file.replace(repoRoot, '').split('\\').join('/')}`);
        for (const p of problems) console.log(`    ${p}`);
        // 没排过的大网格：不算不通过，提醒一句（writeModel 写的都排过；别处写的文件跑一遍 reorder）
        for (const m of model.meshes) {
          const ratio = transformRatio(m.indices);
          if (m.indices.length / 3 >= 1000 && ratio > 1.6) console.log(`    提醒：${m.name} 的三角形没排过（顶点变换比 ${ratio.toFixed(2)}，排过的在 1.3 以下）：跑一遍 reorder`);
        }
        if (problems.length) failed++;
      }
      console.log(`${files.length} 个文件，${failed} 个有问题`);
      if (failed) process.exitCode = 1;
      break;
    }
    case 'render': {
      const p = args.positional[0];
      if (!p) throw new Error('render 需要一个 .wxm 路径');
      const file = fromRoot(p);
      const model = decodeModel(new Uint8Array(readFileSync(file)));
      const out = flag('out') ? fromRoot(flag('out')!) : join(ensureDir(shotDir), `${basename(file, extname(file))}.png`);
      const s = await summarize(model);
      const footer = `${basename(file)} | ${s.tris} tris | ${s.joints} joints | ${s.clips.length} clips | 高 ${s.height} m`;
      if (model.skeleton) await writeCharacterSheet(out, model, footer);
      else await writeStaticSheet(out, model, footer);
      console.log(out);
      break;
    }
    case 'strip': {
      const p = args.positional[0];
      const clipName = flag('clip');
      if (!p || !clipName) throw new Error('strip 需要一个 .wxm 路径和 --clip <片段名>');
      const file = fromRoot(p);
      const model = decodeModel(new Uint8Array(readFileSync(file)));
      const clip = model.clips.find((c) => c.name === clipName);
      if (!clip) throw new Error(`${basename(file)} 里没有片段 ${clipName}（有：${model.clips.map((c) => c.name).join('、')}）`);
      const frames = Math.max(2, Number(flag('frames') ?? 12));
      const from = Math.max(0, Number(flag('from') ?? 0));
      const to = Math.min(clip.duration, Number(flag('to') ?? clip.duration));
      const yaw = Number(flag('yaw') ?? 30);
      const pitch = Number(flag('pitch') ?? 35);
      const step = (to - from) / (frames - 1);
      const views: ViewSpec[] = [];
      for (let i = 0; i < frames; i++) {
        const t = from + step * i;
        // 落在这一格（到下一格之前）里的标记
        const marks = clip.markers.filter((m) => m.time >= t - 1e-6 && m.time < t + step - 1e-6).map((m) => `${m.name}@${m.time.toFixed(2)}`);
        views.push({ yaw, pitch, clip: clipName, frac: clip.duration > 0 ? t / clip.duration : 0, label: `${t.toFixed(2)}s${marks.length ? ' ' + marks.join(' ') : ''}` });
      }
      const out = flag('out') ? fromRoot(flag('out')!) : join(ensureDir(shotDir), `${basename(file, extname(file))}_${clipName}.png`);
      const columns = Math.min(frames, 6);
      await renderSheet(out, await prepare(model), views, 300, 340, columns, `${basename(file)} | ${clipName} ${clip.duration.toFixed(2)}s | ${clip.markers.map((m) => `${m.name}@${m.time.toFixed(2)}`).join(' ') || '无标记'}`);
      console.log(out);
      break;
    }
    case 'convert': {
      const [src, dst] = args.positional;
      if (!src || !dst) throw new Error('convert 需要输入 GLB 和输出 .wxm 两个路径');
      const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).read(fromRoot(src));
      const { model, report } = await convertDocument(doc, {
        name: flag('name') ?? basename(dst, extname(dst)),
        source: (flag('source') ?? 'generated') as AssetSource,
        texture: { maxSize: Number(flag('max-texture') ?? 1024), format: flag('png') === 'true' ? 'png' : 'webp' },
        ...(flag('no-markers') === 'true' ? {} : { markersOf: (clip, sk) => (/attack/i.test(clip.name) ? attackMarkers(clip, sk) : []) }),
        ...(flag('pbr') === 'true' ? { pbr: true } : {}),
        ...(flag('normal-map') === 'true' ? { normalMap: true } : {}),
        ...(flag('no-outline') === 'true' ? { outline: false } : {}),
      });
      // 生成的模型（图生模型）在贴图接缝处把法线劈开了：--weld-normals 把法线按位置焊起来重算。
      // 法线贴图留着（2026-12 之前会一起丢：那时着色器把法线贴图解反了，看着"一块一块"，以为是配不上焊接的法线）；--no-normal-map 才丢
      if (flag('weld-normals') === 'true') {
        const { computeOutlineNormals } = await import('./outline');
        for (const mesh of model.meshes) mesh.normals = computeOutlineNormals(mesh.positions, mesh.indices, undefined, mesh.normals);
      }
      if (flag('no-normal-map') === 'true') {
        const dropped = new Set<number>();
        for (const m of model.materials) {
          if (m.normalTexture !== undefined) dropped.add(m.normalTexture);
          delete m.normalTexture;
        }
        // 丢掉的贴图从表里拿走，后面的下标往前挪
        if (dropped.size > 0) {
          const map = new Map<number, number>();
          model.textures = model.textures.filter((_, i) => {
            if (dropped.has(i)) return false;
            map.set(i, map.size);
            return true;
          });
          for (const m of model.materials) {
            if (m.texture !== undefined) m.texture = map.get(m.texture)!;
            if (m.ormTexture !== undefined) m.ormTexture = map.get(m.ormTexture)!;
          }
        }
      }
      const packed = ktx2Options(flag);
      const final = packed ? await ktx2Model(model, packed) : null;
      if (final) console.log(formatKtx2Report(final.report));
      const bytes = writeModel(fromRoot(dst), final?.model ?? model, { reorder: flag('no-reorder') !== 'true' });
      for (const w of report.warnings) console.warn(`警告: ${w}`);
      console.log(formatSummary(await summarize(final?.model ?? model), bytes));
      break;
    }
    case 'reorder': {
      if (args.positional.length === 0) throw new Error('reorder 需要至少一个 .wxm');
      const { readModel } = await import('./paths');
      for (const p of args.positional) {
        const file = fromRoot(p);
        const model = readModel(file);
        const before = model.meshes.map((m) => transformRatio(m.indices).toFixed(2)).join(' / ');
        const bytes = writeModel(file, model);
        const out = readModel(file);
        console.log(`${p}：${out.meshes.reduce((s, m) => s + m.indices.length / 3, 0)} 个三角形，顶点变换比 ${before} → ${out.meshes.map((m) => transformRatio(m.indices).toFixed(2)).join(' / ')}，${(bytes / 1024).toFixed(0)} KB`);
      }
      break;
    }
    case 'ktx2': {
      if (args.positional.length === 0) throw new Error('ktx2 需要至少一个 .wxm');
      const { readModel } = await import('./paths');
      const o = ktx2Options((k) => (k === 'no-ktx2' ? undefined : flag(k)), {})!;
      for (const p of args.positional) {
        const file = fromRoot(p);
        const before = readModel(file);
        const r = await ktx2Model(before, o);
        // 只换贴图：三角形的顺序不动（文件里已经排过的不用再排，别处按顶点编号存了数据的也不受影响）
        const bytes = r.report.some((t) => t.to !== null) ? writeModel(file, r.model, { reorder: false }) : statSync(file).size;
        console.log(`${p}（${(bytes / 1024).toFixed(0)} KB）\n${formatKtx2Report(r.report) || '  没有贴图'}`);
      }
      break;
    }
    case 'prop': {
      const [src, dst] = args.positional;
      if (!src || !dst) throw new Error('prop 需要输入 GLB 和输出 .wxm 两个路径');
      const name = flag('name') ?? basename(dst, extname(dst));
      const maxTexture = Number(flag('max-texture') ?? 1024);
      const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).read(fromRoot(src));
      // 先按原尺寸无损转（贴图留到 4096），尺寸、扩边、编码都交给 processProp：贴图只有损压一次
      const { model, report } = await convertDocument(doc, {
        name,
        source: (flag('source') ?? 'generated') as AssetSource,
        texture: { maxSize: 4096, format: 'png' },
        ...(flag('pbr') === 'true' ? { pbr: true } : {}),
        ...(flag('normal-map') === 'true' ? { normalMap: true } : {}),
        ...(flag('no-outline') === 'true' ? { outline: false } : {}),
      });
      for (const w of report.warnings) console.warn(`  告警: ${w}`);
      const triangles = flag('triangles');
      const ormMax = flag('orm-max-texture');
      const r = await processProp(model, {
        ...(triangles !== undefined ? { triangles: Number(triangles) } : {}),
        maxTexture,
        ...(ormMax !== undefined ? { ormMaxTexture: Number(ormMax) } : {}),
        ...(flag('normal-max-texture') !== undefined ? { normalMaxTexture: Number(flag('normal-max-texture')) } : {}),
        ...(flag('no-normal-map') === 'true' ? { normalMap: false } : {}),
        pad: Number(flag('pad') ?? 8),
        weldNormals: flag('keep-normals') !== 'true',
        ...(flag('no-flatten') === 'true' ? { flatten: 0 } : {}),
      });
      const out = fromRoot(dst);
      console.log(formatPropReport(name, r.report));
      const packed = ktx2Options(flag, hostKtx2());
      if (packed) {
        const k = await ktx2Model(r.model, packed);
        r.model = k.model;
        console.log(formatKtx2Report(k.report));
      }
      const bytes = writeModel(out, r.model, { reorder: flag('no-reorder') !== 'true' });
      console.log(`  ${out}（${(bytes / 1024).toFixed(1)} KB）`);
      if (flag('no-render') !== 'true') {
        const sheet = flag('sheet') ? fromRoot(flag('sheet')!) : out.replace(/\.wxm$/, '.png');
        await writeStaticSheet(sheet, r.model, `${name} | ${r.report.triangles} 个三角形 ${r.report.vertices} 个顶点 | 贴图 ${r.report.textures.map((t) => (t.flattened ? `${t.role} 无` : `${t.role} ${t.to[0]}`)).join('、') || '无'}`);
        console.log(`  接触表 ${sheet}`);
      }
      break;
    }
    case 'char-rig': {
      const [src, dst] = args.positional;
      if (!src || !dst) throw new Error('char-rig 需要输入 GLB 和输出 .wxm 两个路径');
      // meta.json：--meta 指定，缺省取 GLB 同目录的那份（<charactersDir>/<id>/meta.json）；--no-meta 不读
      const metaPath = flag('no-meta') === 'true' ? undefined : flag('meta') ? fromRoot(flag('meta')!) : join(resolve(fromRoot(src), '..'), 'meta.json');
      if (flag('meta') && metaPath && !existsSync(metaPath)) throw new Error(`找不到 ${metaPath}`);
      const meta = metaPath && existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>) : {};
      const attachments = parseAttachments(meta.attachments, metaPath ?? 'meta.json');
      const cloth = parseCloth(meta.cloth, metaPath ?? 'meta.json');
      const height = Number(flag('height') ?? (typeof meta.height === 'number' ? meta.height : 1.75));
      // 拆成几个文件的角色：每个文件的 meta.json 写同一份 fit（缩放和平移），不按各自的包围盒量
      const rawFit = meta.fit as { scale?: unknown; shift?: unknown } | undefined;
      const fit = rawFit && typeof rawFit.scale === 'number' && Array.isArray(rawFit.shift) && rawFit.shift.length === 3 && rawFit.shift.every((x) => typeof x === 'number') ? { scale: rawFit.scale, shift: rawFit.shift as [number, number, number] } : undefined;
      if (rawFit && !fit) throw new Error(`${metaPath}：fit 要写成 { "scale": 数, "shift": [x, y, z] }`);
      // 身体的目标面数：--triangles 优先，缺省取 meta.json 的 triangles；都没有不减面
      const trianglesRaw = flag('triangles') ?? (typeof meta.triangles === 'number' ? String(meta.triangles) : undefined);
      const triangles = trianglesRaw === undefined ? undefined : Number(trianglesRaw);
      if (triangles !== undefined && !(Number.isInteger(triangles) && triangles >= 100)) throw new Error(`triangles 要是不小于 100 的整数（实际 ${trianglesRaw}）`);
      const sheet = flag('sheet');
      const clipsFlag = flag('clips');
      const { parseSheetClips } = await import('./host');
      const sheetClips = clipsFlag
        ? clipsFlag.split(',').map((pair) => {
            const [slot, clip] = pair.split('=');
            if (!slot || !clip) throw new Error(`--clips 要写成 槽=片段,槽=片段（实际 ${pair}）`);
            return [slot.trim(), clip.trim()] as const;
          })
        : parseSheetClips(meta.sheetClips, metaPath ?? 'meta.json');
      const packed = ktx2Options(flag, ktx2For(meta, metaPath ?? 'meta.json'));
      const r = await runCharRig(fromRoot(src), fromRoot(dst), {
        name: flag('name') ?? (typeof meta.id === 'string' ? meta.id : basename(dst, extname(dst))),
        height,
        maxTexture: Number(flag('max-texture') ?? (typeof meta.maxTexture === 'number' ? meta.maxTexture : 1024)),
        render: flag('no-render') !== 'true',
        attachments,
        ...(flag('pbr') === 'true' || meta.pbr === true ? { pbr: true } : {}),
        ...(flag('normal-map') === 'true' || meta.normalMap === true ? { normalMap: true } : {}),
        ...(typeof meta.weldNormals === 'boolean' ? { weldNormals: meta.weldNormals } : {}),
        ...(cloth ? { cloth } : {}),
        ...(fit ? { placement: fit } : {}),
        ...(triangles !== undefined ? { triangles } : {}),
        ...(sheet ? { sheet: fromRoot(sheet) } : {}),
        ...(sheetClips ? { sheetClips } : {}),
        ...(packed ? { ktx2: packed } : {}),
      });
      if (attachments.length) console.log(`道具：${attachments.map(describeProp).join('，')}`);
      if (r.unmapped.length) console.warn(`并到父关节的 Mixamo 关节: ${r.unmapped.join(', ')}`);
      console.log(formatSummary(await summarize(r.model), 0));
      if (flag('no-lod') !== 'true') {
        const { runCharLod, readLodSpec } = await import('./lod-run');
        await runCharLod(fromRoot(dst), { spec: readLodSpec(metaPath), render: flag('no-render') !== 'true' });
      }
      break;
    }
    case 'char-lod': {
      const [src] = args.positional;
      if (!src) throw new Error('char-lod 需要一个重绑好的 .wxm');
      const { runCharLod, readLodSpec, metaPathFor } = await import('./lod-run');
      const metaPath = flag('meta') ? fromRoot(flag('meta')!) : metaPathFor(fromRoot(src));
      if (flag('meta') && !existsSync(metaPath)) throw new Error(`找不到 ${metaPath}`);
      const sheet = flag('sheet');
      await runCharLod(fromRoot(src), { spec: readLodSpec(metaPath), render: flag('no-render') !== 'true', ...(sheet ? { sheet: fromRoot(sheet) } : {}) });
      break;
    }
    case 'char-delight': {
      const [src, dst] = args.positional;
      if (!src || !dst) throw new Error('char-delight 需要输入和输出两个 .wxm');
      const { delightModel } = await import('./delight');
      const { readModel } = await import('./paths');
      const m = await delightModel(readModel(fromRoot(src)), { radius: Number(flag('radius') ?? 24), strength: Number(flag('strength') ?? 0.6) });
      const bytes = writeModel(fromRoot(dst), m);
      console.log(`${dst}  ${(bytes / 1024).toFixed(0)} KB`);
      break;
    }
    case 'chars': {
      const { runChars } = await import('./lod-run');
      const only = flag('only');
      await runChars({ only: only ? only.split(',').map((x) => x.trim()) : null, render: flag('no-render') !== 'true', lodOnly: flag('lod-only') === 'true' });
      // 头像和角色一起出（潮汐群岛的 pnpm assets、部署的烘资产那一步都只调 chars）；便宜，每次全出
      const { runPortraits } = await import('./portrait');
      await runPortraits({ sheet: flag('no-render') !== 'true' });
      break;
    }
    case 'portraits': {
      const { runPortraits } = await import('./portrait');
      await runPortraits({ sheet: flag('no-render') !== 'true' });
      break;
    }
    case 'char-import': {
      const [src, id] = args.positional;
      if (!src || !id) throw new Error('char-import 需要输入 GLB 和角色 id');
      const concept = flag('concept');
      const extra = flag('meta') ? (JSON.parse(readFileSync(fromRoot(flag('meta')!), 'utf8')) as Record<string, unknown>) : {};
      const { hostConfig } = await import('./host');
      const dir = join(repoRoot, hostConfig().charactersDir, id);
      // --pbr：法线和遮蔽 / 粗糙度 / 金属度贴图也留下；记进 meta.json，之后 char-rig / chars 照着留
      const pbr = flag('pbr') === 'true';
      // --normal-map：卡通画法的角色留法线贴图；记进 meta.json 的 normalMap
      const normalMap = flag('normal-map') === 'true';
      const maxTexture = flag('max-texture') ? Number(flag('max-texture')) : undefined;
      const { bytes } = await importCharacter(
        fromRoot(src),
        dir,
        { ...extra, id, height: Number(flag('height') ?? 1.75), ...(pbr ? { pbr: true } : {}), ...(normalMap && !pbr ? { normalMap: true } : {}), ...(maxTexture !== undefined ? { maxTexture } : {}), ...(concept ? { concept: fromRoot(concept) } : {}) },
        maxTexture ?? 1024,
        pbr,
        normalMap,
      );
      console.log(`${dir}/model.glb  ${(bytes / 1024).toFixed(0)} KB`);
      break;
    }
    case 'motion-import': {
      const [src, dst] = args.positional;
      if (!src || !dst) throw new Error('motion-import 需要输入 .npz 和输出 .json / .wxm 两个路径');
      await runMotionImport(fromRoot(src), fromRoot(dst), flag);
      break;
    }
    case 'kimodo-gen': {
      const [prompt, out] = args.positional;
      if (!prompt || !out) throw new Error('kimodo-gen 需要提示词和输出名两个参数');
      runKimodoGen(prompt, out, flag);
      break;
    }
    case 'gen': {
      runGen(args.positional, args.flags);
      break;
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      console.log(genHelp());
      break;
    default: {
      const own = extra.find((c) => c.name === command);
      if (own) {
        await own.run({ args, flag, fromRoot });
        break;
      }
      console.error(`未知命令: ${command}\n`);
      console.log(HELP);
      process.exitCode = 1;
    }
  }
}

/** 跑命令行：游戏的入口传它自己的命令和用法进来；出错时打印并把退出码设成 1 */
export function runCli(options: CliOptions = {}): Promise<void> {
  return main(options).catch((e: unknown) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    process.exitCode = 1;
  });
}
