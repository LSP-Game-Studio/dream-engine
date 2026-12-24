/**
 * @dream/ui：显卡画的界面工具包。对外接口。
 *
 * 设计：docs/架构.md §8.1。这个包不碰 DOM、不碰 GPU：输入是一棵描述界面的树和指针事件，
 * 输出是一张绘制清单（定长的实例行 + 要画进图集的小图），由引擎的界面层画出来。所以布局、命中、手势都能在 Node 里测。
 *
 * 三条性能上的硬约束，实现里的每个决定都要对着它们：
 *  1. 没有变化的帧不做布局、不重建实例、不分配：draw() 原样交回上一帧的清单（version 不变）。
 *  2. 结构变了才对账：render(树) 只在界面背后的数据变了的时候调；每帧都在变的值（血量、倒计时、资源读数）
 *     走 Cell——改 Cell 不对账、不布局，只改实例行里的几个数（或换几个字形）。
 *  3. 贴图上传只发生在内容变了的那一帧：一段文字画成一张小图，按内容当键缓存。
 *
 * 坐标：界面单位 u，原点在左上，x 向右，y 向下。1u 等于多少 CSS 像素由 resize 的 scale 定（"读得清"的下限由调用方算）。
 * 颜色：线性 rgba，0–1。
 */

export type Rgba = readonly [number, number, number, number];

/** 每帧可以改的值。改了要把 version 加一（set() 会做）；界面只在 version 变了的时候读它 */
export interface Cell<T> {
  value: T;
  version: number;
  set(value: T): void;
}

/** 写死的值，或者一个 Cell */
export type Bind<T> = T | Cell<T>;

/** 尺寸：数字 = u；auto = 由内容定；百分比 = 父容器内容区的比例 */
export type Size = number | 'auto' | `${number}%`;

export type Edges = number | readonly [vertical: number, horizontal: number] | readonly [top: number, right: number, bottom: number, left: number];

/** 布局：弹性盒的一个子集。不换行、没有 z-index（后面的兄弟盖前面的） */
export interface Layout {
  /** 主轴方向，缺省 column */
  dir?: 'row' | 'column';
  gap?: number;
  padding?: Edges;
  /** 交叉轴上怎么放孩子，缺省 stretch */
  align?: 'start' | 'center' | 'end' | 'stretch';
  /** 主轴上怎么分剩下的空间，缺省 start */
  justify?: 'start' | 'center' | 'end' | 'between';
  width?: Size;
  height?: Size;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  /** 分剩余空间的权重，缺省 0 */
  grow?: number;
  /** 空间不够时让出多少，缺省 1；0 = 不让 */
  shrink?: number;
  /** 写了就脱离排列，按父容器的边定位（提示、角标、盖在上面的层） */
  inset?: { left?: number; top?: number; right?: number; bottom?: number };
  /**
   * （追加）横排放不下时换行（只对 dir: 'row' 有意义）：孩子按各自的尺寸从左排，排不下的另起一行；行与行之间也隔 gap（写了 lineGap 用它）。
   * 换行的排里不分剩余空间、不挤窄（grow / shrink 不看）；justify 按行算（start / center / end），align 在行里算（stretch = 撑到这一行的高）
   */
  wrap?: boolean;
  lineGap?: number;
}

/** 外观：一块圆角矩形，或图集里的一张图（可九宫格拉伸） */
export interface Look {
  fill?: Rgba;
  radius?: number;
  border?: { width: number; color: Rgba };
  /** 图集里的图的名字；写了它 fill 当染色用 */
  sprite?: string;
  /** 九宫格的边（图的像素） */
  slice?: Edges;
  opacity?: number;
  /** 投在下面的软影：画在同一个实例的解析式里，不多一次绘制 */
  shadow?: { blur: number; y: number; color: Rgba };
  /**
   * （追加）线性渐变：底色从 fill（上 / 左）过渡到 color（下 / 右），在显示空间里插值（和 CSS 的 linear-gradient 一样）。
   * 同一个实例里算，不多一行。缺省 dir = down。sprite 外观不用它
   */
  gradient?: { color: Rgba; dir?: 'down' | 'right' };
  /**
   * （追加）第二道描边：画在 border 里面（再往里缩 inset u），圆角跟着缩。深色外框 + 一圈细的亮边（金属包边、按钮的内高光框）用它。
   * 多一行实例，不多一次绘制
   */
  ring?: { width: number; color: Rgba; inset?: number };
  /**
   * （追加）这个外观生效时整棵子树画的时候平移多少 u（不参与布局、不改命中的格子以外的东西）。
   * 写在 states.press 里就是"按下去主面下沉"：只重建实例，不布局
   */
  offset?: readonly [x: number, y: number];
}

