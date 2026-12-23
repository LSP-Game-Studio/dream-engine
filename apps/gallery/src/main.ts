// 引擎自己的陈列页：src/pages/ 下每个文件是一页，导出 run(ctx)。只依赖引擎的包，用来单看引擎的功能、截图自检。
// 地址参数：?page=文件名（不带扩展名）  &bare=1 隐藏状态文字（截图用）  其余参数由各页自己解释。
// 约定：页面首帧画完后设置 window.__ready = true；失败时设置 window.__error。
//       有渲染器的页另设 window.__stats = () => renderer.stats，量帧时间的工具读它。
import { createQuality } from '@dream/engine';
import type { QualityController } from '@dream/engine';

export interface PageContext {
  canvas: HTMLCanvasElement;
  params: URLSearchParams;
  setMessage(text: string): void;
}

/**
 * 各页共用的渲染器选项，从地址参数里读（真机上拆"显卡的时间花在哪"用，见 tools/shot/perf.mjs）：
 *   samples=1   主遍不做多重采样（最终遍 FXAA）；缺省 4
 *   compact=1   紧凑的 HDR 渲染目标（rg11b10ufloat）
 *   ratio=1.5   3D 的像素比上限（缺省 2；小于设备像素比 = 降分辨率渲染）
 *   compress=1  贴图块压缩
 *   passes=1    显卡时间按遍拆开量（renderer.stats.gpuPassMs）
 *   taa=1.5     时间抗锯齿，数字是放大几倍（1 = 不放大）；缺省关
 *   depth=0     阴影遍、外壳描边遍不用精简顶点（对照用；缺省用）
 */
export function rendererOptions(params: URLSearchParams): { samples: 1 | 4; compactHdr: boolean; maxPixelRatio?: number; compressTextures: boolean; passTiming: boolean; depthStreams: boolean; taa?: { enabled: true; upscale: number } } {
  const ratio = Number(params.get('ratio') ?? '');
  const taa = Number(params.get('taa') ?? '');
  return {
    samples: params.get('samples') === '1' ? 1 : 4,
    compactHdr: params.get('compact') === '1',
    ...(ratio > 0 ? { maxPixelRatio: ratio } : {}),
    compressTextures: params.get('compress') === '1',
    passTiming: params.get('passes') === '1',
    depthStreams: params.get('depth') !== '0',
    ...(taa > 0 ? { taa: { enabled: true as const, upscale: taa } } : {}),
  };
}

/**
 * 画质档（各页共用；引擎的 createQuality）：q=auto（按设备）| low | mid | high；不给 = 不用画质档，和原来一样。
 * 另外认 sr= rt= dr=（见引擎 quality.ts 的文件头）。建渲染器时把 .options 展开在 rendererOptions 之后，
 * 每帧 render 之前 q.frame(r, CSS 宽, CSS 高, 帧间隔)，之后 q.rendered(r)；状态行里写 q.label()
 */
export function pageQuality(params: URLSearchParams): QualityController | null {
  const q = params.get('q');
  if (q !== 'auto' && q !== 'low' && q !== 'mid' && q !== 'high') return null;
  return createQuality(window, params);
}

export interface PageModule {
  title?: string;
  run(ctx: PageContext): Promise<void> | void;
}

declare global {
  interface Window {
    __ready?: boolean;
    __error?: string;
    /** 渲染器的读数：量帧时间的工具（tools/shot/perf.mjs）每帧读一次 */
    __stats?: () => unknown;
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
