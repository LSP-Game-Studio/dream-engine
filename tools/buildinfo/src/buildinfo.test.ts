// 构建版本号的拼法、build.json 的内容和检查、Vite 插件的三个钩子。
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildInfo, buildJson, checkBuildJson, findRound, formatBuild, readBuild } from '../index.mjs';

const AT = '2026-12-08T16:40:00Z';

describe('构建版本号', () => {
  it('版本号 = 轮次-短哈希；有没提交的改动加 -dirty，给人看的加 *', () => {
    const b = formatBuild({ round: 'm2b', commit: 'a3f9c12', dirty: false, builtAt: AT });
    expect(b).toMatchObject({ id: 'm2b-a3f9c12', label: 'm2b · a3f9c12', full: 'm2b · a3f9c12 · 12-08', dev: false });
    const d = formatBuild({ round: 'm2b', commit: 'a3f9c12', dirty: true, builtAt: AT });
    expect(d).toMatchObject({ id: 'm2b-a3f9c12-dirty', label: 'm2b · a3f9c12*' });
  });

  it('开发服务器：dev · 轮次', () => {
    expect(formatBuild({ round: 'm5', commit: 'a3f9c12', dirty: true, builtAt: AT, dev: true })).toMatchObject({ id: 'm5-dev', label: 'dev · m5', dev: true });
  });

  it('轮次里不能有连字符和空格（版本号按连字符拆）', () => {
    expect(() => formatBuild({ round: 'm2-b', commit: 'a', dirty: false, builtAt: AT })).toThrow();
    expect(() => formatBuild({ round: 'm 2', commit: 'a', dirty: false, builtAt: AT })).toThrow();
    expect(formatBuild({ round: 'v1.2', commit: 'a', dirty: false, builtAt: AT }).id).toBe('v1.2-a');
  });

  it('轮次从往上找到的第一个写了 round 的 package.json 来；环境变量盖过它；都没有是 r0', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildinfo-'));
    const deep = join(root, 'apps', 'web');
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'package.json'), JSON.stringify({ name: 'web' }));
    expect(findRound(deep)).toBeNull();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'game', round: 'm7' }));
    expect(findRound(deep)).toBe('m7');
    expect(readBuild(deep, { env: {}, now: new Date(AT) })).toMatchObject({ round: 'm7', builtAt: AT });
    expect(readBuild(deep, { env: { BUILD_ROUND: 'hot1' } }).round).toBe('hot1');
  });

  it('build.json：五个量，检查能认出缺的和对不上的', () => {
    const b = formatBuild({ round: 'm2b', commit: 'a3f9c12', dirty: false, builtAt: AT });
    const json = JSON.parse(buildJson(b));
    expect(json).toEqual({ id: 'm2b-a3f9c12', round: 'm2b', commit: 'a3f9c12', dirty: false, builtAt: AT });
    expect(checkBuildJson(json)).toEqual([]);
    expect(checkBuildJson({ ...json, id: 'm2a-a3f9c12' }).length).toBeGreaterThan(0);
    expect(checkBuildJson({ ...json, round: undefined }).length).toBeGreaterThan(0);
    expect(checkBuildJson(null).length).toBeGreaterThan(0);
  });

  it('Vite 插件：注入 __BUILD__、构建时写 build.json、开发服务器上给 /build.json', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildinfo-'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ round: 'm3' }));
    const p = buildInfo({ root });
    const defined = JSON.parse(p.config({}, { command: 'build' }).define.__BUILD__!);
    expect(defined.round).toBe('m3');
    expect(defined.dev).toBe(false);
    const files: { fileName: string; source: string }[] = [];
    p.generateBundle.call({ emitFile: (f) => files.push(f) });
    expect(files.map((f) => f.fileName)).toEqual(['build.json']);
    expect(checkBuildJson(JSON.parse(files[0]!.source))).toEqual([]);

    const dev = buildInfo({ root });
    expect(JSON.parse(dev.config({}, { command: 'serve' }).define.__BUILD__!).label).toBe('dev · m3');
    let handler: ((req: { url?: string }, res: { setHeader(k: string, v: string): void; end(body: string): void }, next: () => void) => void) | null = null;
    dev.configureServer({ middlewares: { use: (fn) => (handler = fn) } });
    let body = '';
    let passed = 0;
    handler!({ url: '/build.json?t=1' }, { setHeader: () => {}, end: (b) => (body = b) }, () => passed++);
    expect(JSON.parse(body).round).toBe('m3');
    handler!({ url: '/index.html' }, { setHeader: () => {}, end: () => {} }, () => passed++);
    expect(passed).toBe(1);
  });
});
