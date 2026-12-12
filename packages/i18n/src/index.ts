// 多语言：界面文字按"源语言的原文"查译文。不碰 DOM、不碰 GPU，游戏的内核、界面、内容包都能用。
//
// 做法（gettext 那一路）：代码里照旧写源语言的原文（各游戏现在是中文），在**要显示的那一刻**包一层 t()：
//     t('攻击力 +{n}', { n: 3 })        源语言下原样返回（只填变量）；别的语言去词条表里按原文查译文，再填变量
// 词条表是一个 { 原文: 译文 } 的对象，一种语言一份（宿主仓库的 locales/<语言>.json，由 tools/i18n 的 extract 生成、译者填）。
// 这么做而不是"每句话起一个键名"：改造一个已经写好的游戏时，原文不动、源语言的版本逐字不变，漏包的地方只是没翻译、不会坏。
//
// 规矩：
//   - t() 在显示的时候调，不在模块装载的时候调：`const TITLE = t('标题')` 写在模块顶层的话，取到的是装载那一刻的语言
//     （多半还没 setLanguage），之后换语言也不会变。数据表（道具、卡牌、招式的名字和说明）里留原文的字符串，显示时 t(item.name)。
//   - 变量写成 {名字}，不要用模板串把变量拼进原文（拼完的串在词条表里查不到）。
//   - 译文里可以按数量选词：{n|turn|turns}——变量 n 等于 1 取前一个，否则取后一个。
//   - 没有译文的原文原样显示，并记进 missing()（开发时用它找漏翻的；tools/i18n 的 probe 会读）。
//
// 语言怎么定（pickLanguage，纯函数，页面把 location.search、存着的选择、navigator.languages 喂进来）：
//   地址里的 ?lang= → 上次存下的选择 → 浏览器的语言偏好里第一个支持的 → fallback。
//   语言代码只比主语言（zh-Hans-CN、zh-TW 都算 zh）。门户把自己的语言经 ?lang= 带给游戏。
//
// 让玩家自己换（每个游戏都要有一处：标题画面或设置里）：按钮上写 languageName(另一种语言)——各语言用自己的写法，不翻译，
//   谁都认得出自己的那一种。按下去：把选择存进 localStorage 的 lsp-lang（各游戏和门户共用这个键），再
//   location.replace(languageUrl(location.href, 选的语言))。地址要换是因为 ?lang= 排在存下的选择前面：
//   从门户带着 ?lang=zh 进来的页面，只存不换地址的话重新载入又回到中文。重新载入最省事（词条表、按语言分的版面、
//   已经画进图集的字都重来一遍）；界面每帧重建、没有按语言缓存东西的游戏也可以当场 setLanguage，
//   这时用 history.replaceState 把地址换掉。
//
// 状态是模块里的一份（一个页面一种语言）：setLanguage 换语言，之后的 t() 都按新的来。测试之间用 setLanguage('zh') 复位。

/** 一种语言的词条表：原文 → 译文。空串当没翻译 */
export type LanguageTable = Readonly<Record<string, string>>;

export interface LanguageOptions {
  /** 代码里写的是哪种语言（缺省 'zh'）：这种语言下 t() 不查表 */
  source?: string;
}

let current = 'zh';
let sourceLang = 'zh';
let table: LanguageTable = {};
const missed = new Set<string>();

/** 语言代码的主语言：'zh-Hans-CN' → 'zh'，'EN_us' → 'en' */
export function primaryLanguage(code: string): string {
  return code.trim().toLowerCase().split(/[-_]/)[0] ?? '';
}

/** 定下现在用哪种语言，和各语言的词条表（{ en: {...} }）。源语言不用给表 */
export function setLanguage(lang: string, tables: Readonly<Record<string, LanguageTable>> = {}, options: LanguageOptions = {}): void {
  sourceLang = primaryLanguage(options.source ?? 'zh');
  current = primaryLanguage(lang);
  table = tables[current] ?? tables[lang] ?? {};
  missed.clear();
}

/** 现在的语言（主语言代码） */
export function language(): string {
  return current;
}

