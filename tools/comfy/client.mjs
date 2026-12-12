// 本机（或局域网里）ComfyUI 的 HTTP 客户端：发一张 API 格式的图、等它跑完、把产物取回来。
//
// 约定：
//  · 只认一个地址（选项 url，缺省取环境变量 COMFYUI_URL，再缺省 http://127.0.0.1:8188）。不读 ComfyUI 的磁盘目录：
//    输入走 /upload/image 传上去，产物走 /view 取回来，所以不需要知道它装在哪、也不要求它在本机。
//  · 出错时抛 ComfyError，message 是给人看的一段摘要（哪个节点、什么异常），detail 是原始内容。
//  · run() 在"显存被别的任务占着"这一类错误上会等一会儿重来（别的工作流跑完就让出显存）；别的错误不重来。
//  · fetch、sleep 可以换（测试里用替身）。没有依赖，只用 Node 自带的东西。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';

export const DEFAULT_URL = 'http://127.0.0.1:8188';

/** 显存被占着的那几种报错（等一会儿重来有用） */
export const BUSY_PATTERN = /out of memory|outofmemory|allocation on device|dispatched on the cpu or the disk|cuda error: out of memory/i;

export class ComfyError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'ComfyError';
    this.detail = detail;
  }
}

const cut = (v, n) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s === undefined ? '' : s.length > n ? `${s.slice(0, n)}…` : s;
};

/** 提交被拒时（校验没过）的摘要：总的原因 + 每个出错节点的头一条 */
export function summarizeRejection(body) {
  const lines = [];
  const top = body?.error;
  if (top) lines.push(typeof top === 'string' ? top : `${top.message ?? top.type ?? 'error'}${top.details ? `: ${top.details}` : ''}`);
  for (const [node, e] of Object.entries(body?.node_errors ?? {})) {
    const first = (e.errors ?? []).map((x) => `${x.message ?? x.type}${x.details ? ` (${x.details})` : ''}`).slice(0, 3).join('; ');
    lines.push(`node ${node} (${e.class_type ?? '?'}): ${first}`);
  }
  return lines.length > 0 ? cut(lines.join('\n'), 2000) : cut(body, 800);
}

/** 执行出错时的摘要：哪个节点、什么异常、调用栈的最后几行 */
export function summarizeExecutionError(status) {
  const msg = (status?.messages ?? []).find((m) => m[0] === 'execution_error')?.[1];
  if (!msg) return cut(status, 1200);
  const trace = Array.isArray(msg.traceback) ? msg.traceback.slice(-3).join('').trim() : '';
  return cut(`node ${msg.node_id} (${msg.node_type}): ${msg.exception_type ?? 'error'}: ${msg.exception_message ?? ''}${trace ? `\n${trace}` : ''}`, 2400);
}

/**
 * @param {{ url?: string, clientId?: string, log?: (line: string) => void, fetch?: typeof fetch, sleep?: (ms: number) => Promise<void> }} [options]
 */
