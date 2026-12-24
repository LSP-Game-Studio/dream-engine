// 后台线程上的一次性任务：起一条线程、交一份活、拿一份结果，做完或出错都把线程收掉。
// 主线程用 runJob，线程那一侧用 serveJobs 应答，两边配着用。哪一步坏了（线程起不来、脚本加载失败、活里抛错、
// 结果传不回来、超时）都是同一个下场：Promise 拒绝、线程关掉。调用方只写一处 catch：没有它也能玩的就跳过，非有不可的在主线程上自己算。
//
//   // 主线程。new Worker(new URL(…)) 要原样写在游戏里，打包器才认得
//   const spawn = () => new Worker(new URL('./rocks-worker.ts', import.meta.url), { type: 'module' });
//   const rocks = await runJob<RockJob, PackedForTransfer[]>(spawn, { seed: 7 });
//   // rocks-worker.ts
//   serveJobs<RockJob, PackedForTransfer[]>((job) => growRocks(job).map((m) => packForTransfer(m)), (out) => out.flatMap((p) => p.transfer));
//
// 这里不做线程池，也不管一次派活陆续交回好几份的那种。每件活都要重新起一条线程、重新读一遍脚本，适合进场时算几十毫秒以上的几件大活。
// 不碰 DOM 和 GPU，也不引引擎别的文件：线程里从子路径 @dream/engine/jobs 引，不会把渲染器带进去。

/** 用到的 Worker 的那几样（浏览器的 Worker 满足；测试里给替身） */
export interface JobWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: never) => void) | null;
  onerror: ((e: never) => void) | null;
  onmessageerror: ((e: never) => void) | null;
  terminate(): void;
}

/** 用到的线程全局对象的那几样 */
export interface JobScopeLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((e: never) => void) | null;
}

export interface JobOptions {
  /** 跟着活一起转移过去的缓冲（转走之后这边就不能用了） */
  transfer?: Transferable[];
  /** 最多等多少毫秒；缺省一直等 */
  timeout?: number;
}

/** 线程回的话。kind 用来认出不是 serveJobs 回的 */
type Reply = { kind: 'job-done'; out: unknown } | { kind: 'job-failed'; message: string; stack?: string };

const textOf = (e: unknown, fallback: string): string => {
  const m = typeof e === 'object' && e !== null && 'message' in e ? (e as { message: unknown }).message : e;
  return typeof m === 'string' && m !== '' ? m : fallback;
};

/** 起一条线程做一件事，做完或出错都收掉。线程里抛的错：message 照原样，线程里的调用栈在 cause 里 */
export function runJob<I, O>(spawn: () => JobWorkerLike, input: I, o: JobOptions = {}): Promise<O> {
  return new Promise<O>((resolve, reject) => {
    // 线程起不来时 spawn 自己抛，Promise 直接拒绝
    const worker = spawn();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    /** 收尾只做一次：后到的消息、错误都不理 */
    const end = (settle: () => void): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      worker.terminate();
      settle();
    };
    const fail = (message: string, cause?: unknown): void => end(() => reject(new Error(message, cause === undefined ? undefined : { cause })));
    worker.onmessage = (e: { data: unknown }) => {
      const r = e.data as Partial<Reply> | null | undefined;
      if (r?.kind === 'job-done') end(() => resolve(r.out as O));
      else if (r?.kind === 'job-failed') fail(r.message ?? '后台线程出错', r.stack);
      else fail('后台线程回的话认不得：线程那一侧要用 serveJobs 应答');
    };
    // 脚本加载不到时的事件没有 message
    worker.onerror = (e: unknown) => fail(textOf(e, '后台线程出错，或者它的脚本加载不到'));
    worker.onmessageerror = () => fail('后台线程交回来的东西读不出来');
    if (o.timeout !== undefined) timer = setTimeout(() => fail(`后台线程 ${o.timeout} 毫秒没有做完`), o.timeout);
    try {
      worker.postMessage(input, [...new Set(o.transfer)]);
    } catch (e) {
      fail(textOf(e, '活交不给后台线程'), e);
    }
  });
}

/**
 * 线程那一侧：收一份活，做完把结果送回去；work 里抛的错（同步的、异步的）也送回去，不会让主线程干等。
 * transfer 列出结果里要转移（不复制）的缓冲，重复的会去掉。
 * 在线程脚本的顶层直接调，前面别有顶层 await：收活的口子开晚了，第一份活可能就丢了
 */
export function serveJobs<I, O>(work: (input: I) => O | Promise<O>, transfer?: (out: O) => Transferable[], scope: JobScopeLike = globalThis as unknown as JobScopeLike): void {
  scope.onmessage = async (e: { data: I }) => {
    try {
      const out = await work(e.data);
      // 传不回去（结果里有函数、缓冲已经转走了）也在这里抛，照样当出错送回去
      scope.postMessage({ kind: 'job-done', out } satisfies Reply, [...new Set(transfer?.(out))]);
    } catch (err) {
      const stack = err instanceof Error ? err.stack : undefined;
      scope.postMessage({ kind: 'job-failed', message: textOf(err, '后台线程出错'), ...(stack === undefined ? {} : { stack }) } satisfies Reply, []);
    }
  };
}
