/** 一次构建的版本号（见 index.mjs 的文件头） */
export interface BuildInfo {
  /** <round>-<短哈希>[-dirty]；开发服务器是 <round>-dev */
  id: string;
  round: string;
  /** 短哈希；没有 git 时是 "nogit" */
  commit: string;
  /** 构建时工作区有没提交的改动 */
  dirty: boolean;
  /** ISO 时刻（UTC，到秒） */
  builtAt: string;
  /** 开发服务器 */
  dev: boolean;
  /** 给人看的短的：<round> · <短哈希>[*]；开发服务器是 dev · <round> */
  label: string;
  /** 多带一个构建日期（构建机器当地的日期）：<round> · <短哈希> · <MM-DD> */
  full: string;
}

export function findRound(from: string): string | null;
export function formatBuild(parts: { round: string; commit: string; dirty: boolean; builtAt: string; day?: string; dev?: boolean }): BuildInfo;
export function readBuild(root?: string, opts?: { dev?: boolean; now?: Date; env?: Record<string, string | undefined> }): BuildInfo;
export function buildJson(info: BuildInfo): string;
export function checkBuildJson(json: unknown): string[];

/** Vite 插件：注入编译期常量 __BUILD__、构建时写 build.json、开发服务器上给 /build.json。返回值能直接放进 plugins */
export function buildInfo(opts?: { root?: string }): {
  name: string;
  config(config: { root?: string }, env: { command: string }): { define: Record<string, string> };
  configureServer(server: { middlewares: { use(fn: (req: { url?: string }, res: { setHeader(k: string, v: string): void; end(body: string): void }, next: () => void) => void): void } }): void;
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): unknown }): void;
};