/** （追加）字的描边：往外描 width u（文字节点用 2D 画布描；字形节点用距离场，最多约字号的 1/6） */
export interface TextStroke {
  width: number;
  color: Rgba;
}

/** 字体：家族名是调用方加载好的；size 的单位是 u */
export interface Font {
  family: string;
  size: number;
  weight?: number;
}

/** （追加）一次点击的细节 */
export interface TapInfo {
  /** 0 = 主键（左键、手指、笔），2 = 右键 */
  button: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  /** 连着点在同一个控件上的第几下（间隔不超过 UiOptions.doubleTap 秒）：双击的第二下是 2 */
  count: number;
  /** 松手的位置（u） */
  x: number;
  y: number;
}

/** （追加）按下 / 松开时的细节 */
export interface PressInfo {
  /** 哪根指针（PointerInput.id） */
  id: number;
  /** 位置（u） */
  x: number;
  y: number;
}

export interface NodeBase {
  /** 对账用：同一个父亲下面唯一。不写按位置对 */
  key?: string;
  /** 语义 id：整棵树唯一。测试脚本和引导靠它找控件（ui.find），每个能点的控件都要有 */
  id?: string;
  layout?: Layout;
  look?: Look;
  hidden?: Bind<boolean>;
  /** 禁用：不响应指针，外观用 states.disabled */
  disabled?: boolean;
  /** 指针悬停（桌面）、按下、禁用时盖在 look 上的外观 */
  states?: { hover?: Look; press?: Look; disabled?: Look };
  /** 主键点一下（按下和松开都在它上面、没拖走）。info 里有修饰键和连点的次数 */
  onTap?: (info: TapInfo) => void;
  /**
   * （追加）按住的开始和结束：主键 / 手指在它上面按下 → true，这根指针抬起、取消（不管抬在哪）→ false。
   * 和 onTap 不一样：不看有没有挪动、挪没挪出去——按住放技能的键、虚拟摇杆用它（配着 onDrag 收移动）。
   * 几根手指可以同时各按一个。按着的节点被拿掉时补一次 false
   */
  onPress?: (down: boolean, info: PressInfo) => void;
  /**
   * （追加）滚轮滚在它上面（连同它的子树）：deltaY 是 CSS 像素，x / y 是位置（u）。返回 true = 吃了（不再往外找滚动区）。
   * 自己管缩放 / 平移的一块（经脉盘、地图）用它。从最里面的节点往外找，先于滚动区
   */
  onWheel?: (deltaY: number, x: number, y: number) => boolean;
  /** （追加）右键点一下（鼠标的右键；触屏没有——长按出的是 tooltip）。写了它这个节点就挡指针 */
  onContext?: (info: TapInfo) => void;
  /**
   * （追加）鼠标移进（true）/ 移出（false）这个节点（连同它的子树）。自己摆提示框（两个并排的对比框、跟着格子走的说明）的界面用它；
   * 写了它这个节点就挡指针。节点被拿掉、藏起来时如果正悬停着，会补一次 false。
   * 手指：按在它上面时 true、抬起时 false（手指没有悬停，按着的这一会儿当作移进来了）
   */
  onHover?: (over: boolean) => void;
  /** 长按（触屏）或悬停一会儿（桌面）弹出的提示：返回一棵小树，画在最上层，自动避开屏幕边 */
  tooltip?: () => UiNode;
  /** 拖：开始、移动、松手。坐标是 u。写了它这个节点就不触发 onTap 之外的滚动 */
  onDrag?: (phase: 'start' | 'move' | 'end' | 'cancel', x: number, y: number) => void;
  /** 进出场和数值变化的过渡（秒）；不写 = 立刻 */
  transition?: { opacity?: number; offset?: number };
  /**
   * （追加）画的时候整棵子树平移多少 u（像 CSS 的 transform: translate）：不参与布局、不改别人的位置。
   * 拖着走的筹码、抖一下的提示用它——每帧在变就给 Cell，改它只重排实例，不对账、不布局
   */
  offset?: Bind<readonly [x: number, y: number]>;
  /**
   * （追加）画的时候整棵子树绕自己的中心放大 / 缩小多少倍（像 CSS 的 transform: scale）：不参与布局、不改别人的位置，
   * 字、边、圆角、阴影跟着一起放大。跳一下的数字、鼠标移上去鼓起来的卡用它——给 Cell，改它只重建实例。
   * 点击的范围还是布局的那一块（不跟着放大）；放大后超出父亲的裁剪区照样被裁
   */
  scale?: Bind<number>;
  /**
   * （追加）整棵子树的不透明度（0–1，乘在祖先的上面）：闪一下的框、慢慢淡出的横幅用它——给 Cell，改它只重写这一段实例，不对账、不布局。
   * 0 的时候不画、不挡指针
   */
  opacity?: Bind<number>;
  /**
   * （追加）整棵子树画成灰的（去掉颜色，明暗不变；祖先灰了里面的都灰）：黑白的场面里把一块界面压成黑白用——CSS 的 filter: grayscale(1)。
   * 贴图（图标、画布画的小图、字）一样压灰。给 Cell，改它只重写这一段实例，不对账、不布局
   */
  gray?: Bind<boolean>;
  /**
   * （追加）'none' = 这个节点和它里面的都不接指针：点击、悬停、滚轮穿过去，给底下的控件，底下没有就给世界（像 CSS 的 pointer-events: none，
   * 但里面的写 'auto' 也要不回来）。只看不碰的一层用它：横幅、飘字、屏幕边上的红。缺省 'auto'：画了东西的、写了操作的都挡指针。
   * 只管指针这条路：UiProbe 照旧按画面算（visible 仍会因为被它盖住中心点而是 false，tap 仍看写没写 onTap / onPress）
   */
  pointer?: 'auto' | 'none';
}

