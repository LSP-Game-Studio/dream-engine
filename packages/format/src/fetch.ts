// 取素材的两件小事，给不经过页面那层 fetch 包装的地方用：后台线程自己取的文件、<img> 和 <video> 的地址。
//  · versioned：地址带上内容标记（?v=），发布后不会拿到缓存里的旧文件。
//  · unpackBytes：发布时用 gzip 压过的文件（.wxm、.shapes）解开；看文件头认，没压过的原样返回。
//
// 约定：
//  · 标记表由 tools/release/files.mjs 在发布前写进首页（window.__FILES）。开发时没有表：页面上地址原样返回，行为和不用它一样。
//  · 页面上什么都不用设。后台线程看不到 window，要由页面把表和根地址传过去：
//      页面：worker.postMessage({ files: pageFiles() })
//      线程：useFiles(e.data.files); const res = await fetch(versioned('./props/pine.wxm'));
//            const bytes = await unpackBytes(await res.arrayBuffer());
//    线程里的相对地址从此按页面的根算（开发时也一样），不按线程脚本自己的位置算。
//  · 页面上普通的 fetch('./props/pine.wxm') 照旧直接写，不需要 versioned；写了也不会出错。
// 引用这个文件没有副作用，Node 里也能引用。

/** 路径（相对页面的根）→ 内容标记 */
export type FileTable = Readonly<Record<string, string>>;

/** 传给后台线程的那一份：能直接 postMessage */
export interface PageFiles {
  /** 素材的根地址，以 / 结尾 */
  readonly base: string;
  /** 开发时是 null */
  readonly table: FileTable | null;
}

interface Globals {
  __FILES?: FileTable;
  __FILES_BASE?: string;
  document?: { readonly baseURI: string };
}

let given: PageFiles | null = null;

/** 这个线程现在用的表和根地址。页面上读首页里写好的那张；线程里是 useFiles 给的；都没有（Node、还没设）返回 null */
export function pageFiles(): PageFiles | null {
  if (given) return given;
  const g = globalThis as Globals;
  if (!g.document) return null;
  return { base: g.__FILES_BASE ?? new URL('./', g.document.baseURI).href, table: g.__FILES ?? null };
}

/** 后台线程里叫一次，把页面传来的 pageFiles() 交给它；要在取第一个文件之前。null = 撤掉 */
export function useFiles(files: PageFiles | null): void {
  given = files;
}

/**
 * 地址带上内容标记。表里没有的、别的站的、data: 和 blob: 的原样返回。
 * useFiles 之后，相对地址会换成完整地址（有没有表都换）。
 */
export function versioned(url: string): string {
  const files = pageFiles();
  if (!files) return url;
  let full: URL, path: string;
  const base = new URL(files.base);
  try {
    full = new URL(url, given ? base : (globalThis as Globals).document!.baseURI);
    // data: 的 origin 对不上；blob: 的 origin 会是本站，靠协议挡
    if (full.origin !== base.origin || full.protocol !== base.protocol) return url;
    path = full.pathname.startsWith(base.pathname) ? decodeURIComponent(full.pathname.slice(base.pathname.length)) : '';
  } catch {
    return url;
  }
  const mark = files.table && Object.hasOwn(files.table, path) ? files.table[path] : undefined;
  if (mark) full.searchParams.set('v', mark);
  return mark || given ? full.href : url;
}

/** gzip 压过的解开，没压过的原样返回（不复制）。只看开头三个字节，不看扩展名和响应头：有的服务器会替你解开 */
export async function unpackBytes(raw: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 8) return bytes;
  const plain = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(plain).arrayBuffer());
}
