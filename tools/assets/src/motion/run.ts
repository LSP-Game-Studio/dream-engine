// motion-import 命令：文生动作模型（HY-Motion、Kimodo）的 NPZ → 标准骨架的片段（.json / .wxm），可选在生成的角色身上出分镜。
// kimodo-gen 命令：调本机装的 Kimodo 生成一段动作（NPZ + meta.json），接着就能 motion-import。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { ClipMarker, SkeletonData } from '@dream/format';
import { buildHumanoid } from '@dream/anim';
import { cacheDir, ensureDir, readModel, repoRoot } from '../paths';
import { driftOf, estimateUp, faceForward, importMotion, levelMotion, parseHyMotion, rotateMotion, trimMotion, type FaceMode, type HyMotion, type ImportOptions } from './hymotion';
import { isKimodoNpz, parseKimodo } from './kimodo';
import { isGlb, parseSam3dGlb } from './mhr';
import { clipFromJson, writeMotion, type ClipJson } from './output';
import type { PoseRef } from './post';
import { writeMotionSheet } from './sheet';

export const MOTION_HELP = `  motion-import <in.npz|in.glb> <out.json|out.wxm> [--name <片段名>] [--fps 30] [--trim <起>:<止>] [--loop] [--loop-blend 0.25] [--loop-mode blend|crossfade]
                [--root detrend|strip|keep] [--in-place] [--ground clip|per-frame|follow|none] [--no-ground] [--face start|end|mean|none|<秒>] [--yaw <度>] [--fingers]
                [--blend-in <片段.json>@<秒|end>:<时长>] [--blend-out <片段.json>@<秒|end>:<时长>]
                [--markers windup_end=0.3,hit=0.4,recover_end=0.8] [--append]
                [--render [<角色>]] [--frames 8] [--sheet <png>] [--text <提示词>] [--seed <种子>] [--level auto|none]
      文生动作的 .npz → 标准骨架上的片段，当动作初稿。两种来源自动认：HY-Motion（本机 ComfyUI，HYMotionSaveNPZ 存的）
      和 Kimodo（kimodo-gen 存的；提示词和种子读同目录或 <名字>_example/ 里的 meta.json，也可以用 --text / --seed 给）。
      也收视频里采出来的动作：ComfyUI 的 SAM 3D Body（SAM3DBody_Predict → BuildPoseFile，选 glb / body_mesh、camera_translation = centered）
      导出的 .glb（写法和限制见 src/motion/mhr.ts）；帧率跟视频走，--fps 可以重采样，片段名缺省 vid_<文件名>。
      视频的镜头带俯仰时人会跟着歪：缺省按踩实的脚估出地面的方向再转正（--level none 不转）；贴地缺省用 --ground follow
      （单目估的前后位移不准，人会慢慢飘起来或沉下去：按前后半秒里踩地的高度挪回去，跳起来的那几帧留着，然后逐帧贴地）。
      --name 缺省 hy_<文件名前缀>（Kimodo 是 km_<文件名>）；--trim 按秒裁（裁完再算其余的）；--loop 标成循环、末尾 loop-blend 秒渐变回开头；
      --root 是髋的水平位移（缺省 detrend 去掉首尾之间的匀速位移，--in-place = strip 原地，keep 原样）；
      --loop-mode crossfade：首尾各取 loop-blend 秒交叉淡化（循环点是原动作里相邻的两帧，晃得大也不"缩"；片段短 loop-blend 秒），缺省 blend 是末尾渐变回第 0 帧；
      缺省贴地（--ground clip：全片最低的脚 / 膝落在 y = 0，整段挪一个常数）；--ground per-frame 逐帧贴地：脚底、膝盖前沿、髋、脊柱、头、腿脚
      哪一帧进了地面就把髋抬上来（手臂许陷 8 厘米；只抬不压，前后 0.15 秒抹平；没陷的帧不动，跪地的动作站着的开头不悬空）；--no-ground = --ground none。
      --blend-in / --blend-out：开头 / 结尾 <时长> 秒渐变成参考片段（本工具写的 .json，标准骨架）第 <秒> 秒（end = 最后一帧）的姿势，
      第一帧 / 最后一帧就是那个姿势（受击回到站架、起身接上倒地的躺姿）；各关节球面插值、髋的平移线性插值，权重平滑步；
      渐变那一段保持离地高度连续（两头都贴地就一直贴地，躺 ↔ 站之间不陷进地、不悬空）。给了 --blend-in 而没写 --face 时，
      把开头的朝向转成和参考姿势一致（只给 --blend-out 时是结尾），不让人在渐变的那几帧里原地打转。
      把开头那一刻转成面朝 +Z（--face 换基准：结尾、全片平均、某一秒，none 不转；--yaw 再转一个角）；--markers 的时刻是裁剪后的秒。
      .wxm 带 --append 时并进已有的文件（同名替换）。--render 在生成的角色身上出分镜（正面 / 右侧 / 俯角 55° / 骨架对照，
      缺省角色 bandit_boss；写 hero、角色 id 或 .wxm 路径），写到 tools/shot/out/motion/<片段名>.png（--sheet 改）。`;