/** 容器 */
export interface BoxNode extends NodeBase {
  kind: 'box';
  children?: readonly UiNode[];
  /** （追加）孩子超出这个盒子的部分裁掉（圆角跟着 look.radius）。和滚动区同一套逐实例的裁剪矩形，不切管线状态 */
  clip?: boolean;
}

/**
 * 一段不常变的字：用 2D 画布画成一张小图缓存（断行、标点、字体回退交给浏览器）。
 * 内容或宽度变了才重画。每帧都变的字不要用它，用 glyphs
 */
export interface TextNode extends NodeBase {
  kind: 'text';
  text: string;
  font: Font;
  color: Rgba;
  /** 超过可用宽度时换行，缺省 true；false = 单行，超出截断加省略号 */
  wrap?: boolean;
  maxLines?: number;
  align?: 'start' | 'center' | 'end';
  /** （追加）描边：亮背景上的白字、横幅上的标题。不参与量字（往小图四周的留白里描） */
  stroke?: TextStroke;
  /** （追加）行高（字号的倍数）。不写用量字函数的那一个（UiOptions.measure 定的） */
  lineHeight?: number;
  /** （追加）字的投影（往下偏 y u、模糊 blur u）：按钮上的字压一道暗影。不参与量字 */
  shadow?: { y: number; blur?: number; color: Rgba };
}

/**
 * 每帧可能变的短字（数字、倒计时、资源读数）：字形图集，逐字一个实例，换内容不动任何贴图。
 * 只能用登记过的字符（UiOptions.glyphs）；等宽数字，换数不引起布局——宽度按 reserve 个字符预留
 */
