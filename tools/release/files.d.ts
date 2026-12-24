/** 路径（相对 dist，用 / 分隔）→ 标记。标记以 z 开头 = 文件是 gzip 压过的 */
export type FileTable = Record<string, string>;

export interface ReleaseFilesOptions {
  /** 要管的目录，相对 dist，例如 ['tex', 'props']。目录不在就报错 */
  roots: readonly string[];
  /** 哪些文件压 gzip（对相对 dist 的路径测），缺省 /\.(wxm|shapes)$/；false = 一个都不动。不要放图片、声音、视频 */
  gzip?: RegExp | false;
  /** 至少省下多少才压，缺省 0.05（5%） */
  minSaving?: number;
  /** roots 底下、表里没有的文件：'fetch'（缺省）照常去取，'404' 不发请求、直接当 404 */
  missing?: 'fetch' | '404';
  /** 要写进表的页面，相对 dist，缺省 'index.html' */
  html?: string | readonly string[];
}

/** 给素材算标记、压 gzip，把表和 fetch 的包装写进首页（见 files.mjs 的文件头）。能重复跑 */
export function releaseFiles(dist: string, o: ReleaseFilesOptions): { files: number; before: number; after: number; table: FileTable };

/** 只做写首页那一步（纯函数）：自己有打包步骤、自己算好了表的用这个。top 是从这一页回到 dist 根的相对路径，strict 是没有就当 404 的目录 */
export function injectFiles(html: string, table: Readonly<FileTable>, o?: { top?: string; strict?: readonly string[] }): string;