/** 角色：hero、.cache/generated/chars/<id>.wxm 的 id，或 .wxm 路径 */
export function resolveCharacter(spec: string): string {
  if (spec.endsWith('.wxm')) return resolve(repoRoot, spec);
  if (spec === 'hero') return join(cacheDir, 'generated', 'hero.wxm');
  return join(cacheDir, 'generated', 'chars', `${spec}.wxm`);
}

export function parseMarkers(text: string): ClipMarker[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const [name, time] = pair.split('=');
      const t = Number(time);
      if (!name || !Number.isFinite(t)) throw new Error(`--markers 要写成 名字=秒,名字=秒（实际 ${pair}）`);
      return { name: name.trim(), time: t };
    });
}

/** NPZ 文件名（stagger_20261116_191106333_99590275_000.npz）→ 片段名 hy_stagger；Kimodo 的给 prefix = 'km' */
export function clipNameOf(file: string, prefix = 'hy'): string {
  let base = basename(file).replace(/\.(npz|glb)$/i, '').replace(/_\d{8}_\d+_[0-9a-f]+_\d{3}$/i, '');
  // Kimodo 的 --save_example_dir：<名字>_example/motion.npz，名字在目录上
  if (base === 'motion') base = basename(dirname(resolve(file))).replace(/_example(_\d+)?$/i, '');
  return `${prefix}_${base.toLowerCase().replace(/[^a-z0-9_]+/g, '_')}`;
}

/** Kimodo 的提示词和种子：NPZ 同目录的 meta.json，或旁边 <名字>_example/meta.json（--save_example_dir 存的）。找不到返回空 */
export function kimodoMeta(file: string): { text?: string; seed?: number } {
  const dir = dirname(resolve(file));
  const stem = basename(file).replace(/\.npz$/i, '');
  for (const candidate of [join(dir, 'meta.json'), join(dir, `${stem}_example`, 'meta.json')]) {
    if (!existsSync(candidate)) continue;
    try {
      const j = JSON.parse(readFileSync(candidate, 'utf8')) as { text?: unknown; texts?: unknown; seed?: unknown };
      const text = typeof j.text === 'string' ? j.text : Array.isArray(j.texts) ? j.texts.join(' ') : undefined;
      return { ...(text !== undefined ? { text } : {}), ...(typeof j.seed === 'number' ? { seed: j.seed } : {}) };
    } catch {
      // 读不懂就当没有
    }
  }
  return {};
}