export interface GlyphsNode extends NodeBase {
  kind: 'glyphs';
  text: Bind<string>;
  font: Font;
  color: Bind<Rgba>;
  /** 预留几个字符的宽度，缺省按初始内容 */
  reserve?: number;
  align?: 'start' | 'center' | 'end';
  /** （追加）描边：距离场往外再描一圈，同一个实例里算。宽度最多约字号的 1/6（距离场的半径） */
  stroke?: TextStroke;
}

export interface IconNode extends NodeBase {
  kind: 'icon';
  /** 图标图集里的名字 */
  icon: Bind<string>;
  size: number;
  tint?: Bind<Rgba>;
}

export interface ImageNode extends NodeBase {
  kind: 'image';
  /** 图片图集里的名字（立绘、加载图走各自的贴图，由引擎那边按名字给） */
  image: string;
  fit?: 'cover' | 'contain';
}

/** 进度条：值、拖影都是 0–1。改值只改实例行 */
export interface BarNode extends NodeBase {
  kind: 'bar';
  value: Bind<number>;
  trail?: Bind<number>;
  fill: Bind<Rgba>;
  back: Rgba;
  /** 圆角；不写时横条是半高（两头全圆），扇形是 0（方的） */
  radius?: number;
  /**
   * 'line'（缺省）= 横条：从左到右填到 value。
   * 'pie' = 扇形：从正上方起顺时针转过一圈的 value 那么多是当前值的颜色，其余是底色（技能冷却的遮罩：
   * value 给剩下的比例、fill 给半透明的深色、back 给透明）。形状仍是这个节点的（圆角）矩形
   */
  shape?: 'line' | 'pie';
  /** 扇形往哪边转：'cw'（缺省）顺时针，'ccw' 逆时针（当前值的那一段贴着正上方的左边，值变小时它的边顺时针往回收） */
  sweep?: 'cw' | 'ccw';
}

/** 滚动区：孩子按 layout 排，超出的部分裁掉；拖动和滚轮滚，带惯性和回弹。裁剪是逐实例的矩形，不切管线状态 */
export interface ScrollNode extends NodeBase {
  kind: 'scroll';
  axis?: 'y' | 'x';
  children?: readonly UiNode[];
  /**
   * （追加）滚动条：内容比可视区长时贴着右边（横向的贴着下边）画一道滑块（只是读数，不能拖）。width 是粗细（u，缺省 6）；
   * track 是底下那一道的颜色（不写不画）。不占布局的地方：内容自己留出右边的空
   */
  bar?: { color: Rgba; width?: number; track?: Rgba };
}

/** 虚拟列表：只给看得见的那几行建节点。行高固定 */
export interface ListNode extends NodeBase {
  kind: 'list';
  count: number;
  rowHeight: number;
  row: (index: number) => UiNode;
  /** 行的对账键，缺省用下标 */
  rowKey?: (index: number) => string;
}

/**
 * （追加）自己画的一块：用 2D 画布画成一张小图缓存（和文字节点同一条路）。连线、印章、小地图这类圆角矩形拼不出来的东西用它。
 * 尺寸由 layout 定（没有"按内容"的大小：width / height 要写，或者由父亲撑开）。paint 是内容的键：键、尺寸、缩放都没变就不重画；
 * 内容变了换一个键（旧的那张自动回收）。不要每帧换键——每换一次就是一次 2D 绘制加一次贴图上传。
 * 同一个键 = 同一份像素：节点拿掉以后引擎可能把画好的那张留着，再出现同一个键时不再调 draw（画的时候图片还没到的，等图片到了要换键）
 */
export interface CanvasNode extends NodeBase {
  kind: 'canvas';
  paint: string;
  /**
   * 在 (0,0)–(width,height)（u）里画：g 是 2D 画布的上下文（CanvasRenderingContext2D 的那一套），已经按缩放和像素比变换好了。
   * 颜色用 CSS 的写法（不是线性 rgba）
   */
  draw: (g: unknown, width: number, height: number) => void;
}

export type UiNode = BoxNode | TextNode | GlyphsNode | IconNode | ImageNode | BarNode | ScrollNode | ListNode | CanvasNode;

