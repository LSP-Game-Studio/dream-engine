// 多语言工具的源码扫描：字符串字面量在什么位置（t() 的参数、报错的调用、数据表文件），哪些要翻、哪些没处理。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error 工具是纯 JS，没有类型声明
import { classify, isDevCall, readConfig, scanRepo, scanSource, variablesOf } from '../scan.mjs';

interface Lit {
  value: string | null;
  interpolated: boolean;
  line: number;
  call: string | null;
  arg: number;
  calls: string[];
  ignored: boolean;
}
const lits = (code: string): Lit[] => scanSource(code).literals as Lit[];

describe('scanSource', () => {
  it('字符串的值、行号、直接包着它的调用和第几个参数', () => {
    const l = lits(`const a = t('开始');\nfoo.bar("x", '第二个');\nconst b = '裸的';`);
    expect(l.map((x) => [x.value, x.line, x.call, x.arg])).toEqual([
      ['开始', 1, 't', 0],
      ['x', 2, 'foo.bar', 0],
      ['第二个', 2, 'foo.bar', 1],
      ['裸的', 3, null, -1],
    ]);
  });

  it('隔着对象、数组字面量的不算直接参数，但知道外面包着哪些调用', () => {
    const l = lits(`fail({ title: '标题', lines: ['一行'] });`);
    expect(l.map((x) => [x.value, x.call, x.arg, x.calls])).toEqual([
      ['标题', null, -1, ['fail']],
      ['一行', null, -1, ['fail']],
    ]);
  });

  it('new Error(…)、if (…)、可选链', () => {
    const l = lits(`if (x === '甲') throw new Error('坏了');\nthis.log?.warn('提醒');`);
    expect(l.map((x) => [x.value, x.call])).toEqual([
      ['甲', null],
      ['坏了', 'Error'],
      ['提醒', 'this.log.warn'],
    ]);
  });

  it('注释里的不算；转义还原；模板串带不带插值分得开，插值里的字符串也收', () => {
    const l = lits("// '注释里的'\n/* '也是' */\nconst a = 'it\\'s \\u4e2d';\nconst b = `纯的`;\nconst c = `带 ${n} 的 ${t('里面')}`;");
    expect(l.map((x) => [x.value, x.interpolated])).toEqual([
      ["it's 中", false],
      ['纯的', false],
      [null, true],
      ['里面', false],
    ]);
    expect(l[3]!.call).toBe('t');
    expect(l[2]!.line).toBe(5);
  });

  it('正则字面量里的引号不当成字符串；除号不当成正则', () => {
    const l = lits(`const re = /['"]x/g;\nconst y = a / b / c;\nconst s = '后面的';`);
    expect(l.map((x) => x.value)).toEqual(['后面的']);
  });

  it('i18n-ignore 标在那一行；// i18n: strings 标整个文件', () => {
    expect(lits(`const a = '甲'; // i18n-ignore\nconst b = '乙';`).map((x) => x.ignored)).toEqual([true, false]);
    expect(scanSource(`// i18n: strings\nexport const A = ['甲'];`).pragma).toBe(true);
    expect(scanSource(`const s = '// i18n: strings';`).pragma).toBe(false);
  });
});

describe('classify', () => {
  it('t() 的原文要翻；裸的中文字符串是没处理的；英文的不管', () => {
    const r = classify(`const a = t('开始游戏');\nconst b = '暂停';\nconst c = 'hello';`);
    expect(r.translate).toEqual([{ line: 1, source: '开始游戏' }]);
    expect(r.problems.map((p: { line: number; text: string }) => [p.line, p.text])).toEqual([[2, '暂停']]);
  });

  it('报错、打日志、断言里的不用翻；配置的 devCalls 也算；标了 i18n-ignore 的不管', () => {
    const code = `throw new Error(\`读不到 \${file}\`);\nconsole.warn('警告');\nassertOk(x, '断言');\nfail('失败了');\nconst k = '键'; // i18n-ignore`;
    expect(classify(code).problems.map((p: { text: string }) => p.text)).toEqual(['失败了']);
    const r = classify(code, ['Error', 'console.warn', 'fail']);
    expect(r.problems).toEqual([]);
    expect(r.dev).toBe(5);
    expect(isDevCall('this.fail', ['fail'])).toBe(true);
    expect(isDevCall('failure', ['fail'])).toBe(false);
  });

  it('数据表文件：每个中文字符串都要翻', () => {
    const r = classify(`// i18n: strings\nexport const ITEMS = [{ id: 'sword', name: '铁剑', desc: '一把剑。' }];`);
    expect(r.translate.map((t: { source: string }) => t.source)).toEqual(['铁剑', '一把剑。']);
    expect(r.problems).toEqual([]);
  });

  it('带插值的模板串翻不了：指出来怎么改', () => {
    const r = classify('const a = t(`还剩 ${n} 回合`);\nconst b = `共 ${n} 个`;');
    expect(r.translate).toEqual([]);
    expect(r.problems.map((p: { why: string }) => p.why.slice(0, 12))).toEqual(['t() 的原文带着 ${', '带插值的模板串没有翻：改']);
  });

  it('整个文件都是给开发者看的：// i18n: dev', () => {
    const r = classify("// i18n: dev\nexport function check(v) { return v ? [] : ['场地太小', `缺 ${v}`]; }");
    expect(r.problems).toEqual([]);
    expect(r.translate).toEqual([]);
    expect(r.dev).toBe(2);
  });

  it('全角标点也算源语言的文字（顿号、冒号要跟着语言换）', () => {
    expect(classify(`const sep = '、';`).problems.length).toBe(1);
  });
});

describe('variablesOf', () => {
  it('{n} 和 {n|甲|乙} 都算 n', () => {
    expect([...variablesOf('{a} 打了 {b}，还剩 {n|turn|turns}')]).toEqual(['a', 'b', 'n']);
  });
});

describe('scanRepo', () => {
  const root = mkdtempSync(join(tmpdir(), 'i18n-scan-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('照配置扫目录、跳过测试和忽略的路径、并上 extra 里的原文；同一句记下所有出处', () => {
    mkdirSync(join(root, 'packages/game/src'), { recursive: true });
    mkdirSync(join(root, 'apps/gallery/src'), { recursive: true });
    mkdirSync(join(root, 'locales'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ i18n: { ignore: ['apps/gallery/'], devCalls: ['fail'], extra: ['locales/content.json', 'locales/none.json'] } }));
    writeFileSync(join(root, 'packages/game/src/hud.ts'), `export const a = () => t('气血');\nexport const b = () => t('气血');\nfail('不用翻');\nconst raw = '漏了';`);
    writeFileSync(join(root, 'packages/game/src/hud.test.ts'), `const x = '测试里的';`);
    writeFileSync(join(root, 'apps/gallery/src/page.ts'), `const x = '陈列页的';`);
    writeFileSync(join(root, 'locales/content.json'), JSON.stringify(['镇岳', '气血']));
    const config = readConfig(root);
    expect(config.languages).toEqual(['en']);
    const r = scanRepo(root, config);
    expect(r.files).toBe(1);
    expect([...r.sources.keys()]).toEqual(['气血', '镇岳']);
    expect(r.sources.get('气血')).toEqual(['packages/game/src/hud.ts:1', 'packages/game/src/hud.ts:2', 'locales/content.json']);
    expect(r.problems.map((p: { file: string; text: string }) => [p.file, p.text])).toEqual([
      ['packages/game/src/hud.ts', '漏了'],
      ['locales/none.json', ''],
    ]);
  });
});
