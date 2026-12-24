import type { IncomingMessage, ServerResponse } from 'node:http';

export interface Mount {
  /** 地址前缀，例如 'props/' */
  at: string;
  /** 素材目录：绝对路径，或者相对 Vite 的 root */
  from: string;
  /** 收哪些文件：对挂载内的相对路径测（用 / 分隔，例如 'tex/a.png'） */
  keep: RegExp | ((name: string) => boolean);
  /** 构建时拷哪些，缺省和 keep 一样；false = 不拷 */
  copy?: RegExp | ((name: string) => boolean) | false;
  /** 目录不在时构建照常做完、只提醒一句（缺省是报错停下） */
  optional?: boolean;
}

interface Config {
  root: string;
  base: string;
  publicDir: string;
  command: string;
  build: { outDir: string; ssr: boolean | string };
  logger: { info(text: string): void; warn(text: string): void };
}

/** Vite 插件：开发时从仓库里别处的目录挂出素材、缺文件回 404，构建时拷进 dist（见 mount.mjs 的文件头）。返回值直接放进 plugins */
export function mountFiles(mounts: readonly Mount[]): {
  name: string;
  configResolved(config: Config): void;
  configureServer(server: { middlewares: { use(fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void): unknown } }): void;
  writeBundle(): void;
};
