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

| `ktx2`（可选） | 角色（`char-rig`、`chars`）和道具（`prop`）的贴图缺省压成 KTX2：`true` 或 `{ "block": 4, ... }`（见下面"贴图压成 KTX2"）。单个角色在 `meta.json` 里写 `"ktx2": false` 不压 | 不写 | 不写 |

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

**卡通画法的角色带法线贴图**：`meta.json` 写 `normalMap: true`（`char-import --normal-map` 入库时留着图并记下这一项），`char-rig` 出的模型多带一张底色一半大的法线贴图，材质不写粗糙度、金属度——引擎的 `uploadModel` 见了仍按卡通材质画，卡通着色照着贴图里的法线算色阶（衣褶、甲片的边在明暗里出得来）。强度在游戏里用 `material.setNormalStrength` 调，0.5 上下比较稳；1 时布料上会多出零碎的小块暗部。静态道具同理：`prop --normal-map`。

`pbr` 的角色也留生成器的法线贴图（`char-import --pbr` 入库时留着，`char-rig` 出的是底色一半大小的；细节层级不带贴图，借第 0 级的）。2026-12 之前不留，记录是"配上焊好的法线一块一块"——查清那是引擎着色器把法线贴图解反了（凸的画成凹的），已经修掉。
`convertDocument` 的 `pbr` 选项留法线贴图（绿通道从 glTF 的朝上翻成引擎的朝下：引擎的约定是红朝 +u、绿朝 +v）。
看效果：把 `.wxm` 放到引擎仓库的 `.cache/` 下，开陈列页 `?page=model&src=<相对 .cache 的路径>`（`nm=0`、`orm=0`、`toon=1` 对比）。

## 静态道具（`prop`，`src/prop.ts`）

图生模型的产出把形状全做在几何里：一只 1.9 米的石灯笼一万六千个三角形、0.9 米的石头六千个，都配 2048 的贴图。
进游戏之前按预算收拾一遍，源文件（`model.glb`）不动——以后出细节层级、阴影替身还从它派生。

`prop` 做的事（UV 不动，贴图不用重烘）：

- **减面到 `--triangles`**：先按贴图接缝减，卡住了再跨接缝折叠并把每个角挑回原来的贴图岛（和角色的细节层级同一套，`lod.ts` 的 `reduce`）。
  减完包围盒缩过一成（细的东西减没了）就自动加面重减。着色法线按位置焊起来重算（`--keep-normals` 留原样）。
- **法线贴图**：`--pbr` 时生成器照高模烘的那张留着（`--no-normal-map` 不要）。UV 没动，减面之后还对得上；减掉的细节靠它补——
  一只石灯笼减到 2500 个三角形带法线贴图，窗框的线脚、底座的倒角比 16000 个三角形不带的还清楚。源文件里得有这张图（入库时别删）。
- **贴图**：底色不超过 `--max-texture`（缺省 1024），法线贴图和遮蔽粗糙金属贴图不超过它的一半（`--normal-max-texture`、`--orm-max-texture` 另给；一米多的摆件上 512 和 1024 的法线贴图分不出来）；
  底色在最终分辨率上做岛外扩边（`--pad`，缺省 8 像素）；遮蔽粗糙金属贴图三个通道在岛内都近似常数时不带贴图，换成材质上的粗糙度、金属度（`--no-flatten` 不换）。
- **重排**：三角形按顶点缓存、顶点按首次用到的先后（`--no-reorder` 不排）。画面不变。这一步不是 `prop` 独有的：`writeModel` 写每一个 `.wxm` 时都做（见下面"三角形的顺序"）。

预算怎么给（一个场景里的道具都照这个量级给，再对着接触表和游戏里的截图调）：

| 类别 | 三角形 | 底色贴图 |
|---|---|---|
| 小道具（不到 1 米） | 300–800 | 256–512 |
| 中等道具（1–2.5 米） | 1500–3000 | 1024 |
| 大件和地标 | 4000–8000 | 1024–2048 |
| 兵器 | 1500–3000 | 512–1024 |
| 树 | 2000–5000 | 512–1024 |

量过的（2026-12，Pixel 9a 横屏，一个十四件道具的对决场景，引擎的手机画质档，显卡时间折到最高频率）：

| | 场景三角形 | 显卡时间 |
|---|---|---|
| 原样（每件 6000–30000） | 150 万 | 9.8 毫秒 |
| 按上表给预算（每件 500–6000） | 22 万 | 5.0 毫秒 |

