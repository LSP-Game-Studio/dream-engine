import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ktx2For, parseHostConfig, readHostConfig } from './host';
import { hostRoot } from './root';

const good = {
  name: 'demo',
  clipKind: 'demo-clip',
  charactersDir: 'assets/characters',
  propsDir: '.cache/procgen/demo',
  generatedBy: '@demo/assets-tool',
  clipLibrary: 'packages/anim/src/index.ts',
};

describe('宿主配置', () => {
  it('合法的配置原样读出；propsBake 可选', () => {
    expect(parseHostConfig(good)).toEqual(good);
    expect(parseHostConfig({ ...good, propsBake: 'pnpm bake' }).propsBake).toBe('pnpm bake');
  });

  it('ktx2 可选：整个游戏的缺省；角色的 meta.json 写了就用它自己的（false 也算写了）', () => {
    expect(parseHostConfig(good).ktx2).toBeUndefined();
    expect(parseHostConfig({ ...good, ktx2: true }).ktx2).toEqual({});
    expect(parseHostConfig({ ...good, ktx2: { block: 4 } }).ktx2).toEqual({ block: 4 });
    expect(() => parseHostConfig({ ...good, ktx2: { block: 5 } }, 'x.json')).toThrow(/x\.json：ktx2\.block/);
    expect(ktx2For({}, 'm', () => ({ block: 6 }))).toEqual({ block: 6 });
    expect(ktx2For({ ktx2: false }, 'm', () => ({ block: 6 }))).toBeUndefined();
    expect(ktx2For({ ktx2: { block: 4 } }, 'm', () => ({}))).toEqual({ block: 4 });
    expect(ktx2For(undefined, 'm', () => undefined)).toBeUndefined();
  });

  it('sheetClips 可选：按写的顺序读成 [槽, 片段]；写错了报错', () => {
    expect(parseHostConfig(good).sheetClips).toBeUndefined();
    expect(parseHostConfig({ ...good, sheetClips: { Idle: 'idle_sword', Attack1: 'slash' } }).sheetClips).toEqual([
      ['Idle', 'idle_sword'],
      ['Attack1', 'slash'],
    ]);
    expect(() => parseHostConfig({ ...good, sheetClips: ['idle'] }, 'x.json')).toThrow(/x\.json：sheetClips 要是/);
    expect(() => parseHostConfig({ ...good, sheetClips: { Idle: 3 } })).toThrow(/sheetClips\.Idle 要是片段名/);
    expect(() => parseHostConfig({ ...good, sheetClips: {} })).toThrow(/一段都没写/);
  });

  it('缺键、空串、认不出的键、不是对象：报错并说清楚是哪个键', () => {
    const { clipKind: _k, ...missing } = good;
    expect(() => parseHostConfig(missing, 'x.json')).toThrow(/x\.json：clipKind 要是非空字符串（缺了）/);
    expect(() => parseHostConfig({ ...good, name: ' ' })).toThrow(/name 要是非空字符串/);
    expect(() => parseHostConfig({ ...good, charactersDir: 3 })).toThrow(/charactersDir/);
    expect(() => parseHostConfig({ ...good, propDir: 'a' })).toThrow(/认不出的键 propDir/);
    expect(() => parseHostConfig([good])).toThrow(/JSON 对象/);
    expect(() => parseHostConfig(null)).toThrow(/JSON 对象/);
  });

  it('路径要相对宿主根、用 / 分隔、不出根', () => {
    expect(() => parseHostConfig({ ...good, propsDir: '/abs/props' })).toThrow(/相对宿主仓库根/);
    expect(() => parseHostConfig({ ...good, propsDir: 'C:/props' })).toThrow(/相对宿主仓库根/);
    expect(() => parseHostConfig({ ...good, charactersDir: 'assets\\characters' })).toThrow(/用 \/ 分隔/);
    expect(() => parseHostConfig({ ...good, clipLibrary: '../other/index.ts' })).toThrow(/不许出宿主仓库的根/);
    // 不是路径的键不查这些
    expect(parseHostConfig({ ...good, generatedBy: '@a/b' }).generatedBy).toBe('@a/b');
  });

  it('从文件读：缺文件、坏 JSON 都报清楚的错', () => {
    const dir = mkdtempSync(join(tmpdir(), 'assets-host-'));
    expect(() => readHostConfig(dir)).toThrow(/找不到宿主配置 .*dream\.assets\.json/);
    writeFileSync(join(dir, 'dream.assets.json'), '{ "name": ');
    expect(() => readHostConfig(dir)).toThrow(/不是合法的 JSON/);
    writeFileSync(join(dir, 'dream.assets.json'), JSON.stringify(good));
    expect(readHostConfig(dir)).toEqual(good);
  });
});

describe('宿主仓库的根', () => {
  it('往上取最外面那个带 pnpm-workspace.yaml 的目录', () => {
    const game = mkdtempSync(join(tmpdir(), 'assets-root-'));
    const engine = join(game, 'engine');
    const tool = join(engine, 'tools', 'assets', 'src');
    mkdirSync(tool, { recursive: true });
    writeFileSync(join(engine, 'pnpm-workspace.yaml'), 'packages: []\n');
    expect(hostRoot(tool)).toBe(engine);
    writeFileSync(join(game, 'pnpm-workspace.yaml'), 'packages: []\n');
    expect(hostRoot(tool)).toBe(game);
  });
});
