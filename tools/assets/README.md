# @dream/assets-tool —— 资产管线

把外部模型转成引擎吃的 `.wxm`（`@dream/format` 的 `ModelData`）：GLB 转换、生成角色的减面与重绑、细节层级、头像、片段导入、自检图。只在 Node 里跑。

用这个引擎的游戏共用这一份（出处：潮汐群岛的 `tools/assets`；2026-12-01 搬来）。
按游戏定的东西（角色目录、道具目录、片段文件的标记、元数据里的工具名、片段登记表）写在宿主仓库根上的 `dream.assets.json`（见下面"宿主配置"）；
只认得一个游戏的素材的命令留在那个游戏的 `tools/assets` 里（见"游戏自己的命令"）。

```
pnpm --filter @dream/assets-tool exec tsx src/cli.ts <命令> [参数]     # 在宿主仓库里跑；相对路径按宿主仓库的根解析
```

有自己的命令的游戏从它自己的入口跑（同样的通用命令，外加它登记的那几条）：`pnpm --filter @wuxia/assets-tool exec tsx src/cli.ts <命令>`。

## 宿主仓库的根

挂在游戏仓库的 `engine/` 下时，管线自己的目录是 `<游戏>/engine/tools/assets`，"往上三级"已经不是游戏了。
`src/root.ts` 和 `tools/shot/root.mjs`、`packages/anim/scripts/root.ts` 一样：往上走，取最外面那个带 `pnpm-workspace.yaml` 的目录。
`.cache/`、`assets/`、`tools/shot/out/`、`.env` 都相对它。引擎单独检出时它就是引擎自己（测试读的 `.cache` 不存在，相关的几组跳过）。

## 宿主配置

宿主仓库根上的 `dream.assets.json`，第一次用到时同步读一次（`src/host.ts`）；缺文件、不是合法 JSON、缺键、认不出的键、路径不对都报错并说清楚。
只有要用到它的命令才读：引擎单独检出跑测试时没有这个文件也不碍事。

| 键 | 含义 | 潮汐群岛 | 武侠梦 |
|---|---|---|---|
| `name` | 游戏的短名 | `tide` | `wuxia` |
| `clipKind` | `motion-import` 写的片段文件（`.json`）的 `kind` | `tide-clip` | `wuxia-clip` |
| `charactersDir` | 生成角色的源：`<目录>/<id>/model.glb`、`concept.jpg`、`meta.json`（`char-import` 写进去，`chars` / `char-lod` / `portraits` 读） | `assets/characters` | `assets/角色` |
| `propsDir` | `char-rig` 烘进网格的道具（`meta.json` 的 `attachments`）从这里读：`<目录>/<prop>.wxm` | `.cache/procgen/tide` | `.cache/procgen/heifeng` |
| `propsBake`（可选） | 怎么烘道具：缺道具时的报错里照抄 | `pnpm --filter @tide/procgen exec tsx src/props/bake.ts` | `pnpm --filter @wuxia/procgen bake（…）` |
| `generatedBy` | 元数据 `generatedBy` 的前缀（后面跟命令名）；游戏自己的命令写元数据时用 | `@tide/assets-tool` | `@wuxia/assets-tool` |
| `clipLibrary` | 游戏的片段登记表模块，要导出 `rigFromSkeleton`、`buildClips`、`CLIP_NAMES`：出带代码片段的接触表时动态载入 | `packages/anim/src/index.ts` | `packages/anim/src/index.ts` |
| `sheetClips`（可选） | 接触表上放哪几段：`{ 槽名: 片段名 }`，槽名是 `Idle` / `Run` / `Fight` / `Attack1` / `Death`。不写用 `idle_unarmed`、`run_unarmed`、`sword_combo_1`、`death` | 不写 | 不写 |

单个角色要换接触表的片段（首领用重兵器那套），在它的 `meta.json` 里写同名的 `sheetClips`；命令行的 `--clips 槽=片段,…` 再盖过它。
细节层级的对照表用其中的 `Idle` 和 `Attack1`。