两种在游戏的镜头下看不出差别。减面之后顶点数 ÷ 三角形数会升到 1 上下（原样 0.6–0.8）：贴图接缝上的顶点减不掉，只能删贴图岛里面的。
贴图岛特别碎的模型（树）要靠跨接缝折叠才减得下去，报告里会写"跨接缝折叠过"，这种看接触表时多看一眼叶子。

## 形变：捏脸、身材（`src/rig/shapes.ts`）

`char-rig` 读输入的 GLB 时，旁边有同名的 `.shapes`（`model.glb` → `model.shapes`，建模脚本写的源文件，格式见 `src/rig/shapes.ts` 的文件头）就把它对到成品上，在 `<角色>.wxm` 旁边写一个 `<角色>.shapes`。

- 源文件按建模软件里的顶点编号存位移；GLB 导出、减面、重排之后编号都变了，所以按顶点位置对回去。命令行会打印没对上的顶点数和对位的最大偏差。
- 关节：源文件给各 Mixamo 关节的位移，工具把参考点挪过去重摆一次标准骨架，存各标准关节的位移。
- 运行时用 `@dream/anim` 的 `applyShapes`（叠加位移、重摆骨架）、`hideParts`（按件藏）、`tintParts`（按件染色），`@dream/format` 的 `decodeShapes` 读文件。只在改滑杆和进场景时算一次。
- 形变文件按顶点编号配套 `<角色>.wxm`（LOD0）；LOD1、LOD2 没有对应的形变。带形变的角色暂不支持 `cloth.skirt`。
- 测试页：`apps/gallery` 的 `?page=shapes&src=<相对 .cache 的 .wxm>`。

### 一个角色拆成几个文件（衣柜）

身体、发型、上衣、裤子、鞋、面饰各出一个 `model.glb` + `model.shapes`，各自跑一次 `char-rig`，得到 `<件名>.wxm` + `<件名>.shapes`。

- 每件的 `meta.json` 写同一份 `"fit": { "scale": 数, "shift": [x, y, z] }`（成品坐标 = (输入坐标 + shift) × scale）和整个人的 `"height"`：单量一件衣服的包围盒得不到整个人的比例。各件的 GLB 带同一副骨架，所以摆出来的标准骨架相同。
- 建模脚本另写一份清单 `wardrobe.json`（槽位、零件、盖住身体的哪几个区、可以染的几处和原色；类型见 `@dream/anim` 的 `Wardrobe`），和各件的文件放在一起。
- 贴图是按件去了色的，颜色在清单里，运行时乘在顶点色上，所以染色不受原色深浅的限制。
- 运行时：`@dream/anim` 的 `defaultLook` / `lookItems` / `dress`。`dress` 返回一组网格和一副骨架；画的时候各件共用身体那一份关节矩阵（`addSkinned` 的 `sharePaletteWith`）。
- 测试页：`?page=shapes&set=<相对 .cache 的 wardrobe.json>`。

## 三角形的顺序（`src/reorder.ts`）

减面器和图生模型吐出来的索引没有顺序：相邻的三角形在索引里隔得很远，用到的顶点满缓冲区乱跳。显卡处理顶点靠"刚算过的那几个还留着"，乱序让它每个三角形都重算。
`writeModel`（`src/paths.ts`）写每一个 `.wxm` 之前都把三角形按顶点缓存、顶点按首次用到的先后排一遍，引擎的命令和游戏自己登记的命令都走它。三角形的集合不变，画面不变；顶点的编号会变。

2026-12 在 Pixel 9a（Mali，横屏，引擎的手机画质档）上量的，同样的三角形、只差顺序：

| 场景 | 没排 | 排过 |
|---|---|---|
| 十四件生成道具的对决场景，150 万三角形，显卡帧时间（折到最高频率） | 9.9 毫秒 | 6.9 毫秒 |
| 150 个 1.2 万面的蒙皮角色（180 万三角形）：阴影遍 / 主遍带外壳描边 | 15.1 / 56.2 毫秒 | 3.7 / 12.4 毫秒 |
| 100 个带细节层级的角色（22 万三角形），显卡帧时间 | 8.9 毫秒 | 8.3 毫秒 |

程序化生成的网格（一格一格、一圈一圈搭出来的）本来就是顺的，排不排没有差别。

`inspect` 给每个网格打一个"顶点变换比"（带 16 项先进先出缓存走一遍索引，没命中的次数 ÷ 顶点数）：排过的在 1.3 以下，减面器的产出在 3 以上。
`verify` 遇到没排过的大网格会提醒；别处写的文件用 `reorder <a.wxm ...>` 就地排。