/** --blend-in / --blend-out 的写法：<片段文件>@<秒|end>:<时长>（文件名里可以有 @ 和盘符的冒号：按最后一个 @ 切） */
export function parsePoseRefSpec(spec: string, flagName = 'blend-in'): { file: string; time: number | 'end'; duration: number } {
  const at = spec.lastIndexOf('@');
  const bad = (): Error => new Error(`--${flagName} 要写成 <片段.json>@<秒|end>:<时长>（实际 ${spec}）`);
  if (at <= 0) throw bad();
  const [t, d, extra] = spec.slice(at + 1).split(':');
  if (t === undefined || d === undefined || extra !== undefined) throw bad();
  const time = t.trim() === 'end' ? 'end' : Number(t);
  const duration = Number(d);
  if ((time !== 'end' && !(Number.isFinite(time) && time >= 0)) || !(Number.isFinite(duration) && duration > 0)) throw bad();
  return { file: spec.slice(0, at), time, duration };
}

/**
 * 片段文件（motion-import 写的 .json）→ 参考姿势。kind 不查（别的游戏写的、宿主配置缺的都能用），轨道按关节名对到 skeleton 上；
 * 秒数超出片段时长报错
 */
export function poseRefFromJson(json: ClipJson, skeleton: SkeletonData, time: number | 'end', duration: number, label = json.clip?.name): PoseRef {
  if (!json?.clip?.tracks) throw new Error(`${label} 不是片段文件（没有 clip.tracks）`);
  const clip = clipFromJson(json, skeleton, json.kind);
  const t = time === 'end' ? clip.duration : time;
  if (t > clip.duration + 1e-6) throw new Error(`参考片段 ${label} 只有 ${clip.duration.toFixed(2)} 秒，没有第 ${t} 秒`);
  return { clip, skeleton, time: t, duration, ...(label ? { label } : {}) };
}

function loadPoseRef(spec: string, skeleton: SkeletonData, flagName: string): PoseRef {
  const { file, time, duration } = parsePoseRefSpec(spec, flagName);
  const path = resolve(repoRoot, file);
  if (!path.endsWith('.json')) throw new Error(`--${flagName} 的参考片段要是 motion-import 写的 .json（实际 ${file}）`);
  if (!existsSync(path)) throw new Error(`找不到参考片段 ${path}`);
  return poseRefFromJson(JSON.parse(readFileSync(path, 'utf8')) as ClipJson, skeleton, time, duration, basename(path));
}

export const KIMODO_HELP = `  kimodo-gen "<提示词>" <输出名> [--duration 4] [--seed 0] [--samples 1] [--steps 100] [--model Kimodo-SOMA-RP-v1.2]
                [--constraints <json>] [--no-postprocess]
      调本机装的 Kimodo（NVIDIA 的文生动作模型）生成动作：写出 <输出名>.npz 和 <输出名>_example/（motion.npz + meta.json）；
      --samples 大于 1 时写到 <输出名>/ 目录里（<名字>_00.npz……）。提示词用英文，几句话用句号隔开是几段连着的动作。
      Kimodo 装在哪由环境变量 KIMODO_HOME 给（里面要有 .venv）；文字编码器缺省放 CPU（显存不到 17 GB 时必须；
      要放显卡上设 TEXT_ENCODER_DEVICE=cuda）。--constraints 是 Kimodo 网页演示里存下来的约束（关键帧姿势、路径）。`;