/** 现在是不是源语言（这时 t() 不查表） */
export function isSourceLanguage(): boolean {
  return current === sourceLang;
}

/**
 * 填变量：{名字} 换成 vars.名字；{名字|甲|乙} 在 vars.名字 等于 1 时取甲、否则取乙。
 * 没给的变量原样留着（看得出是哪儿漏了）
 */
export function format(template: string, vars?: Readonly<Record<string, string | number>>): string {
  if (vars === undefined || template.indexOf('{') < 0) return template;
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)(?:\|([^{}|]*)\|([^{}|]*))?\}/g, (whole, name: string, one?: string, other?: string) => {
    const v = vars[name];
    if (v === undefined) return whole;
    if (one !== undefined && other !== undefined) return Number(v) === 1 ? one : other;
    return String(v);
  });
}

/** 一句要显示的话：source 是源语言的原文（见文件头） */
export function t(source: string, vars?: Readonly<Record<string, string | number>>): string {
  if (current === sourceLang) return format(source, vars);
  const hit = table[source];
  if (hit !== undefined && hit !== '') return format(hit, vars);
  if (source !== '') missed.add(source);
  return format(source, vars);
}

/** 这种语言下问过、词条表里没有的原文（按问到的先后） */
export function missing(): string[] {
  return [...missed];
}

export interface PickLanguage {
  /** location.search（'?lang=en&x=1'） */
  search?: string | null;
  /** 上次存下的选择（localStorage 里的那个值） */
  stored?: string | null;
  /** 浏览器的语言偏好（navigator.languages） */
  preferred?: readonly string[];
  /** 这个游戏有哪些语言（主语言代码，含源语言） */
  supported: readonly string[];
  /** 都对不上时用哪个 */
  fallback: string;
}

/** 定语言（见文件头的先后次序）。返回 supported 里的一个 */
export function pickLanguage(o: PickLanguage): string {
  const supported = o.supported.map(primaryLanguage);
  const ok = (code: string | null | undefined): string | undefined => {
    if (code === null || code === undefined || code === '') return undefined;
    const p = primaryLanguage(code);
    return supported.includes(p) ? p : undefined;
  };
  let fromUrl: string | undefined;
  if (o.search) {
    const m = /(?:^|[?&])lang=([^&#]*)/.exec(o.search);
    fromUrl = ok(m ? decodeURIComponent(m[1]!) : undefined);
  }
  if (fromUrl) return fromUrl;
  const stored = ok(o.stored);
  if (stored) return stored;
  for (const code of o.preferred ?? []) {
    const p = ok(code);
    if (p) return p;
  }
  return ok(o.fallback) ?? supported[0] ?? 'zh';
}

/** 各语言自己的写法：切换语言的按钮上写这个，不随当前语言翻译（tools/i18n 的 probe 不把它们算成没翻的字，那边有一份对应的清单） */
const NATIVE_NAMES: Readonly<Record<string, string>> = {
  zh: '中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português',
  ru: 'Русский',
};

/** 一种语言用它自己的文字怎么写（'zh-Hans' → '中文'）；不认得的原样返回语言代码 */
export function languageName(code: string): string {
  return NATIVE_NAMES[primaryLanguage(code)] ?? code;
}

/**
 * 换语言之后页面该在的地址：href 里的 lang 参数换成（没有就加上）lang，别的参数、次序和 # 后面的不动。
 * 给 location.replace / history.replaceState 用（见文件头"让玩家自己换"）
 */
export function languageUrl(href: string, lang: string): string {
  const hashAt = href.indexOf('#');
  const hash = hashAt < 0 ? '' : href.slice(hashAt);
  const rest = hashAt < 0 ? href : href.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  const path = queryAt < 0 ? rest : rest.slice(0, queryAt);
  const params = (queryAt < 0 ? '' : rest.slice(queryAt + 1)).split('&').filter((p) => p !== '' && !/^lang(=|$)/.test(p));
  params.push(`lang=${encodeURIComponent(lang)}`);
  return `${path}?${params.join('&')}${hash}`;
}
