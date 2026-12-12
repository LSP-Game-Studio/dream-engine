// 多语言工具共用的部分：读宿主仓库的配置、列源文件、把一份 TS / JS 源码里的字符串字面量找出来并说清楚它在什么位置
// （是不是 t() 的第一个参数、是不是在报错 / 打日志的调用里）。extract.mjs、check.mjs 都靠它。纯 JS，不依赖 TypeScript 的编译器。
//
// 宿主仓库根 package.json 的 "i18n"（都可以不写）：
//   {
//     "source": "zh",                      代码里写的语言
//     "languages": ["en"],                 要翻成哪些语言（词条表 locales/<语言>.json）
//     "src": ["apps", "packages"],         扫哪些目录（相对宿主根）
//     "ignore": ["apps/gallery/"],         路径里含这些片段的文件不扫（测试 *.test.ts、qa/、dist/、node_modules/、engine/ 本来就不扫）
//     "locales": "locales",                词条表放哪
//     "devCalls": ["fail", "invariant"],   这些函数的参数是给开发者看的（报错、断言），里面的原文不用翻；
//                                          Error / TypeError / RangeError / console.* / assert* 本来就算
//     "extra": ["locales/content.json"]    另外要翻的原文：一个 JSON 数组（游戏自己从内容文件里导出来的：道具名、招式名……）
//   }
//
// 一句原文算"要翻的"有三种写法：
//   1. t('原文') 的第一个参数（不带插值的字符串）；
//   2. 文件里有一行注释 `// i18n: strings` ——这个文件是数据表，里面每一个含源语言文字的字符串都要翻（显示的地方 t(item.name)）；
//   3. 配置的 extra 里列的。
// 别的含源语言文字的字符串是"没处理的"，除非它是给开发者看的：在报错 / 打日志的调用里，那一行带着 `i18n-ignore`，
// 或者文件里有一行注释 `// i18n: dev`（整个文件都是给开发者看的：内容校验、构建脚本、调试面板）。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/** 中日韩的字和全角标点：含这些的字符串当它是源语言（中文）的文字 */
export const CJK = /[㐀-鿿豈-﫿、-〿！-｠￠-￦]/;

const DEFAULT_DEV = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'console.log', 'console.warn', 'console.error', 'console.info', 'console.debug', 'assert'];

/** 读宿主仓库的 i18n 配置（没写的项用缺省值） */
export function readConfig(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const c = pkg.i18n ?? {};
  return {
    source: c.source ?? 'zh',
    languages: c.languages ?? ['en'],
    src: c.src ?? ['apps', 'packages'],
    ignore: c.ignore ?? [],
    locales: c.locales ?? 'locales',
    devCalls: [...DEFAULT_DEV, ...(c.devCalls ?? [])],
    extra: c.extra ?? [],
  };
}

const SKIP_DIRS = new Set(['node_modules', 'engine', 'dist', '.cache', '.git', 'qa', 'release', '.stage']);

/** 要扫的源文件（相对宿主根的路径，/ 分隔，排好序） */
export function listSources(root, config) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
        continue;
      }
      if (!/\.(ts|tsx|mts|js|mjs)$/.test(e.name) || /\.(test|spec)\.[a-z]+$/.test(e.name) || /\.d\.ts$/.test(e.name)) continue;
      const rel = relative(root, p).split(sep).join('/');
      if (config.ignore.some((frag) => rel.includes(frag))) continue;
      out.push(rel);
    }
  };
  for (const d of config.src) {
    const dir = resolve(root, d);
    if (existsSync(dir) && statSync(dir).isDirectory()) walk(dir);
  }
  return out.sort();
}

/** 字符串字面量里的转义还原成运行时的值 */
function cook(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r?\n|[\s\S])/g, (_, e) => {
    if (e[0] === 'u') return String.fromCodePoint(parseInt(e[1] === '{' ? e.slice(2, -1) : e.slice(1), 16));
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e === '\n' || e === '\r\n') return '';
    return { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' }[e] ?? e;
  });
}

const KEYWORDS_BEFORE_PAREN = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'await', 'in', 'of', 'new', 'do', 'else', 'case', 'void', 'delete', 'yield']);

/**
 * 找出一份源码里的全部字符串字面量。每个：
 *   value        运行时的值（模板串带插值时是 null）
 *   interpolated 模板串里有 ${}
 *   line         第几行（从 1 起）
 *   call         直接包着它的那个调用的名字（'t'、'console.log'、'Error'……；不在调用的参数位置上是 null）
 *   arg          它是那个调用的第几个参数（从 0 起；隔着数组 / 对象字面量时是 -1）
 *   calls        由里到外包着它的所有调用的名字
 *   ignored      那一行带着 i18n-ignore
 * 以及 pragma：文件里有没有 `// i18n: strings`；devFile：有没有 `// i18n: dev`
 */