路径相对宿主仓库的根、用 `/` 分隔，不许是绝对路径、不许出根。动画的核心（`buildHumanoid`、`fitHumanoid`、`retargetClip`、关节名……）静态地从 `@dream/anim` 拿；只有片段的登记表是游戏的。

## 按物理参数画的角色（`pbr`）

缺省管线只留底色贴图：两个卡通画法的游戏用不上别的。写实画法的游戏在角色的 `meta.json` 里写：

| 键 | 作用 |
|---|---|
| `pbr: true` | 留下生成器给的遮蔽（r）/ 粗糙度（g）/ 金属度（b）贴图，材质带上 `ormTexture`、`roughness`、`metallic`；引擎的 `uploadModel` 见了这些就建 pbr 材质。导入时用 `char-import --pbr`（`model.glb` 里得有那张贴图） |
| `maxTexture: 2048` | 贴图最长边的上限（缺省 1024）。近看的大角色用 2048 |
| `weldNormals` | 着色法线按位置焊起来重算，缺省跟着 `pbr`。生成的模型在贴图接缝两边各有一份顶点，两份的法线平均差四五十度：卡通画法分两三档看不大出来，带高光的画法每个贴图岛一个亮度 |

生成器的法线贴图不留：它补的正是那套劈开的法线，配上焊好的法线反而一块一块；细节靠底色贴图和遮蔽贴图。
别处来的、切线空间规矩的 glTF 走 `convertDocument` 的 `pbr` 选项，法线贴图照留（绿通道从 glTF 的朝上翻成引擎的朝下）。
看效果：把 `.wxm` 放到引擎仓库的 `.cache/` 下，开陈列页 `?page=model&src=<相对 .cache 的路径>`（`nm=0`、`orm=0`、`toon=1` 对比）。

## 命令

| 命令 | 作用 | 产物 |
|---|---|---|
| `convert <in.glb> <out.wxm> [--name] [--source] [--max-texture] [--png] [--no-markers]` | 任意 GLB → `.wxm` | 指定路径 |
| `inspect <a.wxm ...> [--json]` | 打印摘要：三角形、关节、片段时长与标记、贴图尺寸、包围盒 | 终端 |
| `verify [a.wxm ...]` | 结构自检 + encode/decode 往返；不给路径时检查 `.cache/placeholder/{chars,weapons}` 和 `.cache/generated` 下的全部 `.wxm` | 终端，有问题时退出码 1 |
| `render <a.wxm> [--out png]` | 软件光栅化出一张自检接触表 | `tools/shot/out/assets/` |
| `strip <a.wxm> --clip <片段> [--frames 12] [--from 秒] [--to 秒] [--yaw 30] [--pitch 35] [--out png]` | 一个片段的分镜，每格标时刻和落在这一格里的标记 | `tools/shot/out/assets/<模型>_<片段>.png` |
| `char-rig <in.glb> <out.wxm> [--meta] [--no-meta] [--height] [--name] [--max-texture] [--triangles] [--sheet] [--no-render] [--no-lod] [--clips] [--pbr]` | 生成的角色（Mixamo 骨架）→ 标准骨架：减面、贴图扩边、重绑、按 `meta.json` 烘进道具和布料；接着出细节层级（`--no-lod` 不出） | `<out>.wxm`、`<out>.rig.json`、接触表 `<out>.png`、`<out>.lod1.wxm`、`<out>.lod2.wxm` |
| `char-lod <base.wxm> [--meta] [--no-render] [--sheet]` | 重绑好的角色 → 两级细节层级（预算读 `meta.json` 的 `lod`） | `<base>.lod1.wxm`、`.lod2.wxm`、接触表 `<base>.lods.png` |
| `char-delight <in.wxm> <out.wxm> [--radius 24] [--strength 0.6]` | 贴图空间的去光照（对照用） | 指定路径 |
| `chars [--only id,id] [--lod-only] [--no-render]` | `<charactersDir>/` 下的全部角色逐个 `char-rig` + `char-lod`；`.cache/generated/chars/` 里没有源的只出 LOD；最后出头像 | `.cache/generated/chars/`、`.cache/generated/portraits/` |
| `portraits [--no-render]` | 头像：每个角色的立绘截大头照、去浅灰底、裁圆，拼成图集 + 索引；`meta.json` 的 `portrait: { x, y, size }` 盖过自动找的头（`src/portrait.ts`） | `.cache/generated/portraits/portraits.png`、`portraits.json`；接触表 `tools/shot/out/assets/portraits.png` |
| `char-import <rigged.glb> <id> [--height] [--concept] [--meta] [--pbr] [--max-texture]` | 把 ComfyUI 绑好骨的角色瘦身（只留底色贴图，缺省 1024；`--pbr` 时遮蔽 / 粗糙度 / 金属度贴图也留，并在 `meta.json` 记下 `pbr`）放进 `<charactersDir>/<id>/` | `model.glb`、`concept.jpg`、`meta.json` |
| `motion-import <in.npz> <out.json\|out.wxm> [...]` | 文生动作模型的 NPZ → 标准骨架的片段（`src/motion/`）。两种来源自动认：HY-Motion（ComfyUI 插件存的，SMPL-H 骨架）和 Kimodo（`kimodo-gen` 存的，SOMA 骨架）。后处理的选项见下面"动作导入的后处理" | 指定路径；分镜 `tools/shot/out/motion/` |
| `kimodo-gen "<提示词>" <输出名> [--duration] [--seed] [--samples] [--steps] [--constraints] [--no-postprocess]` | 调本机单独装的 Kimodo（NVIDIA 的文生动作模型）生成动作。装在哪由环境变量 `KIMODO_HOME` 给（里面要有 `.venv`）；文字编码器缺省放 CPU | `<输出名>.npz`、`<输出名>_example/`（`motion.npz` + `meta.json`） |
| `gen <sd\|tripo\|help>` | AI 生成的占位命令：只说明密钥怎么读，不发网络请求 | — |

