// 引擎自己的陈列页：src/pages/ 下每个文件是一页，导出 run(ctx)。只依赖引擎的包，用来单看引擎的功能、截图自检。
// 地址参数：?page=文件名（不带扩展名）  &bare=1 隐藏状态文字（截图用）  其余参数由各页自己解释。
// 约定：页面首帧画完后设置 window.__ready = true；失败时设置 window.__error。
export interface PageContext {
  canvas: HTMLCanvasElement;
  params: URLSearchParams;
  setMessage(text: string): void;
}

export interface PageModule {
  title?: string;
  run(ctx: PageContext): Promise<void> | void;
}

declare global {
  interface Window {
    __ready?: boolean;
    __error?: string;
  }
}

const pages = import.meta.glob<PageModule>('./pages/*.ts');
const params = new URLSearchParams(location.search);
const page = params.get('page');
const msg = document.getElementById('msg')!;
const setMessage = (text: string): void => {
  msg.textContent = text;
};
if (params.get('bare') === '1') document.body.classList.add('bare');

const load = page === null ? undefined : pages[`./pages/${page}.ts`];
if (load === undefined) {
  const index = document.getElementById('index')!;
  index.hidden = false;
  for (const key of Object.keys(pages).sort()) {
    const name = key.replace('./pages/', '').replace(/\.ts$/, '');
    const a = document.createElement('a');
    a.href = `?page=${name}`;
    a.textContent = name;
    index.append(a);
  }
  window.__ready = true;
} else {
  load()
    .then((m) => m.run({ canvas: document.getElementById('view') as HTMLCanvasElement, params, setMessage }))
    .catch((e: unknown) => {
      const text = e instanceof Error ? e.message : String(e);
      window.__error = text;
      setMessage(text);
    });
}