## 贴图压成 KTX2（`--ktx2`、`ktx2`，`src/ktx2.ts`）

贴图缺省是 webp：下载小，但显卡不认，到了设备上要么原样摊开（一张 1024 的带 mip 是 5.6 MB 显存），要么由引擎在后台线程里现压成块格式
（`compressTextures`，一个模型的三张贴图在手机上压 1.3 秒，首次打开慢几秒）。`--ktx2` 是第三条路：离线压成 KTX2
（Basis Universal 的 XUASTC：ASTC 的块再压一道），设备上毫秒级转成显卡的块格式——手机直接是 ASTC，桌面转 BC7，两样都不支持的转成不压缩的。

怎么开：

- `convert`、`prop`、`char-rig` 加 `--ktx2`（`--ktx2-block 4|6|8` 换块宽）；角色也可以在 `meta.json` 里写 `"ktx2": true`
  （或 `{ "block": 4, "quality": { "color": 85 } }`），`chars` 认它。
- 整个游戏都压：宿主配置 `dream.assets.json` 写 `"ktx2": true`，`char-rig`、`chars`、`prop` 就缺省压（`convert` 还是要自己加 `--ktx2`）；
  单个角色的 `meta.json` 写 `"ktx2": false`、命令行加 `--no-ktx2` 不压。
- 已有的 `.wxm`：`ktx2 <a.wxm ...>` 就地换（只换贴图，网格不动；可以重复跑）。
- 引擎那边不用开什么：`createTexture` 见了 KTX2 就走转码；1 MB 的转码器（WebAssembly）到第一张 KTX2 贴图来了才下载。

规矩：

- 这是出文件前的最后一步：尺寸、扩边、摊平都做完了才压。`inspect`、`render`、接触表认得 KTX2（画的是压过的贴图）。
- 块宽缺省 6 × 6，贴图的宽高取成 12 的倍数（1024 → 1020、512 → 504）：WebGPU 要压缩贴图的宽高是块大小的整数倍，这样手机的 ASTC 6 × 6
  和桌面的 BC7 都满足。特写的角色可以用 4 × 4（体积和显存都大一倍多）。
- **块宽按画风和镜头选**：KTX2 的体积大致跟块里的像素数成反比，和图的内容关系不大（1024 的一张：6 × 6 约 250–450 KB，8 × 8 约 150–250 KB）；
  webp 则是内容越平越小。所以写实的贴图（问剑的石头、盔甲，webp 220–450 KB）用 6 × 6 只大四到八成；平涂的卡通角色（webp 70–220 KB）用 6 × 6
  是两三倍，用 8 × 8 是一倍半上下。俯视镜头下角色只有一百多像素高的游戏（武侠梦、潮生、乐子注入）用 8 × 8，手机上和 webp 逐个对照过看不出差别；
  会贴近看的（问剑的角色和道具）用 6 × 6。
- 最长边不超过 256 的贴图不压（手绘的小贴图留着无损的 webp）。
- 质量缺省：底色、遮蔽粗糙金属 75，法线 90。
- 编码慢：1024 的一张约十秒，2048 的二十到四十秒。编过的按"源字节 + 参数"记在 `.cache/ktx2/`，同一张图第二次直接取。
- **游戏自己读贴图像素的地方读不了 KTX2**（`createImageBitmap` 不认）：加载时要改像素的贴图（比如给粗糙度托底）别压，或者把那一步挪到资产管线里。
  模型的贴图原样交给 `renderer.createTexture` 的不用管。

量过的数（2026-12，一个场景：两个 2048 贴图的角色 + 十四件道具，Pixel 9a）：

| | 下载（模型文件合计） | 上传到显卡 | 首次打开到就绪 | 再次打开 |
|---|---|---|---|---|
| webp，不压 | 14.6 MB | 214.8 MB | 2.6–3.2 秒 | 一样 |
| webp，设备上现压（`compressTextures`） | 14.6 MB | 73.5 MB | 7.2 秒 | 3.5 秒 |
| KTX2 | 19.8 MB | 51.9 MB | 3.7 秒 | 3.0 秒 |

下载里贴图那一部分是 8.9 → 14.3 MB（大六成；模型文件合计大三成半）。KTX2 那一行多传了法线贴图（前两行的版本没把它们交给材质）。显卡的帧时间三种差不多（这个场景不卡在贴图采样上）。
单张的体积：1024 的底色 webp 224 KB → 394 KB，512 的法线 191 → 124 KB，512 的遮蔽粗糙金属 31 → 84 KB。
画质：同一个镜头下和 webp 版逐像素比 PSNR 37–38 dB，近看分不出来（桌面 BC7 和手机 ASTC 6 × 6 都看过）。

