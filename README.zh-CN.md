# Dream Engine

[English](README.md) | **中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-e8a93e.svg)](LICENSE)
[![WebGPU](https://img.shields.io/badge/Rendering-WebGPU-3b82f6.svg)](#能画什么)
[![TypeScript](https://img.shields.io/badge/Language-TypeScript-3178c6.svg)](#里面有什么)
[![零构建](https://img.shields.io/badge/Workflow-无编辑器%20%C2%B7%20零构建-22c55e.svg)](#为什么说它是-ai-原生的)

**一套从零为 AI 编码代理设计的纯 TypeScript WebGPU 3D 游戏引擎与工具箱。**  
没有可视化编辑器，没有场景文件格式，没有构建步骤，MIT 开源。

它能直接在浏览器标签页里跑一整座带实时天气与数千灯火的古城、以及暗黑风动作 ARPG，目前已撑起 **10 款可在线直玩的 WebGPU 游戏**（武侠刷宝 ARPG、魂类单挑、波次肉鸽、搜打撤、自走战棋、挂机刷宝、肉鸽台球、卡牌、开锁解谜）。

![Dream Engine 实机展示：浏览器里的整座长安夜景、武侠梦 v2 暗黑武侠 ARPG、投阴影的集市灯火、程序化草木与荷塘水面](docs/media/showcase.jpg)

> **打开浏览器直接试玩（桌面 Chrome / Edge，支持 WebGPU，无需下载）：**  
> **[武侠梦 v2：长夜（暗黑武侠 ARPG）](https://wuxia2.lspstudio.app)** · [问剑（魂类首领战）](https://swordtrial.lspstudio.app) · [六边王朝（自走战棋）](https://hex.lspstudio.app) · [乾坤一杆（肉鸽台球）](https://breakshot.lspstudio.app) · [灯下黑箱（开锁解谜）](https://vault.lspstudio.app) · [查看全部 10 款游戏 ↓](#用它做的游戏)

---

## 能画什么

同一个 WebGPU 渲染器内建两条着色管线——**卡通**（`toon`、`ground`）与**物理 PBR**（`pbr`、`pbr3`、`splat`）——由材质 `kind` 决定，可在同一场景里自由混用。

![同机位实时天气与光照切换：级联太阳阴影、雨天积水倒影、全表面积雪、夜晚集群灯光](docs/media/weather.jpg)

- **卡通路径（`toon`、`ground`）**：明暗分两三档、带远近衰减的外壳与边缘检测双描边、水墨地面、被场景遮挡时的角色剪影、宣纸调色。
- **物理路径（`pbr`、`pbr3`、`splat`）**：金属度 / 粗糙度 GGX 高光、室内/天空/全景环境反射贴图、屏幕导数法线贴图、ORM 贴图、无需 UV 的世界空间三向投影（`pbr3`）、多层混合地表（`splat`）、Filmic 色调映射、屏幕空间环境遮蔽（`ao`）与细褶皱遮蔽（`aoFine`）、屏幕空间反射（`ssr`）、局部曝光、体积光柱。
- **大场景户外与灯光**（所有新特性默认关闭，旧游戏升级引擎后画面逐像素不变）：
  - **太阳阴影**：最多 4 级级联阴影（`r.shadow.cascades`）、树荫下会动的光斑（`dapple`）、贴地小物体的屏幕空间接触阴影（`r.post.contact`）。
  - **集群点光与投阴影的灯**：格子化集群光源同时支持最多 **2,048** 盏点光（`r.lights`），灯笼与火把支持点光源实时投影。
  - **全场景实时天气（`r.weather`）**：雪落在所有静态材质朝上的面、雨丝、湿滑高光与水洼倒影，有屋檐遮挡的地方保持干燥。
  - **大气、植被与水面**：光线步进**云海**（`r.clouds`）、随风摆动/给人让开/踩过后倒伏的植被（`r.wind`、`r.pusher`、`r.trample`）、映出环境与岸上灯火的涟漪水面、远景薄雾、逐像素星空（`r.post.stars`）。
  - **时间抗锯齿与放大（`r.taa`）**：运动矢量对齐的时间抗锯齿，可选低分辨率渲染叠帧放大；特效和界面画在解析之后，不拖影不抖。
  - 镜头拉得很远时若平地出现环境遮蔽横纹，可调大 `r.post.aoStep`（缺省 1，大场景 3，长焦 6–10）。
- **战斗特效、贴花与物理次级运动**：
  - 两遍**投影贴花**（`r.decals`：血迹、焦痕、裂纹、霜），贴得住斜坡、台阶与石头，不印到角色身上。
  - 受光照粒子、物理弹跳**碎块**（`r.debris`）、滚动纹理**特效网格**（`r.fxMeshes`）、光束与闪电、兵器拖尾、残影、屏幕扭曲环、色彩脉冲。
  - `@dream/anim` 内建确定性**人形布娃娃**（17 质点定长与关节限位）、**布片模拟**（大袖、披风、飘带）与弹簧链。

![武侠梦 v2 实机战斗画面：地面投影血迹、刀光拖尾、首领扇形预警、火海粒子与显卡绘制 HUD](docs/media/arpg.jpg)

**这里故意不做的东西**：通用刚体物理引擎（引擎自带人形布娃娃、布片、弹簧链、碎块、体积地形碰撞和角色身法碰撞）、音频素材文件、联网、规则内核或 ECS、WebGL 回退、运行时 glTF 加载器。这些交由游戏按需自带——下面的游戏里有几款声音全靠代码合成，台球那款自带确定性台球物理。

---

## 为什么说它是 AI 原生的

AI 代理没法在编辑器里拖东西，也没法瞄一眼视口。它能做的是读写文本、跑命令、读结构化输出、打开图片文件。这里的每一样东西都是照这个闭环设计的：

```mermaid
flowchart LR
  A["直接改纯 TS 代码\n（无编辑器、零构建）"] --> B["pnpm check\n类型检查 + 960+ Node 单测"]
  B --> C["tools/shot/shot.mjs\n无头 Chrome 截图 + JSON"]
  C --> D["打开 PNG 核验 + 看 renderer.stats\n继续修或交付"]
  D --> A
```

| 代理需要 | 引擎给它什么 |
|---|---|
| **一切都是文本** | 没有编辑器、没有场景文件、没有属性面板。一个游戏就是 TypeScript 加数据。模型只有一种写清楚的二进制容器 `.wxm`：JSON 头加二进制缓冲（[`packages/format/src/container.ts`](packages/format/src/container.ts)）。 |
| **改了立刻生效** | 各个包直接导出 `src/*.ts`，不构建、不发包。游戏把本仓库当 git 子模块挂进来，改 `engine/` 下的文件马上生效。 |
| **很快知道对不对** | `pnpm check` 几秒内跑完类型检查与 **960+ 条单元测试（107 个测试文件）**。`@dream/ui`、`@dream/anim`、`@dream/procgen`、`@dream/traverse`、`@dream/volume`、`@dream/i18n` 不碰 DOM 也不碰显卡，全在 Node 里测。 |
| **眼睛** | [`tools/shot/shot.mjs`](tools/shot/shot.mjs) 起开发服务器、无头 Chrome 打开页面、等 `window.__ready`、存 PNG 并输出 JSON（`ready`、`error` 与全部控制台消息）。着色器编不过会直接出现在 `error` 里。 |
| **能对比的画面** | 渲染吃的是显式时间。陈列页认 `t=<秒>` 和 `bare=1`，同一状态拍两次逐像素一致。[`tools/shot/sheet.mjs`](tools/shot/sheet.mjs) 按逻辑帧步进拼出一张分镜表。 |
| **没有动画师也有动作** | 动作是用"姿势描述语言"写出来的代码（[`packages/anim/src/author.ts`](packages/anim/src/author.ts)）：可读关键姿势 + 手臂/腿部 IK + 关节限位。通用动作库（走跑、拳、剑、棍、重兵器、弓盾、持枪、受击和倒地）在 [`packages/anim/src/moves`](packages/anim/src/moves)。 |
| **没有美术也有角色** | `buildMannequin` 纯靠代码照标准骨架搭出蒙皮人台。零分配程序化反馈（`feedback.ts`）不靠任何动作片段就能让几百个怪动出扎实手感。 |
| **能查询的显卡界面** | 界面是纯数据树，由显卡单遍实例化绘制。`ui.find(id)` 返回位置、尺寸、可见性与文字，不开浏览器也能验 UI。 |
| **能验收的第二种语言** | 文字按原句查表（[`@dream/i18n`](packages/i18n/src/index.ts)）；[`tools/i18n`](tools/i18n) 抽词条、校验变量，并自动打开目标语言页面抓出画布和 DOM 里漏翻的原文。 |
| **能检查的资产** | `tools/assets` 用独立软件光栅化器画接触表（三面静姿、骨架、动作抽帧、各级 LOD），校验文件并打 JSON 统计。 |
| **数字，而不是感觉** | `renderer.stats` 每帧汇报 CPU/GPU 毫秒数、绘制次数、实例数、三角形数；`tools/shot/perf.mjs` 可在桌面或 USB 手机上采帧时间分位。 |

---

## 怎么交给 AI 用

1. 把本仓库作为子模块挂进游戏仓库（见[上手](#上手)），让代理先读 [`AGENTS.md`](AGENTS.md)。
2. 游戏规则单独放一个不碰渲染的包。内核确定且能无头跑时，代理可以在命令行里打上几千局来照目标调数值。
3. 页面留出三个钩子：首帧画完后置 `window.__ready = true`，出错时写 `window.__error`，要拍分镜再暴露 `window.__game.tick` 和 `window.__game.step(n)`。
4. 把**"先看再报告"**定成铁律：凡是影响画面的改动，代理必须跑 `shot.mjs`、打开 PNG 并描述看到的内容；控制台警告算失败。

可直接交给 Claude Code / Codex / Cursor 的开局指令模板：

```text
先读 engine/AGENTS.md。游戏规则放独立的纯 TS 无头包并写 Vitest 测试，画面用 @dream/engine 和 @dream/ui，
角色先用 buildMannequin + @dream/anim/moves 跑通；每次改完视觉代码都跑 pnpm check 和
node engine/tools/shot/shot.mjs 截图，打开 PNG 肉眼核验后再汇报。
```

---

## 里面有什么

### 包（`packages/`）

| 包 | 内容 | 约束 |
|---|---|---|
| `@dream/format` | 网格、骨架、动画、材质的数据格式和 `.wxm` 容器；发布后取素材用的带标记地址和 gzip 解压 | 与渲染器无关 |
| `@dream/engine` | WebGPU 渲染器：卡通与 PBR 双路径、级联与点光阴影、集群光源（2048 盏）、实时天气、云海、TAA 放大、投影贴花、碎块、特效网格、水面、粒子拖尾、2D/2.5D 精灵、地面标记、飘字、血条、显卡界面层、后处理、BC7/ASTC 压缩与设备端 KTX2 转码、帧率封顶、后台线程一次性任务、显卡断开后的恢复 | 不知道游戏规则 |
| `@dream/anim` | 标准人形骨架、片段采样混合、IK、弹簧链、人形布娃娃、布片模拟（大袖/披风/飘带）、姿势描述语言、重定向（Mixamo/Unreal/SMPL-H/SOMA）、播放器、程序化反馈、人群共享姿势库、通用动作 | 不依赖 DOM / GPU |
| `@dream/ui` | 响应式界面树、布局、命中测试、多指手势、浮窗、滚动、指针可穿透的层；产出绘制清单 | 不依赖 DOM / GPU |
| `@dream/procgen` | 程序化几何工具箱、蒙皮人台、网格校验、顶点 AO 烘焙、蒙皮角色远景粗模 | 只产出 `format` 数据 |
| `@dream/nature` | 大户外：近处草叶远换草片、数万棵树林、山坡灌木、昼夜循环与五种天气、烟花 | 用渲染器画；零美术资产可跑 |
| `@dream/volume` | 真三维体积地形（悬崖、岩洞、拱门、浮岛）：符号距离场、Surface Nets 建网、LOD 分块与碰撞探针 | 不依赖 DOM / GPU / 引擎 |
| `@dream/sound` | 环境声（风、鸟、虫、水、人声、雨）、脚步、后台线程合成的编曲背景乐与单次音效 | 只用 Web Audio，无音频文件 |
| `@dream/traverse` | 角色与盒子/曲面的碰撞，以及可逐项开关的身法：走跑跳、蹬墙跑、滑翔、翻檐上房；从网格造落脚面、关卡测试用的探路 | 不依赖 DOM / GPU / 引擎 |
| `@dream/i18n` | 按原句查译文，支持 `{变量}` 与复数选择、语言自动识别与玩家切换辅助函数 | 不依赖 DOM / GPU |
| `@dream/input` | 可选统一输入层：一次声明动作，键鼠/手柄/触屏同口径读取；带场合、按键提示、自动切设备、触屏摇杆/按钮排布、手柄菜单光标、改键 | 仅 `dom*.ts` 碰 DOM；可选 |

### 工具与陈列页（`tools/`、`apps/`）

| 工具 / 应用 | 用途 | 备注 |
|---|---|---|
| `tools/shot` | 无头截图（`shot.mjs`）、分镜表（`sheet.mjs`）、改动前后逐像素比（`same.mjs`）、一次载入拍一组（`batch.mjs`）、桌面/安卓真机帧时间压测（`perf.mjs`）、SSH 远程出图 | 输出到宿主 `tools/shot/out/` |
| `tools/assets` | 资产管线：GLB → `.wxm`、减面重绑、LOD、KTX2 编码、头像图集、文生动作导入（HY-Motion / Kimodo）、软件光栅接触表（[说明](tools/assets/README.md)） | 只在 Node 里跑 |
| `tools/comfy` | ComfyUI 驱动：HTTP 客户端、显存档位与许可注册表、`doctor` 自检、文生图/改图/去背/音效/配乐及生成记录（[README](tools/comfy/README.md)，英文） | 纯 JS，无依赖 |
| `tools/i18n` | `extract` 收词条、`check` 查漏翻与坏变量、`probe` 打开翻译页面查画布和 DOM 里残余的原文 | 在宿主仓库根运行 |
| `tools/buildinfo` | 构建版本号（轮次 + 提交）、注入 `__BUILD__` 与 `build.json` 的 Vite 插件、点击复制角标 | 纯 JS，无依赖 |
| `tools/release` | 给上线的素材按内容加标记（可长期缓存）、压 gzip，把素材目录挂进 Vite（开发和构建） | 纯 JS，无依赖 |
| `apps/gallery` | 交互与冻结时间（`t=`）测试页：`pbr`、`crowd`、`feedback`、`fxlab`、`model`、`nature`、`shapes`、`sheer`、`sprites`、`texcodec`、`ui` | `pnpm --filter @dream/gallery dev` |

包以源码形式互相引用（`exports` 指向 `src/`），没有构建步骤，也不发布到 npm。

---

## 上手

需要：**Node 22+**、**pnpm 10**、支持 WebGPU 的 **Chrome 或 Edge**。

```sh
git clone https://github.com/LSP-Game-Studio/dream-engine.git
cd dream-engine
pnpm install
pnpm check                           # 类型检查 + 960+ 单元测试
pnpm --filter @dream/gallery dev     # 打开 ?page=pbr、nature、fxlab、crowd、feedback、ui 等
node tools/shot/shot.mjs --app gallery --path "/?page=pbr&bare=1&t=1" --out tools/shot/out/pbr.png
```

### 在游戏仓库里挂载

```sh
git submodule add https://github.com/LSP-Game-Studio/dream-engine.git engine
# pnpm-workspace.yaml 的 packages 里加两行：engine/packages/*、engine/tools/*
# 用到的包在 package.json 里写 "@dream/engine": "workspace:*"
pnpm install
```

- 换机器：`git clone --recurse-submodules`，或克隆后 `git submodule update --init`。
- 资产与截图脚本找"宿主仓库根"时往上取最外层带 `pnpm-workspace.yaml` 的目录；使用资产管线时在宿主根放一份 `dream.assets.json`（见 `tools/assets/README.md`）。
- **分工边界**：这里只放不认识任何一个游戏、多个游戏共用的能力；具体招式、建筑套件、道具与规则内核留在各自游戏仓库里。

### 没有美术资产时跑出第一个蒙皮角色

```ts
const gpu = await createGpuContext(canvas);
const r = await Renderer.create(gpu, { onError: (m) => console.error(m) });
r.addGroundPlane();

const rig = buildHumanoid();                                         // @dream/anim：标准骨架
const mesh = r.createMesh(buildMannequin(rig.skeleton), [material]); // @dream/procgen：蒙好皮的人台
const body = r.addSkinned(mesh, { jointCount: rig.skeleton.joints.length, tint });
const player = new ClipPlayer(rig);
player.play(run(rig, 'run', false).build());                         // @dream/anim/moves/locomotion

await r.ready();
// 每帧：
body.setPalette(player.update(dt));
r.render(time);
```

人台用顶点色区分躯干与四肢明暗，整个人染色交给实例 `tint`，同一个网格可染成十种兵；满屏数百小怪可用 `@dream/anim` 的程序化反馈（`feedback.ts`）和人群共享姿势库（`crowd.ts` 的 `PhaseBank`）零分配驱动。

### 手机和平板自适应画质

```ts
const q = createQuality(window, new URLSearchParams(location.search));
const r = await Renderer.create(gpu, { ...q.options, onError });
// 每帧：
q.frame(r, canvas.clientWidth, canvas.clientHeight, frameMs);   // render 之前
r.render(time);
q.rendered(r);                                                  // render 之后
```

桌面上它什么都不做；手机上切单采样紧凑 HDR 目标（约 0.6M 像素）、缩小阴影并关闭高开销后处理，掉帧时动态降分辨率。支持 `?q=low|mid|high`、`sr=`、`rt=`、`dr=0` 覆盖，真机帧时间用 `node tools/shot/perf.mjs --device …` 测量。

---

### 桌面上的贴图：在显卡上现压

`Renderer.create(gpu, { compressTextures: 'gpu' })`：下载的还是 WebP，传上显卡以后用计算着色器压成 BC7（底色、遮蔽粗糙金属）和 BC5（法线），显存是不压的四分之一，一张 2048 的连 mip 一到两毫秒的显卡时间。法线要说一声：`createTexture(data, 'normal')`；一整个模型的用 `createTextures(model)`，它自己看材质。不支持 BC、支持 ASTC 的设备改在后台线程里压，都不支持的不压。缺省关着。

## 用它做的游戏

全部纯网页直玩，需要支持 WebGPU 的浏览器（桌面 Chrome / Edge；部分已适配手机）。除武侠梦 v1 外大多支持中英双语切换；大陆地址与全球地址为同一游戏的两条线路。

### 动作

| 游戏 | 是什么 | 用到了引擎的什么 | 大陆地址 | 全球地址 |
|---|---|---|---|---|
| **武侠梦 v2：长夜** | 暗黑武侠刷宝 ARPG：清寨、长刀连招、首领战与掉落循环 | PBR 与法线贴图、投影血迹、火海粒子与碎块、布娃娃、首领预警、显卡绘制 HUD | [wuxia2.lspstudio.app](https://wuxia2.lspstudio.app) | [wuxia2.lspstudio.app](https://wuxia2.lspstudio.app) |
| **武侠梦 v1** | 类暗黑武侠刷宝 ARPG，3D 俯视角，墨线卡通（非商业同人） | 卡通路径、170+ 生成角色共用一副骨架、代码招式、显卡界面 | [cn.wuxiameng.app](https://cn.wuxiameng.app) | [wuxia-dream.tixiren.workers.dev](https://wuxia-dream.tixiren.workers.dev) |
| **问剑** | 一个场景、一场首领战的魂类战斗 demo | PBR + 屏幕空间反射、生成角色与 LOD、生成道具与天空 | [swordtrial.lspstudio.app](https://swordtrial.lspstudio.app) | [swordtrial.web.app](https://swordtrial.web.app) |
| **乐子注入** | 俯视角波次肉鸽：只管走位，武器自动出手 | 数百个身体靠程序化反馈驱动、生成机器人与图标、手机端 | [meme.lspstudio.app](https://meme.lspstudio.app) | [meme-injection.web.app](https://meme-injection.web.app) |
| **异常回收局** | 单人俯视角搜打撤，战利品是活的（[源码](https://github.com/LSP-Game-Studio/anomaly-haul)） | 代码人台与持枪动作，无美术资产 | [anomaly.lspstudio.app](https://anomaly.lspstudio.app) | [anomaly-haul.web.app](https://anomaly-haul.web.app) |

### 策略与挂机

| 游戏 | 是什么 | 用到了引擎的什么 | 大陆地址 | 全球地址 |
|---|---|---|---|---|
| **六边王朝** | 六边形小岛自走战棋：建筑脉冲连锁 + 两军实景交锋（[源码](https://github.com/LSP-Game-Studio/hex-dynasty)） | 260+ 蒙皮士兵共享姿势库、程序化建筑地形、按读数挑出的生成音效 | [hex.lspstudio.app](https://hex.lspstudio.app) | [hex-dynasty.web.app](https://hex-dynasty.web.app) |
| **潮汐群岛** | 挂机刷宝：三名英雄在 3D 海岸 12 格环路巡航作战 | 水面、卡通路径、整套界面由显卡绘制、手机端 | [tideborne.lspstudio.app](https://tideborne.lspstudio.app) | [tideborne-7ef61.web.app](https://tideborne-7ef61.web.app) |

### 桌面与解谜

| 游戏 | 是什么 | 用到了引擎的什么 | 大陆地址 | 全球地址 |
|---|---|---|---|---|
| **乾坤一杆** | 肉鸽台球：筹码 × 倍率计分 | PBR 材质、自研确定性台球物理 | [breakshot.lspstudio.app](https://breakshot.lspstudio.app) | [breakshot.web.app](https://breakshot.web.app) |
| **金砖卡手** | 翻牌搏命的摸金卡牌（[源码](https://github.com/LSP-Game-Studio/greed-deck)） | 全程序化：仓库里无任何美术和音频文件 | [greed.lspstudio.app](https://greed.lspstudio.app) | [greed-deck.web.app](https://greed-deck.web.app) |
| **灯下黑箱** | 开锁解谜：靠敲和摇读出一只封闭的箱子（[源码](https://github.com/LSP-Game-Studio/vault-breaker)） | PBR、显卡界面、生成音效 | [vault.lspstudio.app](https://vault.lspstudio.app) | [lsp-vault-breaker.web.app](https://lsp-vault-breaker.web.app) |

---

## 内置生产管线

<details>
<summary><strong>资产管线与 ComfyUI</strong> —— 一句话描述到可跑动、带 LOD 与自检图的标准角色约 2 分钟</summary>

游戏的大部分美术和音效在单张桌面显卡上通过本地 [ComfyUI](https://github.com/comfyanonymous/ComfyUI) 脚本驱动生成，再由 `tools/assets` 转为游戏数据：

```text
一句描述 → 概念图 → 3D 模型 → 自动绑骨         （ComfyUI：Qwen Image、Pixal3D / Trellis.2、Make-It-Animatable）
        → char-import   把绑好骨的 GLB 瘦身，提示词和种子记进 meta.json
        → char-rig      减面到预算、重绑标准骨架、把代码兵器烘进手里、给长袍加弹簧链
        → char-lod      出两级细节层级
        → portraits     裁出界面头像图集
```

所有角色统一落在同一副标准骨架上，代码动作直接通用；每一步都产出可供 AI 验收的接触表（三面静姿、骨架叠加、待机/跑/出招/倒地抽帧）、LOD 对比图、动作分镜、音频频谱与 `meta.json` 溯源记录。通用驱动在 [`tools/comfy`](tools/comfy/README.md)，游戏侧驱动公开示例见 [六边王朝的 `tools/assets`](https://github.com/LSP-Game-Studio/hex-dynasty/tree/main/tools/assets)。

</details>

<details>
<summary><strong>手机贴图：KTX2 设备端转码</strong> —— Pixel 9a 实测（贴图上传 214.8 MB → 51.9 MB）</summary>

在 `convert`、`prop`、`char-rig` 加 `--ktx2`（已有模型用 `ktx2 <文件>`），引擎在设备上毫秒级转码为 ASTC（手机）或 BC7（桌面），免去下载后再解码重压的耗时。

Pixel 9a 实机场景实测：
- **未压缩 WebP**：上传 `214.8 MB`
- **设备端压缩 WebP**：上传 `73.5 MB`，`7.2 秒` 出首帧
- **KTX2 设备端转码**：上传 **`51.9 MB`**，**`3.7 秒`** 出首帧（模型文件增大约三分之一：`14.6 → 19.8 MB`）

近看写实 PBR 默认用 `6 × 6`，俯视平涂卡通角色可用 `8 × 8`（详细数据见 [`tools/assets/README.md`](tools/assets/README.md)）。

</details>

<details>
<summary><strong>可验收的多语言（<code>@dream/i18n</code> + <code>tools/i18n</code>）</strong> —— 不改源码原文，自动抓漏翻</summary>

```ts
import { pickLanguage, setLanguage, t } from '@dream/i18n';
import en from '../../../locales/en.json';

const lang = pickLanguage({ search: location.search, stored: localStorage.getItem('lsp-lang'), preferred: navigator.languages, supported: ['zh', 'en'], fallback: 'en' });
setLanguage(lang, { en });
label.text = t('攻击力 +{n}', { n: 3 });   // 源语言原样返回；其他语言查词条表
```

键即原句，源语言版本逐像素不变；`extract.mjs` 抽词条、`check.mjs` 查空译文和丢失 `{变量}`、`probe.mjs` 实跑目标语言页面并报出画布与 DOM 中残留的原文。现已覆盖多款双语游戏（最大 1,750 句），规矩见 [`AGENTS.md`](AGENTS.md) 的 `Languages` 一节。

</details>

---

## 现状

- 这是一个小工作室自己在用的工具，不是面向大众的商业引擎产品，接口会随游戏需求调整。
- **只支持 WebGPU**。
- 源码注释和 `tools/assets/README.md` 为中文；部分注释提及的设计笔记（如 `M5 特效优化`、`docs/架构.md`）位于各游戏仓库内。
- 公开仓库按工作区快照发布，提交历史精简；欢迎提 Issue，修复会在上游完成并随下一次快照放出。

## 许可

[MIT](LICENSE) —— 可用于任何用途（含商业游戏），保留版权声明即可。