// ───────────────────────── 运行时 ─────────────────────────

/** 量一段字：浏览器里用 2D 画布量真的；测试里用确定的替身（汉字一个字宽、其余半个） */
export type TextMeasure = (text: string, font: Font, maxWidth: number, maxLines: number) => { width: number; height: number; lines: readonly string[] };

/**
 * 图集里的一张图。（追加）x / y 是它在引擎那张界面图集里的左上角（像素）：实例行直接写图集坐标，
 * 引擎不必再按名字查表。不写当 0（整张图集只放这一张）
 */
export interface SpriteInfo {
  width: number;
  height: number;
  x?: number;
  y?: number;
  /**
   * （追加）图的像素密度：几个图像素等于 1u，缺省 1。按 2 倍画的图（高分屏清楚）写 2——
   * 九宫格的边（Look.slice，图的像素）和 image 的天然尺寸按它换成 u
   */
  density?: number;
}

export interface UiOptions {
  measure: TextMeasure;
  /** glyphs 节点能用的全部字符 */
  glyphs: string;
  /** 图标、图片、九宫格图的尺寸表（名字 → 图的像素宽高）：布局要用；像素本身在引擎那边的图集里 */
  sprites: Readonly<Record<string, SpriteInfo>>;
  /** 长按多久算长按（秒），缺省 0.45；桌面悬停多久出提示，缺省 0.35 */
  longPress?: number;
  hoverDelay?: number;
  /** （追加）两下点在同一个控件上、间隔不超过它（秒）算连点（TapInfo.count），缺省 0.4 */
  doubleTap?: number;
}

export interface PointerInput {
  type: 'down' | 'move' | 'up' | 'cancel';
  /** 指针编号（多指） */
  id: number;
  /** CSS 像素 */
  x: number;
  y: number;
  /** 鼠标还是手指：悬停只对鼠标有意义 */
  device: 'mouse' | 'touch' | 'pen';
  /** 秒，单调递增，由调用方给（界面自己不读时钟） */
  time: number;
  /** （追加）哪个键：0 主键（缺省）、2 右键。别的键（中键）当主键以外的处理：挡得住指针，但不触发 onTap / onContext */
  button?: number;
  /** （追加）修饰键（原样带进 TapInfo） */
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
}

/** 一张要画进图集的小图。draw 按 CSS 像素在 (0,0)–(width,height) 里画；和引擎 labels 的 LabelDraw 同形 */
export interface PaintRequest {
  /**
   * （追加）小图的编号：实例行里引用它（draw.ts 的 PAINT 行，UV 第一格），引擎按编号记它在图集里的位置。
   * 同一时刻活着的小图编号互不相同；释放后会被重用
   */
  id: number;
  key: string;
  width: number;
  height: number;
  draw: (g: unknown, width: number, height: number, ratio: number) => void;
}

/**
 * 绘制清单。实例行的排布（每行几个浮点、各是什么）定义在 draw.ts 的常量里，引擎的界面层照着读——
 * 引擎不 import 这个包，自己声明同形的接口。行的先后就是画的先后
 */
export interface DrawList {
  /** 内容变了才加一；没变的帧引擎不必重传实例缓冲 */
  version: number;
  instances: Float32Array;
  count: number;
  /** 这一帧新出现或内容变了的小图；引擎画进图集之后清单里就不再带它 */
  paints: readonly PaintRequest[];
  /** 不再用到的小图的键：引擎可以回收 */
  released: readonly string[];
  /**
   * （追加）字形图集该长什么样：哪几种字体（家族 + 字重）× 哪些字、格子多大。
   * GLYPH 行的图集坐标就是按它算的；version 变了引擎重画一次图集（只在第一次用到新字体时发生）。还没有 glyphs 节点时为 null
   */
  glyphAtlas: GlyphAtlasSpec | null;
  /**
   * （追加）和 version 为 dirtyBase 的那一张清单相比改过的行：成对的 [起, 止)（行号）。
   * 引擎上一次传的正好是 dirtyBase 那一张时只传这几段；否则（中间漏了一张、缓冲重建过）整张传。version 没变时为空
   */
  dirty: readonly number[];
  dirtyBase: number;
}