各游戏上了之后量到的（2026-12-10，Pixel 9a 横屏；显卡的帧时间都没有变化）：

| 游戏 | 块 | 上传到显卡的贴图 | 模型文件 | 打开到就绪 |
|---|---|---|---|---|
| 问剑（原来设备上现压） | 6 × 6 | 73.5 → 51.9 MB | 14.6 → 19.8 MB | 首次 7.2 → 3.7 秒，再次 3.5 → 3.0 秒 |
| 潮生（原来设备上现压） | 8 × 8 | 52.1 → 36.1 MB | +1.5 MB | 首次 5.7 → 4.9 秒，再次 4.8 → 4.3 秒 |
| 乐子注入（原来不压） | 8 × 8 | 154 → 56–66 MB | 8.7 → 10.3 MB | 不变 |
| 武侠梦（原来不压） | 8 × 8 | 城镇 89.6 → 54.6 MB，秘境 108.6 → 63.5 MB | 角色合计 93.5 → 109.3 MB | 没有量出差别 |

打开时间是经本机的开发服务器量的，不含下载：多出来的下载量在慢的网络上会把首次打开省下的时间吃回去（问剑多 5 MB，网速低于每秒 1.5 MB 左右时首次打开反而慢）；
再次打开和显存的收益不受影响。原来不压的游戏拿到的是显存，原来现压的游戏还拿到每次打开少压一遍的时间。

编码器、转码器是官方构建原样带进来的（`vendor/basis/`、`packages/engine/vendor/basis/`，Apache-2.0；来源和校验值在各自的 README）。

## 命令