export function createClient(options = {}) {
  const base = String(options.url ?? process.env.COMFYUI_URL ?? DEFAULT_URL).replace(/\/+$/, '');
  const clientId = options.clientId ?? 'dream-comfy';
  const log = options.log ?? (() => {});
  const doFetch = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let objectInfoCache = null;

  async function getJson(path) {
    let res;
    try {
      res = await doFetch(`${base}${path}`);
    } catch (e) {
      throw new ComfyError(`cannot reach ComfyUI at ${base} (${e?.cause?.code ?? e?.message ?? e})`, e);
    }
    if (!res.ok) throw new ComfyError(`ComfyUI ${path} answered ${res.status}`, await res.text().catch(() => ''));
    return res.json();
  }

  /** 发一张图，返回 prompt_id。校验没过抛错；只有个别输出节点没过时 ComfyUI 照收，这里把没过的记进日志 */
  async function queue(graph) {
    let res;
    try {
      res = await doFetch(`${base}/prompt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: clientId }) });
    } catch (e) {
      throw new ComfyError(`cannot reach ComfyUI at ${base} (${e?.cause?.code ?? e?.message ?? e})`, e);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error || !body.prompt_id) throw new ComfyError(`ComfyUI rejected the graph:\n${summarizeRejection(body)}`, body);
    if (Object.keys(body.node_errors ?? {}).length > 0) log(`some output nodes failed validation and were skipped:\n${summarizeRejection({ node_errors: body.node_errors })}`);
    return body.prompt_id;
  }

  /** 等一张图跑完，返回 history 里它的那一项（outputs、status） */
  async function wait(id, { timeoutMs = 3_600_000, pollMs = 1000, onTick } = {}) {
    const t0 = Date.now();
    for (;;) {
      const entry = (await getJson(`/history/${id}`))[id];
      if (entry?.status?.status_str === 'error') throw new ComfyError(`ComfyUI failed while running the graph:\n${summarizeExecutionError(entry.status)}`, entry.status);
      if (entry?.status?.completed) return entry;
      if (Date.now() - t0 > timeoutMs) throw new ComfyError(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ComfyUI`, { id });
      onTick?.(Math.round((Date.now() - t0) / 1000));
      await sleep(pollMs);
    }
  }

  /** 发、等、返回 history 的那一项。显存被占着时等 backoffMs × 第几次 再来，最多 retries 次 */
  async function run(graph, { label = 'graph', retries = 4, backoffMs = 20_000, timeoutMs, pollMs } = {}) {
    const t0 = Date.now();
    for (let attempt = 1; ; attempt++) {
      try {
        const entry = await wait(await queue(graph), { timeoutMs, pollMs });
        log(`[${label}] ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        return entry;
      } catch (e) {
        const text = `${e?.message ?? e} ${cut(e?.detail, 4000)}`;
        if (attempt > retries || !BUSY_PATTERN.test(text)) throw e;
        log(`[${label}] VRAM is held by another job; retrying in ${Math.round((backoffMs * attempt) / 1000)} s (attempt ${attempt} of ${retries})`);
        await sleep(backoffMs * attempt);
      }
    }
  }

  /** history 一项里的全部产物文件：{ node, kind, filename, subfolder, type } */
  function outputsOf(entry) {
    const out = [];
    for (const [node, o] of Object.entries(entry?.outputs ?? {})) {
      for (const [kind, list] of Object.entries(o ?? {})) {
        if (!Array.isArray(list)) continue;
        for (const f of list) if (f && typeof f === 'object' && typeof f.filename === 'string') out.push({ node, kind, ...f });
      }
    }
    return out;
  }

  /** 把一个产物取回来（字节） */
  async function download(file) {
    const q = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder ?? '', type: file.type ?? 'output' });
    const res = await doFetch(`${base}/view?${q}`);
    if (!res.ok) throw new ComfyError(`cannot fetch ${file.filename} from ComfyUI (${res.status})`, file);
    return Buffer.from(await res.arrayBuffer());
  }

  /** 取回来并存到本地 */
  async function downloadTo(file, to) {
    const bytes = await download(file);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, bytes);
    return to;
  }

  /**
   * 把一个本地文件（或一段字节）传进 ComfyUI 的 input 目录，返回它在那边的名字（给 LoadImage / LoadAudio 用）。
   * /upload/image 不挑类型：图片、音频、视频都走它。
   */
  async function upload(source, name) {
    const bytes = typeof source === 'string' ? readFileSync(source) : source;
    const as = name ?? (typeof source === 'string' ? basename(source) : 'upload.bin');
    const form = new FormData();
    form.append('image', new Blob([bytes]), as);
    form.append('overwrite', 'true');
    const res = await doFetch(`${base}/upload/image`, { method: 'POST', body: form });
    if (!res.ok) throw new ComfyError(`cannot upload ${as} to ComfyUI (${res.status} ${cut(await res.text().catch(() => ''), 300)})`, { name: as });
    const body = await res.json();
    return body.subfolder ? `${body.subfolder}/${body.name}` : body.name;
  }

  /** 让 ComfyUI 把占着的模型卸掉（换下一个大模型之前） */
  async function free() {
    await doFetch(`${base}/free`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) });
  }

  /** 全部节点的说明（几兆，取一次就留着） */
  async function objectInfo() {
    objectInfoCache ??= await getJson('/object_info');
    return objectInfoCache;
  }

  /** 一个节点的说明（{ input, output, … }）；没有这个节点返回 null */
  async function nodeInfo(name) {
    if (objectInfoCache) return objectInfoCache[name] ?? null;
    return (await getJson(`/object_info/${encodeURIComponent(name)}`))[name] ?? null;
  }

  /** ComfyUI 的版本、内存、显卡和显存 */
  const systemStats = () => getJson('/system_stats');

  return { url: base, queue, wait, run, outputsOf, download, downloadTo, upload, free, objectInfo, nodeInfo, systemStats };
}
