// 把算波形的活交给后台线程（waves-worker.ts），算好了再拿回来；没有后台线程的地方（测试、旧环境）当场算。
import { type Job, runWave } from './waves';

type Wave = Float32Array<ArrayBuffer>[];
let worker: Worker | null | undefined;
let last = 0;
const waiting = new Map<number, { job: Job; done(w: Wave): void }>();

/** 线程起不来或者中途坏了：欠着的当场算完，以后也都当场算 */
function giveUp(): void {
  worker?.terminate();
  worker = null;
  for (const [id, q] of [...waiting]) {
    waiting.delete(id);
    q.done(runWave(q.job));
  }
}

function start(): Worker | null {
  if (worker !== undefined) return worker;
  if (typeof Worker === 'undefined') return (worker = null);
  try {
    worker = new Worker(new URL('./waves-worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return (worker = null);
  }
  worker.onmessage = (e: MessageEvent<{ id: number; wave: Wave }>) => {
    const q = waiting.get(e.data.id);
    waiting.delete(e.data.id);
    q?.done(e.data.wave);
  };
  worker.onerror = giveUp;
  return worker;
}

/** 每个声道一条波形 */
export function later(job: Job): Promise<Wave> {
  const w = start();
  if (!w) return Promise.resolve(runWave(job));
  return new Promise((done) => {
    waiting.set(++last, { job, done });
    w.postMessage({ id: last, job });
  });
}

export function toBuffer(c: BaseAudioContext, wave: Wave, rate: number): AudioBuffer {
  const b = c.createBuffer(wave.length, wave[0]!.length, rate);
  wave.forEach((d, ch) => b.copyToChannel(d, ch));
  return b;
}
