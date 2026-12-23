// 算声音波形的后台线程（later.ts 起它）：收 { id, job }，回 { id, wave }
import { type Job, runWave } from './waves';

const scope = self as unknown as { onmessage: ((e: MessageEvent<{ id: number; job: Job }>) => void) | null; postMessage(m: unknown, transfer: Transferable[]): void };
scope.onmessage = ({ data: { id, job } }) => {
  const wave = runWave(job);
  scope.postMessage({ id, wave }, wave.map((d) => d.buffer));
};