export function scanSource(text) {
  const literals = [];
  const pragma = /^[ \t]*\/\/[ \t]*i18n:[ \t]*strings\b/m.test(text);
  const devFile = /^[ \t]*\/\/[ \t]*i18n:[ \t]*dev\b/m.test(text);
  const ignoredLines = new Set();
  // 括号栈：{ kind: '(' | '[' | '{', call, arg }
  const stack = [];
  let line = 1;
  let i = 0;
  const n = text.length;
  /** 上一个有意义的记号的最后一个字符 / 单词（判断 / 是除号还是正则的开头） */
  let prevChar = '';
  let prevWord = '';

  const enclosing = () => {
    const calls = [];
    for (let k = stack.length - 1; k >= 0; k--) if (stack[k].kind === '(' && stack[k].call) calls.push(stack[k].call);
    const top = stack[stack.length - 1];
    const direct = top && top.kind === '(' && top.call ? top : null;
    return { call: direct ? direct.call : null, arg: direct ? direct.arg : -1, calls };
  };
  const push = (lit) => literals.push({ ...lit, ...enclosing(), ignored: false });

  /** 读一个 '…' 或 "…"，i 停在收尾的引号后面 */
  const readQuoted = (q) => {
    const startLine = line;
    let j = i + 1;
    while (j < n && text[j] !== q) {
      if (text[j] === '\\') j++;
      if (text[j] === '\n') line++;
      j++;
    }
    const raw = text.slice(i + 1, j);
    i = j + 1;
    return { value: cook(raw), interpolated: false, line: startLine };
  };

  /** 读一个模板串（i 在开头的反引号上）。${} 里面的代码照常扫（里面的字符串也收） */
  const readTemplate = () => {
    const startLine = line;
    let j = i + 1;
    let raw = '';
    let interpolated = false;
    const inner = [];
    while (j < n && text[j] !== '`') {
      if (text[j] === '\\') {
        raw += text[j] + (text[j + 1] ?? '');
        j += 2;
        continue;
      }
      if (text[j] === '$' && text[j + 1] === '{') {
        interpolated = true;
        // 找配对的 }：里面可能有字符串、模板串、花括号
        let depth = 1;
        let k = j + 2;
        const from = k;
        while (k < n && depth > 0) {
          const c = text[k];
          if (c === '{') depth++;
          else if (c === '}') depth--;
          else if (c === "'" || c === '"') {
            k++;
            while (k < n && text[k] !== c) {
              if (text[k] === '\\') k++;
              k++;
            }
          } else if (c === '`') {
            // 嵌套的模板串：粗略跳过（配对到下一个不在 ${} 里的反引号）
            let d2 = 0;
            k++;
            while (k < n && !(text[k] === '`' && d2 === 0)) {
              if (text[k] === '\\') k++;
              else if (text[k] === '$' && text[k + 1] === '{') d2++;
              else if (text[k] === '}' && d2 > 0) d2--;
              k++;
            }
          }
          k++;
        }
        inner.push({ code: text.slice(from, k - 1), line: line + (text.slice(i, from).match(/\n/g) ?? []).length });
        raw += '${}';
        j = k;
        continue;
      }
      raw += text[j];
      j++;
    }
    const whole = text.slice(i, j + 1);
    const lit = { value: interpolated ? null : cook(raw), interpolated, line: startLine, raw };
    line += (whole.match(/\n/g) ?? []).length;
    i = j + 1;
    return { lit, inner };
  };

  while (i < n) {
    const c = text[i];
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      const comment = text.slice(i, end < 0 ? n : end);
      if (/i18n-ignore/.test(comment)) ignoredLines.add(line);
      i = end < 0 ? n : end;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const comment = text.slice(i, end < 0 ? n : end + 2);
      line += (comment.match(/\n/g) ?? []).length;
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      push(readQuoted(c));
      prevChar = c;
      prevWord = '';
      continue;
    }
    if (c === '`') {
      const { lit, inner } = readTemplate();
      push(lit);
      // ${} 里的字符串：单独扫一遍，位置接在现在的括号栈下面（它们不算模板串所在调用的直接参数）
      for (const part of inner) {
        const sub = scanSource(part.code);
        const ctx = enclosing();
        for (const s of sub.literals) literals.push({ ...s, line: part.line + s.line - 1, call: s.call, arg: s.arg, calls: [...s.calls, ...ctx.calls] });
      }
      prevChar = '`';
      prevWord = '';
      continue;
    }
    if (c === '/') {
      // 正则字面量还是除号：前一个记号是值（标识符、数字、右括号）就是除号
      const isValue = /[\w$)\]}]/.test(prevChar) && !KEYWORDS_BEFORE_PAREN.has(prevWord);
      if (!isValue) {
        let j = i + 1;
        let inClass = false;
        while (j < n && text[j] !== '\n' && (inClass || text[j] !== '/')) {
          if (text[j] === '\\') j++;
          else if (text[j] === '[') inClass = true;
          else if (text[j] === ']') inClass = false;
          j++;
        }
        i = j + 1;
        while (i < n && /[a-z]/.test(text[i])) i++;
        prevChar = '/';
        prevWord = '';
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(text[j])) j++;
      prevWord = text.slice(i, j);
      prevChar = text[j - 1];
      i = j;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') {
      let call = null;
      if (c === '(') {
        // 往回找调用的名字：a.b.c( 或 new X(
        const before = text.slice(Math.max(0, i - 120), i);
        const m = /([A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*)\s*(?:<[^<>()]*>)?\s*$/.exec(before);
        if (m) {
          const name = m[1].replace(/\s+/g, '').replace(/\?\./g, '.');
          if (!KEYWORDS_BEFORE_PAREN.has(name)) call = name;
        }
      }
      stack.push({ kind: c, call, arg: 0 });
    } else if (c === ')' || c === ']' || c === '}') {
      stack.pop();
    } else if (c === ',') {
      const top = stack[stack.length - 1];
      if (top && top.kind === '(') top.arg++;
    }
    prevChar = c;
    prevWord = '';
    i++;
  }
  for (const l of literals) if (ignoredLines.has(l.line)) l.ignored = true;
  return { literals, pragma, devFile };
}

