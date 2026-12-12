// 多语言：把代码里要翻的原文收进词条表。在宿主仓库的根上跑：
//   node engine/tools/i18n/extract.mjs [--prune]
// 做的事：扫源码（见 scan.mjs：t('原文')、标了 // i18n: strings 的数据表、配置的 extra），对配置的每种语言更新 locales/<语言>.json：
//   已有的译文留着；新出现的原文加进去、译文是空串（等人填）；代码里已经没有的原文留着不动（--prune 才删）。
//   词条按第一次出现的文件和行排，同一个界面的句子挨在一起，译者看得出上下文。
// 另写一份 .cache/i18n/sources.json（不入库）：每句原文出现在哪些文件的第几行。
// 打印：一共多少句、每种语言还有多少没翻、多少已经不用了。没处理的中文不在这里报，用 check.mjs。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostRoot } from '../shot/root.mjs';
import { readConfig, scanRepo } from './scan.mjs';

const root = hostRoot();
const prune = process.argv.includes('--prune');
const config = readConfig(root);
const { sources, files } = scanRepo(root, config);

mkdirSync(join(root, '.cache', 'i18n'), { recursive: true });
writeFileSync(join(root, '.cache', 'i18n', 'sources.json'), `${JSON.stringify([...sources].map(([source, where]) => ({ source, where })), null, 2)}\n`);

console.log(`扫了 ${files} 个文件，要翻的原文 ${sources.size} 句`);
mkdirSync(join(root, config.locales), { recursive: true });
for (const lang of config.languages) {
  const file = join(root, config.locales, `${lang}.json`);
  const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const out = {};
  let untranslated = 0;
  for (const source of sources.keys()) {
    out[source] = typeof old[source] === 'string' ? old[source] : '';
    if (out[source] === '') untranslated++;
  }
  const stale = Object.keys(old).filter((k) => !sources.has(k));
  if (!prune) for (const k of stale) out[k] = old[k];
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`${config.locales}/${lang}.json：${sources.size} 句，没翻的 ${untranslated} 句${stale.length ? `，代码里已经没有的 ${stale.length} 句${prune ? '（删了）' : '（留着；--prune 删）'}` : ''}`);
}