/** 调 Kimodo 的命令行生成一段动作 */
export function runKimodoGen(prompt: string, out: string, flag: (k: string) => string | undefined): void {
  const home = process.env.KIMODO_HOME;
  if (!home) throw new Error('没设环境变量 KIMODO_HOME（Kimodo 装在哪个目录；里面要有 .venv）');
  const python = [join(home, '.venv', 'Scripts', 'python.exe'), join(home, '.venv', 'bin', 'python')].find((p) => existsSync(p));
  if (!python) throw new Error(`${home} 里没有 .venv（按 Kimodo 的 README 装好再来）`);
  const stem = resolve(repoRoot, out).replace(/\.npz$/i, '');
  ensureDir(dirname(stem));
  const args = ['-m', 'kimodo.scripts.generate', prompt, '--model', flag('model') ?? 'Kimodo-SOMA-RP-v1.2', '--output', stem, '--save_example_dir'];
  args.push('--duration', flag('duration') ?? '4', '--seed', flag('seed') ?? '0', '--num_samples', flag('samples') ?? '1', '--diffusion_steps', flag('steps') ?? '100');
  if (flag('constraints')) args.push('--constraints', resolve(repoRoot, flag('constraints')!));
  if (flag('no-postprocess') === 'true') args.push('--no-postprocess');
  // PYTHONUTF8：输出路径里有中文时，Windows 上接了管道的 Python 默认用本地代码页打印，会直接抛错
  const r = spawnSync(python, args, { cwd: home, stdio: 'inherit', env: { ...process.env, TEXT_ENCODER_DEVICE: process.env.TEXT_ENCODER_DEVICE ?? 'cpu', PYTHONUTF8: '1' } });
  if (r.status !== 0) throw new Error(`Kimodo 退出码 ${r.status ?? r.signal}`);
  console.log(`写出 ${stem}.npz（多个样本时在 ${stem}/ 里）`);
}

/** --ground clip|per-frame|none；--no-ground = none */
export function groundOf(flag: (k: string) => string | undefined): ImportOptions['ground'] {
  if (flag('no-ground') === 'true') return false;
  const g = flag('ground') ?? 'clip';
  if (g === 'clip') return true;
  if (g === 'per-frame') return 'per-frame';
  if (g === 'follow') return 'follow';
  if (g === 'none') return false;
  throw new Error(`--ground 要是 clip / per-frame / follow / none（实际 ${g}）`);
}

function loopModeOf(mode: string): 'blend' | 'crossfade' {
  if (mode !== 'blend' && mode !== 'crossfade') throw new Error(`--loop-mode 要是 blend / crossfade（实际 ${mode}）`);
  return mode;
}