参数的细节见 `help`。

### 动作导入的后处理（`motion-import`，`src/motion/post.ts`）

| 选项 | 做什么 |
|---|---|
| `--ground clip`（缺省） | 整段贴地：全片最低的脚底 / 膝盖前沿落在 y = 0，整段挪一个常数。跪地的帧膝盖陷得深时，站着的帧会跟着悬空 |
| `--ground per-frame` | 逐帧贴地：每一帧的最低接触点（脚底、膝盖前沿，髋、脊柱、头、腿脚的关节中心；手臂许陷 8 厘米，同游戏装载时的 `liftOutOfGround`）在地面以下就把髋抬上来；只抬不压，先往两边扩 ±0.15 秒再平均，抹完每帧仍不低于它自己的缺口；没陷的帧（站着的开头）不动。循环片段首尾相接地抹 |
| `--ground none` / `--no-ground` | 不贴地 |
| `--loop --loop-mode blend`（缺省） | 末尾 `--loop-blend` 秒（缺省 0.25）渐变回第 0 帧，长度不变；晃得大时那一截会"缩" |
| `--loop --loop-mode crossfade` | 首尾各取 `--loop-blend` 秒交叉淡化：输出第 i 帧 = 原来的第 L+i 帧淡到第 i 帧（L = 段数 − 窗口），绕回去时是原动作里相邻的两帧；片段短一个窗口 |
| `--blend-in <片段.json>@<秒\|end>:<时长>` | 开头 `<时长>` 秒渐变成参考片段第 `<秒>` 秒（`end` = 最后一帧）的姿势，第一帧和它逐值相同。参考片段是本工具写的 `.json`（标准骨架；kind 不查）；`--render` 换到角色的骨架上时按关节名重定向过去 |
| `--blend-out <片段.json>@<秒\|end>:<时长>` | 同上，结尾那一段，最后一帧是参考姿势 |