| 命令 | 作用 | 产物 |
|---|---|---|
| `convert <in.glb> <out.wxm> [--name] [--source] [--max-texture] [--png] [--no-markers]` | 任意 GLB → `.wxm` | 指定路径 |
| `prop <in.glb> <out.wxm> [--triangles] [--max-texture] [--orm-max-texture] [--normal-max-texture] [--pad] [--pbr] [--keep-normals] [--no-normal-map] [--no-reorder] [--no-flatten] [--name] [--source] [--no-outline] [--sheet] [--no-render]` | 静态道具（场景摆件、兵器、建筑）→ `.wxm`，按预算收拾：减面、贴图定尺寸和扩边、近似常数的贴图换成材质上的数、三角形重排。见下面"静态道具" | 指定路径、接触表 `<out>.png` |
| `reorder <a.wxm ...>` | 已有的 `.wxm` 就地重排三角形和顶点：画面不变，显卡省时间（`src/reorder.ts`；一个 150 万三角形的场景在 Pixel 9a 上显卡帧时间少三成）。`convert`、`prop`、`char-rig`、`char-lod` 写文件时已经排过 | 就地 |
| `ktx2 <a.wxm ...> [--ktx2-block 4\|6\|8]` | 已有的 `.wxm` 就地把贴图压成 KTX2（设备上直接转成显卡的块格式，见上面"贴图压成 KTX2"）。`convert`、`prop`、`char-rig` 加 `--ktx2` 是同一件事 | 就地 |
| `inspect <a.wxm ...> [--json]` | 打印摘要：三角形、关节、片段时长与标记、贴图尺寸、包围盒 | 终端 |
| `verify [a.wxm ...]` | 结构自检 + encode/decode 往返；不给路径时检查 `.cache/placeholder/{chars,weapons}` 和 `.cache/generated` 下的全部 `.wxm` | 终端，有问题时退出码 1 |
| `render <a.wxm> [--out png]` | 软件光栅化出一张自检接触表 | `tools/shot/out/assets/` |
| `strip <a.wxm> --clip <片段> [--frames 12] [--from 秒] [--to 秒] [--yaw 30] [--pitch 35] [--out png]` | 一个片段的分镜，每格标时刻和落在这一格里的标记 | `tools/shot/out/assets/<模型>_<片段>.png` |
| `char-rig <in.glb> <out.wxm> [--meta] [--no-meta] [--height] [--name] [--max-texture] [--triangles] [--sheet] [--no-render] [--no-lod] [--clips] [--pbr]` | 生成的角色（Mixamo 骨架）→ 标准骨架：减面、贴图扩边、重绑、按 `meta.json` 烘进道具和布料；接着出细节层级（`--no-lod` 不出） | `<out>.wxm`、`<out>.rig.json`、接触表 `<out>.png`、`<out>.lod1.wxm`、`<out>.lod2.wxm` |
| `char-lod <base.wxm> [--meta] [--no-render] [--sheet]` | 重绑好的角色 → 两级细节层级（预算读 `meta.json` 的 `lod`） | `<base>.lod1.wxm`、`.lod2.wxm`、接触表 `<base>.lods.png` |
| `char-delight <in.wxm> <out.wxm> [--radius 24] [--strength 0.6]` | 贴图空间的去光照（对照用） | 指定路径 |
| `chars [--only id,id] [--lod-only] [--no-render]` | `<charactersDir>/` 下的全部角色逐个 `char-rig` + `char-lod`；`.cache/generated/chars/` 里没有源的只出 LOD；最后出头像 | `.cache/generated/chars/`、`.cache/generated/portraits/` |
| `portraits [--no-render]` | 头像：每个角色的立绘截大头照、去浅灰底、裁圆，拼成图集 + 索引；`meta.json` 的 `portrait: { x, y, size }` 盖过自动找的头（`src/portrait.ts`） | `.cache/generated/portraits/portraits.png`、`portraits.json`；接触表 `tools/shot/out/assets/portraits.png` |
| `char-import <rigged.glb> <id> [--height] [--concept] [--meta] [--pbr] [--normal-map] [--max-texture]` | 把 ComfyUI 绑好骨的角色瘦身（只留底色贴图，缺省 1024；`--pbr` 时遮蔽 / 粗糙度 / 金属度贴图和法线贴图也留，并在 `meta.json` 记下 `pbr`；`--normal-map` 只多留法线贴图，记下 `normalMap`）放进 `<charactersDir>/<id>/` | `model.glb`、`concept.jpg`、`meta.json` |
| `motion-import <in.npz\|in.glb> <out.json\|out.wxm> [...]` | 文生动作模型的 NPZ、或者视频里采出来的动作（GLB）→ 标准骨架的片段（`src/motion/`）。三种来源自动认：HY-Motion（ComfyUI 插件存的，SMPL-H 骨架）、Kimodo（`kimodo-gen` 存的，SOMA 骨架）、SAM 3D Body（ComfyUI 原生节点从视频里估的，MHR 骨架；见下面"从视频里采动作"）。后处理的选项见下面"动作导入的后处理" | 指定路径；分镜 `tools/shot/out/motion/` |
| `kimodo-gen "<提示词>" <输出名> [--duration] [--seed] [--samples] [--steps] [--constraints] [--no-postprocess]` | 调本机单独装的 Kimodo（NVIDIA 的文生动作模型）生成动作。装在哪由环境变量 `KIMODO_HOME` 给（里面要有 `.venv`）；文字编码器缺省放 CPU | `<输出名>.npz`、`<输出名>_example/`（`motion.npz` + `meta.json`） |
| `gen <sd\|tripo\|help>` | AI 生成的占位命令：只说明密钥怎么读，不发网络请求 | — |

参数的细节见 `help`。

### 动作导入的后处理（`motion-import`，`src/motion/post.ts`）

| 选项 | 做什么 |
|---|---|
| `--ground clip`（缺省） | 整段贴地：全片最低的脚底 / 膝盖前沿落在 y = 0，整段挪一个常数。跪地的帧膝盖陷得深时，站着的帧会跟着悬空 |
| `--ground per-frame` | 逐帧贴地：每一帧的最低接触点（脚底、膝盖前沿，髋、脊柱、头、腿脚的关节中心；手臂许陷 8 厘米，同游戏装载时的 `liftOutOfGround`）在地面以下就把髋抬上来；只抬不压，先往两边扩 ±0.15 秒再平均，抹完每帧仍不低于它自己的缺口；没陷的帧（站着的开头）不动。循环片段首尾相接地抹 |
| `--ground follow`（视频里采的动作缺省用它） | 跟着地面走：每一帧的最低接触点在前后半秒里取中位数、抹平，当成"这一刻地面在哪"，整个人挪回去；跳起来的那几帧留着（一次腾空在窗口里只占一小半）。之后再逐帧贴地。单目估计的前后位移不准，人会慢慢飘起来或沉下去，用它收回来 |
| `--ground none` / `--no-ground` | 不贴地 |
| `--loop --loop-mode blend`（缺省） | 末尾 `--loop-blend` 秒（缺省 0.25）渐变回第 0 帧，长度不变；晃得大时那一截会"缩" |
| `--loop --loop-mode crossfade` | 首尾各取 `--loop-blend` 秒交叉淡化：输出第 i 帧 = 原来的第 L+i 帧淡到第 i 帧（L = 段数 − 窗口），绕回去时是原动作里相邻的两帧；片段短一个窗口 |
| `--blend-in <片段.json>@<秒\|end>:<时长>` | 开头 `<时长>` 秒渐变成参考片段第 `<秒>` 秒（`end` = 最后一帧）的姿势，第一帧和它逐值相同。参考片段是本工具写的 `.json`（标准骨架；kind 不查）；`--render` 换到角色的骨架上时按关节名重定向过去 |
| `--blend-out <片段.json>@<秒\|end>:<时长>` | 同上，结尾那一段，最后一帧是参考姿势 |