/** （追加）字形图集的规格：第 f 种字体的第 i 个字在第 (f × 字数 + i) 格，一行 columns 格 */
export interface GlyphAtlasSpec {
  version: number;
  faces: readonly { family: string; weight: number }[];
  /** 每种字体都画这些字（UiOptions.glyphs，按码位去重后的顺序） */
  chars: readonly string[];
  /** 画字时的字号（图集像素） */
  em: number;
  /** 格子四周的留白（图集像素），≥ spread */
  pad: number;
  cellW: number;
  cellH: number;
  /** 基线到格子顶边（图集像素） */
  baseline: number;
  columns: number;
  /** 距离场的半径（图集像素）：编码值 0.5 是字的边，每 spread 像素变 0.5 */
  spread: number;
}

/** 给测试和引导的查询结果 */
export interface UiProbe {
  id: string;
  kind: UiNode['kind'];
  /** CSS 像素，已经算上滚动；被裁掉的部分不算 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 整个在屏幕里、没被滚动区裁光、没被上层盖住中心点 */
  visible: boolean;
  disabled: boolean;
  /** （追加）点得动的（写了 onTap 或 onPress）：手柄的十字键在它们之间跳 */
  tap?: boolean;
  /** text / glyphs 节点现在显示的字 */
  text?: string;
  /** （追加）滚动区现在滚到哪（u） */
  scroll?: number;
  /** （追加）现在是不是悬停 / 按下的样子 */
  hover?: boolean;
  press?: boolean;
}

/** 读数：预算写成测试用的就是它们 */
export interface UiStats {
  /** 上一次 draw 以来做了几次布局、重建了几次实例、对账了几个节点 */
  layouts: number;
  rebuilds: number;
  reconciled: number;
  /** 现在的实例数、活着的小图数 */
  instances: number;
  paints: number;
  /** 累计：一共请求画过几张小图（稳态下不再涨） */
  paintTotal: number;
  /** （追加）上一次 draw 以来因为 Cell 变了、原地改过的实例行数（不对账、不布局的那条路） */
  patches: number;
}

export interface Ui {
  /** 屏幕大小（CSS 像素）和 1u 等于几个 CSS 像素 */
  resize(width: number, height: number, scale: number): void;
  /** 换一棵树：按 key 对账，只把变了的子树标脏。界面背后的数据没变就不要调 */
  render(root: UiNode): void;
  /** 指针事件。返回 true = 界面吃了这一下；false 的交给世界（相机、布阵的拖拽） */
  pointer(event: PointerInput): boolean;
  /** 滚轮。返回是否被某个滚动区吃了 */
  wheel(x: number, y: number, deltaY: number): boolean;
  /** 推进过渡、惯性、长按计时。返回下一帧还需不需要画（静止的画面不空转靠它） */
  update(dt: number, time: number): boolean;
  /** 这一帧的绘制清单 */
  draw(): DrawList;
  /** 按语义 id 找控件 */
  find(id: string): UiProbe | null;
  /** 所有带 id 的控件（调试、截图标注） */
  probes(): UiProbe[];
  readonly stats: UiStats;
  /**
   * （追加）往 glyphs 节点能用的字里再加几个（已经有的不算）。字形图集按新的字表重画一次（规格的 version 加一），
   * 所有字形行重写。界面分几块、各自晚些时候才知道要用哪些字时用它；加了新字返回 true
   */
  addGlyphs(chars: string): boolean;
  /** （追加）把带 id 的滚动区直接滚到 offset（u，夹在范围内、停掉惯性）。截图的确定画面、引导"带你看这一行"用 */
  scrollTo(id: string, offset: number): boolean;
  /**
   * （追加）把带 id 的控件滚进它所在的滚动区的可视范围（离边 margin u；比可视区还高的对齐到上边）。
   * 引导"带你到这一步该点的那个按钮"用。滚了返回 true；本来就看得见、不在滚动区里、滚不动返回 false
   */
  reveal(id: string, margin?: number): boolean;
}