渐变：各关节的旋转球面插值，髋的平移线性插值，权重是平滑步（边上那一帧权重正好 1）；片段里没有轨道而参考姿势离静止姿势有差别的关节（手指除外）补一条轨道。
髋的高度保持"离地高度"连续：渐变那一帧的最低接触点 = 两头各自的最低接触点按同一个权重插出来的高度（两头都贴地就一直贴地），所以躺 ↔ 站之间骨方向转到一半时不陷进地、也不悬空。
渐变放在贴地之后（边上那一帧不再被贴地挪动）；参考姿势自己陷在地里时会警告（参考片段用 `--ground per-frame` 重导一遍）。
朝向：给了 `--blend-in` 而没写 `--face` 时，把开头的朝向转成和参考姿势一致（只给 `--blend-out` 时是结尾）；朝向差超过 30° 时警告——渐变那几帧人会原地转过去。

## 游戏自己的命令

只认得一个游戏的素材的命令（例如武侠梦的 `hero-tripo` / `hero-rig`：`assets/主人公` 的 Tripo 主角）留在那个游戏的 `tools/assets` 里。
那边是一个薄包：依赖 `@dream/assets-tool`，按文件从子路径拿库（`import { writeJson } from '@dream/assets-tool/paths'`），登记自己的命令，再调同一个命令行：

```ts
import { runCli, type ExtraCommand } from '@dream/assets-tool/runner';

const commands: ExtraCommand[] = [
  { name: 'hero-rig', help: '  hero-rig [--no-render]\n      ……', run: async ({ flag, fromRoot }) => { /* … */ } },
];
void runCli({ usage: 'pnpm --filter @wuxia/assets-tool exec tsx src/cli.ts', commands });
```

没有自己的命令的游戏（潮汐群岛）不需要 `tools/assets` 包，直接 `pnpm --filter @dream/assets-tool exec tsx src/cli.ts <命令>`。
ComfyUI 的驱动（调本机 ComfyUI 出概念图、模型、绑骨、音效的脚本）暂时还在各个游戏的 `tools/assets/` 里；这边接的是它的产物（`char-import` 起的各步）。

## 约定

- 坐标：右手系，Y 向上，米；角色面朝 +Z，脚底 y=0。UV 原点在图片左上角（glTF 约定）。
- 所有图元并成一个 `MeshData`，按材质分 submesh；顶点已烘到静止姿势的世界空间。
- 骨架：父在子前；`Armature` / `RootNode` 这类非关节祖先被折叠，等比缩放沿层级推下去（输出里没有缩放节点）。
- 权重归一到 4 个影响。`outlineNormals` 是跨 UV 接缝 / 硬边焊接后的夹角加权法线。
- 片段：LINEAR 关键帧原样保留，STEP 补帧，CUBICSPLINE 以 30fps 重采样；
  `Attack*` 片段按末端速度估算 `windup_end` / `hit` / `recover_end`（多段攻击另有 `hit_2`…）。
- 贴图：最长边不超过 1024，凑成 2 的幂，webp（不超过 256 的小图无损）。
- 兵器：握持点在原点，尖端朝 +Y，刀身平面是 XY 平面，单刃兵器刃口朝 +X。

## 密钥

Stable Diffusion / Tripo 的密钥从环境变量 `SD_API_KEY` / `TRIPO_API_KEY` 读，其次是宿主仓库根的 `.env.local`、`.env`（都要被 git 忽略）。
密钥的值不写进任何日志、报错或产物；`gen help` 只显示"已设置 / 未设置"和来源。

## 自检

- 单测和源码同目录（`src/**/*.test.ts`），引擎单独检出时 `pnpm test` 跑；游戏的 vitest 配置把 `engine/tools/*/src/**/*.test.ts` 加进来时在游戏里也跑。
  转换器的单测用 gltf-transform 现搭一个带骨架和动画的小 GLB，对照按 glTF 规范直接求值的蒙皮结果；
  另有对宿主 `.cache` 里已有产物的结构检查（没有产物时跳过）。
- 自检图由 `src/raster.ts` 的软件光栅化器画，直接吃 `.wxm`，不经过浏览器；蒙皮、采样用的是 `src/pose.ts` 里独立写的一份，
  和 `@dream/anim` 没有共用代码，所以图对了就说明文件里的骨架、逆绑定、片段数据本身是对的。