渐变：各关节的旋转球面插值，髋的平移线性插值，权重是平滑步（边上那一帧权重正好 1）；片段里没有轨道而参考姿势离静止姿势有差别的关节（手指除外）补一条轨道。
髋的高度保持"离地高度"连续：渐变那一帧的最低接触点 = 两头各自的最低接触点按同一个权重插出来的高度（两头都贴地就一直贴地），所以躺 ↔ 站之间骨方向转到一半时不陷进地、也不悬空。
渐变放在贴地之后（边上那一帧不再被贴地挪动）；参考姿势自己陷在地里时会警告（参考片段用 `--ground per-frame` 重导一遍）。
朝向：给了 `--blend-in` 而没写 `--face` 时，把开头的朝向转成和参考姿势一致（只给 `--blend-out` 时是结尾）；朝向差超过 30° 时警告——渐变那几帧人会原地转过去。

### 从视频里采动作（`src/motion/mhr.ts`）

一段单人、全身的视频 → 标准骨架上的片段。视频可以是真人拍的，也可以是视频生成模型出的（当"动作模板"的来源）。两步：

1. **ComfyUI 里估姿态**（都是原生节点，自带模板 `utility_sam3d_body`）：`LoadVideo → GetVideoComponents → SAM3DBody_Predict → SAM3DBody_Smooth → BuildPoseFile → Save3DAdvanced`。
   人框用 `RTDETR_detect`（类别 person）给，视场角用 MoGe 估；单人的视频不用 SAM3 跟踪。`BuildPoseFile` 要选 **glb / body_mesh**、`camera_translation = centered`：
   导出的是一副带蒙皮的人体（127 根骨头）和每一帧的关节变换。同一个节点也能出 BVH，但 BVH 的"零姿势"是骨头全沿 X 摊开的，不是站姿，绕骨头自己转了多少没有参照，不用它。
2. **导入**：`motion-import <那个.glb> <out.json|out.wxm> --render <角色>`。和文生动作的两种来源走同一条流程；视频来源多两步缺省的处理：
   - **转正**（`--level auto`，`none` 关掉）：镜头带俯仰时人会跟着歪。按"踩实的脚落在同一个平面上"拟合地面，把它的法线转成 +Y。人只在一个方向上走动时另一个方向定不出来，当它是平的。
   - **跟着地面走**（`--ground follow`，见上表）。

拍 / 生成视频时对结果影响最大的几件事：一个人、从头到脚一直在画面里、机位固定不推拉、背景干净、不要慢动作和运动模糊。

量过的（2026-12-10，RTX 5080 16 GB，864 × 480 的视频）：估姿态 8 秒的视频约 70 秒（含载模型）；导入不到一秒。重定向之后源骨架和目标骨架的姿势在分镜上对得上，出招的节奏（蓄势、爆发、停顿）留得住。

已知的限制：
- 单目估计的前后位移不准（所以缺省跟着地面走）；脚会有一点滑；手指只有个大概（缺省丢掉手指的轨道）。
- 估出来的脚总是往下勾十来度——所以转正不能按脚底的朝向估（试过，估出来的"歪"大了一倍）。
- 兵器不在骨架里：剑、棍的轨迹要靠手的朝向带出来，握法由游戏的握持姿势管。
- 动作的来源要自己把关：别人的视频、视频模型生成的内容各有各的许可和权利问题，能不能进发售的游戏不由这个工具决定。

看结果：`--render` 出分镜；要看动起来的样子，把 `<out>.wxm` 和角色放到引擎仓库的 `.cache/` 下，开陈列页 `?page=model&src=<角色.wxm>&clip=<out.wxm>&weapon=<兵器.wxm>`。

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
