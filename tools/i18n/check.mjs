// 多语言：检查。在宿主仓库的根上跑：
//   node engine/tools/i18n/check.mjs [--json]
// 查三样，有一样不过退出码就是 1：
//   1. 源码里含源语言文字、既没包 t() 也不在数据表文件里、又不是给开发者看的字符串（写法见 scan.mjs）；
//      apps/*/index.html 里写死的源语言文字也算（标题、加载提示：改成由脚本按语言填）。
//   2. 每种语言的词条表：有没有没翻的（空串）、译文里还留着源语言的文字的、变量对不上的（原文有 {n}、译文里没有，或者反过来）。
//   3. 词条表里有、代码里已经没有的原文只提示，不算不过。
// 这是静态的检查：动态拼出来的串、漏包的 t(变量) 它看不见——那些用 probe.mjs 在页面上查。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { hostRoot } from '../shot/root.mjs';
import { CJK, readConfig, scanRepo, variablesOf } from './scan.mjs';

const root = hostRoot();
const asJson = process.argv.includes('--json');
const config = readConfig(root);
const { sources, problems, files, dev } = scanRepo(root, config);

// 页面的 index.html：注释和脚本以外写死的源语言文字
const appsDir = join(root, 'apps');
if (existsSync(appsDir)) {
  for (const app of readdirSync(appsDir)) {
    const rel = `apps/${app}/index.html`;
    if (!existsSync(join(root, rel)) || config.ignore.some((frag) => rel.includes(frag))) continue;
    const html = readFileSync(join(root, rel), 'utf8').replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
    const body = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, (m) => m.replace(/[^\n]/g, ' '));
    body.split('\n').forEach((line, i) => {
      if (CJK.test(line) && !/i18n-ignore/.test(html.split('\n')[i] ?? '')) problems.push({ file: rel, line: i + 1, text: line.trim().slice(0, 80), why: 'index.html 里写死的文字：改成由脚本按语言填（或者这一行写 <!-- i18n-ignore -->）' });
    });
  }
}

const tables = [];
for (const lang of config.languages) {
  const file = join(root, config.locales, `${lang}.json`);
  const t = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const report = { lang, exists: t !== null, untranslated: [], leftover: [], variables: [], stale: [] };
  if (t !== null) {
    for (const source of sources.keys()) {
      const tr = t[source];
      if (typeof tr !== 'string' || tr === '') {
        report.untranslated.push(source);
        continue;
      }
      if (CJK.test(tr)) report.leftover.push({ source, translation: tr });
      const a = variablesOf(source), b = variablesOf(tr);
      const lost = [...a].filter((v) => !b.has(v)), extra = [...b].filter((v) => !a.has(v));
      if (lost.length || extra.length) report.variables.push({ source, translation: tr, lost, extra });
    }
    report.stale = Object.keys(t).filter((k) => !sources.has(k));
  } else report.untranslated = [...sources.keys()];
  tables.push(report);
}

const failed = problems.length > 0 || tables.some((r) => !r.exists || r.untranslated.length || r.leftover.length || r.variables.length);
if (asJson) console.log(JSON.stringify({ files, sources: sources.size, dev, problems, tables }, null, 2));
else {
  console.log(`扫了 ${files} 个文件：要翻的原文 ${sources.size} 句，给开发者看的 ${dev} 处不管`);
  if (problems.length) {
    console.log(`\n没处理的 ${problems.length} 处：`);
    for (const p of problems.slice(0, 200)) console.log(`  ${p.file}:${p.line}  ${JSON.stringify(p.text.slice(0, 60))}  ← ${p.why}`);
    if (problems.length > 200) console.log(`  …… 还有 ${problems.length - 200} 处`);
  }
  for (const r of tables) {
    console.log(`\n${config.locales}/${r.lang}.json${r.exists ? '' : '（还没有：先跑 extract.mjs）'}：没翻的 ${r.untranslated.length}，译文里还有源语言文字的 ${r.leftover.length}，变量对不上的 ${r.variables.length}，已经不用的 ${r.stale.length}`);
    for (const s of r.untranslated.slice(0, 20)) console.log(`  没翻：${JSON.stringify(s.slice(0, 60))}`);
    for (const x of r.leftover.slice(0, 20)) console.log(`  还有源语言文字：${JSON.stringify(x.source.slice(0, 40))} → ${JSON.stringify(x.translation.slice(0, 60))}`);
    for (const x of r.variables.slice(0, 20)) console.log(`  变量对不上：${JSON.stringify(x.source.slice(0, 40))} → ${JSON.stringify(x.translation.slice(0, 60))}${x.lost.length ? `  少了 {${x.lost.join('} {')}}` : ''}${x.extra.length ? `  多了 {${x.extra.join('} {')}}` : ''}`);
  }
  console.log(failed ? '\n没过' : '\n过了');
}
process.exit(failed ? 1 : 0);
