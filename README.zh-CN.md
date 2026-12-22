# dreamengine

[English](README.md) | **中文**

做风格化 3D 网页游戏的 WebGPU 工具箱。它的设计目标是：让 AI 编码代理能用它把游戏做出来，并且自己检查自己做得对不对。TypeScript，没有编辑器，没有构建步骤。MIT 许可。

它是从一款"一个人加 AI"做出来的武侠 ARPG 里抽出来的，之后又撑起了另外八个不同类型的游戏：魂类单挑、波次肉鸽、搜打撤、自走战棋、挂机刷宝、肉鸽台球、卡牌、开锁解谜。[下面](#用它做的游戏)有试玩地址。

## 为什么说它是 AI 原生的

AI 代理没法在编辑器里拖东西，也没法瞄一眼视口。它能做的是读写文本、跑命令、读输出、打开图片文件。这里的每一样东西都是照这个回路设计的。

| 代理需要 | 引擎给它什么 |
|---|---|
| 一切都是文本 | 没有编辑器、没有场景文件、没有属性面板。一个游戏就是 TypeScript 加数据。模型只有一种写清楚了的容器 `.wxm`：一段 JSON 头加二进制缓冲（[`packages/format/src/container.ts`](packages/format/src/container.ts)）。 |
| 改了立刻生效 | 各个包直接导出 `src/*.ts`，不构建、不发包。游戏把这个仓库当 git 子模块挂进来，改 `engine/` 下的文件马上就用上。 |
| 很快知道对不对 | `pnpm check` 跑类型检查和近八百条单元测试，几秒钟。`@dream/ui`、`@dream/anim`、`@dream/procgen` 不碰 DOM 也不碰显卡，所以布局、命中、手势、动画、几何都在 Node 里测。 |
| 眼睛 | [`tools/shot`](tools/shot/shot.mjs) 起游戏的开发服务器，用无头 Chrome 打开，等 `window.__ready`，存一张 PNG，并打印一段 JSON：`ready`、`error` 和控制台的每一条消息。着色器编不过会出现在 `error` 里。然后代理打开那张 PNG 自己看。 |
| 能对比的画面 | 渲染吃的是显式传进去的时间。陈列页认 `t=<秒>`（冻结在那一刻）和 `bare=1`（隐藏浮层），同一个状态拍两次是同一张图。[`tools/shot/sheet.mjs`](tools/shot/sheet.mjs) 让游戏按逻辑帧一步步走，把几帧拼成一张分镜。 |
| 没有动画师也有动作 | 动作是用一套"姿势描述语言"写出来的代码（[`packages/anim/src/author.ts`](packages/anim/src/author.ts)）：一个个读得懂的关键姿势，手臂和腿走 IK，带关节活动范围的检查。通用动作库（走跑、拳、剑、棍、重兵器、弓盾、持枪、受击和倒地）在 [`packages/anim/src/moves`](packages/anim/src/moves)。 |
| 没有美术也有角色 | `buildMannequin` 只靠代码就照标准骨架搭出一个蒙好皮的人台。程序化反馈（走法、受击、出生、死亡、前摇）不用任何片段就能让几百个身体动起来。 |
| 能验收的第二种语言 | 文字按源语言的原句查译文（[`@dream/i18n`](packages/i18n/src/index.ts)），原来那种语言的版本不变。[`tools/i18n`](tools/i18n) 收集要翻的句子、检查词条表，再用另一种语言打开页面，列出还画在屏幕上的每一句源语言文字。 |
| 能查询的界面 | 界面是一棵数据树，由显卡画。`ui.find(id)` 返回一个节点的位置、大小、是否可见、上面的字，测试或脚本不开浏览器就能问"按钮在不在屏幕上、写的是什么"。 |
| 能检查的资产 | 资产工具用自己的软件光栅器画接触表（静止姿势三面、骨架、片段抽帧、各级细节），校验文件，并把统计按 JSON 打出来。 |
| 数字，而不是感觉 | `renderer.stats` 每帧给出 CPU 和显卡的毫秒数、绘制次数、实例数、三角形数。 |

## 怎么交给 AI 用

1. 把引擎作为子模块放进游戏仓库（见[上手](#上手)），让代理先读 [`AGENTS.md`](AGENTS.md)。
2. 游戏规则单独放一个包，里面不许有任何画面。引擎故意不带规则内核。下面列的游戏各有自己的内核；内核是确定性的、能无头跑的那几个，代理可以在命令行里把对局打上几千遍，照着写下来的目标去调数值。
3. 页面留出工具要的三个钩子：头几帧画完后置 `window.__ready = true`；出错时往 `window.__error` 里写一句原因；要拍分镜的话再暴露 `window.__game.tick` 和 `window.__game.step(n)`。
4. 把"先看再报告"定成规矩：凡是会影响画面的改动，代理都要截图、打开、说出自己看到了什么。控制台的警告算失败。

一件活的典型回路：改代码 → `pnpm check` → `node tools/shot/shot.mjs …` → 读 JSON → 打开 PNG → 修，或者报告。

## 里面有什么

| 包 | 内容 | 约束 |
|---|---|---|
| `@dream/format` | 网格、骨架、动画、材质的数据格式和 `.wxm` 容器 | 与渲染器无关 |
| `@dream/engine` | WebGPU 渲染器。两条着色的路（卡通和物理），另有阴影、水面、粒子和拖尾、图片精灵（2D / 2.5D 的游戏）、地面标记、飘字、血条、界面层、后处理、BC7 / ASTC 贴图压缩、在设备上转码的 KTX2 贴图 | 不知道游戏规则 |
| `@dream/anim` | 标准人形骨架、片段采样与混合、IK、弹簧链、姿势描述语言、重定向（Mixamo、Unreal、SMPL-H、SOMA）、播放器、程序化反馈、人群共享的姿势库、通用动作 | 不依赖 DOM / GPU |
| `@dream/ui` | 界面树、布局、命中测试、手势，产出绘制清单 | 不依赖 DOM / GPU |
| `@dream/procgen` | 程序化几何的工具箱、人台、网格校验、蒙皮角色的远景粗模 | 只产出 `format` 数据 |
| `@dream/nature` | 户外：近处一根根的草叶、远了换成草片，几万棵树的林子，山坡灌木，一天里的光和五种天气，烟花 | 用渲染器画；没有素材也能跑 |
| `@dream/sound` | 环境声（风、鸟、虫、水、人声、雨）、脚步、现场编曲的背景音乐、单个的声音，全是代码合成的 | 只用 Web Audio，没有音频文件 |
| `@dream/traverse` | 人和盒子、曲面台面的碰撞，从走跑跳到蹬墙、滑翔、翻檐上房的身法，每一样都能关掉 | 不依赖 DOM / GPU / 引擎 |
| `@dream/i18n` | 按源语言的原句查译文，带 `{变量}` 和按数量选词；按地址参数、上次的选择、浏览器偏好定语言；给玩家切换语言用的两个小函数 | 不依赖 DOM / GPU |
| `@dream/input` | 可选的输入层：游戏声明一次动作，键鼠、手柄、触屏给出同一份读数。带场合、交互提示（键名跟着设备换）、自动认设备、屏上摇杆和按钮、手柄在菜单里的光标、改键 | 只有 `dom*.ts` 碰 DOM；别的包都不依赖它 |
| `tools/shot` | 截图自检和分镜 | 输出写在宿主仓库的 `tools/shot/out/` |
| `tools/assets` | 资产管线：GLB → `.wxm`、生成角色的减面与重绑、细节层级、KTX2 贴图、头像、动作导入、接触表（[说明](tools/assets/README.md)） | 只在 Node 里跑 |
| `tools/i18n` | `extract` 收集要翻的句子，`check` 报没处理的句子、没翻的词条、丢了的变量，`probe` 用某种语言打开页面、列出画布和 DOM 里没翻的文字 | 在宿主仓库的根上跑 |
| `tools/buildinfo` | 构建版本号：轮次 + 提交拼成一个版本号；一个 Vite 插件（注入 `__BUILD__`、写 `build.json`）和一个点了能复制的角标 | 纯 JS，没有依赖 |
| `tools/comfy` | ComfyUI 的驱动：HTTP 客户端、模型注册表（显存档位、许可栏）、`doctor` 自检、文生图 / 图像编辑 / 去背 / 音效 / 配乐，每个产物一份生成记录（[它的 README](tools/comfy/README.md)，英文） | 纯 JS，没有依赖；在工作区外也能跑 |
| `apps/gallery` | 测试页：`pbr`、`crowd`、`feedback`、`model`、`texcodec`、`ui`、`sprites` | |

包以源码形式互相引用（`exports` 指向 `src/`），没有构建步骤，也不发布到 npm。

### 两种画面

同一个渲染器，材质的 `kind` 决定走哪条路，可以混用：

- **卡通**（`toon`、`ground`）：明暗分两三档、外壳和边缘检测两种描边、水墨的地面、宣纸的调色。武侠梦和潮汐群岛用它。
- **物理**（`pbr`、`pbr3`）：金属度 / 粗糙度，GGX 高光。乾坤一杆和问剑用它。配套的东西：
  - 环境：`r.setEnvironment(buildEnvMap(128, studioEnv({ … })))`（室内的灯、室外的天、或者一张全景图）给反射；`r.post.sky` 把它画成天空。
  - 贴图：底色、法线贴图（不用切线，屏幕导数现搭）、遮蔽 / 粗糙度 / 金属度贴图；`pbr3` 按世界坐标三向投影，程序化的几何不用 uv。`normalFromHeight`、`packOrm` 从高度图做贴图。
  - 影子：`r.shadow.bounds` 让阴影图包住一个盒子（有界的场景，镜头压多低精度都不变），`softRadius` 是软边。
  - 后处理：`r.post.tonemap = 'filmic'`、`ao`（屏幕空间的环境遮蔽）、`volumetric`（被主光照亮的雾和光柱）、`ssr`（屏幕空间反射；和边缘检测的描边不能同时用）。
  - 大的室外场景：太阳的阴影最多分四级（`r.shadow.cascades`），树荫下会动的光斑（`dapple`），贴地小东西的接触阴影（`r.post.contact`）；点光按格子分，最多同时 2048 盏（`r.lights`）；雪和雨落在所有静态材质上，有遮挡的地方是干的（`r.weather`）；草木随风摆、给人让开、踩过的草倒着（`r.wind`、`r.pusher`、`r.trample`）；水面映出环境和岸上的东西，薄雾随距离变浓，星星逐像素画（`r.post.stars`）。
  - 镜头拉得很远时，环境遮蔽在平地上出横纹就把 `r.post.aoStep` 调大（缺省 1，大场景 3，长焦 6–10）。
- 这些开关缺省都是关的：只用卡通的游戏升级引擎之后画面逐像素不变。

单看这些功能：`pnpm --filter @dream/gallery dev`，打开 `?page=pbr`（参数写在 `apps/gallery/src/pages/pbr.ts` 的开头）。

### 没有美术资产时的人形

灰盒、原型、压测要一个能跑骨骼动画的人，不必等角色管线：

```ts
const rig = buildHumanoid();                                         // @dream/anim：标准骨架
const mesh = r.createMesh(buildMannequin(rig.skeleton), [material]); // @dream/procgen：蒙好皮的人台，一个材质
const body = r.addSkinned(mesh, { jointCount: rig.skeleton.joints.length, tint });
const player = new ClipPlayer(rig);
player.play(firearmAim(rig, 'pistol').build());                      // @dream/anim/moves/firearm：举枪、举枪跑、后坐、换弹
body.setPalette(player.update(dt));
gun.setMatrix(模型矩阵 × player.socket('weapon_r'));                   // 枪的模型：握把心在原点、枪管朝 +X、顶面朝 +Y
```

人台的颜色写成顶点色的明暗份额（躯干亮、四肢暗、手套靴子最暗），整个人染什么色交给实例的 `tint`——同一个网格染成十种兵。

### 不靠片段的手感

满屏几百个小怪的游戏，手感主要来自每个身体上廉价的程序化反馈，不来自片段。`@dream/anim` 的 `feedback.ts` 把它们做成一件件可以单独用的小件，只输出实例矩阵、`flash`、`dissolve` 能表达的东西，人形和非人形、蒙皮和刚体都适用；纯数据、确定、每帧不分配：

- 走法（只看速度）：`walk`、`hop`、`waddle`、`float`、`scuttle`、`charge`；受击 `hitBody`；出生 `spawnBody` 和死亡 `killBody`；前摇和扑出 `windupBody` / `releaseBody`；绕身的兵器 `createOrbit` / `stepOrbit`；拾取物 `stepMagnet`、`idleItem`；底下的弹簧 `stepSpring`、`punch`。
- 一个身体一份 `createFeedbackBody(style)`，每帧 `stepFeedbackBody(fb, vx, vz, dt)` 得到 `BodyPose`，`composeBodyMatrix(pose, x, y, z, facing, scale, m)` 合成矩阵。网格的原点要在身体的底。约定写在文件开头。
- 陈列页 `?page=feedback`（`t=` 冻结，`n=` 压测并显示耗时）。

同一种怪成百上千个时，`crowd.ts` 的 `PhaseBank` 按相位分档，每档每帧只算一份骨骼矩阵，同档的身体共用。

**这里没有的东西**：物理引擎、音频文件、联网、规则内核或 ECS、WebGL 回退、运行时的 glTF 加载器。这些由游戏自己带；下面有几个游戏的声音全是代码合成的，台球那个带着自己写的确定性物理。

## 资产和 ComfyUI

这些游戏的大部分美术和声音是在一台台式机的显卡上、用本机的 [ComfyUI](https://github.com/comfyanonymous/ComfyUI) 生成的，由脚本驱动，不靠人点。分工是这样的：

**游戏那边（ComfyUI 的驱动）**。一个很小的客户端把 API 格式的工作流 `POST /prompt` 发给 ComfyUI，轮询 `GET /history/<id>`，再把结果取回来。工作流取自 ComfyUI 自带的模板库，转成 API 格式存一次，之后按节点编号改输入：提示词、种子、尺寸、时长。每一类素材一个函数：文生图、图像编辑、抠图、图生 3D、自动绑骨、文生动作、文生音效、文生音乐、图生视频、插帧。公开的例子见 [六边王朝的 `tools/assets`](https://github.com/LSP-Game-Studio/hex-dynasty/tree/main/tools/assets)。

**这个仓库（`tools/assets`）**。ComfyUI 出来的东西在这里变成游戏能用的数据。以一个角色为例：

```
一句描述 → 概念图 → 3D 模型 → 自动绑骨         （ComfyUI：Qwen Image、Pixal3D 或 Trellis.2、Make-It-Animatable）
        → char-import   把绑好骨的 GLB 瘦身，提示词和种子记进 meta.json
        → char-rig      减面到面数预算、重绑到标准骨架、把代码生成的兵器烘进手里、给长袍加弹簧链
        → char-lod      再出两级细节
        → portraits     给界面用的头像
```

所有角色最后都在同一副骨架上，所以代码写的动作对它们全部适用。在第一个游戏里，一个角色从一句描述到能在关卡里跑，大约两分钟。

**代理怎么检查结果**。生成模型不能信，声音它又听不见。所以每一步都留下它读得了的东西：每个角色一张接触表（静止姿势三面、骨架、待机 / 跑 / 出招 / 倒地的抽帧）、每组细节层级一张对比图、导入的动作一张分镜、音频的频谱图和量出来的起音与响度，以及每个素材旁边的 `meta.json`：提示词、种子、挑了第几个、为什么。"肩上多长出一对胳膊"这类坏模型，是在接触表上发现的，概念图上看不出来。

这些驱动里通用的那一部分现在在这个仓库的 [`tools/comfy`](tools/comfy/README.md)：HTTP 客户端、带显存档位和许可栏的模型注册表、环境自检（`doctor`），以及文生图、图像编辑、去背、音效、配乐五种能力，每个产物旁边写一份生成记录。图生 3D、绑骨、动作和视频还在各个游戏的仓库里。

## 多语言

游戏用一种语言写，翻译时不动源码里的原文：

```ts
import { pickLanguage, setLanguage, t } from '@dream/i18n';
import en from '../../../locales/en.json';

const lang = pickLanguage({ search: location.search, stored: localStorage.getItem('lsp-lang'), preferred: navigator.languages, supported: ['zh', 'en'], fallback: 'en' });
setLanguage(lang, { en });
label.text = t('攻击力 +{n}', { n: 3 });   // 源语言：原样返回；别的语言：词条表里的译文
```

- 键就是原句本身。没包 `t()` 的句子只是没翻译，不会坏；源语言的版本画出来和原来逐像素一样。
- 验收靠三个命令：`extract.mjs` 把句子收进 `locales/<语言>.json`；`check.mjs` 在有没处理的句子、空着的译文、丢了的 `{变量}` 时失败；`probe.mjs` 用目标语言打开页面，报出还画在画布上或留在 DOM 里的源语言文字。代理靠最后这一个知道"翻完了"。
- `languageName` 和 `languageUrl` 是给玩家切换语言用的：按钮上写另一种语言自己的名字，按下去存下选择、换掉地址里的 `?lang=` 重新载入。
- 下面的游戏里有八个的英文版走的是这一套，最大的一个 1750 句。规矩写在 [`AGENTS.md`](AGENTS.md) 的 "Languages" 一节。

## 手机上的贴图：KTX2

模型的贴图可以不用 WebP、改成 KTX2：资产工具的 `convert`、`prop`、`char-rig` 加 `--ktx2`，已有的模型用 `ktx2 <文件>`。引擎在设备上把它转码成显卡的块格式（手机 ASTC，桌面 BC7），几毫秒一张，下载之后不用再解码、再压缩一遍。

在 Pixel 9a 上量过一个游戏场景：贴图上传的量从 214.8 MB（WebP，不压缩）或 73.5 MB（在设备上压缩，7.2 秒出第一帧）降到 51.9 MB，3.7 秒出第一帧；模型文件大了约三分之一（14.6 → 19.8 MB）。

块的大小按画风选：近看的写实贴图用 6 × 6（缺省），俯视镜头下的平涂卡通角色用 8 × 8。依据的数字在 [`tools/assets/README.md`](tools/assets/README.md)。

## 上手

需要：Node 22 以上、pnpm 10、支持 WebGPU 的 Chrome 或 Edge。

```sh
git clone https://github.com/LSP-Game-Studio/dream-engine.git
cd dream-engine
pnpm install
pnpm check                           # 类型检查 + 全部单元测试
pnpm --filter @dream/gallery dev     # 打开 ?page=pbr、crowd、feedback、model、texcodec 或 ui
node tools/shot/shot.mjs --app gallery --path "/?page=pbr&bare=1&t=1" --out tools/shot/out/pbr.png
```

在游戏仓库里用：

```sh
git submodule add https://github.com/LSP-Game-Studio/dream-engine.git engine
# pnpm-workspace.yaml 的 packages 里加两行：engine/packages/*、engine/tools/*
# 用到的包在各自的 package.json 里写 "@dream/engine": "workspace:*"
pnpm install
```

- 游戏仓库记的是引擎的某一个提交。换机器：`git clone --recurse-submodules`，或者克隆之后 `git submodule update --init`。
- 脚本要找"宿主仓库的根"（`.cache/`、`apps/`、`tools/shot/out/` 都在游戏那边）时，往上取最外面那个带 `pnpm-workspace.yaml` 的目录，不要按"往上几级"数。
- 用资产管线的游戏在仓库根上放一份 `dream.assets.json`（写法见 `tools/assets/README.md`）。

**手机和平板**：让引擎按设备选画质档（low / mid / high），掉帧时再降渲染分辨率：

```ts
const q = createQuality(window, new URLSearchParams(location.search));
const r = await Renderer.create(gpu, { ...q.options, onError });
// 每帧：
q.frame(r, canvas.clientWidth, canvas.clientHeight, frameMs);   // render 之前
r.render(time);
q.rendered(r);                                                  // render 之后
```

桌面上它什么都不做，画面不变。手机上主遍不做多重采样、用紧凑的渲染目标，3D 约 0.6M 像素，阴影图小一号，不开泛光、AO、SSR、体积光。地址参数 `?q=low|mid|high`、`sr=`、`rt=`、`dr=0` 可以盖。手机的帧时间要在手机上量：`node tools/shot/perf.mjs --device …`（见 `AGENTS.md`）。

**什么放这里，什么留在游戏里**：这里只放不认识任何一个游戏的内容、多个游戏都用得上的东西。哪些动作、叫什么名字、手里拿什么；建筑套件、道具、景物；规则内核——都留在游戏里。

## 用它做的游戏

都是纯网页，要支持 WebGPU 的浏览器（桌面版 Chrome / Edge；有几个也能在手机上玩）。除武侠梦外都有中文和英文两种语言：跟随浏览器的语言，游戏里也能切换。大陆地址和全球地址是同一个游戏的两条线路。

**动作**

| 游戏 | 是什么 | 用到了引擎的什么 | 大陆地址 | 全球地址 |
|---|---|---|---|---|
| 武侠梦 | 类暗黑的武侠刷宝 ARPG，3D 俯视角，墨线卡通。非商业的同人作品 | 卡通那条路；170 多个生成的角色共用一副骨架；代码写的招式；显卡画的界面 | [cn.wuxiameng.app](https://cn.wuxiameng.app) | [wuxia-dream.tixiren.workers.dev](https://wuxia-dream.tixiren.workers.dev) |
| 问剑 | 一个场景、一场首领战的魂类战斗 demo | 物理那条路加屏幕空间反射；生成的角色和细节层级；生成的道具和天空 | [swordtrial.lspstudio.app](https://swordtrial.lspstudio.app) | [swordtrial.web.app](https://swordtrial.web.app) |
| 乐子注入 | 俯视角的波次肉鸽：只管走位，武器自己出手 | 几百个身体靠程序化反馈动；生成的机器人和图标；手机 | [meme.lspstudio.app](https://meme.lspstudio.app) | [meme-injection.web.app](https://meme-injection.web.app) |
| 异常回收局 | 单人俯视角的搜打撤，战利品是活的（[源码](https://github.com/LSP-Game-Studio/anomaly-haul)） | 代码搭的人台和持枪动作；没有美术资产 | [anomaly.lspstudio.app](https://anomaly.lspstudio.app) | [anomaly-haul.web.app](https://anomaly-haul.web.app) |

**策略和挂机**

| 游戏 | 是什么 | 用到了引擎的什么 | 大陆地址 | 全球地址 |
|---|---|---|---|---|
| 六边王朝 | 六边形小岛上的自走战棋：摆建筑，让它们的脉冲连锁起来，再看两军对打（[源码](https://github.com/LSP-Game-Studio/hex-dynasty)） | 260 多个带骨骼的兵共用姿势库；程序化的建筑和地形；按读数挑出来的生成音效 | [hex.lspstudio.app](https://hex.lspstudio.app) | [hex-dynasty.web.app](https://hex-dynasty.web.app) |
| 潮汐群岛 | 挂机刷宝：三名英雄在 3D 海岸上沿 12 格环路自动巡航作战 | 水面；卡通那条路；整个界面由显卡画；手机 | [tideborne.lspstudio.app](https://tideborne.lspstudio.app) | [tideborne-7ef61.web.app](https://tideborne-7ef61.web.app) |

**桌面和解谜**

| 游戏 | 是什么 | 用到了引擎的什么 | 大陆地址 | 全球地址 |
|---|---|---|---|---|
| 乾坤一杆 | 肉鸽台球：筹码 × 倍率计分 | 物理那条路；自己写的确定性台球物理 | [breakshot.lspstudio.app](https://breakshot.lspstudio.app) | [breakshot.web.app](https://breakshot.web.app) |
| 金砖卡手 | 翻牌搏命的摸金卡牌（[源码](https://github.com/LSP-Game-Studio/greed-deck)） | 全程序化：仓库里没有美术和音频文件 | [greed.lspstudio.app](https://greed.lspstudio.app) | [greed-deck.web.app](https://greed-deck.web.app) |
| 灯下黑箱 | 开锁解谜：靠敲和摇读出一只封着的箱子（[源码](https://github.com/LSP-Game-Studio/vault-breaker)） | 物理那条路；显卡画的界面；生成的音效 | [vault.lspstudio.app](https://vault.lspstudio.app) | [lsp-vault-breaker.web.app](https://lsp-vault-breaker.web.app) |

## 现状

- 这是一个小工作室自己在用的工具，不是产品。游戏需要时接口就会变。
- 只支持 WebGPU。
- 源码注释是中文的。有些注释引用的设计文档（比如"M5 特效优化"、`docs/架构.md`）在各个游戏的仓库里，不在这里。
- 这个仓库按"工作区快照"发布，所以提交历史很短。欢迎提 issue；修复会在上游做，随下一次快照出来。

## 许可

[MIT](LICENSE)。可以用于任何用途，包括商业游戏；保留版权声明即可。
