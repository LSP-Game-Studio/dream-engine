// 多语言：查译文、填变量、按数量选词、记漏翻的、定语言。
import { afterEach, describe, expect, it } from 'vitest';
import { format, isSourceLanguage, language, languageName, languageUrl, missing, pickLanguage, primaryLanguage, setLanguage, t } from './index';

afterEach(() => setLanguage('zh'));

describe('t', () => {
  const en = { '攻击力 +{n}': 'Attack +{n}', 开始: 'Start', '还剩 {n} 回合': '{n} {n|turn|turns} left', 没翻的: '' };

  it('源语言下原样返回，只填变量；不查表、不记漏翻', () => {
    setLanguage('zh', { en });
    expect(isSourceLanguage()).toBe(true);
    expect(t('攻击力 +{n}', { n: 3 })).toBe('攻击力 +3');
    expect(t('词条表里没有的')).toBe('词条表里没有的');
    expect(missing()).toEqual([]);
  });

  it('别的语言按原文查译文，再填变量；译文里可以按数量选词', () => {
    setLanguage('en', { en });
    expect(language()).toBe('en');
    expect(t('开始')).toBe('Start');
    expect(t('攻击力 +{n}', { n: 3 })).toBe('Attack +3');
    expect(t('还剩 {n} 回合', { n: 1 })).toBe('1 turn left');
    expect(t('还剩 {n} 回合', { n: 4 })).toBe('4 turns left');
  });

  it('没有译文（或者译文是空串）的原样显示，记进 missing；同一句只记一次', () => {
    setLanguage('en', { en });
    expect(t('词条表里没有的 {x}', { x: 2 })).toBe('词条表里没有的 2');
    expect(t('没翻的')).toBe('没翻的');
    t('词条表里没有的 {x}', { x: 5 });
    expect(missing()).toEqual(['词条表里没有的 {x}', '没翻的']);
    // 换语言之后重新记
    setLanguage('en', { en });
    expect(missing()).toEqual([]);
  });

  it('语言代码只看主语言；没给这种语言的表就全是漏翻', () => {
    setLanguage('en-US', { en });
    expect(t('开始')).toBe('Start');
    setLanguage('ja', { en });
    expect(t('开始')).toBe('开始');
    expect(missing()).toEqual(['开始']);
  });

  it('源语言可以换：代码里写英文的游戏', () => {
    setLanguage('zh', { zh: { Start: '开始' } }, { source: 'en' });
    expect(t('Start')).toBe('开始');
    setLanguage('en', {}, { source: 'en' });
    expect(t('Start')).toBe('Start');
  });
});

describe('format', () => {
  it('没给的变量原样留着；不认得的花括号不动', () => {
    expect(format('{a} 和 {b}', { a: 1 })).toBe('1 和 {b}');
    expect(format('写着 {不是变量} 和 { 空格 }', { x: 1 })).toBe('写着 {不是变量} 和 { 空格 }');
    expect(format('没有变量')).toBe('没有变量');
  });

  it('数量选词按"等于 1"分，字符串的 "1" 也算', () => {
    expect(format('{n|card|cards}', { n: '1' })).toBe('card');
    expect(format('{n|card|cards}', { n: 0 })).toBe('cards');
  });
});

describe('pickLanguage', () => {
  const base = { supported: ['zh', 'en'], fallback: 'en' };

  it('先后次序：地址里的 lang、存下的选择、浏览器的偏好、fallback', () => {
    expect(pickLanguage({ ...base, search: '?seed=3&lang=zh', stored: 'en', preferred: ['en-US'] })).toBe('zh');
    expect(pickLanguage({ ...base, search: '?seed=3', stored: 'en', preferred: ['zh-CN'] })).toBe('en');
    expect(pickLanguage({ ...base, search: '', stored: null, preferred: ['fr-FR', 'zh-TW', 'en'] })).toBe('zh');
    expect(pickLanguage({ ...base, preferred: ['fr-FR', 'de'] })).toBe('en');
  });

  it('不支持的值跳过，往下一个来源找', () => {
    expect(pickLanguage({ ...base, search: '?lang=ja', stored: 'xx', preferred: ['zh-Hans-CN'] })).toBe('zh');
    expect(pickLanguage({ ...base, search: '?language=zh', preferred: [] })).toBe('en');
  });

  it('主语言代码', () => {
    expect(primaryLanguage('zh-Hans-CN')).toBe('zh');
    expect(primaryLanguage(' EN_us ')).toBe('en');
  });
});

describe('让玩家自己换语言', () => {
  it('languageName：各语言自己的写法，只看主语言；不认得的返回代码', () => {
    expect(languageName('zh')).toBe('中文');
    expect(languageName('zh-Hans-CN')).toBe('中文');
    expect(languageName('EN_us')).toBe('English');
    expect(languageName('tlh')).toBe('tlh');
  });

  it('languageUrl：换掉或加上 lang，别的参数和 # 后面的不动', () => {
    expect(languageUrl('https://a.app/', 'en')).toBe('https://a.app/?lang=en');
    expect(languageUrl('https://a.app/?lang=zh', 'en')).toBe('https://a.app/?lang=en');
    expect(languageUrl('https://a.app/play?seed=7&lang=zh&at=30#top', 'en')).toBe('https://a.app/play?seed=7&at=30&lang=en#top');
    expect(languageUrl('/?seed=7', 'zh')).toBe('/?seed=7&lang=zh');
    expect(languageUrl('/?language=x&lang', 'zh')).toBe('/?language=x&lang=zh');
    expect(languageUrl('/#lang=zh', 'en')).toBe('/?lang=en#lang=zh');
  });

  it('languageUrl 给出的地址，pickLanguage 读得回来', () => {
    const href = languageUrl('https://a.app/?lang=zh&seed=1', 'en');
    expect(pickLanguage({ search: href.slice(href.indexOf('?')), stored: 'zh', supported: ['zh', 'en'], fallback: 'zh' })).toBe('en');
  });
});
