// 着色器排队编译：同时最多编几条管线，先进先出；系统的编译进程断了就歇一下重编。
//
// 为什么要排队：苹果手机和平板上系统的编译进程很小，几条大管线一起编会把它挤断（报 XPC_ERROR_CONNECTION_INTERRUPTED），
// 断的那几条就没了，地面、房子画不出来。A14 的平板上量过：一起编要十二秒还失败四条，排成一条每条两三秒、全编好。
// 别的设备不限条数：轮到的那一刻就是交来的那一刻，和直接调用一样。
//
// 约定：
//   - make 在轮到它时同步执行。要成对的调用（pushErrorScope、createRenderPipelineAsync、popErrorScope）整个写进 make 里，
//     不能在排队的时候先 push——错误作用域是一个栈，排队期间会套进别人的调用。
//   - 重编时 make 会再被调用一次；歇着的时候还占着位子（编译进程正在重启，不往里塞新的）。
//   - 只有消息里带 interrupted 的错重编，别的错（写错了的着色器）马上抛给调用方，后面的照样往下编。
//   - 只管异步编的（createRenderPipelineAsync、createComputePipelineAsync）。同步的 createRenderPipeline / createComputePipeline
//     （时间抗锯齿、运动矢量、生成 mip、天光、显卡上压贴图）队列管不到。
//   - 不按轻重插队：Renderer.create 先等固定的那几条全编完，网格的管线那时还没交来，插队排不出什么。
import { isAppleTouch } from './device';
import type { NavigatorLike } from './device';

export interface CompileQueueOptions {
  /** 同时最多几条。缺省不限；不到 1 的当 1 */
  jobs?: number;
  /** 编译进程断了重编几次（缺省 3，算上头一回一共四次） */
  retries?: number;
  /** 第一次重编之前歇多少毫秒，之后每次多歇这么久（缺省 300） */
  pause?: number;
  /** 怎么歇（测试用） */
  wait?: (ms: number) => Promise<void>;
}

export interface CompileQueue {
  /** 排队执行 make，返回它的结果。有空位时当场同步执行 */
  run<T>(make: () => Promise<T>): Promise<T>;
  /** 还在排队、没轮到的有几条 */
  readonly waiting: number;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export function createCompileQueue(o: CompileQueueOptions = {}): CompileQueue {
  const asked = o.jobs ?? Infinity;
  const jobs = asked >= 1 ? Math.floor(asked) : 1;
  const { retries = 3, pause = 300, wait = sleep } = o;
  const line: (() => void)[] = [];
  let busy = 0;

  const attempt = async <T>(make: () => Promise<T>): Promise<T> => {
    for (let k = 1; ; k++) {
      try {
        return await make();
      } catch (e) {
        if (k > retries || !/interrupted/i.test(e instanceof Error ? e.message : String(e))) throw e;
        await wait(pause * k);
      }
    }
  };
  const next = (): void => {
    while (busy < jobs && line.length > 0) {
      busy++;
      line.shift()!();
    }
  };
  const leave = (): void => {
    busy--;
    next();
  };

  return {
    run: <T>(make: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        line.push(() => {
          const job = attempt(make);
          job.then(resolve, reject);
          job.then(leave, leave);
        });
        next();
      }),
    get waiting() {
      return line.length;
    },
  };
}

/** 创建选项 compileJobs 落到几条：'auto'（缺省）= 苹果的触屏设备 1 条，别的不限 */
export function compileJobs(option: number | 'auto' = 'auto', nav?: NavigatorLike): number {
  if (option !== 'auto') return option;
  return isAppleTouch(nav) ? 1 : Infinity;
}