export async function runMotionImport(src: string, dst: string, flag: (k: string) => string | undefined): Promise<void> {
  const bytes = new Uint8Array(readFileSync(src));
  // 三种来源：视频里采的（SAM 3D Body 导出的 GLB）、Kimodo 的 NPZ、HY-Motion 的 NPZ
  const video = isGlb(bytes);
  const kimodo = !video && isKimodoNpz(bytes);
  const generator = video ? 'SAM-3D-Body' : kimodo ? 'Kimodo' : 'HY-Motion-1.0';
  let m: HyMotion;
  if (video) {
    m = await parseSam3dGlb(bytes, { text: flag('text') ?? `视频里采的动作（${basename(src)}）`, seed: flag('seed') !== undefined ? Number(flag('seed')) : 0 });
  } else if (kimodo) {
    const meta = kimodoMeta(src);
    m = parseKimodo(bytes, { text: flag('text') ?? meta.text, seed: flag('seed') !== undefined ? Number(flag('seed')) : meta.seed });
  } else {
    m = parseHyMotion(bytes);
  }
  const full = (m.frames - 1) / m.fps;
  console.log(`${basename(src)}（${video ? 'SAM 3D Body' : kimodo ? 'Kimodo' : 'HY-Motion'}）：${m.frames} 帧 @${m.fps}fps（${full.toFixed(2)} 秒），种子 ${m.seed}`);
  console.log(`  提示词：${m.text}`);
  console.log(`  FK 自检：反推的骨长重算关节位置，最大偏差 ${(m.fkError * 1000).toFixed(3)} 毫米`);
  if (m.fkError > 0.002) console.warn(`  警告：FK 偏差超过 2 毫米——NPZ 的旋转约定可能和这里读的不一样`);

  // 视频里采的：镜头带俯仰时人跟着歪，按踩实的脚估出"上"再转正（--level none 不转；NPZ 的两种来源本来就是正的，缺省不动）
  const level = flag('level') ?? (video ? 'auto' : 'none');
  if (level !== 'none' && level !== 'auto') throw new Error(`--level 要是 auto / none（实际 ${level}）`);
  if (level === 'auto') {
    const est = estimateUp(m);
    if (est === null) console.log('  转正：踩实的帧太少，没估出地面的方向，没有转');
    else if (est.tilt > 25) console.warn(`  转正：估出来歪了 ${est.tilt.toFixed(1)}°，大得不像是镜头的俯仰，没有转（--level none 不再提示）`);
    else {
      m = levelMotion(m, est.up);
      console.log(`  转正：按 ${est.frames} 个踩实的脚印估出整体歪了 ${est.tilt.toFixed(1)}°，已经转正`);
    }
  }
  const trim = flag('trim');
  if (trim) {
    const [a, b] = trim.split(':').map((s) => (s === '' ? undefined : Number(s)));
    m = trimMotion(m, a ?? 0, b ?? full);
  }
  const drift = driftOf(m);
  console.log(`  朝向最多偏离开头 ${drift.turn.toFixed(0)}°；骨盆水平位移 首尾 ${drift.net.toFixed(2)} 米、最远 ${drift.reach.toFixed(2)} 米`);
  if (drift.turn > 45) console.warn(`  注意：这条动作里人转了 ${drift.turn.toFixed(0)}°——不想要就换种子，或在提示词里写 "stays facing forward"；--face 可以换基准时刻`);
  const std = buildHumanoid().skeleton;
  const blendIn = flag('blend-in') ? loadPoseRef(flag('blend-in')!, std, 'blend-in') : undefined;
  const blendOut = flag('blend-out') ? loadPoseRef(flag('blend-out')!, std, 'blend-out') : undefined;
  const faceFlag = flag('face') ?? 'start';
  if (flag('no-face') !== 'true' && faceFlag !== 'none') {
    const face: FaceMode = faceFlag === 'start' || faceFlag === 'end' || faceFlag === 'mean' ? faceFlag : Number(faceFlag);
    if (typeof face === 'number' && !Number.isFinite(face)) throw new Error(`--face 要是 start / end / mean / none 或秒数（实际 ${faceFlag}）`);
    m = faceForward(m, (Number(flag('yaw') ?? 0) * Math.PI) / 180, face);
  }

  if (flag('loop-mode') && flag('loop') !== 'true') console.warn('  注意：--loop-mode 只在 --loop 时起作用');
  const root = flag('in-place') === 'true' ? 'strip' : ((flag('root') ?? 'detrend') as ImportOptions['root']);
  if (!['detrend', 'strip', 'keep'].includes(root!)) throw new Error(`--root 要是 detrend / strip / keep（实际 ${root}）`);
  const name = flag('name') ?? clipNameOf(src, video ? 'vid' : kimodo ? 'km' : 'hy');
  const options: ImportOptions = {
    name,
    fps: Number(flag('fps') ?? m.fps),
    root,
    // 视频里采的缺省跟着地面走（单目估的前后位移不准，人会慢慢飘起来）
    ground: video && flag('ground') === undefined && flag('no-ground') !== 'true' ? 'follow' : groundOf(flag),
    loop: flag('loop') === 'true',
    ...(flag('loop-blend') ? { loopBlend: Number(flag('loop-blend')) } : {}),
    ...(flag('loop-mode') ? { loopMode: loopModeOf(flag('loop-mode')!) } : {}),
    ...(blendIn ? { blendIn } : {}),
    ...(blendOut ? { blendOut } : {}),
    ...(flag('markers') ? { markers: parseMarkers(flag('markers')!) } : {}),
    fingers: flag('fingers') === 'true',
  };
  let { clip, report } = importMotion(m, std, options);
  // 渐变到参考姿势而没写 --face：把开头（只有 --blend-out 时是结尾）的朝向转成和参考姿势一致，再导一遍
  const align = flag('face') === undefined && flag('no-face') !== 'true' ? (report.blendIn ?? report.blendOut) : undefined;
  if (align && Math.abs(align.yaw) > 0.5) {
    m = rotateMotion(m, (align.yaw * Math.PI) / 180);
    ({ clip, report } = importMotion(m, std, options));
    console.log(`  朝向：${report.blendIn ? '开头' : '结尾'}转了 ${align.yaw.toFixed(0)}° 和参考姿势一致（--face 给了就按 --face）`);
  }
  console.log(
    `  → ${name}：${report.frames} 帧 ${report.duration.toFixed(2)} 秒${clip.loop ? '（循环）' : ''}，${clip.tracks.length} 轨；髋位移 ${root}；` +
      `贴地挪了 ${(report.groundShift * 100).toFixed(1)} 厘米，每帧最低接触点 ${(report.lowestMin * 100).toFixed(1)}..${(report.lowestMax * 100).toFixed(1)} 厘米` +
      `${report.kneeFrames ? `（${report.kneeFrames} 帧最低的是膝盖）` : ''}`,
  );
  if (report.follow !== undefined) console.log(`  跟着地面走：最多挪了 ${(report.follow * 100).toFixed(1)} 厘米`);
  if (report.lift) console.log(`  逐帧贴地：${report.lift.frames} 帧抬过，最多 ${(report.lift.max * 100).toFixed(1)} 厘米`);
  for (const [label, b, ref] of [['开头', report.blendIn, blendIn], ['结尾', report.blendOut, blendOut]] as const) {
    if (!b || !ref) continue;
    console.log(
      `  ${label}渐变：${b.frames} 帧到 ${ref.label}@${ref.time.toFixed(2)}s；朝向差 ${b.yaw.toFixed(0)}°；` +
        `保持离地高度髋抬 ${(b.maxRaise * 100).toFixed(1)} / 压 ${(b.maxLower * 100).toFixed(1)} 厘米`,
    );
    if (b.refLow < -0.01)
      console.warn(`  注意：参考姿势自己陷在地里 ${(-b.refLow * 100).toFixed(1)} 厘米，${label}那一帧照样陷（要和它逐值相同）——参考片段用 --ground per-frame 重导一遍更好`);
    if (Math.abs(b.yaw) > 30) console.warn(`  注意：${label}和参考姿势的朝向差 ${b.yaw.toFixed(0)}°，渐变的那几帧人会原地转过去——换 --face / --yaw 或拉长渐变`);
  }
  if (Math.abs(report.groundShift) > 0.05) console.warn(`  注意：贴地挪了 ${(report.groundShift * 100).toFixed(1)} 厘米，比例换算可能偏了`);
  const names = writeMotion(dst, clip, std, { text: m.text, seed: m.seed, source: basename(src), generator }, flag('append') === 'true');
  console.log(`  写出 ${dst}${names.length > 1 ? `（共 ${names.length} 个片段：${names.join('、')}）` : ''}`);

  const render = flag('render');
  if (render !== undefined) {
    const file = resolveCharacter(render === 'true' ? 'bandit_boss' : render);
    if (!existsSync(file)) throw new Error(`找不到角色 ${file}（先 pnpm assets:m1 备齐生成的角色）`);
    const character = readModel(file);
    if (!character.skeleton) throw new Error(`${file} 没有骨架`);
    // 在这个角色自己的骨架上重新搬一遍（比例、髋高按它的来），再贴地
    const onChar = importMotion(m, character.skeleton, options).clip;
    const sheet = flag('sheet') ? resolve(repoRoot, flag('sheet')!) : join(ensureDir(join(repoRoot, 'tools', 'shot', 'out', 'motion')), `${name}.png`);
    const footer = `${name} | ${basename(file, '.wxm')} | ${clip.duration.toFixed(2)}s 种子 ${m.seed} | ${m.text.slice(0, 150)}`;
    await writeMotionSheet(sheet, character, onChar, { frames: Number(flag('frames') ?? 8), footer, motion: m });
    console.log(`  分镜 ${sheet}`);
  }
}