/** 一个调用名算不算"给开发者看的"：名字相等，或者是 x.名字（this.fail、log.warn）；assertXxx 也算 */
export function isDevCall(name, devCalls) {
  if (/(^|\.)assert\w*$/.test(name)) return true;
  return devCalls.some((d) => name === d || name.endsWith(`.${d}`));
}

/**
 * 把一份源码里含源语言文字的字符串分成三类：
 *   translate  要翻的（t() 的第一个参数，或者数据表文件里的）
 *   problems   没处理的 / 写法不对的（{ line, text, why }）
 *   dev        给开发者看的、标了 i18n-ignore 的（不管）
 */
export function classify(text, devCalls = DEFAULT_DEV) {
  const { literals, pragma, devFile } = scanSource(text);
  const translate = [];
  const problems = [];
  let dev = 0;
  for (const l of literals) {
    const shown = l.value ?? l.raw ?? '';
    if (!CJK.test(shown)) continue;
    const inT = l.call === 't' || (l.call !== null && l.call.endsWith('.t'));
    if (devFile || l.ignored || l.calls.some((c) => isDevCall(c, devCalls))) {
      dev++;
      continue;
    }
    if (inT && l.arg === 0) {
      if (l.interpolated) problems.push({ line: l.line, text: shown, why: 't() 的原文带着 ${} 插值：改成 t(\'…{名字}…\', { 名字 })' });
      else translate.push({ line: l.line, source: l.value });
      continue;
    }
    if (pragma) {
      if (l.interpolated) problems.push({ line: l.line, text: shown, why: '数据表文件里的模板串带着 ${} 插值：拆成原文加变量，显示的地方 t(原文, 变量)' });
      else translate.push({ line: l.line, source: l.value });
      continue;
    }
    problems.push({ line: l.line, text: shown, why: l.interpolated ? '带插值的模板串没有翻：改成 t(\'…{名字}…\', { 名字 })' : '没有包 t()（数据表文件开头写 // i18n: strings；给开发者看的：那一行写 // i18n-ignore，整个文件写 // i18n: dev）' });
  }
  return { translate, problems, dev, pragma };
}

/** 原文 / 译文里用到的变量名（{n} 和 {n|甲|乙} 都算 n） */
export function variablesOf(s) {
  const out = new Set();
  for (const m of s.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)(?:\|[^{}|]*\|[^{}|]*)?\}/g)) out.add(m[1]);
  return out;
}

/** 扫整个宿主仓库：要翻的原文（带出处）和没处理的 */
export function scanRepo(root, config = readConfig(root)) {
  const sources = new Map();
  const problems = [];
  const add = (source, where) => {
    if (source === '') return;
    const list = sources.get(source) ?? [];
    list.push(where);
    sources.set(source, list);
  };
  const files = listSources(root, config);
  let dev = 0;
  for (const rel of files) {
    const r = classify(readFileSync(join(root, rel), 'utf8'), config.devCalls);
    dev += r.dev;
    for (const tr of r.translate) add(tr.source, `${rel}:${tr.line}`);
    for (const p of r.problems) problems.push({ file: rel, ...p });
  }
  for (const rel of config.extra) {
    const file = join(root, rel);
    if (!existsSync(file)) {
      problems.push({ file: rel, line: 0, text: '', why: '配置的 extra 里列了这个文件，但它不存在（游戏自己的导出脚本还没跑）' });
      continue;
    }
    const list = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(list) || list.some((s) => typeof s !== 'string')) throw new Error(`${rel} 要是一个字符串数组`);
    for (const s of list) add(s, rel);
  }
  return { sources, problems, files: files.length, dev };
}
